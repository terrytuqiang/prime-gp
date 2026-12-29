
'use strict';
const { LANG_ORDER, LANGUAGES } = require('./config');
const { computeStats } = require('./verify');

function fmtMs(ms) {
  if (!Number.isFinite(ms)) return '-';
  if (ms >= 1000) return (ms / 1000).toFixed(2) + ' s';
  if (ms >= 100) return ms.toFixed(1) + ' ms';
  if (ms >= 1) return ms.toFixed(2) + ' ms';
  return ms.toFixed(3) + ' ms';
}

function fmtInt(n) {
  try { return Math.round(n).toLocaleString('en-US'); } catch (_) { return String(n); }
}

function buildSummary(sessionOpts, runResults, sessionMeta) {
  const perLang = {};
  const selected = sessionOpts.langs.slice();

  for (const id of selected) {
    const all = runResults.filter(r => r.lang === id);
    const good = all.filter(r => r.ok && r.verified);
    const kernels = good.map(r => r.kernelMs).sort((a, b) => a - b);
    const st = computeStats(kernels);
    const totals = good.map(r => r.totalMs).sort((a, b) => a - b);
    const externals = good.map(r => r.externalMs).sort((a, b) => a - b);
    const tStats = computeStats(totals);
    const eStats = computeStats(externals);
    const lastGood = good.length ? good[good.length - 1] : (all.length ? all[all.length - 1] : null);
    perLang[id] = {
      lang: id,
      runsTotal: all.length,
      runsOk: good.length,
      runsFailed: all.length - good.length,
      timeouts: all.filter(r => r.timedOut).length,
      kernelMs: st,
      totalMs: tStats,
      externalMs: eStats,
      roundTimes: all.map(r => ({
        round: r.round,
        kernelMs: r.ok && r.verified ? r.kernelMs : null,
        externalMs: r.externalMs || null,
        ok: !!(r.ok && r.verified),
        timedOut: !!r.timedOut,
        error: r.error || (r.ok && !r.verified ? r.verifyError : null),
        algoUsed: r.algoUsed || '',
      })),
      kernelSeries: good.map(r => r.kernelMs),
      sample: lastGood,
      rhoStepsMedian: lastGood ? (lastGood.rhoSteps || 0) : 0,
      nsPerRhoStep: st.median > 0 && lastGood && lastGood.rhoSteps > 0 ? (st.median * 1e6) / lastGood.rhoSteps : 0,
      stepsPerSecMillion: st.median > 0 && lastGood && lastGood.rhoSteps > 0 ? lastGood.rhoSteps / (st.median / 1000) / 1e6 : 0,
      startupGapMs: Math.max(0, eStats.median - tStats.median),
      factors: lastGood && lastGood.factors ? lastGood.factors : [],
      factorDigits: lastGood && lastGood.factorDigits ? lastGood.factorDigits : [],
      distinctPrimeCount: lastGood ? lastGood.distinctPrimeCount || 0 : 0,
      factorKey: lastGood && lastGood.factorKey ? lastGood.factorKey : '',
      algoUsed: lastGood && lastGood.algoUsed ? lastGood.algoUsed : '',
      optFeatures: lastGood && lastGood.optFeatures ? lastGood.optFeatures : '',
      engineReported: lastGood ? lastGood.engine : null,
      statsExtra: lastGood && lastGood.statsExtra ? lastGood.statsExtra : {},
      ecmCurvesTotal: good.reduce((s, r) => s + ((r.statsExtra && r.statsExtra.ecmCurves) || 0), 0),
      pm1HitsTotal: good.reduce((s, r) => s + ((r.statsExtra && r.statsExtra.pm1Hits) || 0), 0),
    };
  }

  const metricKey = sessionOpts.baselineMetric || 'median';
  const metricOf = (st) => metricKey === 'min' ? st.min : metricKey === 'mean' ? st.mean : st.median;

  const ranked = selected.filter(id => perLang[id].runsOk > 0).map(id => ({
    id, m: metricOf(perLang[id].kernelMs),
  })).sort((a, b) => a.m - b.m);

  const baselineId = ranked.length ? ranked[0].id : null;
  const baselineVal = ranked.length ? ranked[0].m : 0;

  const entries = selected.map(id => {
    const p = perLang[id];
    const myMetric = metricOf(p.kernelMs);
    p.selectedMetric = p.runsOk > 0 ? myMetric : null;
    p.rank = 0;
    p.timeRatio = null;
    p.speedPercent = null;
    p.diffMs = null;
    p.diffPercent = null;
    return p;
  });

  ranked.forEach((r, idx) => {
    const p = perLang[r.id];
    p.rank = idx + 1;
    p.timeRatio = baselineVal > 0 ? r.m / baselineVal : 1;
    p.speedPercent = r.m > 0 ? (baselineVal / r.m) * 100 : 100;
    p.diffMs = r.m - baselineVal;
    p.diffPercent = baselineVal > 0 ? ((r.m - baselineVal) / baselineVal) * 100 : 0;
  });
  entries.sort((a, b) => {
    if (a.rank === 0 && b.rank === 0) return LANG_ORDER.indexOf(a.lang) - LANG_ORDER.indexOf(b.lang);
    if (a.rank === 0) return 1;
    if (b.rank === 0) return -1;
    return a.rank - b.rank;
  });

  const goodIds = ranked.map(r => r.id);
  const factorKeys = goodIds.map(id => perLang[id].factorKey).filter(Boolean);
  const factorsIdentical = factorKeys.length > 1 ? factorKeys.every(k => k === factorKeys[0]) : factorKeys.length === 1;
  const rhoSet = new Set(goodIds.map(id => perLang[id].rhoStepsMedian).filter(v => v > 0));
  const rhoStepsIdentical = goodIds.length > 1 ? (rhoSet.size <= 1) : goodIds.length === 1;

  const insights = generateInsights(entries, goodIds, {
    baselineId, baselineVal, baselineMetric: metricKey,
    factorsIdentical, rhoStepsIdentical, sessionMeta, sessionOpts, perLang,
  });

  return {
    sessionId: sessionMeta.id,
    number: sessionMeta.number,
    digits: String(sessionMeta.number).length,
    bits: BigInt(sessionMeta.number).toString(2).length,
    mode: sessionOpts.mode,
    algo: sessionOpts.algo || 'auto',
    rounds: sessionOpts.rounds,
    baselineMetric: metricKey,
    baselineLang: baselineId,
    baselineMs: baselineVal,
    metricLabel: metricKey === 'min' ? '最快单次耗时' : metricKey === 'mean' ? '平均耗时' : '中位耗时',
    factorsIdentical,
    allVerified: selected.every(id => perLang[id].runsFailed === 0) && goodIds.length === selected.length,
    anyVerified: goodIds.length > 0,
    verificationSummary: {
      langsVerified: selected.filter(id => perLang[id].runsOk > 0 && perLang[id].runsFailed === 0).length,
      langsSelected: selected.length,
      allRunsVerified: selected.every(id => perLang[id].runsFailed === 0) && goodIds.length === selected.length,
    },
    rhoStepsIdentical,
    stepAlignmentRequired: false,
    rhoStepsValue: rhoSet.size === 1 ? [...rhoSet][0] : null,
    podium: entries.filter(e => e.rank > 0 && e.rank <= 3).map(e => e.lang),
    entries,
    perLang,
    insights,
    finishedAt: new Date().toISOString(),
    totalWallMs: Date.now() - sessionMeta.startedAtMs,
  };
}

function generateInsights(entries, goodIds, ctx) {
  const out = [];
  const byId = ctx.perLang;
  if (ctx.baselineId && goodIds.length > 0) {
    const b = byId[ctx.baselineId];
    const bName = LANGUAGES[ctx.baselineId].name;
    if (goodIds.length >= 2) {
      const secondId = goodIds[1];
      const s = byId[secondId];
      out.push({
        kind: 'champion', icon: '👑',
        title: '速度之王：' + bName + (b.algoUsed ? '（' + b.algoUsed + '）' : ''),
        text: bName + ' 以核心耗时 ' + fmtMs(b.selectedMetric) + '（' + ctx.sessionOpts.baselineMetric + ' 口径）夺冠，领先第二名 ' + LANGUAGES[secondId].name +
          '（' + fmtMs(s.selectedMetric) + '）约 ' + (100 - (b.selectedMetric / s.selectedMetric) * 100).toFixed(1) + '%。本模式鼓励各语言发挥自身最优算法与硬件指令优势，不再要求步数相同。',
      });
    } else {
      out.push({ kind: 'champion', icon: '🏁', title: bName + ' 测试完成', text: '核心耗时 ' + fmtMs(b.selectedMetric) + '，外部进程端到端耗时 ' + fmtMs(b.externalMs.median) + '。' });
    }
  }

  if (goodIds.length >= 1) {
    // Showcase algorithm & hardware diversity per language
    const algoParts = goodIds.slice(0, 6).map(id => LANGUAGES[id].shortName + '：' + (byId[id].algoUsed || ctx.sessionOpts.algo || 'auto'));
    out.push({
      kind: 'algoMix', icon: '🧠',
      title: '最优策略自主分流（各语言独立选型）',
      text: algoParts.join('；') + '。每条赛道都在试除与 Miller-Rabin 之后，根据当前因子大小在 p-1、调优 Pollard-Brent 和 ECM 之间动态切换，实现“小因子用快速迭代，大素因子用亚指数算法”的最优组合。',
    });

    const py = byId.python;
    if (py && py.selectedMetric != null && py.engineReported === 'python-gmp') {
      out.push({
        kind: 'gmp', icon: '🐍',
        title: 'Python 已装上 GMP 涡轮：gmpy2 让大数运算在 C 汇编层完成',
        text: '本次 Python 核心耗时 ' + fmtMs(py.selectedMetric) + '（引擎 ' + py.engineReported + '）。通过项目内置虚拟环境中的 gmpy2 扩展，mpz 乘法、取余、gcd 和模幂直接调用 GNU GMP 的手写汇编实现，Python 只负责任务编排与算法控制，大数算术不再逐字节码解释执行！',
      });
    }

    const jitIds = goodIds.filter(id => LANGUAGES[id].engineClass === 'JIT');
    if (jitIds.length) {
      const parts = jitIds.map(id => LANGUAGES[id].name + '（内部总耗时 ' + fmtMs(byId[id].totalMs.median) + '，外部端到端 ' + fmtMs(byId[id].externalMs.median) + '）');
      out.push({
        kind: 'jit', icon: '⚙️',
        title: '核心耗时 ≠ 端到端耗时：JIT 运行时冷启动与预热',
        text: parts.join('；') + '。JIT 语言在预热（warmup）阶段用 8 组 120+ 位固定大数充分触发 C2/TurboFan 编译热点函数，正式计时仅统计核心分解段；但外部观察到的进程启动与运行时加载成本依然存在。',
      });
    }

    if (ctx.sessionMeta && ctx.sessionMeta.number && Number(byId[goodIds[0]].rhoStepsMedian) === 0 && byId[goodIds[0]].ecmCurvesTotal === 0 && byId[goodIds[0]].pm1HitsTotal === 0) {
      out.push({
        kind: 'modpow', icon: '🧮',
        title: '纯素数 / 试除赛道：零 Pollard 搜索',
        text: '本题没有进入 Pollard 搜索，主要成本是小素数试除与 Miller-Rabin 模幂（底层使用原生 Montgomery 幂、HotSpot modPow 或 GMP powmod）。这类题考验纯模幂吞吐与大数位宽处理能力。',
      });
    }

    if (goodIds.length > 1 && ctx.factorsIdentical) {
      out.push({
        kind: 'verify', icon: '✅',
        title: '不同算法路径，殊途同归',
        text: '尽管各语言采用了不同批大小、不同算法组合与不同底层算术引擎，它们给出的升序素因子列表逐项一致，且每个因子均通过后端独立的素性测试、乘积精确等于原始大数 N。',
      });
    } else if (goodIds.length > 1) {
      out.push({
        kind: 'warn', icon: '⚠️',
        title: '注意：部分语言因子结果存在差异',
        text: '请查看各语言详情或失败信息，排查是否存在超时、算术溢出或素性判定偏差。',
      });
    }

    const ecmUsed = goodIds.filter(id => byId[id].ecmCurvesTotal > 0);
    if (ecmUsed.length) {
      out.push({
        kind: 'ecmUsed', icon: '🌀',
        title: 'ECM 椭圆曲线在实战中自动接管',
        text: ecmUsed.map(id => LANGUAGES[id].name + '（累计跑了 ' + fmtInt(byId[id].ecmCurvesTotal) + ' 条曲线）').join('、') +
          '在本局对较顽固的合数余因子启用了 ECM 分级阶梯。ECM 的复杂度取决于最小素因子的亚指数函数而非 √p，因此因子越大越能体现优势。',
      });
    }
  }
  return out;
}

module.exports = { buildSummary, fmtMs };
