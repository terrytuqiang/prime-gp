#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <windows.h>
#include "fb_common.h"
#include "fb_pollard_pm1.h"
#include "fb_ecm.h"

#ifndef POLLARD_M
#define POLLARD_M 256ULL
#endif
#define POLLARD_M_PRE 256ULL
#ifndef AUTO_POLLARD_BUDGET
#define AUTO_POLLARD_BUDGET 400000ULL
#endif

typedef enum { ALGO_AUTO = 0, ALGO_POLLARD = 1, ALGO_PMINUS1 = 2, ALGO_ECM = 3 } AlgoMode;

typedef struct {
    AlgoMode algo;
    const char *algoStr;
    uint64_t b1, b2, curves;
    int warmup, progress;
} CliOpts;

static const char *WARMUP_STRS[8] = {
    "914381237002331794658760647846546071436552608006375270884572915730940509961330182589934103424207315403436091796510065351",
    "9354130107811563378256243044704525521207187593897151924060592765680215965531698260238290553326693459323324887206085470429",
    "53228526142573849605997488554126842099620814965808930111992997196230671489781600661175028062336020813595243742240754706517",
    "969815618173257608310202994259610611780166134336344425877637546535032096280494495153929433364360710226088750900874153732733",
    "6099057013951442281645644182519825640636650677260373779398047934490567918131559833172841383811389743864648657920878928946483",
    "72746978579902699950280538836594839785270376503597793143806559113590530433085732427675953345510375057392598354681363231217893",
    "898975845732900109068401077314477924872948856324699876474439276684736598254140333134119643777025402150800279866139803019074213",
    "4225459176268709596971128949016194687108739561075608169237457602975383564648207058910376227151261212232872661316272694282769801"
};

static void pushFactor(FactorList *fl, U512 f) {
    if (fl->count < MAX_FACTORS) fl->items[fl->count++] = f;
}

static void trialDivide(U512 *rem, FactorList *fl, FbStats *st) {
    for (int i = 0; i < NUM_TRIAL_PRIMES; i++) {
        uint64_t p = TRIAL_PRIMES[i];
        U512 pp = u512_from_u64(p * p);
        if (u512_cmp(*rem, pp) < 0) break;
        uint64_t r = 0;
        U512 q = u512_div_rem_u64(*rem, p, &r);
        st->trialDivisions++;
        while (r == 0) {
            pushFactor(fl, u512_from_u64(p));
            *rem = q;
            if (u512_is_one(*rem)) break;
            q = u512_div_rem_u64(*rem, p, &r);
            st->trialDivisions++;
        }
        if (u512_is_one(*rem)) break;
    }
}

static void pollardFactorRec(U512 n, FactorList *fl, FbStats *st, uint64_t *salt) {
    while (!u512_is_one(n) && (n.v[0] & 1ULL) == 0ULL) {
        pushFactor(fl, u512_from_u64(2));
        n = u512_shr_bits(n, 1);
    }
    if (u512_is_one(n)) return;
    if (fb_isPrime(n, st)) { pushFactor(fl, n); return; }
    U512 g = pollardBrentRun(n, POLLARD_M, 0, POLLARD_MAX_ATTEMPT_STEPS, st, salt);
    while (u512_is_zero(g)) {
        if (salt) (*salt) += 9973ULL;
        g = pollardBrentRun(n, POLLARD_M, 0, POLLARD_MAX_ATTEMPT_STEPS, st, salt);
    }
    st->pollardFinds++;
    U512 ng = u512_div_u512(n, g);
    pollardFactorRec(g, fl, st, salt);
    pollardFactorRec(ng, fl, st, salt);
}

static void pm1FactorRec(U512 n, FactorList *fl, FbStats *st, uint64_t B1, uint64_t *salt) {
    while (!u512_is_one(n) && (n.v[0] & 1ULL) == 0ULL) {
        pushFactor(fl, u512_from_u64(2));
        n = u512_shr_bits(n, 1);
    }
    if (u512_is_one(n)) return;
    if (fb_isPrime(n, st)) { pushFactor(fl, n); return; }
    int overshot = 0;
    U512 g = pollardPm1Stage1(n, B1, st, &overshot);
    if (u512_is_zero(g) && overshot && B1 > 2000) {
        uint64_t bSmall = B1 / 10;
        if (bSmall < 1000) bSmall = 1000;
        g = pollardPm1Stage1(n, bSmall, st, &overshot);
    }
    if (!u512_is_zero(g)) {
        st->pm1Hits++;
        fb_prog_pm1(B1, 1, g);
        U512 ng = u512_div_u512(n, g);
        pm1FactorRec(g, fl, st, B1, salt);
        pm1FactorRec(ng, fl, st, B1, salt);
        return;
    }
    fb_prog_pm1(B1, 0, n);
    pollardFactorRec(n, fl, st, salt);
}

typedef struct {
    uint64_t b1, b2, curves; /* explicit overrides (0 = default ladder) */
    uint64_t sigma;
} EcmState;

static void ecmFactorRec(U512 n, FactorList *fl, FbStats *st, EcmState *es);

static void ecmPreCleanRec(U512 n, FactorList *fl, FbStats *st, EcmState *es, uint64_t *salt) {
    while (!u512_is_one(n) && (n.v[0] & 1ULL) == 0ULL) {
        pushFactor(fl, u512_from_u64(2));
        n = u512_shr_bits(n, 1);
    }
    if (u512_is_one(n)) return;
    if (fb_isPrime(n, st)) { pushFactor(fl, n); return; }
    U512 g = pollardBrentRun(n, POLLARD_M_PRE, 200000ULL, 200000ULL, st, salt);
    if (!u512_is_zero(g)) {
        st->pollardFinds++;
        U512 ng = u512_div_u512(n, g);
        ecmPreCleanRec(g, fl, st, es, salt);
        ecmPreCleanRec(ng, fl, st, es, salt);
        return;
    }
    ecmFactorRec(n, fl, st, es);
}

static void ecmFactorRec(U512 n, FactorList *fl, FbStats *st, EcmState *es) {
    while (!u512_is_one(n) && (n.v[0] & 1ULL) == 0ULL) {
        pushFactor(fl, u512_from_u64(2));
        n = u512_shr_bits(n, 1);
    }
    if (u512_is_one(n)) return;
    if (fb_isPrime(n, st)) { pushFactor(fl, n); return; }

    if (es->b1 > 0 || es->b2 > 0) {
        uint64_t B1 = es->b1 > 0 ? es->b1 : 11000;
        uint64_t B2 = es->b2 > 0 ? es->b2 : (B1 > (UINT64_MAX / 25) ? B1 * 2 : B1 * 25);
        if (B2 <= B1) B2 = B1 + B1 / 2 + 1;
        uint64_t maxC = es->curves > 0 ? es->curves : 100;
        while (1) {
            int stage = 1;
            U512 g = ecmRunBatch(n, B1, B2, maxC, &es->sigma, st, &stage);
            if (!u512_is_zero(g)) {
                U512 ng = u512_div_u512(n, g);
                ecmFactorRec(g, fl, st, es);
                ecmFactorRec(ng, fl, st, es);
                return;
            }
        }
    }

    static const uint64_t LB1[4] = { 2000ULL, 11000ULL, 50000ULL, 250000ULL };
    static const uint64_t LB2[4] = { 50000ULL, 275000ULL, 1250000ULL, 6250000ULL };
    static const uint64_t LC[4] = { 25ULL, 80ULL, 200ULL, 400ULL };
    for (int lv = 0; ; lv++) {
        int idx = lv < 4 ? lv : ((lv & 1) ? 2 : 3);
        uint64_t maxC = es->curves > 0 ? es->curves : LC[idx];
        int stage = 1;
        U512 g = ecmRunBatch(n, LB1[idx], LB2[idx], maxC, &es->sigma, st, &stage);
        if (!u512_is_zero(g)) {
            U512 ng = u512_div_u512(n, g);
            ecmFactorRec(g, fl, st, es);
            ecmFactorRec(ng, fl, st, es);
            return;
        }
    }
}

static void autoFactorRec(U512 n, FactorList *fl, FbStats *st, CliOpts *opts, EcmState *es, uint64_t *salt) {
    while (!u512_is_one(n) && (n.v[0] & 1ULL) == 0ULL) {
        pushFactor(fl, u512_from_u64(2));
        n = u512_shr_bits(n, 1);
    }
    if (u512_is_one(n)) return;
    if (fb_isPrime(n, st)) { pushFactor(fl, n); return; }

    /* 1) Low-cost Pollard p-1 precheck (B1=20000 default, catches smooth p-1 factors in ms). */
    uint64_t bPre = opts->b1 > 0 ? opts->b1 : 20000ULL;
    int overshot = 0;
    U512 g = pollardPm1Stage1(n, bPre, st, &overshot);
    if (!u512_is_zero(g)) {
        st->pm1Hits++;
        fb_prog_pm1(bPre, 1, g);
        U512 ng = u512_div_u512(n, g);
        autoFactorRec(g, fl, st, opts, es, salt);
        autoFactorRec(ng, fl, st, opts, es, salt);
        return;
    }
    fb_prog_pm1(bPre, 0, n);

    /* 2) Short Pollard-Brent burst to peel small/medium factors quickly. */
    g = pollardBrentRun(n, POLLARD_M, AUTO_POLLARD_BUDGET, AUTO_POLLARD_BUDGET, st, salt);
    if (!u512_is_zero(g)) {
        st->pollardFinds++;
        U512 ng = u512_div_u512(n, g);
        autoFactorRec(g, fl, st, opts, es, salt);
        autoFactorRec(ng, fl, st, opts, es, salt);
        return;
    }

    /* 3) Escalate remaining stubborn composites to ECM Stage1+2 tiered ladder. */
    EcmState aes;
    aes.b1 = 0; aes.b2 = 0; aes.curves = 0; aes.sigma = es->sigma;
    ecmFactorRec(n, fl, st, &aes);
    es->sigma = aes.sigma;
}

static int cmp_u512_qsort(const void *pa, const void *pb) {
    return u512_cmp(*(const U512 *)pa, *(const U512 *)pb);
}

static void factorCore(U512 N, FactorList *factors, FbStats *st, CliOpts *opts) {
    factors->count = 0;
    uint64_t salt = 1;
    U512 remaining = N;
    trialDivide(&remaining, factors, st);
    if (u512_cmp(remaining, u512_from_u64(1)) > 0) {
        EcmState es;
        es.b1 = opts->b1; es.b2 = opts->b2; es.curves = opts->curves; es.sigma = 11;
        if (opts->algo == ALGO_POLLARD) {
            pollardFactorRec(remaining, factors, st, &salt);
        } else if (opts->algo == ALGO_PMINUS1) {
            uint64_t B1 = opts->b1 > 0 ? opts->b1 : 100000ULL;
            pm1FactorRec(remaining, factors, st, B1, &salt);
        } else if (opts->algo == ALGO_ECM) {
            /* ecm mode uses fixed default ladder unless b1/b2 overrides explicitly given */
            es.b1 = opts->b1; es.b2 = opts->b2; es.curves = opts->curves;
            ecmPreCleanRec(remaining, factors, st, &es, &salt);
        } else {
            EcmState aes;
            /* auto uses ladder by default even if b1 given (b1 used for p-1 precheck) */
            aes.b1 = (opts->b2 > 0) ? opts->b1 : 0;
            aes.b2 = opts->b2; aes.curves = opts->curves; aes.sigma = 11;
            autoFactorRec(remaining, factors, st, opts, &aes, &salt);
        }
    }
    qsort(factors->items, (size_t)factors->count, sizeof(U512), cmp_u512_qsort);
}

static inline uint64_t qpc_diff_ns(LONGLONG start, LONGLONG end, LONGLONG freq) {
    uint64_t delta = (uint64_t)(end - start);
    return (uint64_t)(((__uint128_t)delta * 1000000000ULL) / (uint64_t)freq);
}

static int fail_json(const char *msg) {
    printf("{\"ok\":false,\"error\":\"%s\"}\n", msg);
    fflush(stdout);
    return 1;
}

int main(int argc, char **argv) {
    LARGE_INTEGER tTotalStart, freq, tKernelStart, tKernelEnd, tTotalEnd;
    QueryPerformanceCounter(&tTotalStart);
    QueryPerformanceFrequency(&freq);

    const char *numArg = NULL;
    CliOpts opts;
    opts.algo = ALGO_AUTO; opts.algoStr = "auto";
    opts.b1 = 0; opts.b2 = 0; opts.curves = 0; opts.warmup = 0; opts.progress = 0;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--number") == 0) {
            if (i + 1 < argc) numArg = argv[++i];
        } else if (strcmp(argv[i], "--warmup") == 0) {
            if (i + 1 < argc) {
                long v = strtol(argv[++i], NULL, 10);
                if (v < 0) v = 0;
                if (v > 50) v = 50;
                opts.warmup = (int)v;
            }
        } else if (strcmp(argv[i], "--algo") == 0) {
            if (i + 1 < argc) {
                const char *m = argv[++i];
                if (strcmp(m, "auto") == 0) { opts.algo = ALGO_AUTO; opts.algoStr = "auto"; }
                else if (strcmp(m, "pollard") == 0) { opts.algo = ALGO_POLLARD; opts.algoStr = "pollard"; }
                else if (strcmp(m, "pminus1") == 0) { opts.algo = ALGO_PMINUS1; opts.algoStr = "pminus1"; }
                else if (strcmp(m, "ecm") == 0) { opts.algo = ALGO_ECM; opts.algoStr = "ecm"; }
            }
        } else if (strcmp(argv[i], "--b1") == 0) {
            if (i + 1 < argc) { unsigned long long v = strtoull(argv[++i], NULL, 10); opts.b1 = v; }
        } else if (strcmp(argv[i], "--b2") == 0) {
            if (i + 1 < argc) { unsigned long long v = strtoull(argv[++i], NULL, 10); opts.b2 = v; }
        } else if (strcmp(argv[i], "--curves") == 0) {
            if (i + 1 < argc) { unsigned long long v = strtoull(argv[++i], NULL, 10); opts.curves = v; }
        } else if (strcmp(argv[i], "--progress") == 0) {
            if (i + 1 < argc) opts.progress = (atoi(argv[++i]) != 0) ? 1 : 0;
        }
    }

    if (numArg == NULL || numArg[0] == '\0') return fail_json("missing --number");
    for (const char *p = numArg; *p; p++) {
        if (*p < '0' || *p > '9') return fail_json("number contains non-digit characters");
    }
    const char *normNum = numArg;
    while (*normNum == '0') normNum++;
    if (*normNum == '\0') return fail_json("N must be >= 2");
    size_t digits = strlen(normNum);
    if (digits > 128) return fail_json("N has more than 128 digits");
    U512 N = u512_from_dec(normNum);
    if (u512_cmp(N, u512_from_u64(2)) < 0) return fail_json("N must be >= 2");

    g_progress_enabled = opts.progress;
    fb_init_small_primes();

    U512 warmNums[8];
    for (int i = 0; i < 8; i++) warmNums[i] = u512_from_dec(WARMUP_STRS[i]);
    uint32_t warmChecksum = 0;
    g_in_warmup = 1;
    for (int i = 0; i < opts.warmup; i++) {
        FactorList wf; FbStats ws;
        memset(&ws, 0, sizeof(ws));
        factorCore(warmNums[i % 8], &wf, &ws, &opts);
        for (int k = 0; k < wf.count; k++) {
            warmChecksum = (uint32_t)(warmChecksum + (uint32_t)(wf.items[k].v[0] & 0xFFFFULL));
        }
    }
    g_in_warmup = 0;
    g_last_ecm_prog_qpc = 0;

    FbStats stats;
    memset(&stats, 0, sizeof(stats));
    FactorList factors;
    factors.count = 0;
    QueryPerformanceCounter(&tKernelStart);
    factorCore(N, &factors, &stats, &opts);
    QueryPerformanceCounter(&tKernelEnd);
    uint64_t kernelTimeNs = qpc_diff_ns(tKernelStart.QuadPart, tKernelEnd.QuadPart, freq.QuadPart);
    if (kernelTimeNs == 0) kernelTimeNs = 1;

    int bits = u512_bitlen(N);
    static char fdec[MAX_FACTORS][136];
    for (int i = 0; i < factors.count; i++) u512_to_dec(factors.items[i], fdec[i]);
    static char factorsJson[160000];
    int pos = 0;
    factorsJson[pos++] = '[';
    for (int i = 0; i < factors.count; i++) {
        if (i) factorsJson[pos++] = ',';
        factorsJson[pos++] = '"';
        const char *s = fdec[i];
        while (*s) factorsJson[pos++] = *s++;
        factorsJson[pos++] = '"';
    }
    factorsJson[pos++] = ']';
    factorsJson[pos] = '\0';

    const char *algoUsed = "P-1 + Pollard-Brent + ECM (hybrid)";
    static char pollardDesc[64];
    if (opts.algo == ALGO_POLLARD) { snprintf(pollardDesc, sizeof(pollardDesc), "Pollard-Brent (m=%llu)", (unsigned long long)POLLARD_M); algoUsed = pollardDesc; }
    else if (opts.algo == ALGO_PMINUS1) algoUsed = "Pollard p-1 + Pollard-Brent";
    else if (opts.algo == ALGO_ECM) algoUsed = "ECM S1+S2 (tiered BSGS)";
    const char *optFeatures = "U512 Montgomery + BMI2 mulx + ADX adcx/adox + BMI1 tzcnt";

    char tail[4096];
    snprintf(tail, sizeof(tail),
        ",\"warmup\":%d,\"warmupChecksum\":%u,\"rhoSteps\":%llu,\"rhoAttempts\":%llu,\"gcdCalls\":%llu,\"mrTests\":%llu,\"trialDivisions\":%llu,\"engine\":\"native-aot\",\"algo\":\"%s\",\"algoUsed\":\"%s\",\"optFeatures\":\"%s\",\"statsExtra\":{\"pm1Hits\":%llu,\"pollardFinds\":%llu,\"ecmCurves\":%llu,\"ecmStage1Hits\":%llu,\"ecmStage2Hits\":%llu,\"maxB1Used\":%llu}}\n",
        opts.warmup, warmChecksum,
        (unsigned long long)stats.rhoSteps, (unsigned long long)stats.rhoAttempts,
        (unsigned long long)stats.gcdCalls, (unsigned long long)stats.mrTests,
        (unsigned long long)stats.trialDivisions, opts.algoStr, algoUsed, optFeatures,
        (unsigned long long)stats.pm1Hits, (unsigned long long)stats.pollardFinds,
        (unsigned long long)stats.ecmCurves, (unsigned long long)stats.ecmStage1Hits,
        (unsigned long long)stats.ecmStage2Hits, (unsigned long long)stats.maxB1Used);

    QueryPerformanceCounter(&tTotalEnd);
    uint64_t totalTimeNs = qpc_diff_ns(tTotalStart.QuadPart, tTotalEnd.QuadPart, freq.QuadPart);
    if (totalTimeNs < kernelTimeNs) totalTimeNs = kernelTimeNs;

    printf("{\"ok\":true,\"language\":\"c\",\"number\":\"%s\",\"digits\":%llu,\"bits\":%d,\"factors\":%s,\"factorCount\":%d,\"kernelTimeNs\":%llu,\"totalTimeNs\":%llu%s",
        normNum, (unsigned long long)digits, bits, factorsJson, factors.count,
        (unsigned long long)kernelTimeNs, (unsigned long long)totalTimeNs, tail);
    fflush(stdout);
    return 0;
}