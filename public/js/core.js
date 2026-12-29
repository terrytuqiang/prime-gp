
'use strict';
window.PRIME = window.PRIME || {};

(function (P) {
  P.LANG_ORDER = ['c', 'rust', 'java', 'js', 'python', 'asm'];

  P.FALLBACK_META = {
    c: { id: 'c', name: 'C', shortName: 'C', monogram: 'C', color: '#38bdf8', color2: '#2563eb', engineClass: 'AOT', engineLabel: 'AOT 机器码', engineShort: 'AOT', runtimeDesc: 'GCC 原生机器码编译，无垃圾回收与运行时解释开销', defaultWarmup: 0 },
    rust: { id: 'rust', name: 'Rust', shortName: 'Rust', monogram: 'Rs', color: '#fb923c', color2: '#ea580c', engineClass: 'AOT', engineLabel: 'AOT 机器码', engineShort: 'AOT', runtimeDesc: 'rustc 原生机器码 + LTO 优化，零成本抽象与内存安全', defaultWarmup: 0 },
    java: { id: 'java', name: 'Java', shortName: 'Java', monogram: 'Jv', color: '#f43f5e', color2: '#b91c1c', engineClass: 'JIT', engineLabel: 'JIT 字节码', engineShort: 'JIT', runtimeDesc: 'javac 编译字节码，HotSpot JVM 在运行时将热点编译为机器码', defaultWarmup: 5 },
    js: { id: 'js', name: 'JavaScript', shortName: 'JS', monogram: 'JS', color: '#facc15', color2: '#eab308', engineClass: 'JIT', engineLabel: 'V8 JIT', engineShort: 'JIT', runtimeDesc: 'Node.js V8 引擎 JIT 编译脚本，BigInt 由 C++ 原生实现', defaultWarmup: 3 },
    python: { id: 'python', name: 'Python', shortName: 'Python', monogram: 'Py', color: '#34d399', color2: '#0ea5e9', engineClass: '解释', engineLabel: '解释执行', engineShort: '解释', runtimeDesc: 'CPython 解释器执行字节码（非机器码），int 大数底层由 C 实现', defaultWarmup: 0 },
    asm: { id: 'asm', name: '汇编 x86-64', shortName: 'ASM', monogram: 'ASM', color: '#a78bfa', color2: '#7c3aed', engineClass: 'AOT', engineLabel: 'AOT 机器码', engineShort: 'AOT', runtimeDesc: 'NASM 手写汇编指令直接汇编为 x86-64 机器码，无运行时间接层', defaultWarmup: 0 },
  };

  P.state = {
    status: null,
    presets: [],
    defaultWarmups: { c: 0, rust: 0, java: 5, js: 4, python: 0, asm: 0 },
    warmups: { c: 0, rust: 0, java: 5, js: 4, python: 0, asm: 0 },
    selectedPresetId: null,
    selectedLangs: new Set(P.LANG_ORDER),
    rounds: 3,
    mode: 'sequential',
    baselineMetric: 'median',
    timeoutMs: 90000,
    algo: 'auto',
    presetGroupFilter: '128',
    ratioView: 'ratio',
    logBar: false,
    logThree: true,
    running: false,
    runningKind: null,
    abortController: null,
    sessionInfo: null,
    startedPerf: 0,
    elapsedTimerId: null,
    lanes: {},
    matrix: {},
    runResultsByRound: {},
    summary: null,
    isFinalSummary: false,
    latestByLang: {},      // latest result (benchmark or standalone) for consoles
    latestStandalone: {},  // last /api/factor standalone results per lang
    standaloneHistory: {}, // arrays of standalone runs per lang
    factorDisplayLang: null,
    sort: { key: 'rank', dir: 1 },
    charts: {},
    codeCache: {},
    sourceActiveLang: 'spec',
    sourceActiveFile: 0,
    sweepMode: 'factorDigits',
    sweepLive: null,
    sweepResult: null,
  };

  P.meta = function (id) {
    if (P.state.status && P.state.status.languages && P.state.status.languages[id] && P.state.status.languages[id].meta) {
      return Object.assign({}, P.FALLBACK_META[id], P.state.status.languages[id].meta);
    }
    return P.FALLBACK_META[id];
  };

  P.$ = function (id) { return document.getElementById(id); };
  P.$$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  P.esc = function (s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };

  P.fmtNum = function (n) {
    if (n == null || !isFinite(Number(n))) return '-';
    return Number(n).toLocaleString('en-US');
  };

  P.fmtMs = function (ms, allowSec) {
    if (ms == null || !isFinite(Number(ms))) return '—';
    ms = Number(ms);
    if (allowSec && ms >= 1000) return (ms / 1000).toFixed(2) + ' s';
    if (ms >= 1000) return ms.toFixed(0) + ' ms';
    if (ms >= 100) return ms.toFixed(1) + ' ms';
    if (ms >= 10) return ms.toFixed(2) + ' ms';
    if (ms >= 1) return ms.toFixed(2) + ' ms';
    return ms.toFixed(3) + ' ms';
  };

  P.fmtRatioNum = function (r) {
    if (r == null || !isFinite(Number(r))) return '—';
    r = Number(r);
    if (r < 10) return r.toFixed(2);
    if (r < 100) return r.toFixed(1);
    return r.toFixed(0);
  };

  P.ratioClass = function (r) {
    if (r == null) return 'mid';
    if (r <= 1.0005) return 'gold';
    if (r < 1.5) return 'good';
    if (r < 4) return 'mid';
    if (r < 20) return 'high';
    return 'vhigh';
  };

  P.ratioPillHtml = function (r, speedPercent, titleExtra) {
    if (r == null) return '<span class="ratio-pill mid">—</span>';
    var cls = P.ratioClass(r);
    var tip = '耗时为基准的 ' + Number(r).toFixed(4) + ' 倍' + (titleExtra ? ' · ' + titleExtra : '');
    if (P.state.ratioView === 'percent') {
      var sp = speedPercent != null ? speedPercent : (100 / r);
      return '<span class="ratio-pill ' + cls + '" title="' + P.esc(tip) + '">' + Number(sp).toFixed(1) + '%</span>';
    }
    return '<span class="ratio-pill ' + cls + '" title="' + P.esc(tip) + '">×' + P.fmtRatioNum(r) + '</span>';
  };

  P.group4 = function (s) {
    s = String(s || '').replace(/\s+/g, '');
    var out = [], i = s.length;
    while (i > 0) {
      var start = Math.max(0, i - 4);
      out.unshift(s.slice(start, i));
      i = start;
    }
    return out.join(' ');
  };

  P.median = function (arr) {
    if (!arr || !arr.length) return null;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    var n = a.length;
    return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
  };

  P.engineBadgeHtml = function (id) {
    var m = P.meta(id);
    var cls = m.engineClass === 'AOT' ? 'aot' : (m.engineClass === 'JIT' ? 'jit' : 'interp');
    return '<span class="engine-badge ' + cls + '">' + P.esc(m.engineShort || m.engineLabel) + '</span>';
  };

  P.monogramHtml = function (id, clsExtra) {
    var m = P.meta(id);
    return '<span class="monogram ' + (clsExtra || '') + '" style="--lc:' + P.esc(m.color) + '">' + P.esc(m.monogram) + '</span>';
  };

  P.toast = function (msg, type, durationMs) {
    var stack = P.$('toastStack');
    if (!stack) return;
    var el = document.createElement('div');
    el.className = 'toast ' + (type || 'info');
    var icon = type === 'success' ? '✅' : (type === 'error' ? '⚠️' : '💬');
    el.innerHTML = '<span>' + icon + '</span><span>' + P.esc(msg) + '</span>';
    stack.appendChild(el);
    while (stack.children.length > 5) stack.removeChild(stack.firstChild);
    setTimeout(function () {
      if (el.parentNode) {
        el.style.opacity = '0';
        el.style.transform = 'translateX(30px)';
        el.style.transition = 'all 0.25s ease';
        setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 260);
      }
    }, durationMs || 3600);
  };

  P.copyText = function (text, label) {
    var done = function () { P.toast((label || '内容') + '已复制到剪贴板', 'success', 2200); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
    } else {
      fallbackCopy(text, done);
    }
  };

  function fallbackCopy(text, done) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { P.toast('复制失败，请手动复制', 'error'); }
    document.body.removeChild(ta);
  }

  P.postJson = async function (url, body) {
    var r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    var text = await r.text();
    var data = null;
    try { data = JSON.parse(text); } catch (_) {}
    if (!r.ok) {
      var msg = (data && data.error) ? data.error : ('HTTP ' + r.status + ': ' + text.slice(0, 200));
      var err = new Error(msg);
      err.status = r.status;
      throw err;
    }
    return data;
  };

  P.streamNdjson = async function (url, body, onEvent, signal) {
    var r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: signal || null,
    });
    if (!r.ok) {
      var text = await r.text();
      var msg = text;
      try { var j = JSON.parse(text); if (j.error) msg = j.error; } catch (_) {}
      throw new Error(msg || ('HTTP ' + r.status));
    }
    var reader = r.body.getReader();
    var decoder = new TextDecoder('utf-8');
    var buf = '';
    while (true) {
      var chunk = await reader.read();
      if (chunk.done) break;
      buf += decoder.decode(chunk.value, { stream: true });
      var idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        var line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try { onEvent(JSON.parse(line)); } catch (e) { console.error('Event handle error:', e); }
      }
    }
    buf += decoder.decode();
    if (buf.trim()) {
      try { onEvent(JSON.parse(buf.trim())); } catch (e) {}
    }
  };

  P.downloadFile = function (filename, content, mime) {
    var blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 500);
  };

  P.openModal = function (id) {
    var el = P.$(id);
    if (el) el.classList.remove('hidden');
  };
  P.closeModal = function (id) {
    var el = P.$(id);
    if (el) el.classList.add('hidden');
  };
})(window.PRIME);
