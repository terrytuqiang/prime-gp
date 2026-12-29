#ifndef U512_MONT_H
#define U512_MONT_H
/* 512-bit unsigned integers (8 x uint64_t limbs) + Montgomery modular multiplication.
 * Supports any odd modulus n < 2^470 (comfortably covers 128 decimal digits < 2^426). */
#include <stdint.h>
#include <string.h>
typedef struct { uint64_t v[8]; } U512;
typedef struct { U512 n; uint64_t n0_inv; U512 r2; U512 one_mont; U512 nm1_mont; } MontCtx512;
static inline U512 u512_zero(void) { U512 r; memset(&r, 0, sizeof(r)); return r; }
static inline U512 u512_from_u64(uint64_t x) { U512 r = u512_zero(); r.v[0] = x; return r; }
static inline int u512_is_zero(U512 a) { return (a.v[0]|a.v[1]|a.v[2]|a.v[3]|a.v[4]|a.v[5]|a.v[6]|a.v[7]) == 0; }
static inline int u512_cmp(U512 a, U512 b) { for (int i = 7; i >= 0; i--) { if (a.v[i] < b.v[i]) return -1; if (a.v[i] > b.v[i]) return 1; } return 0; }
static inline int u512_eq(U512 a, U512 b) { return u512_cmp(a, b) == 0; }
static inline U512 u512_add(U512 a, U512 b) { U512 r; uint64_t c = 0; for (int i = 0; i < 8; i++) { __uint128_t s = (__uint128_t)a.v[i] + b.v[i] + c; r.v[i] = (uint64_t)s; c = (uint64_t)(s >> 64); } return r; }
static inline U512 u512_sub(U512 a, U512 b) { U512 r; uint64_t borrow = 0; for (int i = 0; i < 8; i++) { __uint128_t bi = (__uint128_t)b.v[i] + borrow; r.v[i] = (uint64_t)((__uint128_t)a.v[i] - bi); borrow = ((__uint128_t)a.v[i] < bi) ? 1 : 0; } return r; }
static inline U512 u512_add_mod(U512 a, U512 b, U512 n) { U512 s = u512_add(a, b); if (u512_cmp(s, n) >= 0) s = u512_sub(s, n); return s; }
static inline U512 u512_sub_mod(U512 a, U512 b, U512 n) { if (u512_cmp(a, b) >= 0) return u512_sub(a, b); return u512_sub(n, u512_sub(b, a)); }
static inline U512 u512_shr_bits(U512 a, unsigned k) { if (k >= 512) return u512_zero(); U512 r = u512_zero(); unsigned limb = k / 64, off = k % 64; for (unsigned i = limb; i < 8; i++) { r.v[i - limb] |= a.v[i] >> off; if (off != 0 && i + 1 < 8) r.v[i - limb] |= a.v[i + 1] << (64 - off); } return r; }
static inline U512 u512_shl_bits(U512 a, unsigned k) { if (k >= 512) return u512_zero(); U512 r = u512_zero(); unsigned limb = k / 64, off = k % 64; for (int i = 7; i >= (int)limb; i--) { r.v[i] |= a.v[i - limb] << off; if (off != 0 && i > (int)limb) r.v[i] |= a.v[i - limb - 1] >> (64 - off); } return r; }
static inline unsigned u512_ctz(U512 a) { for (int i = 0; i < 8; i++) { if (a.v[i]) return (unsigned)(__builtin_ctzll(a.v[i]) + 64 * i); } return 512; }
static inline int u512_bit(U512 a, unsigned i) { if (i >= 512) return 0; return (int)((a.v[i/64] >> (i%64)) & 1ULL); }
static inline int u512_bitlen(U512 a) { for (int i = 7; i >= 0; i--) { if (a.v[i]) return (int)(64*i + (64 - __builtin_clzll(a.v[i]))); } return 0; }
static inline void u512_mul_wide(U512 a, U512 b, uint64_t out[16]) { for (int i = 0; i < 16; i++) out[i] = 0; for (int i = 0; i < 8; i++) { uint64_t carry = 0; for (int j = 0; j < 8; j++) { __uint128_t cur = (__uint128_t)a.v[i] * b.v[j] + out[i + j] + carry; out[i + j] = (uint64_t)cur; carry = (uint64_t)(cur >> 64); } out[i + 8] = carry; } }
static inline U512 mont_mul512(U512 a, U512 b, const MontCtx512 *ctx) {
    uint64_t t[16]; u512_mul_wide(a, b, t);
    for (int i = 0; i < 8; i++) {
        uint64_t u = t[i] * ctx->n0_inv; __uint128_t carry = 0;
        for (int j = 0; j < 8; j++) { __uint128_t cur = (__uint128_t)u * ctx->n.v[j] + t[i + j] + carry; t[i + j] = (uint64_t)cur; carry = cur >> 64; }
        __uint128_t s = (__uint128_t)t[i + 8] + carry; t[i + 8] = (uint64_t)s; uint64_t c = (uint64_t)(s >> 64);
        for (int k = i + 9; c != 0 && k < 16; k++) { uint64_t old = t[k]; t[k] = old + c; c = (t[k] < old) ? 1ULL : 0ULL; }
    }
    U512 r; for (int j = 0; j < 8; j++) r.v[j] = t[8 + j];
    if (u512_cmp(r, ctx->n) >= 0) r = u512_sub(r, ctx->n);
    return r;
}
static inline void mont512_init(MontCtx512 *ctx, U512 n) { memset(ctx, 0, sizeof(*ctx)); ctx->n = n; uint64_t inv = n.v[0]; for (int i = 0; i < 6; i++) inv = inv * (2ULL - n.v[0] * inv); ctx->n0_inv = (uint64_t)(0ULL - inv); U512 r = u512_from_u64(1); for (int i = 0; i < 512; i++) r = u512_add_mod(r, r, n); ctx->one_mont = r; for (int i = 0; i < 512; i++) r = u512_add_mod(r, r, n); ctx->r2 = r; ctx->nm1_mont = mont_mul512(u512_sub(n, u512_from_u64(1)), ctx->r2, ctx); }
static inline U512 to_mont512(U512 a, const MontCtx512 *ctx) { return mont_mul512(a, ctx->r2, ctx); }
static inline U512 from_mont512(U512 a, const MontCtx512 *ctx) { return mont_mul512(a, u512_from_u64(1), ctx); }
static inline U512 u512_gcd(U512 a, U512 b) { if (u512_is_zero(a)) return b; if (u512_is_zero(b)) return a; unsigned sa = u512_ctz(a), sb = u512_ctz(b); unsigned s = sa < sb ? sa : sb; a = u512_shr_bits(a, sa); b = u512_shr_bits(b, sb); while (!u512_is_zero(a)) { a = u512_shr_bits(a, u512_ctz(a)); b = u512_shr_bits(b, u512_ctz(b)); if (u512_cmp(a, b) >= 0) a = u512_sub(a, b); else b = u512_sub(b, a); } return u512_shl_bits(b, s); }
static inline U512 u512_mod(U512 a, U512 b) { U512 r = u512_zero(); int hi = u512_bitlen(a); for (int i = hi - 1; i >= 0; i--) { r = u512_shl_bits(r, 1); r.v[0] |= (uint64_t)u512_bit(a, (unsigned)i); if (u512_cmp(r, b) >= 0) r = u512_sub(r, b); } return r; }
static inline U512 u512_div_u512(U512 a, U512 b) { U512 q = u512_zero(), r = u512_zero(); int hi = u512_bitlen(a); for (int i = hi - 1; i >= 0; i--) { r = u512_shl_bits(r, 1); r.v[0] |= (uint64_t)u512_bit(a, (unsigned)i); if (u512_cmp(r, b) >= 0) { r = u512_sub(r, b); q.v[i/64] |= (1ULL << (i%64)); } } return q; }
static inline U512 u512_div_rem_u64(U512 a, uint64_t d, uint64_t *rem) { uint64_t r = 0; for (int i = 7; i >= 0; i--) { __uint128_t cur = ((__uint128_t)r << 64) | a.v[i]; a.v[i] = (uint64_t)(cur / d); r = (uint64_t)(cur % d); } *rem = r; return a; }
static inline U512 u512_from_dec(const char *s) { U512 r = u512_zero(); for (const char *p = s; *p; p++) { if (*p < '0' || *p > '9') continue; uint64_t carry = (uint64_t)(*p - '0'); for (int i = 0; i < 8; i++) { __uint128_t cur = (__uint128_t)r.v[i] * 10 + carry; r.v[i] = (uint64_t)cur; carry = (uint64_t)(cur >> 64); } } return r; }
static inline void u512_to_dec(U512 a, char *buf) { char tmp[192]; int n = 0; uint64_t rem; do { a = u512_div_rem_u64(a, 10000000000000000000ULL, &rem); for (int k = 0; k < 19; k++) { tmp[n++] = (char)('0' + (rem % 10)); rem /= 10; } } while (!u512_is_zero(a)); while (n > 1 && tmp[n - 1] == '0') n--; for (int i = 0; i < n; i++) buf[i] = tmp[n - 1 - i]; buf[n] = '\0'; }
#endif