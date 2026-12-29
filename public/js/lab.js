
'use strict';
window.PRIME = window.PRIME || {};

(function (P) {
  var S = P.state;
  var L = {
    activeTab: 'battle',
    battleDim: 'single',
    battleLangsMulti: { c: true, python: true },
    battleAlgos: { pollard: true, pminus1: true, ecm: true, auto: true },
    battlePairs: [],
    battleLive: {},
    battleResultsByKey: {},
    battleAbort: null,
    battleRunning: false,
    battleSummary: null,
    ladderLangs: { c: true },
    ladderAlgos: { pollard: true, ecm: true },
    ladderPairs: [],
    ladderXs: [],
    ladderMatrix: {},
    ladderPointsMeta: {},
    ladderTimeoutMs: 10000,
    ladderAbort: null,
    ladderRunning: false,
    ladderSummary: null,
    charts: {},
  };
  P.lab = L;

  var ALGO_COLORS = {
    pollard: '#38bdf8',
    pminus1: '#f59e0b',
    ecm: '#a78bfa',
    auto: '#34d399',
  };
  var ALGO_SHORT = { pollard: 'Pollard-ρ', pminus1: 'P-1', ecm: 'ECM', auto: 'auto 混合' };
  var LINE_PALETTE = ['#38bdf8', '#f43f5e', '#34d399', '#a78bfa', '#f59e0b', '#22d3ee', '#fb923c', '#e879f9'];

  function algoShort(algo, engine) {
    var b = ALGO_SHORT[algo] || algo;
    return engine && engine !== 'auto' ? (b + '(' + engine + ')') : b;
  }

  function ensureLabChart(id) {
    if (!window.echarts) return null;
    var el = P.$(id);
    if (!el) return null;
    if (L.charts[id] && !L.charts[id].isDisposed()) {
      L.charts[id].resize();
      return L.charts[id];
    }
    if (el.clientWidth === 0 || el.offsetParent === null) return null;
    L.charts[id] = window.echarts.init(el, null, { renderer: 'canvas' });
    return L.charts[id];
  }

  function tipCfg(extra) {
    return Object.assign({
      backgroundColor: 'rgba(11,18,36,0.95)',
      borderColor: 'rgba(56,189,248,0.35)',
      borderWidth: 1,
      textStyle: { color: '#e2e8f0', fontSize: 12, fontFamily: 'var(--sans, sans-serif)' },
      confine: true,
    }, extra || {});
  }

  function axisBase(extra) {
    return Object.assign({
      axisLine: { lineStyle: { color: 'rgba(148,163,184,0.3)' } },
      axisLabel: { color: '#94a3b8', fontSize: 11 },
      splitLine: { lineStyle: { color: 'rgba(148,163,184,0.08)' } },
      nameTextStyle: { color: '#94a3b8', fontSize: 11 },
    }, extra || {});
  }

  // ---------------- Lab navigation ----------------
  function switchLabTab(tab) {
    L.activeTab = tab;
    P.$$('#labModeTabs .lt-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-labtab') === tab);
    });
    P.$('labPaneBattle').classList.toggle('hidden', tab !== 'battle');
    P.$('labPaneLadder').classList.toggle('hidden', tab !== 'ladder');
    P.$('labPaneIsa').classList.toggle('hidden', tab !== 'isa');
    setTimeout(function () {
      if (tab === 'ladder') { renderLadderChart(); renderLadderTable(); }
      if (tab === 'battle' && L.battleSummary) renderBattleCharts(L.battleSummary);
      if (tab === 'isa') renderIsaPanel();
      Object.keys(L.charts).forEach(function (k) {
        if (L.charts[k] && !L.charts[k].isDisposed()) L.charts[k].resize();
      });
    }, 40);
  }

  function setLabPill(text, running) {
    var el = P.$('labStatusPill');
    if (!el) return;
    el.textContent = text;
    el.className = 'race-state-pill ' + (running ? 'running' : 'idle');
  }

  // ---------------- Presets & controls (Battle) ----------------
  function renderLabPresets() {
    var row = P.$('labPresetRow');
    if (!row) return;
    var list = (S.status && S.status.algoPresets) || [];
    L.algoPresets = list;
    if (!list.length) { row.innerHTML = '<div class="muted-xs">正在加载进阶实验室专属预设...</div>'; return; }
    row.innerHTML = list.map(function (p) {
      var active = p.id === L.selectedAlgoPresetId;
      return '<button class="lab-preset-card' + (active ? ' active' : '') + '" data-apreset="' + P.esc(p.id) + '">' +
        '<div class="lpc-top"><span class="lpc-tag">' + P.esc((ALGO_SHORT[p.showcaseAlgo] || p.showcaseAlgo) + ' 主场') + '</span><span class="muted-xs">' + p.digits + ' 位</span></div>' +
        '<div class="lpc-name">' + P.esc(p.title) + '</div>' +
        '<div class="lpc-desc">' + P.esc(p.tagline || '') + '</div>' +
        '<div class="lpc-prof">因子位数 [' + P.esc((p.factorDigitsProfile || []).join(', ')) + '] · 建议超时 ' + Math.round((p.recommendTimeoutMs || 20000) / 1000) + 's</div>' +
      '</button>';
    }).join('');

    row.onclick = function (e) {
      var b = e.target.closest('[data-apreset]');
      if (!b) return;
      var id = b.getAttribute('data-apreset');
      var p = list.find(function (x) { return x.id === id; });
      if (!p) return;
      L.selectedAlgoPresetId = id;
      P.$('labNumberInput').value = p.N;
      P.$('labPresetNote').innerHTML = '<strong>' + P.esc(p.title) + '</strong>：' + P.esc(p.tagline || '') +
        (p.expectedRivalNote ? ' · ' + P.esc(p.expectedRivalNote) : '') +
        '<br/><span class="mono" style="color:#7dd3fc;font-size:11px">N = ' + P.esc(P.group4(p.N)) + '</span>';
      var toSel = P.$('battleTimeoutSel');
      var rec = String(p.recommendTimeoutMs || 20000);
      var hasOpt = Array.prototype.some.call(toSel.options, function (o) { return o.value === rec; });
      if (hasOpt) toSel.value = rec;
      renderLabPresets();
      updateBattleEstText();
    };
  }

  function renderBattleLangChips() {
    var wrap = P.$('battleLangChips');
    if (!wrap) return;
    wrap.innerHTML = P.LANG_ORDER.map(function (id) {
      var m = P.meta(id);
      var on = !!L.battleLangsMulti[id];
      return '<button class="lab-lang-chip' + (on ? ' active' : '') + '" data-blang="' + id + '" style="--lc:' + P.esc(m.color) + '"><span class="dot"></span>' + P.esc(m.shortName) + '</button>';
    }).join('');

    var lw = P.$('ladderLangChips');
    if (lw) {
      lw.innerHTML = P.LANG_ORDER.map(function (id) {
        var m = P.meta(id);
        var on = !!L.ladderLangs[id];
        return '<button class="lab-lang-chip' + (on ? ' active' : '') + '" data-llang="' + id + '" style="--lc:' + P.esc(m.color) + '"><span class="dot"></span>' + P.esc(m.name) + '</button>';
      }).join('');
    }
  }

  function updateBattleAlgoCheckUi() {
    P.$$('#battleAlgoChecks .algo-check-pill').forEach(function (b) {
      b.classList.toggle('active', !!L.battleAlgos[b.getAttribute('data-balgo')]);
    });
    var lang = P.$('battleFocusLang') ? P.$('battleFocusLang').value : 'c';
    var showPy = L.battleDim === 'single' && lang === 'python';
    var wrap = P.$('pyIntToggleWrap');
    if (wrap) { wrap.classList.remove('hidden'); wrap.style.display = showPy ? 'flex' : 'none'; }
  }

  function getSelectedBattlePairs() {
    var algos = ['pollard', 'pminus1', 'ecm', 'auto'].filter(function (a) { return L.battleAlgos[a]; });
    var pairs = [];
    if (L.battleDim === 'single') {
      var lang = P.$('battleFocusLang').value;
      algos.forEach(function (a) {
        pairs.push({ lang: lang, algo: a, engine: null, pairKey: lang + '|' + a + '|auto', label: P.meta(lang).shortName + ' · ' + algoShort(a) });
      });
      if (lang === 'python' && P.$('pyIntExtraCheck') && P.$('pyIntExtraCheck').checked) {
        algos.forEach(function (a) {
          pairs.push({ lang: 'python', algo: a, engine: 'int', pairKey: 'python|' + a + '|int', label: 'Python(int) · ' + algoShort(a) });
        });
      }
    } else {
      P.LANG_ORDER.forEach(function (lang) {
        if (!L.battleLangsMulti[lang]) return;
        algos.forEach(function (a) {
          pairs.push({ lang: lang, algo: a, engine: null, pairKey: lang + '|' + a + '|auto', label: P.meta(lang).shortName + ' · ' + algoShort(a) });
        });
      });
    }
    return pairs;
  }

  function updateBattleEstText() {
    var pairs = getSelectedBattlePairs();
    var rounds = parseInt(P.$('battleRoundsSel').value, 10) || 1;
    var timeoutSec = Math.round((parseInt(P.$('battleTimeoutSel').value, 10) || 20000) / 1000);
    var totalRuns = pairs.length * rounds;
    var worst = Math.ceil((totalRuns * timeoutSec) / 60);
    P.$('battleEstText').textContent = '当前选择 ' + pairs.length + ' 个组合 × ' + rounds + ' 轮 = ' + totalRuns + ' 次运行 · 极端全部超时最坏上限约 ' + (totalRuns * timeoutSec) + ' 秒（约 ' + worst + ' 分钟，正常完成会快得多）';
  }

  function validateLabNumber() {
    var raw = String(P.$('labNumberInput').value || '').replace(/\s+/g, '');
    if (!raw) { P.toast('请先选择实验室预设或输入大数 N', 'error'); return null; }
    if (!/^\d+$/.test(raw)) { P.toast('大数 N 只能包含 0-9 数字', 'error'); return null; }
    raw = raw.replace(/^0+/, '') || '0';
    if (raw.length > 128) { P.toast('数字超过 128 位上限（当前 ' + raw.length + ' 位）', 'error'); return null; }
    if (BigInt(raw) < 2n) { P.toast('N 必须 >= 2', 'error'); return null; }
    return { N: raw, digits: raw.length };
  }

  // ---------------- Live battle rendering ----------------
  function appendFeed(text, cls) {
    var feed = P.$('battleProgressFeed');
    if (!feed) return;
    var div = document.createElement('div');
    div.className = 'pf-line' + (cls ? ' ' + cls : '');
    var t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    div.textContent = '[' + t + '] ' + text;
    feed.appendChild(div);
    while (feed.children.length > 260) feed.removeChild(feed.firstChild);
    feed.scrollTop = feed.scrollHeight;
  }

  function renderBattleLiveCards() {
    var box = P.$('battleLiveCards');
    box.classList.remove('hidden');
    box.innerHTML = L.battlePairs.map(function (p) {
      var lv = L.battleLive[p.pairKey] || { status: 'queued' };
      var cls = lv.status === 'running' ? 'running' : (lv.status === 'done' ? 'done' : (lv.status === 'timeout' ? 'timeout' : ''));
      var color = ALGO_COLORS[p.algo] || '#38bdf8';
      var statusTxt = lv.status === 'running' ? '运行中' : lv.status === 'done' ? '已完成' : lv.status === 'timeout' ? '⏱ 超时' : (lv.status === 'error' ? '失败' : '排队中');
      var timeTxt = '—';
      if (lv.status === 'running') timeTxt = '0.0 s';
      else if (lv.status === 'timeout') timeTxt = '≥ ' + Math.round((L.battleTimeoutMs || 20000) / 1000) + ' s';
      else if (lv.result && lv.result.ok && lv.result.kernelMs != null) timeTxt = P.fmtMs(lv.result.kernelMs, true);
      var sub = lv.status === 'running'
        ? ('预热 ' + lv.warmup + ' 次 · 等待首次进度...')
        : (lv.result && lv.result.ok && lv.result.algoUsed ? lv.result.algoUsed : (lv.errorText || '等待轮到自己...'));
      return '<div class="bl-card ' + cls + '" id="blcard-' + lv.domIdx + '" style="--lc:' + color + '" data-startperf="' + (lv.startPerf || 0) + '">' +
        '<div class="blc-head"><span>' + P.esc(p.label) + '</span><span class="muted-xs">' + statusTxt + '</span></div>' +
        '<div class="blc-time" id="bltime-' + lv.domIdx + '">' + P.esc(timeTxt) + '</div>' +
        '<div class="blc-sub" id="blsub-' + lv.domIdx + '">' + P.esc(String(sub).slice(0, 70)) + '</div>' +
        '<div class="blc-bar"><i></i></div>' +
      '</div>';
    }).join('');
  }

  function updateLiveCardProgress(pairKey, info) {
    var lv = L.battleLive[pairKey];
    if (!lv || lv.domIdx == null) return;
    var el = P.$('blsub-' + lv.domIdx);
    if (!el) return;
    var txt = '';
    if (info.method === 'ecm') {
      txt = 'ECM 曲线 #' + info.curves + (info.maxCurves ? '/' + info.maxCurves : '') + (info.b1 ? ' · B1=' + P.fmtNum(info.b1) : '');
    } else if (info.method === 'pm1') {
      txt = 'P-1 Stage 1 B1=' + P.fmtNum(info.b1 || 0);
    } else {
      txt = info.method || '计算中';
    }
    el.textContent = txt;
    var bar = document.querySelector('#blcard-' + lv.domIdx + ' .blc-bar > i');
    if (bar && info.method === 'ecm' && info.maxCurves > 0) {
      var pct = Math.min(98, Math.round((info.curves / info.maxCurves) * 100));
      bar.style.width = pct + '%';
    }
  }

  function buildLocalBattleSummary() {
    var byPair = {};
    var pairs = L.battlePairs;
    var perPairList = [];
    pairs.forEach(function (p) {
      var all = L.battleResultsByKey[p.pairKey] || [];
      var good = all.filter(function (r) { return r.ok && r.verified; });
      var kms = good.map(function (r) { return r.kernelMs; });
      var lastGood = good.length ? good[good.length - 1] : null;
      var lastAny = all.length ? all[all.length - 1] : null;
      var sumSe = function (k) { return good.reduce(function (s, r) { return s + ((r.statsExtra && Number(r.statsExtra[k])) || 0); }, 0); };
      var e = {
        pairKey: p.pairKey, lang: p.lang, algo: p.algo, engine: p.engine, label: p.label,
        runsTotal: all.length, runsOk: good.length,
        timeouts: all.filter(function (r) { return r.timedOut; }).length,
        runsFailed: all.filter(function (r) { return !r.ok && !r.timedOut; }).length,
        selectedMetric: kms.length ? P.median(kms) : null,
        kernelMs: { median: P.median(kms) || 0, min: kms.length ? Math.min.apply(null, kms) : 0, max: kms.length ? Math.max.apply(null, kms) : 0 },
        externalMs: { median: P.median(good.map(function (r) { return r.externalMs; })) || 0 },
        roundTimes: all.map(function (r) { return { round: r.round, kernelMs: r.ok && r.verified ? r.kernelMs : null, timedOut: !!r.timedOut, error: r.error || null }; }),
        algoUsed: lastGood && lastGood.algoUsed ? lastGood.algoUsed : (lastAny && lastAny.algoUsed ? lastAny.algoUsed : ''),
        optFeatures: lastGood && lastGood.optFeatures ? lastGood.optFeatures : '',
        pm1HitsSum: sumSe('pm1Hits'),
        pollardFindsSum: sumSe('pollardFinds'),
        ecmCurvesSum: sumSe('ecmCurves'),
        ecmStage1HitsSum: sumSe('ecmStage1Hits'),
        ecmStage2HitsSum: sumSe('ecmStage2Hits'),
        factors: lastGood ? lastGood.factors : [],
        factorKey: lastGood ? lastGood.factorKey : '',
        lastError: lastAny ? lastAny.error : null,
        rank: 0, timeRatio: null, insights: [],
      };
      byPair[p.pairKey] = e;
      perPairList.push(e);
    });
    var comp = perPairList.filter(function (e) { return e.runsOk > 0; }).sort(function (a, b) { return a.selectedMetric - b.selectedMetric; });
    var baseMs = comp.length ? comp[0].selectedMetric : null;
    var baseKey = comp.length ? comp[0].pairKey : null;
    comp.forEach(function (e, i) { e.rank = i + 1; e.timeRatio = baseMs > 0 ? e.selectedMetric / baseMs : 1; });
    perPairList.sort(function (a, b) { return a.rank && b.rank ? a.rank - b.rank : a.rank ? -1 : b.rank ? 1 : 0; });
    return {
      entries: perPairList, byPair: byPair, baselinePairKey: baseKey, baselineMs: baseMs,
      timeoutMs: L.battleTimeoutMs || 20000, number: P.$('labNumberInput').value,
      referenceFactors: L.finalReferenceFactors || null, referenceFactorDigits: null,
      insights: L.finalInsights || [], factorsIdentical: null,
    };
  }

  function renderBattleSummaryView(s, isFinal) {
    P.$('battleResultsArea').classList.remove('hidden');
    var banner = P.$('battleBanner');
    if (s.baselinePairKey && s.byPair[s.baselinePairKey]) {
      var b = s.byPair[s.baselinePairKey];
      var pills = s.entries.filter(function (e) { return e.timeRatio != null; }).map(function (e) {
        return '<span style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;color:#cbd5e1">' + P.esc(e.label) + ' ' + P.ratioPillHtml(e.timeRatio, null) + '</span>';
      }).join('');
      banner.innerHTML =
        '<div class="bb-trophy">🏆</div>' +
        '<div class="bb-main"><div class="bb-title">当前领先（完成者基准）：' + P.esc(b.label) + '（中位核心耗时 ' + P.fmtMs(b.selectedMetric, true) + '，记为 ×1.00）</div>' +
        '<div class="bb-sub">公式：完成者核心耗时 ÷ 最快完成者耗时 · 超时未完成者单独标记、不参与倍数分母 · ' + (isFinal ? '最终结果' : '实时更新中（随每轮完成刷新）') + '</div></div>' +
        '<div class="bb-pills">' + pills + '</div>';
    } else {
      banner.innerHTML = '<div class="bb-trophy">⏳</div><div class="bb-main"><div class="bb-title">正在全力分解中，尚未有组合完成...</div><div class="bb-sub">超时的组合会被终止进程并自动切换到下一组，请稍候</div></div>';
    }

    P.$('battleTableBody').innerHTML = s.entries.map(function (e) {
      var ac = ALGO_COLORS[e.algo] || '#38bdf8';
      var timeMain = e.selectedMetric != null
        ? '<span class="lb-time-main">' + P.esc(P.fmtMs(e.selectedMetric, true)) + '</span>'
        : (e.timeouts > 0 ? '<span class="timeout-pill">⏱ 超时</span>' : '<span class="muted-xs">运行中 / 未产出</span>');
      var timeSub = e.selectedMetric != null
        ? ('min ' + P.fmtMs(e.kernelMs.min) + ' · max ' + P.fmtMs(e.kernelMs.max) + ' · 端到端 ' + P.fmtMs(e.externalMs.median, true))
        : (e.lastError ? String(e.lastError).slice(0, 48) : '');
      var ratioHtml = e.timeRatio != null ? P.ratioPillHtml(e.timeRatio, null) : '<span class="timeout-pill">不计倍数</span>';
      var hits = [];
      if (e.pm1HitsSum > 0) hits.push('<span style="color:#fbbf24">P-1 命中 ' + P.fmtNum(e.pm1HitsSum) + ' 因子</span>');
      if (e.pollardFindsSum > 0) hits.push('<span style="color:#38bdf8">Pollard 分裂 ' + P.fmtNum(e.pollardFindsSum) + ' 次</span>');
      if (e.ecmCurvesSum > 0 || e.algo === 'ecm') {
        hits.push('<span style="color:#c4b5fd">ECM ' + P.fmtNum(e.ecmCurvesSum) + ' 曲线（S1中 ' + e.ecmStage1HitsSum + ' / S2中 ' + e.ecmStage2HitsSum + '）</span>');
      }
      if (!hits.length && e.runsOk > 0) hits.push('<span class="muted-xs">试除 / Miller-Rabin 直接完成</span>');
      var verHtml = e.runsOk > 0
        ? '<span class="verify-pill ok">✓ 已核验</span><div class="lb-sub" style="margin-top:4px">有效 ' + e.runsOk + '/' + e.runsTotal + ' 轮</div>'
        : (e.timeouts > 0 ? '<span class="timeout-pill">超时 ' + e.timeouts + '/' + e.runsTotal + '</span>' : '<span class="verify-pill bad">未通过</span>');

      return '<tr>' +
        '<td><span class="rank-badge ' + (e.rank === 1 ? 'r1' : e.rank === 2 ? 'r2' : e.rank === 3 ? 'r3' : '') + '">' + (e.rank > 0 ? e.rank : '—') + '</span></td>' +
        '<td><div style="font-weight:700;color:' + ac + '">' + P.esc(e.label) + '</div><div style="margin-top:4px">' + P.engineBadgeHtml(e.lang) + '</div></td>' +
        '<td><div style="font-size:12px;color:#e2e8f0">' + P.esc(e.algoUsed || algoShort(e.algo, e.engine)) + '</div><div class="lb-sub" style="max-width:260px" title="' + P.esc(e.optFeatures || '') + '">' + P.esc((e.optFeatures || '').slice(0, 46)) + '</div></td>' +
        '<td><div>' + timeMain + '</div><div class="lb-sub">' + P.esc(timeSub) + '</div></td>' +
        '<td>' + ratioHtml + '</td>' +
        '<td><div style="display:flex;flex-direction:column;gap:3px;font-size:11.5px">' + hits.join('') + '</div></td>' +
        '<td>' + verHtml + '</td>' +
      '</tr>';
    }).join('');

    renderBattleCharts(s);
    renderBattleRefFactors(s);

    var ins = s.insights || [];
    if (ins.length) {
      P.$('battleInsights').innerHTML = ins.map(function (it) {
        return '<div style="background:rgba(15,23,42,0.7);border:1px solid rgba(56,189,248,0.2);border-radius:12px;padding:13px 15px">' +
          '<div style="font-weight:700;color:#7dd3fc;margin-bottom:6px">' + P.esc(it.icon || '💡') + ' ' + P.esc(it.title) + '</div>' +
          '<div style="font-size:12px;color:#cbd5e1;line-height:1.65">' + P.esc(it.text) + '</div></div>';
      }).join('');
    } else {
      P.$('battleInsights').innerHTML = '';
    }
  }

  function renderBattleCharts(s) {
    // 1) Time bar (log axis, timeout bars shown in red at ceiling)
    var chart = ensureLabChart('chartLabBattleBar');
    if (chart) {
      var sorted = s.entries.slice().sort(function (a, b) {
        if (a.selectedMetric != null && b.selectedMetric != null) return a.selectedMetric - b.selectedMetric;
        if (a.selectedMetric != null) return -1;
        if (b.selectedMetric != null) return 1;
        return 0;
      });
      var data = sorted.map(function (e) {
        var isTimeout = e.selectedMetric == null && e.timeouts > 0;
        var val = isTimeout ? s.timeoutMs : (e.selectedMetric || 1);
        return {
          value: val, entry: e, isTimeout: isTimeout,
          itemStyle: isTimeout
            ? { color: 'rgba(244,63,94,0.34)', borderColor: '#f43f5e', borderWidth: 1, borderRadius: [0, 7, 7, 0] }
            : { color: ALGO_COLORS[e.algo] || '#38bdf8', borderRadius: [0, 7, 7, 0] },
        };
      });
      chart.clear();
      chart.setOption({
        animationDuration: 400,
        grid: { left: 135, right: 130, top: 30, bottom: 42 },
        tooltip: tipCfg({
          trigger: 'axis', axisPointer: { type: 'shadow' },
          formatter: function (params) {
            var e = params[0].data.entry;
            var sHtml = '<strong>' + P.esc(e.label) + '</strong><br/>';
            if (e.selectedMetric != null) {
              sHtml += '核心中位耗时：<b style="color:#7dd3fc">' + P.fmtMs(e.selectedMetric, true) + '</b><br/>耗时倍数：<b style="color:#fde047">×' + Number(e.timeRatio).toFixed(3) + '</b><br/>';
            } else {
              sHtml += '<b style="color:#fda4af">超时未完成（阈值 ' + Math.round(s.timeoutMs / 1000) + 's）</b><br/>';
            }
            if (e.algoUsed) sHtml += '实际算法：' + P.esc(e.algoUsed) + '<br/>';
            sHtml += '成功轮次：' + e.runsOk + '/' + e.runsTotal;
            return sHtml;
          },
        }),
        xAxis: axisBase({ type: 'log', name: '核心耗时 ms（对数轴，红框为超时阈值）', nameLocation: 'middle', nameGap: 26 }),
        yAxis: axisBase({ type: 'category', data: sorted.map(function (e) { return e.label; }), splitLine: { show: false } }),
        series: [{
          type: 'bar', barMaxWidth: 26, data: data,
          label: {
            show: true, position: 'right', color: '#cbd5e1', fontSize: 11,
            formatter: function (p) {
              var d = p.data;
              if (d.isTimeout) return '⏱ 超时 ≥ ' + Math.round(s.timeoutMs / 1000) + 's';
              return P.fmtMs(d.entry.selectedMetric, true) + ' (×' + P.fmtRatioNum(d.entry.timeRatio) + ')';
            },
          },
          markLine: {
            symbol: 'none', silent: true,
            lineStyle: { color: '#f43f5e', type: 'dashed', width: 1.5 },
            label: { color: '#fda4af', formatter: '超时阈值', position: 'start', distance: 4, rotate: 0 },
            data: [{ xAxis: s.timeoutMs }],
          },
        }],
      });
    }

    // 2) Factor hit attribution stacked bar (fallback to ok vs timeout rounds if all zero)
    var chart2 = ensureLabChart('chartLabBattleHits');
    if (chart2) {
      var totHits = s.entries.reduce(function (sum, e) {
        return sum + (e.pm1HitsSum || 0) + (e.pollardFindsSum || 0) + (e.ecmStage1HitsSum || 0) + (e.ecmStage2HitsSum || 0);
      }, 0);
      var labels = s.entries.map(function (e) { return e.label; });
      chart2.clear();
      if (totHits > 0) {
        var mk = function (name, key, color) {
          return { name: name, type: 'bar', stack: 'hits', barMaxWidth: 24, itemStyle: { color: color }, data: s.entries.map(function (e) { return e[key] || 0; }) };
        };
        chart2.setOption({
          animationDuration: 400,
          legend: { top: 4, textStyle: { color: '#cbd5e1', fontSize: 11 } },
          grid: { left: 130, right: 30, top: 48, bottom: 32 },
          tooltip: tipCfg({ trigger: 'axis', axisPointer: { type: 'shadow' } }),
          xAxis: axisBase({ type: 'value', minInterval: 1, name: '' }),
          yAxis: axisBase({ type: 'category', data: labels, splitLine: { show: false } }),
          series: [
            mk('P-1 直接命中因子', 'pm1HitsSum', '#f59e0b'),
            mk('Pollard 非平凡分裂', 'pollardFindsSum', '#38bdf8'),
            mk('ECM Stage 1 命中', 'ecmStage1HitsSum', '#a78bfa'),
            mk('ECM Stage 2 命中', 'ecmStage2HitsSum', '#34d399'),
          ],
        });
      } else {
        chart2.setOption({
          animationDuration: 400,
          title: { text: '纯 Pollard / 试除赛道无 P-1/ECM 命中计数，展示完成 vs 超时轮次', left: 'center', top: 4, textStyle: { color: '#94a3b8', fontSize: 11, fontWeight: 'normal' } },
          legend: { top: 26, textStyle: { color: '#cbd5e1', fontSize: 11 } },
          grid: { left: 130, right: 30, top: 64, bottom: 32 },
          tooltip: tipCfg({ trigger: 'axis', axisPointer: { type: 'shadow' } }),
          xAxis: axisBase({ type: 'value', minInterval: 1, name: '' }),
          yAxis: axisBase({ type: 'category', data: labels, splitLine: { show: false } }),
          series: [
            { name: '成功核验完成轮次', type: 'bar', stack: 'r', barMaxWidth: 24, itemStyle: { color: '#34d399' }, data: s.entries.map(function (e) { return e.runsOk; }) },
            { name: '超时终止轮次', type: 'bar', stack: 'r', barMaxWidth: 24, itemStyle: { color: '#f43f5e' }, data: s.entries.map(function (e) { return e.timeouts; }) },
          ],
        });
      }
    }
  }

  function renderBattleRefFactors(s) {
    var box = P.$('battleRefFactors');
    var factors = s.referenceFactors || null;
    var label = '参考分解结果';
    if (!factors && s.baselinePairKey && s.byPair[s.baselinePairKey] && s.byPair[s.baselinePairKey].factors && s.byPair[s.baselinePairKey].factors.length) {
      factors = s.byPair[s.baselinePairKey].factors;
      label = '分解结果（来自当前领先者 ' + s.byPair[s.baselinePairKey].label + '）';
    }
    if (!factors || !factors.length) { box.innerHTML = ''; box.style.display = 'none'; return; }
    box.style.display = '';
    var chips = factors.map(function (f) {
      return '<span data-lab-copy-f="' + P.esc(f) + '" style="display:inline-flex;align-items:center;gap:5px;background:rgba(52,211,153,0.1);border:1px solid rgba(52,211,153,0.28);color:#d1fae5;padding:4px 9px;border-radius:8px;font-size:11.5px;cursor:pointer;word-break:break-all" title="点击复制该素因子"><span>' + P.esc(f) + '</span><span class="muted-xs">' + String(f).length + '位</span></span>';
    }).join('');
    box.innerHTML = '<div style="font-size:12.5px;font-weight:700;color:#6ee7b7">' + P.esc(label) + '（共 ' + factors.length + ' 个素因子，含重数）' +
      (s.referenceFactors ? '<span class="muted-xs" style="margin-left:10px">来源：服务器私有预设校验值（运行时只传 --number 给程序，从不泄露给被测程序）</span>' : '') + '</div>' +
      '<div class="factor-chips" style="display:flex;flex-wrap:wrap;gap:8px">' + chips + '</div>';
  }

  async function startBattle() {
    if (S.running || L.battleRunning || L.ladderRunning) { P.toast('已有任务正在运行，请先等待或点击终止', 'info'); return; }
    var input = validateLabNumber();
    if (!input) return;
    var pairs = getSelectedBattlePairs();
    if (!pairs.length) { P.toast('请至少勾选一种算法参与对决', 'error'); return; }
    if (pairs.length > 16) { P.toast('组合数过多（最多 16 个），请减少勾选的语言或算法数量', 'error'); return; }

    var rounds = parseInt(P.$('battleRoundsSel').value, 10) || 1;
    var timeoutMs = parseInt(P.$('battleTimeoutSel').value, 10) || 20000;
    L.battleTimeoutMs = timeoutMs;
    L.battlePairs = pairs;
    L.battleLive = {};
    L.battleResultsByKey = {};
    L.finalReferenceFactors = null;
    L.finalInsights = [];
    pairs.forEach(function (p, i) {
      L.battleLive[p.pairKey] = { status: 'queued', domIdx: i, warmup: (S.warmups[p.lang] || 0) };
      L.battleResultsByKey[p.pairKey] = [];
    });

    L.battleRunning = true;
    S.running = true;
    S.runningKind = 'lab-battle';
    L.battleAbort = new AbortController();
    P.$('btnLabBattleStart').disabled = true;
    P.$('btnLabBattleCancel').classList.remove('hidden');
    P.$('battleProgressFeed').innerHTML = '';
    P.$('battleResultsArea').classList.add('hidden');
    setLabPill('算法对决进行中...', true);
    renderBattleLiveCards();
    appendFeed('🚀 实验开始：目标 ' + input.digits + ' 位大数，共 ' + pairs.length + ' 个组合，超时阈值 ' + Math.round(timeoutMs / 1000) + ' 秒');
    startLabTicker('battle');

    try {
      await P.streamNdjson('/api/algo/battle', {
        number: input.N,
        rounds: rounds,
        timeoutMs: timeoutMs,
        pairs: pairs.map(function (p) { return { lang: p.lang, algo: p.algo, engine: p.engine }; }),
        warmup: S.warmups,
      }, handleBattleEvent, L.battleAbort.signal);
    } catch (e) {
      if (e.name !== 'AbortError') {
        P.toast('算法对决中断：' + e.message, 'error', 5000);
        appendFeed('⚠️ 流中断：' + e.message, 'pf-err');
      }
    } finally {
      stopLabTicker('battle');
      L.battleRunning = false;
      S.running = false;
      S.runningKind = null;
      L.battleAbort = null;
      P.$('btnLabBattleStart').disabled = false;
      P.$('btnLabBattleCancel').classList.add('hidden');
      setLabPill('实验室就绪（上次对决已结束）', false);
      P.$('battleLiveClock').textContent = '';
    }
  }

  function handleBattleEvent(ev) {
    if (!ev || !ev.type) return;
    switch (ev.type) {
      case 'algo_session':
        if (ev.pairs && ev.pairs.length) {
          L.battlePairs = ev.pairs;
          L.battleLive = {};
          L.battleResultsByKey = {};
          ev.pairs.forEach(function (p, i) {
            L.battleLive[p.pairKey] = { status: 'queued', domIdx: i, warmup: (ev.warmup && ev.warmup[p.lang]) || 0 };
            L.battleResultsByKey[p.pairKey] = [];
          });
          renderBattleLiveCards();
        }
        break;
      case 'round_start':
        setLabPill('算法对决 · 第 ' + ev.round + '/' + ev.totalRounds + ' 轮', true);
        appendFeed('—— 第 ' + ev.round + ' / ' + ev.totalRounds + ' 轮 ——');
        break;
      case 'run_start': {
        var lv = L.battleLive[ev.pairKey];
        if (!lv) {
          var idx = L.battlePairs.length;
          lv = { status: 'queued', domIdx: idx };
          L.battleLive[ev.pairKey] = lv;
        }
        lv.status = 'running';
        lv.startPerf = performance.now();
        lv.round = ev.round;
        lv.warmup = ev.warmup || 0;
        renderBattleLiveCards();
        appendFeed('▶ [' + ev.label + '] 开始分解（预热 ' + (ev.warmup || 0) + ' 次）');
        break;
      }
      case 'progress': {
        var info = ev.info || {};
        var pair = L.battlePairs.find(function (p) { return p.pairKey === ev.pairKey; });
        var lbl = ev.label || (pair ? pair.label : ev.pairKey);
        if (info.method === 'ecm') {
          if (info.found) {
            appendFeed('🎯 [' + lbl + '] ECM 第 ' + info.curves + ' 条曲线命中 ' + (info.factorDigits || '?') + ' 位素因子（Stage ' + (info.stage || '?') + '）！', 'pf-hit');
          } else if (info.curves === 1 || (info.curves % 5 === 0) || info.maxCurves === 0) {
            appendFeed('🌀 [' + lbl + '] ECM 曲线 #' + info.curves + (info.b1 ? '（B1=' + P.fmtNum(info.b1) + '）' : ''));
          }
          updateLiveCardProgress(ev.pairKey, info);
        } else if (info.method === 'pm1') {
          appendFeed((info.found ? '🎯 ' : '📍 ') + '[' + lbl + '] Pollard p-1 (B1=' + P.fmtNum(info.b1 || 0) + ') ' + (info.found ? '成功抓到光滑素因子 ' + (info.factorDigits || '') + ' 位！' : '本轮未直接命中'), info.found ? 'pf-hit' : '');
          updateLiveCardProgress(ev.pairKey, info);
        }
        break;
      }
      case 'run_result': {
        var r = ev.result || {};
        var lv2 = L.battleLive[ev.pairKey];
        if (lv2) {
          lv2.status = r.ok && r.verified ? 'done' : (r.timedOut ? 'timeout' : 'error');
          lv2.result = r;
          lv2.errorText = r.error || '';
        }
        if (!L.battleResultsByKey[ev.pairKey]) L.battleResultsByKey[ev.pairKey] = [];
        L.battleResultsByKey[ev.pairKey].push(Object.assign({ round: ev.round }, r));
        if (r.optFeatures || r.algoUsed) {
          if (!S.observedOpt) S.observedOpt = {};
          S.observedOpt[r.lang || (ev.pairKey.split('|')[0])] = { optFeatures: r.optFeatures || '', algoUsed: r.algoUsed || '', engine: r.engine || '' };
        }
        renderBattleLiveCards();
        if (r.ok && r.verified) {
          appendFeed('✅ [' + ev.label + '] 完成分解！核心耗时 ' + P.fmtMs(r.kernelMs, true) + '（' + (r.algoUsed || ev.algo) + '），独立素性核验通过');
        } else if (r.timedOut) {
          appendFeed('⏱ [' + ev.label + '] 触发超时阈值（进程已终止，不进入倍数排名）', 'pf-err');
        } else {
          appendFeed('✗ [' + ev.label + '] 未完成：' + (r.error || '未知原因'), 'pf-err');
        }
        renderBattleSummaryView(buildLocalBattleSummary(), false);
        break;
      }
      case 'round_done':
        break;
      case 'algo_summary':
        if (ev.summary) {
          L.battleSummary = ev.summary;
          L.finalReferenceFactors = ev.summary.referenceFactors || L.finalReferenceFactors;
          L.finalInsights = ev.summary.insights || [];
          renderBattleSummaryView(ev.summary, true);
          if (!ev.summary.cancelled && ev.summary.baselinePairKey) {
            P.toast('🏆 算法对决落幕！冠军：' + (ev.summary.byPair[ev.summary.baselinePairKey] ? ev.summary.byPair[ev.summary.baselinePairKey].label : ev.summary.baselinePairKey), 'success', 5000);
            if (P.charts && P.charts.confetti) P.charts.confetti();
          }
        }
        break;
      case 'done':
        setLabPill(ev.cancelled ? '已手动终止' : '算法对决完成', false);
        appendFeed(ev.cancelled ? '⏹ 用户终止了本次对决，已完成的结果已保留。' : '🏁 所有组合执行完毕。');
        break;
      case 'error':
        appendFeed('⚠️ 后端错误：' + ev.error, 'pf-err');
        P.toast('后端错误：' + ev.error, 'error');
        break;
    }
  }

  // ---------------- Ladder experiment ----------------
  function getSelectedLadderPairs() {
    var algos = ['pollard', 'ecm', 'pminus1'].filter(function (a) { return L.ladderAlgos[a]; });
    var pairs = [];
    P.LANG_ORDER.forEach(function (lang) {
      if (!L.ladderLangs[lang]) return;
      algos.forEach(function (a) {
        pairs.push({ lang: lang, algo: a, pairKey: lang + '|' + a + '|auto', label: P.meta(lang).shortName + ' · ' + algoShort(a), color: ALGO_COLORS[a] || '#38bdf8' });
      });
    });
    return pairs;
  }

  function parseLadderXs() {
    var parts = String(P.$('ladderXsInput').value || '').split(/[,，\s]+/).map(function (s) { return parseInt(s, 10); }).filter(function (v) { return Number.isFinite(v) && v >= 4 && v <= 26; });
    var uniq = [];
    parts.forEach(function (v) { if (uniq.indexOf(v) < 0) uniq.push(v); });
    uniq.sort(function (a, b) { return a - b; });
    return uniq.slice(0, 8);
  }

  function renderLadderChart() {
    var chart = ensureLabChart('chartLadderLines');
    if (!chart) return;
    var xs = L.ladderXs || [];
    if (!xs.length) { chart.clear(); return; }
    var pairs = L.ladderPairs || [];
    var timeoutMs = L.ladderTimeoutMs || 10000;

    var series = pairs.map(function (p, idx) {
      var LADDER_COL = { pollard: '#f43f5e', ecm: '#34d399', pminus1: '#f59e0b', auto: '#a78bfa' };
      var col = LADDER_COL[p.algo] || LINE_PALETTE[idx % LINE_PALETTE.length];
      p._lineColor = col;
      var data = xs.map(function (x) {
        var row = L.ladderMatrix[x] || {};
        var st = row[p.pairKey];
        if (!st) return null;
        if (st.medianMs != null) {
          return { value: st.medianMs, itemStyle: { color: col }, isTimeout: false, stat: st, x: x, pairLabel: p.label };
        }
        return { value: timeoutMs, itemStyle: { color: '#f43f5e', borderColor: '#fecdd3', borderWidth: 1.5 }, symbol: 'diamond', symbolSize: 12, isTimeout: true, stat: st, x: x, pairLabel: p.label };
      });
      return {
        name: p.label, type: 'line', smooth: false, connectNulls: false,
        symbolSize: 8, lineStyle: { width: 2.5, color: col }, itemStyle: { color: col },
        emphasis: { focus: 'series' }, data: data,
        markLine: idx === 0 ? {
          symbol: 'none', silent: true,
          lineStyle: { color: '#f43f5e', type: 'dashed', width: 1.6 },
          label: { color: '#fda4af', formatter: '超时红线 ' + (timeoutMs / 1000) + 's', position: 'insideEndTop' },
          data: [{ yAxis: timeoutMs }],
        } : undefined,
      };
    });

    chart.clear();
    chart.setOption({
      animationDuration: 450,
      legend: { top: 6, left: 12, type: 'scroll', textStyle: { color: '#cbd5e1', fontSize: 11.5 }, itemWidth: 18, itemHeight: 9 },
      grid: { left: 76, right: 38, top: 72, bottom: 52 },
      tooltip: tipCfg({
        trigger: 'axis',
        formatter: function (params) {
          if (!params || !params.length) return '';
          var xLabel = params[0].axisValue;
          var html = '<strong>最小素因子 ' + P.esc(xLabel) + '</strong><br/>';
          params.forEach(function (pr) {
            var d = pr.data;
            if (!d) return;
            if (d.isTimeout) html += '<span style="color:#fda4af">⏱ ' + P.esc(d.pairLabel) + '：超时（≥ ' + Math.round(timeoutMs / 1000) + 's，未完成）</span><br/>';
            else html += '<span style="color:' + pr.color + '">●</span> ' + P.esc(d.pairLabel) + '：<b>' + P.fmtMs(d.value, true) + '</b>' + (d.stat && d.stat.ratioToFastest ? '（×' + Number(d.stat.ratioToFastest).toFixed(2) + '）' : '') + '<br/>';
          });
          return html;
        },
      }),
      xAxis: axisBase({ type: 'category', data: xs.map(function (x) { return x + ' 位'; }), name: '最小素因子十进制位数', nameLocation: 'middle', nameGap: 28 }),
      yAxis: axisBase({ type: 'log' }),
      series: series,
    });
  }

  function renderLadderTable() {
    var body = P.$('ladderTableBody');
    if (!body) return;
    var xs = L.ladderXs || [];
    if (!xs.length) return;
    body.innerHTML = xs.map(function (x) {
      var row = L.ladderMatrix[x] || {};
      var keys = Object.keys(row);
      if (!keys.length) {
        return '<tr><td class="mono"><strong>' + x + ' 位</strong></td><td class="muted-xs">待测试...</td><td class="muted-xs">排队中</td></tr>';
      }
      var meta = L.ladderPointsMeta[x] || {};
      var best = L.ladderBestByX && L.ladderBestByX[x];
      var pills = (L.ladderPairs || []).map(function (p) {
        var st = row[p.pairKey];
        if (!st) return '';
        var inner = st.medianMs != null
          ? (P.fmtMs(st.medianMs, true) + (st.ratioToFastest && st.ratioToFastest > 1.0001 ? ' (×' + P.fmtRatioNum(st.ratioToFastest) + ')' : ' 🏅'))
          : '<span style="color:#fda4af">⏱ 超时 ≥' + Math.round(L.ladderTimeoutMs / 1000) + 's</span>';
        return '<div style="display:inline-flex;align-items:center;gap:5px;margin:2px 10px 2px 0;padding:4px 9px;border-radius:8px;background:rgba(30,41,59,0.65);border:1px solid rgba(148,163,184,0.16);font-size:12px"><span style="color:' + (p._lineColor || ALGO_COLORS[p.algo] || '#38bdf8') + ';font-weight:700">' + P.esc(p.label) + '</span><span class="mono">' + inner + '</span></div>';
      }).join('');
      var bestTxt = best && best.label ? ('当档冠军：<strong style="color:#fde047">' + P.esc(best.label) + '</strong>（' + P.fmtMs(best.ms, true) + '）') : '本档暂无完成者（全部超时）';
      return '<tr>' +
        '<td class="mono" style="font-weight:800;color:#7dd3fc">' + x + ' 位</td>' +
        '<td style="font-size:11.5px"><div>' + bestTxt + '</div><div class="lb-sub mono" title="' + P.esc(meta.N || '') + '">N 共 ' + (meta.digits || '') + ' 位：' + P.esc(String(meta.N || '').slice(0, 22)) + '…</div></td>' +
        '<td>' + pills + '</td></tr>';
    }).join('');
  }

  function computeLadderBestAtX(x) {
    var row = L.ladderMatrix[x] || {};
    var best = null;
    L.ladderPairs.forEach(function (p) {
      var st = row[p.pairKey];
      if (st && st.medianMs != null && (!best || st.medianMs < best.ms)) best = { label: p.label, ms: st.medianMs };
    });
    return best;
  }

  async function startLadder() {
    if (S.running || L.battleRunning || L.ladderRunning) { P.toast('已有任务正在运行，请先等待或终止', 'info'); return; }
    var xs = parseLadderXs();
    if (!xs.length) { P.toast('请填写有效的最小素因子位数阶梯（4~26 之间的整数，逗号分隔）', 'error'); return; }
    var pairs = getSelectedLadderPairs();
    if (!pairs.length) { P.toast('请至少勾选一种语言和一种对比算法', 'error'); return; }
    if (pairs.length > 8) { P.toast('曲线组合最多 8 条以保证可读性与测试速度，请减少勾选的语言或算法', 'error'); return; }

    var totalDigits = parseInt(P.$('ladderTotalDigits').value, 10) || 100;
    var timeoutMs = parseInt(P.$('ladderTimeoutSel').value, 10) || 10000;
    L.ladderPairs = pairs;
    L.ladderXs = xs;
    L.ladderMatrix = {};
    L.ladderPointsMeta = {};
    L.ladderTimeoutMs = timeoutMs;
    L.ladderBestByX = {};

    L.ladderRunning = true;
    S.running = true;
    S.runningKind = 'lab-ladder';
    L.ladderAbort = new AbortController();
    P.$('btnLadderStart').disabled = true;
    P.$('btnLadderCancel').classList.remove('hidden');
    P.$('ladderLiveBar').classList.remove('hidden');
    P.$('ladderLiveText').textContent = '正在初始化复杂度阶梯测试点...';
    setLabPill('复杂度阶梯实验进行中...', true);
    renderLadderChart();
    renderLadderTable();
    startLabTicker('ladder');

    try {
      await P.streamNdjson('/api/algo/ladder', {
        xs: xs, totalDigits: totalDigits, timeoutMs: timeoutMs, rounds: 1,
        pairs: pairs.map(function (p) { return { lang: p.lang, algo: p.algo }; }),
      }, handleLadderEvent, L.ladderAbort.signal);
    } catch (e) {
      if (e.name !== 'AbortError') {
        P.toast('阶梯实验中断：' + e.message, 'error', 5000);
        P.$('ladderLiveText').textContent = '中断：' + e.message;
      }
    } finally {
      stopLabTicker('ladder');
      L.ladderRunning = false;
      S.running = false;
      S.runningKind = null;
      L.ladderAbort = null;
      P.$('btnLadderStart').disabled = false;
      P.$('btnLadderCancel').classList.add('hidden');
      P.$('ladderLiveBar').classList.add('hidden');
      P.$('ladderLiveClock').textContent = '';
      setLabPill('实验室就绪', false);
    }
  }

  function handleLadderEvent(ev) {
    if (!ev || !ev.type) return;
    switch (ev.type) {
      case 'ladder_start':
        L.ladderXs = ev.xs || L.ladderXs;
        L.ladderTimeoutMs = ev.timeoutMs || L.ladderTimeoutMs;
        if (ev.pairs) L.ladderPairs = ev.pairs.map(function (p) { return { lang: p.lang, algo: p.algo, pairKey: p.pairKey, label: p.label }; });
        renderLadderChart();
        break;
      case 'ladder_point_start':
        L.ladderPointsMeta[ev.x] = { N: ev.N, digits: ev.digits, label: ev.label };
        P.$('ladderLiveText').textContent = '测试档位：最小素因子 ' + ev.x + ' 位（精确 ' + ev.digits + ' 位半素数） · 依次测试 ' + L.ladderPairs.length + ' 条曲线...';
        break;
      case 'ladder_run_start':
        P.$('ladderLiveText').textContent = '档位 ' + ev.x + ' 位因子 · 正在运行 ' + ev.label + '（超时上限 ' + Math.round(L.ladderTimeoutMs / 1000) + 's）';
        break;
      case 'progress': {
        var info = ev.info || {};
        if (info.method === 'ecm' && info.curves) {
          P.$('ladderLiveText').textContent = 'ECM 实时曲线 #' + info.curves + (info.b1 ? ' · B1=' + P.fmtNum(info.b1) : '') + (info.found ? ' · 🎯 命中！' : '');
        }
        break;
      }
      case 'ladder_point_summary':
        L.ladderMatrix[ev.x] = ev.statsByPair || {};
        L.ladderBestByX[ev.x] = (L.ladderPairs.find(function (p) { return p.pairKey === ev.bestPairKey; }) && ev.bestMs != null)
          ? { label: L.ladderPairs.find(function (p) { return p.pairKey === ev.bestPairKey; }).label, ms: ev.bestMs } : null;
        renderLadderChart();
        renderLadderTable();
        break;
      case 'ladder_summary':
        L.ladderMatrix = ev.matrix || L.ladderMatrix;
        L.ladderSummary = ev;
        renderLadderChart();
        renderLadderTable();
        if (!ev.cancelled) {
          P.toast('📈 复杂度阶梯实验完成！看看 Pollard 与 ECM 曲线在哪里分道扬镳', 'success', 5000);
          if (P.charts && P.charts.confetti) P.charts.confetti();
        }
        break;
      case 'error':
        P.toast('阶梯实验错误：' + ev.error, 'error');
        break;
    }
  }

  // ---------------- Live ticker ----------------
  function startLabTicker(kind) {
    stopLabTicker(kind);
    var start = performance.now();
    var id = setInterval(function () {
      var elapsedS = ((performance.now() - start) / 1000).toFixed(1) + ' s';
      if (kind === 'battle') {
        P.$('battleLiveClock').textContent = '⏱ 总用时 ' + elapsedS;
        P.$$('.bl-card.running').forEach(function (card) {
          var sp = parseFloat(card.getAttribute('data-startperf') || '0');
          var idx = (card.id || '').replace('blcard-', '');
          var tEl = P.$('bltime-' + idx);
          if (sp > 0 && tEl) tEl.textContent = ((performance.now() - sp) / 1000).toFixed(1) + ' s';
        });
      } else {
        P.$('ladderLiveClock').textContent = '⏱ 总用时 ' + elapsedS;
      }
    }, 120);
    if (kind === 'battle') L._battleTicker = id;
    else L._ladderTicker = id;
  }

  function stopLabTicker(kind) {
    var id = kind === 'battle' ? L._battleTicker : L._ladderTicker;
    if (id) clearInterval(id);
    if (kind === 'battle') L._battleTicker = null;
    else L._ladderTicker = null;
  }

  async function cancelLab(kind) {
    try { await P.postJson('/api/cancel', {}); } catch (_) {}
    var ctrl = kind === 'battle' ? L.battleAbort : L.ladderAbort;
    if (ctrl) { try { ctrl.abort(); } catch (_) {} }
    P.toast('正在终止实验室当前子进程...', 'info');
  }

  // ---------------- CPU ISA & Engine view ----------------
  function renderIsaPanel() {
    var env = S.status && S.status.env ? S.status.env : {};
    var isa = env.cpuIsa || null;
    var summary = P.$('labIsaSummary');
    if (isa) {
      summary.textContent = 'BMI2 ' + (isa.bmi2 ? '✓' : '✗') + ' · ADX ' + (isa.adx ? '✓' : '✗') + ' · AVX2 ' + (isa.avx2 ? '✓' : '✗') + ' · AVX-512 ' + (isa.avx512f ? '✓' : '✗');
    }

    var defs = [
      { k: 'sse42', name: 'SSE 4.2', desc: '128 位向量指令与 CRC32；用于内存块拷贝、快速字符串与十进制转换。' },
      { k: 'bmi1', name: 'BMI1 · tzcnt / bsrx', desc: 'tzcnt 单周期统计整数尾部连续 0 的个数，是二进制 Stein GCD 消 2 因子的核心指令。' },
      { k: 'bmi2', name: 'BMI2 · mulx', desc: '64×64→128 无符号乘法，可自由指定输出寄存器且不破坏 RDX 与进位标志 CF，Montgomery 模乘核心加速器。' },
      { k: 'adx', name: 'Intel ADX · adcx/adox', desc: '提供 CF 与 OF 两条独立进位链并行执行多字加法，专为 RSA/ECC 大整数宽乘法优化而设计。' },
      { k: 'avx', name: 'AVX', desc: '256 位向量浮点/整数指令。注意：本实验禁用 AVX 栈变量，规避 Windows PE 16 字节栈对齐与 vmovdqa 冲突。' },
      { k: 'avx2', name: 'AVX2 整数向量', desc: '256 位整数并行运算（如 vpaddw 一次并行加 16 个 uint16）——非常适合 QS 二次筛区间筛法与 ECM 多曲线并行。' },
      { k: 'avx512f', name: 'AVX-512', desc: '512 位超宽向量，可同时并行 8 条独立曲线的 64 位 limb；需硬件原生支持。' },
      { k: 'popcnt', name: 'POPCNT', desc: '硬件种群计数指令（统计 1 的位数），用于位运算加速、快速汉明重量与位表扫描。' },
      { k: 'lzcntAbm', name: 'LZCNT / ABM', desc: '前导零计数指令，O(1) 计算大整数有效比特位长度，用于快速范数化与二进制移位调度。' },
    ];
    P.$('isaCpuDesc').textContent = (env.cpuModel || '本机 CPU') + ' · ' + (env.logicalCores || '-') + ' 逻辑线程 · 由后端编译 C CPUID 探针程序实时读取硬件特性位：';
    P.$('isaGrid').innerHTML = defs.map(function (d) {
      var supported = isa ? !!isa[d.k] : false;
      return '<div class="isa-chip' + (supported ? ' supported' : '') + '">' +
        '<div class="isa-chip-top"><span style="color:' + (supported ? '#6ee7b7' : '#94a3b8') + '">' + P.esc(d.name) + '</span>' +
        (supported ? '<span class="verify-pill ok">✓ 支持</span>' : '<span class="verify-pill" style="color:#64748b;background:rgba(100,116,139,0.12)">— 未支持</span>') + '</div>' +
        '<div class="isa-chip-desc">' + P.esc(d.desc) + '</div></div>';
    }).join('');

    var ls = S.status && S.status.languages ? S.status.languages : {};
    P.$('isaLangCards').innerHTML = P.LANG_ORDER.map(function (id) {
      var m = P.meta(id);
      var item = ls[id] || {};
      var mf = item.manifest || null;
      var obs = (S.observedOpt && S.observedOpt[id]) || null;
      var optFeat = obs && obs.optFeatures ? obs.optFeatures : (mf && mf.optFeatures ? mf.optFeatures : (m.optTags || []).join(' · '));
      var tags = (m.optTags || []).map(function (t) { return '<span class="meta-pill" style="font-size:10.5px;padding:2px 7px">' + P.esc(t) + '</span>'; }).join('');
      var cmd = mf && mf.commands && mf.commands.length ? mf.commands.join('\n') : m.runtimeDesc;
      return '<div class="isa-lang-card" style="--lc:' + P.esc(m.color) + '">' +
        '<div style="display:flex;justify-content:space-between;align-items:center">' +
          '<div style="display:flex;align-items:center;gap:8px;font-weight:800;font-size:14px">' + P.monogramHtml(id) + '<span>' + P.esc(m.name) + '</span></div>' + P.engineBadgeHtml(id) +
        '</div>' +
        '<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:5px">' + tags + '</div>' +
        '<div class="isa-feat-line"><strong style="color:#7dd3fc">运行特征：</strong>' + P.esc(optFeat || m.runtimeDesc) + '</div>' +
        (obs && obs.algoUsed ? '<div class="isa-feat-line"><strong style="color:#6ee7b7">最近实测策略：</strong>' + P.esc(obs.algoUsed) + (obs.engine ? '（' + P.esc(obs.engine) + '）' : '') + '</div>' : '') +
        '<div class="cmd-box mono" style="margin-top:8px;font-size:10.5px;white-space:pre-wrap;max-height:78px;overflow:auto">' + P.esc(cmd) + '</div>' +
        '<div class="flex-gap" style="margin-top:9px">' +
          '<button class="btn btn-xs btn-primary-soft" data-isa-src="' + id + '">查看源码与编译配置</button>' +
          '<button class="btn btn-xs btn-ghost" data-isa-build="' + id + '">重新编译</button>' +
          (mf && mf.sizeKB ? '<span class="muted-xs" style="margin-left:auto">' + mf.sizeKB + ' KB</span>' : '') +
        '</div>' +
      '</div>';
    }).join('');

    P.$('isaLangCards').onclick = async function (e) {
      var sb = e.target.closest('[data-isa-src]');
      if (sb) { P.openSourceModal(sb.getAttribute('data-isa-src')); return; }
      var bb = e.target.closest('[data-isa-build]');
      if (bb) {
        var id = bb.getAttribute('data-isa-build');
        if (S.running) { P.toast('测试运行中不能编译，以免干扰计时', 'info'); return; }
        bb.disabled = true; bb.textContent = '编译中...';
        try {
          if (P.buildLanguagesApi) await P.buildLanguagesApi([id]);
          else await P.postJson('/api/build', { langs: [id] });
          if (P.fetchStatus) await P.fetchStatus();
        } catch (err) { P.toast('编译失败：' + err.message, 'error'); }
        renderIsaPanel();
      }
    };
  }

  // ---------------- Bind events ----------------
  function bindEvents() {
    P.$('labModeTabs').addEventListener('click', function (e) {
      var b = e.target.closest('[data-labtab]');
      if (b) switchLabTab(b.getAttribute('data-labtab'));
    });

    P.$('battleLangChips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-blang]');
      if (!b) return;
      var id = b.getAttribute('data-blang');
      if (L.battleLangsMulti[id]) {
        var count = Object.keys(L.battleLangsMulti).filter(function (k) { return L.battleLangsMulti[k]; }).length;
        if (count <= 1) { P.toast('至少保留一种语言', 'info'); return; }
        L.battleLangsMulti[id] = false;
      } else L.battleLangsMulti[id] = true;
      renderBattleLangChips();
      updateBattleEstText();
    });

    P.$('ladderLangChips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-llang]');
      if (!b) return;
      var id = b.getAttribute('data-llang');
      if (L.ladderLangs[id]) {
        var count = Object.keys(L.ladderLangs).filter(function (k) { return L.ladderLangs[k]; }).length;
        if (count <= 1) { P.toast('阶梯实验至少保留一种语言', 'info'); return; }
        L.ladderLangs[id] = false;
      } else L.ladderLangs[id] = true;
      renderBattleLangChips();
    });

    P.$('labDimSeg').addEventListener('click', function (e) {
      var b = e.target.closest('[data-labdim]');
      if (!b) return;
      L.battleDim = b.getAttribute('data-labdim');
      P.$$('#labDimSeg .seg-btn').forEach(function (x) { x.classList.toggle('active', x === b); });
      P.$('labSingleLangWrap').classList.toggle('hidden', L.battleDim !== 'single');
      P.$('labMultiLangWrap').classList.toggle('hidden', L.battleDim !== 'matrix');
      updateBattleAlgoCheckUi();
      updateBattleEstText();
    });

    P.$('battleFocusLang').addEventListener('change', function () { updateBattleAlgoCheckUi(); updateBattleEstText(); });
    P.$('battleAlgoChecks').addEventListener('click', function (e) {
      var b = e.target.closest('[data-balgo]');
      if (!b) return;
      var k = b.getAttribute('data-balgo');
      L.battleAlgos[k] = !L.battleAlgos[k];
      updateBattleAlgoCheckUi();
      updateBattleEstText();
    });
    P.$('pyIntExtraCheck').addEventListener('change', updateBattleEstText);
    P.$('battleRoundsSel').addEventListener('change', updateBattleEstText);
    P.$('battleTimeoutSel').addEventListener('change', updateBattleEstText);

    P.$('btnLabBattleStart').addEventListener('click', startBattle);
    P.$('btnLabBattleCancel').addEventListener('click', function () { cancelLab('battle'); });
    P.$('btnLabCopyN').addEventListener('click', function () {
      var v = P.$('labNumberInput').value;
      if (v.trim()) P.copyText(v.replace(/\s+/g, ''), '实验室大数 ');
    });
    P.$('labNumberInput').addEventListener('input', function () {
      var raw = String(P.$('labNumberInput').value || '').replace(/\s+/g, '');
      var match = (S.status && S.status.algoPresets || []).find(function (p) { return p.N === raw; });
      L.selectedAlgoPresetId = match ? match.id : null;
      renderLabPresets();
    });
    P.$('battleRefFactors').addEventListener('click', function (e) {
      var el = e.target.closest('[data-lab-copy-f]');
      if (el) P.copyText(el.getAttribute('data-lab-copy-f'), '素因子 ');
    });

    P.$('ladderAlgoChecks').addEventListener('click', function (e) {
      var b = e.target.closest('[data-lalgo]');
      if (!b) return;
      var k = b.getAttribute('data-lalgo');
      L.ladderAlgos[k] = !L.ladderAlgos[k];
      b.classList.toggle('active', !!L.ladderAlgos[k]);
    });
    P.$('ladderPresetXsSel').addEventListener('change', function () {
      P.$('ladderXsInput').value = P.$('ladderPresetXsSel').value;
    });
    P.$('btnLadderStart').addEventListener('click', startLadder);
    P.$('btnLadderCancel').addEventListener('click', function () { cancelLab('ladder'); });
    P.$('btnRefreshIsaView').addEventListener('click', async function () {
      if (P.fetchStatus) await P.fetchStatus();
      else { var r = await fetch('/api/status'); S.status = await r.json(); }
      renderIsaPanel();
      P.toast('CPU 指令集与构建信息已刷新', 'success');
    });

    window.addEventListener('resize', function () {
      Object.keys(L.charts).forEach(function (k) {
        if (L.charts[k] && !L.charts[k].isDisposed()) L.charts[k].resize();
      });
    });
  }

  L.refreshFromStatus = function () {
    renderLabPresets();
    renderIsaPanel();
  };

  function initLab() {
    renderLabPresets();
    renderBattleLangChips();
    updateBattleAlgoCheckUi();
    updateBattleEstText();
    renderIsaPanel();
    bindEvents();

    // If status not yet loaded by app.js, fetch for lab metadata
    if (!S.status) {
      fetch('/api/status').then(function (r) { return r.json(); }).then(function (data) {
        S.status = data;
        renderLabPresets();
        renderIsaPanel();
      }).catch(function () {});
    } else {
      renderLabPresets();
      renderIsaPanel();
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initLab);
  else setTimeout(initLab, 0);
})(window.PRIME);
