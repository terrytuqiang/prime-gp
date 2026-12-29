
'use strict';
// v2 cross-language consistency QA (factor sets must be identical & independently verified;
// Pollard step counts are intentionally NOT required to match in v2 best-effort mode).
const { runOnce, killProcessTree } = require('../lib/runner');
const { LANG_ORDER, defaultWarmups } = require('../lib/config');
const { makeRng, randomPrimeDigits, isPrime } = require('../lib/primes');
const { getPublicPresets } = require('../lib/presets');

function makeSession() { return { cancelled: false, children: new Set(), currentKills: new Set() }; }

async function runClean(lang, opts) {
  const s = makeSession();
  const r = await runOnce(lang, opts, s);
  for (const ch of s.children) killProcessTree(ch.pid);
  return r;
}

function buildExactComposite(prefixDigits, totalDigits, seed) {
  const rng = makeRng(BigInt(seed));
  const ps = prefixDigits.map(d => randomPrimeDigits(d, rng));
  const P = ps.reduce((a, b) => a * b, 1n);
  const lo = (10n ** BigInt(totalDigits - 1) + P - 1n) / P;
  const hi = (10n ** BigInt(totalDigits) - 1n) / P;
  let Q = lo + rng.randomBigIntBelow(hi > lo ? hi - lo : 1n);
  if ((Q & 1n) === 0n) Q += 1n;
  while (Q <= hi) { if (isPrime(Q)) break; Q += 2n; }
  return (P * Q).toString();
}

function buildSquare(seed, bits) {
  const rng = makeRng(BigInt(seed));
  let p = rng.nextBits(bits) | (1n << BigInt(bits - 1)) | 1n;
  while (!isPrime(p)) p += 2n;
  return (p * p).toString();
}

(async () => {
  const presetIds = ['d30-easy', 'd50-standard', 'd80-advanced', 'd100-master', 'd100-party', 'd128-easy', 'd128-standard', 'prime100', 'prime128', 'smooth100', 'smooth128'];
  const allP = getPublicPresets();
  const cases = [];
  for (const id of presetIds) {
    const p = allP.find(x => x.id === id);
    if (p) cases.push({ label: p.title, N: p.N });
  }
  for (const n of ['2', '4', '12', '100', '1619', '1621', '1999', '2000', '2003', '9999999967']) {
    cases.push({ label: '边界 ' + n, N: n });
  }
  cases.push({ label: '素因子平方 p^2 #1', N: buildSquare(1111, 32) });
  cases.push({ label: '素因子平方 p^2 #2', N: buildSquare(2222, 36) });
  cases.push({ label: '50位随机多因子', N: buildExactComposite([10, 11], 50, 55555) });
  cases.push({ label: '80位随机多因子', N: buildExactComposite([10, 11, 10], 80, 66666) });
  cases.push({ label: '100位随机多因子', N: buildExactComposite([11, 10, 11, 10], 100, 77777) });

  let passCases = 0, failCases = 0;
  const algo = process.argv[2] || 'auto';

  for (let ci = 0; ci < cases.length; ci++) {
    const c = cases[ci];
    const wMap = defaultWarmups();
    const res = [];
    for (const lang of LANG_ORDER) {
      const r = await runClean(lang, { N: c.N, warmup: wMap[lang], timeoutMs: 120000, algo });
      res.push({ lang, r });
    }
    const okRes = res.filter(x => x.r.ok && x.r.verified);
    const keySet = new Set(okRes.map(x => x.r.factorKey));
    const allOk = okRes.length === LANG_ORDER.length && keySet.size === 1;
    if (allOk) passCases++; else failCases++;
    const stepVals = [...new Set(okRes.map(x => x.r.rhoSteps))];
    console.log((allOk ? '[PASS]' : '[FAIL]') + ' (' + (ci + 1) + '/' + cases.length + ') ' + c.label +
      ' | ok=' + okRes.length + '/6 | factorSets=' + keySet.size +
      ' | rhoSteps=[' + stepVals.map(v => v.toLocaleString()).join(', ') + ']' +
      ' | times(ms) ' + res.map(x => x.lang + '=' + (x.r.ok ? x.r.kernelMs.toFixed(1) : 'ERR')).join(' '));
    if (!allOk) {
      for (const { lang, r } of res) {
        if (!r.ok || !r.verified) console.log('   ', lang, 'ERR:', r.error || r.verifyError);
      }
    }
  }

  // Warmup invariance on factor output (correctness must not depend on warmup count)
  console.log('\n--- Warmup factor invariance spot checks ---');
  const checkNs = [cases[0].N, cases[5].N];
  for (const N of checkNs) {
    for (const lang of LANG_ORDER) {
      const a = await runClean(lang, { N, warmup: 0, timeoutMs: 120000, algo: 'auto' });
      const b = await runClean(lang, { N, warmup: 4, timeoutMs: 120000, algo: 'auto' });
      const same = a.ok && b.ok && a.verified && b.verified && a.factorKey === b.factorKey;
      if (!same) { failCases++; console.log('[FAIL] warmup factor invariance', lang); }
    }
  }

  console.log('\nSUMMARY (algo=' + algo + '): cases passed=' + passCases + ', failed=' + failCases);
  process.exit(failCases ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
