
'use strict';
(function (P) {
  var R = {};
  P.results = R;

  R.applySummary = function (s, isFinal) {
    if (!s) return;
    s.isFinal = !!isFinal;
    P.state.summary = s;
    P.state.isFinalSummary = !!isFinal;

    if (s.baselineLang && (!P.state.factorDisplayLang || !s.perLang[P.state.factorDisplayLang] || !s.perLang[P.state.factorDisplayLang].factors || !s.perLang[P.state.factorDisplayLang].factors.length)) {
      P.state.factorDisplayLang = s.baselineLang;
    } else if (!P.state.factorDisplayLang) {
      var firstWith = s.entries.find(function (e) { return e.factors && e.factors.length; });
      P.state.factorDisplayLang = firstWith ? firstWith.lang : (s.baselineLang || 'c');
    }

    P.$('resultsSection').classList.remove('hidden');
    P.$('emptyState').classList.add('hidden');

    renderBaselineBanner(s);
    renderPodium(s);
    renderVerifyCards(s);
    renderLeaderboard(s);
    renderFactorSection(s);
    renderInsights(s);

    P.charts.renderAll(s);
    P.charts.renderSummaryExtras(s);

    // Update consoles too since per-language runs completed
    if (P.renderConsoles) P.renderConsoles();
  };

  function renderBaselineBanner(s) {
    var box = P.$('baselineBanner');
    var bId = s.baselineLang;
    if (!bId) {
      box.innerHTML = '<div class="bb-left"><span class="bb-trophy">🏁</span><div><div class="bb-title">本轮暂无有效基准成绩</div><div class="bb-formula">所有程序均超时、失败或校验未通过，请点击下方失败行查看详细原因。</div></div></div>';
      return;
    }
    var bm = P.meta(bId);
    var modeText = s.mode === 'parallel' ? '同屏并行竞速（含 CPU 争用）' : '科学交替赛（独占 CPU）';
    var metricText = s.metricLabel || '中位耗时';

    var pillsHtml = s.entries.filter(function (e) { return e.timeRatio != null; }).map(function (e) {
      var m = P.meta(e.lang);
      var extra = P.esc(m.name + '：' + P.fmtMs(e.selectedMetric) + ' ÷ ' + P.fmtMs(s.baselineMs));
      var shortPill = '<span title="' + extra + '" style="cursor:default">' + P.ratioPillHtml(e.timeRatio, e.speedPercent) + '</span>';
      if (P.state.ratioView === 'percent') {
        return '<span style="display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--text-2)">' + P.esc(m.shortName) + ' ' + shortPill + '</span>';
      }
      return '<span style="display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--text-2)">' + P.esc(m.shortName) + ' ' + shortPill + '</span>';
    }).join('');

    box.innerHTML =
      '<div class="bb-left">' +
        '<span class="bb-trophy">🏆</span>' +
        '<div>' +
          '<div class="bb-title">运行时间最少的基准程序：<span style="color:' + P.esc(bm.color) + '">' + P.esc(bm.name) + '</span>（' + P.esc(metricText) + ' = <span class="mono">' + P.fmtMs(s.baselineMs) + '</span>，记为 1.00×）</div>' +
          '<div class="bb-formula">计算公式：其他程序耗时倍数 = 该程序的' + P.esc(metricText) + ' ÷ ' + P.esc(bm.name) + ' 的 ' + P.fmtMs(s.baselineMs) + '　·　' + P.esc(modeText) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="bb-ratio-examples">' + pillsHtml + '</div>';
  }

  function renderPodium(s) {
    var box = P.$('podiumBox');
    P.$('podiumSubtitle').textContent = '统计口径：' + (s.metricLabel || '中位耗时') + ' · ' + (s.rounds || 1) + ' 轮 ' + (s.mode === 'parallel' ? '并行' : '交替');
    var byRank = {};
    s.entries.forEach(function (e) { if (e.rank > 0) byRank[e.rank] = e; });
    var medals = { 1: '🥇', 2: '🥈', 3: '🥉' };
    var order = [2, 1, 3];

    box.innerHTML = order.map(function (rk) {
      var e = byRank[rk];
      if (!e) {
        return '<div class="podium-slot p' + rk + '"><div class="podium-card" style="opacity:0.35;border-top-color:#64748b">' +
          '<div class="podium-medal">·</div><div class="podium-lang">第 ' + rk + ' 名</div>' +
          '<div class="podium-time">—</div><div class="podium-base">虚位以待</div></div></div>';
      }
      var m = P.meta(e.lang);
      var ratioHtml = e.lang === s.baselineLang
        ? '<span class="ratio-pill gold" title="本程序的' + P.esc(s.metricLabel) + '即当前基准">×1.00' + (P.state.ratioView === 'percent' ? '' : '') + '</span>' +
          (P.state.ratioView === 'percent' ? '<div class="podium-base" style="color:#fde047">相对速度 100%（基准）</div>' : '')
        : P.ratioPillHtml(e.timeRatio, e.speedPercent, s.metricLabel + ' = ' + P.fmtMs(e.selectedMetric));
      var baseSub = '最快 ' + P.fmtMs(e.kernelMs.min, true) + ' · 有效 ' + e.runsOk + '/' + e.runsTotal + ' 轮';
      return '<div class="podium-slot p' + rk + '">' +
        '<div class="podium-card" style="--lc:' + P.esc(m.color) + '">' +
          '<div class="podium-medal">' + medals[rk] + '</div>' +
          '<div class="podium-lang"><span style="color:' + P.esc(m.color) + '">' + P.esc(m.name) + '</span>' + P.engineBadgeHtml(e.lang) + '</div>' +
          '<div class="podium-time">' + P.fmtMs(e.selectedMetric, true) + '</div>' +
          '<div>' + ratioHtml + '</div>' +
          '<div class="podium-base">' + P.esc(baseSub) + '</div>' +
        '</div>' +
        '<div class="podium-step" style="height:' + (rk === 1 ? 24 : rk === 2 ? 14 : 8) + 'px"></div>' +
      '</div>';
    }).join('');
  }

  function renderVerifyCards(s) {
    var goodEntries = s.entries.filter(function (e) { return e.runsOk > 0; });
    var verifiedCount = goodEntries.filter(function (e) { return e.sample && e.verifiedAll !== false && e.runsFailed === 0; }).length;
    // Count langs where all their runs passed verification & ok
    var fullyClean = s.entries.filter(function (e) { return e.runsTotal > 0 && e.runsOk === e.runsTotal && e.runsFailed === 0; }).length;

    // Cross-language consistency vs baseline's canonical factor list
    var baseKey = s.baselineLang && s.perLang[s.baselineLang] ? s.perLang[s.baselineLang].factorKey : '';
    var matchCount = 0;
    goodEntries.forEach(function (e) { if (e.factorKey && e.factorKey === baseKey) matchCount++; });

    var vs = s.verificationSummary || { langsVerified: goodEntries.length, langsSelected: s.entries.length, allRunsVerified: true };
    var card1Cls = vs.allRunsVerified ? 'ok' : (vs.langsVerified > 0 ? 'warn' : 'err');
    var card1Val = vs.allRunsVerified ? '✓ 100% 通过' : (vs.langsVerified + '/' + goodEntries.length + ' 通过');
    var card1Sub = vs.allRunsVerified
      ? '每个有效因子均为素数，且全部乘积经 BigInt 精确重乘等于 N'
      : '存在失败、超时或核验未通过的运行，请查看排行榜对应行的提示';

    var card2Cls = s.factorsIdentical ? 'ok' : 'warn';
    var card2Val = s.factorsIdentical ? ('✓ ' + goodEntries.length + '/' + goodEntries.length + ' 完全一致') : (matchCount + '/' + goodEntries.length + ' 与基准一致');
    var card2Sub = s.factorsIdentical
      ? '所有有有效结果的语言给出了完全相同的升序素因子序列（含重数）'
      : '部分语言无有效结果或因子序列不同，点击行查看具体因子列表';

    var card3Cls = s.rhoStepsIdentical ? 'ok' : 'warn';
    var card3Val = s.rhoStepsIdentical
      ? (s.rhoStepsValue != null ? P.fmtNum(s.rhoStepsValue) + ' 步' : '纯素数 / 试除完成')
      : '步数存在差异';
    var card3Sub = s.rhoStepsIdentical
      ? (s.rhoStepsValue > 0 ? '所有语言执行完全相同的 Pollard ρ 迭代次数，算法运气差异 = 0' : '本次输入无需 Pollard 迭代即完成（如大素数直接通过素性测试或小素数试除）')
      : '少数语言提前失败/超时会导致统计步数不同';

    var factorProfile = s.baselineLang && s.perLang[s.baselineLang] ? s.perLang[s.baselineLang].factorDigits : [];
    var card4Sub = factorProfile.length
      ? '分解得到 ' + factorProfile.length + ' 个素因子（含重数），位数分布：[' + factorProfile.join(', ') + ']'
      : '尚未产生分解结果';

    P.$('verifyCards').innerHTML =
      '<div class="stat-card"><div class="stat-label">① 独立数学核验</div><div class="stat-value ' + card1Cls + '">' + card1Val + '</div><div class="stat-sub">' + P.esc(card1Sub) + '</div></div>' +
      '<div class="stat-card"><div class="stat-label">② 跨语言结果一致性</div><div class="stat-value ' + card2Cls + '">' + card2Val + '</div><div class="stat-sub">' + P.esc(card2Sub) + '</div></div>' +
      '<div class="stat-card"><div class="stat-label">' + (s.stepAlignmentRequired === false ? '③ 策略自主与迭代规模' : '③ Pollard 迭代步数对齐') + '</div><div class="stat-value ' + (s.stepAlignmentRequired === false ? 'ok' : card3Cls) + '" style="font-family:var(--mono)">' + P.esc(s.stepAlignmentRequired === false ? (goodEntries.length ? goodEntries.length + ' 路算法组合' : card3Val) : card3Val) + '</div><div class="stat-sub">' + P.esc(s.stepAlignmentRequired === false ? 'v2 规则允许各语言自选批大小与 P-1/Pollard/ECM 组合，步数不再强制对齐' : card3Sub) + '</div></div>' +
      '<div class="stat-card"><div class="stat-label">④ 规模与因子结构</div><div class="stat-value mono">' + s.digits + ' 位 · ' + s.bits + ' bit</div><div class="stat-sub">' + P.esc(card4Sub) + '</div></div>';
  }

  function sparklineSvg(roundTimes, color) {
    var rts = (roundTimes || []).slice().sort(function (a, b) { return a.round - b.round; });
    if (!rts.length) return '<span class="muted-xs">—</span>';
    var maxV = 0;
    rts.forEach(function (rt) { if (rt.kernelMs != null && rt.kernelMs > maxV) maxV = rt.kernelMs; });
    if (maxV <= 0) maxV = 1;
    var W = 132, H = 34;
    var coords = [];
    var circles = [];
    rts.forEach(function (rt, i) {
      var x = rts.length === 1 ? W / 2 : (8 + (W - 16) * (i / (rts.length - 1)));
      var val = rt.kernelMs != null ? rt.kernelMs : maxV;
      var y = 30 - 24 * (val / (maxV * 1.12));
      if (rt.kernelMs == null) y = 31;
      coords.push(x.toFixed(1) + ',' + y.toFixed(1));
      var tip = '第 ' + rt.round + ' 轮：' + (rt.kernelMs != null ? P.fmtMs(rt.kernelMs) : (rt.error || '失败'));
      circles.push('<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="3" fill="' + (rt.kernelMs != null ? color : '#f43f5e') + '"><title>' + P.esc(tip) + '</title></circle>');
    });
    return '<svg class="sparkline" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' +
      '<polyline points="' + coords.join(' ') + '" fill="none" stroke="' + color + '" stroke-width="1.8" stroke-opacity="0.85"/>' +
      circles.join('') + '</svg>';
  }

  function sortEntries(entries) {
    var key = P.state.sort.key, dir = P.state.sort.dir;
    var arr = entries.slice();
    function val(e) {
      switch (key) {
        case 'metric': return e.selectedMetric != null ? e.selectedMetric : Infinity;
        case 'ratio': return e.timeRatio != null ? e.timeRatio : Infinity;
        case 'cv': return e.runsOk > 1 ? e.kernelMs.cv : Infinity;
        case 'external': return e.externalMs && e.runsOk > 0 ? e.externalMs.median : Infinity;
        case 'throughput': return e.nsPerRhoStep > 0 ? e.nsPerRhoStep : Infinity;
        default: return e.rank > 0 ? e.rank : Infinity;
      }
    }
    arr.sort(function (a, b) {
      var va = val(a), vb = val(b);
      if (va === vb) return P.LANG_ORDER.indexOf(a.lang) - P.LANG_ORDER.indexOf(b.lang);
      if (va === Infinity) return 1;
      if (vb === Infinity) return -1;
      return (va < vb ? -1 : 1) * dir;
    });
    return arr;
  }

  R.renderLeaderboardOnly = function (s) { renderLeaderboard(s || P.state.summary); };

  function renderLeaderboard(s) {
    if (!s) return;
    P.$('tableTimestamp').textContent = (s.isFinal ? '已完成' : '实时更新中') + ' · 基准口径：' + s.metricLabel + ' · ' + (s.cancelled ? '（已手动终止）' : '');
    var entries = sortEntries(s.entries);
    var body = P.$('leaderboardBody');
    body.innerHTML = entries.map(function (e) {
      var m = P.meta(e.lang);
      var rankHtml = e.rank > 0 ? '<span class="rank-badge r' + e.rank + '">' + e.rank + '</span>' : '<span class="rank-badge">—</span>';
      var timeMain = e.selectedMetric != null ? P.fmtMs(e.selectedMetric, true) : (e.runsFailed > 0 ? '<span style="color:#fda4af;font-size:14px">超时 / 失败</span>' : '等待中');
      var timeSub = e.runsOk > 0
        ? ('min ' + P.fmtMs(e.kernelMs.min) + ' · max ' + P.fmtMs(e.kernelMs.max))
        : ((e.roundTimes && e.roundTimes[0] && e.roundTimes[0].error) ? String(e.roundTimes[0].error).slice(0, 26) : '尚无有效轮次');
      var cvStr = e.runsOk > 1 ? (e.kernelMs.cv * 100).toFixed(1) + '%' : (e.runsOk === 1 ? '单轮' : '—');
      var extMain = e.runsOk > 0 ? P.fmtMs(e.externalMs.median, true) : '—';
      var extSub = e.runsOk > 0 ? '启动开销 ~' + P.fmtMs(e.startupGapMs, true) : '';
      var nsStr = e.nsPerRhoStep > 0 ? e.nsPerRhoStep.toFixed(1) + ' ns/步' : (e.algoUsed ? String(e.algoUsed).slice(0, 16) : (e.runsOk > 0 ? '直接分解' : '—'));
      var nsSub = e.algoUsed ? ('算法：' + String(e.algoUsed).slice(0, 22)) : (e.rhoStepsMedian > 0 ? '总步数 ' + P.fmtNum(e.rhoStepsMedian) : (e.runsOk > 0 ? '无需 Pollard' : ''));
      var verifyHtml = e.runsOk > 0
        ? '<span class="verify-pill ok" title="因子乘积等于 N，且通过独立素性测试">✓ 已核验</span>'
        : '<span class="verify-pill bad">✗ 未通过</span>';

      return '<tr data-lang="' + e.lang + '" title="算法：' + P.esc(e.algoUsed || '') + '&#10;硬件/优化特征：' + P.esc(e.optFeatures || '') + '">' +
        '<td>' + rankHtml + '</td>' +
        '<td><div class="lb-lang-cell">' + P.monogramHtml(e.lang) +
          '<div><div style="font-weight:700">' + P.esc(m.name) + '</div>' +
          '<div style="display:flex;gap:6px;align-items:center;margin-top:3px">' + P.engineBadgeHtml(e.lang) + '<span class="muted-xs">预热 ' + (e.sample ? e.sample.warmup : 0) + '</span></div></div>' +
        '</div></td>' +
        '<td><div class="lb-time-main">' + timeMain + '</div><div class="lb-sub">' + P.esc(timeSub) + '</div></td>' +
        '<td>' + (e.lang === s.baselineLang && e.timeRatio != null
          ? (P.state.ratioView === 'percent' ? '<span class="ratio-pill gold">100.0%</span>' : '<span class="ratio-pill gold" title="当前运行时间最少的基准程序">×1.00</span>')
          : P.ratioPillHtml(e.timeRatio, e.speedPercent, '耗时 ' + P.fmtMs(e.selectedMetric))) + '</td>' +
        '<td>' + sparklineSvg(e.roundTimes, m.color) + '<div class="lb-sub">' + e.runsOk + '/' + e.runsTotal + ' 轮有效</div></td>' +
        '<td class="mono">' + P.esc(cvStr) + '</td>' +
        '<td><div class="mono" style="font-weight:700">' + P.esc(extMain) + '</div><div class="lb-sub">' + P.esc(extSub) + '</div></td>' +
        '<td><div class="mono">' + P.esc(nsStr) + '</div><div class="lb-sub">' + P.esc(nsSub) + '</div></td>' +
        '<td>' + verifyHtml + '</td>' +
      '</tr>';
    }).join('');

    // Sort indicator arrows
    P.$$('#leaderboardTable th.sortable').forEach(function (th) {
      var base = th.getAttribute('data-base-label') || th.textContent.replace(/[ ↑↓]+$/g, '');
      th.setAttribute('data-base-label', base);
      var active = th.getAttribute('data-sort') === P.state.sort.key;
      th.textContent = base + (active ? (P.state.sort.dir > 0 ? ' ↑' : ' ↓') : '');
      th.style.color = active ? '#7dd3fc' : '';
    });
  }

  function renderFactorSection(s) {
    var tabs = P.$('factorLangTabs');
    tabs.innerHTML = s.entries.filter(function (e) { return e.runsOk > 0; }).map(function (e) {
      var m = P.meta(e.lang);
      return '<button class="flt' + (e.lang === P.state.factorDisplayLang ? ' active' : '') + '" data-flt-lang="' + e.lang + '" style="--lc:' + P.esc(m.color) + '">' + P.esc(m.shortName) + '</button>';
    }).join('');

    var goodCount = s.entries.filter(function (e) { return e.runsOk > 0; }).length;
    P.$('factorConsistencyLabel').textContent = s.factorsIdentical
      ? ('✓ ' + goodCount + ' 个语言返回的素因子完全一致（切换标签查看各自返回结果）')
      : '⚠ 部分语言无结果或结果存在差异，可切换下方标签查看各自返回的因子列表';
    P.$('factorConsistencyLabel').style.color = s.factorsIdentical ? '#6ee7b7' : '#fcd34d';

    P.$('eqNumberMeta').textContent = s.digits + ' 位 · ' + s.bits + ' bit';
    P.$('bigNDisplay').textContent = P.group4(s.number);

    var entry = s.perLang[P.state.factorDisplayLang];
    var factors = entry && entry.factors && entry.factors.length ? entry.factors : [];
    if (factors.length) {
      P.$('factorChips').innerHTML = factors.map(function (f) {
        return '<button class="factor-chip" data-copy-factor="' + P.esc(f) + '" title="素因子位数：' + String(f).length + ' 位 · 点击复制完整数值"><span>' + P.esc(f) + '</span><span class="fd">' + String(f).length + '位</span></button>';
      }).join('');
    } else {
      P.$('factorChips').innerHTML = '<span class="muted-sm">该语言暂无有效分解结果，请切换其他语言标签查看。</span>';
    }
  }

  function renderInsights(s) {
    var grid = P.$('insightsGrid');
    var items = (s.insights || []).slice();
    // Append execution-model educational card tied to actual numbers
    var cEntry = s.perLang.c || s.perLang.rust || s.perLang.asm;
    var pyEntry = s.perLang.python;
    if (cEntry && pyEntry && cEntry.selectedMetric && pyEntry.selectedMetric) {
      var r = pyEntry.selectedMetric / cEntry.selectedMetric;
      items.push({
        icon: '📚',
        title: '联系语言特性：为什么解释型慢在循环？',
        text: '本题中 ' + P.meta(pyEntry.lang).name + ' 的核心耗时约为 ' + P.meta(cEntry.lang).name + ' 的 ' + P.fmtRatioNum(r) + ' 倍。两者的大整数乘法底层都可能调用高度优化的 C/C++ 代码，但外层上百万次循环在 C 中是指令流水，在 CPython 中是逐条分派的字节码；JIT 语言（Java/JS）则通过预热将热点循环编译成机器码来弥补这一差距。',
      });
    }
    grid.innerHTML = items.map(function (it) {
      return '<div class="insight-item"><div class="insight-icon">' + P.esc(it.icon || '💡') + '</div><div><div class="insight-title">' + P.esc(it.title) + '</div><div class="insight-text">' + P.esc(it.text) + '</div></div></div>';
    }).join('');
  }

  // Detail Modal
  R.openDetailModal = function (lang) {
    P.state.detailOpenLang = lang;
    var m = P.meta(lang);
    P.$('detailModalTitle').innerHTML = '<span style="color:' + P.esc(m.color) + '">' + P.esc(m.name) + '</span> · 深度运行详情';
    P.$('detailModalSub').textContent = m.runtimeDesc || '';

    var s = P.state.summary;
    var entry = s && s.perLang ? s.perLang[lang] : null;

    // Gather benchmark round results for this language
    var benchRuns = [];
    var roundKeys = Object.keys(P.state.runResultsByRound || {}).map(Number).sort(function (a, b) { return a - b; });
    roundKeys.forEach(function (rk) {
      var rr = P.state.runResultsByRound[rk];
      if (rr && rr[lang]) benchRuns.push(rr[lang]);
    });
    var standalones = (P.state.standaloneHistory && P.state.standaloneHistory[lang]) || [];

    var factors = [];
    var lastGoodRun = null;
    var allRunsChrono = benchRuns.concat(standalones);
    for (var i = allRunsChrono.length - 1; i >= 0; i--) {
      var rr2 = allRunsChrono[i];
      if (rr2.ok && rr2.factors && rr2.factors.length) {
        if (rr2.number && P.state.summary && String(rr2.number) !== String(P.state.summary.number)) {
          // still usable, show note below
        }
        factors = rr2.factors.map(String);
        lastGoodRun = rr2;
        break;
      }
    }
    if (!factors.length && entry && entry.factors) factors = entry.factors.map(String);

    var topStatsHtml;
    if (entry && entry.runsOk > 0) {
      topStatsHtml =
        '<div class="stat-cards-grid" style="padding:0">' +
          statBox('核心中位耗时', P.fmtMs(entry.kernelMs.median, true), '最快 ' + P.fmtMs(entry.kernelMs.min) + ' · 最慢 ' + P.fmtMs(entry.kernelMs.max)) +
          statBox('耗时倍数', '×' + (entry.timeRatio != null ? Number(entry.timeRatio).toFixed(3) : '—'), '基准语言：' + (s.baselineLang ? P.meta(s.baselineLang).name : '-')) +
          statBox('外部端到端中位', P.fmtMs(entry.externalMs.median, true), '进程启动/运行时开销差 ~' + P.fmtMs(entry.startupGapMs, true)) +
          statBox('单步平均成本', entry.nsPerRhoStep > 0 ? entry.nsPerRhoStep.toFixed(2) + ' ns' : '—', entry.rhoStepsMedian > 0 ? 'rhoSteps = ' + P.fmtNum(entry.rhoStepsMedian) : '未触发 Pollard') +
        '</div>';
    } else if (lastGoodRun) {
      topStatsHtml =
        '<div class="stat-cards-grid" style="padding:0">' +
          statBox('最近一次核心耗时', P.fmtMs(lastGoodRun.kernelMs, true), '独立单次运行结果') +
          statBox('外部端到端耗时', P.fmtMs(lastGoodRun.externalMs, true), '含进程创建与运行时启动') +
          statBox('预热次数', String(lastGoodRun.warmup), '正式计时器之外执行') +
          statBox('Pollard 迭代步数', P.fmtNum(lastGoodRun.rhoSteps || 0), 'mrTests=' + (lastGoodRun.mrTests || 0)) +
        '</div>';
    } else {
      topStatsHtml = '<div class="sweep-note">暂无该语言的有效成绩。可点击下方「单独再跑一次当前 N」立即测试。</div>';
    }

    var facHtml = factors.length
      ? '<h3 style="margin:14px 0 6px;font-size:14px">素因子列表（共 ' + factors.length + ' 个，含重数 · 点击复制）</h3><div class="detail-factors">' +
        factors.map(function (f) {
          return '<button class="factor-chip" data-copy-fac="' + P.esc(f) + '"><span>' + P.esc(f) + '</span><span class="fd">' + String(f).length + '位</span></button>';
        }).join('') + '</div>'
      : '';

    var roundTableHtml = '';
    if (benchRuns.length) {
      roundTableHtml = '<h3 style="margin:14px 0 6px;font-size:14px">批量对决逐轮记录</h3><div style="overflow-x:auto"><table class="mini-table"><thead><tr><th>轮次</th><th>核心耗时</th><th>进程内全程</th><th>外部端到端</th><th>预热</th><th>rhoSteps</th><th>mrTests</th><th>gcdCalls</th><th>状态</th></tr></thead><tbody>' +
        benchRuns.map(function (r, idx) {
          var st = r.ok && r.verified ? '<span style="color:#6ee7b7">✓ 通过</span>' : '<span style="color:#fda4af">' + P.esc(r.error || r.verifyError || '失败') + '</span>';
          return '<tr><td>' + (r.round != null ? r.round : idx + 1) + '</td><td>' + (r.ok ? P.fmtMs(r.kernelMs) : '—') + '</td><td>' + (r.ok ? P.fmtMs(r.totalMs) : '—') + '</td><td>' + P.fmtMs(r.externalMs) + '</td><td>' + (r.warmup || 0) + '</td><td>' + (r.rhoSteps != null ? P.fmtNum(r.rhoSteps) : '—') + '</td><td>' + (r.mrTests || 0) + '</td><td>' + (r.gcdCalls || 0) + '</td><td>' + st + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }

    var standTableHtml = '';
    if (standalones.length) {
      standTableHtml = '<h3 style="margin:14px 0 6px;font-size:14px">独立控制台调用记录（最近 ' + standalones.length + ' 次）</h3><div style="overflow-x:auto"><table class="mini-table"><thead><tr><th>#</th><th>核心耗时</th><th>外部端到端</th><th>预热</th><th>因子个数</th><th>输入位数</th><th>状态</th></tr></thead><tbody>' +
        standalones.slice().reverse().map(function (r, i) {
          var st = r.ok && r.verified ? '<span style="color:#6ee7b7">✓</span>' : '<span style="color:#fda4af">' + P.esc(r.error || '失败') + '</span>';
          return '<tr><td>' + (standalones.length - i) + '</td><td>' + (r.ok ? P.fmtMs(r.kernelMs) : '—') + '</td><td>' + P.fmtMs(r.externalMs) + '</td><td>' + (r.warmup || 0) + '</td><td>' + (r.factors ? r.factors.length : 0) + '</td><td>' + (r.numberDigits || '—') + '</td><td>' + st + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }

    var rawTarget = lastGoodRun || (benchRuns.length ? benchRuns[benchRuns.length - 1] : (entry && entry.sample) || null);
    var rawHtml = rawTarget ? '<h3 style="margin:14px 0 6px;font-size:14px">最近一次原始返回 JSON</h3><pre class="raw-pre">' + P.esc(JSON.stringify(rawTarget, null, 2)) + '</pre>' : '';
    var cmdHtml = rawTarget && rawTarget.command ? '<div class="muted-xs" style="margin-top:10px">执行命令（示意）：</div><div class="cmd-box">' + P.esc(rawTarget.command) + '</div>' : '';

    P.$('detailModalBody').innerHTML =
      '<div style="margin-bottom:10px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">' +
        P.engineBadgeHtml(lang) +
        '<span class="muted-sm">' + P.esc(m.runtimeDesc || '') + '</span>' +
      '</div>' +
      topStatsHtml + facHtml + roundTableHtml + standTableHtml + cmdHtml + rawHtml +
      '<div class="flex-gap" style="margin-top:16px">' +
        '<button class="btn btn-primary-soft btn-sm" id="btnDetailRunSingle">▶ 单独再跑一次当前 N</button>' +
        '<button class="btn btn-ghost btn-sm" id="btnDetailOpenSource">&lt;/&gt; 查看 ' + P.esc(m.shortName) + ' 源代码</button>' +
      '</div>';

    var body = P.$('detailModalBody');
    body.onclick = function (ev) {
      var chip = ev.target.closest('[data-copy-fac]');
      if (chip) { P.copyText(chip.getAttribute('data-copy-fac'), '素因子 '); return; }
      if (ev.target.closest('#btnDetailRunSingle')) {
        if (typeof P.runSingleLanguage === 'function') P.runSingleLanguage(lang);
        return;
      }
      if (ev.target.closest('#btnDetailOpenSource')) {
        P.closeModal('detailModal');
        if (typeof P.openSourceModal === 'function') P.openSourceModal(lang);
      }
    };

    P.openModal('detailModal');
  };

  function statBox(label, val, sub) {
    return '<div class="stat-card"><div class="stat-label">' + P.esc(label) + '</div><div class="stat-value mono">' + P.esc(val) + '</div><div class="stat-sub">' + P.esc(sub || '') + '</div></div>';
  }

  R.bindResultInteractions = function () {
    P.$('leaderboardBody').addEventListener('click', function (e) {
      var tr = e.target.closest('tr[data-lang]');
      if (tr) R.openDetailModal(tr.getAttribute('data-lang'));
    });
    P.$$('th.sortable').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.getAttribute('data-sort');
        if (P.state.sort.key === k) P.state.sort.dir *= -1;
        else { P.state.sort.key = k; P.state.sort.dir = 1; }
        renderLeaderboard(P.state.summary);
      });
    });
    P.$('ratioViewToggle').addEventListener('click', function (e) {
      var b = e.target.closest('[data-vt]');
      if (!b) return;
      P.state.ratioView = b.getAttribute('data-vt');
      P.$$('#ratioViewToggle .vt-btn').forEach(function (btn) { btn.classList.toggle('active', btn === b); });
      if (P.state.summary) {
        renderBaselineBanner(P.state.summary);
        renderPodium(P.state.summary);
        renderLeaderboard(P.state.summary);
      }
    });
    P.$('btnToggleLogBar').addEventListener('click', function () {
      P.state.logBar = !P.state.logBar;
      P.$('btnToggleLogBar').textContent = '对数刻度：' + (P.state.logBar ? '开' : '关');
      if (P.state.summary) P.charts.renderAll(P.state.summary);
    });
    P.$('btnToggleLogThree').addEventListener('click', function () {
      P.state.logThree = !P.state.logThree;
      P.$('btnToggleLogThree').textContent = '对数刻度：' + (P.state.logThree ? '开' : '关');
      if (P.state.summary) P.charts.renderAll(P.state.summary);
    });
    P.$('factorLangTabs').addEventListener('click', function (e) {
      var b = e.target.closest('[data-flt-lang]');
      if (!b) return;
      P.state.factorDisplayLang = b.getAttribute('data-flt-lang');
      if (P.state.summary) {
        renderFactorSection(P.state.summary);
        P.charts.renderSummaryExtras(P.state.summary);
      }
    });
    P.$('factorChips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-copy-factor]');
      if (b) P.copyText(b.getAttribute('data-copy-factor'), '素因子 ');
    });
    P.$('btnCopyN').addEventListener('click', function () {
      var s = P.state.summary ? P.state.summary.number : P.$('numberInput').value.trim();
      P.copyText(s, '原始大数 N ');
    });
    P.$('btnCopyProduct').addEventListener('click', function () {
      var chips = P.$$('#factorChips [data-copy-factor]').map(function (c) { return c.getAttribute('data-copy-factor'); });
      if (chips.length) P.copyText(chips.join(' * '), '分解式 ');
      else P.toast('暂无可复制的分解结果', 'info');
    });
  };
})(window.PRIME);
