
'use strict';
const { isPrimeIndependent } = require('./primes');

function verifyFactorization(numberStr, factorsArr) {
  let N;
  try {
    N = BigInt(numberStr);
  } catch (e) {
    return { verified: false, productEqualsN: false, allPrime: false, error: '无效输入 N' };
  }
  if (!Array.isArray(factorsArr) || factorsArr.length === 0) {
    return { verified: false, productEqualsN: false, allPrime: false, error: '因子数组为空' };
  }
  const parsed = [];
  let product = 1n;
  let allPrime = true;
  let nonIntegerFactor = false;
  for (const f of factorsArr) {
    try {
      const s = String(f).trim();
      if (!/^\d+$/.test(s)) { nonIntegerFactor = true; allPrime = false; break; }
      const v = BigInt(s);
      if (v < 2n) allPrime = false;
      else if (!isPrimeIndependent(v)) allPrime = false;
      parsed.push(v);
      product *= v;
      // Defensive guard: stop multiplying absurdly if length mismatches far beyond input (still exact BigInt, fast)
    } catch (e) {
      nonIntegerFactor = true;
      allPrime = false;
    }
  }
  const productEqualsN = !nonIntegerFactor && product === N;
  const sorted = parsed.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map(String);
  const factorDigits = parsed.map(v => v.toString().length).sort((a, b) => a - b);
  const distinctSet = new Set(parsed.map(String));
  return {
    verified: productEqualsN && allPrime,
    productEqualsN,
    allPrime,
    nonIntegerFactor,
    canonicalFactors: sorted,
    factorKey: sorted.join(','),
    factorDigits,
    distinctPrimeCount: distinctSet.size,
    maxFactorDigits: factorDigits.length ? factorDigits[factorDigits.length - 1] : 0,
    minFactorDigits: factorDigits.length ? factorDigits[0] : 0,
  };
}

function computeStats(sortedValues) {
  // sortedValues: numeric ms values, already sorted ascending
  const n = sortedValues.length;
  if (!n) return { median: 0, min: 0, max: 0, mean: 0, stddev: 0, cv: 0, q1: 0, q3: 0 };
  const min = sortedValues[0];
  const max = sortedValues[n - 1];
  const mean = sortedValues.reduce((a, b) => a + b, 0) / n;
  const median = n % 2 === 1 ? sortedValues[(n - 1) / 2] : (sortedValues[n / 2 - 1] + sortedValues[n / 2]) / 2;
  const variance = sortedValues.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / n;
  const stddev = Math.sqrt(variance);
  const quantile = (q) => {
    if (n === 1) return sortedValues[0];
    const pos = (n - 1) * q;
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return sortedValues[lo] + (sortedValues[hi] - sortedValues[lo]) * (pos - lo);
  };
  return { median, min, max, mean, stddev, cv: mean > 0 ? stddev / mean : 0, q1: quantile(0.25), q3: quantile(0.75) };
}

module.exports = { verifyFactorization, computeStats };
