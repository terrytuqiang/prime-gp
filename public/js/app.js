
'use strict';
(function (P) {
  var S = P.state;
  S.singleRunning = {};
  S.matrixRounds = S.rounds;
  S.roundCompleted = {}; // round -> count finished

  // ---------------- Number input & validation ----------------
  function currentRawNumber() {
    return String(P.$('numberInput').value || '').replace(/\s+/g, '');
  }

  function getValidatedInput(silent) {
    var raw = currentRawNumber();
    if (!raw) {
      if (!silent) P.toast('请先输入一个十进制大数，或选择上方预设', 'error');
      return null;
    }
    if (!/^\d+$/.test(raw)) {
      if (!silent) P.toast('输入包含非数字字符：只允许 0-9（可包含空格便于阅读）', 'error');
      return null;
    }
    raw = raw.replace(/^0+/, '') || '0';
    if (raw.length > 128) {
      if (!silent) P.toast('超过 128 位上限！当前为 ' + raw.length + ' 位', 'error');
      return null;
    }
    var n = BigInt(raw);
    if (n < 2n) {
      if (!silent) P.toast('N 必须 >= 2', 'error');
      return null;
    }
    return { N: raw, digits: raw.length, bits: n.toString(2).length };
  }

  function updateNumberUI() {
    var raw = currentRawNumber();
    var clean = raw.replace(/^0+/, '') || '0';
    var valid = /^\d+$/.test(raw) && clean.length >= 1 && clean.length <= 128 && BigInt(clean || '0') >= 2n;
    P.$('targetDigitsPill').textContent = valid ? clean.length + ' 位' : '格式无效';
    P.$('targetBitsPill').textContent = valid ? (BigInt(clean).toString(2).length + ' bit') : '— bit';
    P.$('numberPreview').textContent = valid ? P.group4(clean) : raw.slice(0, 120);
    var vb = P.$('numberValidity');
    vb.className = 'valid-badge' + (valid ? '' : ' invalid');
    vb.textContent = valid ? '✓ 格式有效' : '✗ 请输入 2 到 128 位的十进制正整数';

    // Match preset
    var matched = null;
    for (var i = 0; i < S.presets.length; i++) {
      if (S.presets[i].N === clean) { matched = S.presets[i]; break; }
    }
    if (valid && matched) S.selectedPresetId = matched.id;
    else if (!matched) S.selectedPresetId = null;

    P.$$('.preset-card').forEach(function (card) {
      card.classList.toggle('active', card.getAttribute('data-preset') === S.selectedPresetId);
    });

    var note = P.$('difficultyNote');
    if (!valid) {
      note.className = 'difficulty-note warn';
      note.textContent = '请输入 2 到 10^128-1 之间的十进制整数（最多 128 位数字）。';
    } else if (matched) {
      note.className = 'difficulty-note';
      var prof = (matched.factorDigitsProfile || []).join(', ');
      note.innerHTML = '<strong>' + P.esc(matched.title) + '</strong>：' + P.esc(matched.desc || '') +
        (prof ? '<br/><span class="mono" style="font-size:11.5px;color:#7dd3fc">构造素因子位数分布：[' + P.esc(prof) + ']</span>' : '');
    } else {
      note.className = 'difficulty-note';
      note.innerHTML = '<strong>自定义输入</strong>（' + clean.length + ' 位）：Pollard-ρ 的时间复杂度取决于 <strong>最小素因子 p</strong>，约为 <span class="mono">O(√p)</span>。' +
        '纯 Pollard-ρ 在小素因子（约 ≤ 12 位）时极快；若最小素因子 p 达到 16~25 位以上，v2 的最优混合 auto 与 ECM 椭圆曲线策略会大显身手！两个大素数组成的纯 RSA 型硬题仍会触发超时保护。';
    }
    if (P.renderConsoles) P.renderConsoles();
  }

  // ---------------- Presets ----------------
  function renderPresets() {
    var grid = P.$('presetGrid');
    var filter = S.presetGroupFilter || '128';
    var list = S.presets.filter(function (p) {
      if (filter === 'all') return true;
      if (filter === '128') return p.group === '128';
      return p.group !== '128';
    });
    grid.innerHTML = list.map(function (p) {
      var fd = p.factorDigitsProfile || [];
      var maxFd = Math.max.apply(null, fd.concat([1]));
      var bars = fd.slice(0, 14).map(function (d) {
        var h = Math.max(3, Math.round(17 * d / maxFd));
        return '<div class="pbar" style="height:' + h + 'px"></div>';
      }).join('');
      var cls = p.group === 'prime' || p.group === 'smooth' ? p.group : '';
      return '<button class="preset-card" data-preset="' + P.esc(p.id) + '" data-group="' + P.esc(p.group) + '" title="' + P.esc(p.desc || p.title) + '">' +
        '<div class="preset-top"><span class="preset-digits-tag">' + p.digits + ' 位' + (p.group === '128' ? '<span class="preset-new-badge">NEW</span>' : '') + '</span><span class="preset-check">✓ 已选</span></div>' +
        '<div class="preset-title">' + P.esc(p.title.replace(/^\d+位\s*·\s*/, '')) + '</div>' +
        '<div class="preset-bars">' + (bars || '<div class="pbar" style="height:16px"></div>') + '</div>' +
        '<div class="preset-desc">' + (fd.length ? '素因子 ' + fd.length + ' 个（位数：' + P.esc(fd.slice(0, 5).join(', ')) + (fd.length > 5 ? '…' : '') + '）' : P.esc(p.desc || '')) + '</div>' +
      '</button>';
      void cls;
    }).join('');
  }

  function selectPreset(id, scrollToInput) {
    var p = S.presets.find(function (x) { return x.id === id; });
    if (!p) return;
    S.selectedPresetId = p.id;
    P.$('numberInput').value = p.N;
    updateNumberUI();
    if (scrollToInput) P.$('numberInput').focus();
  }

  // ---------------- Language chips & settings ----------------
  function renderLangSelectGrid() {
    var grid = P.$('langSelectGrid');
    grid.innerHTML = P.LANG_ORDER.map(function (id) {
      var m = P.meta(id);
      var active = S.selectedLangs.has(id);
      var w = S.warmups[id] != null ? S.warmups[id] : m.defaultWarmup;
      return '<div class="lang-chip' + (active ? ' active' : '') + '" data-lang-chip="' + id + '" style="--lc:' + P.esc(m.color) + '" title="' + P.esc(m.runtimeDesc) + '">' +
        '<div class="lang-chip-left">' + P.monogramHtml(id) +
          '<div><div class="lang-chip-name">' + P.esc(m.name) + '</div>' + P.engineBadgeHtml(id) + '</div>' +
        '</div>' +
        '<div class="warmup-ctrl" title="核心计时前的预热次数（不计入成绩），JIT 语言建议预热 3~8 次">' +
          '<span>预热</span><input type="number" min="0" max="30" value="' + w + '" data-warmup-input="' + id + '" />' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function bindSettingsEvents() {
    P.$('presetGrid').addEventListener('click', function (e) {
      var b = e.target.closest('[data-preset]');
      if (b) selectPreset(b.getAttribute('data-preset'), false);
    });
    var pgTabs = P.$('presetGroupTabs');
    if (pgTabs) pgTabs.addEventListener('click', function (e) {
      var b = e.target.closest('[data-pg]');
      if (!b) return;
      S.presetGroupFilter = b.getAttribute('data-pg');
      P.$$('#presetGroupTabs .pg-tab').forEach(function (x) { x.classList.toggle('active', x === b); });
      renderPresets();
      P.$$('.preset-card').forEach(function (card) { card.classList.toggle('active', card.getAttribute('data-preset') === S.selectedPresetId); });
    });
    var algoSel = P.$('algoSelect');
    if (algoSel) algoSel.addEventListener('change', function () {
      S.algo = algoSel.value;
      var hint = P.$('algoModeHint');
      if (hint) {
        var msgs = {
          auto: '最优混合策略：试除 + Miller-Rabin 后，各语言用自身最快的 p-1 / Pollard-Brent / ECM 组合分流，不再强求步数一致。',
          pollard: '纯 Pollard-Brent 赛道：各语言只使用调优的 Pollard-ρ（批大小 m 各自调优），不用 P-1 和 ECM，适合公平比较迭代执行力。',
          ecm: '椭圆曲线 ECM 主攻：小因子预清理后主要依赖 ECM Stage 1+2 分解，适合含 18~28 位素因子的题。',
          pminus1: 'P-1 优先：先用 Pollard p-1 Stage 1（默认 B1=100000）抓光滑因子，未分解部分回退 Pollard-Brent。',
        };
        hint.textContent = msgs[S.algo] || msgs.auto;
      }
      if (P.renderConsoles) P.renderConsoles();
    });
    P.$('numberInput').addEventListener('input', updateNumberUI);
    P.$('btnToggleGenerator').addEventListener('click', function () {
      P.$('generatorPanel').classList.toggle('hidden');
    });
    P.$('btnGenerateCustom').addEventListener('click', async function () {
      var btn = P.$('btnGenerateCustom');
      btn.disabled = true;
      P.$('genStatusHint').textContent = '正在生成大素数并组合...';
      try {
        var resp = await P.postJson('/api/generate', {
          digits: parseInt(P.$('genDigits').value, 10),
          smallFactorDigits: parseInt(P.$('genSmallDigits').value, 10),
          structure: P.$('genStructure').value,
          seed: P.$('genSeed').value.trim(),
        });
        var p = resp.preset;
        S.selectedPresetId = null;
        P.$('numberInput').value = p.N;
        updateNumberUI();
        P.$('genStatusHint').textContent = '已生成：' + p.digits + ' 位（' + p.bits + ' bit）· 因子位数分布 [' + p.factorDigitsProfile.join(', ') + '] · 难度：' + p.difficultyLabel;
        P.toast('已生成精确 ' + p.digits + ' 位测试数（' + p.difficultyLabel + '）', 'success');
      } catch (e) {
        P.$('genStatusHint').textContent = '生成失败：' + e.message;
        P.toast('生成测试数失败：' + e.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    P.$('langSelectGrid').addEventListener('click', function (e) {
      if (e.target.closest('[data-warmup-input]')) return;
      var chip = e.target.closest('[data-lang-chip]');
      if (!chip) return;
      var id = chip.getAttribute('data-lang-chip');
      if (S.selectedLangs.has(id)) {
        if (S.selectedLangs.size <= 1) { P.toast('至少保留一种参赛语言', 'info'); return; }
        S.selectedLangs.delete(id);
      } else {
        S.selectedLangs.add(id);
      }
      chip.classList.toggle('active', S.selectedLangs.has(id));
      updateLanesDim();
    });
    P.$('langSelectGrid').addEventListener('change', function (e) {
      var inp = e.target.closest('[data-warmup-input]');
      if (!inp) return;
      var id = inp.getAttribute('data-warmup-input');
      var v = Math.max(0, Math.min(30, parseInt(inp.value || '0', 10) || 0));
      inp.value = v;
      S.warmups[id] = v;
      if (S.lanes[id]) {
        S.lanes[id].warmup = v;
        updateLaneDOM(id);
      }
    });

    P.$('btnSelectAllLangs').addEventListener('click', function () {
      S.selectedLangs = new Set(P.LANG_ORDER);
      renderLangSelectGrid();
      updateLanesDim();
    });
    P.$('btnSelectNativeLangs').addEventListener('click', function () {
      var onlyNative = S.selectedLangs.size === 3 && S.selectedLangs.has('c') && S.selectedLangs.has('rust') && S.selectedLangs.has('asm');
      S.selectedLangs = onlyNative ? new Set(P.LANG_ORDER) : new Set(['c', 'rust', 'asm']);
      renderLangSelectGrid();
      updateLanesDim();
    });

    P.$('roundsSeg').addEventListener('click', function (e) {
      var b = e.target.closest('[data-rounds]');
      if (!b) return;
      S.rounds = parseInt(b.getAttribute('data-rounds'), 10);
      P.$$('#roundsSeg .seg-btn').forEach(function (x) { x.classList.toggle('active', x === b); });
      if (!S.running) {
        S.matrixRounds = S.rounds;
        renderRoundMatrix();
      }
    });

    P.$('modeCards').addEventListener('click', function (e) {
      var b = e.target.closest('[data-mode]');
      if (!b) return;
      S.mode = b.getAttribute('data-mode');
      P.$$('#modeCards .mode-card').forEach(function (x) { x.classList.toggle('active', x === b); });
      if (S.mode === 'parallel') P.toast('已切换到同屏并行模式：多进程争抢 CPU 核心，成绩仅供娱乐参考', 'info', 4500);
    });

    P.$('baselineMetricSelect').addEventListener('change', function () {
      S.baselineMetric = P.$('baselineMetricSelect').value;
    });
    P.$('timeoutSelect').addEventListener('change', function () {
      S.timeoutMs = parseInt(P.$('timeoutSelect').value, 10) || 60000;
    });
  }

  // ---------------- Lanes & Round Matrix ----------------
  function initLaneState() {
    P.LANG_ORDER.forEach(function (id) {
      if (!S.lanes[id]) S.lanes[id] = { status: 'idle', kernelMs: null, startPerf: 0, round: 0, warmup: S.warmups[id] || 0, lastResult: null, completedMs: [] };
    });
  }

  function renderLanes() {
    initLaneState();
    var wrap = P.$('lanesWrap');
    wrap.innerHTML = P.LANG_ORDER.map(function (id) {
      var m = P.meta(id);
      return '<div class="lane" id="lane-' + id + '" style="--lc:' + P.esc(m.color) + '">' +
        '<div class="lane-avatar">' + P.esc(m.monogram) + '</div>' +
        '<div class="lane-info">' +
          '<div class="lane-name"><span>' + P.esc(m.name) + '</span>' + P.engineBadgeHtml(id) + '</div>' +
          '<div class="lane-sub" id="lane-sub-' + id + '">' + P.esc(m.engineLabel) + '</div>' +
        '</div>' +
        '<div class="lane-track-wrap">' +
          '<div class="lane-status-text"><span id="lane-status-' + id + '">就绪</span><span id="lane-round-' + id + '"></span></div>' +
          '<div class="lane-track"><div class="lane-bar-fill" id="lane-bar-' + id + '"></div></div>' +
        '</div>' +
        '<div class="lane-time"><span id="lane-time-' + id + '">—</span><small id="lane-timesub-' + id + '">等待发车</small></div>' +
      '</div>';
    }).join('');
    updateLanesDim();
  }

  function updateLanesDim() {
    P.LANG_ORDER.forEach(function (id) {
      var el = P.$('lane-' + id);
      if (!el) return;
      var sel = S.selectedLangs.has(id);
      el.classList.toggle('dim', !sel);
      if (!sel && !S.running) {
        P.$('lane-status-' + id).textContent = '未勾选参赛';
        P.$('lane-round-' + id).textContent = '';
      } else if (!sel) {
        P.$('lane-status-' + id).textContent = '未参赛';
      }
    });
  }

  function updateLaneDOM(id) {
    var l = S.lanes[id];
    var el = P.$('lane-' + id);
    if (!l || !el) return;
    var m = P.meta(id);
    el.classList.remove('running', 'done', 'error');
    if (l.status === 'running') el.classList.add('running');
    else if (l.status === 'done') el.classList.add('done');
    else if (l.status === 'error') el.classList.add('error');

    P.$('lane-sub-' + id).textContent = m.engineLabel + ' · 预热 ' + (l.warmup || 0);
    P.$('lane-bar-' + id).style.marginLeft = '0%';

    var bar = P.$('lane-bar-' + id);
    if (l.status === 'running') {
      P.$('lane-status-' + id).textContent = '正在分解（进程实时计时）';
      P.$('lane-round-' + id).textContent = '第 ' + l.round + ' 轮';
      P.$('lane-timesub-' + id).textContent = '实时进程耗时';
      bar.style.width = '25%';
    } else if (l.status === 'done' && l.kernelMs != null) {
      P.$('lane-status-' + id).textContent = l.statusText || '最近一轮完成 ✓';
      P.$('lane-round-' + id).textContent = l.round ? '第 ' + l.round + ' 轮' : '';
      P.$('lane-time-' + id).textContent = P.fmtMs(l.kernelMs, true);
      P.$('lane-timesub-' + id).textContent = l.externalMs != null ? ('端到端 ' + P.fmtMs(l.externalMs, true)) : '核心分解';
      bar.style.width = (l.barPct != null ? l.barPct : 70) + '%';
    } else if (l.status === 'error') {
      P.$('lane-status-' + id).textContent = l.statusText || '失败 / 超时';
      P.$('lane-round-' + id).textContent = l.round ? '第 ' + l.round + ' 轮' : '';
      P.$('lane-time-' + id).textContent = '超时/错';
      P.$('lane-timesub-' + id).textContent = l.externalMs != null ? ('外测 ' + P.fmtMs(l.externalMs, true)) : '点击查看原因';
      bar.style.width = '6%';
    } else {
      P.$('lane-status-' + id).textContent = S.selectedLangs.has(id) ? (S.running ? '排队等待发车' : '就绪') : '未勾选参赛';
      P.$('lane-round-' + id).textContent = '';
      if (!S.running && l.kernelMs == null) {
        P.$('lane-time-' + id).textContent = '—';
        P.$('lane-timesub-' + id).textContent = '等待发车';
      }
    }
  }

  function refreshLaneBarsRelative() {
    // Compute each selected lane's median of its completed round times in current matrix
    var meds = {};
    var minMed = null;
    P.LANG_ORDER.forEach(function (id) {
      var mObj = S.matrix[id] || {};
      var vals = Object.keys(mObj).map(function (k) { return mObj[k].kernelMs; }).filter(function (v) { return v != null && v > 0; });
      var med = P.median(vals);
      meds[id] = med;
      if (med != null && (minMed === null || med < minMed)) minMed = med;
    });
    P.LANG_ORDER.forEach(function (id) {
      var l = S.lanes[id];
      if (!l) return;
      if (meds[id] != null && minMed != null && minMed > 0) {
        // Bar width represents speed relative to leader (leader = 100%)
        l.barPct = Math.max(8, Math.min(100, (minMed / meds[id]) * 100));
        if (l.status !== 'running') {
          P.$('lane-bar-' + id).style.width = l.barPct + '%';
          var medTxt = P.fmtMs(meds[id], true);
          P.$('lane-timesub-' + id).textContent = '中位 ' + medTxt;
          P.$('lane-time-' + id).textContent = medTxt;
        }
      } else if (l.kernelMs != null && l.status === 'done') {
        P.$('lane-bar-' + id).style.width = (l.barPct || 80) + '%';
      }
    });
  }

  function heatStyle(ratio) {
    var t = Math.min(1, Math.log10(Math.max(ratio, 1)) / 1.7);
    var hue = Math.round(145 * (1 - t));
    var bg = 'hsla(' + hue + ', 72%, 21%, 0.88)';
    var fg = t < 0.42 ? '#a7f3d0' : (t < 0.72 ? '#fde68a' : '#fecdd3');
    return { bg: bg, fg: fg };
  }

  function renderRoundMatrix() {
    var table = P.$('roundMatrix');
    var rounds = S.matrixRounds || S.rounds || 3;
    // Compute per-round minimum across available cells
    var roundMin = {};
    for (var r = 1; r <= rounds; r++) {
      var best = null;
      P.LANG_ORDER.forEach(function (id) {
        var cell = S.matrix[id] && S.matrix[id][r];
        if (cell && cell.ok && cell.kernelMs != null && (best === null || cell.kernelMs < best)) best = cell.kernelMs;
      });
      roundMin[r] = best;
    }

    var html = '<thead><tr><th class="lang-col">语言</th>';
    for (var c = 1; c <= rounds; c++) html += '<th title="第 ' + c + ' 轮">R' + c + '</th>';
    html += '<th title="已完成有效轮次的中位耗时">中位</th></tr></thead><tbody>';

    P.LANG_ORDER.forEach(function (id) {
      var m = P.meta(id);
      var rowVals = [];
      html += '<tr><td class="lang-cell" style="color:' + P.esc(m.color) + '">' + P.esc(m.shortName) + '</td>';
      for (var r = 1; r <= rounds; r++) {
        var cell = S.matrix[id] && S.matrix[id][r];
        if (cell && cell.kernelMs != null && cell.ok) {
          rowVals.push(cell.kernelMs);
          var ratio = roundMin[r] && roundMin[r] > 0 ? cell.kernelMs / roundMin[r] : 1;
          var st = heatStyle(ratio);
          var isBest = roundMin[r] != null && cell.kernelMs <= roundMin[r] * 1.000001 && countRoundOk(r) >= 2;
          html += '<td class="matrix-cell filled" style="background:' + st.bg + ';color:' + st.fg + ';' + (isBest ? 'box-shadow:inset 0 0 0 1.5px rgba(250,204,21,0.65);' : '') + '" title="' + P.esc(m.name + ' 第 ' + r + ' 轮：' + P.fmtMs(cell.kernelMs) + '（本轮 ×' + ratio.toFixed(2) + '）') + '">' + fmtCompactMs(cell.kernelMs) + (isBest ? '★' : '') + '</td>';
        } else if (cell && !cell.ok) {
          html += '<td class="matrix-cell" style="color:#fda4af;background:rgba(244,63,94,0.1)" title="' + P.esc(cell.error || '失败') + '">超时/错</td>';
        } else {
          var isCur = S.lanes[id] && S.lanes[id].status === 'running' && S.lanes[id].round === r;
          html += '<td class="matrix-cell' + (isCur ? ' current' : '') + '" id="mcell-' + id + '-' + r + '">' + (isCur ? '···' : '·') + '</td>';
        }
      }
      var med = P.median(rowVals);
      html += '<td class="matrix-cell' + (med != null ? ' filled' : '') + '" style="' + (med != null ? 'color:#e2e8f0;background:rgba(56,189,248,0.12)' : '') + '">' + (med != null ? fmtCompactMs(med) : '—') + '</td></tr>';
    });
    html += '</tbody>';
    table.innerHTML = html;

    // Round progress dots
    var dots = '';
    for (var d = 1; d <= rounds; d++) {
      var totalSel = S.sessionInfo ? S.sessionInfo.langs.length : S.selectedLangs.size;
      var doneCnt = countRoundOk(d) + countRoundFail(d);
      var cls = doneCnt >= totalSel && totalSel > 0 ? 'done' : (S.running && S.currentRound === d ? 'active' : '');
      dots += '<span class="rdot ' + cls + '" title="第 ' + d + ' 轮已完成 ' + doneCnt + '/' + totalSel + '">R' + d + ' ' + doneCnt + '/' + totalSel + '</span>';
    }
    P.$('roundProgressDots').innerHTML = dots;
  }

  function countRoundOk(r) {
    var n = 0;
    Object.keys(S.matrix).forEach(function (id) { var c = S.matrix[id][r]; if (c && c.ok && c.kernelMs != null) n++; });
    return n;
  }
  function countRoundFail(r) {
    var n = 0;
    Object.keys(S.matrix).forEach(function (id) { var c = S.matrix[id][r]; if (c && c.ok === false) n++; });
    return n;
  }

  function fmtCompactMs(ms) {
    if (ms == null) return '—';
    if (ms >= 10000) return (ms / 1000).toFixed(1) + 's';
    if (ms >= 1000) return (ms / 1000).toFixed(2) + 's';
    if (ms >= 100) return ms.toFixed(0);
    if (ms >= 10) return ms.toFixed(1);
    return ms.toFixed(2);
  }

  // Global animation frame loop for live lane stopwatches
  function startRafLoop() {
    function tick() {
      if (S.running || Object.keys(S.singleRunning).some(function (k) { return S.singleRunning[k]; })) {
        var now = performance.now();
        P.LANG_ORDER.forEach(function (id) {
          var l = S.lanes[id];
          if (l && l.status === 'running' && l.startPerf) {
            var ms = now - l.startPerf;
            P.$('lane-time-' + id).textContent = P.fmtMs(ms, true);
          }
        });
        if (S.running && S.startedPerf) {
          P.$('sessionElapsedText').textContent = ((now - S.startedPerf) / 1000).toFixed(1) + ' s';
        }
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  // ---------------- Benchmark Session ----------------
  function setRunningUI(running, kind) {
    S.running = running;
    S.runningKind = running ? kind : null;
    P.$('btnStart').disabled = running;
    P.$('btnSweepStart').disabled = running;
    P.$('btnCancel').classList.toggle('hidden', !running);
    P.$('sessionDot').className = 'ss-dot ' + (running ? 'busy' : 'done');
    if (running) {
      P.$('sessionStatusText').textContent = kind === 'sweep' ? '规模扫描进行中...' : '巅峰对决进行中...';
      P.$('btnCancel').disabled = false;
    } else {
      P.$('sessionElapsedText').textContent = '';
      P.$('sessionStatusText').textContent = kind === 'sweep' ? '规模扫描结束' : '对决结束 · 可调整参数重新开跑';
    }
  }

  function resetRaceBoardForSession(langs) {
    S.matrix = {};
    S.runResultsByRound = {};
    P.LANG_ORDER.forEach(function (id) {
      S.matrix[id] = {};
      S.lanes[id] = {
        status: langs.indexOf(id) >= 0 ? 'queued' : 'idle',
        kernelMs: null, startPerf: 0, round: 0,
        warmup: S.warmups[id] || 0, lastResult: null,
      };
      updateLaneDOM(id);
    });
    renderRoundMatrix();
  }

  async function startBenchmark(forcedRounds) {
    if (S.running) { P.toast('已有任务正在运行，请先完成或终止', 'info'); return; }
    var input = getValidatedInput(false);
    if (!input) return;
    var langs = P.LANG_ORDER.filter(function (id) { return S.selectedLangs.has(id); });
    if (!langs.length) { P.toast('请至少勾选一种语言', 'error'); return; }

    var rounds = forcedRounds || S.rounds;
    if (forcedRounds) {
      S.rounds = forcedRounds;
      P.$$('#roundsSeg .seg-btn').forEach(function (x) { x.classList.toggle('active', parseInt(x.getAttribute('data-rounds'), 10) === forcedRounds); });
    }

    // Pre-build check
    var missing = langs.filter(function (id) {
      return S.status && S.status.languages && S.status.languages[id] && !S.status.languages[id].ready;
    });
    if (missing.length) {
      P.toast('检测到部分语言未就绪（' + missing.join(', ') + '），将先自动编译构建...', 'info', 5000);
      await buildLanguagesApi(missing);
      await fetchStatus();
    }

    resetRaceBoardForSession(langs);
    S.matrixRounds = rounds;
    renderRoundMatrix();
    S.summary = null;
    S.startedPerf = performance.now();
    S.currentRound = 0;

    P.$('raceStatePill').className = 'race-state-pill running';
    P.$('raceStatePill').textContent = '发车中...';
    P.$('raceCard').scrollIntoView({ behavior: 'smooth', block: 'start' });

    setRunningUI(true, 'benchmark');
    var ctrl = new AbortController();
    S.abortController = ctrl;

    try {
      await P.streamNdjson('/api/benchmark', {
        number: input.N,
        rounds: rounds,
        mode: S.mode,
        langs: langs,
        warmup: S.warmups,
        timeoutMs: S.timeoutMs,
        baselineMetric: S.baselineMetric,
        algo: S.algo || 'auto',
      }, handleBenchmarkEvent, ctrl.signal);
    } catch (e) {
      if (e.name === 'AbortError') {
        P.toast('已断开实时数据流（后端任务也已请求终止）', 'info');
      } else {
        P.toast('测试中断：' + e.message, 'error', 6000);
        P.$('sessionStatusText').textContent = '出错：' + e.message;
        P.$('sessionDot').className = 'ss-dot error';
      }
    } finally {
      setRunningUI(false, 'benchmark');
      if (P.$('raceStatePill').classList.contains('running')) {
        P.$('raceStatePill').className = 'race-state-pill done';
        P.$('raceStatePill').textContent = '已结束';
      }
      S.abortController = null;
    }
  }

  function handleBenchmarkEvent(ev) {
    if (!ev || !ev.type) return;
    switch (ev.type) {
      case 'session':
        S.sessionInfo = ev;
        S.matrixRounds = ev.rounds;
        renderRoundMatrix();
        P.$('raceOrderHint').textContent = ev.mode === 'parallel' ? '并行模式：每轮所有选手同时起跑' : '拉丁方轮换：每轮循环左移一位出场顺序';
        break;

      case 'round_start':
        S.currentRound = ev.round;
        P.$('raceStatePill').textContent = '第 ' + ev.round + ' / ' + ev.totalRounds + ' 轮进行中';
        if (ev.order && ev.order.length) {
          P.$('raceOrderHint').textContent = S.mode === 'parallel' ? ('第 ' + ev.round + ' 轮：全员同发') : ('第 ' + ev.round + ' 轮顺序：' + ev.order.map(function (l) { return P.meta(l).shortName; }).join(' → '));
        }
        renderRoundMatrix();
        break;

      case 'run_start': {
        var l = S.lanes[ev.lang];
        if (!l) break;
        l.status = 'running';
        l.startPerf = performance.now();
        l.round = ev.round;
        l.warmup = ev.warmup;
        l.statusText = '正在分解';
        updateLaneDOM(ev.lang);
        P.$('raceStatePill').textContent = '第 ' + ev.round + '/' + ev.totalRounds + ' 轮 · ' + P.meta(ev.lang).shortName + (ev.parallel ? ' 等并行中' : ' 测试中');
        P.$('sessionStatusText').textContent = '正在执行 ' + P.meta(ev.lang).name + '（第 ' + ev.round + '/' + ev.totalRounds + ' 轮，预热 ' + ev.warmup + ' 次）';
        // Mark current cell
        var mc = P.$('mcell-' + ev.lang + '-' + ev.round);
        if (mc) { mc.classList.add('current'); mc.textContent = '···'; }
        break;
      }

      case 'run_result': {
        var r = ev.result;
        var lane = S.lanes[ev.lang];
        var okAll = r.ok && r.verified;
        if (lane) {
          lane.status = okAll ? 'done' : 'error';
          lane.kernelMs = okAll ? r.kernelMs : null;
          lane.externalMs = r.externalMs;
          lane.lastResult = r;
          lane.statusText = okAll ? ('完成 ✓ · ' + (r.algoUsed ? String(r.algoUsed).slice(0, 18) : P.fmtNum(r.rhoSteps || 0) + ' 步')) : (r.timedOut ? '超时终止' : (r.cancelled ? '已手动终止' : '执行失败'));
          updateLaneDOM(ev.lang);
        }
        if (!S.matrix[ev.lang]) S.matrix[ev.lang] = {};
        S.matrix[ev.lang][ev.round] = { kernelMs: okAll ? r.kernelMs : null, ok: okAll, error: r.error || r.verifyError || null };
        if (!S.runResultsByRound[ev.round]) S.runResultsByRound[ev.round] = {};
        S.runResultsByRound[ev.round][ev.lang] = r;

        S.latestByLang[ev.lang] = Object.assign({ number: ev.result.number || (S.sessionInfo ? S.sessionInfo.number : '') }, r);
        if (r.optFeatures || r.algoUsed) {
          if (!S.observedOpt) S.observedOpt = {};
          S.observedOpt[ev.lang] = { optFeatures: r.optFeatures || '', algoUsed: r.algoUsed || '', engine: r.engine || '' };
        }
        refreshLaneBarsRelative();
        renderRoundMatrix();
        P.renderConsoles();
        break;
      }

      case 'interim_summary':
        P.results.applySummary(ev.summary, false);
        break;

      case 'summary':
        S.summary = ev.summary;
        P.results.applySummary(ev.summary, true);
        if (!ev.summary.cancelled && ev.summary.baselineLang) {
          var bm = P.meta(ev.summary.baselineLang);
          P.toast('🏆 对决落幕！' + bm.name + ' 夺冠，基准核心耗时 ' + P.fmtMs(ev.summary.baselineMs), 'success', 5500);
          P.charts.confetti();
          setTimeout(function () {
            var rs = P.$('resultsSection');
            if (rs && !S.running) rs.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 700);
        } else if (ev.summary.cancelled) {
          P.toast('测试已终止，已为你保留并汇总完成的轮次', 'info', 4500);
        }
        break;

      case 'done':
        P.$('raceStatePill').className = 'race-state-pill done';
        P.$('raceStatePill').textContent = ev.cancelled ? '已手动终止' : '全部完成';
        P.$('sessionDot').className = 'ss-dot done';
        P.$('sessionStatusText').textContent = ev.cancelled ? '已终止（保留已完成结果）' : '对决完成 · 结果与图表已全部更新';
        // Remove running highlights in matrix
        P.$$('#roundMatrix .matrix-cell.current').forEach(function (c) { c.classList.remove('current'); });
        // Clean up lanes still marked running
        P.LANG_ORDER.forEach(function (id) {
          if (S.lanes[id] && S.lanes[id].status === 'running') {
            S.lanes[id].status = 'idle';
            updateLaneDOM(id);
          }
        });
        P.$('sessionStatusText').textContent = ev.cancelled ? '已手动终止（已完成轮次已计入统计）' : '对决完成 · 结果与图表已全部更新';
        break;

      case 'error':
        P.toast('后端报告错误：' + ev.error, 'error', 6000);
        break;
    }
  }

  async function cancelActive() {
    if (!S.running) return;
    P.$('btnCancel').disabled = true;
    try {
      await P.postJson('/api/cancel', {});
      P.toast('正在终止所有子进程...', 'info');
      P.$('sessionStatusText').textContent = '正在终止所有运行中的进程...';
    } catch (e) {
      P.toast('终止请求失败：' + e.message, 'error');
    }
    // Fallback abort client stream after 5s if server hasn't ended it
    setTimeout(function () {
      if (S.running && S.abortController) {
        try { S.abortController.abort(); } catch (_) {}
      }
    }, 5000);
  }

  // ---------------- Individual Console & Single Run ----------------
  P.renderConsoles = renderConsoles;

  function buildConsoleSkeletons() {
    var grid = P.$('consoleGrid');
    grid.innerHTML = P.LANG_ORDER.map(function (id) {
      var m = P.meta(id);
      return '<div class="console-card" id="cc-' + id + '" style="--lc:' + P.esc(m.color) + '">' +
        '<div class="cc-head">' +
          '<div class="cc-title">' + P.monogramHtml(id) + '<span>' + P.esc(m.name) + '</span>' + P.engineBadgeHtml(id) + '</div>' +
          '<span class="cc-ready" id="cc-ready-' + id + '">检查中</span>' +
        '</div>' +
        '<div class="cc-desc">' + P.esc(m.runtimeDesc || '') + '</div>' +
        '<div class="cc-metrics">' +
          '<div class="cc-metric"><span>核心耗时</span><strong id="cc-kernel-' + id + '">—</strong></div>' +
          '<div class="cc-metric"><span>端到端</span><strong id="cc-ext-' + id + '">—</strong></div>' +
          '<div class="cc-metric"><span>因子个数</span><strong id="cc-count-' + id + '">—</strong></div>' +
        '</div>' +
        '<div class="cc-factors" id="cc-factors-' + id + '">尚未运行 · 点击下方「单独分解」直接调用该程序处理当前 N</div>' +
        '<div class="cc-single-status" id="cc-status-' + id + '">产物信息加载中...</div>' +
        '<div class="cc-actions">' +
          '<button class="btn btn-xs btn-primary-soft" data-single-btn="' + id + '">▶ 单独分解</button>' +
          '<button class="btn btn-xs btn-ghost" data-detail-btn="' + id + '">详情</button>' +
          '<button class="btn btn-xs btn-ghost" data-source-btn="' + id + '">源码</button>' +
        '</div>' +
      '</div>';
    }).join('');

    grid.onclick = function (e) {
      var sb = e.target.closest('[data-single-btn]');
      if (sb) { runSingleLanguage(sb.getAttribute('data-single-btn')); return; }
      var db = e.target.closest('[data-detail-btn]');
      if (db) { P.results.openDetailModal(db.getAttribute('data-detail-btn')); return; }
      var vb = e.target.closest('[data-source-btn]');
      if (vb) { P.openSourceModal(vb.getAttribute('data-source-btn')); }
    };
  }

  function renderConsoles() {
    var inputInfo = getValidatedInput(true);
    var currentN = inputInfo ? inputInfo.N : null;

    P.LANG_ORDER.forEach(function (id) {
      var card = P.$('cc-' + id);
      if (!card) return;
      var m = P.meta(id);
      var ls = S.status && S.status.languages ? S.status.languages[id] : null;
      var ready = ls ? ls.ready : false;
      var readyEl = P.$('cc-ready-' + id);
      readyEl.className = 'cc-ready' + (ready ? '' : ' not-ready');
      readyEl.textContent = ready ? '● 已就绪' : '○ 待编译';

      var manifest = ls && ls.manifest ? ls.manifest : null;
      var sizeInfo = manifest && manifest.sizeKB != null ? ('产物 ' + manifest.sizeKB + ' KB') : m.engineLabel;

      // Choose best display result: summary entry for current summary number, else latestByLang matching current N, else latestByLang
      var latest = S.latestByLang[id] || null;
      var summaryEntry = S.summary && S.summary.number === currentN && S.summary.perLang ? S.summary.perLang[id] : null;

      var kernelStr = '—', extStr = '—', countStr = '—';
      var factors = null;
      if (summaryEntry && summaryEntry.runsOk > 0) {
        kernelStr = P.fmtMs(summaryEntry.selectedMetric, true);
        extStr = P.fmtMs(summaryEntry.externalMs.median, true);
        countStr = String(summaryEntry.factors.length);
        factors = summaryEntry.factors;
      } else if (latest && latest.ok && latest.kernelMs != null) {
        kernelStr = P.fmtMs(latest.kernelMs, true);
        extStr = P.fmtMs(latest.externalMs, true);
        countStr = String(latest.factors ? latest.factors.length : 0);
        factors = latest.factors || latest.canonicalFactors;
      }

      P.$('cc-kernel-' + id).textContent = kernelStr;
      P.$('cc-ext-' + id).textContent = extStr;
      P.$('cc-count-' + id).textContent = countStr;

      var fBox = P.$('cc-factors-' + id);
      if (factors && factors.length) {
        var sameN = !currentN || !latest || !latest.number || latest.number === currentN;
        var textHtml = factors.map(function (f) { return '<span title="位数：' + String(f).length + '">' + P.esc(f) + '</span>'; }).join(' × ');
        fBox.innerHTML = textHtml;
        if (!sameN) fBox.innerHTML = '<div style="color:#fcd34d;font-family:var(--sans);font-size:10.5px;margin-bottom:4px">注：这是上一次不同输入 N 的结果</div>' + textHtml;
      } else if (latest && !latest.ok) {
        fBox.innerHTML = '<span style="color:#fda4af">' + P.esc(latest.error || '运行失败') + '</span>';
      } else {
        fBox.textContent = '尚未运行 · 点击下方「单独分解」直接调用该程序处理当前 N';
      }

      var stEl = P.$('cc-status-' + id);
      stEl.className = 'cc-single-status' + (S.singleRunning[id] ? ' running' : '');
      if (S.singleRunning[id]) {
        stEl.textContent = '⏳ 正在单独调用 ' + m.name + ' 分解当前 N（预热 ' + (S.warmups[id] || 0) + ' 次）...';
      } else if (latest) {
        stEl.textContent = (latest.ok && latest.verified ? '✓ 最近运行已核验' : '最近运行未通过') + ' · ' + sizeInfo + ' · 预热 ' + (latest.warmup || 0);
        if (!latest.ok) { stEl.classList.add('error'); stEl.textContent = '✗ ' + (latest.error || '失败') + ' · ' + sizeInfo; }
      } else {
        stEl.textContent = '就绪 · ' + sizeInfo + ' · 默认预热 ' + (S.warmups[id] || 0) + ' 次';
      }

      var btn = P.$('[data-single-btn="' + id + '"]');
      if (btn) btn.disabled = !!(S.running || S.singleRunning[id]);
    });
  }

  async function runSingleLanguage(lang) {
    if (S.running) { P.toast('批量对决或扫描正在进行，请先完成或点击「终止」', 'info'); return; }
    if (S.singleRunning[lang]) { P.toast('该语言正在单独运行中', 'info'); return; }
    var input = getValidatedInput(false);
    if (!input) return;

    // Auto-build if needed
    if (S.status && S.status.languages && S.status.languages[lang] && !S.status.languages[lang].ready) {
      P.toast(P.meta(lang).name + ' 尚未就绪，正在先自动编译...', 'info', 4000);
      await buildLanguagesApi([lang]);
      await fetchStatus();
      if (S.status.languages[lang] && !S.status.languages[lang].ready) {
        P.toast('自动编译未成功，请打开「构建状态」查看编译日志', 'error', 5000);
        P.openBuildModal();
        return;
      }
    }

    S.singleRunning[lang] = true;
    renderConsoles();
    // Also reflect on lane for visual feedback
    if (!S.running) {
      S.lanes[lang].status = 'running';
      S.lanes[lang].startPerf = performance.now();
      S.lanes[lang].warmup = S.warmups[lang] || 0;
      updateLaneDOM(lang);
    }

    try {
      var resp = await P.postJson('/api/factor', {
        lang: lang,
        number: input.N,
        warmup: S.warmups[lang] || 0,
        timeoutMs: Math.max(S.timeoutMs, 60000),
        algo: S.algo || 'auto',
      });
      var r = resp.result || {};
      r.number = input.N;
      r.numberDigits = input.digits;
      r.isStandalone = true;
      S.latestByLang[lang] = r;
      S.latestStandalone[lang] = r;
      if (r.optFeatures || r.algoUsed) {
        if (!S.observedOpt) S.observedOpt = {};
        S.observedOpt[lang] = { optFeatures: r.optFeatures || '', algoUsed: r.algoUsed || '', engine: r.engine || '' };
      }
      if (!S.standaloneHistory[lang]) S.standaloneHistory[lang] = [];
      S.standaloneHistory[lang].push(r);
      if (S.standaloneHistory[lang].length > 20) S.standaloneHistory[lang].shift();

      if (!S.running) {
        S.lanes[lang].status = r.ok && r.verified ? 'done' : 'error';
        S.lanes[lang].kernelMs = r.kernelMs;
        S.lanes[lang].externalMs = r.externalMs;
        S.lanes[lang].round = 0;
        S.lanes[lang].statusText = '独立调用完成 ✓';
        updateLaneDOM(lang);
      }

      if (r.ok && r.verified) {
        P.toast(P.meta(lang).name + ' 完成：核心 ' + P.fmtMs(r.kernelMs) + ' · 端到端 ' + P.fmtMs(r.externalMs) + ' · ' + r.factors.length + ' 个素因子', 'success', 5000);
      } else {
        P.toast(P.meta(lang).name + ' 未成功完成：' + (r.error || r.verifyError || '未知原因'), 'error', 6000);
      }
    } catch (e) {
      P.toast('调用 ' + P.meta(lang).name + ' 失败：' + e.message, 'error', 6000);
    } finally {
      S.singleRunning[lang] = false;
      renderConsoles();
      if (S.detailOpenLang === lang && !P.$('detailModal').classList.contains('hidden')) {
        P.results.openDetailModal(lang);
      }
    }
  }
  P.runSingleLanguage = runSingleLanguage;

  // ---------------- Build management ----------------
  function updateBuildStatusUI() {
    var ls = S.status && S.status.languages ? S.status.languages : {};
    var notReady = P.LANG_ORDER.filter(function (id) { return !ls[id] || !ls[id].ready; });
    var allBuilt = P.LANG_ORDER.every(function (id) { return ls[id] && ls[id].manifest && ls[id].manifest.ok; });
    var pip = P.$('buildStatusPip');
    pip.className = 'status-pip ' + (notReady.length ? 'bad' : (allBuilt ? 'ok' : 'warn'));
    pip.title = notReady.length ? ('未就绪：' + notReady.join(', ')) : '所有语言均已就绪';

    if (notReady.length) {
      P.$('buildBanner').classList.remove('hidden');
      P.$('buildBannerText').textContent = '缺少：' + notReady.map(function (id) { return P.meta(id).name; }).join('、') + '。点击右侧按钮一键编译（JS 为脚本，Python 为解释执行）。';
    } else {
      P.$('buildBanner').classList.add('hidden');
    }
    renderConsoles();
  }

  async function fetchStatus() {
    try {
      var r = await fetch('/api/status');
      var data = await r.json();
      S.status = data;
      if (data.defaultWarmups) {
        S.defaultWarmups = data.defaultWarmups;
      }
      if (data.env) {
        P.$('envCpu').textContent = data.env.cpuModel + ' · ' + data.env.logicalCores + ' 逻辑线程';
        P.$('envCpu').title = data.env.cpuModel + ' (' + data.env.logicalCores + ' 线程, 内存 ' + data.env.totalMemGB + ' GB)';
        P.$('footerInfo').textContent = data.env.platform + ' · Node ' + data.env.nodeVersion + ' · ' + data.env.cpuModel;
      }
      updateBuildStatusUI();
      return data;
    } catch (e) {
      P.toast('无法连接本地后端服务器：' + e.message, 'error', 6000);
      return null;
    }
  }

  async function buildLanguagesApi(ids) {
    var btnTextBackup = null;
    try {
      P.toast('开始编译 ' + ids.map(function (i) { return P.meta(i).shortName; }).join(', ') + ' ...（Rust LTO 与原生优化需要十几秒）', 'info', 8000);
      var resp = await P.postJson('/api/build', { langs: ids });
      if (!resp.ok) {
        P.toast('部分语言编译失败：' + (resp.failed || []).map(function (i) { return P.meta(i).name; }).join(', ') + '。请查看构建日志。', 'error', 8000);
      } else {
        P.toast('✅ 构建成功！' + ids.length + ' 种语言的程序/字节码/脚本校验全部就绪', 'success', 5000);
      }
      // Refresh status from server to update manifest sizes
      await fetchStatus();
      // Clear source code cache to reload manifest metadata
      S.codeCache = {};
      if (!P.$('buildModal').classList.contains('hidden')) renderBuildModalBody();
      void btnTextBackup;
      return resp;
    } catch (e) {
      P.toast('编译请求出错：' + e.message, 'error', 6000);
      throw e;
    }
  }

  function openBuildModal() {
    P.openModal('buildModal');
    renderBuildModalBody();
    // Fetch fresh status in background
    fetchStatus().then(function () { renderBuildModalBody(); });
  }
  P.openBuildModal = openBuildModal;

  function renderBuildModalBody() {
    var ls = S.status && S.status.languages ? S.status.languages : {};
    var env = S.status && S.status.env ? S.status.env : { toolchains: {} };
    var rows = P.LANG_ORDER.map(function (id) {
      var m = P.meta(id);
      var item = ls[id] || {};
      var mf = item.manifest;
      var stHtml = item.ready
        ? '<span class="verify-pill ok">✓ 就绪</span>'
        : '<span class="verify-pill bad">✗ 未就绪</span>';
      var sizeStr = mf && mf.sizeKB != null ? (mf.sizeKB + ' KB') : '—';
      var shaStr = mf && mf.sha256 ? mf.sha256.slice(0, 14) + '…' : '—';
      var cmdStr = mf && mf.commands && mf.commands.length ? mf.commands.join('\n') : (m.engineClass === 'JIT' && id === 'js' ? 'node src/js/factor.js（V8 运行时 JIT）' : (id === 'python' ? 'python src/python/factor.py（CPython 解释执行）' : '尚未构建'));
      var logHtml = mf && mf.log ? '<details style="margin-top:6px"><summary class="muted-xs" style="cursor:pointer">编译输出 / 日志</summary><pre class="raw-pre" style="max-height:160px;margin-top:6px">' + P.esc(mf.log.slice(-3000)) + '</pre></details>' : '';
      return '<tr>' +
        '<td><input type="checkbox" class="build-check" value="' + id + '" checked /></td>' +
        '<td><div style="display:flex;align-items:center;gap:8px;font-weight:700">' + P.monogramHtml(id) + '<span>' + P.esc(m.name) + '</span></div><div style="margin-top:4px">' + P.engineBadgeHtml(id) + '</div></td>' +
        '<td>' + stHtml + '</td>' +
        '<td class="mono" style="font-size:11.5px">' + P.esc(mf && mf.artifactPath ? mf.artifactPath : (m.exeRel || m.scriptRel || m.classDirRel || '')) + '<br/><span class="muted-xs">' + sizeStr + ' · sha256: ' + shaStr + '</span></td>' +
        '<td><div class="cmd-box" style="margin:0;font-size:11px;max-width:460px">' + P.esc(cmdStr) + '</div>' + logHtml + '</td>' +
      '</tr>';
    }).join('');

    P.$('buildModalBody').innerHTML =
      '<div class="meta-kv">' +
        '<div class="kv-item"><span class="kv-key">CPU</span><span class="kv-val">' + P.esc(env.cpuModel || '') + ' (' + (env.logicalCores || '-') + ' 线程)</span></div>' +
        '<div class="kv-item"><span class="kv-key">GCC</span><span class="kv-val">' + P.esc(env.toolchains.gcc || '-') + '</span></div>' +
        '<div class="kv-item"><span class="kv-key">NASM</span><span class="kv-val">' + P.esc(env.toolchains.nasm || '-') + '</span></div>' +
        '<div class="kv-item"><span class="kv-key">Rust</span><span class="kv-val">' + P.esc(env.toolchains.rustc || '-') + '</span></div>' +
        '<div class="kv-item"><span class="kv-key">Java</span><span class="kv-val">' + P.esc(env.toolchains.javac || '-') + '</span></div>' +
        '<div class="kv-item"><span class="kv-key">Node / Python</span><span class="kv-val">' + P.esc(env.toolchains.node || '') + ' / ' + P.esc(env.toolchains.python || '') + '</span></div>' +
      '</div>' +
      '<div style="overflow-x:auto"><table class="build-table"><thead><tr><th>选择</th><th>语言 / 方式</th><th>状态</th><th>产物与大小</th><th>编译命令与日志</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div class="flex-gap" style="margin-top:16px">' +
        '<button class="btn btn-primary btn-sm" id="btnModalBuildSelected">编译所选程序</button>' +
        '<button class="btn btn-ghost btn-sm" id="btnModalBuildNative">仅编译原生 AOT 四项 (C/Rust/Java/ASM)</button>' +
        '<span class="muted-xs" id="buildModalHint">提示：并行测试运行期间无法启动编译，以免干扰计时。</span>' +
      '</div>';

    P.$('btnModalBuildSelected').onclick = async function () {
      var ids = P.$$('#buildModalBody .build-check').filter(function (c) { return c.checked; }).map(function (c) { return c.value; });
      if (!ids.length) { P.toast('请至少勾选一种要编译的语言', 'info'); return; }
      this.disabled = true;
      this.textContent = '正在编译中（请稍候）...';
      try { await buildLanguagesApi(ids); } catch (_) {}
      renderBuildModalBody();
    };
    P.$('btnModalBuildNative').onclick = async function () {
      this.disabled = true;
      this.textContent = '正在编译 AOT...';
      try { await buildLanguagesApi(['c', 'rust', 'java', 'asm']); } catch (_) {}
      renderBuildModalBody();
    };
  }

  // ---------------- History ----------------
  async function openHistoryModal() {
    P.openModal('historyModal');
    P.$('historyModalBody').innerHTML = '<div class="muted-sm">正在读取历史记录...</div>';
    try {
      var r = await fetch('/api/history');
      var data = await r.json();
      var h = data.history || [];
      if (!h.length) {
        P.$('historyModalBody').innerHTML = '<div class="sweep-note">还没有保存的正式对决记录。完成一场未中途取消的批量对决后，结果会自动保存在这里（最多保留 50 场）。</div>';
        return;
      }
      P.$('historyModalBody').innerHTML =
        '<div class="flex-gap" style="margin-bottom:12px"><button class="btn btn-xs btn-ghost" id="btnClearHistory">清空历史记录</button><span class="muted-xs">点击「载入此题」可将该大数填入上方输入框再次对决</span></div>' +
        h.map(function (item) {
          var d = item.finishedAt ? new Date(item.finishedAt).toLocaleString('zh-CN', { hour12: false }) : '';
          var pills = (item.entries || []).filter(function (e) { return e.rank > 0; }).sort(function (a, b) { return a.rank - b.rank; }).map(function (e) {
            var m = P.meta(e.lang);
            return '<span style="display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--text-2)"><span style="color:' + m.color + ';font-weight:700">' + P.esc(m.shortName) + '</span>' + P.ratioPillHtml(e.timeRatio, null, '中位 ' + P.fmtMs(e.medianMs)) + '</span>';
          }).join('');
          return '<div class="history-item">' +
            '<div class="history-top">' +
              '<div><strong>' + P.esc(item.presetLabel || (item.digits + ' 位自定义输入')) + '</strong> <span class="muted-xs">' + d + '</span></div>' +
              '<div class="flex-gap">' +
                '<span class="muted-xs">' + (item.mode === 'parallel' ? '并行' : '交替') + ' · ' + item.rounds + ' 轮 · 基准 ' + (item.baselineLang ? P.meta(item.baselineLang).shortName : '-') + ' (' + P.fmtMs(item.baselineMs) + ')</span>' +
                '<button class="btn btn-xs btn-primary-soft" data-history-n="' + P.esc(item.number) + '">载入此题 N</button>' +
              '</div>' +
            '</div>' +
            '<div class="mono muted-xs" style="margin-bottom:7px;color:#7dd3fc;word-break:break-all">' + P.esc(P.group4(item.number)) + '</div>' +
            '<div class="history-ratios">' + pills + '</div>' +
          '</div>';
        }).join('');

      P.$('historyModalBody').onclick = function (e) {
        var b = e.target.closest('[data-history-n]');
        if (b) {
          P.$('numberInput').value = b.getAttribute('data-history-n');
          updateNumberUI();
          P.closeModal('historyModal');
          P.toast('已载入历史大数 N，可点击「开始巅峰对决」重新测试', 'success');
          return;
        }
        if (e.target.closest('#btnClearHistory')) {
          P.postJson('/api/history/clear', {}).then(function () { openHistoryModal(); P.toast('历史记录已清空', 'success'); });
        }
      };
    } catch (e) {
      P.$('historyModalBody').innerHTML = '<div class="sweep-note">读取失败：' + P.esc(e.message) + '</div>';
    }
  }

  // ---------------- Source & Methodology Modal ----------------
  var KEYWORDS = {
    c: 'if else for while do return break continue switch case default struct typedef static inline const unsigned signed void int long short char uint64_t uint32_t uint8_t size_t NULL true false sizeof extern volatile restrict'.split(' '),
    rust: 'fn let mut const struct impl pub use mod return if else for while loop match break continue in as ref move dyn trait where Self self u8 u16 u32 u64 u128 usize i64 isize bool true false String Vec Some None Ok Err'.split(' '),
    java: 'public private protected static final class interface void int long boolean char byte short double float new return if else for while do break continue switch case default import package extends implements try catch finally throw throws true false null var'.split(' '),
    js: 'const let var function return if else for while do break continue of in new true false null undefined typeof switch case default async await class export import require module'.split(' '),
    python: 'def return if elif else for while in not and or is None True False import from as with class lambda break continue pass raise yield try except finally global nonlocal'.split(' '),
    asm: 'section global extern default rel bits align times resb resw resd resq resq db dw dd dq equ call ret push pop mov movzx movsx lea add sub adc sbb mul imul div idiv xor or and not cmp test jmp je jne jz jnz ja jae jb jbe jg jge jl jle jc jnc loop shl shr sar rol ror inc dec nop xchg cmova cmovb cmovae cmovbe cmovg cmovl cmovge cmovle rax rbx rcx rdx rsi rdi rbp rsp r8 r9 r10 r11 r12 r13 r14 r15 eax ebx ecx edx esi edi ebp esp ax bx cx dx al bl cl dl byte word dword qword ptr'.split(' '),
  };
  var KW_SETS = {};
  Object.keys(KEYWORDS).forEach(function (k) {
    var s = {};
    KEYWORDS[k].forEach(function (w) { s[w] = true; });
    KW_SETS[k] = s;
  });

  function highlightCode(src, langId) {
    var re;
    if (langId === 'asm') {
      re = /(;[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b(?:0[xX][0-9a-fA-F]+|\d[0-9a-fA-F]*h|\d+)\b)|([A-Za-z_.][A-Za-z0-9_.]*)/g;
    } else if (langId === 'python') {
      re = /(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d+)?)\b)|([A-Za-z_][A-Za-z0-9_]*)/g;
    } else {
      re = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b(?:0[xX][0-9a-fA-F_]+|\d+(?:\.\d+)?)\b)|([A-Za-z_][A-Za-z0-9_]*)/g;
    }
    var kw = KW_SETS[langId] || {};
    var out = '', last = 0, m;
    while ((m = re.exec(src)) !== null) {
      out += P.esc(src.slice(last, m.index));
      if (m[1]) out += '<span class="tok-com">' + P.esc(m[1]) + '</span>';
      else if (m[2]) out += '<span class="tok-str">' + P.esc(m[2]) + '</span>';
      else if (m[3]) out += '<span class="tok-num">' + P.esc(m[3]) + '</span>';
      else if (m[4]) out += kw[m[4]] ? ('<span class="tok-kw">' + P.esc(m[4]) + '</span>') : P.esc(m[4]);
      last = m.index + m[0].length;
      if (m[0].length === 0) re.lastIndex++;
    }
    out += P.esc(src.slice(last));
    return out;
  }

  function codeBlockHtml(content, langId) {
    var lines = String(content || '').split('\n');
    var nums = [];
    for (var i = 1; i <= lines.length; i++) nums.push(i);
    return '<div class="code-wrap"><div class="code-gutter">' + nums.join('\n') + '</div><pre class="code-pre">' + highlightCode(content, langId) + '</pre></div>';
  }

  P.openSourceModal = function (langKey) {
    P.openModal('sourceModal');
    renderSourceNav();
    renderSourceContent(langKey || S.sourceActiveLang || 'spec');
  };

  function renderSourceNav() {
    var nav = P.$('sourceNav');
    var items = [{ id: 'spec', label: '算法规范 & 方法论', color: '#facc15' }].concat(P.LANG_ORDER.map(function (id) {
      var m = P.meta(id);
      return { id: id, label: m.name, color: m.color, sub: m.engineShort };
    }));
    nav.innerHTML = items.map(function (it) {
      return '<button class="sn-btn' + (S.sourceActiveLang === it.id ? ' active' : '') + '" data-src-lang="' + it.id + '">' +
        '<span class="sn-dot" style="background:' + it.color + '"></span>' +
        '<span style="flex:1">' + P.esc(it.label) + '</span>' +
        (it.sub ? '<span class="muted-xs" style="font-size:10px">' + it.sub + '</span>' : '') +
      '</button>';
    }).join('');
    nav.onclick = function (e) {
      var b = e.target.closest('[data-src-lang]');
      if (b) renderSourceContent(b.getAttribute('data-src-lang'));
    };
  }

  async function renderSourceContent(langKey) {
    S.sourceActiveLang = langKey;
    S.sourceActiveFile = 0;
    renderSourceNav();
    var box = P.$('sourceContent');

    if (langKey === 'spec') {
      box.innerHTML = methodologyHtml() + '<div class="muted-xs" id="specRawHint">正在加载完整规范文本...</div><pre class="raw-pre hidden" id="specRawPre" style="max-height:360px"></pre><button class="btn btn-xs btn-ghost" id="btnToggleSpecRaw" style="margin-top:8px">展开 / 收起原始规范 Markdown</button>';
      P.$('btnToggleSpecRaw').onclick = function () { P.$('specRawPre').classList.toggle('hidden'); };
      try {
        var r = await fetch('/api/source?lang=spec');
        var d = await r.json();
        if (S.sourceActiveLang === 'spec' && d.files && d.files[0]) {
          P.$('specRawPre').textContent = d.files[0].content;
          P.$('specRawHint').textContent = '完整统一规范（docs/ALGORITHM_SPEC.md）已内嵌如下：';
        }
      } catch (_) {}
      return;
    }

    box.innerHTML = '<div class="muted-sm">正在加载源代码...</div>';
    try {
      var r = await fetch('/api/source?lang=' + encodeURIComponent(langKey));
      var d = await r.json();
      if (S.sourceActiveLang !== langKey) return;
      S.codeCache[langKey] = d;
      renderLangSource(d);
    } catch (e) {
      box.innerHTML = '<div class="sweep-note">加载失败：' + P.esc(e.message) + '</div>';
    }
  }

  function renderLangSource(d) {
    var box = P.$('sourceContent');
    var m = P.meta(d.lang);
    var mf = d.manifest;
    P.$('sourceModalTitle').textContent = m.name + ' · 源代码与编译配置';

    var kvHtml = '<div class="meta-kv">' +
      '<div class="kv-item"><span class="kv-key">执行方式</span><span class="kv-val">' + P.esc(m.engineLabel) + ' — ' + P.esc(m.runtimeDesc || '') + '</span></div>' +
      '<div class="kv-item"><span class="kv-key">编译器/引擎</span><span class="kv-val">' + P.esc(mf && mf.compiler ? mf.compiler : '-') + '</span></div>' +
      '<div class="kv-item"><span class="kv-key">编译说明</span><span class="kv-val">' + P.esc(mf && mf.compileNote ? mf.compileNote : '-') + '</span></div>' +
      '<div class="kv-item"><span class="kv-key">产物大小</span><span class="kv-val">' + (mf && mf.sizeKB != null ? (mf.sizeKB + ' KB') : '—') + ' · SHA256 ' + (mf && mf.sha256 ? P.esc(mf.sha256.slice(0, 16)) + '…' : '—') + '</span></div>' +
    '</div>';

    var cmds = mf && mf.commands && mf.commands.length ? mf.commands.map(function (c) { return P.esc(c); }).join('\n') : '';
    var cmdHtml = cmds ? '<div class="muted-xs" style="margin:8px 0 4px">构建 / 校验命令</div><div class="cmd-box">' + cmds + '</div>' : '';

    var actions = '<div class="flex-gap" style="margin-bottom:12px">' +
      (d.lang !== 'js' && d.lang !== 'python' ? '<button class="btn btn-xs btn-primary-soft" id="btnRebuildThisLang">重新编译此程序</button>' : '') +
      '<button class="btn btn-xs btn-ghost" id="btnRefreshThisSource">刷新源码</button>' +
      (mf && mf.log ? '<span class="muted-xs">' + (mf.ok ? '✓ 最近构建成功 (' + mf.buildMs + ' ms)' : '✗ 最近构建失败') + '</span>' : '') +
    '</div>';

    var logDetails = mf && mf.log ? '<details style="margin-bottom:12px"><summary class="muted-xs" style="cursor:pointer">查看构建日志</summary><pre class="raw-pre" style="margin-top:6px;max-height:180px">' + P.esc(mf.log) + '</pre></details>' : '';

    var files = d.files || [];
    var fileTabsHtml = files.length > 1
      ? '<div class="file-tabs" id="srcFileTabs">' + files.map(function (f, idx) {
          return '<button class="ftab' + (idx === S.sourceActiveFile ? ' active' : '') + '" data-file-idx="' + idx + '">' + P.esc(f.label) + '</button>';
        }).join('') + '</div>'
      : (files.length === 1 ? '<div class="file-tabs"><span class="ftab active">' + P.esc(files[0].label) + '</span><span class="muted-xs" style="align-self:center">共 ' + String(files[0].content).split('\n').length + ' 行</span></div>' : '');

    var activeFile = files[S.sourceActiveFile] || files[0];
    var codeHtml = activeFile ? codeBlockHtml(activeFile.content, d.lang) : '<div class="muted-xs">未找到源码文件</div>';

    box.innerHTML = kvHtml + cmdHtml + actions + logDetails + fileTabsHtml + codeHtml;

    var reBtn = P.$('btnRebuildThisLang');
    if (reBtn) reBtn.onclick = async function () {
      reBtn.disabled = true; reBtn.textContent = '正在编译...';
      try {
        await buildLanguagesApi([d.lang]);
        S.codeCache = {};
        renderSourceContent(d.lang);
      } finally { if (reBtn) { reBtn.disabled = false; reBtn.textContent = '重新编译此程序'; } }
    };
    P.$('btnRefreshThisSource').onclick = function () { renderSourceContent(d.lang); };
    var ftabs = P.$('srcFileTabs');
    if (ftabs) ftabs.onclick = function (e) {
      var b = e.target.closest('[data-file-idx]');
      if (!b) return;
      S.sourceActiveFile = parseInt(b.getAttribute('data-file-idx'), 10);
      renderLangSource(d);
    };
  }

  function methodologyHtml() {
    return '<div class="spec-doc">' +
      '<h3>1. 执行方式分层：AOT 机器码 · JIT 即时编译 · 解释执行</h3>' +
      '<table><thead><tr><th>类别</th><th>语言</th><th>本实验的处理方式</th><th>特点与代价</th></tr></thead><tbody>' +
      '<tr><td><b>AOT 原生机器码</b></td><td>C / Rust / 汇编</td><td>GCC -O3 -march=x86-64-v2 -mtune=native；rustc -O + LTO + target-cpu=native；NASM -f win64 + gcc 链接</td><td>编译期直接生成 CPU 指令；无运行时编译开销，启动极快</td></tr>' +
      '<tr><td><b>JIT 编译</b></td><td>Java / JavaScript</td><td>Java 先用 javac 编译为 .class 字节码，运行时 HotSpot C2 编译热点为机器码；JS 由 V8 Ignition/TurboFan 在运行时编译为机器码</td><td>首次执行未编译热点较慢；预热后接近原生速度，但进程冷启动开销仍存在</td></tr>' +
      '<tr><td><b>解释 + 原生扩展</b></td><td>Python</td><td>CPython 3.13 解释器负责任务与算法编排，大数运算调用项目 venv 内的 gmpy2（GMP 原生汇编库），并提供 --engine int 纯解释对照</td><td>算法控制仍在 Python 字节码层；核心大数乘法、取模、gcd、模幂都在 GMP 的 C/汇编层完成，速度提升一个数量级以上</td></tr>' +
      '</tbody></table>' +

      '<h3>2. 三层计时口径（界面同时展示，主榜以核心耗时为准）</h3>' +
      '<ul>' +
      '<li><b>核心分解耗时 kernelTimeNs（主指标）</b>：在程序内部紧夹 <code>factorCore(N)</code>（含前 256 小素数试除、Miller-Rabin、Pollard-Brent 递归分解与因子升序排序）前后读表。不含参数解析、小素数筛表生成、预热、十进制字符串转换、JSON 序列化与进程启动。</li>' +
      '<li><b>进程内全程 totalTimeNs</b>：从 main 第一行到准备输出 JSON 之前。包含解析、筛表、JIT 预热、核心分解与结果格式化。它与核心耗时的差值直接反映「预热 + 序列化」的内部成本。</li>' +
      '<li><b>外部端到端 externalMs</b>：由 Node 后端从 spawn() 到子进程退出的实测墙钟时间。包含操作系统创建进程、加载可执行文件、JVM/Node/Python 解释器启动。与「进程内全程」的差值约等于进程启动开销。</li>' +
      '</ul>' +

      '<h3>3. v2 公平性设计：算法与指令自由，数学结果严格核验</h3>' +
      '<ul>' +
      '<li><b>统一素性检验基准</b>：所有语言共用同一套 24 个固定基数 Miller-Rabin（不用随机基数），保证不会把伪素数当素因子。</li>' +
      '<li><b>最优策略自主分流（不要求步数对齐）</b>：v2 明确允许各语言自由选择 Pollard-Brent 批大小 m、算术实现（512 位 Montgomery / mulx / ADX 双进位链 / 原生 BigInt / GMP）以及在 Pollard p-1、Pollard-ρ 与 ECM 之间的混合分流策略。因此各语言的 Pollard 迭代步数（rhoSteps）不要求相等——这正是工程实战的真实形态。</li>' +
      '<li><b>多算法工具箱</b>：CLI 统一支持 <code>--algo auto|pollard|pminus1|ecm</code> 四种模式。pollard 只用纯 Pollard-Brent；pminus1 用 Stage 1（默认 B1=10 万）后回退 Pollard；ecm 用 Suyama 曲线 Montgomery XZ 点运算与 Stage 1 + Stage 2 BSGS 大步小步扩展；auto 由各语言自由组合最优流水线。</li>' +
      '<li><b>底层大数算术生态差异</b>：C / Rust / 汇编使用定宽 512 位（8×64 位 limb，覆盖 128 位十进制所需的约 426 bit）Montgomery 模乘与硬件指令加速；Java 用 BigInteger（含 JVM 内建 modPow intrinsics）；JS 用原生 BigInt（C++ 实现）；Python 用 gmpy2 调用 GMP。</li>' +
      '<li><b>反作弊与交叉核验</b>：后端绝不把已知因子传给子进程，只传 <code>--number N</code>。返回结果后由后端 BigInt 重乘验证 <code>∏factors === N</code>，并用另一组独立基数的 Miller-Rabin 复核每个因子确为素数。</li>' +
      '<li><b>防编译器死代码消除</b>：预热阶段把分解出的因子哈希累加为 warmupChecksum 写入输出 JSON，编译器和 JIT 无法把预热循环优化掉。</li>' +
      '<li><b>环境隔离与抗抖动</b>：所有子进程工作目录、TEMP/TMP 均指向项目内 <code>build/.tmp</code>；正式模式单进程独占 CPU 并用拉丁方轮换出场顺序消除先后热机偏差。</li>' +
      '</ul>' +

      '<h3>4. 耗时倍数的定义（需求核心）</h3>' +
      '<ul>' +
      '<li>默认取各语言多轮核心耗时的<strong>中位数</strong>（也可在赛制面板切换为「最快单次」或「平均值」），找出<strong>运行时间最少的程序</strong>作为基准 B（记为 ×1.00）。</li>' +
      '<li>其他语言 X 的<strong>耗时倍数 = X 的统计耗时 ÷ B 的统计耗时</strong>。例如 ×3.50 表示 X 花的时间是基准的 3.5 倍（对应相对速度约为基准的 28.6%）。界面支持一键切换「耗时倍数 ×N」与「相对速度 %」视图。</li>' +
      '</ul>' +

      '<h3>5. 大数上限 128 位与「为什么不能盲目用两个 64 位素数相乘」</h3>' +
      '<p>Pollard-ρ 分解 N 的期望步数约为 <code>O(√p_min)</code>，其中 p_min 是 N 的<strong>最小素因子</strong>，而不是 N 本身的位数：</p>' +
      '<ul>' +
      '<li>若 100 位的 N 是两个约 50 位素数 p、q 的乘积，√p ≈ 10^25 次模乘——即便每秒算 10 亿次也要 3 亿年以上！这正是 RSA-2048 密码体系安全性的数学根基。</li>' +
      '<li>若 128 位的 N 是两个约 64 位素数的乘积，纯 Pollard-ρ 需要约 √p ≈ 10^32 次迭代，任何语言都无法在可接受时间内完成（这也是 RSA 的安全基础）。</li>' +
      '<li>因此本项目的常规 100~128 位基准题由<strong>多个可控规模的小素因子（约 11~13 位）乘上一个大素因子</strong>构成：保证恰为目标十进制位数，又能在秒级~几十秒级内被完整分解。</li>' +
      '<li>在「进阶算法实验室」中，我们额外提供了最小素因子为 20~22 位的大半素数专属题：这类题对纯 Pollard 是灾难，却正好是 <strong>ECM（椭圆曲线法）</strong>和（对 p-1 光滑预设）<strong>Pollard p-1</strong> 的主场——在同一道题上对比它们，就能亲眼看到算法复杂度带来的碾压级差距！</li>' +
      '<li>「复杂度分叉实验」固定 N 的总位数，让最小素因子位数逐步爬升并设置超时红线，绘制 Pollard 与 ECM 的对数耗时曲线分叉图。</li>' +
      '</ul>' +
    '</div>';
  }

  // ---------------- Export ----------------
  function stamp() {
    var d = new Date();
    function pad(n) { return String(n).padStart(2, '0'); }
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());
  }

  function exportJson() {
    if (!S.summary) { P.toast('暂无对决结果可导出，先运行一场对决吧', 'info'); return; }
    P.downloadFile('PRIME-GP-results-' + stamp() + '.json', JSON.stringify({
      exportedAt: new Date().toISOString(),
      environment: S.status ? S.status.env : null,
      settings: { rounds: S.rounds, mode: S.mode, baselineMetric: S.baselineMetric, warmups: S.warmups, timeoutMs: S.timeoutMs },
      summary: S.summary,
      standaloneRuns: S.standaloneHistory,
    }, null, 2), 'application/json;charset=utf-8');
    P.toast('完整 JSON 数据已导出', 'success');
  }

  function summaryAsText() {
    var s = S.summary;
    if (!s) return '';
    var lines = [
      'PRIME GP · 六语言大数质因分解对决（128 位 v2）',
      '目标 N (' + s.digits + ' 位, ' + s.bits + ' bit)：' + s.number,
      '模式：' + (s.mode === 'parallel' ? '并行' : '交替') + ' · 算法策略：' + (s.algo || 'auto') + ' · 轮数：' + s.rounds + ' · 统计口径：' + s.metricLabel,
      '基准程序：' + (s.baselineLang ? P.meta(s.baselineLang).name : '无') + '（' + P.fmtMs(s.baselineMs) + '，记为 ×1.00）',
      '',
    ];
    s.entries.slice().sort(function (a, b) { return (a.rank || 99) - (b.rank || 99); }).forEach(function (e) {
      if (e.selectedMetric == null) {
        lines.push('- ' + P.meta(e.lang).name + '：失败 / 超时');
      } else {
        lines.push(e.rank + '. ' + P.meta(e.lang).name + '：核心 ' + P.fmtMs(e.selectedMetric) + '（倍数 ×' + Number(e.timeRatio).toFixed(3) + '）｜端到端 ' + P.fmtMs(e.externalMs.median) + '｜CV ' + (e.runsOk > 1 ? (e.kernelMs.cv * 100).toFixed(1) + '%' : '-') + '｜算法 ' + (e.algoUsed || (e.rhoStepsMedian ? 'rhoSteps ' + P.fmtNum(e.rhoStepsMedian) : '-')));
      }
    });
    return lines.join('\n');
  }

  function exportHtml() {
    var s = S.summary;
    if (!s) { P.toast('暂无对决结果可导出，先运行一场对决吧', 'info'); return; }
    var rows = s.entries.slice().sort(function (a, b) { return (a.rank || 99) - (b.rank || 99); }).map(function (e) {
      var m = P.meta(e.lang);
      return '<tr><td>' + (e.rank || '—') + '</td><td><b style="color:' + m.color + '">' + P.esc(m.name) + '</b><br/><small>' + P.esc(m.engineLabel) + '</small></td>' +
        '<td>' + (e.selectedMetric != null ? P.fmtMs(e.selectedMetric) : '失败/超时') + '</td>' +
        '<td><b>' + (e.timeRatio != null ? '×' + Number(e.timeRatio).toFixed(3) : '—') + '</b></td>' +
        '<td>' + (e.runsOk > 0 ? P.fmtMs(e.kernelMs.min) + ' ~ ' + P.fmtMs(e.kernelMs.max) : '—') + '</td>' +
        '<td>' + (e.runsOk > 1 ? (e.kernelMs.cv * 100).toFixed(1) + '%' : '—') + '</td>' +
        '<td>' + (e.runsOk > 0 ? P.fmtMs(e.externalMs.median) : '—') + '</td>' +
        '<td><small>' + P.esc(e.algoUsed || ('rhoSteps ' + (e.rhoStepsMedian || 0))) + '</small></td></tr>';
    }).join('');

    var perLangFac = s.entries.filter(function (e) { return e.factors && e.factors.length; }).map(function (e) {
      return '<h3>' + P.esc(P.meta(e.lang).name) + ' 返回的素因子（' + e.factors.length + ' 个）</h3><p class="fac">' + e.factors.map(P.esc).join(' × ') + '</p>';
    }).join('');

    var html = [
      '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>PRIME GP 对决报告</title>',
      '<style>body{font-family:"Segoe UI","Microsoft YaHei",sans-serif;max-width:1100px;margin:30px auto;padding:0 20px;color:#1e293b;line-height:1.6}h1{margin-bottom:4px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #cbd5e1;padding:9px 11px;text-align:left;font-size:13px}th{background:#f1f5f9}small{color:#64748b}.box{background:#f8fafc;border-left:4px solid #2563eb;padding:12px 16px;border-radius:6px;margin:12px 0}.mono,.fac{font-family:Consolas,monospace;word-break:break-all;font-size:13px}.fac{background:#f8fafc;padding:10px;border-radius:6px}@media print{body{margin:0}}</style>',
      '</head><body>',
      '<h1>PRIME GP · 六语言 128 位大数质因分解对决报告</h1>',
      '<small>生成时间：' + P.esc(new Date().toLocaleString('zh-CN')) + '</small>',
      '<div class="box"><b>环境：</b>' + P.esc(S.status && S.status.env ? (S.status.env.cpuModel + ' · ' + S.status.env.logicalCores + ' 线程 · ' + S.status.env.platform) : '') + '<br/>',
      '<b>赛制：</b>' + (s.mode === 'parallel' ? '同屏并行' : '科学交替（独占 CPU）') + ' · ' + s.rounds + ' 轮 · 统计口径：' + P.esc(s.metricLabel) + '<br/>',
      '<b>基准程序：</b>' + (s.baselineLang ? P.esc(P.meta(s.baselineLang).name) : '无') + '（' + P.fmtMs(s.baselineMs) + '，记为 ×1.00；其他语言倍数 = 该语言耗时 ÷ 基准耗时）</div>',
      '<h2>目标大数 N（' + s.digits + ' 位 · ' + s.bits + ' bit）</h2><div class="box mono">' + P.esc(s.number) + '</div>',
      '<h2>成绩总榜</h2><table><thead><tr><th>排名</th><th>语言 / 引擎</th><th>核心耗时</th><th>耗时倍数</th><th>最快~最慢</th><th>CV 波动</th><th>端到端中位</th><th>实际算法策略</th></tr></thead><tbody>' + rows + '</tbody></table>',
      '<h2>数据解读</h2><ul>' + (s.insights || []).map(function (i) { return '<li><b>' + P.esc(i.title) + '：</b>' + P.esc(i.text) + '</li>'; }).join('') + '</ul>',
      '<h2>分解结果明细</h2><p>跨语言因子完全一致：' + (s.factorsIdentical ? '是 ✓' : '否 / 部分缺失') + '</p>' + perLangFac,
      '</body></html>',
    ].join('');
    P.downloadFile('PRIME-GP-report-' + stamp() + '.html', html, 'text/html;charset=utf-8');
    P.toast('精美 HTML 报告已导出，可直接用浏览器打开或打印 PDF', 'success');
  }

  // ---------------- Sweep Lab ----------------
  function bindSweepEvents() {
    P.$('sweepModeTabs').addEventListener('click', function (e) {
      var b = e.target.closest('[data-sweep]');
      if (!b) return;
      S.sweepMode = b.getAttribute('data-sweep');
      P.$$('#sweepModeTabs .sm-tab').forEach(function (x) { x.classList.toggle('active', x === b); });
      if (S.sweepMode === 'factorDigits') {
        P.$('sweepPointsInput').value = '6,7,8,9,10,11,12';
        P.$('sweepExplainText').innerHTML = '<strong>为什么推荐做这个实验？</strong> Pollard-ρ 找到最小素因子 p 的期望迭代次数约为 <code>√p</code>。当 p 的十进制位数 d 增加 2 位时，√p 就变为原来的 <strong>10 倍</strong>！在对数纵轴上，真实耗时曲线将紧贴一条斜率为 0.5 的直线——这就是为什么两个 50 位素数相乘的「100 位 RSA 半素数」让 Pollard 算法望尘莫及。本题测试点 N 均为 60 位半素数 <code>p_d × Q</code>（Q 为大素数），完美隔离最小素因子大小这一唯一变量。';
      } else {
        P.$('sweepPointsInput').value = '30,50,70,90,110,128';
        P.$('sweepExplainText').innerHTML = '<strong>总位数扫描看什么？</strong> 这里把 N 的总十进制位数从低拉到 128 位，同时把最小素因子保持在约 <strong>10 位</strong>（另一个大素因子补足位数）。因此 Pollard 找小因子的迭代量大致恒定，耗时增长主要来自 <strong>大整数模乘位宽增加导致的 Miller-Rabin 模幂与模乘成本上升</strong>，可以观察 C/Rust/ASM 定宽 512 位 Montgomery 运算与变精度 BigInt 在不同位宽下的扩展效率。';
      }
    });

    P.$('btnSweepStart').addEventListener('click', function () { startSweep(); });
  }

  async function startSweep() {
    if (S.running) { P.toast('已有任务正在运行，请先完成或终止', 'info'); return; }
    var parts = String(P.$('sweepPointsInput').value || '').split(/[,，\s]+/).map(function (s) { return parseInt(s, 10); }).filter(function (n) { return Number.isFinite(n) && n > 0; });
    var uniqueParts = [];
    parts.forEach(function (p) { if (uniqueParts.indexOf(p) < 0) uniqueParts.push(p); });
    uniqueParts.sort(function (a, b) { return a - b; });
    if (!uniqueParts.length || uniqueParts.length > 16) {
      P.toast('请输入 1~16 个有效的整数扫描点（用逗号分隔）', 'error');
      return;
    }
    var minAllow = S.sweepMode === 'factorDigits' ? 3 : 20;
    var maxAllow = S.sweepMode === 'factorDigits' ? 15 : 128;
    uniqueParts = uniqueParts.map(function (v) { return Math.max(minAllow, Math.min(maxAllow, v)); });

    var langs = P.LANG_ORDER.filter(function (id) { return S.selectedLangs.has(id); });
    if (!langs.length) { P.toast('请先在上方勾选至少一种参赛语言', 'error'); return; }

    var rounds = parseInt(P.$('sweepRoundsSelect').value, 10) || 2;
    var timeoutMs = parseInt(P.$('sweepTimeoutSelect').value, 10) || 45000;

    S.sweepLive = { mode: S.sweepMode, xs: [], labels: [], langs: langs, raw: {} };
    S.sweepResult = null;
    P.$('sweepLiveBar').classList.remove('hidden');
    P.$('sweepLiveText').textContent = '正在初始化扫描点...';
    P.$('sweepStatusText').textContent = '扫描运行中...';
    P.$('sweepSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
    setRunningUI(true, 'sweep');

    var ctrl = new AbortController();
    S.abortController = ctrl;

    try {
      await P.streamNdjson('/api/sweep', {
        mode: S.sweepMode, points: uniqueParts, langs: langs, rounds: rounds, timeoutMs: timeoutMs, warmup: S.warmups, algo: S.algo || 'auto',
      }, handleSweepEvent, ctrl.signal);
    } catch (e) {
      if (e.name !== 'AbortError') P.toast('扫描中断：' + e.message, 'error', 6000);
    } finally {
      setRunningUI(false, 'sweep');
      P.$('sweepLiveBar').classList.add('hidden');
      S.abortController = null;
    }
  }

  function buildLiveSweepViewData(live) {
    var xs = live.xs, labels = live.labels, langs = live.langs;
    var seriesMap = {}, ratiosMap = {};
    langs.forEach(function (lang) { seriesMap[lang] = {}; ratiosMap[lang] = {}; });

    xs.forEach(function (x, i) {
      var meds = {};
      var best = null;
      langs.forEach(function (lang) {
        var arr = (live.raw[x] && live.raw[x][lang]) || [];
        var med = P.median(arr);
        meds[lang] = med;
        seriesMap[lang][x] = med;
        if (med != null && (best === null || med < best)) best = med;
      });
      langs.forEach(function (lang) {
        var med = meds[lang];
        ratiosMap[lang][x] = (med != null && best && best > 0) ? (med / best) : null;
      });
      void i;
    });
    return { mode: live.mode, xs: xs, labels: labels, langs: langs, seriesMap: seriesMap, ratiosMap: ratiosMap };
  }

  function handleSweepEvent(ev) {
    if (!ev || !ev.type) return;
    if (ev.type === 'sweep_start') {
      var l = S.sweepLive;
      l.xs = ev.points.map(function (p) { return p.x; });
      l.labels = ev.points.map(function (p) { return p.label; });
      l.langs = ev.langs;
      l.raw = {};
      l.xs.forEach(function (x) { l.raw[x] = {}; });
      P.charts.renderSweep(buildLiveSweepViewData(l));
    } else if (ev.type === 'sweep_run_start') {
      P.$('sweepLiveText').textContent = '正在分解当前测试点：' + ev.x + ' · ' + P.meta(ev.lang).name + '（第 ' + ev.round + '/' + ev.totalRounds + ' 轮）';
    } else if (ev.type === 'sweep_run') {
      var l2 = S.sweepLive;
      if (l2 && l2.raw[ev.x]) {
        if (!l2.raw[ev.x][ev.lang]) l2.raw[ev.x][ev.lang] = [];
        if (ev.result && ev.result.ok && ev.result.verified && ev.result.kernelMs != null) {
          l2.raw[ev.x][ev.lang].push(ev.result.kernelMs);
        }
        P.charts.renderSweep(buildLiveSweepViewData(l2));
      }
    } else if (ev.type === 'sweep_summary') {
      S.sweepResult = ev;
      var seriesMap = {}, ratiosMap = {};
      ev.langs.forEach(function (lang) { seriesMap[lang] = {}; ratiosMap[lang] = {}; });
      (ev.xs || []).forEach(function (x) {
        ev.langs.forEach(function (lang) {
          var st = ev.matrix[x] && ev.matrix[x][lang];
          var m = st ? st.medianMs : null;
          seriesMap[lang][x] = m;
          ratiosMap[lang][x] = (ev.pointSummaries[x] && ev.pointSummaries[x].ratios) ? ev.pointSummaries[x].ratios[lang] : null;
        });
      });
      P.charts.renderSweep({ mode: ev.mode, xs: ev.xs, labels: ev.labels, langs: ev.langs, seriesMap: seriesMap, ratiosMap: ratiosMap });
      P.$('sweepStatusText').textContent = '最近扫描完成 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) + (ev.cancelled ? '（中途终止）' : '');
      P.toast('🧪 规模扫描完成！曲线与倍数热力矩阵已更新', 'success', 4500);
    } else if (ev.type === 'done' && ev.cancelled) {
      P.$('sweepStatusText').textContent = '扫描已手动终止';
      P.toast('规模扫描已终止，当前已绘制的数据点保留在图表中', 'info');
    } else if (ev.type === 'error') {
      P.toast('扫描错误：' + ev.error, 'error');
    }
  }

  // ---------------- Exports & Global events ----------------
  function bindGlobalEvents() {
    P.$('btnStart').addEventListener('click', function () { startBenchmark(); });
    P.$('btnEmptyQuickStart').addEventListener('click', function () { startBenchmark(3); });
    P.$('btnEmptySource').addEventListener('click', function () { P.openSourceModal('spec'); });
    P.$('btnCancel').addEventListener('click', cancelActive);
    P.$('btnOpenSource').addEventListener('click', function () { P.openSourceModal(S.sourceActiveLang || 'spec'); });
    P.$('btnBuildModal').addEventListener('click', openBuildModal);
    P.$('btnHistoryModal').addEventListener('click', openHistoryModal);

    P.$('btnQuickBuildMissing').addEventListener('click', async function () {
      var missing = P.LANG_ORDER.filter(function (id) { return S.status && S.status.languages && S.status.languages[id] && !S.status.languages[id].ready; });
      if (missing.length) await buildLanguagesApi(missing);
    });
    P.$('btnBuildBannerDetail').addEventListener('click', openBuildModal);

    // Export dropdown
    var exportMenu = P.$('exportMenu');
    P.$('btnExportToggle').addEventListener('click', function (e) {
      e.stopPropagation();
      exportMenu.classList.toggle('hidden');
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.dropdown')) exportMenu.classList.add('hidden');
    });
    P.$('btnExportHtml').addEventListener('click', function () { exportMenu.classList.add('hidden'); exportHtml(); });
    P.$('btnExportJson').addEventListener('click', function () { exportMenu.classList.add('hidden'); exportJson(); });
    P.$('btnCopySummaryText').addEventListener('click', function () {
      exportMenu.classList.add('hidden');
      if (!S.summary) { P.toast('暂无对决成绩可复制', 'info'); return; }
      P.copyText(summaryAsText(), '成绩汇总 ');
    });

    // Modal close handlers
    P.$$('.modal-close').forEach(function (btn) {
      btn.addEventListener('click', function () { P.closeModal(btn.getAttribute('data-close')); });
    });
    P.$$('.modal-backdrop').forEach(function (bd) {
      bd.addEventListener('click', function (e) { if (e.target === bd) bd.classList.add('hidden'); });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        P.$$('.modal-backdrop').forEach(function (bd) { bd.classList.add('hidden'); });
      }
    });
    window.addEventListener('resize', function () { P.charts.resizeAll(); });
  }

  // ---------------- Init ----------------
  async function init() {
    S.warmups = Object.assign({}, S.defaultWarmups);
    renderPresets();
    renderLangSelectGrid();
    renderLanes();
    renderRoundMatrix();
    buildConsoleSkeletons();
    bindSettingsEvents();
    bindSweepEvents();
    bindGlobalEvents();
    P.results.bindResultInteractions();
    P.fetchStatus = fetchStatus;
    P.buildLanguagesApi = buildLanguagesApi;
    P.selectPreset = selectPreset;
    startRafLoop();
    P.charts.initPlaceholders();

    var status = await fetchStatus();
    if (status) {
      S.presets = status.presets || [];
      S.defaultWarmups = status.defaultWarmups || S.defaultWarmups;
      S.warmups = Object.assign({}, S.defaultWarmups);
      renderPresets();
      renderLangSelectGrid();
      renderLanes();

      if (P.lab && P.lab.refreshFromStatus) P.lab.refreshFromStatus();
      // Default select 128-digit flagship warmup preset
      var defId = S.presets.some(function (p) { return p.id === 'd128-easy'; }) ? 'd128-easy' : (S.presets[0] && S.presets[0].id);
      if (defId) selectPreset(defId, false);
      else P.$('numberInput').value = '123456789012345678901234567890';
      updateNumberUI();
      renderConsoles();
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(window.PRIME);
