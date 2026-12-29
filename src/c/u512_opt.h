#ifndef U512_OPT_H
#define U512_OPT_H
/* 512-bit (8 x uint64_t) unsigned arithmetic + BMI2/ADX Montgomery engine.
 * Supports odd moduli n < 2^447 (inputs N < 10^128 < 2^426 have >20 bits margin).
 * Requires compiler flags: -mbmi -mbmi2 -madx -mno-avx -mno-avx2. */
#include <stdint.h>
#include <string.h>
#include <immintrin.h>

typedef struct { uint64_t v[8]; } U512;
typedef struct {
    U512 n;          /* offset 0: modulus limbs (asm reads [r9+0..56]) */
    uint64_t n0_inv; /* offset 64: -n^{-1} mod 2^64 (asm reads [r9+64]) */
    U512 r2;         /* R^2 mod n, R = 2^512 */
    U512 one_mont;   /* R mod n */
    U512 nm1_mont;   /* (n-1) mod n in Montgomery domain */
} MontCtx512;
_Static_assert(__builtin_offsetof(MontCtx512, n0_inv) == 64, "n0_inv must be at offset 64");

extern void u512_mont_mul_fn(uint64_t *out, const uint64_t *a, const uint64_t *b, const void *ctx);
#ifndef U512_MONT_ASM_DEFINED
#define U512_MONT_ASM_DEFINED
__asm__(
        ".intel_syntax noprefix\n"
        ".macro MULROW I, A0, A1, A2, A3, A4, A5, A6, A7, A8\n"
        "mov rdx, [rdi + (\\I * 8)]\n"
        "xor rcx, rcx\n"
        "mulx r8, rcx, [rsi + 0]\n"
        "adcx \\A0, rcx\n"
        "adox \\A1, r8\n"
        "mulx r8, rcx, [rsi + 8]\n"
        "adcx \\A1, rcx\n"
        "adox \\A2, r8\n"
        "mulx r8, rcx, [rsi + 16]\n"
        "adcx \\A2, rcx\n"
        "adox \\A3, r8\n"
        "mulx r8, rcx, [rsi + 24]\n"
        "adcx \\A3, rcx\n"
        "adox \\A4, r8\n"
        "mulx r8, rcx, [rsi + 32]\n"
        "adcx \\A4, rcx\n"
        "adox \\A5, r8\n"
        "mulx r8, rcx, [rsi + 40]\n"
        "adcx \\A5, rcx\n"
        "adox \\A6, r8\n"
        "mulx r8, rcx, [rsi + 48]\n"
        "adcx \\A6, rcx\n"
        "adox \\A7, r8\n"
        "mulx r8, rcx, [rsi + 56]\n"
        "adcx \\A7, rcx\n"
        "adox \\A8, r8\n"
        "mov ecx, 0\n"
        "adcx \\A8, rcx\n"
        ".endm\n"
        ".macro REDROW A0, A1, A2, A3, A4, A5, A6, A7, A8\n"
        "mov rdx, \\A0\n"
        "imul rdx, QWORD PTR [r9 + 64]\n"
        "xor rcx, rcx\n"
        "mulx r8, rcx, [r9 + 0]\n"
        "adcx \\A0, rcx\n"
        "adox \\A1, r8\n"
        "mulx r8, rcx, [r9 + 8]\n"
        "adcx \\A1, rcx\n"
        "adox \\A2, r8\n"
        "mulx r8, rcx, [r9 + 16]\n"
        "adcx \\A2, rcx\n"
        "adox \\A3, r8\n"
        "mulx r8, rcx, [r9 + 24]\n"
        "adcx \\A3, rcx\n"
        "adox \\A4, r8\n"
        "mulx r8, rcx, [r9 + 32]\n"
        "adcx \\A4, rcx\n"
        "adox \\A5, r8\n"
        "mulx r8, rcx, [r9 + 40]\n"
        "adcx \\A5, rcx\n"
        "adox \\A6, r8\n"
        "mulx r8, rcx, [r9 + 48]\n"
        "adcx \\A6, rcx\n"
        "adox \\A7, r8\n"
        "mulx r8, rcx, [r9 + 56]\n"
        "adcx \\A7, rcx\n"
        "adox \\A8, r8\n"
        "mov ecx, 0\n"
        "adcx \\A8, rcx\n"
        ".endm\n"
        ".macro CIOSROW I, A0, A1, A2, A3, A4, A5, A6, A7, A8\n"
        "MULROW \\I, \\A0, \\A1, \\A2, \\A3, \\A4, \\A5, \\A6, \\A7, \\A8\n"
        "REDROW \\A0, \\A1, \\A2, \\A3, \\A4, \\A5, \\A6, \\A7, \\A8\n"
        ".endm\n"
        ".att_syntax prefix\n"
        ".intel_syntax noprefix\n"
        ".text\n"
        ".p2align 4\n"
        ".globl u512_mont_mul_fn\n"
        "u512_mont_mul_fn:\n"
        "push rcx\n"
        "push rbx\n"
        "push rbp\n"
        "push rsi\n"
        "push rdi\n"
        "push r12\n"
        "push r13\n"
        "push r14\n"
        "push r15\n"
        "mov rdi, rdx\n"
        "mov rsi, r8\n"
        "xor rax, rax\n"
        "xor rbx, rbx\n"
        "xor rbp, rbp\n"
        "xor r10, r10\n"
        "xor r11, r11\n"
        "xor r12, r12\n"
        "xor r13, r13\n"
        "xor r14, r14\n"
        "xor r15, r15\n"
        "CIOSROW 0, rax, rbx, rbp, r10, r11, r12, r13, r14, r15\n"
        "CIOSROW 1, rbx, rbp, r10, r11, r12, r13, r14, r15, rax\n"
        "CIOSROW 2, rbp, r10, r11, r12, r13, r14, r15, rax, rbx\n"
        "CIOSROW 3, r10, r11, r12, r13, r14, r15, rax, rbx, rbp\n"
        "CIOSROW 4, r11, r12, r13, r14, r15, rax, rbx, rbp, r10\n"
        "CIOSROW 5, r12, r13, r14, r15, rax, rbx, rbp, r10, r11\n"
        "CIOSROW 6, r13, r14, r15, rax, rbx, rbp, r10, r11, r12\n"
        "CIOSROW 7, r14, r15, rax, rbx, rbp, r10, r11, r12, r13\n"
        "sub rsp, 64\n"
        "mov [rsp + 0], r15\n"
        "mov [rsp + 8], rax\n"
        "mov [rsp + 16], rbx\n"
        "mov [rsp + 24], rbp\n"
        "mov [rsp + 32], r10\n"
        "mov [rsp + 40], r11\n"
        "mov [rsp + 48], r12\n"
        "mov [rsp + 56], r13\n"
        "sub r15, [r9 + 0]\n"
        "sbb rax, [r9 + 8]\n"
        "sbb rbx, [r9 + 16]\n"
        "sbb rbp, [r9 + 24]\n"
        "sbb r10, [r9 + 32]\n"
        "sbb r11, [r9 + 40]\n"
        "sbb r12, [r9 + 48]\n"
        "sbb r13, [r9 + 56]\n"
        "cmovb r15, [rsp + 0]\n"
        "cmovb rax, [rsp + 8]\n"
        "cmovb rbx, [rsp + 16]\n"
        "cmovb rbp, [rsp + 24]\n"
        "cmovb r10, [rsp + 32]\n"
        "cmovb r11, [rsp + 40]\n"
        "cmovb r12, [rsp + 48]\n"
        "cmovb r13, [rsp + 56]\n"
        "add rsp, 64\n"
        "mov rdi, [rsp + 64]\n"
        "mov [rdi + 0], r15\n"
        "mov [rdi + 8], rax\n"
        "mov [rdi + 16], rbx\n"
        "mov [rdi + 24], rbp\n"
        "mov [rdi + 32], r10\n"
        "mov [rdi + 40], r11\n"
        "mov [rdi + 48], r12\n"
        "mov [rdi + 56], r13\n"
        "pop r15\n"
        "pop r14\n"
        "pop r13\n"
        "pop r12\n"
        "pop rdi\n"
        "pop rsi\n"
        "pop rbp\n"
        "pop rbx\n"
        "pop rcx\n"
        "ret\n"
        ".att_syntax prefix\n"
);
#endif

static inline U512 u512_zero(void) { U512 r; for (int i = 0; i < 8; i++) r.v[i] = 0; return r; }
static inline U512 u512_from_u64(uint64_t x) { U512 r = u512_zero(); r.v[0] = x; return r; }
static inline int u512_is_zero(U512 a) { return (a.v[0]|a.v[1]|a.v[2]|a.v[3]|a.v[4]|a.v[5]|a.v[6]|a.v[7]) == 0; }
static inline int u512_cmp(U512 a, U512 b) { for (int i = 7; i >= 0; i--) { if (a.v[i] < b.v[i]) return -1; if (a.v[i] > b.v[i]) return 1; } return 0; }
static inline int u512_eq(U512 a, U512 b) { return u512_cmp(a, b) == 0; }
static inline int u512_is_one(U512 a) { return a.v[0] == 1ULL && (a.v[1]|a.v[2]|a.v[3]|a.v[4]|a.v[5]|a.v[6]|a.v[7]) == 0; }

static inline U512 u512_add(U512 a, U512 b) {
    U512 r; unsigned char c = 0;
    c = _addcarry_u64(c, a.v[0], b.v[0], &r.v[0]);
    c = _addcarry_u64(c, a.v[1], b.v[1], &r.v[1]);
    c = _addcarry_u64(c, a.v[2], b.v[2], &r.v[2]);
    c = _addcarry_u64(c, a.v[3], b.v[3], &r.v[3]);
    c = _addcarry_u64(c, a.v[4], b.v[4], &r.v[4]);
    c = _addcarry_u64(c, a.v[5], b.v[5], &r.v[5]);
    c = _addcarry_u64(c, a.v[6], b.v[6], &r.v[6]);
    c = _addcarry_u64(c, a.v[7], b.v[7], &r.v[7]);
    return r;
}
static inline U512 u512_sub(U512 a, U512 b) {
    U512 r; unsigned char br = 0;
    br = _subborrow_u64(br, a.v[0], b.v[0], &r.v[0]);
    br = _subborrow_u64(br, a.v[1], b.v[1], &r.v[1]);
    br = _subborrow_u64(br, a.v[2], b.v[2], &r.v[2]);
    br = _subborrow_u64(br, a.v[3], b.v[3], &r.v[3]);
    br = _subborrow_u64(br, a.v[4], b.v[4], &r.v[4]);
    br = _subborrow_u64(br, a.v[5], b.v[5], &r.v[5]);
    br = _subborrow_u64(br, a.v[6], b.v[6], &r.v[6]);
    br = _subborrow_u64(br, a.v[7], b.v[7], &r.v[7]);
    return r;
}

/* Branchless modular add/sub for inputs in [0, n), odd n < 2^447 */
static inline U512 u512_add_mod(U512 a, U512 b, U512 n) {
    uint64_t s0,s1,s2,s3,s4,s5,s6,s7, d0,d1,d2,d3,d4,d5,d6,d7;
    unsigned char c = 0, br = 0;
    c = _addcarry_u64(c, a.v[0], b.v[0], &s0); c = _addcarry_u64(c, a.v[1], b.v[1], &s1);
    c = _addcarry_u64(c, a.v[2], b.v[2], &s2); c = _addcarry_u64(c, a.v[3], b.v[3], &s3);
    c = _addcarry_u64(c, a.v[4], b.v[4], &s4); c = _addcarry_u64(c, a.v[5], b.v[5], &s5);
    c = _addcarry_u64(c, a.v[6], b.v[6], &s6); c = _addcarry_u64(c, a.v[7], b.v[7], &s7);
    (void)c;
    br = _subborrow_u64(br, s0, n.v[0], &d0); br = _subborrow_u64(br, s1, n.v[1], &d1);
    br = _subborrow_u64(br, s2, n.v[2], &d2); br = _subborrow_u64(br, s3, n.v[3], &d3);
    br = _subborrow_u64(br, s4, n.v[4], &d4); br = _subborrow_u64(br, s5, n.v[5], &d5);
    br = _subborrow_u64(br, s6, n.v[6], &d6); br = _subborrow_u64(br, s7, n.v[7], &d7);
    U512 r;
    r.v[0] = br ? s0 : d0; r.v[1] = br ? s1 : d1; r.v[2] = br ? s2 : d2; r.v[3] = br ? s3 : d3;
    r.v[4] = br ? s4 : d4; r.v[5] = br ? s5 : d5; r.v[6] = br ? s6 : d6; r.v[7] = br ? s7 : d7;
    return r;
}
static inline U512 u512_sub_mod(U512 a, U512 b, U512 n) {
    uint64_t d0,d1,d2,d3,d4,d5,d6,d7, s0,s1,s2,s3,s4,s5,s6,s7;
    unsigned char br = 0, c = 0;
    br = _subborrow_u64(br, a.v[0], b.v[0], &d0); br = _subborrow_u64(br, a.v[1], b.v[1], &d1);
    br = _subborrow_u64(br, a.v[2], b.v[2], &d2); br = _subborrow_u64(br, a.v[3], b.v[3], &d3);
    br = _subborrow_u64(br, a.v[4], b.v[4], &d4); br = _subborrow_u64(br, a.v[5], b.v[5], &d5);
    br = _subborrow_u64(br, a.v[6], b.v[6], &d6); br = _subborrow_u64(br, a.v[7], b.v[7], &d7);
    c = _addcarry_u64(0, d0, n.v[0], &s0); c = _addcarry_u64(c, d1, n.v[1], &s1);
    c = _addcarry_u64(c, d2, n.v[2], &s2); c = _addcarry_u64(c, d3, n.v[3], &s3);
    c = _addcarry_u64(c, d4, n.v[4], &s4); c = _addcarry_u64(c, d5, n.v[5], &s5);
    c = _addcarry_u64(c, d6, n.v[6], &s6); c = _addcarry_u64(c, d7, n.v[7], &s7);
    (void)c;
    U512 r;
    r.v[0] = br ? s0 : d0; r.v[1] = br ? s1 : d1; r.v[2] = br ? s2 : d2; r.v[3] = br ? s3 : d3;
    r.v[4] = br ? s4 : d4; r.v[5] = br ? s5 : d5; r.v[6] = br ? s6 : d6; r.v[7] = br ? s7 : d7;
    return r;
}

static inline U512 u512_shr_bits(U512 a, unsigned k) {
    U512 r = u512_zero();
    if (k >= 512) return r;
    unsigned limb = k >> 6, off = k & 63u;
    for (unsigned i = limb; i < 8; i++) {
        uint64_t lo = a.v[i] >> off;
        uint64_t hi = (off && i + 1 < 8) ? (a.v[i + 1] << (64 - off)) : 0ULL;
        r.v[i - limb] = lo | hi;
    }
    return r;
}
static inline U512 u512_shl_bits(U512 a, unsigned k) {
    U512 r = u512_zero();
    if (k >= 512) return r;
    unsigned limb = k >> 6, off = k & 63u;
    for (int i = 7; i >= (int)limb; i--) {
        uint64_t lo = a.v[i - limb] << off;
        uint64_t hi = (off && i > (int)limb) ? (a.v[i - limb - 1] >> (64 - off)) : 0ULL;
        r.v[i] = lo | hi;
    }
    return r;
}
static inline unsigned u512_ctz(U512 a) {
    for (int i = 0; i < 8; i++) { if (a.v[i]) return (unsigned)(__builtin_ctzll(a.v[i]) + 64 * i); }
    return 512;
}
static inline int u512_bit(U512 a, unsigned i) { return i < 512 ? (int)((a.v[i >> 6] >> (i & 63u)) & 1ULL) : 0; }
static inline int u512_bitlen(U512 a) {
    for (int i = 7; i >= 0; i--) { if (a.v[i]) return (int)(64 * i + (64 - __builtin_clzll(a.v[i]))); }
    return 0;
}

static inline U512 mont_mul(U512 a, U512 b, const MontCtx512 *ctx) {
    U512 r;
    u512_mont_mul_fn(r.v, a.v, b.v, ctx);
    return r;
}
static inline U512 mont_sqr(U512 a, const MontCtx512 *ctx) { return mont_mul(a, a, ctx); }
static inline U512 to_mont512(U512 a, const MontCtx512 *ctx) { return mont_mul(a, ctx->r2, ctx); }
static inline U512 from_mont512(U512 a, const MontCtx512 *ctx) { return mont_mul(a, u512_from_u64(1), ctx); }

static inline void mont512_init(MontCtx512 *ctx, U512 n) {
    memset(ctx, 0, sizeof(*ctx));
    ctx->n = n;
    uint64_t inv = n.v[0];
    for (int i = 0; i < 6; i++) inv = inv * (2ULL - n.v[0] * inv);
    ctx->n0_inv = 0ULL - inv;
    U512 r = u512_from_u64(1);
    for (int i = 0; i < 512; i++) r = u512_add_mod(r, r, n);
    ctx->one_mont = r;
    for (int i = 0; i < 512; i++) r = u512_add_mod(r, r, n);
    ctx->r2 = r;
    ctx->nm1_mont = u512_sub(n, u512_from_u64(1));
    ctx->nm1_mont = to_mont512(ctx->nm1_mont, ctx);
}

static inline U512 u512_gcd(U512 a, U512 b) {
    if (u512_is_zero(a)) return b;
    if (u512_is_zero(b)) return a;
    unsigned sa = u512_ctz(a), sb = u512_ctz(b);
    unsigned s = sa < sb ? sa : sb;
    a = u512_shr_bits(a, sa);
    b = u512_shr_bits(b, sb);
    while (!u512_is_zero(a)) {
        a = u512_shr_bits(a, u512_ctz(a));
        b = u512_shr_bits(b, u512_ctz(b));
        if (u512_cmp(a, b) >= 0) a = u512_sub(a, b); else b = u512_sub(b, a);
    }
    return u512_shl_bits(b, s);
}

static inline U512 u512_mod(U512 a, U512 b) {
    U512 r = u512_zero();
    int hi = u512_bitlen(a);
    for (int i = hi - 1; i >= 0; i--) {
        r = u512_shl_bits(r, 1);
        r.v[0] |= (uint64_t)u512_bit(a, (unsigned)i);
        if (u512_cmp(r, b) >= 0) r = u512_sub(r, b);
    }
    return r;
}
static inline U512 u512_div_u512(U512 a, U512 b) {
    U512 q = u512_zero(), r = u512_zero();
    for (int limb = 7; limb >= 0; limb--) {
        uint64_t qw = 0;
        for (int j = 63; j >= 0; j--) {
            r = u512_shl_bits(r, 1);
            r.v[0] = r.v[0] | ((a.v[limb] >> j) & 1ULL);
            if (u512_cmp(r, b) >= 0) { r = u512_sub(r, b); qw |= (1ULL << j); }
        }
        q.v[limb] = qw;
    }
    return q;
}
static inline U512 u512_div_rem_u64(U512 a, uint64_t d, uint64_t *rem) {
    uint64_t r = 0;
    for (int i = 7; i >= 0; i--) {
        __uint128_t cur = ((__uint128_t)r << 64) | a.v[i];
        a.v[i] = (uint64_t)(cur / d); r = (uint64_t)(cur % d);
    }
    *rem = r; return a;
}
static inline U512 u512_mod_u64(U512 a, uint64_t d) { uint64_t rem; u512_div_rem_u64(a, d, &rem); return u512_from_u64(rem); }

/* Modular inverse mod odd n via binary extended GCD. Returns 1 and sets *inv on success; 0 if gcd != 1 (sets *g = gcd(a,n)). */
static inline U512 u512_halve_mod(U512 x, U512 n) {
    /* x is in [0, n), n odd: if x even -> x/2, else (x+n)/2 (exact, < n) */
    U512 s = u512_add(x, n);
    U512 src = (x.v[0] & 1ULL) ? s : x;
    return u512_shr_bits(src, 1);
}

static inline int u512_modinv(U512 a, U512 n, U512 *inv, U512 *g) {
    U512 u = u512_mod(a, n), v = n;
    U512 x1 = u512_from_u64(1), x2 = u512_zero();
    while (!u512_is_zero(u)) {
        unsigned su = u512_ctz(u);
        u = u512_shr_bits(u, su);
        for (unsigned i = 0; i < su; i++) x1 = u512_halve_mod(x1, n);
        unsigned sv = u512_ctz(v);
        v = u512_shr_bits(v, sv);
        for (unsigned i = 0; i < sv; i++) x2 = u512_halve_mod(x2, n);
        if (u512_cmp(u, v) >= 0) {
            u = u512_sub(u, v);
            x1 = u512_sub_mod(x1, x2, n);
        } else {
            v = u512_sub(v, u);
            x2 = u512_sub_mod(x2, x1, n);
        }
    }
    *g = v;
    *inv = x2;
    return u512_is_one(v) ? 1 : 0;
}

static inline U512 u512_from_dec(const char *s) {
    U512 r = u512_zero();
    for (const char *p = s; *p; p++) {
        if (*p < '0' || *p > '9') continue;
        uint64_t carry = (uint64_t)(*p - '0');
        for (int i = 0; i < 8; i++) {
            __uint128_t cur = (__uint128_t)r.v[i] * 10 + carry;
            r.v[i] = (uint64_t)cur; carry = (uint64_t)(cur >> 64);
        }
    }
    return r;
}
static inline void u512_to_dec(U512 a, char *buf) {
    char tmp[192]; int n = 0; uint64_t rem;
    do {
        a = u512_div_rem_u64(a, 10000000000000000000ULL, &rem);
        for (int k = 0; k < 19; k++) { tmp[n++] = (char)('0' + (rem % 10)); rem /= 10; }
    } while (!u512_is_zero(a));
    while (n > 1 && tmp[n - 1] == '0') n--;
    for (int i = 0; i < n; i++) buf[i] = tmp[n - 1 - i];
    buf[n] = '\0';
}
#endif