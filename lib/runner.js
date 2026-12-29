
'use strict';
const { spawn } = require('child_process');
const { performance } = require('perf_hooks');
const { ROOT, LANGUAGES, makeEnv, runCommand } = require('./config');
const { verifyFactorization } = require('./verify');

function killProcessTree(pid) {
  if (!pid) return;
  try {
    const k = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    k.on('error', () => {});
  } catch (_) {}
}

function runOnce(langId, options, session = null) {
  return new Promise((resolve) => {
    const N = String(options.N).trim();
    const warmup = Math.max(0, Math.min(50, Number(options.warmup) || 0));
    const timeoutMs = Math.max(1000, Number(options.timeoutMs) || 60000);
    const algo = ['auto', 'pollard', 'pminus1', 'ecm'].includes(options.algo) ? options.algo : 'auto';
    const spec = runCommand(langId, {
      N, warmup, algo,
      b1: options.b1, b2: options.b2, curves: options.curves,
      progress: options.progress,
      engine: options.engine,
      extraArgs: options.extraArgs,
    });
    const startedHr = process.hrtime.bigint();
    const startedPerf = performance.now();
    let child;
    try {
      child = spawn(spec.bin, spec.args, {
        cwd: ROOT,
        env: makeEnv(false),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      resolve({ lang: langId, algo, ok: false, verified: false, error: '进程启动失败: ' + err.message, externalMs: 0, kernelMs: 0, totalMs: 0 });
      return;
    }

    let stdout = '';
    let stderr = '';
    let lineRemainder = '';
    let lastProgress = null;
    const progressLog = [];
    const MAX_STDOUT = 4 * 1024 * 1024;
    let timedOut = false;
    let cancelled = false;
    let finished = false;

    function handleProgressLine(line) {
      if (!line || line.indexOf('FBPROG ') !== 0) return false;
      const raw = line.slice(7).trim();
      try {
        const info = JSON.parse(raw);
        info.atMs = Math.round(performance.now() - startedPerf);
        lastProgress = info;
        progressLog.push(info);
        if (progressLog.length > 120) progressLog.shift();
        if (typeof options.onProgress === 'function') {
          try { options.onProgress(info); } catch (_) {}
        }
      } catch (_) {}
      return true;
    }

    if (session) {
      if (session.cancelled) {
        cancelled = true;
        killProcessTree(child.pid);
      } else {
        session.children.add(child);
        session.currentKills.add(() => killProcessTree(child.pid));
      }
    }

    const timer = setTimeout(() => {
      if (finished) return;
      timedOut = true;
      killProcessTree(child.pid);
      try { child.kill('SIGKILL'); } catch (_) {}
    }, timeoutMs);

    child.stdout.on('data', (d) => {
      if (stdout.length < MAX_STDOUT) stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      lineRemainder += d.toString('utf8');
      if (lineRemainder.length > 256 * 1024) lineRemainder = lineRemainder.slice(-65536);
      const parts = lineRemainder.split(/\r?\n/);
      lineRemainder = parts.pop() || '';
      for (const ln of parts) {
        if (handleProgressLine(ln)) continue;
        if (stderr.length < 32768) stderr += ln + '\n';
      }
    });
    child.on('error', (err) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        if (session) session.children.delete(child);
        const externalMs = performance.now() - startedPerf;
        resolve({
          lang: langId, algo, number: N, ok: false, verified: false,
          error: '子进程错误: ' + err.message, stderr: stderr.slice(0, 1000), progressLog, lastProgress,
          externalMs, kernelMs: 0, totalMs: 0,
        });
      }
    });
    child.on('close', (code, signal) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (session) session.children.delete(child);
      if (lineRemainder) handleProgressLine(lineRemainder);
      const externalPerfMs = performance.now() - startedPerf;

      let parsed = null;
      const trimmed = stdout.trim();
      if (trimmed) {
        try { parsed = JSON.parse(trimmed); } catch (_) {
          const lines = trimmed.split(/\r?\n/).reverse();
          for (const ln of lines) {
            const t = ln.trim();
            if (t.startsWith('{') && t.endsWith('}')) {
              try { parsed = JSON.parse(t); break; } catch (_) {}
            }
          }
          if (!parsed) {
            const i = trimmed.lastIndexOf('{"ok"');
            const j = trimmed.lastIndexOf('}');
            if (i >= 0 && j > i) { try { parsed = JSON.parse(trimmed.slice(i, j + 1)); } catch (_) {} }
          }
        }
      }

      if (timedOut) {
        resolve({
          lang: langId, algo, number: N, ok: false, verified: false, timedOut: true,
          error: '超时（超过 ' + Math.round(timeoutMs / 1000) + ' 秒未完成）',
          externalMs: externalPerfMs, kernelMs: 0, totalMs: 0,
          progressLog, lastProgress,
          command: spec.label + ' ' + spec.args.join(' '),
        });
        return;
      }
      if (cancelled || (session && session.cancelled)) {
        resolve({
          lang: langId, algo, number: N, ok: false, verified: false, cancelled: true,
          error: '已手动终止', externalMs: externalPerfMs, kernelMs: 0, totalMs: 0,
          progressLog, lastProgress,
        });
        return;
      }
      if (code !== 0 || !parsed || parsed.ok !== true) {
        const msg = (parsed && parsed.error) ? parsed.error : (stderr.trim().slice(-600) || ('退出码 ' + code + (signal ? ' signal ' + signal : '')));
        resolve({
          lang: langId, algo, number: N, ok: false, verified: false,
          error: msg, rawStdout: trimmed.slice(0, 2000), stderr: stderr.slice(0, 2000),
          externalMs: externalPerfMs, kernelMs: 0, totalMs: 0,
          progressLog, lastProgress,
          command: spec.label + ' ' + spec.args.join(' '),
        });
        return;
      }

      const kernelTimeNs = Number(parsed.kernelTimeNs);
      const totalTimeNs = Number(parsed.totalTimeNs);
      const ver = verifyFactorization(N, parsed.factors);
      const kernelMs = Math.max(0, kernelTimeNs / 1e6);
      const totalMs = Math.max(0, totalTimeNs / 1e6);
      const seRaw = parsed.statsExtra || {};
      const numOrZero = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0; };
      resolve({
        lang: langId,
        number: N,
        ok: true,
        verified: ver.verified,
        productEqualsN: ver.productEqualsN,
        allPrime: ver.allPrime,
        verifyError: ver.verified ? null : (!ver.productEqualsN ? '因子乘积不等于 N' : '存在非素数因子'),
        canonicalFactors: ver.canonicalFactors,
        factorKey: ver.factorKey,
        factorDigits: ver.factorDigits,
        distinctPrimeCount: ver.distinctPrimeCount,
        minFactorDigits: ver.minFactorDigits,
        maxFactorDigits: ver.maxFactorDigits,
        factors: parsed.factors.map(String),
        factorCount: parsed.factorCount || parsed.factors.length,
        digits: Number(parsed.digits) || Number(N.length),
        bits: Number(parsed.bits) || 0,
        kernelTimeNs,
        totalTimeNs,
        kernelMs,
        totalMs,
        externalMs: externalPerfMs,
        processOverheadMs: Math.max(0, externalPerfMs - totalMs),
        warmup: Number(parsed.warmup) || 0,
        warmupChecksum: parsed.warmupChecksum || 0,
        rhoSteps: Number(parsed.rhoSteps) || 0,
        rhoAttempts: Number(parsed.rhoAttempts) || 0,
        gcdCalls: Number(parsed.gcdCalls) || 0,
        mrTests: Number(parsed.mrTests) || 0,
        trialDivisions: Number(parsed.trialDivisions) || 0,
        nsPerRhoStep: Number(parsed.rhoSteps) > 0 ? kernelTimeNs / Number(parsed.rhoSteps) : 0,
        stepsPerSecond: Number(parsed.rhoSteps) > 0 ? (Number(parsed.rhoSteps) / (kernelTimeNs / 1e9)) : 0,
        engine: parsed.engine || LANGUAGES[langId].engineClass,
        algo: parsed.algo || algo,
        algoUsed: parsed.algoUsed || '',
        optFeatures: parsed.optFeatures || '',
        statsExtra: {
          pm1Hits: numOrZero(seRaw.pm1Hits),
          pollardFinds: numOrZero(seRaw.pollardFinds),
          ecmCurves: numOrZero(seRaw.ecmCurves),
          ecmStage1Hits: numOrZero(seRaw.ecmStage1Hits),
          ecmStage2Hits: numOrZero(seRaw.ecmStage2Hits),
          maxB1Used: numOrZero(seRaw.maxB1Used),
        },
        progressLog,
        lastProgress,
        exitCode: code,
        command: spec.label + ' --number <' + N.length + '位> --warmup ' + warmup + ' --algo ' + algo,
      });
    });
  });
}

module.exports = { runOnce, killProcessTree };
