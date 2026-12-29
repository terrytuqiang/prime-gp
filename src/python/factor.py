# -*- coding: utf-8 -*-
"""FactorBench Python implementation (v2 128-digit, gmpy2/GMP + CPython int dual engine).

Supports:
  --number N --warmup K --algo auto|pollard|pminus1|ecm --b1 B1 --b2 B2 --curves C --progress 0|1
  --engine auto|gmp|int   (gmp -> gmpy2.mpz / GMP native arithmetic; int -> pure CPython int)
"""

import bisect
import json
import math
import sys
import time

try:
    import gmpy2
except ImportError:
    gmpy2 = None

MR_BASES = (
    2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53,
    11400714819323198485,
    13787848793156543929,
    10723151780598845931,
    15485907386658061715,
    11935478331139676353,
    14029467366897019727,
    1609587929392839161,
    18397679294719823053,
)

# Fixed 8 warmup numbers from SPEC_V2_128.md (docs/warmup-numbers-v2.json).
WARMUP_STRS = (
    "914381237002331794658760647846546071436552608006375270884572915730940509961330182589934103424207315403436091796510065351",
    "9354130107811563378256243044704525521207187593897151924060592765680215965531698260238290553326693459323324887206085470429",
    "53228526142573849605997488554126842099620814965808930111992997196230671489781600661175028062336020813595243742240754706517",
    "969815618173257608310202994259610611780166134336344425877637546535032096280494495153929433364360710226088750900874153732733",
    "6099057013951442281645644182519825640636650677260373779398047934490567918131559833172841383811389743864648657920878928946483",
    "72746978579902699950280538836594839785270376503597793143806559113590530433085732427675953345510375057392598354681363231217893",
    "898975845732900109068401077314477924872948856324699876474439276684736598254140333134119643777025402150800279866139803019074213",
    "4225459176268709596971128949016194687108739561075608169237457602975383564648207058910376227151261212232872661316272694282769801",
)
WARMUP_NUMBERS = tuple(int(s) for s in WARMUP_STRS)

# Pollard-Brent tuned batch size m (empirically selected among 128 / 256 / 512).
PB_M_GMP = 128
PB_M_INT = 128
# Per-cofactor Pollard step budget in auto before escalating to ECM S1+S2.
AUTO_PB_BUDGET_GMP = 2000000
AUTO_PB_BUDGET_INT = 2500000
# Unbounded-style per-call budget for dedicated pollard / p-1 fallback (loops fresh attempts if ever reached).
POLLARD_MAX_STEPS = 200000000
ECM_PRE_CLEAN_STEPS = 200000
ECM_PRE_CLEAN_LIMIT = 100000000  # strip factors below 8-9 digit threshold (< 10^8)

# Default graded ECM ladder (B1, B2, maxCurves, sigmaStride) tuned for mpz speed.
ECM_LADDER = (
    (2000, 50000, 25, 1),
    (11000, 275000, 40, 1),
    (15000, 400000, 40, 7),
    (50000, 1250000, 200, 1),
    (250000, 6250000, 400, 1),
)
# auto fallback ladder: exhaust cheap low-B1 curves (13-15 digit reach) before raising B1.
AUTO_ECM_LADDER = (
    (2000, 50000, 45, 1),
    (11000, 275000, 40, 1),
    (15000, 400000, 40, 7),
    (50000, 1250000, 200, 1),
    (250000, 6250000, 400, 1),
)

MAX_B1_PREWARM = 250000

# Engine globals (bound once per process in main via _setup_engine).
_USE_GMP = False
MPZ = int
GCD = math.gcd
POWMOD = pow
MODINV = None
ONE = 1
ZERO = 0
MR_BASES_E = MR_BASES

# Pre-timer tables / caches.
IS_PRIME_0_2000 = []
TRIAL_PRIMES = []
_SIEVE_CACHE = {"limit": 0, "primes": []}
_PPS_CACHE = {}


class Stats:
    __slots__ = (
        "rho_steps", "rho_attempts", "gcd_calls", "mr_tests", "trial_divisions",
        "pm1_hits", "pollard_finds", "ecm_curves", "ecm_s1_hits", "ecm_s2_hits",
        "max_b1_used",
    )

    def __init__(self):
        self.rho_steps = 0
        self.rho_attempts = 0
        self.gcd_calls = 0
        self.mr_tests = 0
        self.trial_divisions = 0
        self.pm1_hits = 0
        self.pollard_finds = 0
        self.ecm_curves = 0
        self.ecm_s1_hits = 0
        self.ecm_s2_hits = 0
        self.max_b1_used = 0


def _invert_gmp(a, m):
    try:
        return gmpy2.invert(a, m)
    except ZeroDivisionError:
        return gmpy2.mpz(0)


def _invert_int(a, m):
    # Extended Euclidean algorithm; returns 0 when gcd(a, m) != 1.
    aa = int(a) % int(m)
    mm = int(m)
    t, nt, r, nr = 0, 1, mm, aa
    while nr:
        q = r // nr
        t, nt = nt, t - q * nt
        r, nr = nr, r - q * nr
    if r != 1:
        return 0
    return t % mm


def _setup_engine(use_gmp):
    global _USE_GMP, MPZ, GCD, POWMOD, MODINV, ONE, ZERO, MR_BASES_E
    _USE_GMP = bool(use_gmp and gmpy2 is not None)
    if _USE_GMP:
        MPZ = gmpy2.mpz
        GCD = gmpy2.gcd
        POWMOD = gmpy2.powmod
        MODINV = _invert_gmp
        ONE = gmpy2.mpz(1)
        ZERO = gmpy2.mpz(0)
        MR_BASES_E = tuple(gmpy2.mpz(b) for b in MR_BASES)
    else:
        MPZ = int
        GCD = math.gcd
        POWMOD = pow
        MODINV = _invert_int
        ONE = 1
        ZERO = 0
        MR_BASES_E = MR_BASES


def _sieve_list(limit):
    if limit < 2:
        return []
    sieve = bytearray(b"\x01") * (limit + 1)
    sieve[0] = 0
    sieve[1] = 0
    r = math.isqrt(limit)
    for i in range(2, r + 1):
        if sieve[i]:
            sieve[i * i :: i] = b"\x00" * ((limit - i * i) // i + 1)
    return [i for i in range(2, limit + 1) if sieve[i]]


def _ensure_tables():
    global IS_PRIME_0_2000, TRIAL_PRIMES
    if IS_PRIME_0_2000:
        return
    t = [False] * 2001
    primes = _sieve_list(2000)
    for p in primes:
        t[p] = True
    IS_PRIME_0_2000 = t
    # First 1024 small primes (up to 8161) for trial division.
    primes = _get_primes_up_to(10000)
    TRIAL_PRIMES = primes[:1024]


def _get_primes_up_to(limit):
    cached_limit = _SIEVE_CACHE["limit"]
    primes = _SIEVE_CACHE["primes"]
    if limit > cached_limit:
        new_limit = max(limit, cached_limit * 2, 10000)
        primes = _sieve_list(new_limit)
        _SIEVE_CACHE["limit"] = new_limit
        _SIEVE_CACHE["primes"] = primes
    idx = bisect.bisect_right(primes, limit)
    return primes[:idx]


def get_prime_powers(B1):
    """Prime powers p^e <= B1 as Python ints, sorted ascending, cached."""
    cached = _PPS_CACHE.get(B1)
    if cached is not None:
        return cached
    if B1 < 2:
        out = []
        _PPS_CACHE[B1] = out
        return out
    ps = _get_primes_up_to(B1)
    out = []
    for p in ps:
        q = p
        while q <= B1:
            out.append(q)
            q *= p
    out.sort()
    _PPS_CACHE[B1] = out
    return out


def is_prime(n):
    """Miller-Rabin with the 24 fixed spec bases. Returns (is_prime, mr_tests_run)."""
    if n < 2:
        return False, 0
    if n <= 2000:
        return IS_PRIME_0_2000[int(n)], 0
    if not (n & 1):
        return False, 0
    nm1 = n - 1
    if _USE_GMP:
        s = gmpy2.bit_scan1(nm1, 0)
    else:
        s = (nm1 & -nm1).bit_length() - 1
    d = nm1 >> s
    sm1 = s - 1
    pw = POWMOD
    mr_tests = 0
    for base in MR_BASES_E:
        a = base % n
        if a < 2:
            continue
        mr_tests += 1
        x = pw(a, d, n)
        if x == 1 or x == nm1:
            continue
        composite = True
        for _ in range(sm1):
            x = (x * x) % n
            if x == nm1:
                composite = False
                break
        if composite:
            return False, mr_tests
    return True, mr_tests


def pollard_brent(n, max_steps, m, st, seed_salt):
    """Optimized Pollard-Brent rho with 8-step batched product accumulation. Returns int factor or None."""
    if (n & 1) == 0:
        st.pollard_finds += 1
        return 2
    gcd = GCD
    n_type = MPZ
    one = ONE
    rho_steps = 0
    rho_attempts = 0
    gcd_calls = 0
    attempt = seed_salt

    while rho_steps < max_steps:
        attempt += 1
        rho_attempts += 1
        c = n_type(((attempt * 0x9E3779B97F4A7C15) ^ 0xBF58476D1CE4E5B9) & 0xFFFFFFFFFFFFFFFF) % n
        y = n_type(((attempt * 0x517CC1B727220A95) + 0x2545F4914F6CDD1D) & 0xFFFFFFFFFFFFFFFF) % n
        if c < 1 or c == n - 2:
            c = c + 3
            if c >= n:
                c = n_type(3) % n
        if y < 1:
            y = y + 1
        r = 1
        q = one
        g = one
        x = y
        ys = y

        while g == 1 and rho_steps < max_steps:
            x = y
            rb = max_steps - rho_steps
            nr = r if r <= rb else rb
            for _ in range(nr):
                y = (y * y + c) % n
            rho_steps += nr

            k = 0
            while k < r and g == 1 and rho_steps < max_steps:
                ys = y
                rem = r - k
                lim = m if rem > m else rem
                rb = max_steps - rho_steps
                if lim > rb:
                    lim = rb
                j = 0
                lim8 = lim & ~7
                while j < lim8:
                    y = (y * y + c) % n
                    d0 = x - y
                    y = (y * y + c) % n
                    d1 = x - y
                    y = (y * y + c) % n
                    d2 = x - y
                    y = (y * y + c) % n
                    d3 = x - y
                    y = (y * y + c) % n
                    d4 = x - y
                    y = (y * y + c) % n
                    d5 = x - y
                    y = (y * y + c) % n
                    d6 = x - y
                    y = (y * y + c) % n
                    d7 = x - y
                    q = (q * d0 * d1 * d2 * d3 * d4 * d5 * d6 * d7) % n
                    j += 8
                while j < lim:
                    y = (y * y + c) % n
                    q = (q * (x - y)) % n
                    j += 1
                rho_steps += lim
                g = gcd(q, n)
                gcd_calls += 1
                k += m
            r <<= 1

        if g == n and rho_steps < max_steps:
            # Fallback: walk from last block start ys to locate individual non-trivial gcd.
            fb_lim = 2 * m
            rb = max_steps - rho_steps
            if fb_lim > rb:
                fb_lim = rb
            for _ in range(fb_lim):
                ys = (ys * ys + c) % n
                rho_steps += 1
                g = gcd(x - ys, n)
                gcd_calls += 1
                if g != 1:
                    break

        if 1 < g < n:
            st.rho_steps += rho_steps
            st.rho_attempts += rho_attempts
            st.gcd_calls += gcd_calls
            st.pollard_finds += 1
            return int(g)

    st.rho_steps += rho_steps
    st.rho_attempts += rho_attempts
    st.gcd_calls += gcd_calls
    return None


def pollard_pm1(n, B1, st):
    """Pollard p-1 Stage 1 with base a=2, prime-power exponent accumulation in chunks of 64.

    Returns (factor_or_None, overshot_hard_bool).
    """
    powmod = POWMOD
    gcd = GCD
    n_type = MPZ
    one = ONE
    pps = get_prime_powers(B1)
    total = len(pps)
    if total == 0:
        return None, False
    a = n_type(2) % n
    i = 0
    CHUNK = 64
    if B1 > st.max_b1_used:
        st.max_b1_used = B1

    while i < total:
        j = i + CHUNK
        if j > total:
            j = total
        exp_acc = 1
        for k in range(i, j):
            exp_acc *= pps[k]
        a_prev = a
        a = powmod(a, n_type(exp_acc), n)
        st.gcd_calls += 1
        g = gcd(a - one, n)
        if g > 1:
            if g < n:
                return int(g), False
            # g == n: batch overshoot. Replay this chunk's prime powers individually from a_prev.
            a_sub = a_prev
            overshot_hard = False
            for k in range(i, j):
                a_sub = powmod(a_sub, n_type(pps[k]), n)
                st.gcd_calls += 1
                gg = gcd(a_sub - one, n)
                if 1 < gg < n:
                    return int(gg), False
                if gg == n:
                    overshot_hard = True
                    break
            return None, overshot_hard
        i = j
    return None, False


def run_pm1_stage(n, B1, st, progress_on, prog):
    """Run p-1 stage (with one smaller-B1 retry on hard overshoot) and emit p-1 progress."""
    g, overshot = pollard_pm1(n, B1, st)
    if g is None and overshot and B1 > 4000:
        low_b1 = max(2000, B1 // 8)
        if low_b1 < B1:
            g, _ = pollard_pm1(n, low_b1, st)
    if progress_on:
        d = {"method": "pm1", "b1": B1, "found": g is not None}
        if g is not None:
            d["factorDigits"] = len(str(g))
        _write_progress(d)
        prog[0] = time.perf_counter_ns()
    return g


# ---- Montgomery curve XZ-only arithmetic (reduction-light, local scalars) ----

def xdbl(x, z, a24, n):
    A = x + z
    B = x - z
    AA = A * A
    BB = B * B
    E = AA - BB
    return ((AA * BB) % n, (E * (BB + a24 * E)) % n)


def smul(k, X, Z, a24, n):
    """Montgomery ladder scalar multiplication returning [k]P as (X, Z). bit=1 -> (sum, 2R1), bit=0 -> (2R0, sum)."""
    if k <= 0:
        return (ONE, ZERO)
    if k == 1:
        return (X, Z)
    x0, z0 = X, Z
    A = X + Z
    B = X - Z
    AA = A * A
    BB = B * B
    E = AA - BB
    x1 = (AA * BB) % n
    z1 = (E * (BB + a24 * E)) % n
    dx, dz = X, Z
    for b in bin(k)[3:]:
        A0 = x0 + z0
        B0 = x0 - z0
        A1 = x1 + z1
        B1 = x1 - z1
        u = B1 * A0
        v = A1 * B0
        s = u + v
        d = u - v
        sumX = (dz * s * s) % n
        sumZ = (dx * d * d) % n
        if b == "1":
            AA = A1 * A1
            BB = B1 * B1
            E = AA - BB
            dblX = (AA * BB) % n
            dblZ = (E * (BB + a24 * E)) % n
            x0, z0 = sumX, sumZ
            x1, z1 = dblX, dblZ
        else:
            AA = A0 * A0
            BB = B0 * B0
            E = AA - BB
            dblX = (AA * BB) % n
            dblZ = (E * (BB + a24 * E)) % n
            x0, z0 = dblX, dblZ
            x1, z1 = sumX, sumZ
    return (x0, z0)


def _batch_affine_xs(xs, zs, n, st):
    """Batch-normalize projective x = X/Z (Montgomery's trick: one inversion).

    Returns (list_of_affine_x_or_None, factor_or_None).
    """
    gcd = GCD
    L = len(zs)
    prods = [None] * L
    p = ONE
    for i in range(L):
        p = (p * zs[i]) % n
        prods[i] = p
    g = gcd(p, n)
    st.gcd_calls += 1
    if g == ONE:
        inv = MODINV(p, n)
        if inv:
            res = [None] * L
            one = ONE
            for i in range(L - 1, -1, -1):
                zi = zs[i]
                prev = prods[i - 1] if i else one
                zinv = (inv * prev) % n
                inv = (inv * zi) % n
                res[i] = (xs[i] * zinv) % n
            return res, None
    # Fallback: individual inversions; non-invertible Z may directly reveal a factor of n.
    res = []
    for i in range(L):
        z = zs[i]
        zi = MODINV(z, n)
        if zi:
            res.append((xs[i] * zi) % n)
        else:
            gg = gcd(z, n)
            st.gcd_calls += 1
            if 1 < gg < n:
                return None, int(gg)
    return res, None


def ecm_find_factor(n, B1, B2, max_curves, sigma_start, st, prog, progress_on, sigma_step=1):
    """ECM Stage 1 + Stage 2 (half-window BSGS) on odd composite n.

    Uses consecutive Suyama sigmas starting at sigma_start (sigma = sigma_start + curve_index).
    Returns (factor_int_or_None, stage_hit_0_1_2).
    """
    if max_curves <= 0 or n < 4:
        return None, 0
    gcd = GCD
    n_type = MPZ
    one = ONE

    pps = get_prime_powers(B1)
    L = len(pps)
    if L == 0:
        return None, 0
    if B1 > st.max_b1_used:
        st.max_b1_used = B1

    CP = 256
    pp_chunks = [pps[i:i + CP] for i in range(0, L, CP)]

    # Stage 2 half-window parameters: H babies (j = 1..H), even giant step m = 2H.
    use_s2 = B2 > B1
    if use_s2:
        diff = B2 - B1
        H = int(math.sqrt(max(1000.0, diff * 0.5)) + 0.5)
        if H < 32:
            H = 32
        elif H > 1000000:
            H = 1000000
        m_step = 2 * H
        kStart = (B1 - H) // m_step
        if kStart < 1:
            kStart = 1
        kEnd = (B2 + m_step - 1) // m_step
        if kEnd < kStart:
            use_s2 = False

    for ci in range(max_curves):
        curves_done = ci + 1
        st.ecm_curves += 1
        sigma = sigma_start + ci * sigma_step
        sm = n_type(sigma)
        u = (sm * sm - 5) % n
        v = (4 * sm) % n
        u3 = (u * u * u) % n
        v3 = (v * v * v) % n
        vu = v - u
        num = (vu * vu * vu * (3 * u + v)) % n
        den = (16 * u3 * v) % n

        inv = MODINV(den, n)
        if not inv:
            g = gcd(den, n)
            st.gcd_calls += 1
            if 1 < g < n:
                fac = int(g)
                st.ecm_s1_hits += 1
                _emit_ecm_prog(prog, progress_on, True, 1, curves_done, max_curves, B1, fac, True)
                return fac, 1
            _emit_ecm_prog(prog, progress_on, False, 1, curves_done, max_curves, B1, None, False)
            continue

        a24 = (num * inv) % n
        Qx, Qz = u3, v3
        stage1_ok = True

        # ---- Stage 1 ----
        for chunk in pp_chunks:
            ckx, ckz = Qx, Qz
            for q in chunk:
                Qx, Qz = smul(q, Qx, Qz, a24, n)
            g1 = gcd(Qz, n)
            st.gcd_calls += 1
            if 1 < g1 < n:
                fac = int(g1)
                st.ecm_s1_hits += 1
                _emit_ecm_prog(prog, progress_on, True, 1, curves_done, max_curves, B1, fac, True)
                return fac, 1
            if g1 == n:
                # Recover from simultaneous overshoot within this checkpoint block.
                Qx, Qz = ckx, ckz
                found_bt = None
                for q in chunk:
                    Qx, Qz = smul(q, Qx, Qz, a24, n)
                    gg = gcd(Qz, n)
                    st.gcd_calls += 1
                    if 1 < gg < n:
                        found_bt = gg
                        break
                    if gg == n:
                        break
                if found_bt is not None:
                    fac = int(found_bt)
                    st.ecm_s1_hits += 1
                    _emit_ecm_prog(prog, progress_on, True, 1, curves_done, max_curves, B1, fac, True)
                    return fac, 1
                stage1_ok = False
                break

        if not stage1_ok:
            _emit_ecm_prog(prog, progress_on, False, 1, curves_done, max_curves, B1, None, False)
            continue

        # ---- Stage 2 (half-window BSGS) ----
        if use_s2:
            bX = [Qx]
            bZ = [Qz]
            bx2, bz2 = xdbl(Qx, Qz, a24, n)
            bX.append(bx2)
            bZ.append(bz2)
            xp, zp = Qx, Qz
            xc, zc = bx2, bz2
            Cq = Qx + Qz
            Ddq = Qx - Qz
            for _j in range(3, H + 1):
                A = xc + zc
                B = xc - zc
                u = Ddq * A
                v = Cq * B
                s = u + v
                d = u - v
                nx = (zp * s * s) % n
                nz = (xp * d * d) % n
                bX.append(nx)
                bZ.append(nz)
                xp, zp = xc, zc
                xc, zc = nx, nz

            bxs, bf = _batch_affine_xs(bX[:H], bZ[:H], n, st)
            if bf is not None:
                st.ecm_s2_hits += 1
                _emit_ecm_prog(prog, progress_on, True, 2, curves_done, max_curves, B1, bf, True)
                return bf, 2

            if bxs:
                bx_clean = [x for x in bxs if x is not None]
            else:
                bx_clean = []
            if bx_clean:
                last_bx = bx_clean[-1]
                while len(bx_clean) & 3:
                    bx_clean.append(last_bx)
                chunks4 = tuple(
                    (bx_clean[i], bx_clean[i + 1], bx_clean[i + 2], bx_clean[i + 3])
                    for i in range(0, len(bx_clean), 4)
                )

                Sx, Sz = smul(m_step, Qx, Qz, a24, n)
                curx, curz = smul(kStart * m_step, Qx, Qz, a24, n)
                nxg, nzg = smul((kStart + 1) * m_step, Qx, Qz, a24, n)
                CHUNK_K = 16
                ks = kStart
                hit_factor = None

                while ks <= kEnd and hit_factor is None:
                    ke = ks + CHUNK_K - 1
                    if ke > kEnd:
                        ke = kEnd
                    gxs_chunk = []
                    gzs_chunk = []
                    for _k in range(ks, ke + 1):
                        gxs_chunk.append(curx)
                        gzs_chunk.append(curz)
                        # G_{k+2} = G_{k+1} + S with difference D = G_{k+1} - S = G_k = (curx, curz).
                        A = nxg + nzg
                        B = nxg - nzg
                        C = Sx + Sz
                        Dd = Sx - Sz
                        u = Dd * A
                        v = C * B
                        s = u + v
                        d = u - v
                        afterx = (curz * s * s) % n
                        afterz = (curx * d * d) % n
                        curx, curz = nxg, nzg
                        nxg, nzg = afterx, afterz

                    gxs_aff, gf = _batch_affine_xs(gxs_chunk, gzs_chunk, n, st)
                    if gf is not None:
                        hit_factor = gf
                        break

                    acc = one
                    for gx in gxs_aff:
                        if gx is not None:
                            for a, b, c, d in chunks4:
                                acc = (acc * (a - gx) * (b - gx) * (c - gx) * (d - gx)) % n
                    g2 = gcd(acc, n)
                    st.gcd_calls += 1
                    if 1 < g2 < n:
                        hit_factor = int(g2)
                        break
                    if g2 == n:
                        # Backtrack per giant point (and per term if needed).
                        for gx in gxs_aff:
                            if gx is None:
                                continue
                            accg = one
                            for a, b, c, d in chunks4:
                                accg = (accg * (a - gx) * (b - gx) * (c - gx) * (d - gx)) % n
                            gg = gcd(accg, n)
                            st.gcd_calls += 1
                            if 1 < gg < n:
                                hit_factor = int(gg)
                                break
                            if gg == n:
                                for x in bx_clean:
                                    ggg = gcd((x - gx) % n, n)
                                    st.gcd_calls += 1
                                    if 1 < ggg < n:
                                        hit_factor = int(ggg)
                                        break
                                if hit_factor is not None:
                                    break
                    ks = ke + 1

                if hit_factor is not None:
                    st.ecm_s2_hits += 1
                    _emit_ecm_prog(prog, progress_on, True, 2, curves_done, max_curves, B1, hit_factor, True)
                    return hit_factor, 2

        _emit_ecm_prog(prog, progress_on, False, 1, curves_done, max_curves, B1, None, False)

    # Level finished without factor: level-end progress signal.
    if curves_done > 0:
        _emit_ecm_prog(prog, progress_on, False, 1, curves_done, max_curves, B1, None, True, level_end=True)
    return None, 0


def _write_progress(obj):
    sys.stderr.write("FBPROG " + json.dumps(obj, separators=(",", ":")) + "\n")
    sys.stderr.flush()


def _emit_ecm_prog(prog, enabled, found, stage, curves_done, max_curves, B1, factor, force, level_end=False):
    if not enabled:
        return
    now = time.perf_counter_ns()
    if level_end and prog[1] == (False, curves_done, max_curves, B1, stage):
        # Avoid emitting an identical duplicate immediately after last curve's emit.
        prog[0] = now
        return
    if force or curves_done == 1 or (now - prog[0]) >= 150000000 or level_end:
        d = {
            "method": "ecm",
            "curves": curves_done,
            "maxCurves": max_curves,
            "b1": B1,
            "found": bool(found),
            "stage": stage,
        }
        if found and factor is not None:
            d["factorDigits"] = len(str(factor))
        _write_progress(d)
        prog[0] = now
        prog[1] = (bool(found), curves_done, max_curves, B1, stage)


def factor_core(N, algo="auto", use_gmp=None, b1_arg=0, b2_arg=0, curves_arg=0, progress=False, collect_stats=True):
    """Factor N (int or mpz). Returns (sorted prime factor ints, stats dict)."""
    _ensure_tables()
    if use_gmp is None:
        use_gmp = _USE_GMP
    st = Stats()
    factors = []
    n_type = MPZ

    # 1) Trial division by first 1024 small primes (outside MR/ECM/Pollard).
    rem = n_type(N)
    td = 0
    rem_is_prime = False
    for p in TRIAL_PRIMES:
        if p * p > rem:
            if rem > 1:
                rem_is_prime = True
            break
        td += 1
        if rem % p == 0:
            factors.append(p)
            rem //= p
            while rem > 1:
                td += 1
                if rem % p != 0:
                    break
                factors.append(p)
                rem //= p
            if rem == 1:
                break
    st.trial_divisions += td

    if rem > 1 and rem_is_prime:
        factors.append(int(rem))
        rem = n_type(1)

    if rem > 1 and not rem_is_prime:
        seed_box = [1]  # monotonic salt so Pollard never repeats a failed trajectory

        def next_salt():
            seed_box[0] += 1009
            return seed_box[0]

        prog = [0, None]  # [last_progress_ns, last_ecm_signature]
        pb_m = PB_M_GMP if use_gmp else PB_M_INT

        if algo == "pollard":
            stack = [rem]
            while stack:
                n = stack.pop()
                if n == 1:
                    continue
                ok, mt = is_prime(n)
                st.mr_tests += mt
                if ok:
                    factors.append(int(n))
                    continue
                g = pollard_brent(n, POLLARD_MAX_STEPS, pb_m, st, next_salt())
                while g is None:
                    # Dedicated pollard track never gives up on its own (external timeout governs hard cases).
                    g = pollard_brent(n, POLLARD_MAX_STEPS, pb_m, st, next_salt())
                gn = n_type(g)
                stack.append(gn)
                stack.append(n // gn)

        elif algo == "pminus1":
            b1_use = b1_arg if b1_arg > 0 else 100000
            stack = [rem]
            while stack:
                n = stack.pop()
                if n == 1:
                    continue
                ok, mt = is_prime(n)
                st.mr_tests += mt
                if ok:
                    factors.append(int(n))
                    continue
                # Small cofactors (< 10^16) can go straight to Pollard to save p-1 sieve setup.
                if n >= 10000000000000000:
                    g = run_pm1_stage(n, b1_use, st, progress, prog)
                    if g is not None:
                        st.pm1_hits += 1
                        gn = n_type(g)
                        stack.append(gn)
                        stack.append(n // gn)
                        continue
                g = pollard_brent(n, POLLARD_MAX_STEPS, pb_m, st, next_salt())
                while g is None:
                    g = pollard_brent(n, POLLARD_MAX_STEPS, pb_m, st, next_salt())
                gn = n_type(g)
                stack.append(gn)
                stack.append(n // gn)

        elif algo == "ecm":
            # Short Pollard pre-clean (<= ~200k steps, strips factors < 10^8).
            ok, mt = is_prime(rem)
            st.mr_tests += mt
            if ok:
                factors.append(int(rem))
            else:
                pre_q = [rem]
                ecm_composites = []
                pre_limit = ECM_PRE_CLEAN_STEPS

                def handle_small_composite(sx):
                    # Factor a tiny (< 10^8) composite without touching pre-clean budget heavily.
                    small_stack = [sx]
                    while small_stack:
                        y = small_stack.pop()
                        if y < 2000:
                            # trial divide by tiny primes
                            yy = int(y)
                            d = 2
                            while d * d <= yy:
                                while yy % d == 0:
                                    factors.append(d)
                                    yy //= d
                                d += 1
                            if yy > 1:
                                factors.append(yy)
                        else:
                            ok2, mt2 = is_prime(y)
                            st.mr_tests += mt2
                            if ok2:
                                factors.append(int(y))
                            else:
                                gn = pollard_brent(y, 200000, pb_m, st, next_salt())
                                if gn is None:
                                    # Extremely unlikely for < 10^8; retry with generous budget.
                                    gn = pollard_brent(y, POLLARD_MAX_STEPS, pb_m, st, next_salt())
                                small_stack.append(y // gn)
                                small_stack.append(gn)

                while pre_q and st.rho_steps < pre_limit:
                    x = pre_q.pop()
                    budget = pre_limit - st.rho_steps
                    g = pollard_brent(x, budget, pb_m, st, next_salt())
                    if g is None:
                        ecm_composites.append(x)
                        continue
                    # Pollard found a split. Process both halves:
                    # - parts < 10^8 stripped into small prime factors
                    # - prime parts appended directly
                    # - remaining composites >= 10^8 go back to pre-clean while budget lasts, else ECM.
                    for part in (g, x // g):
                        if part <= 1:
                            continue
                        pn = n_type(part)
                        ok2, mt2 = is_prime(pn)
                        st.mr_tests += mt2
                        if ok2:
                            factors.append(int(pn))
                        elif pn < ECM_PRE_CLEAN_LIMIT:
                            handle_small_composite(int(pn))
                        elif st.rho_steps < pre_limit:
                            pre_q.append(pn)
                        else:
                            ecm_composites.append(pn)

                # Any cofactors not yet pre-cleaned when budget ran out go to ECM.
                while pre_q:
                    ecm_composites.append(pre_q.pop())

                # Pure ECM graded ladder (no p-1).
                ecm_stack = list(ecm_composites)
                while ecm_stack:
                    item = ecm_stack.pop()
                    if isinstance(item, tuple):
                        n, pass_base = item
                    else:
                        n, pass_base = item, 0
                    if n == 1:
                        continue
                    ok2, mt2 = is_prime(n)
                    st.mr_tests += mt2
                    if ok2:
                        factors.append(int(n))
                        continue

                    found_g = None
                    if b1_arg > 0 or b2_arg > 0:
                        B1_fix = b1_arg if b1_arg > 0 else 11000
                        B2_fix = b2_arg if b2_arg > 0 else max(25 * B1_fix, B1_fix + 10000)
                        mc_fix = curves_arg if curves_arg > 0 else 80
                        round_idx = pass_base
                        while found_g is None:
                            sig = 11 + round_idx * 1000003
                            round_idx += 1
                            found_g, _stg = ecm_find_factor(n, B1_fix, B2_fix, mc_fix, sig, st, prog, progress)
                    else:
                        pass_idx = pass_base
                        while found_g is None:
                            for (B1, B2, def_mc, s_stride) in ECM_LADDER:
                                mc = def_mc
                                if curves_arg > 0 and curves_arg < mc:
                                    mc = curves_arg
                                sig = 11 + pass_idx * 1000003
                                found_g, _stg = ecm_find_factor(n, B1, B2, mc, sig, st, prog, progress, s_stride)
                                if found_g is not None:
                                    break
                            if found_g is None:
                                pass_idx += 1

                    gn = n_type(found_g)
                    qn = n // gn
                    for child in (gn, qn):
                        if child == 1:
                            continue
                        okc, mtc = is_prime(child)
                        st.mr_tests += mtc
                        if okc:
                            factors.append(int(child))
                        else:
                            # Push child for its own ECM ladder (fresh sigma range via offset).
                            ecm_stack.append((child, pass_base + 37))

        else:  # algo == 'auto'
            auto_pm1_b1 = b1_arg if b1_arg > 0 else (50000 if use_gmp else 15000)
            auto_budget = AUTO_PB_BUDGET_GMP if use_gmp else AUTO_PB_BUDGET_INT
            stack = [rem]
            pm1_runs = 0
            while stack:
                n = stack.pop()
                if n == 1:
                    continue
                ok, mt = is_prime(n)
                st.mr_tests += mt
                if ok:
                    factors.append(int(n))
                    continue

                # Step A: low-cost Pollard p-1 pre-check (B1 = 50000 with gmpy2).
                did_pm1_hit = False
                if pm1_runs < 8 and n >= 100000000000000000000000000:
                    pm1_runs += 1
                    g_pm1 = run_pm1_stage(n, auto_pm1_b1, st, progress, prog)
                    if g_pm1 is not None:
                        st.pm1_hits += 1
                        did_pm1_hit = True
                        gn = n_type(g_pm1)
                        stack.append(gn)
                        stack.append(n // gn)
                if did_pm1_hit:
                    continue

                # Step B: tuned Pollard-Brent with step budget.
                g = pollard_brent(n, auto_budget, pb_m, st, next_salt())
                if g is not None:
                    gn = n_type(g)
                    stack.append(gn)
                    stack.append(n // gn)
                    continue

                # Step C: stubborn composite -> ECM Stage1+2 graded ladder fallback until split.
                found_g = None
                pass_idx = 0
                while found_g is None:
                    for (B1, B2, def_mc, s_stride) in AUTO_ECM_LADDER:
                        mc = def_mc
                        if curves_arg > 0 and curves_arg < mc:
                            mc = curves_arg
                        sig = 11 + pass_idx * 1000003
                        found_g, _stg = ecm_find_factor(n, B1, B2, mc, sig, st, prog, progress, s_stride)
                        if found_g is not None:
                            break
                    if found_g is None:
                        pass_idx += 1
                gn = n_type(found_g)
                stack.append(gn)
                stack.append(n // gn)

    factors.sort()
    stats_dict = {
        "rhoSteps": st.rho_steps,
        "rhoAttempts": st.rho_attempts,
        "gcdCalls": st.gcd_calls,
        "mrTests": st.mr_tests,
        "trialDivisions": st.trial_divisions,
        "pm1Hits": st.pm1_hits,
        "pollardFinds": st.pollard_finds,
        "ecmCurves": st.ecm_curves,
        "ecmStage1Hits": st.ecm_s1_hits,
        "ecmStage2Hits": st.ecm_s2_hits,
        "maxB1Used": st.max_b1_used,
    }
    return factors, stats_dict


def _fail(msg):
    sys.stdout.write('{"ok":false,"error":' + json.dumps(str(msg), ensure_ascii=True) + '}\n')
    sys.exit(1)


def _parse_args(argv):
    opts = {
        "number": None,
        "warmup": "0",
        "algo": "auto",
        "b1": "0",
        "b2": "0",
        "curves": "0",
        "progress": "0",
        "engine": "auto",
    }
    i = 0
    n = len(argv)
    while i < n:
        a = argv[i]
        matched = False
        for key in opts:
            flag = "--" + key
            if a == flag:
                if i + 1 < n and not argv[i + 1].startswith("--"):
                    opts[key] = argv[i + 1]
                    i += 2
                else:
                    opts[key] = ""
                    i += 1
                matched = True
                break
            if a.startswith(flag + "="):
                opts[key] = a[len(flag) + 1:]
                i += 1
                matched = True
                break
        if not matched:
            i += 1
    return opts


def _parse_nonneg_int(s, default=0):
    try:
        v = int(s)
        if v < 0:
            return default
        return v
    except (ValueError, TypeError):
        return default


def _prewarm_tables(algo, use_gmp, b1_arg, b2_arg):
    _ensure_tables()
    b1s = set()
    if algo == "pminus1":
        b1 = b1_arg if b1_arg > 0 else 100000
        b1s.add(b1)
        if b1 > 4000:
            b1s.add(max(2000, b1 // 8))
    elif algo == "ecm":
        if b1_arg > 0 or b2_arg > 0:
            b1s.add(b1_arg if b1_arg > 0 else 11000)
        else:
            for row in ECM_LADDER:
                b1s.add(row[0])
    else:  # auto
        b1s.add(b1_arg if b1_arg > 0 else (50000 if use_gmp else 15000))
        for row in ECM_LADDER:
            b1s.add(row[0])
    for b1 in b1s:
        if b1 > 0:
            get_prime_powers(b1)


def main():
    t_total_start = time.perf_counter_ns()
    perf_counter_ns = time.perf_counter_ns

    try:
        sys.set_int_max_str_digits(0)
    except Exception:
        pass

    opts = _parse_args(sys.argv[1:])
    number_arg = opts["number"]
    if not number_arg or not number_arg.isascii() or not number_arg.isdigit():
        _fail("number must be a non-negative decimal integer")
    norm = number_arg.lstrip("0") or "0"
    if len(norm) > 128:
        _fail("number exceeds 128 digits (must be < 10^128)")
    try:
        n_value = int(norm)
    except ValueError:
        _fail("invalid number")
    if n_value < 2:
        _fail("N must be >= 2")

    warmup = _parse_nonneg_int(opts["warmup"], 0)
    if warmup > 50:
        warmup = 50

    algo = opts["algo"]
    if algo not in ("auto", "pollard", "pminus1", "ecm"):
        _fail("--algo must be one of auto, pollard, pminus1, ecm")

    b1_arg = _parse_nonneg_int(opts["b1"], 0)
    b2_arg = _parse_nonneg_int(opts["b2"], 0)
    curves_arg = _parse_nonneg_int(opts["curves"], 0)
    progress_on = _parse_nonneg_int(opts["progress"], 0) != 0

    engine_arg = opts["engine"]
    if engine_arg not in ("auto", "gmp", "int"):
        engine_arg = "auto"
    use_gmp = (gmpy2 is not None) if engine_arg == "auto" else (engine_arg == "gmp" and gmpy2 is not None)
    _setup_engine(use_gmp)
    use_gmp = _USE_GMP

    if use_gmp:
        engine_str = "python-gmp"
        opt_features = "gmpy2 " + gmpy2.version() + " (" + gmpy2.mp_version() + ") mpz 原生运算 + GMP powmod/gcd/invert C 汇编加速"
        pb_m = PB_M_GMP
    else:
        engine_str = "python-int"
        opt_features = "纯 CPython int 大数运算 + 内置 pow(a,d,n) 模幂 + math.gcd" + ("（gmpy2 不可用回退）" if gmpy2 is None else "（--engine int 指定）")
        pb_m = PB_M_INT

    # Prime sieve & table initialization BEFORE kernel timer (excluded per spec).
    _prewarm_tables(algo, use_gmp, b1_arg, b2_arg)

    # Warmup K iterations over the 8 fixed warmup numbers (outside kernel timer).
    warmup_checksum = 0
    wnums = WARMUP_NUMBERS
    for i in range(warmup):
        ws = wnums[i & 7]
        wfs, _wst = factor_core(ws, algo, use_gmp, b1_arg, b2_arg, curves_arg, False, False)
        for f in wfs:
            warmup_checksum = (warmup_checksum + (f % 65536)) & 0xFFFFFFFF

    # Official timed kernel run.
    t_kernel_start = perf_counter_ns()
    factors, st = factor_core(n_value, algo, use_gmp, b1_arg, b2_arg, curves_arg, progress_on, True)
    t_kernel_end = perf_counter_ns()
    kernel_time_ns = t_kernel_end - t_kernel_start
    if kernel_time_ns < 1:
        kernel_time_ns = 1

    factor_strs = [str(f) for f in factors]
    digits = len(norm)
    bits = n_value.bit_length()

    if algo == "pollard":
        algo_used = "Pollard-Brent (m=" + str(pb_m) + ")"
    elif algo == "pminus1":
        algo_used = "P-1 Stage 1 (B1=" + str(b1_arg if b1_arg > 0 else 100000) + ") + Pollard-Brent"
    elif algo == "ecm":
        algo_used = "ECM S1+S2 (分级阶梯 BSGS)"
    else:
        algo_used = "混合策略 (P-1 → Pollard → ECM)"

    factors_json = "[" + ",".join('"' + s + '"' for s in factor_strs) + "]"
    se = (
        '{"pm1Hits":' + str(st["pm1Hits"]) +
        ',"pollardFinds":' + str(st["pollardFinds"]) +
        ',"ecmCurves":' + str(st["ecmCurves"]) +
        ',"ecmStage1Hits":' + str(st["ecmStage1Hits"]) +
        ',"ecmStage2Hits":' + str(st["ecmStage2Hits"]) +
        ',"maxB1Used":' + str(st["maxB1Used"]) + '}'
    )
    prefix = (
        '{"ok":true,"language":"python","number":"' + norm +
        '","digits":' + str(digits) +
        ',"bits":' + str(bits) +
        ',"factors":' + factors_json +
        ',"factorCount":' + str(len(factors)) +
        ',"kernelTimeNs":' + str(kernel_time_ns) +
        ',"totalTimeNs":'
    )
    suffix = (
        ',"warmup":' + str(warmup) +
        ',"warmupChecksum":' + str(warmup_checksum) +
        ',"rhoSteps":' + str(st["rhoSteps"]) +
        ',"rhoAttempts":' + str(st["rhoAttempts"]) +
        ',"gcdCalls":' + str(st["gcdCalls"]) +
        ',"mrTests":' + str(st["mrTests"]) +
        ',"trialDivisions":' + str(st["trialDivisions"]) +
        ',"engine":"' + engine_str + '"' +
        ',"algo":"' + algo + '"' +
        ',"algoUsed":' + json.dumps(algo_used, ensure_ascii=False) +
        ',"optFeatures":' + json.dumps(opt_features, ensure_ascii=False) +
        ',"statsExtra":' + se + '}'
    )
    t_total_end = perf_counter_ns()
    total_time_ns = t_total_end - t_total_start
    if total_time_ns < kernel_time_ns:
        total_time_ns = kernel_time_ns
    out_line = prefix + str(total_time_ns) + suffix + "\n"
    sys.stdout.write(out_line)


if __name__ == "__main__":
    main()