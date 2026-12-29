
'use strict';
const { LANG_ORDER, LANGUAGES, ALGOS } = require('./config');
const { computeStats } = require('./verify');

function algoShortLabel(algo, engine) {
  const a = ALGOS.find(x => x.id === algo);
  const base = a ? a.short : algo;
  if (engine && engine !== 'auto') return base + ' (' + engine + ')';
  return base;
}

function pairLabel(lang, algo, engine) {
  return LANGUAGES[lang].shortName + ' · ' + algoShortLabel(algo, engine);
}

function pairColor(lang, algo, index) {
  const base = LANGUAGES[lang] ? LANGUAGES[lang].color : '#38bdf8';
  return base;
}

function buildAlgoSummary(pairs, runResults, opts) {
  const byPair = {};
  for (const p of pairs) {
    const all = runResults.filter(r => r.pairKey === p.pairKey);
    const good = all.filter(r => r.ok && r.verified);
    const kernels = good.map(r => r.kernelMs).sort((a, b) => a - b);
    const externals = good.map(r => r.externalMs).sort((a, b) => a - b);
    const st = computeStats(kernels);
    const eSt = computeStats(externals);
    const lastGood = good.length ? good[good.length - 1] : null;
    const seList = good.map(r => r.statsExtra || {});
    const sumSe = (k) => seList.reduce((s, o) => s + (Number(o[k]) || 0), 0);
    const medianSe = (k) => {
      const arr = seList.map(o => Number(o[k]) || 0).sort((a, b) => a - b);
      return arr.length ? (arr.length % 2 ? arr[(arr.length - 1) / 2] : (arr[arr.length / 2 - 1] + arr[arr.length / 2]) / 2) : 0;
    };
    byPair[p.pairKey] = Object.assign({}, p, {
      runsTotal: all.length,
      runsOk: good.length,
      timeouts: all.filter(r => r.timedOut).length,
      runsFailed: all.filter(r => !r.ok && !r.timedOut).length,
      kernelMs: st,
      externalMs: eSt,
      selectedMetric: good.length ? st.median : null,
      roundTimes: all.map(r => ({ round: r.round, kernelMs: r.ok && r.verified ? r.kernelMs : null, ok: !!(r.ok && r.verified), timedOut: !!r.timedOut, error: r.error || null })),
      algoUsed: lastGood ? (lastGood.algoUsed || '') : '',
      optFeatures: lastGood ? (lastGood.optFeatures || '') : '',
      engineReported: lastGood ? lastGood.engine : p.engine || null,
      pm1HitsSum: sumSe('pm1Hits'),
      pollardFindsSum: sumSe('pollardFinds'),
      ecmCurvesSum: sumSe('ecmCurves'),
      ecmCurvesMedian: medianSe('ecmCurves'),
      ecmStage1HitsSum: sumSe('ecmStage1Hits'),
      ecmStage2HitsSum: sumSe('ecmStage2Hits'),
      maxB1Used: seList.length ? Math.max.apply(null, seList.map(o => Number(o.maxB1Used) || 0)) : 0,
      rhoStepsMedian: st.median > 0 && lastGood ? lastGood.rhoSteps : 0,
      factors: lastGood ? lastGood.factors : [],
      factorKey: lastGood ? lastGood.factorKey : '',
      factorDigits: lastGood ? lastGood.factorDigits : [],
      lastError: all.length ? (all[all.length - 1].error || null) : null,
      lastProgress: all.length ? (all[all.length - 1].lastProgress || null) : null,
      rank: 0,
      timeRatio: null,
      diffPercent: null,
    });
  }

  const completed = pairs.filter(p => byPair[p.pairKey].runsOk > 0)
    .map(p => ({ key: p.pairKey, m: byPair[p.pairKey].selectedMetric }))
    .sort((a, b) => a.m - b.m);
  const baselineKey = completed.length ? completed[0].key : null;
  const baselineMs = completed.length ? completed[0].m : null;

  completed.forEach((c, idx) => {
    const b = byPair[c.key];
    b.rank = idx + 1;
    b.timeRatio = baselineMs > 0 ? c.m / baselineMs : 1;
    b.diffPercent = baselineMs > 0 ? (c.m / baselineMs - 1) * 100 : 0;
  });

  const entries = pairs.map(p => byPair[p.pairKey]);
  entries.sort((a, b) => {
    if (a.rank === 0 && b.rank === 0) return a.label.localeCompare(b.label, 'zh');
    if (a.rank === 0) return 1;
    if (b.rank === 0) return -1;
    return a.rank - b.rank;
  });

  const factorKeys = new Set(goodKeys(entries).filter(Boolean));
  const insights = generateAlgoInsights(entries, baselineKey, baselineMs, opts, factorKeys);

  return {
    number: opts.number,
    digits: String(opts.number).length,
    bits: BigInt(opts.number).toString(2).length,
    rounds: opts.rounds,
    timeoutMs: opts.timeoutMs,
    baselinePairKey: baselineKey,
    baselineMs,
    metricLabel: '中位核心耗时（仅统计完成的轮次）',
    factorsIdentical: entries.filter(e => e.factorKey).every((e, i, arr) => e.factorKey === arr[0].factorKey),
    anyVerified: entries.some(e => e.runsOk > 0),
    entries,
    byPair,
    referenceFactors: opts.referenceFactors || null,
    referenceFactorDigits: opts.referenceFactors ? opts.referenceFactors.map(s => s.length) : null,
    insights,
    finishedAt: new Date().toISOString(),
    totalWallMs: opts.totalWallMs || null,
  };
}

function goodKeys(entries) { return entries.filter(e => e.runsOk > 0).map(e => e.factorKey); }

function fmtMs(ms) {
  if (ms == null || !Number.isFinite(ms)) return '-';
  if (ms >= 1000) return (ms / 1000).toFixed(2) + ' s';
  if (ms >= 100) return ms.toFixed(1) + ' ms';
  if (ms >= 1) return ms.toFixed(2) + ' ms';
  return ms.toFixed(3) + ' ms';
}

function generateAlgoInsights(entries, baselineKey, baselineMs, opts, factorKeys) {
  const out = [];
  if (baselineKey) {
    const b = entries.find(e => e.pairKey === baselineKey);
    out.push({
      kind: 'champion', icon: '🏆',
      title: '本局冠军：' + b.label,
      text: b.label + '（实际执行 ' + (b.algoUsed || b.algo) + '）以 ' + fmtMs(b.selectedMetric) + ' 率先完成分解并产出正确素因子。耗时倍数以它为 ×1.00 基准。',
    });
    const timeouts = entries.filter(e => e.timeouts > 0);
    if (timeouts.length) {
      const maxT = Math.max.apply(null, timeouts.map(t => t.timeouts));
      out.push({
        kind: 'timeout', icon: '⏱️',
        title: '有 ' + timeouts.length + ' 个组合触发超时（阈值 ' + Math.round(opts.timeoutMs / 1000) + ' 秒）',
        text: timeouts.map(t => t.label + '（超时 ' + t.timeouts + '/' + t.runsTotal + ' 次' + (t.lastProgress && t.lastProgress.curves ? '，中断前已测试约 ' + t.lastProgress.curves + ' 条 ECM 曲线' : '') + '）').join('；') +
          '。超时不计入最快倍数排名，在对比图与曲线图上用超时标记单独展示——这正是算法复杂度差异最直观的体现。',
      });
    }
    if (baselineMs > 0) {
      const slowestCompleted = entries.filter(e => e.runsOk > 0).sort((a, b) => b.selectedMetric - a.selectedMetric)[0];
      if (slowestCompleted && slowestCompleted.pairKey !== baselineKey) {
        out.push({
          kind: 'spread', icon: '⚡',
          title: '完成者之间最大差距达 ' + (slowestCompleted.selectedMetric / baselineMs).toFixed(1) + ' 倍',
          text: '在成功分解的组合中，最慢的是 ' + slowestCompleted.label + '（' + fmtMs(slowestCompleted.selectedMetric) + '，为冠军 ×' + (slowestCompleted.timeRatio).toFixed(2) + '）。不同算法与底层大数库的常数差异在当前因子规模下被充分放大。',
        });
      }
    }
    const p1Hits = entries.filter(e => e.pm1HitsSum > 0);
    if (p1Hits.length) {
      out.push({
        kind: 'pm1', icon: '🎯',
        title: 'Pollard p-1 成功立功：直接抓到 ' + p1Hits.reduce((s, e) => s + e.pm1HitsSum, 0) + ' 次素因子',
        text: p1Hits.map(e => e.label + '（p-1 直接分解 ' + e.pm1HitsSum + ' 个因子，核心耗时 ' + fmtMs(e.selectedMetric) + '）').join('；') +
          '。当素因子 p 满足 p−1 为光滑数（只含小素因子）时，费马小定理 a^(p−1) ≡ 1 (mod p) 让一次模幂加 GCD 就能撕开大合数！',
      });
    }
    const ecmUsers = entries.filter(e => e.ecmCurvesSum > 0);
    if (ecmUsers.length) {
      const bestEcm = ecmUsers.slice().sort((a, b) => (a.ecmCurvesSum / (a.selectedMetric || 1)) - (b.ecmCurvesSum / (b.selectedMetric || 1)));
      out.push({
        kind: 'ecm', icon: '🌀',
        title: 'ECM 椭圆曲线：曲线进度与命中阶段统计',
        text: ecmUsers.map(e => e.label + '：累计测试 ' + Math.round(e.ecmCurvesSum) + ' 条曲线（Stage 1 命中 ' + e.ecmStage1HitsSum + ' 次，Stage 2 BSGS 命中 ' + e.ecmStage2HitsSum + ' 次）').join('；') +
          '。ECM 与 Pollard-ρ 的根本区别在于复杂度只取决于“最小素因子 p 的亚指数函数 L_p[1/2]”，而不是 √p，因此在 18~30 位大素因子区间优势碾压。注：各语言默认的曲线参数起点 σ 序列不同，单条命中的曲线序号具有概率性（例如 Python 可能第 39 条 Stage 2 命中而 C 在第 98 条命中），严谨横向对比建议开启 2~3 轮取中位数。',
      });
    }
    if (opts && opts.referenceFactors) {
      out.push({
        kind: 'verify', icon: factorKeys.size === 1 ? '✅' : '⚠️',
        title: factorKeys.size === 1 ? '所有完成者给出的素因子完全一致' : '完成者之间因子结果出现分歧（需检查）',
        text: '独立后端核验：每个成功运行的因子乘积都精确等于 N 且每个因子都通过独立多基数素性测试；参与者的升序因子列表一致性检查 ' +
          (factorKeys.size === 1 ? '通过。' : '未通过，请查看各运行详情。'),
      });
    }
  }
  return out;
}

module.exports = { buildAlgoSummary, pairLabel, algoShortLabel };
