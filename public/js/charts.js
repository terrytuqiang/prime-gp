
'use strict';
(function (P) {
  var chartsApi = {};
  P.charts = chartsApi;

  var TEXT_STYLE = { fontFamily: '"Inter", "PingFang SC", "Microsoft YaHei", sans-serif' };

  function axisStyle(extra) {
    return Object.assign({
      axisLine: { lineStyle: { color: 'rgba(148,163,184,0.22)' } },
      axisTick: { show: false },
      axisLabel: { color: '#8fa2c0', fontSize: 11, fontFamily: '"JetBrains Mono", "Microsoft YaHei", monospace' },
      splitLine: { lineStyle: { color: 'rgba(148,163,184,0.07)' } },
      nameTextStyle: { color: '#64748b', fontSize: 11 },
    }, extra || {});
  }

  function tipStyle(extra) {
    return Object.assign({
      backgroundColor: 'rgba(10, 17, 34, 0.96)',
      borderColor: 'rgba(56, 189, 248, 0.3)',
      borderWidth: 1,
      padding: [9, 12],
      textStyle: { color: '#e2e8f0', fontSize: 12, fontFamily: '"Inter", "Microsoft YaHei", sans-serif' },
      confine: true,
    }, extra || {});
  }

  function ensureChart(id) {
    var el = P.$(id);
    if (!el || typeof echarts === 'undefined') return null;
    if (P.state.charts[id] && !P.state.charts[id].isDisposed()) {
      var c = P.state.charts[id];
      if (el.clientWidth > 0 && el.clientHeight > 0) c.resize();
      return c;
    }
    var chart = echarts.init(el, null, { renderer: 'canvas' });
    P.state.charts[id] = chart;
    if (typeof ResizeObserver !== 'undefined') {
      var ro = new ResizeObserver(function () {
        if (chart && !chart.isDisposed() && el.clientWidth > 0 && el.clientHeight > 0) chart.resize();
      });
      ro.observe(el);
    }
    return chart;
  }
  chartsApi.ensureChart = ensureChart;

  function showEmpty(id, text) {
    var chart = ensureChart(id);
    if (!chart) return;
    chart.clear();
    chart.setOption({
      textStyle: TEXT_STYLE,
      graphic: [{
        type: 'text', left: 'center', top: 'middle',
        style: { text: text || '运行对决后，这里将呈现实时可视化图表', fill: '#64748b', fontSize: 13, fontFamily: '"Microsoft YaHei", sans-serif' },
      }],
      xAxis: { show: false }, yAxis: { show: false }, series: [],
    }, true);
  }
  chartsApi.showEmpty = showEmpty;

  chartsApi.initPlaceholders = function () {
    showEmpty('chartRatioBar', '完成任意一轮对决后展示 · 支持线性 / 对数切换');
    showEmpty('chartRounds', '多轮对决后展示每轮核心耗时走势');
    showEmpty('chartThreeLevels', '对比：核心算法耗时 / 进程内全程 / 外部进程端到端');
    showEmpty('chartThroughput', '完成对决后展示每秒 Pollard 迭代吞吐');
    showEmpty('chartFactorTreemap', '素因子面积图（面积对应素因子的十进制位数）');
    showEmpty('chartFactorHist', '素因子位数分布直方图');
    showEmpty('chartSweepLines', '点击上方「开始规模扫描」验证 O(√p) 复杂度曲线');
    showEmpty('chartSweepHeatmap', '扫描倍数热力矩阵（颜色按 log10(倍数) 映射）');
  };

  function hexToRgba(hex, alpha) {
    var h = hex.replace('#', '');
    var r = parseInt(h.substring(0, 2), 16), g = parseInt(h.substring(2, 4), 16), b = parseInt(h.substring(4, 6), 16);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
  }
  chartsApi.hexToRgba = hexToRgba;

  function langGradient(id, horizontal) {
    var m = P.meta(id);
    return new echarts.graphic.LinearGradient(horizontal ? 1 : 0, horizontal ? 0 : 0, horizontal ? 0 : 1, horizontal ? 0 : 1, [
      { offset: 0, color: m.color },
      { offset: 1, color: m.color2 || m.color },
    ]);
  }
  chartsApi.langGradient = langGradient;

  chartsApi.renderAll = function (s) {
    if (!s) return;
    renderRatioBar(s);
    renderRoundsChart(s);
    renderThreeLevels(s);
    renderThroughput(s);
  };
  chartsApi.renderSummaryExtras = function (s) {
    if (!s) return;
    renderFactorShowcaseCharts(s);
  };

  function renderRatioBar(s) {
    var chart = ensureChart('chartRatioBar');
    if (!chart) return;
    var entries = s.entries.filter(function (e) { return e.selectedMetric != null; });
    if (!entries.length) { showEmpty('chartRatioBar', '暂无有效成绩'); return; }

    // Horizontal bars: fastest at top
    var sorted = entries.slice().sort(function (a, b) { return a.selectedMetric - b.selectedMetric; });
    var useLog = !!P.state.logBar;
    var data = sorted.map(function (e) {
      var val = Math.max(e.selectedMetric, 0.0001);
      return {
        value: val,
        itemStyle: { color: langGradient(e.lang, true), borderRadius: [0, 8, 8, 0] },
        entry: e,
      };
    });

    var labelFormatter = function (p) {
      var e = p.data.entry;
      return P.fmtMs(e.selectedMetric, true) + '   (×' + P.fmtRatioNum(e.timeRatio) + ')';
    };

    chart.clear();
    chart.setOption({
      textStyle: TEXT_STYLE,
      animationDuration: 500,
      grid: { left: 105, right: 135, top: 34, bottom: 36 },
      tooltip: tipStyle({
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: function (params) {
          var e = params[0].data.entry;
          return '<strong>' + P.esc(P.meta(e.lang).name) + '</strong>（' + P.esc(P.meta(e.lang).engineLabel) + '）<br/>' +
            s.metricLabel + '：<b>' + P.fmtMs(e.selectedMetric) + '</b><br/>' +
            '相对基准倍数：<b style="color:#fde047">×' + Number(e.timeRatio).toFixed(4) + '</b><br/>' +
            '最快单次：' + P.fmtMs(e.kernelMs.min) + ' · 端到端中位：' + P.fmtMs(e.externalMs.median);
        },
      }),
      xAxis: axisStyle(useLog ? {
        type: 'log',
        name: '核心耗时 (ms，对数刻度)',
      } : {
        type: 'value',
        min: 0,
        name: '核心耗时 (ms)',
      }),
      yAxis: axisStyle({
        type: 'category',
        data: sorted.map(function (e) { return P.meta(e.lang).shortName; }),
        axisLabel: { color: '#cbd5e1', fontWeight: 700, fontSize: 12 },
        splitLine: { show: false },
      }),
      series: [{
        type: 'bar',
        barMaxWidth: 34,
        data: data,
        label: { show: true, position: 'right', formatter: labelFormatter, color: '#e2e8f0', fontWeight: 700, fontFamily: '"JetBrains Mono", monospace', fontSize: 11.5 },
        markLine: {
          symbol: 'none',
          lineStyle: { color: '#facc15', type: 'dashed', width: 1.6 },
          label: { color: '#fde047', fontSize: 11, formatter: '基准 ×1.00' },
          data: [{ xAxis: Math.max(s.baselineMs, 0.0001) }],
        },
      }],
    }, true);
  }

  function renderRoundsChart(s) {
    var chart = ensureChart('chartRounds');
    if (!chart) return;
    var maxR = s.rounds || 1;
    var roundsPresent = {};
    s.entries.forEach(function (e) {
      (e.roundTimes || []).forEach(function (rt) { roundsPresent[rt.round] = true; });
    });
    var xs = [];
    for (var r = 1; r <= maxR; r++) if (roundsPresent[r]) xs.push(r);
    if (!xs.length) xs = [1];
    var xLabels = xs.map(function (r) { return '第 ' + r + ' 轮'; });

    var series = s.entries.filter(function (e) { return e.runsOk > 0; }).map(function (e) {
      var m = P.meta(e.lang);
      var mapByRound = {};
      (e.roundTimes || []).forEach(function (rt) { mapByRound[rt.round] = rt; });
      return {
        name: m.shortName,
        type: 'line',
        connectNulls: false,
        symbol: 'circle',
        symbolSize: 8,
        lineStyle: { width: 2.5, color: m.color },
        itemStyle: { color: m.color, borderColor: '#0b1222', borderWidth: 2 },
        emphasis: { focus: 'series' },
        data: xs.map(function (r) {
          var rt = mapByRound[r];
          return rt && rt.kernelMs != null ? rt.kernelMs : null;
        }),
      };
    });

    chart.clear();
    chart.setOption({
      textStyle: TEXT_STYLE,
      color: s.entries.map(function (e) { return P.meta(e.lang).color; }),
      legend: { top: 6, right: 14, textStyle: { color: '#a9b7d0', fontSize: 11 }, itemWidth: 16, itemHeight: 9 },
      grid: { left: 66, right: 30, top: 46, bottom: 40 },
      tooltip: tipStyle({
        trigger: 'axis',
        formatter: function (params) {
          if (!params.length) return '';
          var html = '<strong>' + P.esc(params[0].axisValue) + '</strong><br/>';
          params.sort(function (a, b) { return (a.value || 0) - (b.value || 0); }).forEach(function (p) {
            html += '<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:' + p.color + ';margin-right:6px"></span>' +
              P.esc(p.seriesName) + '：<b class="mono">' + (p.value != null ? P.fmtMs(p.value) : '失败/未运行') + '</b><br/>';
          });
          return html;
        },
      }),
      xAxis: axisStyle({ type: 'category', data: xLabels, boundaryGap: false }),
      yAxis: axisStyle({ type: 'value', name: '核心耗时 (ms)', min: 0 }),
      series: series,
    }, true);
  }

  function renderThreeLevels(s) {
    var chart = ensureChart('chartThreeLevels');
    if (!chart) return;
    var entries = s.entries.filter(function (e) { return e.runsOk > 0; });
    if (!entries.length) { showEmpty('chartThreeLevels', '暂无有效成绩'); return; }
    var useLog = !!P.state.logThree;

    chart.clear();
    chart.setOption({
      textStyle: TEXT_STYLE,
      legend: { top: 6, right: 14, textStyle: { color: '#a9b7d0', fontSize: 11 } },
      grid: { left: 70, right: 24, top: 48, bottom: 38 },
      tooltip: tipStyle({
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: function (params) {
          if (!params.length) return '';
          var e = entries[params[0].dataIndex];
          var html = '<strong>' + P.esc(P.meta(e.lang).name) + '</strong>（' + P.esc(P.meta(e.lang).engineLabel) + '）<br/>';
          params.forEach(function (p) {
            html += p.marker + P.esc(p.seriesName) + '：<b>' + P.fmtMs(p.value) + '</b><br/>';
          });
          html += '<span style="color:#94a3b8;font-size:11px">其中进程启动与运行时加载差约：' + P.fmtMs(e.startupGapMs) + '</span>';
          return html;
        },
      }),
      xAxis: axisStyle({ type: 'category', data: entries.map(function (e) { return P.meta(e.lang).shortName; }) }),
      yAxis: axisStyle(useLog
        ? { type: 'log', name: '耗时 ms (对数)' }
        : { type: 'value', min: 0, name: '耗时 (ms)' }),
      series: [
        { name: '核心分解耗时', type: 'bar', barMaxWidth: 26, itemStyle: { color: '#38bdf8', borderRadius: [5, 5, 0, 0] }, data: entries.map(function (e) { return Math.max(e.kernelMs.median, 0.00001); }) },
        { name: '进程内全程(含预热)', type: 'bar', barMaxWidth: 26, itemStyle: { color: '#a78bfa', borderRadius: [5, 5, 0, 0] }, data: entries.map(function (e) { return Math.max(e.totalMs.median, 0.00001); }) },
        { name: '外部进程端到端', type: 'bar', barMaxWidth: 26, itemStyle: { color: '#fb923c', borderRadius: [5, 5, 0, 0] }, data: entries.map(function (e) { return Math.max(e.externalMs.median, 0.00001); }) },
      ],
    }, true);
  }

  function renderThroughput(s) {
    var chart = ensureChart('chartThroughput');
    if (!chart) return;
    var entries = s.entries.filter(function (e) { return e.runsOk > 0 && e.stepsPerSecMillion > 0; })
      .sort(function (a, b) { return a.stepsPerSecMillion - b.stepsPerSecMillion; });
    if (!entries.length) {
      showEmpty('chartThroughput', '本题无需 Pollard 迭代（纯素数或试除即完成），请查看三层耗时对比');
      return;
    }
    chart.clear();
    chart.setOption({
      textStyle: TEXT_STYLE,
      grid: { left: 105, right: 95, top: 20, bottom: 38 },
      tooltip: tipStyle({
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: function (params) {
          var e = entries[params[0].dataIndex];
          return '<strong>' + P.esc(P.meta(e.lang).name) + '</strong><br/>吞吐：<b style="color:#34d399">' + e.stepsPerSecMillion.toFixed(3) + ' M 步/秒</b><br/>平均每步：' + e.nsPerRhoStep.toFixed(1) + ' ns/步<br/>总 Pollard 迭代：' + P.fmtNum(e.rhoStepsMedian) + ' 步';
        },
      }),
      xAxis: axisStyle({ type: 'value', name: '百万迭代 / 秒', min: 0 }),
      yAxis: axisStyle({
        type: 'category',
        data: entries.map(function (e) { return P.meta(e.lang).shortName; }),
        axisLabel: { color: '#cbd5e1', fontWeight: 700, fontSize: 12 },
        splitLine: { show: false },
      }),
      series: [{
        type: 'bar',
        barMaxWidth: 32,
        data: entries.map(function (e) {
          return { value: +e.stepsPerSecMillion.toFixed(4), itemStyle: { color: langGradient(e.lang, true), borderRadius: [0, 8, 8, 0] } };
        }),
        label: { show: true, position: 'right', formatter: function (p) { return p.value.toFixed(2) + ' M步/s'; }, color: '#6ee7b7', fontWeight: 700, fontFamily: '"JetBrains Mono", monospace', fontSize: 11 },
      }],
    }, true);
  }

  function renderFactorShowcaseCharts(s) {
    var langId = P.state.factorDisplayLang;
    var entry = s && s.perLang ? s.perLang[langId] : null;
    var factors = entry && entry.factors && entry.factors.length ? entry.factors.map(String) : null;
    if (!factors) {
      var alt = s && s.entries ? s.entries.find(function (e) { return e.factors && e.factors.length; }) : null;
      if (alt) factors = alt.factors.map(String);
    }
    if (!factors || !factors.length) {
      showEmpty('chartFactorTreemap', '暂无分解结果');
      showEmpty('chartFactorHist', '暂无分解结果');
      return;
    }

    // Group identical prime factors for area map
    var groups = {};
    factors.forEach(function (f) {
      if (!groups[f]) groups[f] = { str: f, digits: f.length, count: 0 };
      groups[f].count++;
    });
    var groupList = Object.keys(groups).map(function (k) { return groups[k]; }).sort(function (a, b) { return b.digits - a.digits || b.count - a.count; });

    var palette = ['#facc15', '#fb923c', '#38bdf8', '#34d399', '#a78bfa', '#f472b6', '#2dd4bf', '#60a5fa', '#f87171'];
    var treeData = groupList.map(function (g, idx) {
      var areaVal = g.digits * g.count;
      var labelMain = g.str.length <= 11 ? g.str : g.str.slice(0, 6) + '…';
      return {
        name: labelMain + ' (' + g.digits + '位' + (g.count > 1 ? ' ×' + g.count : '') + ')',
        value: areaVal,
        factorStr: g.str,
        digits: g.digits,
        count: g.count,
        labelText: labelMain + '\n' + g.digits + ' 位素数' + (g.count > 1 ? ' ×' + g.count : ''),
        itemStyle: { color: palette[idx % palette.length], borderColor: '#0b1222', borderWidth: 3, gapWidth: 3 },
      };
    });

    var tmChart = ensureChart('chartFactorTreemap');
    if (tmChart) {
      tmChart.off('click');
      tmChart.on('click', function (params) {
        if (params && params.data && params.data.factorStr) {
          P.copyText(params.data.factorStr, '素因子 ' + params.data.factorStr.slice(0, 12) + (params.data.factorStr.length > 12 ? '… ' : ' '));
        }
      });
      tmChart.clear();
      tmChart.setOption({
        textStyle: TEXT_STYLE,
        tooltip: tipStyle({
          formatter: function (info) {
            var d = info.data;
            return '<div style="max-width:340px;word-break:break-all"><b>素因子（' + d.digits + ' 位）</b><br/><span style="font-family:monospace;color:#7dd3fc">' + P.esc(d.factorStr) + '</span><br/>出现次数：×' + d.count + '（重数）<br/><span style="color:#94a3b8;font-size:11px">点击色块复制完整素因子</span></div>';
          },
        }),
        series: [{
          type: 'treemap',
          left: 10, right: 10, top: 38, bottom: 10,
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          title: { text: '素因子面积图 · 面积对应因子规模（点击复制）', left: 12, top: 4, textStyle: { color: '#cbd5e1', fontSize: 13, fontWeight: 600 } },
          label: { show: true, formatter: function (p) { return p.data.labelText; }, color: '#081020', fontWeight: 800, fontSize: 13, lineHeight: 19 },
          itemStyle: { borderColor: '#0b1222', borderWidth: 2 },
          data: treeData,
        }],
      }, true);
    }

    // Histogram of factor digits
    var histMap = {};
    factors.forEach(function (f) {
      var d = f.length;
      histMap[d] = (histMap[d] || 0) + 1;
    });
    var keys = Object.keys(histMap).map(Number).sort(function (a, b) { return a - b; });
    var histChart = ensureChart('chartFactorHist');
    if (histChart) {
      histChart.clear();
      histChart.setOption({
        textStyle: TEXT_STYLE,
        grid: { left: 48, right: 24, top: 56, bottom: 48 },
        title: { text: '素因子十进制位数分布', left: 16, top: 6, textStyle: { color: '#cbd5e1', fontSize: 13, fontWeight: 600 } },
        tooltip: tipStyle({
          trigger: 'axis',
          axisPointer: { type: 'shadow' },
          formatter: function (p) { return '位数为 <b>' + p[0].axisValue + '</b> 位的素因子共有 <b>' + p[0].value + '</b> 个（含重数）'; },
        }),
        xAxis: axisStyle({ type: 'category', data: keys.map(function (k) { return k + ' 位'; }), axisLabel: { color: '#a9b7d0', interval: keys.length > 20 ? 2 : 0, rotate: keys.length > 14 ? 35 : 0 } }),
        yAxis: axisStyle({ type: 'value', name: '个数', minInterval: 1 }),
        series: [{
          type: 'bar',
          barMaxWidth: 38,
          data: keys.map(function (k, i) {
            return { value: histMap[k], itemStyle: { color: palette[i % palette.length], borderRadius: [6, 6, 0, 0] } };
          }),
          label: { show: true, position: 'top', color: '#e2e8f0', fontFamily: 'monospace', fontWeight: 700 },
        }],
      }, true);
    }
  }

  // Sweep charts
  chartsApi.renderSweep = function (data) {
    // data: { mode, xs: [numbers], labels: [strings], langs: [ids], seriesMap: { lang: { xKey: medianMsOrNull } }, ratiosMap: { lang: { xKey: ratioOrNull } }, msMap: { lang: { xKey: medianMsOrNull } } }
    if (!data) return;
    var xs = data.xs || [];
    var labels = data.labels || xs.map(String);
    if (!xs.length) return;

    var lineChart = ensureChart('chartSweepLines');
    if (lineChart) {
      var series = [];
      var legendData = [];
      data.langs.forEach(function (lang) {
        var m = P.meta(lang);
        var map = (data.seriesMap && data.seriesMap[lang]) || {};
        legendData.push(m.shortName);
        series.push({
          name: m.shortName,
          type: 'line',
          symbol: 'circle',
          symbolSize: 8,
          connectNulls: false,
          lineStyle: { width: 2.6, color: m.color },
          itemStyle: { color: m.color, borderColor: '#0b1222', borderWidth: 2 },
          emphasis: { focus: 'series' },
          data: xs.map(function (x) {
            var v = map[x];
            return v != null && v > 0 ? v : null;
          }),
        });
      });

      // Theoretical O(sqrt(p)) reference curve for factorDigits mode
      if (data.mode === 'factorDigits' && xs.length >= 2) {
        var anchor = null;
        for (var i = 0; i < xs.length; i++) {
          for (var j = 0; j < data.langs.length; j++) {
            var map = (data.seriesMap && data.seriesMap[data.langs[j]]) || {};
            var v = map[xs[i]];
            if (v != null && v > 0) { anchor = { x: xs[i], v: v }; break; }
          }
          if (anchor) break;
        }
        if (anchor) {
          legendData.push('理论 ∝ √p');
          series.push({
            name: '理论 ∝ √p',
            type: 'line',
            symbol: 'none',
            lineStyle: { type: 'dashed', width: 2, color: '#cbd5e1' },
            itemStyle: { color: '#cbd5e1' },
            tooltip: { show: true },
            data: xs.map(function (x) {
              return +(anchor.v * Math.pow(10, (Number(x) - anchor.x) * 0.5)).toPrecision(6);
            }),
          });
        }
      }

      lineChart.clear();
      lineChart.setOption({
        textStyle: TEXT_STYLE,
        title: {
          text: data.mode === 'factorDigits' ? '耗时 vs 最小素因子位数（对数轴 · 检验 T ∝ √p）' : '耗时 vs 大数总十进制位数（对数轴）',
          subtext: data.mode === 'factorDigits' ? '纵轴：核心中位耗时 (ms，对数刻度) · 灰色虚线为理论 O(√p) 参考增长线' : '纵轴：核心中位耗时 (ms，对数刻度) · 最小素因子保持约 10 位，观察大数模幂随位数的成本变化',
          left: 16, top: 8,
          textStyle: { color: '#e2e8f0', fontSize: 13.5 },
          subtextStyle: { color: '#64748b', fontSize: 11 },
        },
        legend: { top: 46, left: 16, type: 'scroll', textStyle: { color: '#a9b7d0', fontSize: 11 }, itemWidth: 18, itemHeight: 8 },
        grid: { left: 78, right: 32, top: 92, bottom: 52 },
        tooltip: tipStyle({
          trigger: 'axis',
          formatter: function (params) {
            if (!params.length) return '';
            var idx = params[0].dataIndex;
            var x = xs[idx];
            var html = '<strong>' + P.esc(labels[idx]) + '</strong>（参数 x=' + P.esc(String(x)) + '）<br/>';
            var best = null;
            params.forEach(function (p) {
              if (p.seriesName !== '理论 ∝ √p' && p.value != null && p.value > 0) best = best === null ? p.value : Math.min(best, p.value);
            });
            params.forEach(function (p) {
              var isTheory = p.seriesName === '理论 ∝ √p';
              var valStr = p.value != null ? P.fmtMs(p.value, true) : '超时 / 无数据';
              var ratioStr = (!isTheory && p.value != null && best && best > 0) ? ' <span style="color:#fde047">(×' + P.fmtRatioNum(p.value / best) + ')</span>' : '';
              html += p.marker + P.esc(p.seriesName) + '：<b>' + valStr + '</b>' + ratioStr + '<br/>';
            });
            return html;
          },
        }),
        xAxis: axisStyle({ type: 'category', data: labels, boundaryGap: false, name: data.mode === 'factorDigits' ? '最小素因子位数' : 'N 的总位数', nameLocation: 'middle', nameGap: 32 }),
        yAxis: axisStyle({ type: 'log' }),
        series: series,
      }, true);
    }

    var hmChart = ensureChart('chartSweepHeatmap');
    if (hmChart) {
      var langs = data.langs;
      var hmData = [];
      var maxLog = 0.2;
      xs.forEach(function (x, xi) {
        langs.forEach(function (lang, yi) {
          var rMap = (data.ratiosMap && data.ratiosMap[lang]) || {};
          var mMap = (data.seriesMap && data.seriesMap[lang]) || {};
          var r = rMap[x];
          var ms = mMap[x];
          if (r != null && isFinite(r) && r > 0) {
            var lg = Math.log10(r);
            if (lg > maxLog) maxLog = lg;
            hmData.push({ value: [xi, yi, lg], ratio: r, ms: ms, xLabel: labels[xi] });
          } else {
            hmData.push({ value: [xi, yi, -1], ratio: null, ms: null, missing: true, xLabel: labels[xi], itemStyle: { color: 'rgba(51,65,85,0.55)' } });
          }
        });
      });

      hmChart.clear();
      hmChart.setOption({
        textStyle: TEXT_STYLE,
        title: {
          text: '耗时倍数热力矩阵（每列相对该难度最快语言）',
          subtext: '数字为实际倍数 ×N；颜色按 log10(倍数) 平滑映射',
          left: 16, top: 8,
          textStyle: { color: '#e2e8f0', fontSize: 13.5 },
          subtextStyle: { color: '#64748b', fontSize: 11 },
        },
        grid: { left: 78, right: 24, top: 82, bottom: 74 },
        tooltip: tipStyle({
          formatter: function (p) {
            var d = p.data;
            if (!d || d.missing || d.ratio == null) return '<b>' + P.esc(d ? d.xLabel : '') + '</b><br/>无有效数据（超时或失败）';
            return '<b>' + P.esc(d.xLabel) + '</b> · <b>' + P.esc(P.meta(langs[p.value[1]]).name) + '</b><br/>核心耗时中位：<b>' + P.fmtMs(d.ms) + '</b><br/>相对当档最快：<b style="color:#fde047">×' + Number(d.ratio).toFixed(3) + '</b>';
          },
        }),
        xAxis: axisStyle({ type: 'category', data: labels, splitArea: { show: true, areaStyle: { color: 'rgba(15,23,42,0.4)' } } }),
        yAxis: axisStyle({ type: 'category', data: langs.map(function (l) { return P.meta(l).shortName; }), axisLabel: { color: '#cbd5e1', fontWeight: 700 } }),
        visualMap: {
          type: 'continuous',
          dimension: 2,
          min: 0,
          max: Math.max(maxLog, 1),
          calculable: true,
          orient: 'horizontal',
          left: 'center',
          bottom: 10,
          itemWidth: 14, itemHeight: 120,
          textStyle: { color: '#94a3b8', fontSize: 11 },
          inRange: { color: ['#10b981', '#22d3ee', '#eab308', '#fb923c', '#ef4444'] },
          formatter: function (value) { return '×' + P.fmtRatioNum(Math.pow(10, value)); },
        },
        series: [{
          type: 'heatmap',
          data: hmData,
          itemStyle: { borderColor: '#0b1222', borderWidth: 3, borderRadius: 5 },
          label: {
            show: true,
            fontFamily: '"JetBrains Mono", monospace',
            fontWeight: 800,
            fontSize: 11,
            color: '#fff',
            formatter: function (p) {
              var d = p.data;
              if (!d || d.ratio == null) return 'N/A';
              return '×' + P.fmtRatioNum(d.ratio);
            },
          },
          emphasis: { itemStyle: { shadowBlur: 12, shadowColor: 'rgba(0,0,0,0.6)' } },
        }],
      }, true);


    }
  };

  chartsApi.resizeAll = function () {
    Object.keys(P.state.charts).forEach(function (k) {
      var c = P.state.charts[k];
      if (c && !c.isDisposed()) c.resize();
    });
  };

  // Lightweight confetti burst for race completion
  var confettiRunning = false;
  chartsApi.confetti = function () {
    var canvas = P.$('confettiCanvas');
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    var W = window.innerWidth, H = window.innerHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    var colors = ['#38bdf8', '#facc15', '#a78bfa', '#34d399', '#fb923c', '#f43f5e'];
    var particles = [];
    for (var i = 0; i < 130; i++) {
      particles.push({
        x: W * 0.5 + (Math.random() - 0.5) * 360,
        y: H * 0.22 + (Math.random() - 0.5) * 40,
        vx: (Math.random() - 0.5) * 14,
        vy: -Math.random() * 11 - 3,
        w: Math.random() * 8 + 4,
        h: Math.random() * 5 + 3,
        color: colors[Math.floor(Math.random() * colors.length)],
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.25,
        life: 1,
      });
    }
    var start = performance.now();
    if (confettiRunning) return;
    confettiRunning = true;

    function frame(now) {
      var t = (now - start) / 1000;
      ctx.clearRect(0, 0, W, H);
      var alive = false;
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        p.x += p.vx; p.y += p.vy;
        p.vy += 0.32; p.vx *= 0.99;
        p.rot += p.vr;
        p.life = Math.max(0, 1 - t / 2.4);
        if (p.life > 0.01 && p.y < H + 30) {
          alive = true;
          ctx.save();
          ctx.globalAlpha = p.life;
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
          ctx.restore();
        }
      }
      if (alive && t < 2.6) {
        requestAnimationFrame(frame);
      } else {
        ctx.clearRect(0, 0, W, H);
        confettiRunning = false;
      }
    }
    requestAnimationFrame(frame);
  };
})(window.PRIME);
