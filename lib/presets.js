
'use strict';
const fs = require('fs');
const path = require('path');
const { makeRng, randomPrimeDigits, isPrime } = require('./primes');

const RAW_PRESETS = JSON.parse(fs.readFileSync(path.join(__dirname, 'presets-data.json'), 'utf8'));
const ALGO_PRESETS = JSON.parse(fs.readFileSync(path.join(__dirname, 'algo-presets.json'), 'utf8'));
const PRIVATE_PRESET_MAP = new Map();
const ALGO_PRESET_MAP = new Map();

const PRESET_ORDER = [
  'd128-easy', 'd128-standard', 'd128-challenge', 'prime128', 'smooth128',
  'd100-master', 'd100-party', 'd80-advanced', 'd50-standard', 'd30-easy', 'prime100', 'smooth100',
];
RAW_PRESETS.sort((a, b) => {
  const ia = PRESET_ORDER.indexOf(a.id), ib = PRESET_ORDER.indexOf(b.id);
  return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
});

const PRESET_DESCR = {
  'd128-easy': '精确 128 位：11~12 位小素因子 + 大素因子，适合第一次体验 128 位全语言对决',
  'd128-standard': '精确 128 位：最小素因子约 12 位，混合最优算法与原生指令正面交锋',
  'd128-challenge': '精确 128 位：最小素因子约 13 位，硬核多因子挑战（建议多跑几轮或调高超时）',
  'prime128': '128 位大素数试金石：24 轮 Miller-Rabin 模幂测试，零 Pollard 迭代',
  'smooth128': '128 位小素因子高次幂连击，纯试除瞬间瓦解',
  'd30-easy': '3 个约 10~11 位素因子相乘，最适合快速热身',
  'd50-standard': '两个 11 位素因子 + 一个大素数因子，兼顾迭代量与可读性',
  'd80-advanced': '两个 12 位素因子 + 大素数余因子，中等规模分解压力',
  'd100-master': '经典百位题：4 个 11~12 位素因子 + 大素数余因子（11+11+11+12+57 位）',
  'd100-party': '百位因子盛宴：多个素因子含重数，因子星图非常丰富',
  'prime100': '100 位大素数：24 轮 Miller-Rabin 全通过，纯模幂吞吐测试',
  'smooth100': '由小素数的高次幂组成，含上百个重复小素因子，考验试除与大数除法',
};

function ceilDiv(a, b) { return (a + b - 1n) / b; }

function groupOfPreset(p) {
  if (p.group && p.group !== 'custom') {
    if (p.id && (p.id.startsWith('d128') || p.id === 'prime128' || p.id === 'smooth128')) return '128';
    return p.group === 'prime' ? 'prime' : 'classic';
  }
  return '128';
}

function groupLabel(g) {
  return { '128': '128 位进阶专区（新）', classic: '经典 30~100 位', prime: '素数与试除试金石' }[g] || g;
}

function getPublicPresets() {
  return RAW_PRESETS.map(p => {
    const fd = (p.factorDigits && p.factorDigits.length) ? p.factorDigits
      : (p.factorDigitsProfile && p.factorDigitsProfile.length) ? p.factorDigitsProfile
      : (p.factors || []).map(s => String(s).length);
    PRIVATE_PRESET_MAP.set(p.id, p);
    const g = groupOfPreset(p);
    return {
      id: p.id,
      title: p.title || p.name || p.id,
      group: g,
      groupLabel: groupLabel(g),
      digits: Number(p.digits) || String(p.N).length,
      bits: BigInt(p.N).toString(2).length,
      N: p.N,
      factorDigitsProfile: fd,
      factorCount: fd.length,
      refRhoSteps: (p.ref && p.ref.rhoSteps) || null,
      desc: PRESET_DESCR[p.id] || p.tagline || p.note || p.desc || '',
      note: p.note || p.tagline || '',
      recommendedTimeoutMs: p.id === 'd128-challenge' ? 120000 : (g === '128' ? 90000 : 60000),
    };
  });
}

function getPublicAlgoPresets() {
  return ALGO_PRESETS.map(p => {
    ALGO_PRESET_MAP.set(p.id, p);
    return {
      id: p.id,
      title: p.title || p.name || p.id,
      tagline: p.tagline || p.desc || '',
      desc: p.tagline || p.desc || '',
      digits: Number(p.digits) || String(p.N).length,
      bits: BigInt(p.N).toString(2).length,
      N: p.N,
      factorDigitsProfile: p.factorDigitsProfile || (p.factors || []).map(s => String(s).length),
      factorCount: (p.factors || []).length,
      showcaseAlgo: p.showcaseAlgo || 'auto',
      recommendTimeoutMs: p.recommendTimeoutMs || 20000,
      expectedRivalNote: p.expectedRivalNote || '',
    };
  });
}

function getPresetExpected(id) {
  const p = PRIVATE_PRESET_MAP.get(id) || RAW_PRESETS.find(x => x.id === id);
  return p ? { factors: (p.factors || []).map(String), rhoSteps: (p.ref && p.ref.rhoSteps) || null } : null;
}

function getAlgoPresetExpected(id) {
  const p = ALGO_PRESET_MAP.get(id) || ALGO_PRESETS.find(x => x.id === id);
  return p ? { factors: (p.factors || []).map(String) } : null;
}

function randomPrimeInRange(lo, hi, rng) {
  const span = hi > lo ? hi - lo : 1n;
  for (let t = 0; t < 4000; t++) {
    let n = lo + rng.randomBigIntBelow(span);
    if ((n & 1n) === 0n) n += 1n;
    for (let k = 0; k < 4000 && n <= hi; k++, n += 2n) {
      if (isPrime(n)) return n;
    }
  }
  throw new Error('在给定区间内未找到素数');
}

function generateCustom(opts) {
  const digits = Math.max(10, Math.min(128, parseInt(opts.digits || 60, 10)));
  const structure = ['smallPlusLarge', 'balanced', 'prime'].includes(opts.structure) ? opts.structure : 'smallPlusLarge';
  const smallFactorDigits = Math.max(4, Math.min(16, parseInt(opts.smallFactorDigits || 10, 10)));
  const seedStr = String(opts.seed != null && opts.seed !== '' ? opts.seed : Date.now());
  let seedBig = 0n;
  for (let i = 0; i < seedStr.length; i++) seedBig = (seedBig * 131n + BigInt(seedStr.charCodeAt(i))) & ((1n << 120n) - 1n);
  const rng = makeRng(seedBig ^ 0x9e3779b97f4a7c15n);

  let N;
  let factorDigits = [];
  if (structure === 'prime') {
    N = randomPrimeDigits(digits, rng);
    factorDigits = [digits];
  } else if (structure === 'smallPlusLarge') {
    const targetPrefixDigits = Math.max(0, digits - Math.max(smallFactorDigits + 6, 18));
    const prefix = [];
    let pDigitsSum = 0;
    while (prefix.length < 12) {
      const remain = targetPrefixDigits - pDigitsSum;
      if (remain < smallFactorDigits) break;
      const d = Math.min(smallFactorDigits, remain);
      prefix.push(randomPrimeDigits(d, rng));
      pDigitsSum += d;
    }
    if (prefix.length === 0) prefix.push(randomPrimeDigits(Math.min(smallFactorDigits, digits - 4), rng));
    const P = prefix.reduce((a, b) => a * b, 1n);
    const qLo = ceilDiv(10n ** BigInt(digits - 1), P);
    const qHi = (10n ** BigInt(digits) - 1n) / P;
    const qLast = randomPrimeInRange(qLo, qHi, rng);
    N = P * qLast;
    factorDigits = [...prefix.map(x => x.toString().length), qLast.toString().length].sort((a, b) => a - b);
  } else {
    const k = Math.max(2, Math.floor(digits / smallFactorDigits));
    const prefix = [];
    for (let i = 0; i < k - 1; i++) prefix.push(randomPrimeDigits(smallFactorDigits, rng));
    const P = prefix.reduce((a, b) => a * b, 1n);
    const qLo = ceilDiv(10n ** BigInt(digits - 1), P);
    const qHi = (10n ** BigInt(digits) - 1n) / P;
    const qLast = randomPrimeInRange(qLo, qHi, rng);
    N = P * qLast;
    factorDigits = [...prefix.map(x => x.toString().length), qLast.toString().length].sort((a, b) => a - b);
  }

  const Nstr = N.toString();
  const minDigitsAll = Math.min(...factorDigits);
  const isSinglePrime = structure === 'prime';
  let difficultyLabel = '简单';
  if (isSinglePrime) difficultyLabel = '纯素数速判';
  else if (minDigitsAll <= 9) difficultyLabel = '轻松';
  else if (minDigitsAll <= 11) difficultyLabel = '标准';
  else if (minDigitsAll <= 12) difficultyLabel = '进阶';
  else if (minDigitsAll <= 14) difficultyLabel = '硬核（建议混合 auto 或 ECM）';
  else difficultyLabel = '极硬核（适合 ECM 赛道，纯 Pollard 极易超时）';

  return {
    id: 'custom-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
    title: (isSinglePrime ? digits + '位 · 随机大素数' : digits + '位 · ' + (structure === 'balanced' ? '均衡多因子' : '定制因子结构')),
    group: structure === 'prime' ? 'prime' : 'custom',
    groupLabel: '自定义生成',
    digits: Number(Nstr.length),
    bits: N.toString(2).length,
    N: Nstr,
    factorDigitsProfile: factorDigits,
    factorCount: factorDigits.length,
    refRhoSteps: null,
    difficultyLabel,
    seed: seedStr,
    structure,
    smallFactorDigits,
    desc: isSinglePrime
      ? '随机生成的 ' + digits + ' 位素数，主要测量 Miller-Rabin 模幂性能'
      : '精确 ' + digits + ' 位合数，构造素因子位数分布为 [' + factorDigits.join(', ') + ']（括号内为位数）',
  };
}

function generateSweepPoints(mode, customXs) {
  const points = [];
  if (mode === 'factorDigits') {
    const xs = Array.isArray(customXs) && customXs.length ? customXs : [6, 7, 8, 9, 10, 11, 12];
    for (const dRaw of xs) {
      const d = Math.max(3, Math.min(20, parseInt(dRaw, 10)));
      const rng = makeRng(0xabc000n + BigInt(d * 977));
      const pSmall = randomPrimeDigits(d, rng);
      const qLo = ceilDiv(10n ** 59n, pSmall);
      const qHi = (10n ** 60n - 1n) / pSmall;
      const qLarge = randomPrimeInRange(qLo, qHi, rng);
      const N = pSmall * qLarge;
      points.push({
        x: d, label: d + '位因子', subLabel: '最小素因子 ' + d + ' 位（N 为 60 位半素数）',
        N: N.toString(), digits: N.toString().length,
        factorDigitsProfile: [d, qLarge.toString().length],
      });
    }
    return points;
  }
  const xs = Array.isArray(customXs) && customXs.length ? customXs : [30, 50, 70, 90, 100, 120, 128];
  for (const dRaw of xs) {
    const D = Math.max(20, Math.min(128, parseInt(dRaw, 10)));
    const rng = makeRng(0xdef000n + BigInt(D * 131));
    const pSmall = randomPrimeDigits(10, rng);
    const qLo = ceilDiv(10n ** BigInt(D - 1), pSmall);
    const qHi = (10n ** BigInt(D) - 1n) / pSmall;
    const qLarge = randomPrimeInRange(qLo, qHi, rng);
    const N = pSmall * qLarge;
    points.push({
      x: D, label: D + '位', subLabel: 'N 共 ' + D + ' 位（最小素因子约 10 位 + 大素因子）',
      N: N.toString(), digits: N.toString().length, factorDigitsProfile: [10, D - 10],
    });
  }
  return points;
}

// Advanced Lab complexity ladder: exact totalDigits semiprimes N = p_d * Q with smallest factor exactly d digits.
function generateLadderPoints(totalDigits, xsRaw, seedBase) {
  const D = Math.max(40, Math.min(128, parseInt(totalDigits || 100, 10) || 100));
  const xs = (Array.isArray(xsRaw) && xsRaw.length ? xsRaw : [10, 12, 14, 16, 18, 20])
    .map(x => Math.max(4, Math.min(Math.floor(D / 2) - 2, parseInt(x, 10) || 10)));
  const uniqueXs = Array.from(new Set(xs)).sort((a, b) => a - b).slice(0, 12);
  const sBase = BigInt(seedBase || 20261229);
  const out = [];
  for (const d of uniqueXs) {
    const rng = makeRng(sBase ^ BigInt(d * 1000003 + D * 97));
    const pSmall = randomPrimeDigits(d, rng);
    const qLo = ceilDiv(10n ** BigInt(D - 1), pSmall);
    const qHi = (10n ** BigInt(D) - 1n) / pSmall;
    const qLarge = randomPrimeInRange(qLo, qHi, rng);
    const N = pSmall * qLarge;
    if (N.toString().length !== D) throw new Error('ladder digit mismatch');
    out.push({
      x: d,
      label: d + ' 位因子',
      subLabel: '最小素因子 ' + d + ' 位（N 精确 ' + D + ' 位半素数）',
      N: N.toString(),
      digits: D,
      factorDigitsProfile: [d, qLarge.toString().length],
    });
  }
  return out;
}

module.exports = {
  getPublicPresets, getPresetExpected, getPublicAlgoPresets, getAlgoPresetExpected,
  generateCustom, generateSweepPoints, generateLadderPoints,
};
