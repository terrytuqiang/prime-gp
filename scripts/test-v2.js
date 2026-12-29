
'use strict';
// FactorBench v2 comprehensive QA suite (128-digit, best-effort per language, no step alignment).
const path = require('path');
const fs = require('fs');
const { runOnce } = require('../lib/runner');
const { verifyFactorization } = require('../lib/verify');
const { getPublicPresets, getPresetExpected, getPublicAlgoPresets, getAlgoPresetExpected } = require('../lib/presets');
const { LANG_ORDER, LANGUAGES, defaultWarmups } = require('../lib/config');

function makeSession() {
  return { cancelled: false, children: new Set(), currentKills: new Set() };
}

async function runTimed(lang, opts) {
  const s = makeSession();
  const r = await runOnce(lang, opts, s);
  // kill leftovers if any
  for (const ch of s.children) {
    try { const { killProcessTree } = require('../lib/runner'); killProcessTree(ch.pid); } catch (_) {}
  }
  return r;
}

function checkBasics(r, N, label) {
  const problems = [];
  if (!r.ok) { problems.push('not ok: ' + (r.error || 'unknown')); return problems; }
  if (!r.verified) { problems.push('not verified: ' + (r.verifyError || '')); }
  if (r.digits !== N.length) problems.push('digits=' + r.digits + ' != ' + N.length);
  if (r.bits !== BigInt(N).toString(2).length) problems.push('bits mismatch');
  for (const k of ['algo', 'algoUsed', 'optFeatures', 'statsExtra']) {
    if (r[k] === undefined || r[k] === null) problems.push('missing field ' + k);
  }
  if (!(Number(r.kernelTimeNs) >= 1)) problems.push('kernelTimeNs < 1');
  return problems;
}

(async () => {
  const defW = defaultWarmups();
  let totalFail = 0;

  console.log('================ [A] 128-bit max boundary & cap ================');
  const max128 = (2n ** 425n).toString(); // exact 128 digits
  console.log('max128 length =', max128.length);
  for (const lang of LANG_ORDER) {
    const r = await runTimed(lang, { N: max128, warmup: 0, timeoutMs: 30000, algo: 'auto' });
    const p = checkBasics(r, max128, lang);
    const ver = verifyFactorization(max128, r.factors || []);
    if ((r.factors || []).length !== 425 && r.ok) p.push('expected 425 factors of 2, got ' + (r.factors ? r.factors.length : -1));
    if (p.length) totalFail++;
    console.log((p.length ? '[FAIL] ' : '[PASS] ') + lang + ' N=2^425 digits=' + max128.length + ' factors=' + (r.factors ? r.factors.length : '-') + ' kernelMs=' + (r.kernelMs || 0).toFixed(1) + (p.length ? ' -> ' + p.join('; ') : ''));
  }

  console.log('\n================ [B] Main 128 & 100 presets with auto (all 6 languages) ================');
  for (const pid of ['d128-easy', 'd128-standard', 'd100-master', 'prime128']) {
    const preset = getPublicPresets().find(x => x.id === pid);
    const expected = getPresetExpected(pid);
    console.log('\n--- Preset ' + pid + ' (' + preset.digits + ' digits) ---');
    const keys = new Set();
    for (const lang of LANG_ORDER) {
      const r = await runTimed(lang, { N: preset.N, warmup: defW[lang] || 0, timeoutMs: 150000, algo: 'auto' });
      const p = checkBasics(r, preset.N, lang);
      if (expected && expected.factors && r.factorKey) {
        if (r.factorKey !== expected.factors.map(String).sort((a,b)=>a.length-b.length||(a<b?-1:a>b?1:0)).join(',') && r.factorKey !== expected.factors.slice().sort((a,b)=>BigInt(a)<BigInt(b)?-1:BigInt(a)>BigInt(b)?1:0).join(',')) {
          p.push('factors differ from reference preset factors');
        }
      }
      if (r.factorKey) keys.add(r.factorKey);
      if (p.length) totalFail++;
      console.log((p.length ? '[FAIL] ' : '[PASS] ') + lang.padEnd(6) + ' kernel=' + (r.kernelMs || 0).toFixed(1).padStart(8) + ' ms ext=' + (r.externalMs || 0).toFixed(1).padStart(8) + ' ms | ' + (r.algoUsed || '') + ' | pm1Hits=' + (r.statsExtra ? r.statsExtra.pm1Hits : '-') + ' ecmCurves=' + (r.statsExtra ? r.statsExtra.ecmCurves : '-') + ' | ' + (r.optFeatures || '').slice(0, 50) + (p.length ? ' -> ' + p.join('; ') : ''));
    }
    if (keys.size !== 1) { totalFail++; console.log('[FAIL] Cross-language factor keys differ at ' + pid + ': count=' + keys.size); }
    else console.log('[PASS] All 6 languages produced IDENTICAL factor sets on ' + pid);
  }

  console.log('\n================ [C] Explicit algorithm modes on d50-standard ================');
  const d50 = getPublicPresets().find(x => x.id === 'd50-standard');
  for (const algo of ['pollard', 'pminus1', 'ecm']) {
    console.log('\n--- --algo ' + algo + ' on d50-standard ---');
    for (const lang of LANG_ORDER) {
      const r = await runTimed(lang, { N: d50.N, warmup: defW[lang] || 0, timeoutMs: 90000, algo });
      const p = checkBasics(r, d50.N, lang);
      if (p.length) totalFail++;
      console.log((p.length ? '[FAIL] ' : '[PASS] ') + lang.padEnd(6) + ' kernel=' + (r.kernelMs || 0).toFixed(1).padStart(8) + ' ms | ' + (r.algoUsed || '') + (p.length ? ' -> ' + p.join('; ') : ''));
    }
  }

  console.log('\n================ [D] Advanced Lab showcase presets ================');
  for (const spec of [
    { id: 'ap-pm1', algo: 'pminus1', timeoutMs: 60000 },
    { id: 'ap-ecm20', algo: 'ecm', timeoutMs: 90000 },
  ]) {
    const ap = getPublicAlgoPresets().find(x => x.id === spec.id);
    const exp = getAlgoPresetExpected(spec.id);
    console.log('\n--- ' + ap.title + ' with --algo ' + spec.algo + ' ---');
    for (const lang of LANG_ORDER) {
      const r = await runTimed(lang, { N: ap.N, warmup: defW[lang] || 0, timeoutMs: spec.timeoutMs, algo: spec.algo, progress: spec.id === 'ap-ecm20' });
      const p = r.timedOut ? ['timedOut'] : checkBasics(r, ap.N, lang);
      const extra = r.statsExtra || {};
      if (spec.id === 'ap-pm1' && r.ok && !(extra.pm1Hits >= 1)) p.push('pm1Hits=' + extra.pm1Hits + ' (expected >= 1)');
      if (spec.id === 'ap-ecm20' && r.ok && !(r.progressLog || []).length) p.push('no FBPROG progress lines received for ECM');
      if (p.length) totalFail++;
      console.log((p.length ? '[WARN/FAIL] ' : '[PASS] ') + lang.padEnd(6) + ' kernel=' + (r.kernelMs || 0).toFixed(1).padStart(8) + ' ms | pm1Hits=' + extra.pm1Hits + ' ecmCurves=' + extra.ecmCurves + ' S1hits=' + extra.ecmStage1Hits + ' S2hits=' + extra.ecmStage2Hits + ' progLines=' + (r.progressLog ? r.progressLog.length : 0) + (p.length ? ' -> ' + p.join('; ') : ''));
    }
  }

  console.log('\n================ SUMMARY: total failed checks = ' + totalFail + ' ================');
  process.exit(totalFail ? 1 : 0);
})().catch(e => { console.error('QA crashed:', e); process.exit(1); });
