import java.math.BigInteger;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

public class FactorBench {
    private static final BigInteger BI_ZERO = BigInteger.ZERO;
    private static final BigInteger BI_ONE = BigInteger.ONE;
    private static final BigInteger BI_TWO = BigInteger.valueOf(2);
    private static final BigInteger BI_2000 = BigInteger.valueOf(2000);
    private static final BigInteger BI_65536 = BigInteger.valueOf(65536);

    private static final String[] MR_BASE_STRINGS = {
        "2", "3", "5", "7", "11", "13", "17", "19", "23", "29", "31", "37", "41", "43", "47", "53",
        "11400714819323198485",
        "13787848793156543929",
        "10723151780598845931",
        "15485907386658061715",
        "11935478331139676353",
        "14029467366897019727",
        "1609587929392839161",
        "18397679294719823053"
    };

    private static final String[] WARMUP_STRINGS = {
        "914381237002331794658760647846546071436552608006375270884572915730940509961330182589934103424207315403436091796510065351",
        "9354130107811563378256243044704525521207187593897151924060592765680215965531698260238290553326693459323324887206085470429",
        "53228526142573849605997488554126842099620814965808930111992997196230671489781600661175028062336020813595243742240754706517",
        "969815618173257608310202994259610611780166134336344425877637546535032096280494495153929433364360710226088750900874153732733",
        "6099057013951442281645644182519825640636650677260373779398047934490567918131559833172841383811389743864648657920878928946483",
        "72746978579902699950280538836594839785270376503597793143806559113590530433085732427675953345510375057392598354681363231217893",
        "898975845732900109068401077314477924872948856324699876474439276684736598254140333134119643777025402150800279866139803019074213",
        "4225459176268709596971128949016194687108739561075608169237457602975383564648207058910376227151261212232872661316272694282769801"
    };

    // Pollard-Brent batch size m: benchmarked 256 / 512 / 1024 on 100~128 digit inputs; 512 is best overall.
    private static final int POLLARD_M = 512;
    private static final long POLLARD_MODE_MAX_ATTEMPT_STEPS = 300000000L;
    private static final long PM1_FALLBACK_MAX_ATTEMPT_STEPS = 300000000L;
    // auto mode Pollard burst budget per cofactor before escalating to ECM
    private static final long AUTO_POLLARD_TOTAL_STEPS = 1600000L;
    private static final long AUTO_POLLARD_MAX_ATTEMPT_STEPS = 50000000L;
    private static final long AUTO_POLLARD_TIME_BUDGET_NS = 1200000000L;
    private static final long ECM_PRECLEAN_STEPS = 60000L;

    // Default ECM ladder {B1, B2, maxCurves}; B2 = 25*B1 per SPEC guidance, Level1 maxCurves tuned for HotSpot JIT.
    private static final long[][] ECM_LADDER = {
        {2000L, 50000L, 25L},
        {11000L, 550000L, 80L},
        {50000L, 1250000L, 200L},
        {250000L, 6250000L, 400L}
    };

    private static boolean[] IS_PRIME_0_2000;
    private static BigInteger[] SMALL_PRIMES_512;
    private static BigInteger[] SMALL_PRIMES_SQ_512;
    private static BigInteger[] SMALL_PRIMES_1024;
    private static BigInteger[] SMALL_PRIMES_SQ_1024;
    private static BigInteger[] MR_BASES;
    private static BigInteger[] WARMUP_NUMBERS;

    // Mode / CLI configuration (set once in main before warmup)
    private static String ALGO_MODE = "auto";
    private static long OPT_B1 = 0L;
    private static long OPT_B2 = 0L;
    private static long OPT_CURVES = 0L;
    private static boolean PROGRESS = false;
    private static boolean FORMAL = false;

    // Prime power tables precomputed BEFORE timer (sieve init excluded from kernelTimeNs)
    private static int[] PM1_PPS;        // for pminus1 mode (B1 = OPT_B1>0 ? OPT_B1 : 100000)
    private static int PM1_B1;
    private static int[] AUTO_PM1_PPS;   // for auto pre-check (B1 = OPT_B1>0 ? OPT_B1 : 20000)
    private static int AUTO_PM1_B1;
    private static int[][] ECM_LADDER_PPS;
    private static int[] ECM_EXPLICIT_PPS;
    private static int ECM_EXPLICIT_B1;

    private static final class Stats {
        long rhoSteps;
        long rhoAttempts;
        long gcdCalls;
        long mrTests;
        long trialDivisions;
        long pm1Hits;
        long pollardFinds;
        long ecmCurves;
        long ecmStage1Hits;
        long ecmStage2Hits;
        long maxB1Used;
    }

    // 64-bit-limb Montgomery REDC on primitive long[7] (448-bit capacity; eliminates BigInteger division in rho/ECM).
    private static final class Mont {
        final int L = 7;
        final long[] n = new long[7];
        final long nPrime;
        final BigInteger biN;
        final long[] r2;
        final long[] montOne;
        final long[] t = new long[16];

        Mont(BigInteger bi) {
            this.biN = bi;
            BigInteger tmp = bi;
            for (int i = 0; i < 7; i++) { n[i] = tmp.longValue(); tmp = tmp.shiftRight(64); }
            long inv = 1L;
            for (int i = 0; i < 7; i++) inv *= (2L - n[0] * inv);
            this.nPrime = -inv;
            this.r2 = fromBI(BigInteger.ONE.shiftLeft(896).mod(bi));
            this.montOne = toMont(BI_ONE);
        }

        void mul(long[] a, long[] b, long[] out) {
            final long[] n = this.n, t = this.t;
            final long np = this.nPrime;
            for (int i = 0; i < 16; i++) t[i] = 0L;
            for (int i = 0; i < 7; i++) {
                final long ai = a[i];
                long carry = 0L;
                int k = i;
                for (int j = 0; j < 7; j++, k++) {
                    final long bj = b[j];
                    final long pLo = ai * bj;
                    final long pHi = Math.unsignedMultiplyHigh(ai, bj);
                    final long s1 = t[k] + pLo;
                    final long c1 = Long.compareUnsigned(s1, pLo) < 0L ? 1L : 0L;
                    final long s2 = s1 + carry;
                    final long c2 = Long.compareUnsigned(s2, s1) < 0L ? 1L : 0L;
                    t[k] = s2;
                    carry = pHi + c1 + c2;
                }
                t[i + 7] = carry;
            }
            for (int i = 0; i < 7; i++) {
                final long m = t[i] * np;
                long carry = 0L;
                int k = i;
                for (int j = 0; j < 7; j++, k++) {
                    final long nj = n[j];
                    final long pLo = m * nj;
                    final long pHi = Math.unsignedMultiplyHigh(m, nj);
                    final long s1 = t[k] + pLo;
                    final long c1 = Long.compareUnsigned(s1, pLo) < 0L ? 1L : 0L;
                    final long s2 = s1 + carry;
                    final long c2 = Long.compareUnsigned(s2, s1) < 0L ? 1L : 0L;
                    t[k] = s2;
                    carry = pHi + c1 + c2;
                }
                final long s = t[i + 7] + carry;
                final long c = Long.compareUnsigned(s, carry) < 0L ? 1L : 0L;
                t[i + 7] = s;
                t[i + 8] += c;
            }
            for (int j = 0; j < 7; j++) out[j] = t[7 + j];
            if (t[14] != 0L || geN(out)) subN(out);
        }

        boolean geN(long[] r) {
            final long[] n = this.n;
            for (int j = 6; j >= 0; j--) { if (r[j] != n[j]) return Long.compareUnsigned(r[j], n[j]) > 0L; }
            return true;
        }
        void subN(long[] r) {
            final long[] n = this.n;
            long bor = 0L;
            for (int j = 0; j < 7; j++) {
                final long s1 = r[j] - n[j];
                final long b1 = Long.compareUnsigned(s1, r[j]) > 0L ? 1L : 0L;
                final long s2 = s1 - bor;
                final long b2 = Long.compareUnsigned(s2, s1) > 0L ? 1L : 0L;
                r[j] = s2; bor = b1 | b2;
            }
        }
        void addMod(long[] a, long[] b, long[] out) {
            long carry = 0L;
            for (int j = 0; j < 7; j++) {
                final long aj = a[j], bj = b[j];
                final long s1 = aj + bj;
                final long c1 = Long.compareUnsigned(s1, bj) < 0L ? 1L : 0L;
                final long s2 = s1 + carry;
                final long c2 = Long.compareUnsigned(s2, s1) < 0L ? 1L : 0L;
                out[j] = s2; carry = c1 + c2;
            }
            if (carry != 0L || geN(out)) subN(out);
        }
        void subMod(long[] a, long[] b, long[] out) {
            long bor = 0L;
            for (int j = 0; j < 7; j++) {
                final long aj = a[j], bj = b[j];
                final long s1 = aj - bj;
                final long b1 = Long.compareUnsigned(s1, aj) > 0L ? 1L : 0L;
                final long s2 = s1 - bor;
                final long b2 = Long.compareUnsigned(s2, s1) > 0L ? 1L : 0L;
                out[j] = s2; bor = b1 | b2;
            }
            if (bor != 0L) {
                long c = 0L;
                for (int j = 0; j < 7; j++) {
                    final long s1 = out[j] + n[j];
                    final long c1 = Long.compareUnsigned(s1, n[j]) < 0L ? 1L : 0L;
                    final long s2 = s1 + c;
                    final long c2 = Long.compareUnsigned(s2, s1) < 0L ? 1L : 0L;
                    out[j] = s2; c = c1 + c2;
                }
            }
        }
        long[] fromBI(BigInteger bi) {
            long[] r = new long[7];
            for (int j = 0; j < 7; j++) { r[j] = bi.longValue(); bi = bi.shiftRight(64); }
            return r;
        }
        long[] toMont(BigInteger bi) {
            long[] out = new long[7];
            mul(fromBI(bi.mod(biN)), r2, out);
            return out;
        }
        BigInteger toBI(long[] a) {
            final byte[] b = new byte[57];
            for (int j = 0; j < 7; j++) {
                final long v = a[j];
                final int p = 1 + (6 - j) * 8;
                for (int k = 0; k < 8; k++) b[p + k] = (byte) (v >>> (56 - 8 * k));
            }
            return new BigInteger(b);
        }
        BigInteger gcdN(long[] a) { return toBI(a).gcd(biN); }
    }


    // Workspace for zero-allocation Montgomery ladder arithmetic
    private static final class XzWorkspace {
        long[] r0x, r0z, r1x, r1z, o0x, o0z, o1x, o1z;
        long[] w0, w1, w2, w3, w4, w5, w6, w7, w8, w9, w10, w11;
        long[] dA, dB, dAA, dBB, dE, dT;
        long[] dx, dz, a24;
        XzWorkspace(int L) {
            r0x = new long[L]; r0z = new long[L]; r1x = new long[L]; r1z = new long[L];
            o0x = new long[L]; o0z = new long[L]; o1x = new long[L]; o1z = new long[L];
            w0 = new long[L]; w1 = new long[L]; w2 = new long[L]; w3 = new long[L];
            w4 = new long[L]; w5 = new long[L]; w6 = new long[L]; w7 = new long[L];
            w8 = new long[L]; w9 = new long[L]; w10 = new long[L]; w11 = new long[L];
            dA = new long[L]; dB = new long[L]; dAA = new long[L]; dBB = new long[L]; dE = new long[L]; dT = new long[L];
            dx = new long[L]; dz = new long[L]; a24 = new long[L];
        }
    }

    private static void xdblInto(long[] X, long[] Z, long[] a24, Mont m, XzWorkspace ws, long[] outX, long[] outZ) {
        final long[] A = ws.dA, B = ws.dB, AA = ws.dAA, BB = ws.dBB, E = ws.dE, T = ws.dT;
        m.addMod(X, Z, A);
        m.subMod(X, Z, B);
        m.mul(A, A, AA);
        m.mul(B, B, BB);
        m.subMod(AA, BB, E);
        m.mul(AA, BB, outX);
        m.mul(a24, E, T);
        m.addMod(BB, T, BB);
        m.mul(E, BB, outZ);
    }

    private static void ladderCore(long[] r0x, long[] r0z, long[] r1x, long[] r1z, long[] dx, long[] dz, long[] a24,
                                   Mont m, int bit, long[] o0x, long[] o0z, long[] o1x, long[] o1z, XzWorkspace ws) {
        final long[] A0 = ws.w0, B0 = ws.w1, A1 = ws.w2, B1 = ws.w3, DA = ws.w4, CB = ws.w5, s = ws.w6, d = ws.w7;
        final long[] E = ws.w8, AA = ws.w9, BB = ws.w10, T = ws.w11;
        m.addMod(r0x, r0z, A0);
        m.subMod(r0x, r0z, B0);
        m.addMod(r1x, r1z, A1);
        m.subMod(r1x, r1z, B1);
        m.mul(B1, A0, DA);
        m.mul(A1, B0, CB);
        m.addMod(DA, CB, s);
        m.subMod(DA, CB, d);
        final long[] sumX = (bit != 0) ? o0x : o1x;
        final long[] sumZ = (bit != 0) ? o0z : o1z;
        m.mul(s, s, T); m.mul(dz, T, sumX);
        m.mul(d, d, T); m.mul(dx, T, sumZ);

        final long[] srcX = (bit != 0) ? r1x : r0x;
        final long[] srcZ = (bit != 0) ? r1z : r0z;
        final long[] dblX = (bit != 0) ? o1x : o0x;
        final long[] dblZ = (bit != 0) ? o1z : o0z;
        m.addMod(srcX, srcZ, A0);
        m.subMod(srcX, srcZ, B0);
        m.mul(A0, A0, AA);
        m.mul(B0, B0, BB);
        m.subMod(AA, BB, E);
        m.mul(AA, BB, dblX);
        m.mul(a24, E, T);
        m.addMod(BB, T, BB);
        m.mul(E, BB, dblZ);
    }

    private static void scalarMulMont(long k, long[] px, long[] pz, Mont m, XzWorkspace ws, long[] outX, long[] outZ) {
        if (k <= 0L) {
            System.arraycopy(m.montOne, 0, outX, 0, m.L);
            for (int i = 0; i < m.L; i++) outZ[i] = 0L;
            return;
        }
        if (k == 1L) {
            System.arraycopy(px, 0, outX, 0, m.L);
            System.arraycopy(pz, 0, outZ, 0, m.L);
            return;
        }
        long[] r0x = ws.r0x, r0z = ws.r0z, r1x = ws.r1x, r1z = ws.r1z;
        long[] o0x = ws.o0x, o0z = ws.o0z, o1x = ws.o1x, o1z = ws.o1z;
        System.arraycopy(px, 0, r0x, 0, m.L);
        System.arraycopy(pz, 0, r0z, 0, m.L);
        System.arraycopy(px, 0, ws.dx, 0, m.L);
        System.arraycopy(pz, 0, ws.dz, 0, m.L);
        xdblInto(px, pz, ws.a24, m, ws, r1x, r1z);
        final int top = 63 - Long.numberOfLeadingZeros(k);
        for (int b = top - 1; b >= 0; b--) {
            final int bit = (int) ((k >>> b) & 1L);
            ladderCore(r0x, r0z, r1x, r1z, ws.dx, ws.dz, ws.a24, m, bit, o0x, o0z, o1x, o1z, ws);
            long[] t;
            t = r0x; r0x = o0x; o0x = t;
            t = r0z; r0z = o0z; o0z = t;
            t = r1x; r1x = o1x; o1x = t;
            t = r1z; r1z = o1z; o1z = t;
        }
        System.arraycopy(r0x, 0, outX, 0, m.L);
        System.arraycopy(r0z, 0, outZ, 0, m.L);
        ws.r0x = r0x; ws.r0z = r0z; ws.r1x = r1x; ws.r1z = r1z;
        ws.o0x = o0x; ws.o0z = o0z; ws.o1x = o1x; ws.o1z = o1z;
    }

    private static void xaddInto(long[] Px, long[] Pz, long[] Qx, long[] Qz, long[] Dx, long[] Dz, Mont m,
                                 long[] outX, long[] outZ, long[] tA, long[] tB, long[] tC, long[] tD, long[] tE, long[] tF) {
        m.addMod(Px, Pz, tA);
        m.subMod(Px, Pz, tB);
        m.addMod(Qx, Qz, tC);
        m.subMod(Qx, Qz, tD);
        m.mul(tD, tA, tE);
        m.mul(tC, tB, tF);
        m.addMod(tE, tF, tC);
        m.subMod(tE, tF, tD);
        m.mul(tC, tC, tA); m.mul(Dz, tA, outX);
        m.mul(tD, tD, tA); m.mul(Dx, tA, outZ);
    }

    // =========================================================================
    // Sieve / primality / trial division helpers
    // =========================================================================
    private static void buildTables() {
        IS_PRIME_0_2000 = new boolean[2001];
        Arrays.fill(IS_PRIME_0_2000, 2, 2001, true);
        for (int i = 2; i * i <= 2000; i++) {
            if (IS_PRIME_0_2000[i]) {
                for (int j = i * i; j <= 2000; j += i) IS_PRIME_0_2000[j] = false;
            }
        }
        int[] p1024 = firstPrimes(1024, 20000);
        SMALL_PRIMES_1024 = new BigInteger[1024];
        SMALL_PRIMES_SQ_1024 = new BigInteger[1024];
        for (int i = 0; i < 1024; i++) {
            SMALL_PRIMES_1024[i] = BigInteger.valueOf(p1024[i]);
            SMALL_PRIMES_SQ_1024[i] = BigInteger.valueOf((long) p1024[i] * p1024[i]);
        }
        SMALL_PRIMES_512 = new BigInteger[512];
        SMALL_PRIMES_SQ_512 = new BigInteger[512];
        System.arraycopy(SMALL_PRIMES_1024, 0, SMALL_PRIMES_512, 0, 512);
        System.arraycopy(SMALL_PRIMES_SQ_1024, 0, SMALL_PRIMES_SQ_512, 0, 512);

        MR_BASES = new BigInteger[MR_BASE_STRINGS.length];
        for (int i = 0; i < MR_BASE_STRINGS.length; i++) MR_BASES[i] = new BigInteger(MR_BASE_STRINGS[i]);
        WARMUP_NUMBERS = new BigInteger[WARMUP_STRINGS.length];
        for (int i = 0; i < WARMUP_STRINGS.length; i++) WARMUP_NUMBERS[i] = new BigInteger(WARMUP_STRINGS[i]);
    }

    private static int[] firstPrimes(int count, int limit) {
        boolean[] comp = new boolean[limit + 1];
        int[] out = new int[count];
        int c = 0;
        for (int i = 2; i <= limit && c < count; i++) {
            if (!comp[i]) {
                out[c++] = i;
                if ((long) i * i <= limit) for (int j = i * i; j <= limit; j += i) comp[j] = true;
            }
        }
        return Arrays.copyOf(out, c);
    }

    // Prime powers p^k <= B1 (ordered like reference: p ascending, powers increasing)
    private static int[] primePowersUpTo(int b1, byte[] sharedCompSieve) {
        byte[] sieve;
        if (sharedCompSieve != null && sharedCompSieve.length > b1) {
            sieve = sharedCompSieve;
        } else {
            sieve = new byte[b1 + 1];
            for (int i = 2; (long) i * i <= b1; i++) {
                if (sieve[i] == 0) {
                    for (int j = i * i; j <= b1; j += i) sieve[j] = 1;
                }
            }
        }
        int[] tmp = new int[Math.min(b1 + 16, Math.max(64, b1 * 2))];
        int cnt = 0;
        for (int i = 2; i <= b1; i++) {
            if (sieve[i] == 0) {
                long q = i;
                while (q <= b1) {
                    if (cnt == tmp.length) tmp = Arrays.copyOf(tmp, tmp.length * 2);
                    tmp[cnt++] = (int) q;
                    q *= i;
                }
            }
        }
        return Arrays.copyOf(tmp, cnt);
    }

    private static void buildPrimePowerTables() {
        PM1_B1 = (int) Math.min(Integer.MAX_VALUE - 1L, OPT_B1 > 0L ? OPT_B1 : 100000L);
        if (PM1_B1 > 20000000) PM1_B1 = 20000000;
        AUTO_PM1_B1 = (int) Math.min(Integer.MAX_VALUE - 1L, OPT_B1 > 0L ? OPT_B1 : 20000L);
        if (AUTO_PM1_B1 > 20000000) AUTO_PM1_B1 = 20000000;
        int maxB1 = Math.max(PM1_B1, AUTO_PM1_B1);
        for (long[] lv : ECM_LADDER) if (lv[0] > maxB1) maxB1 = (int) Math.min(20000000L, lv[0]);
        if (OPT_B1 > 0L) {
            ECM_EXPLICIT_B1 = (int) Math.min(20000000L, OPT_B1);
            if (ECM_EXPLICIT_B1 > maxB1) maxB1 = ECM_EXPLICIT_B1;
        } else {
            ECM_EXPLICIT_B1 = 11000;
        }

        byte[] sieve = null;
        if (maxB1 > 0 && maxB1 <= 20000000) {
            sieve = new byte[maxB1 + 1];
            for (int i = 2; (long) i * i <= maxB1; i++) {
                if (sieve[i] == 0) for (int j = i * i; j <= maxB1; j += i) sieve[j] = 1;
            }
        }
        PM1_PPS = primePowersUpTo(PM1_B1, sieve);
        AUTO_PM1_PPS = primePowersUpTo(AUTO_PM1_B1, sieve);
        ECM_LADDER_PPS = new int[ECM_LADDER.length][];
        for (int i = 0; i < ECM_LADDER.length; i++) {
            ECM_LADDER_PPS[i] = primePowersUpTo((int) ECM_LADDER[i][0], sieve);
        }
        ECM_EXPLICIT_PPS = primePowersUpTo(ECM_EXPLICIT_B1, sieve);
    }

    private static boolean isPrime(BigInteger n, Stats st) {
        if (n.compareTo(BI_TWO) < 0) return false;
        if (n.compareTo(BI_2000) <= 0) return IS_PRIME_0_2000[n.intValue()];
        if (!n.testBit(0)) return false;
        final BigInteger nm1 = n.subtract(BI_ONE);
        final int s = nm1.getLowestSetBit();
        final BigInteger d = nm1.shiftRight(s);
        for (int bi = 0; bi < MR_BASES.length; bi++) {
            final BigInteger base = MR_BASES[bi];
            final BigInteger a = base.compareTo(n) < 0 ? base : base.mod(n);
            if (a.compareTo(BI_TWO) < 0) continue;
            st.mrTests++;
            BigInteger x = a.modPow(d, n);
            if (x.equals(BI_ONE) || x.equals(nm1)) continue;
            boolean composite = true;
            for (int j = 0; j < s - 1; j++) {
                x = x.multiply(x).remainder(n);
                if (x.equals(nm1)) { composite = false; break; }
                if (x.equals(BI_ONE)) return false;
            }
            if (composite) return false;
        }
        return true;
    }

    private static BigInteger trialDivide(BigInteger rem, List<BigInteger> factors, BigInteger[] tps, BigInteger[] tpsSq, Stats st) {
        if (rem.compareTo(BI_ONE) <= 0) return BI_ONE;
        for (int i = 0; i < tps.length; i++) {
            final BigInteger p = tps[i];
            if (tpsSq[i].compareTo(rem) > 0) break;
            while (true) {
                st.trialDivisions++;
                final BigInteger[] qr = rem.divideAndRemainder(p);
                if (qr[1].signum() != 0) break;
                factors.add(p);
                rem = qr[0];
                if (rem.compareTo(BI_ONE) <= 0) return BI_ONE;
            }
        }
        return rem;
    }

    // =========================================================================
    // Pollard-Brent rho on primitive Montgomery arrays, batch GCD every m steps
    // =========================================================================
    private static BigInteger pollardBrent(BigInteger n, Stats st, long maxTotalSteps, long maxAttemptSteps, long deadlineNano) {
        if (!n.testBit(0)) return BI_TWO;
        final Mont m = new Mont(n);
        final int L = m.L;
        final long[] yA = new long[L], yB = new long[L], x = new long[L], ys = new long[L];
        final long[] q = new long[L], diff = new long[L], cm = new long[L];
        final long[] qOne = m.montOne;

        final long callStartRho = st.rhoSteps;
        for (int attempt = 0; attempt < 1000000; attempt++) {
            if (st.rhoSteps - callStartRho >= maxTotalSteps) return null;
            st.rhoAttempts++;
            final BigInteger c = BigInteger.valueOf((long) attempt + 1L).mod(n);
            System.arraycopy(m.toMont(c), 0, cm, 0, L);
            final long[] y0m = m.toMont(BigInteger.valueOf((long) attempt + 2L));
            System.arraycopy(y0m, 0, yA, 0, L);
            long[] y = yA, yn = yB;
            long r = 1L;
            BigInteger g = BI_ONE;
            long steps = 0L;
            boolean aborted = false;

            while (g.equals(BI_ONE)) {
                System.arraycopy(y, 0, x, 0, L);
                long budgetRem = Math.min(maxTotalSteps - (st.rhoSteps - callStartRho), maxAttemptSteps - steps);
                if (budgetRem <= 0L || (deadlineNano > 0L && System.nanoTime() - deadlineNano > 0L)) { aborted = true; break; }
                final long lim1 = Math.min(r, budgetRem);
                for (long i = 0; i < lim1; i++) {
                    m.mul(y, y, yn);
                    m.addMod(yn, cm, yn);
                    final long[] t = y; y = yn; yn = t;
                }
                steps += lim1;
                st.rhoSteps += lim1;
                if (lim1 < r) { aborted = true; break; }

                long k = 0L;
                while (k < r && g.equals(BI_ONE)) {
                    System.arraycopy(y, 0, ys, 0, L);
                    final int lim = (int) Math.min((long) POLLARD_M, r - k);
                    System.arraycopy(qOne, 0, q, 0, L);
                    for (int i = 0; i < lim; i++) {
                        m.mul(y, y, yn);
                        m.addMod(yn, cm, yn);
                        final long[] t = y; y = yn; yn = t;
                        m.subMod(x, y, diff);
                        m.mul(q, diff, q);
                    }
                    steps += lim;
                    st.rhoSteps += lim;
                    k += lim;
                    g = m.gcdN(q);
                    st.gcdCalls++;
                    if (g.equals(BI_ONE) && (steps >= maxAttemptSteps || (st.rhoSteps - callStartRho) >= maxTotalSteps)) { aborted = true; break; }
                }
                if (aborted) break;
                r <<= 1;
            }
            if (aborted) continue;
            if (g.equals(n)) {
                long guard = 0L;
                do {
                    m.mul(ys, ys, yB);
                    m.addMod(yB, cm, yB);
                    System.arraycopy(yB, 0, ys, 0, L);
                    m.subMod(x, ys, diff);
                    g = m.gcdN(diff);
                    st.gcdCalls++;
                    st.rhoSteps++;
                    guard++;
                    if (deadlineNano > 0L && guard % 64L == 0L && System.nanoTime() - deadlineNano > 0L) { g = BI_ONE; break; }
                } while ((g.compareTo(BI_ONE) <= 0L || g.equals(n)) && guard < 1000000L);
            }
            if (g.compareTo(BI_ONE) > 0 && g.compareTo(n) < 0) {
                st.pollardFinds++;
                return g;
            }
        }
        return null;
    }

    // =========================================================================
    // Pollard p-1 Stage 1: batched modPow (native Montgomery intrinsics), periodic gcd, overshoot walk
    // =========================================================================
    private static BigInteger pollardPm1(BigInteger n, int b1, int[] pps, Stats st) {
        st.maxB1Used = Math.max(st.maxB1Used, (long) b1);
        BigInteger a = BI_TWO;
        final BigInteger nLoc = n;
        final int total = pps.length;
        int idx = 0;
        while (idx < total) {
            BigInteger exp = BI_ONE;
            int bits = 0;
            final int startIdx = idx;
            while (idx < total) {
                final int q = pps[idx];
                exp = exp.multiply(BigInteger.valueOf(q));
                bits += 32 - Integer.numberOfLeadingZeros(q);
                idx++;
                if (bits >= 1024) break;
            }
            final BigInteger aPrev = a;
            a = a.modPow(exp, nLoc);
            st.gcdCalls++;
            BigInteger g = a.subtract(BI_ONE).gcd(nLoc);
            if (g.compareTo(BI_ONE) > 0 && g.compareTo(nLoc) < 0) return g;
            if (g.equals(nLoc)) {
                // Overshoot recovery: replay this chunk prime-power by prime-power from aPrev
                a = aPrev;
                for (int j = startIdx; j < idx; j++) {
                    a = a.modPow(BigInteger.valueOf(pps[j]), nLoc);
                    st.gcdCalls++;
                    final BigInteger gj = a.subtract(BI_ONE).gcd(nLoc);
                    if (gj.compareTo(BI_ONE) > 0 && gj.compareTo(nLoc) < 0) return gj;
                    if (gj.equals(nLoc)) return null;
                }
            }
        }
        return null;
    }

    private static void emitPm1Progress(int b1, BigInteger foundFactor) {
        if (!PROGRESS || !FORMAL) return;
        final boolean found = foundFactor != null;
        StringBuilder sb = new StringBuilder(96);
        sb.append("FBPROG {\"method\":\"pm1\",\"b1\":").append(b1)
          .append(",\"found\":").append(found)
          .append(",\"factorDigits\":").append(found ? foundFactor.toString().length() : 0)
          .append('}');
        System.err.println(sb.toString());
    }

    private static void emitEcmProgress(int curves, int maxCurves, long b1, boolean found, int stage, BigInteger factor) {
        if (!PROGRESS || !FORMAL) return;
        StringBuilder sb = new StringBuilder(128);
        sb.append("FBPROG {\"method\":\"ecm\",\"curves\":").append(curves)
          .append(",\"maxCurves\":").append(maxCurves)
          .append(",\"b1\":").append(b1)
          .append(",\"found\":").append(found)
          .append(",\"stage\":").append(stage);
        if (found && factor != null) sb.append(",\"factorDigits\":").append(factor.toString().length());
        sb.append('}');
        System.err.println(sb.toString());
    }

    // =========================================================================
    // ECM Stage 1 + Stage 2 (Suyama, XZ ladder in Montgomery domain, BSGS)
    // Returns factor or null; int[2] holder receives hit stage in [0].
    // =========================================================================
    private static BigInteger ecmFindFactor(BigInteger N, int B1, long B2, int maxCurves, int[] pps, long sigmaStart, Stats st, int[] holder) {
        st.maxB1Used = Math.max(st.maxB1Used, (long) B1);
        final Mont m = new Mont(N);
        final int L = m.L;
        final XzWorkspace ws = new XzWorkspace(L);
        System.arraycopy(m.toMont(BigInteger.ONE), 0, ws.a24, 0, L); // placeholder overwritten per curve

        final long diffB2 = Math.max(1000L, B2 - B1);
        int step = (int) Math.max(60L, Math.round(Math.sqrt((double) diffB2) / 30.0) * 30L);
        if (step < 60) step = 60;
        final List<Integer> jl = new ArrayList<Integer>();
        for (int j = 1; j < step / 2; j++) {
            if (j % 2 != 0 && j % 3 != 0 && j % 5 != 0) jl.add(j);
        }
        final int nb = jl.size();
        final int[] jArr = new int[nb];
        for (int i = 0; i < nb; i++) jArr[i] = jl.get(i);

        final long[][] allBX = new long[step][];
        final long[][] allBZ = new long[step][];
        for (int i = 0; i < step; i++) { allBX[i] = new long[L]; allBZ[i] = new long[L]; }
        final long[][] xBn = new long[nb][];
        final long[][] pref = new long[nb][];
        for (int i = 0; i < nb; i++) { xBn[i] = new long[L]; pref[i] = new long[L]; }
        final int CHUNK = 64;
        final long[][] chunkX = new long[CHUNK][];
        final long[][] chunkZ = new long[CHUNK][];
        for (int i = 0; i < CHUNK; i++) { chunkX[i] = new long[L]; chunkZ[i] = new long[L]; }

        final long[] tA = new long[L], tB = new long[L], tC = new long[L], tD = new long[L], tE = new long[L], tF = new long[L];
        final long[] prod = new long[L], invCur = new long[L], tmp1 = new long[L], tmp2 = new long[L], acc = new long[L];
        final long[] Sx = new long[L], Sz = new long[L], prev2x = new long[L], prev2z = new long[L], prev1x = new long[L], prev1z = new long[L];
        final long[] gkx = new long[L], gkz = new long[L], qx = new long[L], qz = new long[L], qx2 = new long[L], qz2 = new long[L];
        final long[] a24m = new long[L];

        long lastProgNs = 0L;
        for (int c = 1; c <= maxCurves; c++) {
            st.ecmCurves++;
            final long sigma = sigmaStart + 7L * (c - 1);
            // Suyama parametrization (BigInteger once per curve)
            final BigInteger s = BigInteger.valueOf(sigma);
            final BigInteger u = s.multiply(s).subtract(BigInteger.valueOf(5)).mod(N);
            final BigInteger v = BigInteger.valueOf(4).multiply(s).mod(N);
            final BigInteger u3 = u.multiply(u).multiply(u).mod(N);
            final BigInteger v3 = v.multiply(v).multiply(v).mod(N);
            final BigInteger vu = v.subtract(u).mod(N);
            final BigInteger num = vu.multiply(vu).multiply(vu).multiply(BigInteger.valueOf(3).multiply(u).add(v)).mod(N);
            final BigInteger den = BigInteger.valueOf(16).multiply(u3).multiply(v).mod(N);
            st.gcdCalls++;
            final BigInteger gDen = den.gcd(N);
            if (gDen.compareTo(BI_ONE) > 0 && gDen.compareTo(N) < 0) {
                holder[0] = 1; st.ecmStage1Hits++;
                emitEcmProgress(c, maxCurves, B1, true, 1, gDen);
                return gDen;
            }
            if (gDen.equals(N)) {
                long nowNs = System.nanoTime();
                if (c == 1 || c == maxCurves || nowNs - lastProgNs >= 150000000L) { emitEcmProgress(c, maxCurves, B1, false, 1, null); lastProgNs = nowNs; }
                continue;
            }
            final BigInteger a24;
            try {
                a24 = num.multiply(den.modInverse(N)).mod(N);
            } catch (ArithmeticException ex) {
                long nowNs = System.nanoTime();
                if (c == 1 || c == maxCurves || nowNs - lastProgNs >= 150000000L) { emitEcmProgress(c, maxCurves, B1, false, 1, null); lastProgNs = nowNs; }
                continue;
            }
            System.arraycopy(m.toMont(a24), 0, a24m, 0, L);
            System.arraycopy(a24m, 0, ws.a24, 0, L);
            System.arraycopy(m.toMont(u3), 0, qx, 0, L);
            System.arraycopy(m.toMont(v3), 0, qz, 0, L);

            // ---- Stage 1 ----
            long[] curX = qx, curZ = qz, nxtX = qx2, nxtZ = qz2;
            for (int i = 0; i < pps.length; i++) {
                scalarMulMont((long) pps[i], curX, curZ, m, ws, nxtX, nxtZ);
                final long[] tx = curX; curX = nxtX; nxtX = tx;
                final long[] tz = curZ; curZ = nxtZ; nxtZ = tz;
            }
            st.gcdCalls++;
            final BigInteger g1 = m.gcdN(curZ);
            if (g1.compareTo(BI_ONE) > 0 && g1.compareTo(N) < 0) {
                holder[0] = 1; st.ecmStage1Hits++;
                emitEcmProgress(c, maxCurves, B1, true, 1, g1);
                return g1;
            }
            if (g1.equals(N)) {
                long nowNs = System.nanoTime();
                if (c == 1 || c == maxCurves || nowNs - lastProgNs >= 150000000L) { emitEcmProgress(c, maxCurves, B1, false, 1, null); lastProgNs = nowNs; }
                continue;
            }

            // ---- Stage 2 (BSGS with primorial-30 coprime baby offsets, batch-inverted baby X) ----
            if (B2 > B1) {
                System.arraycopy(curX, 0, allBX[1], 0, L); System.arraycopy(curZ, 0, allBZ[1], 0, L);
                scalarMulMont(2L, curX, curZ, m, ws, allBX[2], allBZ[2]);
                for (int j = 3; j <= step - 1; j++) {
                    xaddInto(allBX[j - 1], allBZ[j - 1], curX, curZ, allBX[j - 2], allBZ[j - 2], m, allBX[j], allBZ[j], tA, tB, tC, tD, tE, tF);
                }
                System.arraycopy(m.montOne, 0, prod, 0, L);
                for (int i = 0; i < nb; i++) {
                    System.arraycopy(prod, 0, pref[i], 0, L);
                    m.mul(prod, allBZ[jArr[i]], prod);
                }
                final BigInteger prodNorm = montToNormal(m, prod);
                st.gcdCalls++;
                final BigInteger gbz = prodNorm.gcd(N);
                if (gbz.compareTo(BI_ONE) > 0 && gbz.compareTo(N) < 0) {
                    holder[0] = 2; st.ecmStage2Hits++;
                    emitEcmProgress(c, maxCurves, B1, true, 2, gbz);
                    return gbz;
                }
                if (!gbz.equals(N)) {
                    final BigInteger invP = prodNorm.modInverse(N);
                    System.arraycopy(m.toMont(invP), 0, invCur, 0, L);
                    for (int i = nb - 1; i >= 0; i--) {
                        m.mul(pref[i], invCur, tmp1);
                        m.mul(invCur, allBZ[jArr[i]], tmp2); System.arraycopy(tmp2, 0, invCur, 0, L);
                        m.mul(allBX[jArr[i]], tmp1, xBn[i]);
                    }
                    scalarMulMont((long) step, curX, curZ, m, ws, Sx, Sz);
                    final long kStart = Math.max(2L, (long) Math.floor((double) B1 / (double) step));
                    final long kEnd = (long) Math.ceil((double) B2 / (double) step);
                    scalarMulMont((long) (kStart - 1) * step, curX, curZ, m, ws, prev1x, prev1z);
                    scalarMulMont((long) (kStart - 2) * step, curX, curZ, m, ws, prev2x, prev2z);

                    boolean foundHit = false;
                    for (long kb = kStart; kb <= kEnd && !foundHit; kb += CHUNK) {
                        final long ke = Math.min(kEnd, kb + CHUNK - 1);
                        for (long k = kb; k <= ke; k++) {
                            xaddInto(prev1x, prev1z, Sx, Sz, prev2x, prev2z, m, gkx, gkz, tA, tB, tC, tD, tE, tF);
                            System.arraycopy(prev1x, 0, prev2x, 0, L); System.arraycopy(prev1z, 0, prev2z, 0, L);
                            System.arraycopy(gkx, 0, prev1x, 0, L); System.arraycopy(gkz, 0, prev1z, 0, L);
                            System.arraycopy(gkx, 0, chunkX[(int) (k - kb)], 0, L);
                            System.arraycopy(gkz, 0, chunkZ[(int) (k - kb)], 0, L);
                        }
                        System.arraycopy(m.montOne, 0, acc, 0, L);
                        final int kCount = (int) (ke - kb + 1L);
                        for (int k = 0; k < kCount; k++) {
                            final long[] gx = chunkX[k], gz = chunkZ[k];
                            for (int j = 0; j < nb; j++) {
                                m.mul(xBn[j], gz, tmp1);
                                m.subMod(tmp1, gx, tmp2);
                                m.mul(acc, tmp2, acc);
                            }
                        }
                        st.gcdCalls++;
                        final BigInteger g2 = m.gcdN(acc);
                        if (g2.compareTo(BI_ONE) > 0 && g2.compareTo(N) < 0) {
                            holder[0] = 2; st.ecmStage2Hits++;
                            emitEcmProgress(c, maxCurves, B1, true, 2, g2);
                            return g2;
                        }
                        if (g2.equals(N)) {
                            boolean itemHit = false;
                            for (int k = 0; k < kCount && !itemHit; k++) {
                                final long[] gx = chunkX[k], gz = chunkZ[k];
                                for (int j = 0; j < nb; j++) {
                                    m.mul(xBn[j], gz, tmp1);
                                    m.subMod(tmp1, gx, tmp2);
                                    st.gcdCalls++;
                                    final BigInteger gg = m.gcdN(tmp2);
                                    if (gg.compareTo(BI_ONE) > 0 && gg.compareTo(N) < 0) {
                                        holder[0] = 2; st.ecmStage2Hits++;
                                        emitEcmProgress(c, maxCurves, B1, true, 2, gg);
                                        return gg;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            final long nowNs = System.nanoTime();
            if (c == 1 || c == maxCurves || nowNs - lastProgNs >= 150000000L) {
                emitEcmProgress(c, maxCurves, B1, false, 1, null);
                lastProgNs = nowNs;
            }
        }
        return null;
    }

    private static BigInteger montToNormal(Mont m, long[] aMont) {
        final long[] out = new long[m.L];
        final long[] oneNormal = new long[m.L];
        oneNormal[0] = 1L;
        m.mul(aMont, oneNormal, out);
        return m.toBI(out);
    }

    // =========================================================================
    // Recursive decomposition per --algo mode
    // =========================================================================
    private static void factorPollardRec(BigInteger n, List<BigInteger> out, Stats st, long maxTotalSteps, long maxAttemptSteps) {
        if (n.equals(BI_ONE)) return;
        if (!n.testBit(0)) { out.add(BI_TWO); factorPollardRec(n.shiftRight(1), out, st, maxTotalSteps, maxAttemptSteps); return; }
        if (isPrime(n, st)) { out.add(n); return; }
        BigInteger g = null;
        while (g == null) {
            g = pollardBrent(n, st, maxTotalSteps, maxAttemptSteps, 0L);
        }
        factorPollardRec(g, out, st, maxTotalSteps, maxAttemptSteps);
        factorPollardRec(n.divide(g), out, st, maxTotalSteps, maxAttemptSteps);
    }

    private static void factorPm1Rec(BigInteger n, List<BigInteger> out, Stats st, int depth) {
        if (n.equals(BI_ONE)) return;
        if (!n.testBit(0)) { out.add(BI_TWO); factorPm1Rec(n.shiftRight(1), out, st, depth); return; }
        if (isPrime(n, st)) { out.add(n); return; }
        if (depth < 4) {
            final BigInteger g = pollardPm1(n, PM1_B1, PM1_PPS, st);
            emitPm1Progress(PM1_B1, g);
            if (g != null) {
                st.pm1Hits++;
                factorPm1Rec(g, out, st, depth + 1);
                factorPm1Rec(n.divide(g), out, st, depth + 1);
                return;
            }
        }
        factorPollardRec(n, out, st, Long.MAX_VALUE, PM1_FALLBACK_MAX_ATTEMPT_STEPS);
    }

    private static void factorEcmRec(BigInteger n, List<BigInteger> out, Stats st, long[] sigmaState) {
        if (n.equals(BI_ONE)) return;
        if (!n.testBit(0)) { out.add(BI_TWO); factorEcmRec(n.shiftRight(1), out, st, sigmaState); return; }
        if (isPrime(n, st)) { out.add(n); return; }

        // Short Pollard pre-clean: budget at most ~200k steps (counted in rhoSteps)
        final BigInteger gp = pollardBrent(n, st, ECM_PRECLEAN_STEPS, ECM_PRECLEAN_STEPS, 0L);
        if (gp != null) {
            factorEcmRec(gp, out, st, sigmaState);
            factorEcmRec(n.divide(gp), out, st, sigmaState);
            return;
        }

        final int[] holder = new int[2];
        if (OPT_B1 > 0L || OPT_B2 > 0L) {
            final long b1L = OPT_B1 > 0L ? OPT_B1 : 11000L;
            final int b1 = (int) Math.min(20000000L, b1L);
            final long b2 = OPT_B2 > 0L ? OPT_B2 : Math.max(b1 + 1L, 25L * b1);
            final int mc = OPT_CURVES > 0L ? (int) Math.min(Integer.MAX_VALUE, OPT_CURVES) : 80;
            while (true) {
                final long sigmaStart = sigmaState[0];
                sigmaState[0] += 7L * mc;
                final BigInteger g = ecmFindFactor(n, b1, b2, mc, ECM_EXPLICIT_PPS, sigmaStart, st, holder);
                if (g != null) {
                    factorEcmRec(g, out, st, sigmaState);
                    factorEcmRec(n.divide(g), out, st, sigmaState);
                    return;
                }
            }
        }
        int lvl = 0;
        while (true) {
            final long[] def = ECM_LADDER[lvl];
            final int b1 = (int) def[0];
            final long b2 = def[1];
            final int mc = OPT_CURVES > 0L ? (int) Math.min(Integer.MAX_VALUE, OPT_CURVES) : (int) def[2];
            final long sigmaStart = sigmaState[0];
            sigmaState[0] += 7L * mc;
            final BigInteger g = ecmFindFactor(n, b1, b2, mc, ECM_LADDER_PPS[lvl], sigmaStart, st, holder);
            if (g != null) {
                factorEcmRec(g, out, st, sigmaState);
                factorEcmRec(n.divide(g), out, st, sigmaState);
                return;
            }
            lvl = (lvl + 1) % ECM_LADDER.length;
        }
    }

    private static void factorAutoRec(BigInteger n, List<BigInteger> out, Stats st, int p1Depth, long[] sigmaState) {
        if (n.equals(BI_ONE)) return;
        if (!n.testBit(0)) { out.add(BI_TWO); factorAutoRec(n.shiftRight(1), out, st, p1Depth, sigmaState); return; }
        if (isPrime(n, st)) { out.add(n); return; }

        if (p1Depth < 3) {
            final BigInteger g = pollardPm1(n, AUTO_PM1_B1, AUTO_PM1_PPS, st);
            emitPm1Progress(AUTO_PM1_B1, g);
            if (g != null) {
                st.pm1Hits++;
                factorAutoRec(g, out, st, p1Depth + 1, sigmaState);
                factorAutoRec(n.divide(g), out, st, p1Depth + 1, sigmaState);
                return;
            }
        }

        final BigInteger gp = pollardBrent(n, st, AUTO_POLLARD_TOTAL_STEPS, AUTO_POLLARD_MAX_ATTEMPT_STEPS, System.nanoTime() + AUTO_POLLARD_TIME_BUDGET_NS);
        if (gp != null) {
            factorAutoRec(gp, out, st, p1Depth, sigmaState);
            factorAutoRec(n.divide(gp), out, st, p1Depth, sigmaState);
            return;
        }

        // ECM escalation fallback for stubborn composite cofactors
        final int[] holder = new int[2];
        int lvl = 0;
        while (true) {
            final long[] def = ECM_LADDER[lvl];
            final int b1 = (int) def[0];
            final long b2 = def[1];
            final int mc = OPT_CURVES > 0L ? (int) Math.min(Integer.MAX_VALUE, OPT_CURVES) : (lvl == 0 ? 15 : (int) def[2]);
            final long sigmaStart = sigmaState[0];
            sigmaState[0] += 7L * mc;
            final BigInteger g = ecmFindFactor(n, b1, b2, mc, ECM_LADDER_PPS[lvl], sigmaStart, st, holder);
            if (g != null) {
                factorAutoRec(g, out, st, p1Depth, sigmaState);
                factorAutoRec(n.divide(g), out, st, p1Depth, sigmaState);
                return;
            }
            lvl = (lvl + 1) % ECM_LADDER.length;
        }
    }

    private static List<BigInteger> factorCore(BigInteger N, Stats st) {
        final List<BigInteger> factors = new ArrayList<BigInteger>();
        final BigInteger[] tps = "pollard".equals(ALGO_MODE) ? SMALL_PRIMES_1024 : SMALL_PRIMES_512;
        final BigInteger[] tpsSq = "pollard".equals(ALGO_MODE) ? SMALL_PRIMES_SQ_1024 : SMALL_PRIMES_SQ_512;
        BigInteger rem = trialDivide(N, factors, tps, tpsSq, st);
        if (rem.compareTo(BI_ONE) > 0) {
            if ("pollard".equals(ALGO_MODE)) {
                factorPollardRec(rem, factors, st, Long.MAX_VALUE, POLLARD_MODE_MAX_ATTEMPT_STEPS);
            } else if ("pminus1".equals(ALGO_MODE)) {
                factorPm1Rec(rem, factors, st, 0);
            } else if ("ecm".equals(ALGO_MODE)) {
                final long[] sigmaState = { 11L };
                factorEcmRec(rem, factors, st, sigmaState);
            } else {
                final long[] sigmaState = { 11L };
                factorAutoRec(rem, factors, st, 0, sigmaState);
            }
        }
        Collections.sort(factors);
        return factors;
    }

    private static void exitError(String msg) {
        final StringBuilder sb = new StringBuilder(80);
        sb.append("{\"ok\":false,\"error\":\"");
        for (int i = 0; i < msg.length(); i++) {
            final char c = msg.charAt(i);
            if (c == '"' || c == '\\') sb.append('\\').append(c);
            else if (c >= 32 && c < 127) sb.append(c);
        }
        sb.append("\"}");
        System.out.println(sb.toString());
        System.out.flush();
        System.exit(1);
    }

    private static long parseNonNegLong(String s, long def) {
        if (s == null) return def;
        try {
            long v = Long.parseLong(s.trim());
            return v < 0L ? 0L : v;
        } catch (Exception e) {
            return def;
        }
    }

    public static void main(String[] args) {
        final long tTotalStart = System.nanoTime();
        try {
            String numberArg = null, warmupArg = null, algoArg = null, b1Arg = null, b2Arg = null, curvesArg = null, progressArg = null;
            for (int i = 0; i < args.length; i++) {
                final String a = args[i];
                if (a.startsWith("--")) {
                    final String key, val;
                    final int eq = a.indexOf('=');
                    if (eq >= 0) { key = a.substring(2, eq); val = a.substring(eq + 1); }
                    else { key = a.substring(2); val = (i + 1 < args.length) ? args[++i] : null; }
                    if ("number".equals(key)) numberArg = val;
                    else if ("warmup".equals(key)) warmupArg = val;
                    else if ("algo".equals(key)) algoArg = val;
                    else if ("b1".equals(key)) b1Arg = val;
                    else if ("b2".equals(key)) b2Arg = val;
                    else if ("curves".equals(key)) curvesArg = val;
                    else if ("progress".equals(key)) progressArg = val;
                }
            }

            long warm = parseNonNegLong(warmupArg, 0L);
            if (warm > 50L) warm = 50L;
            final int warmup = (int) warm;

            ALGO_MODE = "auto";
            if (algoArg != null) {
                final String m = algoArg.trim();
                if ("auto".equals(m) || "pollard".equals(m) || "pminus1".equals(m) || "ecm".equals(m)) ALGO_MODE = m;
            }
            OPT_B1 = parseNonNegLong(b1Arg, 0L);
            OPT_B2 = parseNonNegLong(b2Arg, 0L);
            OPT_CURVES = parseNonNegLong(curvesArg, 0L);
            PROGRESS = "1".equals(progressArg) || "true".equalsIgnoreCase(String.valueOf(progressArg));

            if (numberArg == null || numberArg.isEmpty()) { exitError("missing or empty --number"); return; }
            for (int i = 0; i < numberArg.length(); i++) {
                final char c = numberArg.charAt(i);
                if (c < '0' || c > '9') { exitError("number must contain only decimal digits"); return; }
            }
            int firstNonZero = 0;
            while (firstNonZero < numberArg.length() && numberArg.charAt(firstNonZero) == '0') firstNonZero++;
            final String nStr = firstNonZero == numberArg.length() ? "0" : numberArg.substring(firstNonZero);
            if (nStr.length() > 128) { exitError("number exceeds 128 digits"); return; }
            final BigInteger n = new BigInteger(nStr);
            if (n.compareTo(BI_TWO) < 0) { exitError("number must be >= 2"); return; }

            buildTables();
            buildPrimePowerTables();

            // Warmup: K full factorCore runs on the 8 fixed warmup numbers (i % 8), before formal timer.
            final Stats warmStats = new Stats();
            long warmChecksum = 0L;
            for (int i = 0; i < warmup; i++) {
                final List<BigInteger> fs = factorCore(WARMUP_NUMBERS[i % 8], warmStats);
                for (int j = 0; j < fs.size(); j++) {
                    warmChecksum = (warmChecksum + fs.get(j).remainder(BI_65536).longValue()) & 0xFFFFFFFFL;
                }
            }

            FORMAL = true;
            final Stats stats = new Stats();
            final long tKernelStart = System.nanoTime();
            final List<BigInteger> factors = factorCore(n, stats);
            final long tKernelEnd = System.nanoTime();
            long kernelTimeNs = tKernelEnd - tKernelStart;
            if (kernelTimeNs < 1L) kernelTimeNs = 1L;

            final StringBuilder facSb = new StringBuilder(factors.size() * 32 + 2);
            for (int i = 0; i < factors.size(); i++) {
                if (i > 0) facSb.append(',');
                facSb.append('\"').append(factors.get(i).toString()).append('\"');
            }
            final int digits = nStr.length();
            final int bits = n.bitLength();

            final String algoUsed;
            if ("pollard".equals(ALGO_MODE)) algoUsed = "Pollard-Brent (m=" + POLLARD_M + ")";
            else if ("pminus1".equals(ALGO_MODE)) algoUsed = "P-1 Stage 1 + Pollard-Brent (m=" + POLLARD_M + ")";
            else if ("ecm".equals(ALGO_MODE)) algoUsed = "ECM S1+S2 (BSGS ladder)";
            else algoUsed = "Hybrid (P-1 + Pollard-Brent + ECM)";
            final String optFeatures = "HotSpot C2 JIT; BigInteger.modPow Montgomery intrinsics; primitive-array 64-bit-limb Montgomery REDC; Brent m=512 batch-GCD; BSGS S2";

            final StringBuilder sb = new StringBuilder(1400);
            sb.append("{\"ok\":true,\"language\":\"java\",\"number\":\"").append(nStr).append('\"')
              .append(",\"digits\":").append(digits)
              .append(",\"bits\":").append(bits)
              .append(",\"factors\":[").append(facSb).append(']')
              .append(",\"factorCount\":").append(factors.size())
              .append(",\"kernelTimeNs\":").append(kernelTimeNs);

            final long tTotalEnd = System.nanoTime();
            long totalTimeNs = tTotalEnd - tTotalStart;
            if (totalTimeNs < kernelTimeNs) totalTimeNs = kernelTimeNs;
            sb.append(",\"totalTimeNs\":").append(totalTimeNs)
              .append(",\"warmup\":").append(warmup)
              .append(",\"warmupChecksum\":").append(warmChecksum)
              .append(",\"rhoSteps\":").append(stats.rhoSteps)
              .append(",\"rhoAttempts\":").append(stats.rhoAttempts)
              .append(",\"gcdCalls\":").append(stats.gcdCalls)
              .append(",\"mrTests\":").append(stats.mrTests)
              .append(",\"trialDivisions\":").append(stats.trialDivisions)
              .append(",\"engine\":\"jit-c2\",\"algo\":\"").append(ALGO_MODE).append('\"')
              .append(",\"algoUsed\":\"").append(algoUsed).append('\"')
              .append(",\"optFeatures\":\"").append(optFeatures).append('\"')
              .append(",\"statsExtra\":{\"pm1Hits\":").append(stats.pm1Hits)
              .append(",\"pollardFinds\":").append(stats.pollardFinds)
              .append(",\"ecmCurves\":").append(stats.ecmCurves)
              .append(",\"ecmStage1Hits\":").append(stats.ecmStage1Hits)
              .append(",\"ecmStage2Hits\":").append(stats.ecmStage2Hits)
              .append(",\"maxB1Used\":").append(stats.maxB1Used)
              .append("}}");

            System.out.println(sb.toString());
            System.out.flush();
        } catch (Exception e) {
            exitError("internal error: " + e.getClass().getSimpleName() + " " + String.valueOf(e.getMessage()));
        }
    }
}