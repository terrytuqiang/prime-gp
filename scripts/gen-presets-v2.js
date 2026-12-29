'use strict';
const fs = require('fs');
const path = require('path');
const { makeRng, randomPrimeDigits, isPrime } = require('../lib/primes');

function ceilDiv(a, b) { return (a + b - 1n) / b; }
function randPrimeInRange(lo, hi, rng) {
  let q = lo + rng.randomBigIntBelow(hi - lo);
  if ((q & 1n) === 0n) q += 1n;
  while (!isPrime(q)) q += 2n;
  return q;
}
function sortFactors(f) { return f.map(String).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)); }
function buildExact(totalDigits, smallDigitProfile, seed) {
  const rng = makeRng(BigInt(seed));
  const smalls = smallDigitProfile.map(d => randomPrimeDigits(d, rng));
  let S = 1n;
  for (const p of smalls) S *= p;
  const lo = ceilDiv(10n ** BigInt(totalDigits - 1), S);
  const hi = (10n ** BigInt(totalDigits) - 1n) / S;
  const Q = randPrimeInRange(lo, hi, rng);
  const N = S * Q;
  if (N.toString().length !== totalDigits) throw new Error('digit mismatch ' + N.toString().length + ' != ' + totalDigits);
  const factors = sortFactors([...smalls, Q]);
  return { N: N.toString(), factors, factorDigitsProfile: factors.map(s => s.length) };
}
function difficultyLabel(d) { return { easy: '轻松', standard: '标准', advanced: '进阶', extreme: '硬核' }[d] || d; }
function meta(id, name, tagline, built, seed, difficulty, structure, extra) {
  return Object.assign({
    id, name, tagline, N: built.N, digits: built.N.length, bits: BigInt(built.N).toString(2).length,
    factors: built.factors, factorCount: built.factors.length, factorDigitsProfile: built.factorDigitsProfile,
    structure: structure || 'smallPlusLarge', difficulty, difficultyLabel: difficultyLabel(difficulty),
    ref: { rhoSteps: 0 }, warmup: 0, seed,
  }, extra || {});
}
function buildPrime128(seed) {
  const rng = makeRng(BigInt(seed));
  let p = (10n ** 127n) + rng.randomBigIntBelow(10n ** 128n - 1n - 10n ** 127n);
  if ((p & 1n) === 0n) p += 1n;
  while (!isPrime(p)) p += 2n;
  return p;
}

const presetsPath = path.join(__dirname, '../lib/presets-data.json');
const existing = JSON.parse(fs.readFileSync(presetsPath, 'utf8'));
const newIds = ['d128-easy', 'd128-standard', 'd128-challenge', 'prime128', 'smooth128'];
const keep = existing.filter(p => !newIds.includes(p.id));
const p128 = buildPrime128(128100);
let sN = 1n;
const chosen = [];
const bases = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n];
let bi = 0;
while (sN.toString().length < 128) { const b = bases[bi % bases.length]; bi++; if ((sN * b).toString().length <= 128) { sN *= b; chosen.push(b); } else { if (sN.toString().length < 128) { sN *= 2n; chosen.push(2n); } break; } }
while (sN.toString().length < 128) { sN *= 2n; chosen.push(2n); }
const smoothFactors = sortFactors(chosen);

const newMain = [
  meta('d128-easy', '128位 · 百二八热身', '11~12 位小素因子 + 大素因子，全语言快速完赛', buildExact(128, [11, 11, 12], 128001), 128001, 'easy'),
  meta('d128-standard', '128位 · 百二八标准', '最小素因子约 12 位，混合策略与原生指令正面交锋', buildExact(128, [12, 12, 13], 128002), 128002, 'standard'),
  meta('d128-challenge', '128位 · 百二八硬核', '最小素因子约 13 位，调优 Pollard 与 ECM 各显神通', buildExact(128, [13, 13, 14], 128003), 128003, 'advanced'),
  { id: 'prime128', name: '128位 · 纯素数试金石', tagline: '纯 24 轮 Miller-Rabin 模幂，零 Pollard 迭代', N: p128.toString(), digits: 128, bits: p128.toString(2).length, factors: [p128.toString()], factorCount: 1, factorDigitsProfile: [128], structure: 'prime', difficulty: 'easy', difficultyLabel: '试金石', ref: { rhoSteps: 0 }, warmup: 0, seed: 128100 },
  { id: 'smooth128', name: '128位 · 小因子连击', tagline: '2~19 小素数高次幂，纯试除秒解', N: sN.toString(), digits: sN.toString().length, bits: sN.toString(2).length, factors: smoothFactors, factorCount: smoothFactors.length, factorDigitsProfile: smoothFactors.map(s => s.length), structure: 'smooth', difficulty: 'easy', difficultyLabel: '试金石', ref: { rhoSteps: 0 }, warmup: 0, seed: 128200 },
];
fs.writeFileSync(presetsPath, JSON.stringify([...newMain, ...keep], null, 2), 'utf8');

// Smooth p-1 prime of 22 digits
function makePm1SmoothPrime(digits) {
  const rng = makeRng(555000n);
  const smalls = [];
  for (let i = 2; i <= 3000; i++) { let ok = true; for (let j = 2; j * j <= i; j++) if (i % j === 0) { ok = false; break; } if (ok) smalls.push(BigInt(i)); }
  for (let att = 0; att < 20000; att++) {
    let s = 1n;
    while (s.toString().length < digits - 3) {
      const sp = smalls[Math.floor(Number(rng.randomBigIntBelow(BigInt(180))))];
      s *= sp;
    }
    const lo = 10n ** BigInt(digits - 1), hi = 10n ** BigInt(digits) - 1n;
    for (let k = 0; k < smalls.length; k++) {
      const cs = s * smalls[k];
      if (cs < lo) continue;
      if (cs >= hi) break;
      const p = cs + 1n;
      if (!isPrime(p)) continue;
      let m = p - 1n, maxF = 1n;
      for (const sp of smalls) { while (m % sp === 0n) { m /= sp; if (sp > maxF) maxF = sp; } }
      if (m === 1n) return { p, maxF };
    }
  }
  throw new Error('pm1 smooth prime not found');
}
const pm1 = makePm1SmoothPrime(22);
const rngP = makeRng(555006n);
const pmQlo = ceilDiv(10n ** 99n, pm1.p), pmQhi = (10n ** 100n - 1n) / pm1.p;
const pmQ = randPrimeInRange(pmQlo, pmQhi, rngP);
const pmN = pm1.p * pmQ;
const pmFs = sortFactors([pm1.p, pmQ]);

const apList = [
  { id: 'ap-pm1', name: 'P-1 光滑因子乐园（22 位素因子）', tagline: '最小素因子的 p−1 高度光滑，Pollard p−1 毫秒秒杀', N: pmN.toString(), digits: pmN.toString().length, bits: pmN.toString(2).length, factors: pmFs, factorCount: 2, factorDigitsProfile: pmFs.map(s => s.length), showcaseAlgo: 'pminus1', recommendTimeoutMs: 20000, expectedRivalNote: 'p−1 最大素因子仅 ' + pm1.maxF.toString() + '（远小于默认 B1=100000）' },
  meta('ap-ecm20', 'ECM 突围（20 位大素因子）', '20 位素因子 × 约 80 位素数，Pollard-ρ 绝望、ECM 主场', buildExact(100, [20], 555002), 555002, 'extreme', 'semiprime', { id: 'ap-ecm20', showcaseAlgo: 'ecm', recommendTimeoutMs: 20000, expectedRivalNote: '最小素因子约 20 位，Pollard 期望步数 ~10^10' }),
  meta('ap-ecm22', 'ECM 攻坚（22 位大素因子）', '22 位最小素因子 × 约 88 位素数，考验 ECM Stage 2 与原生模乘', buildExact(110, [22], 555003), 555003, 'extreme', 'semiprime', { id: 'ap-ecm22', showcaseAlgo: 'ecm', recommendTimeoutMs: 30000, expectedRivalNote: '最小素因子约 22 位，需要充足 ECM 曲线预算' }),
  meta('ap-rho', 'Pollard 甜区（12 位多因子）', '最小素因子约 12 位，纯 Pollard-ρ 速度碾压 ECM 建曲开销', buildExact(100, [12, 12, 12], 555004), 555004, 'standard', 'smallPlusLarge', { id: 'ap-rho', showcaseAlgo: 'pollard', recommendTimeoutMs: 20000, expectedRivalNote: '小素因子场景 Pollard-ρ 主场' }),
  meta('ap-128', '128 位混合攻坚（13 位小因子）', '128 位含约 13 位与 14 位素因子 + 约 101 位大素因子', buildExact(128, [13, 14], 555005), 555005, 'advanced', 'smallPlusLarge', { id: 'ap-128', showcaseAlgo: 'auto', recommendTimeoutMs: 30000, expectedRivalNote: '128 位多因子综合对决' }),
];
// fix apMeta-style ids/names overwritten by meta helper
apList[1].name = 'ECM 突围（20 位大素因子）'; apList[1].tagline = '20 位素因子 × 约 80 位素数，Pollard-ρ 绝望、ECM 主场';
apList[2].name = 'ECM 攻坚（22 位大素因子）'; apList[2].tagline = '22 位最小素因子 × 约 88 位素数，考验 ECM Stage 2 与原生模乘';
apList[3].name = 'Pollard 甜区（12 位多因子）'; apList[3].tagline = '最小素因子约 12 位，纯 Pollard-ρ 速度碾压 ECM 建曲开销';
apList[4].name = '128 位混合攻坚（13 位小因子）'; apList[4].tagline = '128 位含约 13 位与 14 位素因子 + 约 101 位大素因子';
fs.writeFileSync(path.join(__dirname, '../lib/algo-presets.json'), JSON.stringify(apList, null, 2), 'utf8');

const wRng = makeRng(77712345n);
const warmups = [];
for (let i = 0; i < 8; i++) {
  const p = randomPrimeDigits(9 + (i % 2), wRng);
  const total = 120 + i;
  const lo = ceilDiv(10n ** BigInt(total - 1), p), hi = (10n ** BigInt(total) - 1n) / p;
  const Q = randPrimeInRange(lo, hi, wRng);
  const N = p * Q;
  if (N.toString().length !== total) throw new Error('warmup digit mismatch');
  warmups.push(N.toString());
}
fs.writeFileSync(path.join(__dirname, '../docs/warmup-numbers-v2.json'), JSON.stringify(warmups, null, 2), 'utf8');
console.log('Main presets:', newMain.length + keep.length);
for (const p of apList) console.log(p.id, 'digits=' + p.digits, 'profile=' + JSON.stringify(p.factorDigitsProfile), p.expectedRivalNote);
console.log('Warmup digit lengths:', warmups.map(w => w.length).join(','));