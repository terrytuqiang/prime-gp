#ifndef FB_POLLARD_PM1_H
#define FB_POLLARD_PM1_H
#include "fb_common.h"

#define POLLARD_MAX_ATTEMPT_STEPS 400000000ULL

/* Pollard-Brent: returns nontrivial factor in (1, n) or 0 on budget exhaustion. */
static U512 pollardBrentRun(U512 n, uint64_t m, uint64_t maxTotalSteps, uint64_t maxAttemptSteps, FbStats *st, uint64_t *saltCounter) {
    if ((n.v[0] & 1ULL) == 0ULL) return u512_from_u64(2);
    if (u512_cmp(n, u512_from_u64(4)) < 0) return u512_zero();
    if (m < 64) m = 64;
    if (m > 16384) m = 16384;
    if (maxAttemptSteps == 0) maxAttemptSteps = POLLARD_MAX_ATTEMPT_STEPS;
    MontCtx512 ctx;
    mont512_init(&ctx, n);
    U512 one = u512_from_u64(1);
    uint64_t totalSteps = 0;
    for (uint64_t attempt = 0; attempt < 1000000ULL; attempt++) {
        if (maxTotalSteps > 0 && totalSteps >= maxTotalSteps) break;
        if (st) st->rhoAttempts++;
        uint64_t salt = saltCounter ? (*saltCounter) : 0;
        uint64_t cVal = attempt * 2 + 1 + salt;
        uint64_t yVal = attempt * 3 + 2 + salt;
        U512 cMod = u512_cmp(n, u512_from_u64(cVal)) > 0 ? u512_from_u64(cVal) : u512_from_u64(cVal % n.v[0]);
        U512 yMod = u512_cmp(n, u512_from_u64(yVal)) > 0 ? u512_from_u64(yVal) : u512_from_u64(yVal % n.v[0]);
        if (u512_cmp(yMod, u512_from_u64(2)) < 0) yMod = u512_from_u64(2);
        U512 cMont = to_mont512(cMod, &ctx);
        U512 y = to_mont512(yMod, &ctx);
        uint64_t r = 1;
        U512 q = ctx.one_mont, g = one, x, ys, diff;
        uint64_t stepsA = 0;
        int aborted = 0;
        while (u512_is_one(g)) {
            x = y;
            q = ctx.one_mont;
            for (uint64_t i = 0; i < r; i++) {
                fb_mm(&y, &y, &y, &ctx);
                fb_addm(&y, &y, &cMont, &n);
                stepsA++;
                if (stepsA > maxAttemptSteps || (maxTotalSteps > 0 && totalSteps + stepsA >= maxTotalSteps)) { aborted = 1; break; }
            }
            if (aborted) break;
            uint64_t k = 0;
            while (k < r && u512_is_one(g)) {
                ys = y;
                uint64_t rem = r - k;
                uint64_t lim = m < rem ? m : rem;
                for (uint64_t i = 0; i < lim; i++) {
                    fb_mm(&y, &y, &y, &ctx);
                    fb_addm(&y, &y, &cMont, &n);
                    fb_subm(&diff, &x, &y, &n);
                    fb_mm(&q, &q, &diff, &ctx);
                    stepsA++;
                    if (stepsA > maxAttemptSteps || (maxTotalSteps > 0 && totalSteps + stepsA >= maxTotalSteps)) { aborted = 1; break; }
                }
                if (aborted) break;
                g = fb_gcd(q, n, st);
                k += m;
            }
            if (aborted) break;
            r <<= 1;
            if (r > (1ULL << 38)) { aborted = 1; break; }
        }
        if (!aborted && u512_cmp(g, n) == 0) {
            for (uint64_t guard = 0; guard <= m + 256; guard++) {
                fb_mm(&ys, &ys, &ys, &ctx);
                fb_addm(&ys, &ys, &cMont, &n);
                fb_subm(&diff, &x, &ys, &n);
                g = fb_gcd(diff, n, st);
                stepsA++;
                if (!u512_is_one(g)) break;
            }
        }
        totalSteps += stepsA;
        if (st) st->rhoSteps += stepsA;
        if (u512_cmp(g, one) > 0 && u512_cmp(g, n) < 0) return g;
    }
    return u512_zero();
}

/* Pollard p-1 Stage 1 with base a = 2 and Montgomery modPow. */
static U512 pollardPm1Stage1(U512 n, uint64_t B1, FbStats *st, int *overshot) {
    if (overshot) *overshot = 0;
    if (B1 < 2) return u512_zero();
    if (B1 > st->maxB1Used) st->maxB1Used = B1;
    uint64_t *primes = NULL, npr = 0;
    fb_get_primes(B1, &primes, &npr);
    if (npr == 0) return u512_zero();

    uint64_t *chunks = (uint64_t *)malloc(sizeof(uint64_t) * (npr + 16));
    if (!chunks) return u512_zero();
    int nch = 0;
    uint64_t cur = 1;
    for (uint64_t i = 0; i < npr; i++) {
        uint64_t p = primes[i];
        uint64_t pp = p;
        while (pp <= B1 / p) pp *= p;
        if (cur > ((1ULL << 62) / pp)) { chunks[nch++] = cur; cur = pp; }
        else cur *= pp;
    }
    if (cur > 1) chunks[nch++] = cur;

    MontCtx512 ctx;
    mont512_init(&ctx, n);
    U512 a_m = to_mont512(u512_from_u64(2), &ctx);
    U512 t, diff;
    U512 found = u512_zero();
    for (int c = 0; c < nch; c++) {
        fb_modpow_u64_m(&t, &a_m, chunks[c], &ctx);
        a_m = t;
        if ((c & 3) == 3 || c == nch - 1) {
            fb_subm(&diff, &a_m, &ctx.one_mont, &n);
            U512 g = fb_gcd(diff, n, st);
            if (u512_cmp(g, u512_from_u64(1)) > 0) {
                if (u512_cmp(g, n) < 0) found = g;
                else if (overshot) *overshot = 1;
                break;
            }
        }
    }
    free(chunks);
    return found;
}
#endif
