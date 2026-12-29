
'use strict';
/**
 * Reference algorithms for FactorBench v2 (128-digit, best-effort per language):
 * - Pollard p-1 Stage 1
 * - ECM (Suyama parametrization, Montgomery XZ-only arithmetic, Stage 1 + Stage 2 BSGS)
 * Ported/optimized freely by each language; this file is a verified mathematical blueprint.
 */
const { isPrime } = require('../lib/primes');

function mod(a, n) { const r = a % n; return r >= 0n ? r : r + n; }
function gcd(a, b) {
  a = a < 0n ? -a : a; b = b < 0n ? -b : b;
  while (b !== 0n) { const t = a % b; a = b; b = t; }
  return a;
}
function modInv(a, m) {
  let t = 0n, nt = 1n, r = m, nr = mod(a, m);
  while (nr !== 0n) {
    const q = r / nr;
    let tmp = t - q * nt; t = nt; nt = tmp;
    tmp = r - q * nr; r = nr; nr = tmp;
  }
  if (r !== 1n) return null; // non-invertible -> gcd(r, m) is a factor candidate!
  return t < 0n ? t + m : t;
}

function modPow(base, e, n) {
  if (n === 1n) return 0n;
  let b = mod(base, n), res = 1n;
  while (e > 0n) {
    if (e & 1n) res = (res * b) % n;
    e >>= 1n;
    if (e > 0n) b = (b * b) % n;
  }
  return res;
}

function primePowersUpTo(B1) {
  B1 = Math.floor(B1);
  const sieve = new Uint8Array(B1 + 1);
  const out = [];
  for (let i = 2; i <= B1; i++) {
    if (!sieve[i]) {
      if (i * i <= B1) for (let j = i * i; j <= B1; j += i) sieve[j] = 1;
      let q = BigInt(i);
      const bi = BigInt(i), b1 = BigInt(B1);
      while (q <= b1) { out.push(q); q *= bi; }
    }
  }
  return out;
}

// Pollard p-1 Stage 1: returns nontrivial factor or null
function pollardPm1(N, B1, base = 2n) {
  const pps = primePowersUpTo(B1);
  let a = mod(base, N);
  // Exponentiate in chunks to avoid building giant exponent & allow early gcd
  let prod = 1n;
  for (let i = 0; i < pps.length; i++) {
    a = modPow(a, pps[i], N);
    // q' = a^(q) mod N; check gcd(a-1, N) periodically
    if ((i & 63) === 63 || i === pps.length - 1) {
      const diff = mod(a - 1n, N);
      const g = gcd(diff, N);
      if (g > 1n && g < N) return g;
      if (g === N) return null; // overshot all factors together; caller can lower B1
    }
  }
  return null;
}

// ---- Montgomery curve x-only arithmetic ----
// Reduction-light XZ formulas: only multiplications/squarings need '% n'.
// Additions/subtractions produce values bounded by O(n) (or squares O(n^2) reduced by one '%').
function xDBL(P, a24, n) {
  const X = P[0], Z = P[1];
  const A = X + Z, B = X - Z;
  const AA = (A * A) % n, BB = (B * B) % n;
  const E = AA - BB; // in (-n, n)
  return [mod(AA * BB, n), mod(E * (BB + mod(a24 * E, n)), n)];
}

function xADD(P, Q, D, n) {
  // D has x-coordinate of P - Q (or Q - P, identical x-only)
  const A = P[0] + P[1], B = P[0] - P[1];
  const C = Q[0] + Q[1], Dd = Q[0] - Q[1];
  const DA = mod(Dd * A, n), CB = mod(C * B, n);
  const s = DA + CB, d = DA - CB;
  return [mod(D[1] * mod(s * s, n), n), mod(D[0] * mod(d * d, n), n)];
}

// Combined ladder step: returns ([2k]P, [2k+1]P) from (R0=[k]P, R1=[k+1]P, D=P)
// Canonical Montgomery ladder step preserving invariant R1 - R0 = P:
//   sum = R0 + R1  (differential addition with fixed difference D = P)
//   bit === 1 -> returns [sum, 2*R1]
//   bit === 0 -> returns [2*R0, sum]
// NOTE for BigInt languages: additions (X+Z, X-Z) are NOT reduced mod n before squaring;
// every product/square IS reduced mod n via % n (or .mod(n) after making non-negative).
function ladderStep(R0, R1, D, a24, n, bit) {
  const sum = xADD(R0, R1, D, n);         // sum = R0 + R1
  const dblR0 = xDBL(R0, a24, n);         // dblR0 = 2*R0
  const dblR1 = xDBL(R1, a24, n);         // dblR1 = 2*R1  (MUST double R1 for bit=1!)
  return bit ? [sum, dblR1] : [dblR0, sum];
}

function scalarMulX(k, P, a24, n) {
  if (k <= 0n) return [1n, 0n];
  if (k === 1n) return [P[0], P[1]];
  const bin = k.toString(2);
  const D = [P[0], P[1]];
  let R0 = [P[0], P[1]], R1 = xDBL(P, a24, n);
  for (let i = 1; i < bin.length; i++) {
    const bit = bin.charCodeAt(i) === 49;
    const nxt = ladderStep(R0, R1, D, a24, n, bit);
    R0 = nxt[0]; R1 = nxt[1];
  }
  return R0;
}

function suyamaCurve(sigma, n) {
  const s = BigInt(sigma);
  const u = mod(s * s - 5n, n), v = mod(4n * s, n);
  const u3 = mod(mod(u * u, n) * u, n);
  const v3 = mod(mod(v * v, n) * v, n);
  const vu = mod(v - u, n);
  const vu3 = mod(mod(vu * vu, n) * vu, n);
  const num = mod(vu3 * mod(3n * u + v, n), n);
  const den = mod(16n * u3 * v, n);
  const g = gcd(den, n);
  if (g > 1n && g < n) return { factor: g };
  const inv = modInv(den, n);
  if (inv === null) return {};
  const a24 = mod(num * inv, n);
  return { a24, P: [u3, v3] };
}

// Run ECM on a single composite odd cofactor N (assumed not divisible by small trial primes).
// options: B1, B2, maxCurves, startSigma, onProgress(info)
// Returns { factor, curves, stage } or { factor: null, curves }
function ecmFindFactor(N, options = {}) {
  const B1 = options.B1 || 11000;
  const B2 = options.B2 || Math.max(B1 * 50, 500000);
  const maxCurves = options.maxCurves || 80;
  const pps = primePowersUpTo(B1);
  const m = Math.max(60, Math.round(Math.sqrt(Math.max(1000, B2 - B1))));
  const bX = new Array(m + 1), bZ = new Array(m + 1);
  const tStart = Number(process.hrtime.bigint());
  let curves = 0;

  for (let sigma = (options.startSigma || 11); curves < maxCurves; sigma += 7) {
    curves++;
    const cStart = Number(process.hrtime.bigint());
    let cur;
    try { cur = suyamaCurve(sigma, N); } catch (e) { continue; }
    if (cur.factor) return { factor: cur.factor, curves, stage: 1 };
    if (!cur.a24) continue;
    const a24 = cur.a24;
    let Q = cur.P;

    // Stage 1
    for (let i = 0; i < pps.length; i++) {
      Q = scalarMulX(pps[i], Q, a24, N);
    }
    const g1 = gcd(Q[1], N);
    if (g1 > 1n && g1 < N) return { factor: g1, curves, stage: 1, ms: (Number(process.hrtime.bigint()) - tStart) / 1e6 };
    if (g1 === N) continue;

    // Stage 2 (BSGS) if B2 > B1
    if (B2 > B1) {
      // Baby steps: B_j = [j]Q for j = 1..m using Fibonacci differential chain
      bX[1] = Q[0]; bZ[1] = Q[1];
      if (m >= 2) {
        const B2p = xDBL(Q, a24, N);
        bX[2] = B2p[0]; bZ[2] = B2p[1];
        for (let j = 3; j <= m; j++) {
          // B_j = B_{j-1} + Q, difference B_{j-2} stored in (bX[j-2], bZ[j-2])
          const P0 = [bX[j - 1], bZ[j - 1]], Dprev = [bX[j - 2], bZ[j - 2]];
          const bj = xADD(P0, Q, Dprev, N);
          bX[j] = bj[0]; bZ[j] = bj[1];
        }
      }

      const kStart = Math.max(2, Math.floor(B1 / m));
      const kEnd = Math.ceil(B2 / m);
      const S = scalarMulX(BigInt(m), Q, a24, N);

      const CHUNK = 8;
      // State: at iteration k, (prev2, prev1) = (G_{k-2}, G_{k-1}); next G_k = xADD(G_{k-1}, S, D=G_{k-2})? Verify:
      // G_{k-1} - S = [(k-1)m - m]Q = [(k-2)m]Q = G_{k-2} -> yes difference D = G_{k-2}!
      let prev2 = scalarMulX(BigInt(kStart - 2) * BigInt(m), Q, a24, N);
      let prev1 = scalarMulX(BigInt(kStart - 1) * BigInt(m), Q, a24, N);
      for (let kb = kStart; kb <= kEnd; kb += CHUNK) {
        const ke = Math.min(kEnd, kb + CHUNK - 1);
        let acc = 1n;
        const chunkG = [];
        for (let k = kb; k <= ke; k++) {
          // G_k = G_{k-1} + S with difference G_{k-1} - S = G_{k-2} = prev2
          const gk = xADD(prev1, S, prev2, N);
          prev2 = prev1; prev1 = gk;
          chunkG.push(gk);
          const gx = gk[0], gz = gk[1];
          for (let j = 1; j <= m; j++) {
            acc = (acc * (bX[j] * gz - gx * bZ[j])) % N;
          }
        }
        const g = gcd(acc, N);
        if (g > 1n && g < N) return { factor: g, curves, stage: 2, ms: (Number(process.hrtime.bigint()) - tStart) / 1e6 };
        if (g === N) {
          for (const [gx, gz] of chunkG) {
            for (let j = 1; j <= m; j++) {
              const gg = gcd(mod(bX[j] * gz - gx * bZ[j], N), N);
              if (gg > 1n && gg < N) return { factor: gg, curves, stage: 2, ms: (Number(process.hrtime.bigint()) - tStart) / 1e6 };
            }
          }
        }
      }
    }
    if (options.onProgress) {
      options.onProgress({ curve: curves, maxCurves, stage1Ms: 0, totalMs: (Number(process.hrtime.bigint()) - tStart) / 1e6, lastCurveMs: (Number(process.hrtime.bigint()) - cStart) / 1e6 });
    }
  }
  return { factor: null, curves, ms: (Number(process.hrtime.bigint()) - tStart) / 1e6 };
}

module.exports = {
  mod, gcd, modInv, modPow, primePowersUpTo, pollardPm1,
  xDBL, xADD, scalarMulX, suyamaCurve, ecmFindFactor,
};
