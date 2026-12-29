'use strict';

// Shared exact integer algorithms used by the Node backend for preset generation and independent verification.
function sieveFirst(n) {
  const limit = 2000;
  const isComp = new Uint8Array(limit + 1);
  const out = [];
  for (let i = 2; i <= limit && out.length < n; i++) {
    if (!isComp[i]) {
      out.push(i);
      for (let j = i * i; j <= limit; j += i) isComp[j] = 1;
    }
  }
  return out;
}

const SMALL_PRIMES = sieveFirst(256);
const IS_PRIME_0_2000 = (() => {
  const a = new Uint8Array(2001);
  a.fill(1, 2);
  for (let i = 2; i * i <= 2000; i++) if (a[i]) for (let j = i * i; j <= 2000; j += i) a[j] = 0;
  return a;
})();
const SMALL_PRIME_SET = new Set(SMALL_PRIMES.map(BigInt));
const MR_BASES = [
  2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n, 41n, 43n, 47n, 53n,
  11400714819323198485n, 13787848793156543929n, 10723151780598845931n, 15485907386658061715n,
  11935478331139676353n, 14029467366897019727n, 1609587929392839161n, 18397679294719823053n,
];

function mulMod(a, b, n) { return (a * b) % n; }

function modPow(base, exp, mod) {
  if (exp === 0n) return 1n;
  let hb = exp.toString(2).length - 1;
  let res = base % mod;
  for (let i = hb - 1; i >= 0; i--) {
    res = (res * res) % mod;
    if ((exp >> BigInt(i)) & 1n) res = (res * base) % mod;
  }
  return res;
}

function isPrimeSmallSet(n) {
  return n >= 0n && n <= 2000n && IS_PRIME_0_2000[Number(n)] === 1;
}

// Deterministic 24-base Miller-Rabin (shared base list and control flow across all 6 languages).
function isPrime(n, stats = null) {
  if (n < 2n) return false;
  if (n <= 2000n) return isPrimeSmallSet(n);
  if (n % 2n === 0n) return false;
  const nm1 = n - 1n;
  let d = nm1;
  let s = 0;
  while ((d & 1n) === 0n) { d >>= 1n; s++; }
  for (let bi = 0; bi < MR_BASES.length; bi++) {
    let a = MR_BASES[bi] % n;
    if (a < 2n) continue;
    if (stats) stats.mrTests++;
    let x = modPow(a, d, n);
    if (x === 1n || x === nm1) continue;
    let composite = true;
    for (let j = 0; j < s - 1; j++) {
      x = (x * x) % n;
      if (x === nm1) { composite = false; break; }
    }
    if (composite) return false;
  }
  return true;
}

function gcd(a, b) {
  if (a < 0n) a = -a;
  if (b < 0n) b = -b;
  while (b !== 0n) { const t = a % b; a = b; b = t; }
  return a;
}

const MAX_ATTEMPT_STEPS = 100000000;

function pollardBrent(n, stats) {
  if (n % 2n === 0n) return 2n;
  for (let attempt = 0; attempt < 1000000; attempt++) {
    stats.rhoAttempts++;
    const c = BigInt(attempt + 1);
    let y = BigInt(attempt + 2);
    const m = 128;
    let r = 1, q = 1n, g = 1n;
    let x = 0n, ys = 0n;
    let steps = 0;
    let aborted = false;
    while (g === 1n) {
      x = y;
      for (let i = 0; i < r; i++) {
        y = (y * y + c) % n;
        stats.rhoSteps++;
        if (++steps > MAX_ATTEMPT_STEPS) { aborted = true; break; }
      }
      if (aborted) break;
      let k = 0;
      while (k < r && g === 1n) {
        ys = y;
        const lim = Math.min(m, r - k);
        for (let i = 0; i < lim; i++) {
          y = (y * y + c) % n;
          const diff = x >= y ? x - y : y - x;
          q = (q * diff) % n;
          stats.rhoSteps++;
          if (++steps > MAX_ATTEMPT_STEPS) { aborted = true; break; }
        }
        if (aborted) break;
        g = gcd(q, n);
        stats.gcdCalls++;
        k += m;
      }
      if (aborted) break;
      r *= 2;
    }
    if (aborted) continue;
    if (g === n) {
      do {
        ys = (ys * ys + c) % n;
        stats.rhoSteps++;
        const diff = x >= ys ? x - ys : ys - x;
        g = gcd(diff, n);
        stats.gcdCalls++;
      } while (g <= 1n);
    }
    if (g > 1n && g < n) return g;
  }
  throw new Error("Pollard rho exceeded attempt limit");
}

function factorReference(input) {
  let remaining = typeof input === "bigint" ? input : BigInt(input);
  if (remaining < 2n) throw new Error("N must be >= 2");
  const factors = [];
  const stats = { rhoSteps: 0, rhoAttempts: 0, gcdCalls: 0, mrTests: 0, trialDivisions: 0, smallFactorCount: 0 };
  for (let i = 0; i < SMALL_PRIMES.length; i++) {
    const p = SMALL_PRIMES[i];
    const bp = BigInt(p);
    if (bp * bp > remaining) break;
    stats.trialDivisions++;
    while (remaining % bp === 0n) {
      factors.push(bp);
      remaining /= bp;
    }
    if (remaining === 1n) break;
  }
  function rec(n) {
    if (n === 1n) return;
    if (n % 2n === 0n) { factors.push(2n); rec(n / 2n); return; }
    if (isPrime(n, stats)) { factors.push(n); return; }
    const g = pollardBrent(n, stats);
    rec(g);
    rec(n / g);
  }
  rec(remaining);
  factors.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { factors, ...stats };
}

// Independent probable-prime check with an independent set of bases (used by verifier).
function isPrimeIndependent(n) {
  if (n < 2n) return false;
  for (let i = 0; i < SMALL_PRIMES.length; i++) {
    const p = BigInt(SMALL_PRIMES[i]);
    if (n === p) return true;
    if (n % p === 0n) return false;
    if (p * p > n) return true;
  }
  if (n % 2n === 0n) return false;
  const nm1 = n - 1n;
  let d = nm1, s = 0;
  while ((d & 1n) === 0n) { d >>= 1n; s++; }
  // Different base selection strategy: linear congruential walk across [2, n-2] plus Baillie-style fixed small bases.
  const extra = [
    31n, 37n, 41n, 43n, 47n, 53n, 59n, 61n, 67n, 71n, 73n, 79n,
    32416190071n, 999999999989n, 2305843009213693951n, 618970019642690137449562111n,
    2305843009213693951n * 3n, 1000000000000000000000000000003n,
  ];
  const bases = extra.map(b => (b % (n - 3n)) + 2n);
  for (const a of bases) {
    let x = modPow(a, d, n);
    if (x === 1n || x === nm1) continue;
    let ok = false;
    for (let j = 0; j < s - 1; j++) {
      x = (x * x) % n;
      if (x === nm1) { ok = true; break; }
    }
    if (!ok) return false;
  }
  return true;
}

// Seeded deterministic PRNG (mulberry32 + 64-bit state via BigInt) for reproducible prime/composite generation.
function makeRng(seedBig) {
  let state = seedBig & ((1n << 128n) - 1n);
  return {
    nextBits(bits) {
      // SplitMix64 step
      state = (state + 0x9E3779B97F4A7C15n) & ((1n << 128n) - 1n);
      let z = state & ((1n << 64n) - 1n);
      z = ((z ^ (z >> 30n)) * 0xBF58476D1CE4E5B9n) & ((1n << 64n) - 1n);
      z = ((z ^ (z >> 27n)) * 0x94D049BB133111EBn) & ((1n << 64n) - 1n);
      z = z ^ (z >> 31n);
      return z & ((1n << BigInt(bits)) - 1n);
    },
    randomBigIntBelow(limit) {
      if (limit <= 0n) return 0n;
      const bits = limit.toString(2).length;
      for (;;) {
        let v = 0n;
        let got = 0;
        while (got < bits) { v = (v << 64n) | this.nextBits(64); got += 64; }
        v >>= BigInt(got - bits);
        if (v < limit) return v;
      }
    },
  };
}

function randomPrimeBits(bits, rng) {
  for (;;) {
    let n = rng.nextBits(bits);
    n |= (1n << BigInt(bits - 1));
    n |= 1n;
    while (n.toString(2).length > bits) n -= 2n;
    // Advance by 2 until prime (bounded span per candidate).
    for (let t = 0; t < 20000; t++, n += 2n) {
      if (n.toString(2).length !== bits) break;
      if (isPrime(n)) return n;
    }
  }
}

// Generates a prime whose decimal representation has exactly `digits` digits.
function randomPrimeDigits(digits, rng) {
  const lo = 10n ** BigInt(digits - 1);
  const hi = 10n ** BigInt(digits);
  const span = hi - lo;
  for (;;) {
    let n = lo + rng.randomBigIntBelow(span);
    if ((n & 1n) === 0n) n += 1n;
    while (n < hi) {
      if (isPrime(n)) return n;
      n += 2n;
    }
  }
}

module.exports = {
  SMALL_PRIMES, MR_BASES, modPow, isPrime, isPrimeIndependent, gcd,
  pollardBrent, factorReference, makeRng, randomPrimeDigits, randomPrimeBits,
};