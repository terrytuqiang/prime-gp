#ifndef FB_ECM_H
#define FB_ECM_H
#include "fb_common.h"
#include <math.h>

typedef struct { U512 X, Z; } EcPoint;

static void ecXDBL(EcPoint *R, const EcPoint *P, const U512 *a24m, const MontCtx512 *ctx) {
    U512 A, B, AA, BB, E, t, X2, Z2;
    fb_addm(&A, &P->X, &P->Z, &ctx->n); fb_mm(&AA, &A, &A, ctx);
    fb_subm(&B, &P->X, &P->Z, &ctx->n); fb_mm(&BB, &B, &B, ctx);
    fb_subm(&E, &AA, &BB, &ctx->n); fb_mm(&X2, &AA, &BB, ctx);
    fb_mm(&t, a24m, &E, ctx); fb_addm(&t, &t, &BB, &ctx->n); fb_mm(&Z2, &E, &t, ctx);
    R->X = X2; R->Z = Z2;
}
static void ecXADD(EcPoint *R, const EcPoint *P, const EcPoint *Q, const EcPoint *D, const MontCtx512 *ctx) {
    U512 U1, U2, V1, V2, DA, CB, s, d, t1, t2, X, Z;
    fb_addm(&U1, &P->X, &P->Z, &ctx->n); fb_subm(&U2, &P->X, &P->Z, &ctx->n);
    fb_addm(&V1, &Q->X, &Q->Z, &ctx->n); fb_subm(&V2, &Q->X, &Q->Z, &ctx->n);
    fb_mm(&DA, &V2, &U1, ctx); fb_mm(&CB, &V1, &U2, ctx);
    fb_addm(&s, &DA, &CB, &ctx->n); fb_subm(&d, &DA, &CB, &ctx->n);
    fb_mm(&t1, &s, &s, ctx); fb_mm(&t2, &d, &d, ctx);
    fb_mm(&X, &D->Z, &t1, ctx); fb_mm(&Z, &D->X, &t2, ctx);
    R->X = X; R->Z = Z;
}

/* Correct Montgomery ladder: invariant R1 - R0 = P. bit=1 -> [sum, dbl(R1)], bit=0 -> [dbl(R0), sum]. */
static void ecScalarMulX(EcPoint *Out, uint64_t k, const EcPoint *P, const U512 *a24m, const MontCtx512 *ctx) {
    EcPoint R0 = *P, R1;
    ecXDBL(&R1, P, a24m, ctx);
    if (k <= 1) { *Out = (k == 1) ? *P : R1; return; }
    int hb = 63 - __builtin_clzll(k);
    for (int i = hb - 1; i >= 0; i--) {
        int bit = (int)((k >> i) & 1ULL);
        const EcPoint *DIn = bit ? &R1 : &R0;
        EcPoint sum, dbl;
        ecXADD(&sum, &R0, &R1, P, ctx);
        ecXDBL(&dbl, DIn, a24m, ctx);
        if (bit) { R0 = sum; R1 = dbl; } else { R0 = dbl; R1 = sum; }
    }
    *Out = R0;
}

/* Suyama parametrization. All point coords in Montgomery domain. */
static int ecSuyama(uint64_t sigma, const MontCtx512 *ctx, U512 *a24m, EcPoint *P, U512 *factor) {
    U512 sm = to_mont512(u512_from_u64(sigma), ctx);
    U512 five = to_mont512(u512_from_u64(5), ctx);
    U512 s2, u, v, u3, v3, vu, vu3, num, den, t;
    fb_mm(&s2, &sm, &sm, ctx); fb_subm(&u, &s2, &five, &ctx->n);
    fb_addm(&t, &sm, &sm, &ctx->n); fb_addm(&v, &t, &t, &ctx->n); /* v = 4*sigma (mont) */
    fb_mm(&s2, &u, &u, ctx); fb_mm(&u3, &s2, &u, ctx);
    fb_mm(&s2, &v, &v, ctx); fb_mm(&v3, &s2, &v, ctx);
    fb_subm(&vu, &v, &u, &ctx->n);
    fb_mm(&s2, &vu, &vu, ctx); fb_mm(&vu3, &s2, &vu, ctx);
    fb_addm(&t, &u, &u, &ctx->n); fb_addm(&t, &t, &u, &ctx->n); fb_addm(&t, &t, &v, &ctx->n);
    fb_mm(&num, &vu3, &t, ctx); /* (v-u)^3 (3u+v) */
    fb_mm(&den, &u3, &v, ctx);
    fb_addm(&t, &den, &den, &ctx->n); fb_addm(&den, &t, &t, &ctx->n);
    fb_addm(&t, &den, &den, &ctx->n); fb_addm(&den, &t, &t, &ctx->n); /* 16*u3*v */
    U512 den_n = from_mont512(den, ctx), inv, gg;
    if (!u512_modinv(den_n, ctx->n, &inv, &gg)) {
        if (u512_cmp(gg, u512_from_u64(1)) > 0 && u512_cmp(gg, ctx->n) < 0) { *factor = gg; return -1; }
        return 1;
    }
    U512 invm = to_mont512(inv, ctx);
    fb_mm(a24m, &num, &invm, ctx);
    P->X = u3; P->Z = v3;
    return 0;
}

/* Batch affine x coordinates out[i] = X_i / Z_i in Mont domain.
 * Returns 1 on success, 0 if batch gcd failed without nontrivial factor (caller skips),
 * and sets *factor if a nontrivial factor is found via gcd. */
static int ecBatchAffX(U512 *outXaff, const EcPoint *pts, int cnt, const MontCtx512 *ctx, U512 *scratch, U512 *factor, FbStats *st) {
    scratch[0] = ctx->one_mont;
    for (int i = 0; i < cnt; i++) fb_mm(&scratch[i + 1], &scratch[i], &pts[i].Z, ctx);
    U512 prod_n = from_mont512(scratch[cnt], ctx), inv_n, g;
    if (!u512_modinv(prod_n, ctx->n, &inv_n, &g)) {
        if (st) st->gcdCalls++;
        if (u512_cmp(g, u512_from_u64(1)) > 0 && u512_cmp(g, ctx->n) < 0) { *factor = g; return -1; }
        return 0;
    }
    U512 acc = to_mont512(inv_n, ctx);
    for (int i = cnt - 1; i >= 0; i--) {
        U512 zinv;
        fb_mm(&zinv, &acc, &scratch[i], ctx);
        fb_mm(&outXaff[i], &zinv, &pts[i].X, ctx);
        fb_mm(&acc, &acc, &pts[i].Z, ctx);
    }
    return 1;
}

typedef struct {
    uint64_t *chunks; size_t chunksCap;
    EcPoint *babies; size_t babiesCap;
    U512 *bxAff; size_t bxAffCap;
    U512 *scr; size_t scrCap;
    EcPoint gpts[64];
    U512 gxAff[64];
} EcWorkspace;
static EcWorkspace g_ec_ws;

static int ecEnsureWorkspace(int nChunks, uint64_t m) {
    if (m > 500000) m = 500000;
    if ((size_t)nChunks > g_ec_ws.chunksCap) {
        size_t cap = (size_t)nChunks + 64;
        uint64_t *p = (uint64_t *)malloc(sizeof(uint64_t) * cap);
        if (!p) return 0;
        if (g_ec_ws.chunks) free(g_ec_ws.chunks);
        g_ec_ws.chunks = p; g_ec_ws.chunksCap = cap;
    }
    size_t mCap = (size_t)m + 4;
    if (mCap > g_ec_ws.babiesCap) {
        EcPoint *p = (EcPoint *)malloc(sizeof(EcPoint) * mCap);
        if (!p) return 0;
        if (g_ec_ws.babies) free(g_ec_ws.babies);
        g_ec_ws.babies = p; g_ec_ws.babiesCap = mCap;
    }
    if (mCap > g_ec_ws.bxAffCap) {
        U512 *p = (U512 *)malloc(sizeof(U512) * mCap);
        if (!p) return 0;
        if (g_ec_ws.bxAff) free(g_ec_ws.bxAff);
        g_ec_ws.bxAff = p; g_ec_ws.bxAffCap = mCap;
    }
    if (mCap > g_ec_ws.scrCap) {
        U512 *p = (U512 *)malloc(sizeof(U512) * mCap);
        if (!p) return 0;
        if (g_ec_ws.scr) free(g_ec_ws.scr);
        g_ec_ws.scr = p; g_ec_ws.scrCap = mCap;
    }
    return 1;
}

/* Run up to maxCurves ECM curves at (B1, B2) on composite N.
 * Returns nontrivial factor in (1, N) or 0; sets *stageOut to 1 or 2 on hit. */
static U512 ecmRunBatch(U512 N, uint64_t B1, uint64_t B2, uint64_t maxCurves, uint64_t *sigmaState, FbStats *st, int *stageOut) {
    if (B1 < 2) B1 = 2;
    if (B1 > 20000000ULL) B1 = 20000000ULL;
    if (B2 <= B1) B2 = B1;
    if (maxCurves == 0) maxCurves = 1;
    if (B1 > st->maxB1Used) st->maxB1Used = B1;
    if (stageOut) *stageOut = 1;

    MontCtx512 ctx;
    mont512_init(&ctx, N);
    uint64_t *primes = NULL, npr = 0;
    fb_get_primes(B1, &primes, &npr);
    int nch = 0;
    if (npr > 0) {
        /* Upper bound on chunks: at most npr + 1 */
        if (!ecEnsureWorkspace((int)(npr + 16), 64)) return u512_zero();
    }
    uint64_t m = 60;
    if (B2 > B1) {
        double diff = (double)(B2 - B1);
        double rt = sqrt(diff);
        if (rt > 1e9) rt = 1e9;
        m = (uint64_t)rt;
        if (m < 60) m = 60;
        if (m > 200000) m = 200000;
    }
    if (!ecEnsureWorkspace((int)(npr + 16), m)) return u512_zero();

    uint64_t curExp = 1;
    for (uint64_t i = 0; i < npr; i++) {
        uint64_t p = primes[i];
        uint64_t pp = p;
        while (pp <= B1 / p) pp *= p;
        if (curExp > ((1ULL << 62) / pp)) { g_ec_ws.chunks[nch++] = curExp; curExp = pp; }
        else curExp *= pp;
    }
    if (curExp > 1) g_ec_ws.chunks[nch++] = curExp;

    int64_t kStart = (int64_t)(B1 / m); if (kStart < 2) kStart = 2;
    int64_t kEnd = (int64_t)((B2 + m - 1) / m);
    int64_t nG = (kEnd >= kStart) ? (kEnd - kStart + 1) : 0;
    uint64_t *chunks = g_ec_ws.chunks;
    EcPoint *babies = g_ec_ws.babies;
    U512 *bxAff = g_ec_ws.bxAff;
    U512 *scr = g_ec_ws.scr;
    U512 one = u512_from_u64(1);
    uint64_t curvesDone = 0;

    for (uint64_t c = 0; c < maxCurves; c++) {
        if (*sigmaState > (1ULL << 60) || *sigmaState < 11) *sigmaState = 11;
        *sigmaState += 7;
        curvesDone++;
        U512 a24m, fac = u512_zero();
        EcPoint P;
        int sc = ecSuyama(*sigmaState, &ctx, &a24m, &P, &fac);
        if (sc == -1) {
            st->ecmStage1Hits++; st->ecmCurves += curvesDone;
            fb_prog_ecm(curvesDone, maxCurves, B1, 1, 1, fac, 1);
            if (stageOut) *stageOut = 1;
            return fac;
        }
        if (sc != 0) continue;
        EcPoint Q = P;
        for (int i = 0; i < nch; i++) ecScalarMulX(&Q, chunks[i], &Q, &a24m, &ctx);
        U512 g1 = fb_gcd(Q.Z, N, st);
        if (u512_cmp(g1, one) > 0 && u512_cmp(g1, N) < 0) {
            st->ecmStage1Hits++; st->ecmCurves += curvesDone;
            fb_prog_ecm(curvesDone, maxCurves, B1, 1, 1, g1, 1);
            if (stageOut) *stageOut = 1;
            return g1;
        }
        if (!u512_is_one(g1)) continue;

        if (B2 > B1 && nG > 0) {
            babies[0] = Q;
            ecXDBL(&babies[1], &Q, &a24m, &ctx);
            for (uint64_t j = 2; j < m; j++) ecXADD(&babies[j], &babies[j - 1], &Q, &babies[j - 2], &ctx);
            U512 bFac = u512_zero();
            int brc = ecBatchAffX(bxAff, babies, (int)m, &ctx, scr, &bFac, st);
            if (brc == -1) {
                st->ecmStage2Hits++; st->ecmCurves += curvesDone;
                fb_prog_ecm(curvesDone, maxCurves, B1, 1, 2, bFac, 1);
                if (stageOut) *stageOut = 2;
                return bFac;
            }
            if (brc == 0) continue;
            EcPoint S, prev, cur;
            ecScalarMulX(&S, m, &Q, &a24m, &ctx);
            ecScalarMulX(&cur, (uint64_t)kStart * m, &Q, &a24m, &ctx);
            ecScalarMulX(&prev, (uint64_t)(kStart - 1) * m, &Q, &a24m, &ctx);
            int hit = 0;
            for (int64_t gb = 0; gb < nG && !hit; gb += 32) {
                int cnt = (nG - gb < 32) ? (int)(nG - gb) : 32;
                for (int t = 0; t < cnt; t++) {
                    EcPoint next;
                    g_ec_ws.gpts[t] = cur;
                    ecXADD(&next, &cur, &S, &prev, &ctx);
                    prev = cur; cur = next;
                }
                U512 gFac = u512_zero();
                int grc = ecBatchAffX(g_ec_ws.gxAff, g_ec_ws.gpts, cnt, &ctx, scr, &gFac, st);
                if (grc == -1) { fac = gFac; hit = 1; break; }
                if (grc == 0) continue;
                U512 acc = ctx.one_mont, term;
                for (int t = 0; t < cnt; t++) {
                    U512 xg = g_ec_ws.gxAff[t];
                    for (uint64_t j = 0; j < m; j++) {
                        fb_subm(&term, &bxAff[j], &xg, &N);
                        fb_mm(&acc, &acc, &term, &ctx);
                    }
                }
                U512 g = fb_gcd(acc, N, st);
                if (u512_cmp(g, one) > 0) {
                    if (u512_cmp(g, N) < 0) { fac = g; hit = 1; break; }
                    for (int t = 0; t < cnt && !hit; t++) {
                        for (uint64_t j = 0; j < m; j++) {
                            fb_subm(&term, &bxAff[j], &g_ec_ws.gxAff[t], &N);
                            U512 gg = fb_gcd(term, N, st);
                            if (u512_cmp(gg, one) > 0 && u512_cmp(gg, N) < 0) { fac = gg; hit = 1; break; }
                        }
                    }
                }
            }
            if (hit) {
                st->ecmStage2Hits++; st->ecmCurves += curvesDone;
                fb_prog_ecm(curvesDone, maxCurves, B1, 1, 2, fac, 1);
                if (stageOut) *stageOut = 2;
                return fac;
            }
        }
        /* throttled per-curve progress (curve 1, >=150ms, etc.) */
        fb_prog_ecm(curvesDone, maxCurves, B1, 0, 1, one, 0);
    }
    st->ecmCurves += curvesDone;
    /* level end progress (forced) */
    fb_prog_ecm(curvesDone, maxCurves, B1, 0, 1, one, 1);
    return u512_zero();
}
#endif
