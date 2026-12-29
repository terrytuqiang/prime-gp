
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { URL } = require('url');
const { exec: childExec, spawnSync } = require('child_process');

const cfg = require('./lib/config');
const { LANGUAGES, LANG_ORDER, ALGOS, MAX_DIGITS, ROOT, defaultWarmups } = cfg;
const { runOnce, killProcessTree } = require('./lib/runner');
const { buildSummary } = require('./lib/summary');
const { buildAlgoSummary, pairLabel } = require('./lib/algosummary');
const { buildLanguages, readManifest, getVersionSync } = require('./lib/builder');
const {
  getPublicPresets, getPresetExpected, getPublicAlgoPresets, getAlgoPresetExpected,
  generateCustom, generateSweepPoints, generateLadderPoints,
} = require('./lib/presets');

const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const HISTORY_PATH = path.join(DATA_DIR, 'history.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

let activeTask = null;
let buildInProgress = false;
let cachedEnvInfo = null;
let cachedCpuIsa = undefined;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.md': 'text/markdown; charset=utf-8',
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function startNdjson(res) {
  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  if (res.flushHeaders) res.flushHeaders();
  return (obj) => {
    if (res.writableEnded || res.destroyed) return;
    try { res.write(JSON.stringify(obj) + '\n'); } catch (_) {}
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.length > 1024 * 1024) {
        reject(new Error('请求体过大'));
        try { req.destroy(); } catch (_) {}
      }
    });
    req.on('end', () => {
      if (!data.trim()) { resolve({}); return; }
      try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('JSON 解析失败')); }
    });
    req.on('error', reject);
  });
}

function validateNumber(raw) {
  let s = String(raw == null ? '' : raw).trim().replace(/\s+/g, '');
  if (!/^\d+$/.test(s)) return { ok: false, error: '请输入纯十进制整数（只包含 0-9）' };
  s = s.replace(/^0+/, '') || '0';
  if (s.length > MAX_DIGITS) return { ok: false, error: '数字长度超过 ' + MAX_DIGITS + ' 位上限（当前 ' + s.length + ' 位）' };
  const n = BigInt(s);
  if (n < 2n) return { ok: false, error: '被分解数 N 必须 >= 2' };
  return { ok: true, number: s, digits: s.length, bits: n.toString(2).length };
}

function getCpuIsa() {
  if (cachedCpuIsa !== undefined) return cachedCpuIsa;
  try {
    const src = path.join(ROOT, 'scripts', 'cpu-info.c');
    const exe = path.join(cfg.BUILD_DIR, 'cpu_info.exe');
    if (fs.existsSync(src) && (!fs.existsSync(exe) || fs.statSync(src).mtimeMs > fs.statSync(exe).mtimeMs)) {
      spawnSync(cfg.GCC, ['-O2', '-mno-avx', src, '-o', exe], { cwd: ROOT, env: cfg.makeEnv(true), timeout: 30000, windowsHide: true });
    }
    if (fs.existsSync(exe)) {
      const r = spawnSync(exe, [], { cwd: ROOT, env: cfg.makeEnv(false), encoding: 'utf8', timeout: 10000, windowsHide: true });
      if (r.status === 0 && r.stdout) cachedCpuIsa = JSON.parse(r.stdout.trim());
    }
  } catch (_) {}
  if (!cachedCpuIsa) cachedCpuIsa = null;
  return cachedCpuIsa;
}

function getEnvironmentInfo() {
  if (cachedEnvInfo) return cachedEnvInfo;
  const cpus = os.cpus() || [];
  const cpuModel = cpus.length ? cpus[0].model.trim() : 'Unknown CPU';
  cachedEnvInfo = {
    cpuModel,
    logicalCores: cpus.length || 1,
    totalMemGB: +(os.totalmem() / (1024 * 1024 * 1024)).toFixed(1),
    platform: os.type() + ' ' + os.release(),
    arch: os.arch(),
    nodeVersion: process.version,
    cpuIsa: getCpuIsa(),
    toolchains: {
      gcc: cfg.GCC ? getVersionSync(cfg.GCC, ['--version']) : 'missing',
      nasm: cfg.NASM ? getVersionSync(cfg.NASM, ['-v']) : 'missing',
      rustc: getVersionSync(cfg.RUSTC, ['--version']),
      javac: getVersionSync(cfg.JAVAC, ['-version']),
      java: getVersionSync(cfg.JAVA, ['-version']),
      node: process.version + ' (V8 ' + process.versions.v8 + ')',
      python: getVersionSync(cfg.PYTHON, ['--version']),
    },
    paths: {
      gcc: cfg.GCC, nasm: cfg.NASM, javac: cfg.JAVAC, java: cfg.JAVA,
      rustc: cfg.RUSTC, python: cfg.PYTHON, node: cfg.NODE,
    },
  };
  return cachedEnvInfo;
}

function getStatusPayload() {
  const manifest = readManifest();
  const langsStatus = {};
  for (const id of LANG_ORDER) {
    const m = manifest.languages[id] || null;
    const readyFallback = cfg.checkArtifactReady(id);
    langsStatus[id] = {
      meta: LANGUAGES[id],
      manifest: m,
      ready: m ? (m.ok || readyFallback) : readyFallback,
      builtByManifest: !!(m && m.ok),
    };
  }
  return {
    ok: true,
    maxDigits: MAX_DIGITS,
    busy: !!activeTask,
    activeKind: activeTask ? activeTask.kind : null,
    buildInProgress,
    env: getEnvironmentInfo(),
    languages: langsStatus,
    langOrder: LANG_ORDER,
    defaultWarmups: defaultWarmups(),
    algos: ALGOS,
    presets: getPublicPresets(),
    algoPresets: getPublicAlgoPresets(),
  };
}

function readHistory() {
  try { return JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8')); } catch (_) { return []; }
}

function saveHistoryItem(summary, opts) {
  const h = readHistory();
  h.unshift({
    id: summary.sessionId,
    finishedAt: summary.finishedAt,
    number: summary.number,
    digits: summary.digits,
    rounds: summary.rounds,
    mode: summary.mode,
    algo: summary.algo || 'auto',
    baselineMetric: summary.baselineMetric,
    baselineLang: summary.baselineLang,
    baselineMs: summary.baselineMs,
    presetLabel: opts.presetLabel || null,
    langs: opts.langs || null,
    entries: summary.entries.map(e => ({
      lang: e.lang, rank: e.rank, medianMs: e.kernelMs.median,
      minMs: e.kernelMs.min, meanMs: e.kernelMs.mean,
      timeRatio: e.timeRatio, selectedMetric: e.selectedMetric,
      runsOk: e.runsOk,
    })),
  });
  try { fs.writeFileSync(HISTORY_PATH, JSON.stringify(h.slice(0, 50), null, 2), 'utf8'); } catch (_) {}
}

function newSession(kind, N) {
  const s = {
    id: 's' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
    kind, cancelled: false,
    children: new Set(),
    currentKills: new Set(),
    startedAtMs: Date.now(),
    number: N || null,
  };
  activeTask = s;
  return s;
}

function endSession(session) {
  for (const ch of session.children) killProcessTree(ch.pid);
  session.children.clear();
  if (activeTask === session) activeTask = null;
}

function abortSession(session) {
  if (!session) return;
  session.cancelled = true;
  for (const ch of session.children) killProcessTree(ch.pid);
}

function normalizeWarmups(input, langs) {
  const def = defaultWarmups();
  const out = {};
  for (const id of langs) {
    let v = def[id];
    if (input && input[id] !== undefined && input[id] !== null) v = parseInt(input[id], 10);
    if (!Number.isFinite(v)) v = def[id];
    out[id] = Math.max(0, Math.min(50, v));
  }
  return out;
}

function latinOrder(langs, roundIdx) {
  const L = langs.length;
  return langs.map((_, i) => langs[(i + roundIdx) % L]);
}

function normalizeAlgoId(a) {
  return ['auto', 'pollard', 'pminus1', 'ecm'].includes(a) ? a : 'auto';
}

function makePairsFromBody(body, defaultLangs, defaultModes) {
  let list = [];
  if (Array.isArray(body.pairs) && body.pairs.length) {
    list = body.pairs.map(p => ({ lang: String(p.lang || ''), algo: normalizeAlgoId(p.algo || 'auto'), engine: p.engine || null }));
  } else {
    const langs = (Array.isArray(body.langs) && body.langs.length ? body.langs : defaultLangs).filter(id => LANGUAGES[id]);
    const modes = (Array.isArray(body.modes) && body.modes.length ? body.modes : defaultModes).map(normalizeAlgoId);
    for (const lang of LANG_ORDER.filter(l => langs.includes(l))) {
      for (const algo of modes) list.push({ lang, algo, engine: body.engine || null });
    }
  }
  const seen = new Set();
  const pairs = [];
  for (const p of list) {
    if (!LANGUAGES[p.lang]) continue;
    if (p.engine && !['auto', 'gmp', 'int'].includes(p.engine)) p.engine = null;
    const eng = p.lang === 'python' ? (p.engine || null) : null;
    const key = p.lang + '|' + p.algo + '|' + (eng || 'auto');
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({
      pairKey: key, lang: p.lang, algo: p.algo, engine: eng,
      label: pairLabel(p.lang, p.algo, eng),
    });
    if (pairs.length >= 24) break;
  }
  return pairs;
}

async function handleBenchmark(req, res, body) {
  if (activeTask) {
    return sendJson(res, 409, { ok: false, error: '已有任务正在运行中（' + (activeTask.kind === 'sweep' ? '规模扫描' : '基准测试') + '），请先等待完成或点击终止。' });
  }

  let number = body.number;
  let presetLabel = null;
  if (!number && body.presetId) {
    const p = getPublicPresets().find(x => x.id === body.presetId);
    if (p) { number = p.N; presetLabel = p.title; }
  }
  const vn = validateNumber(number);
  if (!vn.ok) return sendJson(res, 400, { ok: false, error: vn.error });

  let langs = Array.isArray(body.langs) && body.langs.length ? body.langs : LANG_ORDER.slice();
  langs = LANG_ORDER.filter(id => langs.includes(id) && LANGUAGES[id]);
  if (!langs.length) return sendJson(res, 400, { ok: false, error: '请至少选择一种语言参与测试' });

  const rounds = Math.max(1, Math.min(30, parseInt(body.rounds || 5, 10) || 5));
  const mode = body.mode === 'parallel' ? 'parallel' : 'sequential';
  const algo = normalizeAlgoId(body.algo || 'auto');
  const baselineMetric = ['median', 'min', 'mean'].includes(body.baselineMetric) ? body.baselineMetric : 'median';
  const timeoutMs = Math.max(5000, Math.min(600000, parseInt(body.timeoutMs || 90000, 10) || 90000));
  const warmupMap = normalizeWarmups(body.warmup, langs);

  const sessionOpts = { langs, rounds, mode, algo, timeoutMs, baselineMetric, warmup: warmupMap };
  const session = newSession('benchmark', vn.number);
  const emit = startNdjson(res);
  let finishedWriting = false;
  res.on('close', () => {
    if (!finishedWriting && !session.cancelled) abortSession(session);
  });

  const orderMatrix = [];
  for (let r = 0; r < rounds; r++) orderMatrix.push(latinOrder(langs, r));

  emit({
    type: 'session',
    sessionId: session.id,
    number: vn.number,
    digits: vn.digits,
    bits: vn.bits,
    presetLabel, algo,
    mode, rounds, langs,
    warmup: warmupMap,
    timeoutMs,
    baselineMetric,
    orderMatrix,
    startedAt: new Date().toISOString(),
  });

  const runResults = [];

  try {
    for (let r = 1; r <= rounds; r++) {
      if (session.cancelled) break;
      emit({ type: 'round_start', round: r, totalRounds: rounds, order: orderMatrix[r - 1], algo });

      if (mode === 'sequential') {
        for (const lang of orderMatrix[r - 1]) {
          if (session.cancelled) break;
          const runKey = r + ':' + lang;
          emit({ type: 'run_start', runKey, lang, round: r, totalRounds: rounds, warmup: warmupMap[lang], number: vn.number, algo });
          const result = await runOnce(lang, { N: vn.number, warmup: warmupMap[lang], timeoutMs, algo }, session);
          runResults.push(Object.assign({ lang, round: r }, result));
          emit({ type: 'run_result', runKey, lang, round: r, result });
        }
      } else {
        const tasks = orderMatrix[r - 1].map(lang => {
          const runKey = r + ':' + lang;
          emit({ type: 'run_start', runKey, lang, round: r, totalRounds: rounds, warmup: warmupMap[lang], number: vn.number, parallel: true, algo });
          return runOnce(lang, { N: vn.number, warmup: warmupMap[lang], timeoutMs, algo }, session).then(result => {
            runResults.push(Object.assign({ lang, round: r }, result));
            emit({ type: 'run_result', runKey, lang, round: r, result });
          });
        });
        await Promise.all(tasks);
      }

      emit({ type: 'round_done', round: r, totalRounds: rounds });
      if (runResults.length) {
        const interim = buildSummary(sessionOpts, runResults, session);
        emit({ type: 'interim_summary', round: r, summary: interim });
      }
    }

    const summary = buildSummary(sessionOpts, runResults, session);
    summary.cancelled = session.cancelled;
    if (!session.cancelled && runResults.length) {
      saveHistoryItem(summary, { presetLabel, langs });
    }
    emit({ type: 'summary', summary });
    emit({ type: 'done', sessionId: session.id, cancelled: session.cancelled });
  } catch (e) {
    emit({ type: 'error', error: e.message || String(e) });
  } finally {
    finishedWriting = true;
    endSession(session);
    if (!res.writableEnded) res.end();
  }
}

async function handleSingleFactor(req, res, body) {
  if (activeTask) return sendJson(res, 409, { ok: false, error: '已有其他测试任务正在运行，请稍后再试或先终止。' });
  const vn = validateNumber(body.number);
  if (!vn.ok) return sendJson(res, 400, { ok: false, error: vn.error });
  const lang = String(body.lang || '');
  if (!LANGUAGES[lang]) return sendJson(res, 400, { ok: false, error: '未知语言' });
  const warmupMap = normalizeWarmups({ [lang]: body.warmup }, [lang]);
  const algo = normalizeAlgoId(body.algo || 'auto');
  const timeoutMs = Math.max(5000, Math.min(600000, parseInt(body.timeoutMs || 120000, 10) || 120000));
  const session = newSession('factor', vn.number);
  try {
    const result = await runOnce(lang, {
      N: vn.number, warmup: warmupMap[lang], timeoutMs, algo,
      b1: body.b1, b2: body.b2, curves: body.curves, engine: body.engine,
      progress: false,
    }, session);
    sendJson(res, 200, { ok: true, number: vn.number, digits: vn.digits, bits: vn.bits, warmup: warmupMap[lang], algo, cancelled: session.cancelled, result });
  } finally {
    endSession(session);
  }
}

async function handleSweep(req, res, body) {
  if (activeTask) return sendJson(res, 409, { ok: false, error: '已有任务正在运行，请先完成或终止后再启动规模扫描。' });
  const mode = body.mode === 'totalDigits' ? 'totalDigits' : 'factorDigits';
  let langs = Array.isArray(body.langs) && body.langs.length ? body.langs : LANG_ORDER.slice();
  langs = LANG_ORDER.filter(id => langs.includes(id));
  const algo = normalizeAlgoId(body.algo || 'auto');
  const rounds = Math.max(1, Math.min(10, parseInt(body.rounds || 2, 10) || 2));
  const timeoutMs = Math.max(5000, Math.min(300000, parseInt(body.timeoutMs || 45000, 10) || 45000));
  const xs = Array.isArray(body.points) && body.points.length ? body.points.slice(0, 20) : null;
  const points = generateSweepPoints(mode, xs).sort((a, b) => a.x - b.x);
  const warmupMap = normalizeWarmups(body.warmup, langs);

  const session = newSession('sweep', 'sweep:' + mode);
  const emit = startNdjson(res);
  let finishedWriting = false;
  res.on('close', () => { if (!finishedWriting && !session.cancelled) abortSession(session); });

  emit({
    type: 'sweep_start',
    sessionId: session.id,
    mode, rounds, langs, algo,
    warmup: warmupMap,
    timeoutMs,
    points: points.map(p => ({ x: p.x, label: p.label, subLabel: p.subLabel, digits: p.digits, factorDigitsProfile: p.factorDigitsProfile })),
  });

  const resultsMap = {};
  for (const p of points) resultsMap[p.x] = {};

  try {
    for (const p of points) {
      if (session.cancelled) break;
      emit({ type: 'sweep_point_start', x: p.x, label: p.label, subLabel: p.subLabel, N: p.N, digits: p.digits });
      for (let r = 1; r <= rounds; r++) {
        if (session.cancelled) break;
        const order = latinOrder(langs, r - 1);
        for (const lang of order) {
          if (session.cancelled) break;
          emit({ type: 'sweep_run_start', x: p.x, lang, round: r, totalRounds: rounds });
          const resRun = await runOnce(lang, { N: p.N, warmup: warmupMap[lang], timeoutMs, algo }, session);
          resultsMap[p.x][lang] = resultsMap[p.x][lang] || [];
          if (resRun.ok && resRun.verified) resultsMap[p.x][lang].push(resRun.kernelMs);
          emit({
            type: 'sweep_run',
            x: p.x, lang, round: r,
            result: {
              ok: resRun.ok, verified: resRun.verified,
              kernelMs: resRun.kernelMs || null,
              totalMs: resRun.totalMs || null,
              externalMs: resRun.externalMs || null,
              rhoSteps: resRun.rhoSteps || null,
              timedOut: !!resRun.timedOut,
              error: resRun.error || resRun.verifyError || null,
            },
          });
        }
      }
      emit({ type: 'sweep_point_done', x: p.x });
    }

    const xsOut = points.map(p => p.x);
    const matrix = {};
    const pointSummaries = {};
    for (const p of points) {
      const statByLang = {};
      for (const lang of langs) {
        const arr = (resultsMap[p.x][lang] || []).slice().sort((a, b) => a - b);
        let med = null;
        if (arr.length) med = arr.length % 2 ? arr[(arr.length - 1) / 2] : (arr[arr.length / 2 - 1] + arr[arr.length / 2]) / 2;
        statByLang[lang] = { medianMs: med, runsOk: arr.length };
      }
      pointSummaries[p.x] = buildPointRatios(statByLang, langs);
      matrix[p.x] = statByLang;
    }
    emit({ type: 'sweep_summary', mode, algo, xs: xsOut, langs, matrix, pointSummaries, labels: points.map(p => p.label), cancelled: session.cancelled });
    emit({ type: 'done', cancelled: session.cancelled });
  } catch (e) {
    emit({ type: 'error', error: e.message || String(e) });
  } finally {
    finishedWriting = true;
    endSession(session);
    if (!res.writableEnded) res.end();
  }
}

function buildPointRatios(statByLang, langs) {
  let bestLang = null, bestMs = null;
  for (const lang of langs) {
    const m = statByLang[lang] && statByLang[lang].medianMs;
    if (m != null && (bestMs === null || m < bestMs)) { bestMs = m; bestLang = lang; }
  }
  const ratios = {};
  for (const lang of langs) {
    const m = statByLang[lang] && statByLang[lang].medianMs;
    ratios[lang] = (m != null && bestMs && bestMs > 0) ? m / bestMs : null;
  }
  return { bestLang, bestMs, ratios };
}

// ============== Advanced Algorithm Lab Handlers ==============

async function handleAlgoBattle(req, res, body) {
  if (activeTask) return sendJson(res, 409, { ok: false, error: '已有其他任务正在运行，请先完成或点击终止。' });
  let number = body.number, title = null, expectedProfile = null;
  if (!number && body.algoPresetId) {
    const p = getPublicAlgoPresets().find(x => x.id === body.algoPresetId);
    if (p) { number = p.N; title = p.title; expectedProfile = p.factorDigitsProfile; }
  } else if (!number && body.presetId) {
    const p = getPublicPresets().find(x => x.id === body.presetId);
    if (p) { number = p.N; title = p.title; expectedProfile = p.factorDigitsProfile; }
  }
  const vn = validateNumber(number);
  if (!vn.ok) return sendJson(res, 400, { ok: false, error: vn.error });

  const pairs = makePairsFromBody(body, ['c'], ['pollard', 'pminus1', 'ecm', 'auto']);
  if (!pairs.length) return sendJson(res, 400, { ok: false, error: '请至少选择一个（语言 × 算法）组合参与对决' });

  const rounds = Math.max(1, Math.min(5, parseInt(body.rounds || 1, 10) || 1));
  const timeoutMs = Math.max(3000, Math.min(180000, parseInt(body.timeoutMs || 20000, 10) || 20000));
  const langsInvolved = Array.from(new Set(pairs.map(p => p.lang)));
  const warmupMap = normalizeWarmups(body.warmup, langsInvolved);

  let referenceFactors = null;
  if (body.algoPresetId) referenceFactors = (getAlgoPresetExpected(body.algoPresetId) || {}).factors || null;
  if (!referenceFactors && body.presetId) referenceFactors = (getPresetExpected(body.presetId) || {}).factors || null;

  const session = newSession('algo-battle', vn.number);
  const emit = startNdjson(res);
  let finishedWriting = false;
  res.on('close', () => { if (!finishedWriting && !session.cancelled) abortSession(session); });

  emit({
    type: 'algo_session', sessionId: session.id,
    number: vn.number, digits: vn.digits, bits: vn.bits,
    title: title || ('自定义 ' + vn.digits + ' 位数'),
    presetId: body.algoPresetId || body.presetId || null,
    rounds, totalRounds: rounds, timeoutMs, pairs,
    warmup: warmupMap, expectedFactorDigits: expectedProfile,
  });

  const runResults = [];
  try {
    for (let r = 1; r <= rounds; r++) {
      if (session.cancelled) break;
      const orderPairs = pairs.map((_, i) => pairs[(i + r - 1) % pairs.length]);
      emit({ type: 'round_start', round: r, totalRounds: rounds, order: orderPairs.map(p => p.pairKey) });
      for (const p of orderPairs) {
        if (session.cancelled) break;
        const runKey = r + ':' + p.pairKey;
        emit({
          type: 'run_start', runKey, pairKey: p.pairKey, lang: p.lang, algo: p.algo, engine: p.engine,
          label: p.label, round: r, totalRounds: rounds, warmup: warmupMap[p.lang], timeoutMs,
        });
        const result = await runOnce(p.lang, {
          N: vn.number, warmup: warmupMap[p.lang], timeoutMs, algo: p.algo,
          engine: p.engine || 'auto', b1: body.b1, b2: body.b2, curves: body.curves,
          progress: true,
          onProgress: (info) => emit({ type: 'progress', runKey, pairKey: p.pairKey, lang: p.lang, algo: p.algo, label: p.label, info }),
        }, session);
        const stored = Object.assign({ lang: p.lang, round: r, pairKey: p.pairKey }, result);
        runResults.push(stored);
        emit({ type: 'run_result', runKey, pairKey: p.pairKey, lang: p.lang, algo: p.algo, engine: p.engine, label: p.label, round: r, result });
      }
      emit({ type: 'round_done', round: r, totalRounds: rounds });
    }

    const summary = buildAlgoSummary(pairs, runResults, {
      number: vn.number, rounds, timeoutMs, referenceFactors,
      totalWallMs: Date.now() - session.startedAtMs,
    });
    summary.cancelled = session.cancelled;
    summary.title = title || ('自定义 ' + vn.digits + ' 位数');
    emit({ type: 'algo_summary', summary });
    emit({ type: 'done', sessionId: session.id, cancelled: session.cancelled });
  } catch (e) {
    emit({ type: 'error', error: e.message || String(e) });
  } finally {
    finishedWriting = true;
    endSession(session);
    if (!res.writableEnded) res.end();
  }
}

async function handleAlgoLadder(req, res, body) {
  if (activeTask) return sendJson(res, 409, { ok: false, error: '已有其他任务正在运行，请先完成或点击终止。' });
  const totalDigits = Math.max(40, Math.min(128, parseInt(body.totalDigits || 100, 10) || 100));
  const xs = Array.isArray(body.xs) && body.xs.length ? body.xs.slice(0, 10) : [10, 12, 14, 16, 18, 20];
  const pairs = makePairsFromBody(body, ['c', 'python'], ['pollard', 'ecm']);
  if (!pairs.length) return sendJson(res, 400, { ok: false, error: '请至少选择一个参与扫描的（语言 × 算法）组合' });

  const rounds = Math.max(1, Math.min(3, parseInt(body.rounds || 1, 10) || 1));
  const timeoutMs = Math.max(3000, Math.min(60000, parseInt(body.timeoutMs || 15000, 10) || 15000));
  const points = generateLadderPoints(totalDigits, xs, body.seed);
  const langsInvolved = Array.from(new Set(pairs.map(p => p.lang)));
  const warmupMap = normalizeWarmups(body.warmup, langsInvolved);

  const session = newSession('algo-ladder', 'ladder:' + totalDigits);
  const emit = startNdjson(res);
  let finishedWriting = false;
  res.on('close', () => { if (!finishedWriting && !session.cancelled) abortSession(session); });

  emit({
    type: 'ladder_start', sessionId: session.id,
    totalDigits, xs: points.map(p => p.x), rounds, timeoutMs, pairs,
  });

  const matrix = {};
  const pointSummaries = {};

  try {
    for (const p of points) {
      if (session.cancelled) break;
      matrix[p.x] = {};
      emit({ type: 'ladder_point_start', x: p.x, label: p.label, subLabel: p.subLabel, N: p.N, digits: p.digits, factorDigitsProfile: p.factorDigitsProfile });

      const perPairGood = {};
      for (const pr of pairs) perPairGood[pr.pairKey] = { kernels: [], attempts: 0, timeouts: 0, lastInfo: null };

      for (let r = 1; r <= rounds; r++) {
        if (session.cancelled) break;
        const orderPairs = pairs.map((_, i) => pairs[(i + r - 1) % pairs.length]);
        for (const pr of orderPairs) {
          if (session.cancelled) break;
          const runKey = p.x + ':' + r + ':' + pr.pairKey;
          emit({ type: 'ladder_run_start', x: p.x, pointKey: String(p.x), runKey, pairKey: pr.pairKey, lang: pr.lang, algo: pr.algo, label: pr.label, round: r, totalRounds: rounds });
          const result = await runOnce(pr.lang, {
            N: p.N, warmup: warmupMap[pr.lang], timeoutMs, algo: pr.algo,
            engine: pr.engine || 'auto', progress: true,
            onProgress: (info) => emit({ type: 'progress', x: p.x, runKey, pairKey: pr.pairKey, info }),
          }, session);
          const st = perPairGood[pr.pairKey];
          st.attempts++;
          if (result.timedOut) st.timeouts++;
          if (result.ok && result.verified) st.kernels.push(result.kernelMs);
          emit({
            type: 'ladder_run', x: p.x, pointKey: String(p.x), pairKey: pr.pairKey, lang: pr.lang, algo: pr.algo, label: pr.label, round: r,
            result: {
              ok: result.ok, verified: result.verified, timedOut: !!result.timedOut,
              kernelMs: result.kernelMs || null, externalMs: result.externalMs || null,
              algoUsed: result.algoUsed || '', error: result.error || null,
              statsExtra: result.statsExtra || null, lastProgress: result.lastProgress || null,
            },
          });
        }
      }

      let bestMs = null, bestPairKey = null;
      const statsByPair = {};
      for (const pr of pairs) {
        const st = perPairGood[pr.pairKey];
        const arr = st.kernels.slice().sort((a, b) => a - b);
        let med = null;
        if (arr.length) med = arr.length % 2 ? arr[(arr.length - 1) / 2] : (arr[arr.length / 2 - 1] + arr[arr.length / 2]) / 2;
        statsByPair[pr.pairKey] = {
          pairKey: pr.pairKey, medianMs: med, minMs: arr.length ? arr[0] : null,
          runsOk: arr.length, attempts: st.attempts, timeouts: st.timeouts,
          timedOut: arr.length === 0 && st.timeouts > 0,
        };
        if (med != null && (bestMs === null || med < bestMs)) { bestMs = med; bestPairKey = pr.pairKey; }
      }
      for (const key of Object.keys(statsByPair)) {
        const s = statsByPair[key];
        s.ratioToFastest = (s.medianMs != null && bestMs > 0) ? s.medianMs / bestMs : null;
        matrix[p.x][key] = s;
      }
      pointSummaries[p.x] = { bestPairKey, bestMs, statsByPair };
      emit({ type: 'ladder_point_summary', x: p.x, bestPairKey, bestMs, statsByPair });
    }

    emit({
      type: 'ladder_summary',
      totalDigits, xs: points.map(p => p.x), rounds, timeoutMs, pairs,
      matrix, pointSummaries, cancelled: session.cancelled,
    });
    emit({ type: 'done', sessionId: session.id, cancelled: session.cancelled });
  } catch (e) {
    emit({ type: 'error', error: e.message || String(e) });
  } finally {
    finishedWriting = true;
    endSession(session);
    if (!res.writableEnded) res.end();
  }
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.resolve(PUBLIC_DIR, '.' + rel);
  if (!full.startsWith(PUBLIC_DIR)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) {
      if (!path.extname(rel)) {
        const idx = path.join(PUBLIC_DIR, 'index.html');
        fs.readFile(idx, (e2, buf) => {
          if (e2) { res.writeHead(404); res.end('Not found'); return; }
          res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
          res.end(buf);
        });
        return;
      }
      res.writeHead(404); res.end('Not found');
      return;
    }
    const ext = path.extname(full).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    fs.readFile(full, (e2, buf) => {
      if (e2) { res.writeHead(500); res.end('Read error'); return; }
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': buf.length,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'no-cache',
      });
      res.end(buf);
    });
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;

  try {
    if (p === '/api/status' && req.method === 'GET') {
      return sendJson(res, 200, getStatusPayload());
    }
    if (p === '/api/history' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, history: readHistory() });
    }
    if (p === '/api/history/clear' && req.method === 'POST') {
      try { fs.writeFileSync(HISTORY_PATH, '[]', 'utf8'); } catch (_) {}
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/source' && req.method === 'GET') {
      const lang = u.searchParams.get('lang') || 'c';
      if (lang === 'spec') {
        const files = [];
        for (const fn of ['SPEC_V2_128.md', 'ALGORITHM_SPEC.md']) {
          const fp = path.join(ROOT, 'docs', fn);
          if (fs.existsSync(fp)) files.push({ label: fn, content: fs.readFileSync(fp, 'utf8') });
        }
        return sendJson(res, 200, { ok: true, lang, title: '128 位最优算法与接口规范 v2', files, manifest: null });
      }
      const meta = LANGUAGES[lang];
      if (!meta) return sendJson(res, 404, { ok: false, error: '未知语言' });
      const manifest = readManifest();
      const files = [];
      const seenRel = new Set();
      for (const sf of meta.sourceFiles) {
        const fp = path.join(ROOT, sf.rel);
        seenRel.add(sf.rel);
        if (fs.existsSync(fp)) {
          files.push({ label: sf.label, rel: sf.rel, content: fs.readFileSync(fp, 'utf8') });
        } else if (!sf.optional) {
          files.push({ label: sf.label, rel: sf.rel, content: '（文件尚未创建）' });
        }
      }
      // Include extra source files created in the same language src directory (helper headers/modules)
      const srcDir = path.dirname(path.join(ROOT, meta.sourceFiles[0].rel));
      try {
        const exts = /\.(c|h|rs|asm|inc|java|js|py)$/;
        for (const fn of fs.readdirSync(srcDir).sort()) {
          if (!exts.test(fn)) continue;
          const full = path.join(srcDir, fn);
          const rel = path.relative(ROOT, full).replace(/\\/g, '/');
          if (seenRel.has(rel) || !fs.statSync(full).isFile()) continue;
          if (fs.statSync(full).size > 1024 * 1024) continue;
          files.push({ label: fn, rel, content: fs.readFileSync(full, 'utf8') });
        }
      } catch (_) {}
      return sendJson(res, 200, { ok: true, lang, title: meta.name, meta, files, manifest: manifest.languages[lang] || null });
    }
    if (p === '/api/generate' && req.method === 'POST') {
      const body = await readBody(req);
      const g = generateCustom(body);
      return sendJson(res, 200, { ok: true, preset: g });
    }
    if (p === '/api/build' && req.method === 'POST') {
      if (activeTask || buildInProgress) return sendJson(res, 409, { ok: false, error: '测试或编译正在进行中，请稍后再试' });
      const body = await readBody(req);
      let ids = Array.isArray(body.langs) && body.langs.length ? body.langs : LANG_ORDER.slice();
      ids = LANG_ORDER.filter(id => ids.includes(id));
      buildInProgress = true;
      try {
        const manifest = await buildLanguages(ids);
        const failed = ids.filter(id => !(manifest.languages[id] && manifest.languages[id].ok));
        return sendJson(res, 200, { ok: failed.length === 0, failed, manifest });
      } finally {
        buildInProgress = false;
      }
    }
    if (p === '/api/cancel' && req.method === 'POST') {
      if (activeTask) {
        abortSession(activeTask);
        return sendJson(res, 200, { ok: true, cancelled: true, kind: activeTask.kind });
      }
      return sendJson(res, 200, { ok: true, cancelled: false });
    }
    if (p === '/api/benchmark' && req.method === 'POST') {
      const body = await readBody(req);
      return await handleBenchmark(req, res, body);
    }
    if (p === '/api/factor' && req.method === 'POST') {
      const body = await readBody(req);
      return await handleSingleFactor(req, res, body);
    }
    if (p === '/api/sweep' && req.method === 'POST') {
      const body = await readBody(req);
      return await handleSweep(req, res, body);
    }
    if (p === '/api/algo/battle' && req.method === 'POST') {
      const body = await readBody(req);
      return await handleAlgoBattle(req, res, body);
    }
    if (p === '/api/algo/ladder' && req.method === 'POST') {
      const body = await readBody(req);
      return await handleAlgoLadder(req, res, body);
    }

    if (req.method === 'GET') {
      return serveStatic(req, res, p);
    }
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (e) {
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: e.message || String(e) });
    else try { res.end(); } catch (_) {}
  }
});

let port = 3210;
const pIdx = process.argv.indexOf('--port');
if (pIdx >= 0 && process.argv[pIdx + 1]) port = parseInt(process.argv[pIdx + 1], 10) || 3210;
else if (process.env.PORT) port = parseInt(process.env.PORT, 10) || 3210;

function tryListen(p, attempt) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && attempt < 20) {
      tryListen(p + 1, attempt + 1);
    } else {
      console.error('服务器启动失败:', err.message);
      process.exit(1);
    }
  });
  server.listen(p, '127.0.0.1', () => {
    const url = 'http://127.0.0.1:' + p;
    try {
      fs.writeFileSync(path.join(DATA_DIR, 'server-port.txt'), String(p), 'utf8');
      fs.writeFileSync(path.join(DATA_DIR, 'server.pid'), String(process.pid), 'utf8');
    } catch (_) {}
    console.log('========================================================');
    console.log('  PRIME GP · 六语言大数分解巅峰对决（128 位 v2 版）');
    console.log('  Web 界面已启动: ' + url);
    console.log('  项目目录: ' + ROOT);
    console.log('  按 Ctrl+C 停止服务器');
    console.log('========================================================');
    if (process.argv.includes('--open')) {
      try { childExec('start "" "' + url + '"'); } catch (_) {}
    }
  });
}
tryListen(port, 0);

function gracefulShutdown() {
  if (activeTask) abortSession(activeTask);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);
