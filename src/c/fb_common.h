#ifndef FB_COMMON_H
#define FB_COMMON_H
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <windows.h>
#include "u512_opt.h"

#define MAX_FACTORS 1024
#define SMALL_SIEVE_MAX 20000
#define NUM_TRIAL_PRIMES 1024

typedef struct {
    uint64_t rhoSteps;
    uint64_t rhoAttempts;
    uint64_t gcdCalls;
    uint64_t mrTests;
    uint64_t trialDivisions;
    uint64_t pm1Hits;
    uint64_t pollardFinds;
    uint64_t ecmCurves;
    uint64_t ecmStage1Hits;
    uint64_t ecmStage2Hits;
    uint64_t maxB1Used;
} FbStats;

typedef struct {
    U512 items[MAX_FACTORS];
    int count;
} FactorList;

static uint8_t IS_PRIME_SMALL[SMALL_SIEVE_MAX + 1];
static uint32_t TRIAL_PRIMES[1024];

static void fb_init_small_primes(void) {
    memset(IS_PRIME_SMALL, 1, sizeof(IS_PRIME_SMALL));
    IS_PRIME_SMALL[0] = 0; IS_PRIME_SMALL[1] = 0;
    for (int i = 2; i * i <= SMALL_SIEVE_MAX; i++) {
        if (IS_PRIME_SMALL[i]) {
            for (int j = i * i; j <= SMALL_SIEVE_MAX; j += i) IS_PRIME_SMALL[j] = 0;
        }
    }
    int cnt = 0;
    for (int i = 2; i <= SMALL_SIEVE_MAX && cnt < NUM_TRIAL_PRIMES; i++) {
        if (IS_PRIME_SMALL[i]) TRIAL_PRIMES[cnt++] = (uint32_t)i;
    }
}

static const uint64_t MR_BASES_64[24] = {
    2ULL, 3ULL, 5ULL, 7ULL, 11ULL, 13ULL, 17ULL, 19ULL, 23ULL, 29ULL, 31ULL, 37ULL,
    41ULL, 43ULL, 47ULL, 53ULL,
    11400714819323198485ULL, 13787848793156543929ULL, 10723151780598845931ULL, 15485907386658061715ULL,
    11935478331139676353ULL, 14029467366897019727ULL, 1609587929392839161ULL, 18397679294719823053ULL
};

/* U512 gcd with stats counting wrapper */
static inline U512 fb_gcd(U512 a, U512 b, FbStats *st) {
    if (st) st->gcdCalls++;
    return u512_gcd(a, b);
}

/* In-place safe Montgomery multiply (asm writes out only after all inputs read). */
static inline void fb_mm(U512 *r, const U512 *a, const U512 *b, const MontCtx512 *ctx) {
    u512_mont_mul_fn(r->v, a->v, b->v, ctx);
}
static inline void fb_addm(U512 *r, const U512 *a, const U512 *b, const U512 *n) {
    uint64_t s0,s1,s2,s3,s4,s5,s6,s7, d0,d1,d2,d3,d4,d5,d6,d7;
    unsigned char c = 0, br = 0;
    c = _addcarry_u64(c, a->v[0], b->v[0], &s0); c = _addcarry_u64(c, a->v[1], b->v[1], &s1);
    c = _addcarry_u64(c, a->v[2], b->v[2], &s2); c = _addcarry_u64(c, a->v[3], b->v[3], &s3);
    c = _addcarry_u64(c, a->v[4], b->v[4], &s4); c = _addcarry_u64(c, a->v[5], b->v[5], &s5);
    c = _addcarry_u64(c, a->v[6], b->v[6], &s6); c = _addcarry_u64(c, a->v[7], b->v[7], &s7);
    (void)c;
    br = _subborrow_u64(br, s0, n->v[0], &d0); br = _subborrow_u64(br, s1, n->v[1], &d1);
    br = _subborrow_u64(br, s2, n->v[2], &d2); br = _subborrow_u64(br, s3, n->v[3], &d3);
    br = _subborrow_u64(br, s4, n->v[4], &d4); br = _subborrow_u64(br, s5, n->v[5], &d5);
    br = _subborrow_u64(br, s6, n->v[6], &d6); br = _subborrow_u64(br, s7, n->v[7], &d7);
    r->v[0] = br ? s0 : d0; r->v[1] = br ? s1 : d1; r->v[2] = br ? s2 : d2; r->v[3] = br ? s3 : d3;
    r->v[4] = br ? s4 : d4; r->v[5] = br ? s5 : d5; r->v[6] = br ? s6 : d6; r->v[7] = br ? s7 : d7;
}
static inline void fb_subm(U512 *r, const U512 *a, const U512 *b, const U512 *n) {
    uint64_t d0,d1,d2,d3,d4,d5,d6,d7, s0,s1,s2,s3,s4,s5,s6,s7;
    unsigned char br = 0, c = 0;
    br = _subborrow_u64(br, a->v[0], b->v[0], &d0); br = _subborrow_u64(br, a->v[1], b->v[1], &d1);
    br = _subborrow_u64(br, a->v[2], b->v[2], &d2); br = _subborrow_u64(br, a->v[3], b->v[3], &d3);
    br = _subborrow_u64(br, a->v[4], b->v[4], &d4); br = _subborrow_u64(br, a->v[5], b->v[5], &d5);
    br = _subborrow_u64(br, a->v[6], b->v[6], &d6); br = _subborrow_u64(br, a->v[7], b->v[7], &d7);
    c = _addcarry_u64(0, d0, n->v[0], &s0); c = _addcarry_u64(c, d1, n->v[1], &s1);
    c = _addcarry_u64(c, d2, n->v[2], &s2); c = _addcarry_u64(c, d3, n->v[3], &s3);
    c = _addcarry_u64(c, d4, n->v[4], &s4); c = _addcarry_u64(c, d5, n->v[5], &s5);
    c = _addcarry_u64(c, d6, n->v[6], &s6); c = _addcarry_u64(c, d7, n->v[7], &s7);
    (void)c;
    r->v[0] = br ? s0 : d0; r->v[1] = br ? s1 : d1; r->v[2] = br ? s2 : d2; r->v[3] = br ? s3 : d3;
    r->v[4] = br ? s4 : d4; r->v[5] = br ? s5 : d5; r->v[6] = br ? s6 : d6; r->v[7] = br ? s7 : d7;
}

/* a^e in Montgomery domain (base is already in Mont domain; result in Mont domain). */
static inline void fb_modpow_mont_m(U512 *out, const U512 *base_m, U512 e, const MontCtx512 *ctx) {
    U512 r = ctx->one_mont, b = *base_m;
    int hb = u512_bitlen(e);
    for (int i = hb - 1; i >= 0; i--) {
        fb_mm(&r, &r, &r, ctx);
        if (u512_bit(e, (unsigned)i)) fb_mm(&r, &r, &b, ctx);
    }
    *out = r;
}
static inline void fb_modpow_u64_m(U512 *out, const U512 *base_m, uint64_t e, const MontCtx512 *ctx) {
    U512 r = ctx->one_mont;
    if (e == 0) { *out = r; return; }
    int hb = 63 - __builtin_clzll(e);
    for (int i = hb; i >= 0; i--) {
        fb_mm(&r, &r, &r, ctx);
        if ((e >> i) & 1ULL) fb_mm(&r, &r, base_m, ctx);
    }
    *out = r;
}

static int fb_isPrime(U512 n, FbStats *stats) {
    if (u512_cmp(n, u512_from_u64(2000)) <= 0) {
        if (n.v[1] || n.v[0] > 2000) return 0;
        return IS_PRIME_SMALL[n.v[0]] != 0;
    }
    if ((n.v[0] & 1ULL) == 0ULL) return 0;
    MontCtx512 ctx;
    mont512_init(&ctx, n);
    U512 one = u512_from_u64(1), two = u512_from_u64(2);
    U512 nm1 = u512_sub(n, one);
    unsigned s = u512_ctz(nm1);
    U512 d = u512_shr_bits(nm1, s);
    int hb = u512_bitlen(d) - 1;
    for (int bi = 0; bi < 24; bi++) {
        uint64_t b = MR_BASES_64[bi];
        U512 bu = u512_from_u64(b);
        U512 a;
        if (u512_cmp(n, bu) > 0) a = bu;
        else a = u512_from_u64(b % n.v[0]);
        if (u512_cmp(a, two) < 0) continue;
        if (stats) stats->mrTests++;
        U512 am = to_mont512(a, &ctx);
        U512 x = am;
        for (int i = hb - 1; i >= 0; i--) {
            fb_mm(&x, &x, &x, &ctx);
            if (u512_bit(d, (unsigned)i)) fb_mm(&x, &x, &am, &ctx);
        }
        if (u512_eq(x, ctx.one_mont) || u512_eq(x, ctx.nm1_mont)) continue;
        int composite = 1;
        for (unsigned j = 0; j + 1 < s; j++) {
            fb_mm(&x, &x, &x, &ctx);
            if (u512_eq(x, ctx.nm1_mont)) { composite = 0; break; }
            if (u512_eq(x, ctx.one_mont)) { composite = 1; break; }
        }
        if (composite) return 0;
    }
    return 1;
}

/* Progress helpers (stderr only; never during warmup). */
static int g_progress_enabled = 0;
static int g_in_warmup = 0;
static uint64_t g_last_ecm_prog_qpc = 0;

static inline uint64_t fb_qpc_now(void) { LARGE_INTEGER t; QueryPerformanceCounter(&t); return (uint64_t)t.QuadPart; }
static inline uint64_t fb_qpc_freq(void) { static uint64_t f = 0; if (!f) { LARGE_INTEGER t; QueryPerformanceFrequency(&t); f = (uint64_t)t.QuadPart; } return f; }

static int u512_dec_digits(U512 x) {
    char buf[200];
    u512_to_dec(x, buf);
    return (int)strlen(buf);
}

static void fb_prog_pm1(uint64_t b1, int found, U512 factor) {
    if (!g_progress_enabled || g_in_warmup) return;
    if (found) {
        fprintf(stderr, "FBPROG {\"method\":\"pm1\",\"b1\":%llu,\"found\":true,\"factorDigits\":%d}\n",
            (unsigned long long)b1, u512_dec_digits(factor));
    } else {
        fprintf(stderr, "FBPROG {\"method\":\"pm1\",\"b1\":%llu,\"found\":false}\n", (unsigned long long)b1);
    }
    fflush(stderr);
}

static void fb_prog_ecm(uint64_t curves, uint64_t maxCurves, uint64_t b1, int found, int stage, U512 factor, int force) {
    if (!g_progress_enabled || g_in_warmup) return;
    uint64_t now = fb_qpc_now(), freq = fb_qpc_freq();
    if (!force && curves != 1 && g_last_ecm_prog_qpc != 0 && (now - g_last_ecm_prog_qpc) * 1000ULL < 150ULL * freq) return;
    g_last_ecm_prog_qpc = now;
    if (found) {
        fprintf(stderr, "FBPROG {\"method\":\"ecm\",\"curves\":%llu,\"maxCurves\":%llu,\"b1\":%llu,\"found\":true,\"stage\":%d,\"factorDigits\":%d}\n",
            (unsigned long long)curves, (unsigned long long)maxCurves, (unsigned long long)b1, stage, u512_dec_digits(factor));
    } else {
        fprintf(stderr, "FBPROG {\"method\":\"ecm\",\"curves\":%llu,\"maxCurves\":%llu,\"b1\":%llu,\"found\":false,\"stage\":1}\n",
            (unsigned long long)curves, (unsigned long long)maxCurves, (unsigned long long)b1);
    }
    fflush(stderr);
}

/* Cached prime table up to requested limit. */
static uint64_t *g_prime_list = NULL;
static uint64_t g_prime_count = 0;
static uint64_t g_prime_limit = 0;

static void fb_get_primes(uint64_t limit, uint64_t **outArr, uint64_t *outCnt) {
    if (limit > g_prime_limit) {
        uint64_t cap = limit < 1000000ULL ? 1000000ULL : limit;
        if (cap > 50000000ULL) cap = limit;
        uint8_t *sv = (uint8_t *)calloc((size_t)(cap + 1), 1);
        uint64_t *pr = (uint64_t *)malloc(sizeof(uint64_t) * (cap / 2 + 16));
        uint64_t cnt = 0;
        if (sv && pr) {
            for (uint64_t i = 2; i <= cap; i++) {
                if (!sv[i]) {
                    pr[cnt++] = i;
                    if (i * i <= cap) { for (uint64_t j = i * i; j <= cap; j += i) sv[j] = 1; }
                }
            }
        }
        free(sv);
        if (g_prime_list) free(g_prime_list);
        g_prime_list = pr;
        g_prime_count = cnt;
        g_prime_limit = cnt ? cap : 0;
    }
    uint64_t cnt = 0;
    while (cnt < g_prime_count && g_prime_list[cnt] <= limit) cnt++;
    *outArr = g_prime_list;
    *outCnt = cnt;
}
#endif