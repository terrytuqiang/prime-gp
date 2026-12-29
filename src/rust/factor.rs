#![allow(dead_code, unused_assignments, unused_mut, unused_variables)]
// FactorBench v2 (128 digits / 512-bit U512) optimized Rust implementation.
// Pure std. U512 Montgomery arithmetic in #[repr(C)] MontCtx (n0_inv at byte offset 64).
// Hot modular multiplications: register-resident CIOS in inline asm using BMI2 mulx
// and ADX adcx/adox dual carry chains (no AVX stack-aligned ops, no 128-bit div in hot paths).

use std::arch::asm;
use std::cmp::Ordering;
use std::io::Write;
use std::time::{Duration, Instant};

type U512 = [u64; 8];

const ZERO: U512 = [0; 8];
const ONE: U512 = [1, 0, 0, 0, 0, 0, 0, 0];

#[repr(C)]
#[derive(Clone, Copy)]
struct MontCtx {
    n: U512,       // must be first field (offset 0)
    n0_inv: u64,   // must be at byte offset 64 (used by inline asm [n_ptr + 64])
    r2: U512,
    one_mont: U512,
    nm1_mont: U512,
}

// Compile-time guarantee that n0_inv sits immediately after n (64 bytes).
const _: [(); 64] = [(); std::mem::offset_of!(MontCtx, n0_inv)];

const MR_BASES: [u64; 24] = [
    2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53,
    11400714819323198485,
    13787848793156543929,
    10723151780598845931,
    15485907386658061715,
    11935478331139676353,
    14029467366897019727,
    1609587929392839161,
    18397679294719823053,
];

const WARMUP_NUMBERS: [&str; 8] = [
    "914381237002331794658760647846546071436552608006375270884572915730940509961330182589934103424207315403436091796510065351",
    "9354130107811563378256243044704525521207187593897151924060592765680215965531698260238290553326693459323324887206085470429",
    "53228526142573849605997488554126842099620814965808930111992997196230671489781600661175028062336020813595243742240754706517",
    "969815618173257608310202994259610611780166134336344425877637546535032096280494495153929433364360710226088750900874153732733",
    "6099057013951442281645644182519825640636650677260373779398047934490567918131559833172841383811389743864648657920878928946483",
    "72746978579902699950280538836594839785270376503597793143806559113590530433085732427675953345510375057392598354681363231217893",
    "898975845732900109068401077314477924872948856324699876474439276684736598254140333134119643777025402150800279866139803019074213",
    "4225459176268709596971128949016194687108739561075608169237457602975383564648207058910376227151261212232872661316272694282769801",
];

#[inline(always)]
fn from_u64(x: u64) -> U512 {
    [x, 0, 0, 0, 0, 0, 0, 0]
}

#[inline(always)]
fn is_zero(a: &U512) -> bool {
    (a[0] | a[1] | a[2] | a[3] | a[4] | a[5] | a[6] | a[7]) == 0
}

#[inline(always)]
fn cmp_u512(a: &U512, b: &U512) -> Ordering {
    let mut i = 8;
    while i > 0 {
        i -= 1;
        if a[i] < b[i] {
            return Ordering::Less;
        }
        if a[i] > b[i] {
            return Ordering::Greater;
        }
    }
    Ordering::Equal
}

#[inline(always)]
fn gt_one(a: &U512) -> bool {
    a[0] > 1 || ((a[1] | a[2] | a[3] | a[4] | a[5] | a[6] | a[7]) != 0)
}

#[inline(always)]
fn bitlen_u512(a: &U512) -> u32 {
    for i in (0..8).rev() {
        if a[i] != 0 {
            return 64 * (i as u32) + (64 - a[i].leading_zeros());
        }
    }
    0
}

#[inline(always)]
fn nlimbs_u512(a: &U512) -> usize {
    let b = bitlen_u512(a);
    if b == 0 { 1 } else { (((b - 1) / 64) + 1) as usize }
}

#[inline(always)]
fn ctz_u512(a: &U512) -> u32 {
    for i in 0..8 {
        if a[i] != 0 {
            return a[i].trailing_zeros() + 64 * (i as u32);
        }
    }
    512
}

#[inline(always)]
fn sub_raw(a: &U512, b: &U512) -> U512 {
    let mut r = [0u64; 8];
    let mut bw: u64 = 0;
    for i in 0..8 {
        let (s1, b1) = a[i].overflowing_sub(b[i]);
        let (s2, b2) = s1.overflowing_sub(bw);
        r[i] = s2;
        bw = (b1 as u64) | (b2 as u64);
    }
    r
}

#[inline(always)]
fn shr_bits(a: &U512, k: u32) -> U512 {
    if k >= 512 {
        return ZERO;
    }
    let limb = (k / 64) as usize;
    let off = k % 64;
    let mut r = [0u64; 8];
    if off == 0 {
        for i in limb..8 {
            r[i - limb] = a[i];
        }
    } else {
        for i in limb..8 {
            let mut v = a[i] >> off;
            if i + 1 < 8 {
                v |= a[i + 1] << (64 - off);
            }
            r[i - limb] = v;
        }
    }
    r
}

#[inline(always)]
fn shl_bits(a: &U512, k: u32) -> U512 {
    if k >= 512 {
        return ZERO;
    }
    let limb = (k / 64) as usize;
    let off = k % 64;
    let mut r = [0u64; 8];
    if off == 0 {
        for i in (0..(8 - limb)).rev() {
            r[i + limb] = a[i];
        }
    } else {
        for i in (0..(8 - limb)).rev() {
            let mut v = a[i] << off;
            if i > 0 {
                v |= a[i - 1] >> (64 - off);
            }
            r[i + limb] = v;
        }
    }
    r
}

// Hardware 128-by-64 division (quotient in rax, remainder in rdx). Caller guarantees hi < d.
#[inline(always)]
fn div128_64(hi: u64, lo: u64, d: u64) -> (u64, u64) {
    let q: u64;
    let r: u64;
    unsafe {
        asm!(
            "div {d}",
            d = in(reg) d,
            inlateout("rax") lo => q,
            inlateout("rdx") hi => r,
            options(nostack)
        );
    }
    (q, r)
}

#[inline(always)]
fn div_rem_u64(a: &U512, d: u64) -> (U512, u64) {
    let mut q = [0u64; 8];
    let mut rem: u64 = 0;
    for i in (0..8).rev() {
        let (qi, ri) = div128_64(rem, a[i], d);
        q[i] = qi;
        rem = ri;
    }
    (q, rem)
}

#[inline]
fn div_u512(a: &U512, b: &U512) -> U512 {
    if b[1..].iter().all(|&x| x == 0) {
        let (q, _) = div_rem_u64(a, b[0]);
        return q;
    }
    let hi = bitlen_u512(a) as i32 - 1;
    if hi < 0 {
        return ZERO;
    }
    let mut q = ZERO;
    let mut r = ZERO;
    for i in (0..=hi).rev() {
        // r = r << 1 | bit(a, i)
        let mut carry = ((a[(i / 64) as usize] >> (i % 64)) & 1) as u64;
        for j in 0..8 {
            let nc = r[j] >> 63;
            r[j] = (r[j] << 1) | carry;
            carry = nc;
        }
        if cmp_u512(&r, b) != Ordering::Less {
            r = sub_raw(&r, b);
            q[(i / 64) as usize] |= 1u64 << (i % 64);
        }
    }
    q
}

#[inline]
fn from_dec(s: &str) -> U512 {
    let mut r = ZERO;
    for b in s.bytes() {
        if b.is_ascii_digit() {
            let mut carry = (b - b'0') as u128;
            for i in 0..8 {
                let cur = (r[i] as u128) * 10 + carry;
                r[i] = cur as u64;
                carry = cur >> 64;
            }
        }
    }
    r
}

#[inline]
fn div_rem_u64_arr(mut a: U512, d: u64) -> (U512, u64) {
    let mut rem: u64 = 0;
    for i in (0..8).rev() {
        let (qi, ri) = div128_64(rem, a[i], d);
        a[i] = qi;
        rem = ri;
    }
    (a, rem)
}

fn to_dec(a: &U512) -> String {
    let mut tmp = [0u8; 140];
    let mut n: usize = 0;
    let mut cur = *a;
    loop {
        let (q, mut rem) = div_rem_u64_arr(cur, 10_000_000_000_000_000_000u64);
        cur = q;
        for _ in 0..19 {
            tmp[n] = b'0' + (rem % 10) as u8;
            n += 1;
            rem /= 10;
        }
        if is_zero(&cur) {
            break;
        }
    }
    while n > 1 && tmp[n - 1] == b'0' {
        n -= 1;
    }
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        out.push(tmp[n - 1 - i]);
    }
    String::from_utf8(out).unwrap()
}

#[inline(always)]
fn decimal_digits(a: &U512) -> usize {
    to_dec(a).len()
}

// Branchless modular addition/subtraction (inputs a,b < n, n odd, K limbs). Outputs have limbs K..8 = 0.
#[inline(always)]
fn add_mod_k<const K: usize>(a: &U512, b: &U512, n: &U512) -> U512 {
    let mut s = [0u64; 8];
    let mut c: u64 = 0;
    for i in 0..K {
        let (x1, c1) = a[i].overflowing_add(b[i]);
        let (x2, c2) = x1.overflowing_add(c);
        s[i] = x2;
        c = (c1 as u64) | (c2 as u64);
    }
    let mut d = [0u64; 8];
    let mut bw: u64 = 0;
    for i in 0..K {
        let (x1, b1) = s[i].overflowing_sub(n[i]);
        let (x2, b2) = x1.overflowing_sub(bw);
        d[i] = x2;
        bw = (b1 as u64) | (b2 as u64);
    }
    let use_d = (c != 0) || (bw == 0);
    let mask = 0u64.wrapping_sub(use_d as u64);
    let mut r = [0u64; 8];
    for i in 0..K {
        r[i] = (d[i] & mask) | (s[i] & !mask);
    }
    r
}

#[inline(always)]
fn sub_mod_k<const K: usize>(a: &U512, b: &U512, n: &U512) -> U512 {
    let mut d = [0u64; 8];
    let mut s = [0u64; 8];
    let mut bw: u64 = 0;
    let mut c: u64 = 0;
    for i in 0..K {
        let (x1, b1) = a[i].overflowing_sub(b[i]);
        let (x2, b2) = x1.overflowing_sub(bw);
        d[i] = x2;
        bw = (b1 as u64) | (b2 as u64);
    }
    for i in 0..K {
        let (x1, c1) = d[i].overflowing_add(n[i]);
        let (x2, c2) = x1.overflowing_add(c);
        s[i] = x2;
        c = (c1 as u64) | (c2 as u64);
    }
    let mask = 0u64.wrapping_sub(bw);
    let mut r = [0u64; 8];
    for i in 0..K {
        r[i] = (s[i] & mask) | (d[i] & !mask);
    }
    r
}

#[inline(always)]
fn select_u512_k<const K: usize>(bit: u64, a: &U512, b: &U512) -> U512 {
    let mask = 0u64.wrapping_sub(bit & 1);
    let mut r = [0u64; 8];
    for i in 0..K {
        r[i] = (a[i] & mask) | (b[i] & !mask);
    }
    r
}

// Inline binary (Stein) GCD using tzcnt and limb-offset shifts.
#[inline]
fn gcd_u512(a_in: &U512, b_in: &U512) -> U512 {
    if is_zero(a_in) {
        return *b_in;
    }
    if is_zero(b_in) {
        return *a_in;
    }
    let ta = ctz_u512(a_in);
    let tb = ctz_u512(b_in);
    let shift = if ta < tb { ta } else { tb };
    let mut u = shr_bits(a_in, ta);
    let mut v = shr_bits(b_in, tb);
    // Invariant: u, v odd at loop entry (except u may be 0 to exit)
    while !is_zero(&u) {
        if cmp_u512(&u, &v) == Ordering::Less {
            std::mem::swap(&mut u, &mut v);
        }
        u = sub_raw(&u, &v);
        if !is_zero(&u) {
            u = shr_bits(&u, ctz_u512(&u));
        }
    }
    shl_bits(&v, shift)
}

// Extended binary GCD for odd modulus m: returns (g, coeff) where g = gcd(a, m) and coeff*a ≡ g (mod m).
#[inline]
fn mod_inv_binary(a: &U512, m: &U512) -> (U512, U512) {
    if is_zero(a) {
        return (*m, ZERO);
    }
    let mut u = *a;
    // reduce u mod m if u >= m
    if cmp_u512(&u, m) != Ordering::Less {
        // bitwise mod (rarely needed)
        let hi = bitlen_u512(&u) as i32 - 1;
        let mut rem = ZERO;
        for i in (0..=hi).rev() {
            let mut carry = (u[(i / 64) as usize] >> (i % 64)) & 1;
            for j in 0..8 {
                let nc = rem[j] >> 63;
                rem[j] = (rem[j] << 1) | carry;
                carry = nc;
            }
            if cmp_u512(&rem, m) != Ordering::Less {
                rem = sub_raw(&rem, m);
            }
        }
        u = rem;
    }
    if is_zero(&u) {
        return (*m, ZERO);
    }
    let mut v = *m;
    let mut x1 = ONE; // u ≡ x1 * a (mod m)
    let mut x2 = ZERO; // v ≡ x2 * a (mod m)
    // helper closures implemented inline via small loops
    while !is_zero(&u) {
        while (u[0] & 1) == 0 {
            u = shr_bits(&u, 1);
            // x1 = (x1 / 2) mod m
            if (x1[0] & 1) == 0 {
                x1 = shr_bits(&x1, 1);
            } else {
                let mut s = x1;
                let mut c: u64 = 0;
                for j in 0..8 {
                    let (t1, c1) = s[j].overflowing_add(m[j]);
                    let (t2, c2) = t1.overflowing_add(c);
                    s[j] = t2;
                    c = (c1 as u64) | (c2 as u64);
                }
                x1 = shr_bits(&s, 1); // s < 2m < 2^428 so no overflow out of 8 limbs
            }
        }
        while (v[0] & 1) == 0 {
            v = shr_bits(&v, 1);
            if (x2[0] & 1) == 0 {
                x2 = shr_bits(&x2, 1);
            } else {
                let mut s = x2;
                let mut c: u64 = 0;
                for j in 0..8 {
                    let (t1, c1) = s[j].overflowing_add(m[j]);
                    let (t2, c2) = t1.overflowing_add(c);
                    s[j] = t2;
                    c = (c1 as u64) | (c2 as u64);
                }
                x2 = shr_bits(&s, 1);
            }
        }
        if cmp_u512(&u, &v) != Ordering::Less {
            u = sub_raw(&u, &v);
            x1 = sub_mod_k::<7>(&x1, &x2, m);
        } else {
            v = sub_raw(&v, &u);
            x2 = sub_mod_k::<7>(&x2, &x1, m);
        }
    }
    (v, x2)
}

#[inline]
fn mont_init(n: U512) -> MontCtx {
    let k = nlimbs_u512(&n);
    let mut inv = n[0];
    for _ in 0..6 {
        inv = inv.wrapping_mul(2u64.wrapping_sub(n[0].wrapping_mul(inv)));
    }
    let n0_inv = 0u64.wrapping_sub(inv);
    let mut r = ONE;
    for _ in 0..(64 * k) {
        r = add_mod_k::<7>(&r, &r, &n);
    }
    let one_mont = r;
    for _ in 0..(64 * k) {
        r = add_mod_k::<7>(&r, &r, &n);
    }
    let r2 = r;
    let nm1_mont = sub_raw(&n, &one_mont); // (n - R mod n) ≡ -R ≡ (n-1)*R (mod n)
    MontCtx {
        n,
        n0_inv,
        r2,
        one_mont,
        nm1_mont,
    }
}
#[inline(never)]
fn mmul_asm_1(a: &U512, b: &U512, ctx: &MontCtx, out: &mut U512) {
    let mut x0 = 0u64; let mut x1 = 0u64; let mut x2 = 0u64;
    unsafe {
        asm!(
            "mov rdx, [{a_ptr} + 0]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mov {plo}, 0",
            "adox {t1}, {plo}",
            "mov {t2}, 0",
            "adcx {t2}, {plo}",
            "adox {t2}, {plo}",
            "mov rdx, {t0}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mov {plo}, 0",
            "adox {t1}, {plo}",
            "adcx {t2}, {plo}",
            "adox {t2}, {plo}",
            t0 = inout(reg) x0,
            t1 = inout(reg) x1,
            t2 = inout(reg) x2,
            phi = out(reg) _,
            plo = out(reg) _,
            b_ptr = in(reg) b.as_ptr(),
            n_ptr = in(reg) ctx.n.as_ptr(),
            a_ptr = in(reg) a.as_ptr(),
            out("rdx") _,
            options(nostack)
        );
    }
    let u0: u64 = x1;
    let u1: u64 = x2;
    let (d0, bw0) = u0.overflowing_sub(ctx.n[0]);
    let mut bw: u64 = bw0 as u64;
    let (_, bfin) = u1.overflowing_sub(bw);
    let mask: u64 = 0u64.wrapping_sub(bfin as u64);
    out[0] = (u0 & mask) | (d0 & !mask);
    out[1] = 0;
    out[2] = 0;
    out[3] = 0;
    out[4] = 0;
    out[5] = 0;
    out[6] = 0;
    out[7] = 0;
}

#[inline(never)]
fn mmul_asm_2(a: &U512, b: &U512, ctx: &MontCtx, out: &mut U512) {
    let mut x0 = 0u64; let mut x1 = 0u64; let mut x2 = 0u64; let mut x3 = 0u64;
    unsafe {
        asm!(
            "mov rdx, [{a_ptr} + 0]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mov {plo}, 0",
            "adox {t2}, {plo}",
            "mov {t3}, 0",
            "adcx {t3}, {plo}",
            "adox {t3}, {plo}",
            "mov rdx, {t0}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mov {plo}, 0",
            "adox {t2}, {plo}",
            "adcx {t3}, {plo}",
            "adox {t3}, {plo}",
            "mov rdx, [{a_ptr} + 8]",
            "xor {phi}, {phi}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mov {plo}, 0",
            "adox {t3}, {plo}",
            "mov {t0}, 0",
            "adcx {t0}, {plo}",
            "adox {t0}, {plo}",
            "mov rdx, {t1}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mov {plo}, 0",
            "adox {t3}, {plo}",
            "adcx {t0}, {plo}",
            "adox {t0}, {plo}",
            t0 = inout(reg) x0,
            t1 = inout(reg) x1,
            t2 = inout(reg) x2,
            t3 = inout(reg) x3,
            phi = out(reg) _,
            plo = out(reg) _,
            b_ptr = in(reg) b.as_ptr(),
            n_ptr = in(reg) ctx.n.as_ptr(),
            a_ptr = in(reg) a.as_ptr(),
            out("rdx") _,
            options(nostack)
        );
    }
    let u0: u64 = x2;
    let u1: u64 = x3;
    let u2: u64 = x0;
    let (d0, bw0) = u0.overflowing_sub(ctx.n[0]);
    let mut bw: u64 = bw0 as u64;
    let (t1a, b1a) = u1.overflowing_sub(ctx.n[1]);
    let (d1, b1b) = t1a.overflowing_sub(bw);
    bw = (b1a as u64) | (b1b as u64);
    let (_, bfin) = u2.overflowing_sub(bw);
    let mask: u64 = 0u64.wrapping_sub(bfin as u64);
    out[0] = (u0 & mask) | (d0 & !mask);
    out[1] = (u1 & mask) | (d1 & !mask);
    out[2] = 0;
    out[3] = 0;
    out[4] = 0;
    out[5] = 0;
    out[6] = 0;
    out[7] = 0;
}

#[inline(never)]
fn mmul_asm_3(a: &U512, b: &U512, ctx: &MontCtx, out: &mut U512) {
    let mut x0 = 0u64; let mut x1 = 0u64; let mut x2 = 0u64; let mut x3 = 0u64; let mut x4 = 0u64;
    unsafe {
        asm!(
            "mov rdx, [{a_ptr} + 0]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mov {plo}, 0",
            "adox {t3}, {plo}",
            "mov {t4}, 0",
            "adcx {t4}, {plo}",
            "adox {t4}, {plo}",
            "mov rdx, {t0}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mov {plo}, 0",
            "adox {t3}, {plo}",
            "adcx {t4}, {plo}",
            "adox {t4}, {plo}",
            "mov rdx, [{a_ptr} + 8]",
            "xor {phi}, {phi}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mov {plo}, 0",
            "adox {t4}, {plo}",
            "mov {t0}, 0",
            "adcx {t0}, {plo}",
            "adox {t0}, {plo}",
            "mov rdx, {t1}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mov {plo}, 0",
            "adox {t4}, {plo}",
            "adcx {t0}, {plo}",
            "adox {t0}, {plo}",
            "mov rdx, [{a_ptr} + 16]",
            "xor {phi}, {phi}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t4}, {plo}",
            "adcx {t0}, {phi}",
            "mov {plo}, 0",
            "adox {t0}, {plo}",
            "mov {t1}, 0",
            "adcx {t1}, {plo}",
            "adox {t1}, {plo}",
            "mov rdx, {t2}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t4}, {plo}",
            "adcx {t0}, {phi}",
            "mov {plo}, 0",
            "adox {t0}, {plo}",
            "adcx {t1}, {plo}",
            "adox {t1}, {plo}",
            t0 = inout(reg) x0,
            t1 = inout(reg) x1,
            t2 = inout(reg) x2,
            t3 = inout(reg) x3,
            t4 = inout(reg) x4,
            phi = out(reg) _,
            plo = out(reg) _,
            b_ptr = in(reg) b.as_ptr(),
            n_ptr = in(reg) ctx.n.as_ptr(),
            a_ptr = in(reg) a.as_ptr(),
            out("rdx") _,
            options(nostack)
        );
    }
    let u0: u64 = x3;
    let u1: u64 = x4;
    let u2: u64 = x0;
    let u3: u64 = x1;
    let (d0, bw0) = u0.overflowing_sub(ctx.n[0]);
    let mut bw: u64 = bw0 as u64;
    let (t1a, b1a) = u1.overflowing_sub(ctx.n[1]);
    let (d1, b1b) = t1a.overflowing_sub(bw);
    bw = (b1a as u64) | (b1b as u64);
    let (t2a, b2a) = u2.overflowing_sub(ctx.n[2]);
    let (d2, b2b) = t2a.overflowing_sub(bw);
    bw = (b2a as u64) | (b2b as u64);
    let (_, bfin) = u3.overflowing_sub(bw);
    let mask: u64 = 0u64.wrapping_sub(bfin as u64);
    out[0] = (u0 & mask) | (d0 & !mask);
    out[1] = (u1 & mask) | (d1 & !mask);
    out[2] = (u2 & mask) | (d2 & !mask);
    out[3] = 0;
    out[4] = 0;
    out[5] = 0;
    out[6] = 0;
    out[7] = 0;
}

#[inline(never)]
fn mmul_asm_4(a: &U512, b: &U512, ctx: &MontCtx, out: &mut U512) {
    let mut x0 = 0u64; let mut x1 = 0u64; let mut x2 = 0u64; let mut x3 = 0u64; let mut x4 = 0u64; let mut x5 = 0u64;
    unsafe {
        asm!(
            "mov rdx, [{a_ptr} + 0]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mov {plo}, 0",
            "adox {t4}, {plo}",
            "mov {t5}, 0",
            "adcx {t5}, {plo}",
            "adox {t5}, {plo}",
            "mov rdx, {t0}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mov {plo}, 0",
            "adox {t4}, {plo}",
            "adcx {t5}, {plo}",
            "adox {t5}, {plo}",
            "mov rdx, [{a_ptr} + 8]",
            "xor {phi}, {phi}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mov {plo}, 0",
            "adox {t5}, {plo}",
            "mov {t0}, 0",
            "adcx {t0}, {plo}",
            "adox {t0}, {plo}",
            "mov rdx, {t1}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mov {plo}, 0",
            "adox {t5}, {plo}",
            "adcx {t0}, {plo}",
            "adox {t0}, {plo}",
            "mov rdx, [{a_ptr} + 16]",
            "xor {phi}, {phi}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t5}, {plo}",
            "adcx {t0}, {phi}",
            "mov {plo}, 0",
            "adox {t0}, {plo}",
            "mov {t1}, 0",
            "adcx {t1}, {plo}",
            "adox {t1}, {plo}",
            "mov rdx, {t2}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t5}, {plo}",
            "adcx {t0}, {phi}",
            "mov {plo}, 0",
            "adox {t0}, {plo}",
            "adcx {t1}, {plo}",
            "adox {t1}, {plo}",
            "mov rdx, [{a_ptr} + 24]",
            "xor {phi}, {phi}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t5}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mov {plo}, 0",
            "adox {t1}, {plo}",
            "mov {t2}, 0",
            "adcx {t2}, {plo}",
            "adox {t2}, {plo}",
            "mov rdx, {t3}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t5}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mov {plo}, 0",
            "adox {t1}, {plo}",
            "adcx {t2}, {plo}",
            "adox {t2}, {plo}",
            t0 = inout(reg) x0,
            t1 = inout(reg) x1,
            t2 = inout(reg) x2,
            t3 = inout(reg) x3,
            t4 = inout(reg) x4,
            t5 = inout(reg) x5,
            phi = out(reg) _,
            plo = out(reg) _,
            b_ptr = in(reg) b.as_ptr(),
            n_ptr = in(reg) ctx.n.as_ptr(),
            a_ptr = in(reg) a.as_ptr(),
            out("rdx") _,
            options(nostack)
        );
    }
    let u0: u64 = x4;
    let u1: u64 = x5;
    let u2: u64 = x0;
    let u3: u64 = x1;
    let u4: u64 = x2;
    let (d0, bw0) = u0.overflowing_sub(ctx.n[0]);
    let mut bw: u64 = bw0 as u64;
    let (t1a, b1a) = u1.overflowing_sub(ctx.n[1]);
    let (d1, b1b) = t1a.overflowing_sub(bw);
    bw = (b1a as u64) | (b1b as u64);
    let (t2a, b2a) = u2.overflowing_sub(ctx.n[2]);
    let (d2, b2b) = t2a.overflowing_sub(bw);
    bw = (b2a as u64) | (b2b as u64);
    let (t3a, b3a) = u3.overflowing_sub(ctx.n[3]);
    let (d3, b3b) = t3a.overflowing_sub(bw);
    bw = (b3a as u64) | (b3b as u64);
    let (_, bfin) = u4.overflowing_sub(bw);
    let mask: u64 = 0u64.wrapping_sub(bfin as u64);
    out[0] = (u0 & mask) | (d0 & !mask);
    out[1] = (u1 & mask) | (d1 & !mask);
    out[2] = (u2 & mask) | (d2 & !mask);
    out[3] = (u3 & mask) | (d3 & !mask);
    out[4] = 0;
    out[5] = 0;
    out[6] = 0;
    out[7] = 0;
}

#[inline(never)]
fn mmul_asm_5(a: &U512, b: &U512, ctx: &MontCtx, out: &mut U512) {
    let mut x0 = 0u64; let mut x1 = 0u64; let mut x2 = 0u64; let mut x3 = 0u64; let mut x4 = 0u64; let mut x5 = 0u64; let mut x6 = 0u64;
    unsafe {
        asm!(
            "mov rdx, [{a_ptr} + 0]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mov {plo}, 0",
            "adox {t5}, {plo}",
            "mov {t6}, 0",
            "adcx {t6}, {plo}",
            "adox {t6}, {plo}",
            "mov rdx, {t0}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mov {plo}, 0",
            "adox {t5}, {plo}",
            "adcx {t6}, {plo}",
            "adox {t6}, {plo}",
            "mov rdx, [{a_ptr} + 8]",
            "xor {phi}, {phi}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mov {plo}, 0",
            "adox {t6}, {plo}",
            "mov {t0}, 0",
            "adcx {t0}, {plo}",
            "adox {t0}, {plo}",
            "mov rdx, {t1}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mov {plo}, 0",
            "adox {t6}, {plo}",
            "adcx {t0}, {plo}",
            "adox {t0}, {plo}",
            "mov rdx, [{a_ptr} + 16]",
            "xor {phi}, {phi}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t6}, {plo}",
            "adcx {t0}, {phi}",
            "mov {plo}, 0",
            "adox {t0}, {plo}",
            "mov {t1}, 0",
            "adcx {t1}, {plo}",
            "adox {t1}, {plo}",
            "mov rdx, {t2}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t6}, {plo}",
            "adcx {t0}, {phi}",
            "mov {plo}, 0",
            "adox {t0}, {plo}",
            "adcx {t1}, {plo}",
            "adox {t1}, {plo}",
            "mov rdx, [{a_ptr} + 24]",
            "xor {phi}, {phi}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t6}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mov {plo}, 0",
            "adox {t1}, {plo}",
            "mov {t2}, 0",
            "adcx {t2}, {plo}",
            "adox {t2}, {plo}",
            "mov rdx, {t3}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t6}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mov {plo}, 0",
            "adox {t1}, {plo}",
            "adcx {t2}, {plo}",
            "adox {t2}, {plo}",
            "mov rdx, [{a_ptr} + 32]",
            "xor {phi}, {phi}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t6}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mov {plo}, 0",
            "adox {t2}, {plo}",
            "mov {t3}, 0",
            "adcx {t3}, {plo}",
            "adox {t3}, {plo}",
            "mov rdx, {t4}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t6}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mov {plo}, 0",
            "adox {t2}, {plo}",
            "adcx {t3}, {plo}",
            "adox {t3}, {plo}",
            t0 = inout(reg) x0,
            t1 = inout(reg) x1,
            t2 = inout(reg) x2,
            t3 = inout(reg) x3,
            t4 = inout(reg) x4,
            t5 = inout(reg) x5,
            t6 = inout(reg) x6,
            phi = out(reg) _,
            plo = out(reg) _,
            b_ptr = in(reg) b.as_ptr(),
            n_ptr = in(reg) ctx.n.as_ptr(),
            a_ptr = in(reg) a.as_ptr(),
            out("rdx") _,
            options(nostack)
        );
    }
    let u0: u64 = x5;
    let u1: u64 = x6;
    let u2: u64 = x0;
    let u3: u64 = x1;
    let u4: u64 = x2;
    let u5: u64 = x3;
    let (d0, bw0) = u0.overflowing_sub(ctx.n[0]);
    let mut bw: u64 = bw0 as u64;
    let (t1a, b1a) = u1.overflowing_sub(ctx.n[1]);
    let (d1, b1b) = t1a.overflowing_sub(bw);
    bw = (b1a as u64) | (b1b as u64);
    let (t2a, b2a) = u2.overflowing_sub(ctx.n[2]);
    let (d2, b2b) = t2a.overflowing_sub(bw);
    bw = (b2a as u64) | (b2b as u64);
    let (t3a, b3a) = u3.overflowing_sub(ctx.n[3]);
    let (d3, b3b) = t3a.overflowing_sub(bw);
    bw = (b3a as u64) | (b3b as u64);
    let (t4a, b4a) = u4.overflowing_sub(ctx.n[4]);
    let (d4, b4b) = t4a.overflowing_sub(bw);
    bw = (b4a as u64) | (b4b as u64);
    let (_, bfin) = u5.overflowing_sub(bw);
    let mask: u64 = 0u64.wrapping_sub(bfin as u64);
    out[0] = (u0 & mask) | (d0 & !mask);
    out[1] = (u1 & mask) | (d1 & !mask);
    out[2] = (u2 & mask) | (d2 & !mask);
    out[3] = (u3 & mask) | (d3 & !mask);
    out[4] = (u4 & mask) | (d4 & !mask);
    out[5] = 0;
    out[6] = 0;
    out[7] = 0;
}

#[inline(never)]
fn mmul_asm_6(a: &U512, b: &U512, ctx: &MontCtx, out: &mut U512) {
    let mut x0 = 0u64; let mut x1 = 0u64; let mut x2 = 0u64; let mut x3 = 0u64; let mut x4 = 0u64; let mut x5 = 0u64; let mut x6 = 0u64; let mut x7 = 0u64;
    unsafe {
        asm!(
            "mov rdx, [{a_ptr} + 0]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 40]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mov {plo}, 0",
            "adox {t6}, {plo}",
            "mov {t7}, 0",
            "adcx {t7}, {plo}",
            "adox {t7}, {plo}",
            "mov rdx, {t0}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 40]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mov {plo}, 0",
            "adox {t6}, {plo}",
            "adcx {t7}, {plo}",
            "adox {t7}, {plo}",
            "mov rdx, [{a_ptr} + 8]",
            "xor {phi}, {phi}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 40]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mov {plo}, 0",
            "adox {t7}, {plo}",
            "mov {t0}, 0",
            "adcx {t0}, {plo}",
            "adox {t0}, {plo}",
            "mov rdx, {t1}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 40]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mov {plo}, 0",
            "adox {t7}, {plo}",
            "adcx {t0}, {plo}",
            "adox {t0}, {plo}",
            "mov rdx, [{a_ptr} + 16]",
            "xor {phi}, {phi}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 40]",
            "adox {t7}, {plo}",
            "adcx {t0}, {phi}",
            "mov {plo}, 0",
            "adox {t0}, {plo}",
            "mov {t1}, 0",
            "adcx {t1}, {plo}",
            "adox {t1}, {plo}",
            "mov rdx, {t2}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 40]",
            "adox {t7}, {plo}",
            "adcx {t0}, {phi}",
            "mov {plo}, 0",
            "adox {t0}, {plo}",
            "adcx {t1}, {plo}",
            "adox {t1}, {plo}",
            "mov rdx, [{a_ptr} + 24]",
            "xor {phi}, {phi}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t7}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 40]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mov {plo}, 0",
            "adox {t1}, {plo}",
            "mov {t2}, 0",
            "adcx {t2}, {plo}",
            "adox {t2}, {plo}",
            "mov rdx, {t3}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t7}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 40]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mov {plo}, 0",
            "adox {t1}, {plo}",
            "adcx {t2}, {plo}",
            "adox {t2}, {plo}",
            "mov rdx, [{a_ptr} + 32]",
            "xor {phi}, {phi}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t7}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 40]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mov {plo}, 0",
            "adox {t2}, {plo}",
            "mov {t3}, 0",
            "adcx {t3}, {plo}",
            "adox {t3}, {plo}",
            "mov rdx, {t4}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t7}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 40]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mov {plo}, 0",
            "adox {t2}, {plo}",
            "adcx {t3}, {plo}",
            "adox {t3}, {plo}",
            "mov rdx, [{a_ptr} + 40]",
            "xor {phi}, {phi}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t7}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 40]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mov {plo}, 0",
            "adox {t3}, {plo}",
            "mov {t4}, 0",
            "adcx {t4}, {plo}",
            "adox {t4}, {plo}",
            "mov rdx, {t5}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t7}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 40]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mov {plo}, 0",
            "adox {t3}, {plo}",
            "adcx {t4}, {plo}",
            "adox {t4}, {plo}",
            t0 = inout(reg) x0,
            t1 = inout(reg) x1,
            t2 = inout(reg) x2,
            t3 = inout(reg) x3,
            t4 = inout(reg) x4,
            t5 = inout(reg) x5,
            t6 = inout(reg) x6,
            t7 = inout(reg) x7,
            phi = out(reg) _,
            plo = out(reg) _,
            b_ptr = in(reg) b.as_ptr(),
            n_ptr = in(reg) ctx.n.as_ptr(),
            a_ptr = in(reg) a.as_ptr(),
            out("rdx") _,
            options(nostack)
        );
    }
    let u0: u64 = x6;
    let u1: u64 = x7;
    let u2: u64 = x0;
    let u3: u64 = x1;
    let u4: u64 = x2;
    let u5: u64 = x3;
    let u6: u64 = x4;
    let (d0, bw0) = u0.overflowing_sub(ctx.n[0]);
    let mut bw: u64 = bw0 as u64;
    let (t1a, b1a) = u1.overflowing_sub(ctx.n[1]);
    let (d1, b1b) = t1a.overflowing_sub(bw);
    bw = (b1a as u64) | (b1b as u64);
    let (t2a, b2a) = u2.overflowing_sub(ctx.n[2]);
    let (d2, b2b) = t2a.overflowing_sub(bw);
    bw = (b2a as u64) | (b2b as u64);
    let (t3a, b3a) = u3.overflowing_sub(ctx.n[3]);
    let (d3, b3b) = t3a.overflowing_sub(bw);
    bw = (b3a as u64) | (b3b as u64);
    let (t4a, b4a) = u4.overflowing_sub(ctx.n[4]);
    let (d4, b4b) = t4a.overflowing_sub(bw);
    bw = (b4a as u64) | (b4b as u64);
    let (t5a, b5a) = u5.overflowing_sub(ctx.n[5]);
    let (d5, b5b) = t5a.overflowing_sub(bw);
    bw = (b5a as u64) | (b5b as u64);
    let (_, bfin) = u6.overflowing_sub(bw);
    let mask: u64 = 0u64.wrapping_sub(bfin as u64);
    out[0] = (u0 & mask) | (d0 & !mask);
    out[1] = (u1 & mask) | (d1 & !mask);
    out[2] = (u2 & mask) | (d2 & !mask);
    out[3] = (u3 & mask) | (d3 & !mask);
    out[4] = (u4 & mask) | (d4 & !mask);
    out[5] = (u5 & mask) | (d5 & !mask);
    out[6] = 0;
    out[7] = 0;
}

#[inline(never)]
fn mmul_asm_7(a: &U512, b: &U512, ctx: &MontCtx, out: &mut U512) {
    let mut x0 = 0u64; let mut x1 = 0u64; let mut x2 = 0u64; let mut x3 = 0u64; let mut x4 = 0u64; let mut x5 = 0u64; let mut x6 = 0u64; let mut x7 = 0u64; let mut x8 = 0u64;
    unsafe {
        asm!(
            "mov rdx, [{a_ptr} + 0]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 40]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 48]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mov {plo}, 0",
            "adox {t7}, {plo}",
            "mov {t8}, 0",
            "adcx {t8}, {plo}",
            "adox {t8}, {plo}",
            "mov rdx, {t0}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 40]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 48]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mov {plo}, 0",
            "adox {t7}, {plo}",
            "adcx {t8}, {plo}",
            "adox {t8}, {plo}",
            "mov rdx, [{a_ptr} + 8]",
            "xor {phi}, {phi}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 40]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 48]",
            "adox {t7}, {plo}",
            "adcx {t8}, {phi}",
            "mov {plo}, 0",
            "adox {t8}, {plo}",
            "mov {t0}, 0",
            "adcx {t0}, {plo}",
            "adox {t0}, {plo}",
            "mov rdx, {t1}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 40]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 48]",
            "adox {t7}, {plo}",
            "adcx {t8}, {phi}",
            "mov {plo}, 0",
            "adox {t8}, {plo}",
            "adcx {t0}, {plo}",
            "adox {t0}, {plo}",
            "mov rdx, [{a_ptr} + 16]",
            "xor {phi}, {phi}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 40]",
            "adox {t7}, {plo}",
            "adcx {t8}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 48]",
            "adox {t8}, {plo}",
            "adcx {t0}, {phi}",
            "mov {plo}, 0",
            "adox {t0}, {plo}",
            "mov {t1}, 0",
            "adcx {t1}, {plo}",
            "adox {t1}, {plo}",
            "mov rdx, {t2}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 40]",
            "adox {t7}, {plo}",
            "adcx {t8}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 48]",
            "adox {t8}, {plo}",
            "adcx {t0}, {phi}",
            "mov {plo}, 0",
            "adox {t0}, {plo}",
            "adcx {t1}, {plo}",
            "adox {t1}, {plo}",
            "mov rdx, [{a_ptr} + 24]",
            "xor {phi}, {phi}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t7}, {plo}",
            "adcx {t8}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 40]",
            "adox {t8}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 48]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mov {plo}, 0",
            "adox {t1}, {plo}",
            "mov {t2}, 0",
            "adcx {t2}, {plo}",
            "adox {t2}, {plo}",
            "mov rdx, {t3}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t7}, {plo}",
            "adcx {t8}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 40]",
            "adox {t8}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 48]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mov {plo}, 0",
            "adox {t1}, {plo}",
            "adcx {t2}, {plo}",
            "adox {t2}, {plo}",
            "mov rdx, [{a_ptr} + 32]",
            "xor {phi}, {phi}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t7}, {plo}",
            "adcx {t8}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t8}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 40]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 48]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mov {plo}, 0",
            "adox {t2}, {plo}",
            "mov {t3}, 0",
            "adcx {t3}, {plo}",
            "adox {t3}, {plo}",
            "mov rdx, {t4}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t4}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t4}, {plo}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t7}, {plo}",
            "adcx {t8}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t8}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 40]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 48]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mov {plo}, 0",
            "adox {t2}, {plo}",
            "adcx {t3}, {plo}",
            "adox {t3}, {plo}",
            "mov rdx, [{a_ptr} + 40]",
            "xor {phi}, {phi}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t7}, {plo}",
            "adcx {t8}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t8}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 40]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 48]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mov {plo}, 0",
            "adox {t3}, {plo}",
            "mov {t4}, 0",
            "adcx {t4}, {plo}",
            "adox {t4}, {plo}",
            "mov rdx, {t5}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t5}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t5}, {plo}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t7}, {plo}",
            "adcx {t8}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t8}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 40]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 48]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mov {plo}, 0",
            "adox {t3}, {plo}",
            "adcx {t4}, {plo}",
            "adox {t4}, {plo}",
            "mov rdx, [{a_ptr} + 48]",
            "xor {phi}, {phi}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 0]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 8]",
            "adox {t7}, {plo}",
            "adcx {t8}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 16]",
            "adox {t8}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 24]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 32]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 40]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{b_ptr} + 48]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mov {plo}, 0",
            "adox {t4}, {plo}",
            "mov {t5}, 0",
            "adcx {t5}, {plo}",
            "adox {t5}, {plo}",
            "mov rdx, {t6}",
            "imul rdx, [{n_ptr} + 64]",
            "xor {phi}, {phi}",
            "adcx {t6}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 0]",
            "adox {t6}, {plo}",
            "adcx {t7}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 8]",
            "adox {t7}, {plo}",
            "adcx {t8}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 16]",
            "adox {t8}, {plo}",
            "adcx {t0}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 24]",
            "adox {t0}, {plo}",
            "adcx {t1}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 32]",
            "adox {t1}, {plo}",
            "adcx {t2}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 40]",
            "adox {t2}, {plo}",
            "adcx {t3}, {phi}",
            "mulx {phi}, {plo}, [{n_ptr} + 48]",
            "adox {t3}, {plo}",
            "adcx {t4}, {phi}",
            "mov {plo}, 0",
            "adox {t4}, {plo}",
            "adcx {t5}, {plo}",
            "adox {t5}, {plo}",
            t0 = inout(reg) x0,
            t1 = inout(reg) x1,
            t2 = inout(reg) x2,
            t3 = inout(reg) x3,
            t4 = inout(reg) x4,
            t5 = inout(reg) x5,
            t6 = inout(reg) x6,
            t7 = inout(reg) x7,
            t8 = inout(reg) x8,
            phi = out(reg) _,
            plo = out(reg) _,
            b_ptr = in(reg) b.as_ptr(),
            n_ptr = in(reg) ctx.n.as_ptr(),
            a_ptr = in(reg) a.as_ptr(),
            out("rdx") _,
            options(nostack)
        );
    }
    let u0: u64 = x7;
    let u1: u64 = x8;
    let u2: u64 = x0;
    let u3: u64 = x1;
    let u4: u64 = x2;
    let u5: u64 = x3;
    let u6: u64 = x4;
    let u7: u64 = x5;
    let (d0, bw0) = u0.overflowing_sub(ctx.n[0]);
    let mut bw: u64 = bw0 as u64;
    let (t1a, b1a) = u1.overflowing_sub(ctx.n[1]);
    let (d1, b1b) = t1a.overflowing_sub(bw);
    bw = (b1a as u64) | (b1b as u64);
    let (t2a, b2a) = u2.overflowing_sub(ctx.n[2]);
    let (d2, b2b) = t2a.overflowing_sub(bw);
    bw = (b2a as u64) | (b2b as u64);
    let (t3a, b3a) = u3.overflowing_sub(ctx.n[3]);
    let (d3, b3b) = t3a.overflowing_sub(bw);
    bw = (b3a as u64) | (b3b as u64);
    let (t4a, b4a) = u4.overflowing_sub(ctx.n[4]);
    let (d4, b4b) = t4a.overflowing_sub(bw);
    bw = (b4a as u64) | (b4b as u64);
    let (t5a, b5a) = u5.overflowing_sub(ctx.n[5]);
    let (d5, b5b) = t5a.overflowing_sub(bw);
    bw = (b5a as u64) | (b5b as u64);
    let (t6a, b6a) = u6.overflowing_sub(ctx.n[6]);
    let (d6, b6b) = t6a.overflowing_sub(bw);
    bw = (b6a as u64) | (b6b as u64);
    let (_, bfin) = u7.overflowing_sub(bw);
    let mask: u64 = 0u64.wrapping_sub(bfin as u64);
    out[0] = (u0 & mask) | (d0 & !mask);
    out[1] = (u1 & mask) | (d1 & !mask);
    out[2] = (u2 & mask) | (d2 & !mask);
    out[3] = (u3 & mask) | (d3 & !mask);
    out[4] = (u4 & mask) | (d4 & !mask);
    out[5] = (u5 & mask) | (d5 & !mask);
    out[6] = (u6 & mask) | (d6 & !mask);
    out[7] = 0;
}

#[inline(always)]
fn mmul_to<const K: usize>(a: &U512, b: &U512, ctx: &MontCtx, out: &mut U512) {
    match K {
        1 => mmul_asm_1(a, b, ctx, out),
        2 => mmul_asm_2(a, b, ctx, out),
        3 => mmul_asm_3(a, b, ctx, out),
        4 => mmul_asm_4(a, b, ctx, out),
        5 => mmul_asm_5(a, b, ctx, out),
        6 => mmul_asm_6(a, b, ctx, out),
        _ => mmul_asm_7(a, b, ctx, out),
    }
}

#[inline(always)]
fn mmul_val<const K: usize>(a: &U512, b: &U512, ctx: &MontCtx) -> U512 {
    let mut out = [0u64; 8];
    mmul_to::<K>(a, b, ctx, &mut out);
    out
}

#[inline(always)]
fn to_mont_k<const K: usize>(a: &U512, ctx: &MontCtx) -> U512 {
    mmul_val::<K>(a, &ctx.r2, ctx)
}

#[inline(always)]
fn from_mont_k<const K: usize>(a: &U512, ctx: &MontCtx) -> U512 {
    mmul_val::<K>(a, &ONE, ctx)
}

macro_rules! dispatch_k {
    ($k:expr, $func:ident ( $($arg:expr),* )) => {
        match $k {
            1 => $func::<1>($($arg),*),
            2 => $func::<2>($($arg),*),
            3 => $func::<3>($($arg),*),
            4 => $func::<4>($($arg),*),
            5 => $func::<5>($($arg),*),
            6 => $func::<6>($($arg),*),
            _ => $func::<7>($($arg),*),
        }
    };
}

// Montgomery-domain 4-bit window left-to-right exponentiation (all products mont_mul).
#[inline]
fn mod_pow_mont_k<const K: usize>(base_m: &U512, exp: &U512, ctx: &MontCtx) -> U512 {
    let mut table: [U512; 16] = [ZERO; 16];
    table[0] = ctx.one_mont;
    table[1] = *base_m;
    for i in 2..16 {
        table[i] = mmul_val::<K>(&table[i - 1], base_m, ctx);
    }
    let bits = bitlen_u512(exp);
    if bits == 0 {
        return ctx.one_mont;
    }
    // Top nibble index (0..107 for <=427 bits)
    let top_nib = ((bits - 1) / 4) as i32;
    let get_nib = |ni: usize| -> usize {
        let shift = ni * 4;
        let limb = shift / 64;
        let off = shift % 64;
        let mut v = (exp[limb] >> off) as usize;
        if off > 60 && limb + 1 < 8 {
            v |= (exp[limb + 1] << (64 - off)) as usize;
        }
        v & 15
    };
    let first = get_nib(top_nib as usize);
    let mut res = table[first];
    let mut ni = top_nib - 1;
    while ni >= 0 {
        for _ in 0..4 {
            res = mmul_val::<K>(&res, &res, ctx);
        }
        let nib = get_nib(ni as usize);
        if nib != 0 {
            res = mmul_val::<K>(&res, &table[nib], ctx);
        }
        ni -= 1;
    }
    res
}

// Small u64 exponent Montgomery powmod (for Pollard p-1 prime powers).
#[inline]
fn mod_pow_u64_mont_k<const K: usize>(base_m: &U512, mut e: u64, ctx: &MontCtx) -> U512 {
    if e == 0 {
        return ctx.one_mont;
    }
    let hb = 63 - e.leading_zeros();
    let mut res = *base_m;
    let mut i = hb;
    while i > 0 {
        i -= 1;
        res = mmul_val::<K>(&res, &res, ctx);
        if ((e >> i) & 1) != 0 {
            res = mmul_val::<K>(&res, base_m, ctx);
        }
    }
    e = 0;
    let _ = e;
    res
}

// Miller-Rabin with the 24 fixed bases. Counts only bases actually executed (a >= 2).
fn is_prime_k<const K: usize>(n: &U512, is_prime_tbl: &[u8], stats: &mut Stats) -> bool {
    if cmp_u512(n, &from_u64(2)) == Ordering::Less {
        return false;
    }
    if cmp_u512(n, &from_u64(2000)) != Ordering::Greater {
        return is_prime_tbl[n[0] as usize] != 0;
    }
    if (n[0] & 1) == 0 {
        return false;
    }
    // Quick small-prime sieve filter (first 16 primes) to reject small-factor composites cheaply
    for &p in [3u64, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47].iter() {
        if n[0] == p && n[1..].iter().all(|&x| x == 0) {
            return true;
        }
        let (_, r) = div_rem_u64(n, p);
        if r == 0 {
            stats.trial_divisions += 1;
            return false;
        }
        stats.trial_divisions += 1;
    }

    let ctx = mont_init(*n);
    let nm1 = sub_raw(n, &ONE);
    let s = ctz_u512(&nm1);
    let d = shr_bits(&nm1, s);
    let n_fits_u64 = n[1..].iter().all(|&x| x == 0);
    for bi in 0..24 {
        let base = MR_BASES[bi];
        let a_mod = if n_fits_u64 { base % n[0] } else { base };
        if a_mod < 2 {
            continue;
        }
        stats.mr_tests += 1;
        let am = to_mont_k::<K>(&from_u64(a_mod), &ctx);
        let mut x = mod_pow_mont_k::<K>(&am, &d, &ctx);
        if cmp_u512(&x, &ctx.one_mont) == Ordering::Equal || cmp_u512(&x, &ctx.nm1_mont) == Ordering::Equal {
            continue;
        }
        let mut ok = false;
        let mut j = 0u32;
        while j + 1 < s {
            x = mmul_val::<K>(&x, &x, &ctx);
            if cmp_u512(&x, &ctx.nm1_mont) == Ordering::Equal {
                ok = true;
                break;
            }
            if cmp_u512(&x, &ctx.one_mont) == Ordering::Equal {
                return false;
            }
            j += 1;
        }
        if !ok {
            return false;
        }
    }
    true
}

#[derive(Clone, Copy, Debug, Default)]
struct Stats {
    rho_steps: u64,
    rho_attempts: u64,
    gcd_calls: u64,
    mr_tests: u64,
    trial_divisions: u64,
    pm1_hits: u64,
    pollard_finds: u64,
    ecm_curves: u64,
    ecm_s1_hits: u64,
    ecm_s2_hits: u64,
    max_b1_used: u64,
}

#[inline]
fn splitmix_next(state: &mut u64) -> u64 {
    *state = state.wrapping_add(0x9E3779B97F4A7C15);
    let mut z = *state;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
    z ^ (z >> 31)
}

// One Brent attempt in Montgomery domain. Returns (Option<factor>, rho_steps, gcd_calls).
#[inline]
fn pollard_attempt_k<const K: usize>(
    n: &U512,
    ctx: &MontCtx,
    m_batch: u64,
    step_cap: u64,
    rng: &mut u64,
) -> (Option<U512>, u64, u64) {
    let c_rand = splitmix_next(rng);
    let y_rand = splitmix_next(rng);
    let mut c_small = (c_rand % 1_000_000_000u64) + 1;
    let n_low = n[0];
    if n[1..].iter().all(|&x| x == 0) && n_low > 3 {
        c_small = (c_small % (n_low - 1)) + 1;
    }
    let c_mont = to_mont_k::<K>(&from_u64(c_small), ctx);
    let mut y = to_mont_k::<K>(&from_u64((y_rand % 1_000_000_000u64) + 2), ctx);
    let mut r: u64 = 1;
    let mut steps: u64 = 0;
    let mut gcds: u64 = 0;
    let mut x = y;
    let mut ys = y;
    let mut q = ctx.one_mont;

    while steps < step_cap {
        x = y;
        // Walk r steps without gcd batching
        let rem_cap = step_cap - steps;
        let walk = if r < rem_cap { r } else { rem_cap };
        for _ in 0..walk {
            let mut sq = ZERO;
            mmul_to::<K>(&y, &y, ctx, &mut sq);
            y = add_mod_k::<K>(&sq, &c_mont, &n);
        }
        steps += walk;
        if walk < r || steps >= step_cap {
            break;
        }

        let mut k_off: u64 = 0;
        let mut g = ONE;
        while k_off < r && !gt_one(&g) {
            ys = y;
            let rem2 = step_cap - steps;
            let lim0 = if (r - k_off) < m_batch { r - k_off } else { m_batch };
            let lim = if lim0 < rem2 { lim0 } else { rem2 };
            for _ in 0..lim {
                let mut sq = ZERO;
                mmul_to::<K>(&y, &y, ctx, &mut sq);
                y = add_mod_k::<K>(&sq, &c_mont, &n);
                let diff = sub_mod_k::<K>(&x, &y, &n);
                q = mmul_val::<K>(&q, &diff, ctx);
            }
            steps += lim;
            g = gcd_u512(&q, &n);
            gcds += 1;
            k_off += m_batch;
        }

        if !gt_one(&g) {
            r = r.wrapping_mul(2);
            if r > (1u64 << 40) {
                r = 1u64 << 20;
            }
            continue;
        }

        if cmp_u512(&g, n) != Ordering::Equal {
            if gt_one(&g) && cmp_u512(&g, n) == Ordering::Less {
                return (Some(g), steps, gcds);
            }
            break;
        }

        // g == n: backtrack from ys
        let mut yb = ys;
        let max_back = m_batch + 4;
        for _ in 0..max_back {
            if steps >= step_cap {
                break;
            }
            let sq = mmul_val::<K>(&yb, &yb, ctx);
            yb = add_mod_k::<K>(&sq, &c_mont, &n);
            let diff = sub_mod_k::<K>(&x, &yb, &n);
            let gb = gcd_u512(&diff, &n);
            gcds += 1;
            steps += 1;
            if gt_one(&gb) {
                if cmp_u512(&gb, n) == Ordering::Less {
                    return (Some(gb), steps, gcds);
                }
                break;
            }
        }
        break;
    }
    (None, steps, gcds)
}

fn pollard_brent_k<const K: usize>(
    n: &U512,
    ctx: &MontCtx,
    m_batch: u64,
    total_step_budget: u64,
    attempt_step_cap: u64,
    max_attempts: u64,
    rng: &mut u64,
    stats: &mut Stats,
) -> Option<U512> {
    let mut total_steps = 0u64;
    let mut total_gcds = 0u64;
    let mut attempts = 0u64;
    let mut found = None;
    while attempts < max_attempts && total_steps < total_step_budget {
        let rem_budget = total_step_budget - total_steps;
        let cap = if rem_budget < attempt_step_cap { rem_budget } else { attempt_step_cap };
        attempts += 1;
        let (res, st, gc) = pollard_attempt_k::<K>(n, ctx, m_batch, cap, rng);
        total_steps += st;
        total_gcds += gc;
        if let Some(g) = res {
            found = Some(g);
            break;
        }
    }
    stats.rho_steps += total_steps;
    stats.gcd_calls += total_gcds;
    stats.rho_attempts += attempts;
    found
}

fn pollard_find_k<const K: usize>(
    n: &U512,
    m_batch: u64,
    total_step_budget: u64,
    attempt_step_cap: u64,
    max_attempts: u64,
    rng: &mut u64,
    stats: &mut Stats,
) -> Option<U512> {
    if (n[0] & 1) == 0 {
        return Some(from_u64(2));
    }
    let ctx = mont_init(*n);
    let res = pollard_brent_k::<K>(n, &ctx, m_batch, total_step_budget, attempt_step_cap, max_attempts, rng, stats);
    if let Some(g) = res {
        stats.pollard_finds += 1;
    }
    res
}

fn pollard_brent_entry(
    n: &U512,
    m_batch: u64,
    total_step_budget: u64,
    attempt_step_cap: u64,
    max_attempts: u64,
    rng: &mut u64,
    stats: &mut Stats,
) -> Option<U512> {
    let k = nlimbs_u512(n);
    dispatch_k!(k, pollard_find_k(n, m_batch, total_step_budget, attempt_step_cap, max_attempts, rng, stats))
}

// Pollard p-1 Stage 1 in Montgomery domain (base a=2). Returns (factor_opt, overshot).
fn pm1_once_k<const K: usize>(
    n: &U512,
    b1: u64,
    primes: &[u64],
    stats: &mut Stats,
) -> (Option<U512>, bool, u64) {
    let ctx = mont_init(*n);
    let mut a = to_mont_k::<K>(&from_u64(2), &ctx);
    let mut count: u64 = 0;
    let mut gcds: u64 = 0;
    let mut result: Option<U512> = None;
    let mut overshot = false;
    for &p in primes {
        if p > b1 {
            break;
        }
        let mut q = p;
        while q <= b1 {
            a = mod_pow_u64_mont_k::<K>(&a, q, &ctx);
            count += 1;
            if (count & 31) == 0 {
                let diff = sub_mod_k::<K>(&a, &ctx.one_mont, &n);
                let g = gcd_u512(&diff, &n);
                gcds += 1;
                if gt_one(&g) {
                    if cmp_u512(&g, n) == Ordering::Less {
                        result = Some(g);
                    } else {
                        overshot = true;
                    }
                    break;
                }
            }
            if q > b1 / p {
                break;
            }
            q *= p;
        }
        if result.is_some() || overshot {
            break;
        }
    }
    if result.is_none() && !overshot {
        let diff = sub_mod_k::<K>(&a, &ctx.one_mont, &n);
        let g = gcd_u512(&diff, &n);
        gcds += 1;
        if gt_one(&g) && cmp_u512(&g, n) == Ordering::Less {
            result = Some(g);
        } else if cmp_u512(&g, n) == Ordering::Equal && gt_one(&g) {
            overshot = true;
        }
    }
    stats.gcd_calls += gcds;
    (result, overshot, count)
}

fn pollard_pm1_entry(
    n: &U512,
    b1: u64,
    primes: &[u64],
    stats: &mut Stats,
    progress: bool,
) -> Option<U512> {
    let k = nlimbs_u512(n);
    let mut used_b1 = b1;
    let (mut g, mut overshot, _) = dispatch_k!(k, pm1_once_k(n, used_b1, primes, stats));
    if overshot && b1 > 2000 {
        // Retry once with a smaller B1 to avoid simultaneous smoothness overshoot
        let b1_retry = (b1 / 4).max(500);
        used_b1 = b1_retry;
        stats.max_b1_used = stats.max_b1_used.max(used_b1);
        let (g2, _, _) = dispatch_k!(k, pm1_once_k(n, used_b1, primes, stats));
        g = g2;
    } else {
        stats.max_b1_used = stats.max_b1_used.max(used_b1);
    }
    if progress {
        let found = g.is_some();
        let mut line = format!("FBPROG {{\"method\":\"pm1\",\"b1\":{},\"found\":{}", b1, if found { "true" } else { "false" });
        if let Some(f) = &g {
            line.push_str(&format!(",\"factorDigits\":{}", decimal_digits(f)));
        }
        line.push_str("}\n");
        let stderr = std::io::stderr();
        let mut lock = stderr.lock();
        let _ = lock.write_all(line.as_bytes());
        let _ = lock.flush();
    }
    g
}

// ---- ECM Stage 1 + Stage 2 (BSGS) in Montgomery domain ----

#[derive(Clone, Copy)]
struct EPoint {
    x: U512,
    z: U512,
}

#[inline(always)]
fn xadd_k<const K: usize>(p: &EPoint, q: &EPoint, d: &EPoint, ctx: &MontCtx) -> EPoint {
    // D is difference point (P - Q or Q - P). All coordinates kept in [0, n) in Montgomery domain.
    let n = &ctx.n;
    let u1 = add_mod_k::<K>(&p.x, &p.z, n);
    let u2 = sub_mod_k::<K>(&p.x, &p.z, n);
    let v1 = add_mod_k::<K>(&q.x, &q.z, n);
    let v2 = sub_mod_k::<K>(&q.x, &q.z, n);
    let da = mmul_val::<K>(&v2, &u1, ctx);
    let cb = mmul_val::<K>(&v1, &u2, ctx);
    let s = add_mod_k::<K>(&da, &cb, n);
    let dd = sub_mod_k::<K>(&da, &cb, n);
    let s2 = mmul_val::<K>(&s, &s, ctx);
    let d2 = mmul_val::<K>(&dd, &dd, ctx);
    let x = mmul_val::<K>(&d.z, &s2, ctx);
    let z = mmul_val::<K>(&d.x, &d2, ctx);
    EPoint { x, z }
}

#[inline(always)]
fn xdbl_coords_k<const K: usize>(px: &U512, pz: &U512, a24_m: &U512, ctx: &MontCtx) -> EPoint {
    let n = &ctx.n;
    let a = add_mod_k::<K>(px, pz, n);
    let b = sub_mod_k::<K>(px, pz, n);
    let aa = mmul_val::<K>(&a, &a, ctx);
    let bb = mmul_val::<K>(&b, &b, ctx);
    let e = sub_mod_k::<K>(&aa, &bb, n);
    let x2 = mmul_val::<K>(&aa, &bb, ctx);
    let a24e = mmul_val::<K>(a24_m, &e, ctx);
    let t = add_mod_k::<K>(&bb, &a24e, n);
    let z2 = mmul_val::<K>(&e, &t, ctx);
    EPoint { x: x2, z: z2 }
}

#[inline(always)]
fn xdbl_k<const K: usize>(p: &EPoint, a24_m: &U512, ctx: &MontCtx) -> EPoint {
    xdbl_coords_k::<K>(&p.x, &p.z, a24_m, ctx)
}

// Canonical Montgomery ladder step preserving R1 - R0 = D:
// sum = R0 + R1; bit==1 -> (sum, 2*R1); bit==0 -> (2*R0, sum).
#[inline(always)]
fn ladder_step_k<const K: usize>(r0: &EPoint, r1: &EPoint, d: &EPoint, a24_m: &U512, bit: u64, ctx: &MontCtx) -> (EPoint, EPoint) {
    let sum = xadd_k::<K>(r0, r1, d, ctx);
    // Select which point to double (R1 when bit=1, R0 when bit=0) branchlessly
    let xb = select_u512_k::<K>(bit, &r1.x, &r0.x);
    let zb = select_u512_k::<K>(bit, &r1.z, &r0.z);
    let dbl = xdbl_coords_k::<K>(&xb, &zb, a24_m, ctx);
    let nr0 = EPoint {
        x: select_u512_k::<K>(bit, &sum.x, &dbl.x),
        z: select_u512_k::<K>(bit, &sum.z, &dbl.z),
    };
    let nr1 = EPoint {
        x: select_u512_k::<K>(bit, &dbl.x, &sum.x),
        z: select_u512_k::<K>(bit, &dbl.z, &sum.z),
    };
    (nr0, nr1)
}

#[inline(never)]
fn scalar_mul_x_k<const K: usize>(k: u64, p: &EPoint, a24_m: &U512, ctx: &MontCtx) -> EPoint {
    if k == 0 {
        return EPoint { x: ctx.one_mont, z: ZERO };
    }
    if k == 1 {
        return *p;
    }
    let d = *p;
    let mut r0 = *p;
    let mut r1 = xdbl_k::<K>(&r0, a24_m, ctx);
    let hb = 63 - k.leading_zeros();
    let mut i = hb;
    while i > 0 {
        i -= 1;
        let bit = (k >> i) & 1;
        let (nr0, nr1) = ladder_step_k::<K>(&r0, &r1, &d, a24_m, bit, ctx);
        r0 = nr0;
        r1 = nr1;
    }
    r0
}

fn suyama_curve_k<const K: usize>(sigma: u64, ctx: &MontCtx, gcd_stats: &mut u64) -> Result<(EPoint, U512), Option<U512>> {
    let n = &ctx.n;
    let sm = to_mont_k::<K>(&from_u64(sigma), ctx);
    let five_m = to_mont_k::<K>(&from_u64(5), ctx);
    let u = sub_mod_k::<K>(&mmul_val::<K>(&sm, &sm, ctx), &five_m, n); // sigma^2 - 5 mod n (Mont)
    let v = to_mont_k::<K>(&from_u64(sigma.wrapping_mul(4)), ctx); // 4*sigma (Mont)

    let uu = mmul_val::<K>(&u, &u, ctx);
    let u3 = mmul_val::<K>(&uu, &u, ctx);
    let vv = mmul_val::<K>(&v, &v, ctx);
    let v3 = mmul_val::<K>(&vv, &v, ctx);

    let vu = sub_mod_k::<K>(&v, &u, n);
    let vu2 = mmul_val::<K>(&vu, &vu, ctx);
    let vu3 = mmul_val::<K>(&vu2, &vu, ctx);

    // 3u + v = u + u + (u + v) via modular additions
    let u2 = add_mod_k::<K>(&u, &u, n);
    let three_u = add_mod_k::<K>(&u2, &u, n);
    let num = mmul_val::<K>(&vu3, &add_mod_k::<K>(&three_u, &v, n), ctx);

    // den = 16 * u3 * v (Mont)
    let u3v = mmul_val::<K>(&u3, &v, ctx);
    let mut den = u3v;
    for _ in 0..4 {
        den = add_mod_k::<K>(&den, &den, n);
    }

    let g = gcd_u512(&den, n);
    *gcd_stats += 1;
    if gt_one(&g) {
        if cmp_u512(&g, n) == Ordering::Less {
            return Err(Some(g));
        }
        return Err(None);
    }
    let den_norm = from_mont_k::<K>(&den, ctx);
    let (g2, inv_norm) = mod_inv_binary(&den_norm, n);
    *gcd_stats += 1;
    if cmp_u512(&g2, &ONE) != Ordering::Equal {
        if gt_one(&g2) && cmp_u512(&g2, n) == Ordering::Less {
            return Err(Some(g2));
        }
        return Err(None);
    }
    let inv_m = to_mont_k::<K>(&inv_norm, ctx);
    let a24_m = mmul_val::<K>(&num, &inv_m, ctx);
    Ok((EPoint { x: u3, z: v3 }, a24_m))
}

fn ecm_level_k<const K: usize>(
    n: &U512,
    b1: u64,
    b2: u64,
    max_curves: u64,
    sigma_cursor: &mut u64,
    primes: &[u64],
    progress: bool,
    stats: &mut Stats,
) -> (Option<(U512, u32)>, u64) {
    let ctx = mont_init(*n);
    stats.max_b1_used = stats.max_b1_used.max(b1);

    // Precompute prime powers up to B1 once per level
    let mut pps: Vec<u64> = Vec::new();
    for &p in primes {
        if p > b1 {
            break;
        }
        let mut q = p;
        while q <= b1 {
            pps.push(q);
            if q > b1 / p {
                break;
            }
            q *= p;
        }
    }

    let diff_b = if b2 > b1 { b2 - b1 } else { 1000 };
    let m = (((diff_b.max(1000)) as f64).sqrt().round() as u64).max(64).min(500_000) as usize;
    let m_u64 = m as u64;

    let gi_chunk = 32usize;
    let mut bx = vec![ZERO; m + 1];
    let mut bz = vec![ZERO; m + 1];
    let mut baby_x = vec![ZERO; m + 1];
    let mut prefix = vec![ZERO; std::cmp::max(m, gi_chunk) + 1];
    let mut ch_x = vec![ZERO; gi_chunk];
    let mut ch_z = vec![ZERO; gi_chunk];
    let mut ch_gx = vec![ZERO; gi_chunk];

    let mut curves_done = 0u64;
    let mut last_prog = Instant::now();
    let stderr = std::io::stderr();

    let mut sigma = *sigma_cursor;
    for _c in 1..=max_curves {
        curves_done += 1;
        stats.ecm_curves += 1;
        let cur_sigma = sigma;
        *sigma_cursor = sigma.wrapping_add(7);
        sigma = sigma.wrapping_add(7);

        let mut gcds_local = 0u64;
        let curve_res: Option<(U512, u32)> = (|| {
            let (mut qpt, a24_m) = match suyama_curve_k::<K>(cur_sigma, &ctx, &mut gcds_local) {
                Ok(v) => v,
                Err(fopt) => {
                    return fopt.map(|g| (g, 1));
                }
            };

            // Stage 1: Q <- [pps]Q
            for &qpow in &pps {
                qpt = scalar_mul_x_k::<K>(qpow, &qpt, &a24_m, &ctx);
            }
            let g1 = gcd_u512(&qpt.z, &ctx.n);
            gcds_local += 1;
            if gt_one(&g1) {
                if cmp_u512(&g1, &ctx.n) == Ordering::Less {
                    return Some((g1, 1));
                }
                return None; // g1 == n
            }

            // Stage 2 BSGS with affine babies AND batch-affine giants:
            // diff_j = x(B_j) - x(G_k) needs ONLY ONE mont_mul (into acc) per pair!
            if b2 > b1 && m >= 2 {
                bx[1] = qpt.x;
                bz[1] = qpt.z;
                let b2p = xdbl_k::<K>(&qpt, &a24_m, &ctx);
                bx[2] = b2p.x;
                bz[2] = b2p.z;
                for j in 3..=m {
                    let p0 = EPoint { x: bx[j - 1], z: bz[j - 1] };
                    let dprev = EPoint { x: bx[j - 2], z: bz[j - 2] };
                    let bj = xadd_k::<K>(&p0, &qpt, &dprev, &ctx);
                    bx[j] = bj.x;
                    bz[j] = bj.z;
                }

                prefix[1] = bz[1];
                for j in 2..=m {
                    prefix[j] = mmul_val::<K>(&prefix[j - 1], &bz[j], &ctx);
                }
                let prod_norm = from_mont_k::<K>(&prefix[m], &ctx);
                let (gi, inv_norm) = mod_inv_binary(&prod_norm, &ctx.n);
                gcds_local += 1;
                if cmp_u512(&gi, &ONE) != Ordering::Equal {
                    if gt_one(&gi) && cmp_u512(&gi, &ctx.n) == Ordering::Less {
                        return Some((gi, 2));
                    }
                    return None; // gi == n
                }
                let mut inv_all = to_mont_k::<K>(&inv_norm, &ctx);
                let mut j = m;
                while j >= 2 {
                    let inv_bz_j = mmul_val::<K>(&inv_all, &prefix[j - 1], &ctx);
                    baby_x[j] = mmul_val::<K>(&bx[j], &inv_bz_j, &ctx);
                    inv_all = mmul_val::<K>(&inv_all, &bz[j], &ctx);
                    j -= 1;
                }
                baby_x[1] = mmul_val::<K>(&bx[1], &inv_all, &ctx);

                let k_start = std::cmp::max(2u64, b1 / m_u64);
                let k_end = std::cmp::max(k_start, (b2 + m_u64 - 1) / m_u64);
                let s_pt = scalar_mul_x_k::<K>(m_u64, &qpt, &a24_m, &ctx);
                let mut prev2 = scalar_mul_x_k::<K>((k_start - 2).wrapping_mul(m_u64), &qpt, &a24_m, &ctx);
                let mut prev1 = scalar_mul_x_k::<K>((k_start - 1).wrapping_mul(m_u64), &qpt, &a24_m, &ctx);

                let mut kb = k_start;
                while kb <= k_end {
                    let ke = std::cmp::min(k_end, kb + gi_chunk as u64 - 1);
                    let clen = (ke - kb + 1) as usize;

                    // Generate clen projective giant points
                    for i in 0..clen {
                        let gk = xadd_k::<K>(&prev1, &s_pt, &prev2, &ctx);
                        prev2 = prev1;
                        prev1 = gk;
                        ch_x[i] = gk.x;
                        ch_z[i] = gk.z;
                    }
                    // Batch invert their Z coordinates (Mont domain)
                    prefix[0] = ch_z[0];
                    for i in 1..clen {
                        prefix[i] = mmul_val::<K>(&prefix[i - 1], &ch_z[i], &ctx);
                    }
                    let prod_z_norm = from_mont_k::<K>(&prefix[clen - 1], &ctx);
                    let (gz_g, inv_z_norm) = mod_inv_binary(&prod_z_norm, &ctx.n);
                    gcds_local += 1;
                    if cmp_u512(&gz_g, &ONE) != Ordering::Equal {
                        if gt_one(&gz_g) && cmp_u512(&gz_g, &ctx.n) == Ordering::Less {
                            return Some((gz_g, 2));
                        }
                        // gz_g == n: skip this chunk
                        kb += gi_chunk as u64;
                        continue;
                    }
                    let mut inv_cum = to_mont_k::<K>(&inv_z_norm, &ctx);
                    let mut i = clen;
                    while i >= 2 {
                        let inv_zi = mmul_val::<K>(&inv_cum, &prefix[i - 2], &ctx);
                        ch_gx[i - 1] = mmul_val::<K>(&ch_x[i - 1], &inv_zi, &ctx);
                        inv_cum = mmul_val::<K>(&inv_cum, &ch_z[i - 1], &ctx);
                        i -= 1;
                    }
                    ch_gx[0] = mmul_val::<K>(&ch_x[0], &inv_cum, &ctx);

                    // Accumulate cross products in sub-batches of G_SUB = 8 giants per gcd
                    const G_SUB: usize = 8;
                    let mut sub_start = 0usize;
                    while sub_start < clen {
                        let sub_end = std::cmp::min(clen, sub_start + G_SUB);
                        let mut acc = ctx.one_mont;
                        for i in sub_start..sub_end {
                            let gx = &ch_gx[i];
                            for j in 1..=m {
                                let diff = sub_mod_k::<K>(&baby_x[j], gx, &ctx.n);
                                acc = mmul_val::<K>(&acc, &diff, &ctx);
                            }
                        }
                        let g = gcd_u512(&acc, &ctx.n);
                        gcds_local += 1;
                        if gt_one(&g) {
                            if cmp_u512(&g, &ctx.n) == Ordering::Less {
                                return Some((g, 2));
                            }
                            // g == n: backtrack inside this sub-batch
                            for i in sub_start..sub_end {
                                let gx = &ch_gx[i];
                                for j in 1..=m {
                                    let diff = sub_mod_k::<K>(&baby_x[j], gx, &ctx.n);
                                    let gg = gcd_u512(&diff, &ctx.n);
                                    gcds_local += 1;
                                    if gt_one(&gg) && cmp_u512(&gg, &ctx.n) == Ordering::Less {
                                        return Some((gg, 2));
                                    }
                                }
                            }
                        }
                        sub_start += G_SUB;
                    }

                    if kb + gi_chunk as u64 - 1 >= k_end {
                        break;
                    }
                    kb += gi_chunk as u64;
                }
            }
            None
        })();
        stats.gcd_calls += gcds_local;

        if let Some((f, stage)) = curve_res {
            stats.ecm_s1_hits += if stage == 1 { 1 } else { 0 };
            stats.ecm_s2_hits += if stage == 2 { 1 } else { 0 };
            if progress {
                let line = format!(
                    "FBPROG {{\"method\":\"ecm\",\"curves\":{},\"maxCurves\":{},\"b1\":{},\"found\":true,\"stage\":{},\"factorDigits\":{}}}\n",
                    curves_done, max_curves, b1, stage, decimal_digits(&f)
                );
                let mut lock = stderr.lock();
                let _ = lock.write_all(line.as_bytes());
                let _ = lock.flush();
            }
            return (Some((f, stage)), curves_done);
        }

        if progress {
            let level_end = curves_done >= max_curves;
            if curves_done == 1 || level_end || last_prog.elapsed() >= Duration::from_millis(150) {
                let line = format!(
                    "FBPROG {{\"method\":\"ecm\",\"curves\":{},\"maxCurves\":{},\"b1\":{},\"found\":false,\"stage\":1}}\n",
                    curves_done, max_curves, b1
                );
                let mut lock = stderr.lock();
                let _ = lock.write_all(line.as_bytes());
                let _ = lock.flush();
                last_prog = Instant::now();
            }
        }
    }
    (None, curves_done)
}

fn ecm_level_entry(
    n: &U512,
    b1: u64,
    b2: u64,
    max_curves: u64,
    sigma_cursor: &mut u64,
    primes: &[u64],
    progress: bool,
    stats: &mut Stats,
) -> (Option<(U512, u32)>, u64) {
    let k = nlimbs_u512(n);
    dispatch_k!(k, ecm_level_k(n, b1, b2, max_curves, sigma_cursor, primes, progress, stats))
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Algo {
    Auto,
    Pollard,
    PMinus1,
    Ecm,
}

impl Algo {
    fn as_str(&self) -> &'static str {
        match self {
            Algo::Auto => "auto",
            Algo::Pollard => "pollard",
            Algo::PMinus1 => "pminus1",
            Algo::Ecm => "ecm",
        }
    }
}

#[derive(Clone, Copy)]
struct Cfg {
    algo: Algo,
    b1: u64,
    b2: u64,
    curves: u64,
    progress: bool,
}

fn trial_divide_all(
    n: &U512,
    small_primes: &[u64],
    factors: &mut Vec<U512>,
    stats: &mut Stats,
) -> U512 {
    let mut rem = *n;
    for &p in small_primes {
        let pp = p * p;
        if cmp_u512(&rem, &from_u64(pp)) == Ordering::Less {
            break;
        }
        loop {
            stats.trial_divisions += 1;
            let (q, r) = div_rem_u64(&rem, p);
            if r != 0 {
                break;
            }
            factors.push(from_u64(p));
            rem = q;
            if is_zero(&rem) || cmp_u512(&rem, &ONE) == Ordering::Equal {
                return rem;
            }
        }
    }
    rem
}

// Pollard loop on work stack (used by pollard mode and pminus1 fallback)
fn decompose_pollard(
    initial: U512,
    m_batch: u64,
    is_prime_tbl: &[u8],
    rng: &mut u64,
    stats: &mut Stats,
    out: &mut Vec<U512>,
) {
    let mut work: Vec<U512> = vec![initial];
    while let Some(m) = work.pop() {
        if cmp_u512(&m, &ONE) == Ordering::Equal {
            continue;
        }
        if (m[0] & 1) == 0 {
            let (half, _) = div_rem_u64(&m, 2);
            out.push(from_u64(2));
            if !is_zero(&half) {
                work.push(half);
            }
            continue;
        }
        if is_prime_entry(&m, is_prime_tbl, stats) {
            out.push(m);
            continue;
        }
        loop {
            // Pure Pollard-Brent (attempt cap 200M steps per attempt, fresh polynomials)
            match pollard_brent_entry(&m, m_batch, u64::MAX / 4, 200_000_000, 100_000, rng, stats) {
                Some(g) => {
                    if gt_one(&g) && cmp_u512(&g, &m) == Ordering::Less {
                        let q = div_u512(&m, &g);
                        work.push(g);
                        work.push(q);
                    } else {
                        work.push(m);
                    }
                    break;
                }
                None => {
                    // Practically unreachable with fresh attempts; continue retrying
                    continue;
                }
            }
        }
    }
}

fn is_prime_entry(n: &U512, is_prime_tbl: &[u8], stats: &mut Stats) -> bool {
    let k = nlimbs_u512(n);
    dispatch_k!(k, is_prime_k(n, is_prime_tbl, stats))
}

fn ecm_factor_composite(
    m: &U512,
    cfg: &Cfg,
    primes: &[u64],
    sigma_cursor: &mut u64,
    rng: &mut u64,
    is_prime_tbl: &[u8],
    stats: &mut Stats,
    work: &mut Vec<U512>,
) {
    // Find a nontrivial split of composite m using ECM graded ladder (or fixed B1/B2)
    let mut found_g: Option<U512> = None;

    if cfg.b1 > 0 || cfg.b2 > 0 {
        let b1_fix = if cfg.b1 > 0 { cfg.b1 } else { 11_000 };
        let b2_fix = if cfg.b2 > 0 { cfg.b2 } else { b1_fix.saturating_mul(25).max(b1_fix + 1000) };
        let mc = if cfg.curves > 0 { cfg.curves } else { 100 };
        loop {
            let (res, _) = ecm_level_entry(m, b1_fix, b2_fix, mc, sigma_cursor, primes, cfg.progress, stats);
            if let Some((g, _stage)) = res {
                if gt_one(&g) && cmp_u512(&g, m) == Ordering::Less {
                    found_g = Some(g);
                    break;
                }
            }
        }
    } else {
        const LEVELS: [(u64, u64, u64); 4] = [
            (2_000, 50_000, 25),
            (11_000, 275_000, 80),
            (50_000, 1_250_000, 200),
            (250_000, 6_250_000, 400),
        ];
        let mut li = 0usize;
        loop {
            let (lb1, lb2, lmc) = LEVELS[li % 4];
            let mc = if cfg.curves > 0 { std::cmp::min(lmc, cfg.curves).max(1) } else { lmc };
            let (res, _) = ecm_level_entry(m, lb1, lb2, mc, sigma_cursor, primes, cfg.progress, stats);
            if let Some((g, _stage)) = res {
                if gt_one(&g) && cmp_u512(&g, m) == Ordering::Less {
                    found_g = Some(g);
                    break;
                }
            }
            li += 1;
        }
    }
    if let Some(g) = found_g {
        let q = div_u512(m, &g);
        work.push(g);
        work.push(q);
    } else {
        work.push(*m);
    }
    let _ = rng;
    let _ = is_prime_tbl;
}

fn decompose_ecm(
    initial: U512,
    cfg: &Cfg,
    small_primes: &[u64],
    primes: &[u64],
    is_prime_tbl: &[u8],
    rng: &mut u64,
    sigma_cursor: &mut u64,
    stats: &mut Stats,
    out: &mut Vec<U512>,
) {
    let _ = small_primes;
    // Very short Pollard pre-cleaning (budget <= 200k steps)
    let mut pieces: Vec<U512> = Vec::new();
    let mut rem = initial;
    if (rem[0] & 1) != 0 && cmp_u512(&rem, &from_u64(2000)) != Ordering::Less {
        // Only pre-clean composites
        if !is_prime_entry(&rem, is_prime_tbl, stats) {
            if let Some(g) = pollard_brent_entry(&rem, 256, 200_000, 200_000, 16, rng, stats) {
                stats.pollard_finds += 1;
                if gt_one(&g) && cmp_u512(&g, &rem) == Ordering::Less {
                    let q = div_u512(&rem, &g);
                    pieces.push(g);
                    pieces.push(q);
                    rem = ZERO;
                }
            }
        }
    }
    if !is_zero(&rem) {
        pieces.push(rem);
    }

    let mut work = pieces;
    while let Some(m) = work.pop() {
        if cmp_u512(&m, &ONE) == Ordering::Equal {
            continue;
        }
        if (m[0] & 1) == 0 {
            let (half, _) = div_rem_u64(&m, 2);
            out.push(from_u64(2));
            work.push(half);
            continue;
        }
        if is_prime_entry(&m, is_prime_tbl, stats) {
            out.push(m);
            continue;
        }
        ecm_factor_composite(&m, cfg, primes, sigma_cursor, rng, is_prime_tbl, stats, &mut work);
    }
}

fn decompose_pm1(
    initial: U512,
    cfg: &Cfg,
    primes: &[u64],
    is_prime_tbl: &[u8],
    rng: &mut u64,
    stats: &mut Stats,
    out: &mut Vec<U512>,
) {
    // Trial division + MR already done before calling. Run p-1 Stage 1 on composite initial (and p-1 on hit cofactors? Once per top).
    let mut remaining_cofactors: Vec<U512> = Vec::new();
    let mut m = initial;
    let mut used_pm1 = false;
    // Try p-1 on initial composite if odd and not MR-prime
    if (m[0] & 1) == 0 {
        let (half, _) = div_rem_u64(&m, 2);
        out.push(from_u64(2));
        m = half;
    }
    if cmp_u512(&m, &ONE) == Ordering::Greater {
        if is_prime_entry(&m, is_prime_tbl, stats) {
            out.push(m);
            m = ZERO;
        }
    }
    if !is_zero(&m) {
        used_pm1 = true;
        let b1 = if cfg.b1 > 0 { cfg.b1 } else { 100_000 };
        let hit = pollard_pm1_entry(&m, b1, primes, stats, cfg.progress);
        if let Some(g) = hit {
            if gt_one(&g) && cmp_u512(&g, &m) == Ordering::Less {
                let q = div_u512(&m, &g);
                // Check whether factors are directly prime (pm1Hits counts factors directly entering prime result)
                if is_prime_entry(&g, is_prime_tbl, stats) {
                    stats.pm1_hits += 1;
                    out.push(g);
                } else {
                    remaining_cofactors.push(g);
                }
                remaining_cofactors.push(q);
            } else {
                remaining_cofactors.push(m);
            }
        } else {
            remaining_cofactors.push(m);
        }
    }
    let _ = used_pm1;
    // Factor all remaining composite cofactors via Pollard-Brent
    let mut work = remaining_cofactors;
    while let Some(c) = work.pop() {
        if cmp_u512(&c, &ONE) == Ordering::Equal {
            continue;
        }
        if (c[0] & 1) == 0 {
            let (half, _) = div_rem_u64(&c, 2);
            out.push(from_u64(2));
            work.push(half);
            continue;
        }
        if is_prime_entry(&c, is_prime_tbl, stats) {
            out.push(c);
            continue;
        }
        loop {
            match pollard_brent_entry(&c, 512, u64::MAX / 4, 200_000_000, 100_000, rng, stats) {
                Some(g) => {
                    if gt_one(&g) && cmp_u512(&g, &c) == Ordering::Less {
                        let q = div_u512(&c, &g);
                        work.push(g);
                        work.push(q);
                    } else {
                        work.push(c);
                    }
                    break;
                }
                None => continue,
            }
        }
    }
}

fn decompose_auto(
    initial: U512,
    cfg: &Cfg,
    primes: &[u64],
    is_prime_tbl: &[u8],
    rng: &mut u64,
    sigma_cursor: &mut u64,
    stats: &mut Stats,
    out: &mut Vec<U512>,
) {
    // 1) Trial division + MR already done. Cheap Pollard p-1 pre-check (B1=20000, ~1ms).
    let mut work: Vec<U512> = Vec::new();
    let mut start_n = initial;
    if (start_n[0] & 1) == 0 {
        let (half, _) = div_rem_u64(&start_n, 2);
        out.push(from_u64(2));
        start_n = half;
    }
    if cmp_u512(&start_n, &ONE) == Ordering::Equal {
        return;
    }
    if is_prime_entry(&start_n, is_prime_tbl, stats) {
        out.push(start_n);
        return;
    }

    let pm1_b1 = if cfg.b1 > 0 && cfg.b1 <= 100_000 { cfg.b1 } else { 20_000 };
    let pm1_hit = pollard_pm1_entry(&start_n, pm1_b1, primes, stats, cfg.progress);
    if let Some(g) = pm1_hit {
        if gt_one(&g) && cmp_u512(&g, &start_n) == Ordering::Less {
            let q = div_u512(&start_n, &g);
            if is_prime_entry(&g, is_prime_tbl, stats) {
                stats.pm1_hits += 1;
                out.push(g);
            } else {
                work.push(g);
            }
            start_n = q;
        }
    }
    work.push(start_n);

    // 2) Per composite cofactor: short Pollard-Brent burst -> graded ECM ladder escalation.
    while let Some(m) = work.pop() {
        if cmp_u512(&m, &ONE) == Ordering::Equal {
            continue;
        }
        if (m[0] & 1) == 0 {
            let (half, _) = div_rem_u64(&m, 2);
            out.push(from_u64(2));
            work.push(half);
            continue;
        }
        if is_prime_entry(&m, is_prime_tbl, stats) {
            out.push(m);
            continue;
        }

        // Pollard-Brent main budget per round before ECM escalation (200k steps)
        let rho_hit = pollard_brent_entry(&m, 256, 200_000, 200_000, 12, rng, stats);
        if let Some(g) = rho_hit {
            stats.pollard_finds += 1;
            if gt_one(&g) && cmp_u512(&g, &m) == Ordering::Less {
                let q = div_u512(&m, &g);
                work.push(g);
                work.push(q);
                continue;
            }
        }

        if cfg.b1 > 0 || cfg.b2 > 0 {
            ecm_factor_composite(&m, cfg, primes, sigma_cursor, rng, is_prime_tbl, stats, &mut work);
        } else {
            const LEVELS: [(u64, u64, u64); 4] = [
                (2_000, 50_000, 25),
                (11_000, 275_000, 80),
                (50_000, 1_250_000, 200),
                (250_000, 6_250_000, 400),
            ];
            let mut found: Option<U512> = None;
            let mut li = 0usize;
            loop {
                let (lb1, lb2, lmc) = LEVELS[li % 4];
                let mc = if cfg.curves > 0 { std::cmp::min(lmc, cfg.curves).max(1) } else { lmc };
                let (res, _) = ecm_level_entry(&m, lb1, lb2, mc, sigma_cursor, primes, cfg.progress, stats);
                if let Some((g, _)) = res {
                    if gt_one(&g) && cmp_u512(&g, &m) == Ordering::Less {
                        found = Some(g);
                        break;
                    }
                }
                li += 1;
                if li % 4 == 0 {
                    // Periodic short Pollard burst between full ladder cycles for rho-friendly cofactors
                    if let Some(g) = pollard_brent_entry(&m, 256, 300_000, 300_000, 8, rng, stats) {
                        stats.pollard_finds += 1;
                        if gt_one(&g) && cmp_u512(&g, &m) == Ordering::Less {
                            found = Some(g);
                            break;
                        }
                    }
                }
            }
            if let Some(g) = found {
                let q = div_u512(&m, &g);
                work.push(g);
                work.push(q);
            } else {
                work.push(m);
            }
        }
    }
}

fn factor_core(
    n: U512,
    cfg: &Cfg,
    small_primes: &[u64],
    primes: &[u64],
    is_prime_tbl: &[u8],
    stats: &mut Stats,
) -> Result<Vec<U512>, &'static str> {
    let mut out: Vec<U512> = Vec::with_capacity(16);
    let rem = trial_divide_all(&n, small_primes, &mut out, stats);
    if is_zero(&rem) || cmp_u512(&rem, &ONE) == Ordering::Equal {
        out.sort_unstable_by(|a, b| cmp_u512(a, b));
        return Ok(out);
    }
    let mut rng_state: u64 = n[0] ^ n[3].rotate_left(17) ^ 0xA0761D6478BD642F;
    let mut sigma_cursor: u64 = 11;

    match cfg.algo {
        Algo::Pollard => {
            if is_prime_entry(&rem, is_prime_tbl, stats) {
                out.push(rem);
            } else {
                decompose_pollard(rem, 256, is_prime_tbl, &mut rng_state, stats, &mut out);
            }
        }
        Algo::PMinus1 => {
            decompose_pm1(rem, cfg, primes, is_prime_tbl, &mut rng_state, stats, &mut out);
        }
        Algo::Ecm => {
            decompose_ecm(rem, cfg, small_primes, primes, is_prime_tbl, &mut rng_state, &mut sigma_cursor, stats, &mut out);
        }
        Algo::Auto => {
            decompose_auto(rem, cfg, primes, is_prime_tbl, &mut rng_state, &mut sigma_cursor, stats, &mut out);
        }
    }

    out.sort_unstable_by(|a, b| cmp_u512(a, b));
    Ok(out)
}

fn build_sieve(limit: usize) -> (Vec<u8>, Vec<u64>) {
    let mut tbl = vec![1u8; limit + 1];
    tbl[0] = 0;
    if limit >= 1 {
        tbl[1] = 0;
    }
    let mut i = 2usize;
    while i * i <= limit {
        if tbl[i] != 0 {
            let mut j = i * i;
            while j <= limit {
                tbl[j] = 0;
                j += i;
            }
        }
        i += 1;
    }
    let mut primes = Vec::new();
    for x in 2..=limit {
        if tbl[x] != 0 {
            primes.push(x as u64);
        }
    }
    (tbl, primes)
}

fn fail_json(msg: &str) -> ! {
    let safe_msg: String = msg
        .chars()
        .map(|c| if c == '"' || c == '\\' { '_' } else { c })
        .collect();
    let line = format!("{{\"ok\":false,\"error\":\"{}\"}}\n", safe_msg);
    let stdout = std::io::stdout();
    let mut lock = stdout.lock();
    let _ = lock.write_all(line.as_bytes());
    let _ = lock.flush();
    std::process::exit(1);
}

fn main() {
    let t_total_start = Instant::now();
    let args: Vec<String> = std::env::args().collect();

    let mut number_arg: Option<String> = None;
    let mut warmup_raw: i64 = 0;
    let mut algo = Algo::Auto;
    let mut b1: u64 = 0;
    let mut b2: u64 = 0;
    let mut curves: u64 = 0;
    let mut progress: bool = false;

    let mut i = 1usize;
    while i < args.len() {
        let a = &args[i];
        let next_val = |idx: usize| -> Option<String> {
            if idx + 1 < args.len() {
                Some(args[idx + 1].clone())
            } else {
                None
            }
        };
        if a == "--number" {
            number_arg = next_val(i);
            i += 2;
        } else if let Some(v) = a.strip_prefix("--number=") {
            number_arg = Some(v.to_string());
            i += 1;
        } else if a == "--warmup" {
            warmup_raw = next_val(i).and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
            i += 2;
        } else if let Some(v) = a.strip_prefix("--warmup=") {
            warmup_raw = v.parse::<i64>().unwrap_or(0);
            i += 1;
        } else if a == "--algo" {
            if let Some(v) = next_val(i) {
                algo = match v.as_str() {
                    "pollard" => Algo::Pollard,
                    "pminus1" => Algo::PMinus1,
                    "ecm" => Algo::Ecm,
                    _ => Algo::Auto,
                };
            }
            i += 2;
        } else if let Some(v) = a.strip_prefix("--algo=") {
            algo = match v {
                "pollard" => Algo::Pollard,
                "pminus1" => Algo::PMinus1,
                "ecm" => Algo::Ecm,
                _ => Algo::Auto,
            };
            i += 1;
        } else if a == "--b1" {
            b1 = next_val(i).and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
            i += 2;
        } else if let Some(v) = a.strip_prefix("--b1=") {
            b1 = v.parse::<u64>().unwrap_or(0);
            i += 1;
        } else if a == "--b2" {
            b2 = next_val(i).and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
            i += 2;
        } else if let Some(v) = a.strip_prefix("--b2=") {
            b2 = v.parse::<u64>().unwrap_or(0);
            i += 1;
        } else if a == "--curves" {
            curves = next_val(i).and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
            i += 2;
        } else if let Some(v) = a.strip_prefix("--curves=") {
            curves = v.parse::<u64>().unwrap_or(0);
            i += 1;
        } else if a == "--progress" {
            progress = next_val(i).map(|s| s == "1").unwrap_or(false);
            i += 2;
        } else if let Some(v) = a.strip_prefix("--progress=") {
            progress = v == "1";
            i += 1;
        } else {
            i += 1;
        }
    }

    let raw = match number_arg {
        Some(s) => s,
        None => fail_json("missing --number"),
    };
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        fail_json("number must be a non-negative decimal integer");
    }
    let trimmed = raw.trim_start_matches('0');
    let normalized: &str = if trimmed.is_empty() { "0" } else { trimmed };
    if normalized.len() > 128 {
        fail_json("number exceeds 128 digits");
    }
    if normalized == "0" || normalized == "1" {
        fail_json("number must be >= 2");
    }
    let n = from_dec(normalized);
    let warmup = warmup_raw.clamp(0, 50) as usize;

    // Initialize prime sieve & prime tables OUTSIDE kernel timer and before warmup.
    let max_prime_needed = {
        let mut mx: u64 = 300_000;
        if b1 > mx {
            mx = b1.min(5_000_000);
        }
        mx as usize
    };
    let (is_prime_tbl, primes_all) = build_sieve(max_prime_needed);
    let small_primes: Vec<u64> = primes_all.iter().copied().take(1024).collect();

    let cfg_official = Cfg { algo, b1, b2, curves, progress };
    let cfg_warm = Cfg { progress: false, ..cfg_official };

    let warmup_u512: [U512; 8] = std::array::from_fn(|k| from_dec(WARMUP_NUMBERS[k]));
    let mut warm_checksum: u32 = 0;
    for i in 0..warmup {
        let ws = std::hint::black_box(warmup_u512[i % 8]);
        let mut wstats = Stats::default();
        match factor_core(ws, &cfg_warm, &small_primes, &primes_all, &is_prime_tbl, &mut wstats) {
            Ok(fs) => {
                for f in &fs {
                    // chk = (chk + Number(f % 65536n)) >>> 0
                    warm_checksum = warm_checksum.wrapping_add((f[0] & 0xFFFF) as u32);
                }
            }
            Err(e) => fail_json(e),
        }
    }

    // Official timed run: fresh stats (all timing counters only reflect official run)
    let mut stats = Stats::default();
    let t_kernel_start = Instant::now();
    let factors_res = factor_core(n, &cfg_official, &small_primes, &primes_all, &is_prime_tbl, &mut stats);
    let t_kernel_end = Instant::now();

    let factors = match factors_res {
        Ok(f) => f,
        Err(e) => fail_json(e),
    };
    let mut kernel_ns = t_kernel_end.duration_since(t_kernel_start).as_nanos() as u64;
    if kernel_ns == 0 {
        kernel_ns = 1;
    }

    // Format decimal strings and JSON after kernel timer stops
    let n_dec = to_dec(&n);
    let digits = n_dec.len();
    let bits = bitlen_u512(&n);
    let factor_count = factors.len();
    let mut factors_json = String::with_capacity(factor_count * 24 + 2);
    factors_json.push('[');
    for (idx, f) in factors.iter().enumerate() {
        if idx > 0 {
            factors_json.push(',');
        }
        factors_json.push('"');
        factors_json.push_str(&to_dec(f));
        factors_json.push('"');
    }
    factors_json.push(']');

    let algo_used = match cfg_official.algo {
        Algo::Pollard => "Pollard-Brent (m=256)",
        Algo::PMinus1 => "P-1 + Pollard-Brent",
        Algo::Ecm => "ECM S1+S2 (分级阶梯)",
        Algo::Auto => "混合策略 (P-1 → Pollard → ECM)",
    };
    let opt_features = "U512 寄存器常驻 CIOS Montgomery + BMI2 mulx + ADX adcx/adox 双进位链 + BMI1 tzcnt 二进制 GCD";

    let prefix = format!(
        "{{\"ok\":true,\"language\":\"rust\",\"number\":\"{}\",\"digits\":{},\"bits\":{},\"factors\":{},\"factorCount\":{},\"kernelTimeNs\":{},\"totalTimeNs\":",
        n_dec, digits, bits, factors_json, factor_count, kernel_ns
    );
    let suffix = format!(
        ",\"warmup\":{},\"warmupChecksum\":{},\"rhoSteps\":{},\"rhoAttempts\":{},\"gcdCalls\":{},\"mrTests\":{},\"trialDivisions\":{},\"engine\":\"native-aot\",\"algo\":\"{}\",\"algoUsed\":\"{}\",\"optFeatures\":\"{}\",\"statsExtra\":{{\"pm1Hits\":{},\"pollardFinds\":{},\"ecmCurves\":{},\"ecmStage1Hits\":{},\"ecmStage2Hits\":{},\"maxB1Used\":{}}}}}\n",
        warmup,
        warm_checksum,
        stats.rho_steps,
        stats.rho_attempts,
        stats.gcd_calls,
        stats.mr_tests,
        stats.trial_divisions,
        cfg_official.algo.as_str(),
        algo_used,
        opt_features,
        stats.pm1_hits,
        stats.pollard_finds,
        stats.ecm_curves,
        stats.ecm_s1_hits,
        stats.ecm_s2_hits,
        stats.max_b1_used
    );

    let mut total_ns = t_total_start.elapsed().as_nanos() as u64;
    if total_ns < kernel_ns {
        total_ns = kernel_ns;
    }

    let stdout = std::io::stdout();
    let mut lock = stdout.lock();
    let _ = lock.write_all(prefix.as_bytes());
    let _ = lock.write_all(total_ns.to_string().as_bytes());
    let _ = lock.write_all(suffix.as_bytes());
    let _ = lock.flush();
}
