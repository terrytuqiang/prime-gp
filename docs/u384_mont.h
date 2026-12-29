#ifndef U384_MONT_H
#define U384_MONT_H
/* 384-bit unsigned integers (6 x uint64_t limbs) + Montgomery modular multiplication.
 * Supports arbitrary odd modulus n < 2^333 (comfortably covers 100 decimal digits).
 * Pure C11, uses __uint128_t for 64x64->128 multiplication. No external libraries. */
#include <stdint.h>
#include <string.h>

typedef struct { uint64_t v[6]; } U384;

typedef struct {
    U384 n;          /* odd modulus, n < 2^334 */
    uint64_t n0_inv; /* -n^{-1} (mod 2^64) */
    U384 r2;         /* R^2 mod n, R = 2^384 */
    U384 one_mont;   /* R mod n = toMont(1) */
    U384 nm1_mont;   /* (n-1) in Montgomery domain */
} MontCtx;

static inline U384 u384_zero(void) { U384 r; memset(&r, 0, sizeof(r)); return r; }
static inline U384 u384_from_u64(uint64_t x) { U384 r = u384_zero(); r.v[0] = x; return r; }
static inline int u384_is_zero(U384 a) {
    return (a.v[0] | a.v[1] | a.v[2] | a.v[3] | a.v[4] | a.v[5]) == 0;
}
static inline int u384_cmp(U384 a, U384 b) {
    for (int i = 5; i >= 0; i--) {
        if (a.v[i] < b.v[i]) return -1;
        if (a.v[i] > b.v[i]) return 1;
    }
    return 0;
}
static inline U384 u384_add(U384 a, U384 b) {
    U384 r; uint64_t carry = 0;
    for (int i = 0; i < 6; i++) {
        __uint128_t s = (__uint128_t)a.v[i] + b.v[i] + carry;
        r.v[i] = (uint64_t)s;
        carry = (uint64_t)(s >> 64);
    }
    return r;
}
static inline U384 u384_sub(U384 a, U384 b) {
    U384 r; uint64_t borrow = 0;
    for (int i = 0; i < 6; i++) {
        __uint128_t bi = (__uint128_t)b.v[i] + borrow;
        r.v[i] = (uint64_t)((__uint128_t)a.v[i] - bi);
        borrow = (a.v[i] < bi) ? 1 : 0;
    }
    return r;
}
/* a,b < n -> (a+b) mod n; sum < 2n fits in U384 */
static inline U384 u384_add_mod(U384 a, U384 b, U384 n) {
    U384 s = u384_add(a, b);
    if (u384_cmp(s, n) >= 0) s = u384_sub(s, n);
    return s;
}
static inline U384 u384_shr_bits(U384 a, unsigned k) {
    if (k >= 384) return u384_zero();
    U384 r = u384_zero();
    unsigned limb = k / 64, off = k % 64;
    for (unsigned i = limb; i < 6; i++) {
        r.v[i - limb] |= a.v[i] >> off;
        if (off != 0 && i + 1 < 6) r.v[i - limb] |= a.v[i + 1] << (64 - off);
    }
    return r;
}
static inline U384 u384_shl_bits(U384 a, unsigned k) {
    if (k >= 384) return u384_zero();
    U384 r = u384_zero();
    unsigned limb = k / 64, off = k % 64;
    for (int i = 5; i >= (int)limb; i--) {
        r.v[i] |= a.v[i - limb] << off;
        if (off != 0 && i > (int)limb) r.v[i] |= a.v[i - limb - 1] >> (64 - off);
    }
    return r;
}
static inline unsigned u384_ctz(U384 a) {
    for (int i = 0; i < 6; i++) {
        if (a.v[i] != 0) return (unsigned)(__builtin_ctzll(a.v[i]) + 64 * i);
    }
    return 384;
}
static inline int u384_bit(U384 a, unsigned i) {
    if (i >= 384) return 0;
    return (int)((a.v[i / 64] >> (i % 64)) & 1ULL);
}
static inline int u384_bitlen(U384 a) {
    for (int i = 5; i >= 0; i--) {
        if (a.v[i]) return (int)(64 * i + (64 - __builtin_clzll(a.v[i])));
    }
    return 0;
}
/* Exact product a*b into 12 limbs */
static inline void u384_mul_wide(U384 a, U384 b, uint64_t out[12]) {
    for (int i = 0; i < 12; i++) out[i] = 0;
    for (int i = 0; i < 6; i++) {
        uint64_t carry = 0;
        for (int j = 0; j < 6; j++) {
            __uint128_t cur = (__uint128_t)a.v[i] * b.v[j] + out[i + j] + carry;
            out[i + j] = (uint64_t)cur;
            carry = (uint64_t)(cur >> 64);
        }
        out[i + 6] = carry;
    }
}
/* Montgomery product: computes a*b*R^{-1} mod n, requires a<n, b<n, n odd */
static inline U384 mont_mul_raw(U384 a, U384 b, const MontCtx *ctx) {
    uint64_t t[12];
    u384_mul_wide(a, b, t);
    for (int i = 0; i < 6; i++) {
        uint64_t u = t[i] * ctx->n0_inv;
        __uint128_t carry = 0;
        for (int j = 0; j < 6; j++) {
            __uint128_t cur = (__uint128_t)u * ctx->n.v[j] + t[i + j] + carry;
            t[i + j] = (uint64_t)cur;
            carry = cur >> 64;
        }
        __uint128_t s = (__uint128_t)t[i + 6] + carry;
        t[i + 6] = (uint64_t)s;
        uint64_t c = (uint64_t)(s >> 64);
        for (int k = i + 7; c != 0 && k < 12; k++) {
            uint64_t old = t[k];
            t[k] = old + c;
            c = (t[k] < old) ? 1ULL : 0ULL;
        }
    }
    U384 r;
    for (int j = 0; j < 6; j++) r.v[j] = t[6 + j];
    if (u384_cmp(r, ctx->n) >= 0) r = u384_sub(r, ctx->n);
    return r;
}
/* n MUST be odd and < 2^330 (guarantees all intermediate sums < 2^384) */
static inline void mont_init(MontCtx *ctx, U384 n) {
    memset(ctx, 0, sizeof(*ctx));
    ctx->n = n;
    uint64_t inv = n.v[0];
    for (int i = 0; i < 6; i++) inv = inv * (2ULL - n.v[0] * inv);
    ctx->n0_inv = (uint64_t)(0ULL - inv);
    /* R = 2^384 mod n by repeated doubling from 1 (384 times) */
    U384 r = u384_from_u64(1);
    for (int i = 0; i < 384; i++) r = u384_add_mod(r, r, n);
    ctx->one_mont = r;
    for (int i = 0; i < 384; i++) r = u384_add_mod(r, r, n);
    ctx->r2 = r;
    U384 one = u384_from_u64(1);
    U384 nm1 = u384_sub(n, one);
    ctx->nm1_mont = mont_mul_raw(nm1, ctx->r2, ctx);
}
static inline U384 to_mont(U384 a, const MontCtx *ctx) {
    /* a may be >= n when called on constants: reduce small constants first if needed; */
    /* callers pass a < n (or use u384_mod_u384) */
    return mont_mul_raw(a, ctx->r2, ctx);
}
static inline U384 from_mont(U384 a, const MontCtx *ctx) {
    return mont_mul_raw(a, u384_from_u64(1), ctx);
}
/* Binary (Stein) GCD: exact gcd of two arbitrary U384 integers */
static inline U384 u384_gcd(U384 a, U384 b) {
    if (u384_is_zero(a)) return b;
    if (u384_is_zero(b)) return a;
    unsigned sa = u384_ctz(a), sb = u384_ctz(b);
    unsigned s = sa < sb ? sa : sb;
    a = u384_shr_bits(a, sa);
    b = u384_shr_bits(b, sb);
    while (!u384_is_zero(a)) {
        a = u384_shr_bits(a, u384_ctz(a));
        b = u384_shr_bits(b, u384_ctz(b));
        if (u384_cmp(a, b) >= 0) a = u384_sub(a, b);
        else b = u384_sub(b, a);
    }
    return u384_shl_bits(b, s);
}
/* General a mod b (b > 0), bitwise long division (used outside hot loop, e.g. base % n) */
static inline U384 u384_mod(U384 a, U384 b) {
    U384 r = u384_zero();
    int hi = u384_bitlen(a);
    for (int i = hi - 1; i >= 0; i--) {
        r = u384_shl_bits(r, 1);
        r.v[0] |= (uint64_t)u384_bit(a, (unsigned)i);
        if (u384_cmp(r, b) >= 0) r = u384_sub(r, b);
    }
    return r;
}
/* Decimal string -> U384 (no overflow check; inputs <= 10^100) */
static inline U384 u384_from_dec(const char *s) {
    U384 r = u384_zero();
    for (const char *p = s; *p; p++) {
        if (*p < '0' || *p > '9') continue;
        __uint128_t carry = (unsigned)(*p - '0');
        for (int i = 0; i < 6; i++) {
            __uint128_t cur = (__uint128_t)r.v[i] * 10 + carry;
            r.v[i] = (uint64_t)cur;
            carry = cur >> 64;
        }
    }
    return r;
}
static inline U384 u384_mod_u64_rem(U384 a, uint64_t d, uint64_t *rem) {
    uint64_t r = 0;
    for (int i = 5; i >= 0; i--) {
        __uint128_t cur = ((__uint128_t)r << 64) | a.v[i];
        a.v[i] = (uint64_t)(cur / d);
        r = (uint64_t)(cur % d);
    }
    *rem = r;
    return a;
}
static inline void u384_to_dec(U384 a, char *buf) {
    char tmp[128]; int n = 0;
    uint64_t rem;
    do {
        a = u384_mod_u64_rem(a, 10000000000000000000ULL, &rem);
        for (int k = 0; k < 19; k++) { tmp[n++] = (char)('0' + (rem % 10)); rem /= 10; }
    } while (!u384_is_zero(a));
    while (n > 1 && tmp[n - 1] == '0') n--;
    for (int i = 0; i < n; i++) buf[i] = tmp[n - 1 - i];
    buf[n] = '\0';
}
#endif