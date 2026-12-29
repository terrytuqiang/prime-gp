'use strict';
const tTotalStart = process.hrtime.bigint();

// Pollard p-1 / ECM defaults per SPEC_V2_128.md; batch size tuned for V8 BigInt on this machine.
const M_POLLARD = 512;
const MAX_ATTEMPT_STEPS_POLLARD = 200000000;
const PRECLEAN_STEPS = 200000;
const AUTO_POLLARD_BUDGET = 600000;
const PM1_CHUNK = 64;
const ECM_B2_RATIO = 25;

const MR_BASES = [
  2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n, 41n, 43n, 47n, 53n,
  11400714819323198485n, 13787848793156543929n, 10723151780598845931n, 15485907386658061715n,
  11935478331139676353n, 14029467366897019727n, 1609587929392839161n, 18397679294719823053n,
];

const WARMUP_NUMBERS = [
  914381237002331794658760647846546071436552608006375270884572915730940509961330182589934103424207315403436091796510065351n,
  9354130107811563378256243044704525521207187593897151924060592765680215965531698260238290553326693459323324887206085470429n,
  53228526142573849605997488554126842099620814965808930111992997196230671489781600661175028062336020813595243742240754706517n,
  969815618173257608310202994259610611780166134336344425877637546535032096280494495153929433364360710226088750900874153732733n,
  6099057013951442281645644182519825640636650677260373779398047934490567918131559833172841383811389743864648657920878928946483n,
  72746978579902699950280538836594839785270376503597793143806559113590530433085732427675953345510375057392598354681363231217893n,
  898975845732900109068401077314477924872948856324699876474439276684736598254140333134119643777025402150800279866139803019074213n,
  4225459176268709596971128949016194687108739561075608169237457602975383564648207058910376227151261212232872661316272694282769801n,
];

const ECM_DEFAULT_LADDER = [
  { B1: 2000, B2: 50000, maxCurves: 25 },
  { B1: 11000, B2: 275000, maxCurves: 80 },
  { B1: 50000, B2: 1250000, maxCurves: 200 },
  { B1: 250000, B2: 6250000, maxCurves: 400 },
];

function gcd(a, b) {
  if (a < 0n) a = -a;
  if (b < 0n) b = -b;
  while (b !== 0n) { const t = a % b; a = b; b = t; }
  return a;
}

function modInv(a, m) {
  a = ((a % m) + m) % m;
  let t = 0n, nt = 1n, r = m, nr = a;
  while (nr !== 0n) {
    const q = r / nr;
    let tmp = t - q * nt; t = nt; nt = tmp;
    tmp = r - q * nr; r = nr; nr = tmp;
  }
  if (r !== 1n) return -1n;
  return t < 0n ? t + m : t;
}

// ---- V8 BigInt Montgomery modular arithmetic (avoids slow BigInt % division) ----
const INV8 = (() => {
  const t = new Int32Array(128);
  for (let i = 1; i < 256; i += 2) {
    for (let x = 1; x < 256; x += 2) if ((i * x) % 256 === 1) { t[i >> 1] = x; break; }
  }
  return t;
})();

// Context for odd modulus n >= 3. R = 2^kb with kb multiple of 64 and R > 4n,
// so mm(a,b) handles inputs in [0, 2n) and always returns in [0, n).
function montContext(n) {
  const nb = n.toString(2).length;
  const kb = Math.ceil((nb + 2) / 64) * 64;
  const kB = BigInt(kb), R = 1n << kB;
  let x = BigInt(INV8[Number(n & 255n) >> 1]);
  for (let bits = 16; bits < kb; bits <<= 1) {
    const mk = (1n << BigInt(bits)) - 1n;
    x = (x * (2n - ((n * x) & mk))) & mk;
  }
  const mask = R - 1n;
  x = (x * (2n - ((n * x) & mask))) & mask;
  const nPrime = R - x;
  const rModN = R % n;
  const r2ModN = (R * R) % n;
  return { n, nPrime, mask, kB, rModN, r2ModN, nm1M: n - rModN };
}

function mm(a, b, n, nPrime, mask, kB) {
  const t = a * b;
  const m = ((t & mask) * nPrime) & mask;
  const s = (t + m * n) >> kB;
  return s >= n ? s - n : s;
}

function buildWin4(d) {
  const s = d.toString(2), L = s.length;
  const nw = (L + 3) >>> 2;
  const out = new Uint8Array(nw);
  const firstLen = L - (nw - 1) * 4;
  let idx = 0, v = 0;
  for (let j = 0; j < firstLen; j++) v = (v << 1) | (s.charCodeAt(idx++) - 48);
  out[0] = v;
  for (let i = 1; i < nw; i++) {
    v = ((s.charCodeAt(idx) - 48) << 3) | ((s.charCodeAt(idx + 1) - 48) << 2) | ((s.charCodeAt(idx + 2) - 48) << 1) | (s.charCodeAt(idx + 3) - 48);
    idx += 4;
    out[i] = v;
  }
  return out;
}

// ---- Precomputed small-prime tables (outside kernel timing) ----
function buildSmallPrimes(limit) {
  const sieve = new Uint8Array(limit + 1);
  sieve.fill(1, 2);
  for (let i = 2; i * i <= limit; i++) {
    if (sieve[i]) for (let j = i * i; j <= limit; j += i) sieve[j] = 0;
  }
  const list = [];
  for (let i = 2; i <= limit; i++) if (sieve[i]) list.push(i);
  return { sieve, list };
}
const SMALL_2000 = buildSmallPrimes(2000).sieve;
const TRIAL_COUNT = 1024;
const TRIAL_PRIMES_BIG = new Array(TRIAL_COUNT);
const TRIAL_PRIME_SQ_BIG = new Array(TRIAL_COUNT);
{
  const tp = buildSmallPrimes(10000).list;
  for (let i = 0; i < TRIAL_COUNT; i++) {
    const bp = BigInt(tp[i]);
    TRIAL_PRIMES_BIG[i] = bp;
    TRIAL_PRIME_SQ_BIG[i] = bp * bp;
  }
}

let PRIME_SIEVE_LIMIT = 1000000;
let PRIMES_CACHE = buildSmallPrimes(PRIME_SIEVE_LIMIT).list;
function ensurePrimesUpTo(b1) {
  if (b1 <= PRIME_SIEVE_LIMIT) return;
  PRIME_SIEVE_LIMIT = Math.ceil(b1) + 1;
  PRIMES_CACHE = buildSmallPrimes(PRIME_SIEVE_LIMIT).list;
}
const PP_CACHE = new Map();
// Maximal prime powers p^e <= B1 (one per prime -> exact lcm(1..B1) factorization).
function getPrimePowers(B1) {
  B1 = Math.floor(B1);
  if (PP_CACHE.has(B1)) return PP_CACHE.get(B1);
  ensurePrimesUpTo(B1);
  const out = [];
  const b1 = BigInt(B1);
  for (let i = 0; i < PRIMES_CACHE.length; i++) {
    const pi = PRIMES_CACHE[i];
    if (pi > B1) break;
    const p = BigInt(pi);
    let q = p;
    while (q <= b1 / p) q *= p;
    out.push(q);
  }
  PP_CACHE.set(B1, out);
  return out;
}
const S1_CACHE = new Map();
function getStage1Scalars(B1) {
  if (S1_CACHE.has(B1)) return S1_CACHE.get(B1);
  const pps = getPrimePowers(B1);
  const scalars = [];
  let E = 1n, bits = 0;
  for (let i = 0; i < pps.length; i++) {
    const q = pps[i];
    const qb = q.toString(2).length;
    if (bits > 0 && bits + qb > 2048) { scalars.push(E); E = q; bits = qb; }
    else { E *= q; bits += qb; }
  }
  if (E > 1n) scalars.push(E);
  S1_CACHE.set(B1, scalars);
  return scalars;
}

// ---- Miller-Rabin (24 fixed bases, Montgomery window-4 powmod) ----
function isPrime(n, stats) {
  if (n < 2n) return false;
  if (n <= 2000n) return SMALL_2000[Number(n)] === 1;
  if ((n & 1n) === 0n) return false;
  const nm1 = n - 1n;
  let d = nm1, s = 0;
  while ((d & 1n) === 0n) { d >>= 1n; s++; }
  const ctx = montContext(n);
  const nPrime = ctx.nPrime, mask = ctx.mask, kB = ctx.kB;
  const oneM = ctx.rModN, nm1M = ctx.nm1M, r2M = ctx.r2ModN;
  const win = buildWin4(d), nw = win.length;
  const t = new Array(16);
  for (let bi = 0; bi < 24; bi++) {
    const a = MR_BASES[bi] % n;
    if (a < 2n) continue;
    stats.mrTests++;
    t[0] = oneM;
    const aM = mm(a, r2M, n, nPrime, mask, kB);
    t[1] = aM;
    for (let i = 2; i < 16; i++) t[i] = mm(t[i - 1], aM, n, nPrime, mask, kB);
    let x = t[win[0]];
    for (let i = 1; i < nw; i++) {
      x = mm(x, x, n, nPrime, mask, kB); x = mm(x, x, n, nPrime, mask, kB);
      x = mm(x, x, n, nPrime, mask, kB); x = mm(x, x, n, nPrime, mask, kB);
      x = mm(x, t[win[i]], n, nPrime, mask, kB);
    }
    if (x === oneM || x === nm1M) continue;
    let ok = false;
    for (let j = 0, jm = s - 1; j < jm; j++) {
      x = mm(x, x, n, nPrime, mask, kB);
      if (x === nm1M) { ok = true; break; }
      if (x === oneM) return false;
    }
    if (!ok) return false;
  }
  return true;
}

// ---- Pollard-Brent rho in Montgomery domain (m=512), scalar locals in block loop ----
// Returns nontrivial factor g (1 < g < n) or 0n if total step budget exhausted / attempts failed.
function pollardBrentMont(n, stats, mBatch, maxTotalSteps, maxAttempts, maxAttemptSteps) {
  if ((n & 1n) === 0n) return 2n;
  const ctx = montContext(n);
  const nPrime = ctx.nPrime, mask = ctx.mask, kB = ctx.kB, r2M = ctx.r2ModN, oneM = ctx.rModN;
  let totalSteps = 0;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    stats.rhoAttempts++;
    const cBig = BigInt(attempt + 1), yBig = BigInt(attempt + 2);
    const cM = mm(cBig, r2M, n, nPrime, mask, kB);
    let y = mm(yBig, r2M, n, nPrime, mask, kB);
    let r = 1, g = 1n, x = 0n, ys = y, q = oneM;
    let steps = 0, lastLim = 0;
    let stopAll = false, stopAttempt = false;
    while (g === 1n) {
      x = y;
      let adv = r;
      const remAtt1 = maxAttemptSteps - steps; if (adv > remAtt1) adv = remAtt1;
      const remTot1 = maxTotalSteps - totalSteps; if (adv > remTot1) adv = remTot1;
      if (adv < 0) adv = 0;
      for (let i = 0; i < adv; i++) {
        const t = y * y;
        const u = ((t & mask) * nPrime) & mask;
        const s = (t + u * n) >> kB;
        y = s >= n ? s - n : s;
        y = y + cM; if (y >= n) y -= n;
      }
      totalSteps += adv; steps += adv;
      if (totalSteps >= maxTotalSteps) { stopAll = true; break; }
      if (steps >= maxAttemptSteps) { stopAttempt = true; break; }
      let k = 0;
      while (k < r && g === 1n) {
        ys = y;
        q = oneM;
        let lim = mBatch < r - k ? mBatch : r - k;
        const remAtt2 = maxAttemptSteps - steps; if (lim > remAtt2) lim = remAtt2;
        const remTot2 = maxTotalSteps - totalSteps; if (lim > remTot2) lim = remTot2;
        if (lim < 0) lim = 0;
        for (let i = 0; i < lim; i++) {
          const t = y * y;
          const u = ((t & mask) * nPrime) & mask;
          const s = (t + u * n) >> kB;
          y = s >= n ? s - n : s;
          y = y + cM; if (y >= n) y -= n;
          const d = x >= y ? x - y : y - x;
          const tq = q * d;
          const uq = ((tq & mask) * nPrime) & mask;
          const sq = (tq + uq * n) >> kB;
          q = sq >= n ? sq - n : sq;
        }
        totalSteps += lim; steps += lim; lastLim = lim;
        if (lim > 0) {
          g = gcd(q, n);
          stats.gcdCalls++;
        }
        k += mBatch;
        if (totalSteps >= maxTotalSteps) { stopAll = true; break; }
        if (steps >= maxAttemptSteps) { stopAttempt = true; break; }
      }
      if (stopAll || stopAttempt) break;
      r <<= 1;
    }
    if (g === n && !stopAll) {
      // Replay diffs from ys of the failing block to locate a factor.
      let cnt = 0;
      const maxRep = lastLim + 2;
      while (g === 1n && cnt < maxRep) {
        const t = ys * ys;
        const u = ((t & mask) * nPrime) & mask;
        const s = (t + u * n) >> kB;
        ys = s >= n ? s - n : s;
        ys = ys + cM; if (ys >= n) ys -= n;
        totalSteps++; cnt++;
        const d = x >= ys ? x - ys : ys - x;
        g = gcd(d, n);
        stats.gcdCalls++;
      }
    }
    if (stopAll) { stats.rhoSteps += totalSteps; return 0n; }
    if (g > 1n && g < n) { stats.rhoSteps += totalSteps; return g; }
    // Otherwise start a fresh attempt with a new polynomial constant.
  }
  stats.rhoSteps += totalSteps;
  return 0n;
}

// Worklist factorization using only Miller-Rabin + Pollard-Brent (for pollard mode and p-1 fallback).
function factorPollardWorklist(initialComposites, outFactors, stats) {
  const queue = initialComposites.slice();
  while (queue.length > 0) {
    const M = queue.pop();
    if (M === 1n) continue;
    if (!isPrime(M, stats)) {
      const g = pollardBrentMont(M, stats, M_POLLARD, 200000000, 1000000, MAX_ATTEMPT_STEPS_POLLARD);
      if (g > 1n && g < M) {
        stats.pollardFinds++;
        queue.push(g, M / g);
        continue;
      }
      // Extremely defensive retry with unlimited attempt budget on composite
      const g2 = pollardBrentMont(M, stats, M_POLLARD, 2000000000, 1000000, MAX_ATTEMPT_STEPS_POLLARD);
      if (g2 > 1n && g2 < M) {
        stats.pollardFinds++;
        queue.push(g2, M / g2);
        continue;
      }
      throw new Error('Pollard-Brent failed to split composite');
    }
    outFactors.push(M);
  }
}

// ---- Pollard p-1 Stage 1 (batched prime powers per exponent, Montgomery modPow) ----
// Returns { factor: BigInt (0 if none, -1n if overshot g===n), b1Used }
function pm1Stage1Pass(n, B1, stats) {
  if (B1 < 2) return { factor: 0n, b1Used: B1 };
  const pps = getPrimePowers(B1);
  if (pps.length === 0) return { factor: 0n, b1Used: B1 };
  const ctx = montContext(n);
  const nPrime = ctx.nPrime, mask = ctx.mask, kB = ctx.kB, oneM = ctx.rModN;
  let aM = mm(2n, ctx.r2ModN, n, nPrime, mask, kB);
  for (let start = 0; start < pps.length; start += PM1_CHUNK) {
    const end = Math.min(pps.length, start + PM1_CHUNK);
    let E = 1n;
    for (let i = start; i < end; i++) E *= pps[i];
    const win = buildWin4(E), nw = win.length;
    const t = new Array(16);
    t[0] = oneM; t[1] = aM;
    for (let i = 2; i < 16; i++) t[i] = mm(t[i - 1], aM, n, nPrime, mask, kB);
    let r = t[win[0]];
    for (let i = 1; i < nw; i++) {
      r = mm(r, r, n, nPrime, mask, kB); r = mm(r, r, n, nPrime, mask, kB);
      r = mm(r, r, n, nPrime, mask, kB); r = mm(r, r, n, nPrime, mask, kB);
      r = mm(r, t[win[i]], n, nPrime, mask, kB);
    }
    aM = r;
    const diff = aM >= oneM ? aM - oneM : oneM - aM;
    const g = gcd(diff, n);
    stats.gcdCalls++;
    if (g > 1n && g < n) return { factor: g, b1Used: B1 };
    if (g === n) return { factor: -1n, b1Used: B1 };
  }
  return { factor: 0n, b1Used: B1 };
}

// ---- ECM Stage 1 + Stage 2 BSGS (Montgomery domain, inline scalar ladder, odd-offset babies) ----
const SM_OUT = [0n, 0n];
function scalarMulMont(k, inX, inZ, a24, ctx) {
  const n = ctx.n, nPrime = ctx.nPrime, mask = ctx.mask, kB = ctx.kB;
  if (k <= 0n) { SM_OUT[0] = ctx.rModN; SM_OUT[1] = 0n; return; }
  if (k === 1n) { SM_OUT[0] = inX; SM_OUT[1] = inZ; return; }
  const bin = k.toString(2), blen = bin.length;
  let r0x = inX, r0z = inZ;
  let r1x, r1z;
  {
    const a = inX + inZ;
    let b = inX - inZ; if (b < 0n) b += n;
    const aa = mm(a, a, n, nPrime, mask, kB), bb = mm(b, b, n, nPrime, mask, kB);
    let e = aa - bb; if (e < 0n) e += n;
    r1x = mm(aa, bb, n, nPrime, mask, kB);
    r1z = mm(e, bb + mm(a24, e, n, nPrime, mask, kB), n, nPrime, mask, kB);
  }
  const dx = inX, dz = inZ;
  for (let i = 1; i < blen; i++) {
    // sum = xADD(R0, R1, D=P); invariant R1 - R0 = P
    const u0 = r0x + r0z;
    let v0 = r0x - r0z; if (v0 < 0n) v0 += n;
    const u1 = r1x + r1z;
    let v1 = r1x - r1z; if (v1 < 0n) v1 += n;
    const da = mm(v1, u0, n, nPrime, mask, kB), cb = mm(u1, v0, n, nPrime, mask, kB);
    const s = da + cb;
    let d = da - cb; if (d < 0n) d += n;
    const sumX = mm(dz, mm(s, s, n, nPrime, mask, kB), n, nPrime, mask, kB);
    const sumZ = mm(dx, mm(d, d, n, nPrime, mask, kB), n, nPrime, mask, kB);
    if (bin.charCodeAt(i) === 49) {
      // bit = 1 -> R0' = sum, R1' = 2*R1
      const bA = r1x + r1z;
      let bB = r1x - r1z; if (bB < 0n) bB += n;
      const aa = mm(bA, bA, n, nPrime, mask, kB), bb = mm(bB, bB, n, nPrime, mask, kB);
      let e = aa - bb; if (e < 0n) e += n;
      const dblX = mm(aa, bb, n, nPrime, mask, kB);
      const dblZ = mm(e, bb + mm(a24, e, n, nPrime, mask, kB), n, nPrime, mask, kB);
      r0x = sumX; r0z = sumZ; r1x = dblX; r1z = dblZ;
    } else {
      // bit = 0 -> R0' = 2*R0, R1' = sum
      const aa = mm(u0, u0, n, nPrime, mask, kB), bb = mm(v0, v0, n, nPrime, mask, kB);
      let e = aa - bb; if (e < 0n) e += n;
      const dblX = mm(aa, bb, n, nPrime, mask, kB);
      const dblZ = mm(e, bb + mm(a24, e, n, nPrime, mask, kB), n, nPrime, mask, kB);
      r0x = dblX; r0z = dblZ; r1x = sumX; r1z = sumZ;
    }
  }
  SM_OUT[0] = r0x; SM_OUT[1] = r0z;
}

function suyamaCurveMont(sigmaNum, ctx, n, stats) {
  const s = BigInt(sigmaNum);
  let u = (s * s - 5n) % n; if (u < 0n) u += n;
  let v = (4n * s) % n;
  const u3 = ((u * u) % n) * u % n;
  const v3 = ((v * v) % n) * v % n;
  const vu = v >= u ? v - u : v + n - u;
  const vu3 = ((vu * vu) % n) * vu % n;
  const num = (vu3 * ((3n * u + v) % n)) % n;
  const den = ((16n * u3) % n) * v % n;
  const g = gcd(den, n);
  stats.gcdCalls++;
  if (g > 1n && g < n) return { factor: g, a24M: 0n, pxM: 0n, pzM: 0n };
  if (g === n) return null;
  const inv = modInv(den, n);
  if (inv === -1n) return null;
  const a24 = (num * inv) % n;
  const r2M = ctx.r2ModN, nPrime = ctx.nPrime, mask = ctx.mask, kB = ctx.kB;
  return {
    factor: 0n,
    a24M: mm(a24, r2M, n, nPrime, mask, kB),
    pxM: mm(u3, r2M, n, nPrime, mask, kB),
    pzM: mm(v3, r2M, n, nPrime, mask, kB),
  };
}

const S2_WS = { m: 0, bX: [], bZ: [], bAffX: [], pref: [], cGx: new Array(16), cGz: new Array(16) };
function ensureS2Ws(bb) {
  if (S2_WS.m < bb) {
    S2_WS.m = bb + 64;
    S2_WS.bX = new Array(S2_WS.m + 1);
    S2_WS.bZ = new Array(S2_WS.m + 1);
    S2_WS.bAffX = new Array(S2_WS.m + 1);
    S2_WS.pref = new Array(S2_WS.m + 1);
  }
}

function ecmOneCurve(n, ctx, B1, B2, BB, sigma, scalars, stats) {
  const nPrime = ctx.nPrime, mask = ctx.mask, kB = ctx.kB;
  const cur = suyamaCurveMont(sigma, ctx, n, stats);
  if (!cur) return { factor: 0n, stage: 0 };
  if (cur.factor !== 0n) return { factor: cur.factor, stage: 1 };
  const a24 = cur.a24M;
  let qx = cur.pxM, qz = cur.pzM;
  for (let i = 0; i < scalars.length; i++) {
    scalarMulMont(scalars[i], qx, qz, a24, ctx);
    qx = SM_OUT[0]; qz = SM_OUT[1];
  }
  const g1 = gcd(qz, n);
  stats.gcdCalls++;
  if (g1 > 1n && g1 < n) return { factor: g1, stage: 1 };
  if (g1 === n || B2 <= B1) return { factor: 0n, stage: 0 };

  // Stage 2 BSGS over odd offsets: primes > B1 are odd, and after multiplying by 2^floor(log2 B1)
  // the B1-smooth part (including 2-adic part) of group order is removed.
  // Baby points [2j-1]Q for j=1..BB; giant points [4*BB*k]Q -> every odd d in range tested once.
  ensureS2Ws(BB);
  const bX = S2_WS.bX, bZ = S2_WS.bZ, bAffX = S2_WS.bAffX, pref = S2_WS.pref;
  let tX, tZ;
  {
    const A0 = qx + qz;
    let B0 = qx - qz; if (B0 < 0n) B0 += n;
    const aa0 = mm(A0, A0, n, nPrime, mask, kB), bb0 = mm(B0, B0, n, nPrime, mask, kB);
    let e0 = aa0 - bb0; if (e0 < 0n) e0 += n;
    tX = mm(aa0, bb0, n, nPrime, mask, kB);
    tZ = mm(e0, bb0 + mm(a24, e0, n, nPrime, mask, kB), n, nPrime, mask, kB);
  }
  const tCx = tX, tCz = tZ;
  let tC = tCx + tCz; if (tC >= n) tC -= n;
  let tDd = tCx - tCz; if (tDd < 0n) tDd += n;
  bX[1] = qx; bZ[1] = qz;
  if (BB >= 2) {
    {
      // B_2 = [3]Q = [1]Q + [2]Q with difference [-1]Q (same x as Q)
      const A = qx + qz;
      let B = qx - qz; if (B < 0n) B += n;
      const da = mm(tDd, A, n, nPrime, mask, kB), cb = mm(tC, B, n, nPrime, mask, kB);
      const s = da + cb;
      let d = da - cb; if (d < 0n) d += n;
      bX[2] = mm(qz, mm(s, s, n, nPrime, mask, kB), n, nPrime, mask, kB);
      bZ[2] = mm(qx, mm(d, d, n, nPrime, mask, kB), n, nPrime, mask, kB);
    }
    for (let j = 3; j <= BB; j++) {
      const pmX = bX[j - 1], pmZ = bZ[j - 1];
      const A = pmX + pmZ;
      let B = pmX - pmZ; if (B < 0n) B += n;
      const da = mm(tDd, A, n, nPrime, mask, kB), cb = mm(tC, B, n, nPrime, mask, kB);
      const s = da + cb;
      let d = da - cb; if (d < 0n) d += n;
      bX[j] = mm(bZ[j - 2], mm(s, s, n, nPrime, mask, kB), n, nPrime, mask, kB);
      bZ[j] = mm(bX[j - 2], mm(d, d, n, nPrime, mask, kB), n, nPrime, mask, kB);
    }
  }
  // Batch inversion of baby Z values -> affine baby x in Montgomery domain
  pref[1] = bZ[1];
  for (let j = 2; j <= BB; j++) pref[j] = (pref[j - 1] * bZ[j]) % n;
  const tot = pref[BB];
  const invTot = modInv(tot, n);
  if (invTot === -1n) {
    const gb = gcd(tot, n);
    stats.gcdCalls++;
    if (gb > 1n && gb < n) return { factor: gb, stage: 2 };
    return { factor: 0n, stage: 0 };
  }
  let inv = invTot;
  const r2M = ctx.r2ModN;
  for (let j = BB; j >= 1; j--) {
    const prevP = j > 1 ? pref[j - 1] : 1n;
    const zInvJ = (inv * prevP) % n;
    const xN = (bX[j] * zInvJ) % n;
    bAffX[j] = mm(xN, r2M, n, nPrime, mask, kB);
    inv = (inv * bZ[j]) % n;
  }

  const stepNum = 4 * BB;
  scalarMulMont(BigInt(stepNum), qx, qz, a24, ctx);
  const sx = SM_OUT[0], sz = SM_OUT[1];
  let sC = sx + sz; if (sC >= n) sC -= n;
  let sDd = sx - sz; if (sDd < 0n) sDd += n;
  const kStart = Math.max(2, Math.floor(B1 / stepNum)), kEnd = Math.ceil(B2 / stepNum);
  if (kEnd < kStart) return { factor: 0n, stage: 0 };
  const stepBig = BigInt(stepNum);
  scalarMulMont(stepBig * BigInt(kStart - 2), qx, qz, a24, ctx);
  let p2x = SM_OUT[0], p2z = SM_OUT[1];
  scalarMulMont(stepBig * BigInt(kStart - 1), qx, qz, a24, ctx);
  let p1x = SM_OUT[0], p1z = SM_OUT[1];
  const CHUNK = 8;
  const cGx = S2_WS.cGx, cGz = S2_WS.cGz;
  const oneM = ctx.rModN;
  for (let kb = kStart; kb <= kEnd; kb += CHUNK) {
    const ke = kEnd < kb + CHUNK - 1 ? kEnd : kb + CHUNK - 1;
    let acc = oneM, cnt = 0;
    for (let k = kb; k <= ke; k++) {
      const A = p1x + p1z;
      let B = p1x - p1z; if (B < 0n) B += n;
      const da = mm(sDd, A, n, nPrime, mask, kB), cb = mm(sC, B, n, nPrime, mask, kB);
      const s = da + cb;
      let d = da - cb; if (d < 0n) d += n;
      const gx = mm(p2z, mm(s, s, n, nPrime, mask, kB), n, nPrime, mask, kB);
      const gz = mm(p2x, mm(d, d, n, nPrime, mask, kB), n, nPrime, mask, kB);
      p2x = p1x; p2z = p1z; p1x = gx; p1z = gz;
      cGx[cnt] = gx; cGz[cnt] = gz; cnt++;
      let a = acc;
      for (let j = 1; j <= BB; j++) {
        const t = mm(bAffX[j], gz, n, nPrime, mask, kB);
        let diff = gx - t; if (diff < 0n) diff += n;
        a = mm(a, diff, n, nPrime, mask, kB);
      }
      acc = a;
    }
    const g = gcd(acc, n);
    stats.gcdCalls++;
    if (g > 1n && g < n) return { factor: g, stage: 2 };
    if (g === n) {
      for (let c = 0; c < cnt; c++) {
        const gx = cGx[c], gz = cGz[c];
        for (let j = 1; j <= BB; j++) {
          const t = mm(bAffX[j], gz, n, nPrime, mask, kB);
          let diff = gx - t; if (diff < 0n) diff += n;
          const gg = gcd(diff, n);
          stats.gcdCalls++;
          if (gg > 1n && gg < n) return { factor: gg, stage: 2 };
        }
      }
    }
  }
  return { factor: 0n, stage: 0 };
}

function emitPm1Progress(enabled, b1, foundFactor) {
  if (!enabled) return;
  const found = foundFactor !== 0n;
  const obj = { method: 'pm1', b1: b1, found: found };
  if (found) obj.factorDigits = foundFactor.toString().length;
  process.stderr.write('FBPROG ' + JSON.stringify(obj) + '\n');
}

function emitEcmProgress(enabled, curves, maxCurves, b1, found, stage, factorDigits) {
  const obj = { method: 'ecm', curves: curves, maxCurves: maxCurves, b1: b1, found: !!found, stage: stage };
  if (found && factorDigits > 0) obj.factorDigits = factorDigits;
  process.stderr.write('FBPROG ' + JSON.stringify(obj) + '\n');
}

function babyCountFor(B1, B2) {
  const span = B2 > B1 ? B2 - B1 : 1000;
  return Math.max(64, Math.round(Math.sqrt(Math.max(1000, span) / 4)));
}

// Run ECM ladder over composite list `initialPending` until every cofactor is prime in `outFactors`.
function ecmLadderFactor(initialPending, outFactors, stats, opts, sigmaState) {
  const overrideFixed = opts.b1 > 0 || opts.b2 > 0;
  let fixedB1 = 0, fixedB2 = 0, fixedCurves = 80;
  if (overrideFixed) {
    fixedB1 = opts.b1 > 0 ? opts.b1 : 11000;
    fixedB2 = opts.b2 > 0 ? opts.b2 : Math.max(fixedB1 * ECM_B2_RATIO, fixedB1 + 10000);
    if (opts.curves > 0) fixedCurves = opts.curves;
    else {
      for (const lv of ECM_DEFAULT_LADDER) if (lv.B1 === fixedB1) { fixedCurves = lv.maxCurves; break; }
    }
  }
  let pending = initialPending.slice();
  let levelIdx = 0;
  let emittedFirstCurve = false;
  let lastProgHr = 0n;
  const progressEnabled = opts.progress === 1;
  while (pending.length > 0) {
    let B1, B2, maxCurves;
    if (overrideFixed) {
      B1 = fixedB1; B2 = fixedB2; maxCurves = fixedCurves;
    } else {
      const lv = ECM_DEFAULT_LADDER[Math.min(levelIdx, ECM_DEFAULT_LADDER.length - 1)];
      B1 = lv.B1; B2 = lv.B2;
      maxCurves = opts.curves > 0 ? opts.curves : lv.maxCurves;
    }
    if (B1 > stats.maxB1Used) stats.maxB1Used = B1;
    const scalars = getStage1Scalars(B1);
    const BB = babyCountFor(B1, B2);
    const nextPending = [];
    for (let mi = 0; mi < pending.length; mi++) {
      const M = pending[mi];
      const ctx = montContext(M);
      let splitDone = false, lastCurvesLocal = 0;
      const capCurves = Math.max(1, maxCurves);
      for (let c = 1; c <= capCurves; c++) {
        const r = ecmOneCurve(M, ctx, B1, B2, BB, sigmaState.s, scalars, stats);
        sigmaState.s += 7;
        if (sigmaState.s > 100000000) sigmaState.s = 11;
        stats.ecmCurves++;
        lastCurvesLocal = c;
        if (progressEnabled) {
          const now = process.hrtime.bigint();
          if (r.factor > 1n && r.factor < M) {
            emitEcmProgress(true, c, capCurves, B1, true, r.stage, r.factor.toString().length);
            lastProgHr = now;
          } else if (!emittedFirstCurve || now - lastProgHr >= 150000000n) {
            emitEcmProgress(true, c, capCurves, B1, false, 1, 0);
            emittedFirstCurve = true;
            lastProgHr = now;
          }
        }
        if (r.factor > 1n && r.factor < M) {
          if (r.factor * 1n > 0n && M % r.factor === 0n) {
            const f = r.factor, q = M / f;
            if (r.stage === 1) stats.ecmStage1Hits++; else if (r.stage === 2) stats.ecmStage2Hits++;
            if (f !== 1n) { if (isPrime(f, stats)) outFactors.push(f); else nextPending.push(f); }
            if (q !== 1n) { if (isPrime(q, stats)) outFactors.push(q); else nextPending.push(q); }
            splitDone = true;
          }
          break;
        }
      }
      if (!splitDone) nextPending.push(M);
      else if (progressEnabled) {
        emitEcmProgress(true, lastCurvesLocal, capCurves, B1, false, 1, 0);
        lastProgHr = process.hrtime.bigint();
      }
    }
    if (progressEnabled) {
      emitEcmProgress(true, maxCurves, maxCurves, B1, false, 1, 0);
      lastProgHr = process.hrtime.bigint();
    }
    pending = nextPending;
    levelIdx++;
  }
}

function trialDiv(N, factors, stats) {
  let rem = N;
  if ((rem & 1n) === 0n) {
    while ((rem & 1n) === 0n) { factors.push(2n); rem >>= 1n; stats.trialDivisions++; }
  }
  for (let i = 1; i < TRIAL_COUNT; i++) {
    if (TRIAL_PRIME_SQ_BIG[i] > rem) break;
    const bp = TRIAL_PRIMES_BIG[i];
    stats.trialDivisions++;
    if (rem % bp === 0n) {
      do {
        factors.push(bp);
        rem /= bp;
      } while (rem % bp === 0n);
    }
    if (rem === 1n) break;
  }
  return rem;
}

function compareBigInt(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Core factorization entry point (called during warmup and formal timed run).
function factorCore(N, stats, opts) {
  const factors = [];
  let rem = trialDiv(N, factors, stats);
  let algoUsed = '';
  if (rem <= 1n) {
    factors.sort(compareBigInt);
    return { factors: factors, algoUsed: defaultAlgoUsed(opts) };
  }

  if (opts.algo === 'pollard') {
    algoUsed = 'Pollard-Brent (m=' + M_POLLARD + ')';
    if (isPrime(rem, stats)) factors.push(rem);
    else factorPollardWorklist([rem], factors, stats);
  } else if (opts.algo === 'pminus1') {
    const B1main = opts.b1 > 0 ? opts.b1 : 100000;
    algoUsed = 'P-1 (B1=' + B1main + ') + Pollard-Brent (m=' + M_POLLARD + ')';
    if (isPrime(rem, stats)) {
      factors.push(rem);
    } else {
      stats.maxB1Used = Math.max(stats.maxB1Used, B1main);
      let r = pm1Stage1Pass(rem, B1main, stats);
      if (r.factor === -1n) {
        // Overshoot fallback: retry once with smaller B1
        const b1Small = Math.max(2, Math.floor(B1main / 10));
        if (b1Small > stats.maxB1Used) stats.maxB1Used = b1Small;
        r = pm1Stage1Pass(rem, b1Small, stats);
      }
      const foundG = r.factor > 1n && r.factor < rem ? r.factor : 0n;
      emitPm1Progress(opts.progress === 1, B1main, foundG);
      const leftovers = [];
      if (foundG !== 0n) {
        stats.pm1Hits++;
        leftovers.push(foundG, rem / foundG);
      } else {
        leftovers.push(rem);
      }
      // MR check pieces and run p-1 only fallback Pollard-Brent on remaining composites
      const comps = [];
      for (let i = 0; i < leftovers.length; i++) {
        const v = leftovers[i];
        if (v <= 1n) continue;
        if (isPrime(v, stats)) factors.push(v); else comps.push(v);
      }
      if (comps.length > 0) factorPollardWorklist(comps, factors, stats);
    }
  } else if (opts.algo === 'ecm') {
    algoUsed = (opts.b1 > 0 || opts.b2 > 0) ? ('ECM S1+S2 (B1=' + (opts.b1 > 0 ? opts.b1 : 11000) + ', B2=' + (opts.b2 > 0 ? opts.b2 : Math.max((opts.b1 > 0 ? opts.b1 : 11000) * 25, 50000)) + ')') : 'ECM S1+S2 (分级阶梯)';
    if (isPrime(rem, stats)) {
      factors.push(rem);
    } else {
      // Ultra-short Pollard pre-clean (max 200k steps, counted in rhoSteps)
      const preQueue = [rem];
      const ecmPending = [];
      let budgetLeft = PRECLEAN_STEPS;
      while (preQueue.length > 0 && budgetLeft > 0) {
        const M = preQueue.shift();
        const r0 = stats.rhoSteps;
        const g = pollardBrentMont(M, stats, M_POLLARD, budgetLeft, 16, budgetLeft);
        budgetLeft -= (stats.rhoSteps - r0);
        if (g > 1n && g < M) {
          stats.pollardFinds++;
          const pieces = [g, M / g];
          for (let pi = 0; pi < 2; pi++) {
            const v = pieces[pi];
            if (v <= 1n) continue;
            if (isPrime(v, stats)) factors.push(v); else preQueue.push(v);
          }
        } else {
          ecmPending.push(M);
        }
      }
      while (preQueue.length > 0) ecmPending.push(preQueue.shift());
      if (ecmPending.length > 0) {
        ecmLadderFactor(ecmPending, factors, stats, opts, { s: 11 });
      }
    }
  } else {
    // auto: trial div + MR -> low-cost p-1 precheck -> tuned Pollard-Brent -> ECM ladder fallback
    if (isPrime(rem, stats)) {
      factors.push(rem);
      algoUsed = 'TrialDiv + Miller-Rabin';
    } else {
      const p1B1 = opts.b1 > 0 ? opts.b1 : 50000;
      const pollardQueue = [];
      if (rem >= 1000000n) {
        stats.maxB1Used = Math.max(stats.maxB1Used, p1B1);
        const r = pm1Stage1Pass(rem, p1B1, stats);
        const g = r.factor > 1n && r.factor < rem ? r.factor : 0n;
        emitPm1Progress(opts.progress === 1, p1B1, g);
        if (g !== 0n) {
          stats.pm1Hits++;
          const pieces = [g, rem / g];
          for (let pi = 0; pi < 2; pi++) {
            const v = pieces[pi];
            if (v <= 1n) continue;
            if (isPrime(v, stats)) factors.push(v); else pollardQueue.push(v);
          }
        } else {
          pollardQueue.push(rem);
        }
      } else {
        pollardQueue.push(rem);
      }
      const stubborn = [];
      while (pollardQueue.length > 0) {
        const M = pollardQueue.shift();
        const g = pollardBrentMont(M, stats, M_POLLARD, AUTO_POLLARD_BUDGET, 100000, MAX_ATTEMPT_STEPS_POLLARD);
        if (g > 1n && g < M) {
          stats.pollardFinds++;
          const pieces = [g, M / g];
          for (let pi = 0; pi < 2; pi++) {
            const v = pieces[pi];
            if (v <= 1n) continue;
            if (isPrime(v, stats)) factors.push(v); else pollardQueue.push(v);
          }
        } else {
          stubborn.push(M);
        }
      }
      if (stubborn.length > 0) {
        algoUsed = '混合策略 (P-1 → Pollard → ECM)';
        const autoEcmOpts = { algo: 'auto', b1: 0, b2: 0, curves: 0, progress: opts.progress };
        ecmLadderFactor(stubborn, factors, stats, autoEcmOpts, { s: 11 });
      } else {
        algoUsed = '混合策略 (P-1 → Pollard)';
      }
    }
  }
  factors.sort(compareBigInt);
  return { factors: factors, algoUsed: algoUsed };
}

function defaultAlgoUsed(opts) {
  if (opts.algo === 'pollard') return 'Pollard-Brent (m=' + M_POLLARD + ')';
  if (opts.algo === 'pminus1') return 'P-1 (B1=' + (opts.b1 > 0 ? opts.b1 : 100000) + ') + Pollard-Brent (m=' + M_POLLARD + ')';
  if (opts.algo === 'ecm') return 'ECM S1+S2 (分级阶梯)';
  return '混合策略 (P-1 → Pollard → ECM)';
}

function makeStats() {
  return {
    rhoSteps: 0, rhoAttempts: 0, gcdCalls: 0, mrTests: 0, trialDivisions: 0,
    pm1Hits: 0, pollardFinds: 0, ecmCurves: 0, ecmStage1Hits: 0, ecmStage2Hits: 0, maxB1Used: 0,
  };
}

function parseArgs(argv) {
  let rawNumber = null;
  let rawWarmup = '0';
  let algo = 'auto';
  let b1 = 0, b2 = 0, curves = 0;
  let progress = 0;
  let algoInvalid = false;
  const nonNegInt = (s) => {
    if (!/^[0-9]+$/.test(s)) return 0;
    const v = Number(s);
    return Number.isFinite(v) ? Math.floor(v) : 0;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--number') rawNumber = (i + 1 < argv.length && argv[i + 1].indexOf('--') !== 0) ? argv[++i] : '';
    else if (a.slice(0, 9) === '--number=') rawNumber = a.slice(9);
    else if (a === '--warmup') rawWarmup = (i + 1 < argv.length && argv[i + 1].indexOf('--') !== 0) ? argv[++i] : '0';
    else if (a.slice(0, 9) === '--warmup=') rawWarmup = a.slice(9);
    else if (a === '--algo') { algo = (i + 1 < argv.length) ? argv[++i] : ''; }
    else if (a.slice(0, 7) === '--algo=') algo = a.slice(7);
    else if (a === '--b1') b1 = nonNegInt((i + 1 < argv.length && argv[i + 1].indexOf('--') !== 0) ? argv[++i] : '0');
    else if (a.slice(0, 5) === '--b1=') b1 = nonNegInt(a.slice(5));
    else if (a === '--b2') b2 = nonNegInt((i + 1 < argv.length && argv[i + 1].indexOf('--') !== 0) ? argv[++i] : '0');
    else if (a.slice(0, 5) === '--b2=') b2 = nonNegInt(a.slice(5));
    else if (a === '--curves') curves = nonNegInt((i + 1 < argv.length && argv[i + 1].indexOf('--') !== 0) ? argv[++i] : '0');
    else if (a.slice(0, 9) === '--curves=') curves = nonNegInt(a.slice(9));
    else if (a === '--progress') progress = (i + 1 < argv.length && argv[i + 1] === '1') ? (i++, 1) : 0;
    else if (a.slice(0, 11) === '--progress=') progress = a.slice(11) === '1' ? 1 : 0;
  }
  if (algo !== 'auto' && algo !== 'pollard' && algo !== 'pminus1' && algo !== 'ecm') {
    algoInvalid = true;
  }
  return { rawNumber: rawNumber, rawWarmup: rawWarmup, algo: algo, algoInvalid: algoInvalid, b1: b1, b2: b2, curves: curves, progress: progress };
}

function fail(msg) {
  process.stdout.write(JSON.stringify({ ok: false, error: msg }) + '\n');
  process.exitCode = 1;
}

function main() {
  const parsed = parseArgs(process.argv.slice(2));
  const rawNumber = parsed.rawNumber;
  if (rawNumber === null || !/^[0-9]+$/.test(rawNumber)) {
    fail('missing or invalid --number (expected decimal integer 2 <= N <= 10^128 - 1)');
    return;
  }
  const normalizedInput = rawNumber.replace(/^0+/, '') || '0';
  if (normalizedInput.length > 128) {
    fail('number must have at most 128 decimal digits (N <= 10^128 - 1)');
    return;
  }
  if (parsed.algoInvalid) {
    fail('invalid --algo (expected auto, pollard, pminus1, or ecm)');
    return;
  }
  const n = BigInt(normalizedInput);
  if (n < 2n) {
    fail('N must be >= 2');
    return;
  }

  let warmup = 0;
  if (parsed.rawWarmup !== null && parsed.rawWarmup !== '') {
    const wn = Number(parsed.rawWarmup);
    if (Number.isFinite(wn)) warmup = Math.trunc(wn);
  }
  if (warmup < 0) warmup = 0;
  if (warmup > 50) warmup = 50;

  const opts = { algo: parsed.algo, b1: parsed.b1, b2: parsed.b2, curves: parsed.curves, progress: parsed.progress };
  let warmChecksum = 0;
  if (warmup > 0) {
    const dummyStats = makeStats();
    const warmOpts = { algo: opts.algo, b1: opts.b1, b2: opts.b2, curves: opts.curves, progress: 0 };
    for (let i = 0; i < warmup; i++) {
      const res = factorCore(WARMUP_NUMBERS[i % 8], dummyStats, warmOpts);
      const fs = res.factors;
      for (let j = 0; j < fs.length; j++) {
        warmChecksum = (warmChecksum + Number(fs[j] % 65536n)) >>> 0;
      }
    }
  }

  const stats = makeStats();
  const tKernelStart = process.hrtime.bigint();
  const coreRes = factorCore(n, stats, opts);
  const tKernelEnd = process.hrtime.bigint();
  let kernelTimeNs = Number(tKernelEnd - tKernelStart);
  if (kernelTimeNs < 1) kernelTimeNs = 1;

  const factors = coreRes.factors;
  const factorCount = factors.length;
  const factorStrings = new Array(factorCount);
  for (let i = 0; i < factorCount; i++) factorStrings[i] = factors[i].toString();
  const numberStr = n.toString();
  const digits = numberStr.length;
  const bits = n.toString(2).length;

  const out = {
    ok: true,
    language: 'js',
    number: numberStr,
    digits: digits,
    bits: bits,
    factors: factorStrings,
    factorCount: factorCount,
    kernelTimeNs: kernelTimeNs,
    totalTimeNs: 0,
    warmup: warmup,
    warmupChecksum: warmChecksum,
    rhoSteps: stats.rhoSteps,
    rhoAttempts: stats.rhoAttempts,
    gcdCalls: stats.gcdCalls,
    mrTests: stats.mrTests,
    trialDivisions: stats.trialDivisions,
    engine: 'v8-jit',
    algo: opts.algo,
    algoUsed: coreRes.algoUsed,
    optFeatures: 'V8 TurboFan JIT + BigInt Montgomery REDC(免取模) + 4位窗口模幂 + 标量内联梯子ECM(奇偏移BSGS) + 分块素数幂p-1',
    statsExtra: {
      pm1Hits: stats.pm1Hits,
      pollardFinds: stats.pollardFinds,
      ecmCurves: stats.ecmCurves,
      ecmStage1Hits: stats.ecmStage1Hits,
      ecmStage2Hits: stats.ecmStage2Hits,
      maxB1Used: stats.maxB1Used,
    },
  };
  const tTotalEnd = process.hrtime.bigint();
  let totalTimeNs = Number(tTotalEnd - tTotalStart);
  if (totalTimeNs < kernelTimeNs) totalTimeNs = kernelTimeNs;
  out.totalTimeNs = totalTimeNs;
  process.stdout.write(JSON.stringify(out) + '\n');
}

main();
