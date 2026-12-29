
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { ROOT, BUILD_DIR, GCC, NASM, JAVAC, RUSTC, PYTHON, NODE, makeEnv, LANGUAGES } = require('./config');

const MANIFEST_PATH = path.join(BUILD_DIR, 'manifest.json');

function readManifest() {
  try {
    return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  } catch (_) {
    return { updatedAt: null, languages: {} };
  }
}

function writeManifest(m) {
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const tmp = MANIFEST_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(m, null, 2), 'utf8');
  fs.renameSync(tmp, MANIFEST_PATH);
}

function execCapture(cmd, args, timeoutMs = 180000) {
  return new Promise((resolve) => {
    const started = Date.now();
    let child;
    try {
      child = spawn(cmd, args, { cwd: ROOT, env: makeEnv(true), windowsHide: true });
    } catch (e) {
      resolve({ ok: false, code: -1, stdout: '', stderr: e.message, ms: 0 });
      return;
    }
    let stdout = '', stderr = '', done = false;
    const timer = setTimeout(() => {
      if (done) return;
      try {
        const k = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        k.on('error', () => {});
      } catch (_) {}
      done = true;
      resolve({ ok: false, code: -9, stdout, stderr: stderr + '\n[编译超时]', ms: Date.now() - started });
    }, timeoutMs);
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.on('error', (e) => {
      if (done) return;
      done = true; clearTimeout(timer);
      resolve({ ok: false, code: -1, stdout, stderr: stderr + '\n' + e.message, ms: Date.now() - started });
    });
    child.on('close', (code) => {
      if (done) return;
      done = true; clearTimeout(timer);
      resolve({ ok: code === 0, code, stdout, stderr, ms: Date.now() - started });
    });
  });
}

function getVersionSync(bin, args) {
  try {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 15000, env: makeEnv(true), windowsHide: true });
    const s = ((r.stdout || '') + '\n' + (r.stderr || '')).trim();
    return s.split(/\r?\n/)[0] || 'unknown';
  } catch (e) { return 'unavailable: ' + e.message; }
}

function sha256File(p) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  } catch (_) { return null; }
}

function statArtifact(absPath) {
  try {
    const st = fs.statSync(absPath);
    return { sizeBytes: st.size, sizeKB: +(st.size / 1024).toFixed(2), sha256: sha256File(absPath), exists: true };
  } catch (_) {
    return { sizeBytes: 0, sizeKB: 0, sha256: null, exists: false };
  }
}

async function buildOne(id) {
  const t0 = Date.now();
  const langMeta = LANGUAGES[id];
  const entry = {
    lang: id,
    ok: false,
    builtAt: new Date().toISOString(),
    buildMs: 0,
    commands: [],
    artifactPath: '',
    sizeBytes: 0,
    sizeKB: 0,
    sha256: null,
    compiler: '',
    engineLabel: langMeta.engineLabel,
    optFeatures: (langMeta.optTags || []).join(' + '),
    compileNote: '',
    log: '',
  };

  const abs = rel => path.join(ROOT, rel);

  if (id === 'c') {
    const cmdArgs = ['-O3', '-march=x86-64-v2', '-mtune=native', '-mbmi', '-mbmi2', '-madx', '-mno-avx', '-mno-avx2', '-std=c11', '-DNDEBUG', '-static-libgcc', '-Isrc/c', 'src/c/factor.c', '-o', 'build/c/factor_c.exe'];
    fs.mkdirSync(abs('build/c'), { recursive: true });
    entry.commands.push('gcc ' + cmdArgs.join(' '));
    const r = await execCapture(GCC, cmdArgs);
    entry.log = (r.stdout + '\n' + r.stderr).trim().slice(-6000);
    entry.ok = r.ok;
    entry.compiler = getVersionSync(GCC, ['--version']);
    entry.compileNote = 'GCC C11 -O3 + BMI1/BMI2/ADX 标量扩展（-mno-avx 规避栈对齐缺陷，保留 mulx/tzcnt/ADX）+ U512 Montgomery + P-1/ECM（AOT）';
    entry.artifactPath = 'build/c/factor_c.exe';
    Object.assign(entry, statArtifact(abs(entry.artifactPath)));
    entry.ok = entry.ok && entry.exists;
  } else if (id === 'rust') {
    const cmdArgs = ['-O', '-C', 'opt-level=3', '-C', 'target-cpu=native', '-C', 'lto=fat', '-C', 'codegen-units=1', '-C', 'panic=abort', '-C', 'linker=' + GCC, 'src/rust/factor.rs', '-o', 'build/rust/factor_rust.exe'];
    fs.mkdirSync(abs('build/rust'), { recursive: true });
    entry.commands.push('rustc ' + cmdArgs.map(a => a === GCC ? 'gcc.exe' : a).join(' '));
    const r = await execCapture(RUSTC, cmdArgs);
    entry.log = (r.stdout + '\n' + r.stderr).trim().slice(-6000);
    entry.compiler = getVersionSync(RUSTC, ['--version']);
    entry.compileNote = 'rustc opt-level=3 + fat LTO + target-cpu=native，原生机器码（AOT）';
    entry.artifactPath = 'build/rust/factor_rust.exe';
    Object.assign(entry, statArtifact(abs(entry.artifactPath)));
    entry.ok = r.ok && entry.exists;
  } else if (id === 'java') {
    fs.mkdirSync(abs('build/java'), { recursive: true });
    for (const f of fs.readdirSync(abs('build/java'))) {
      if (/^FactorBench.*\.class$/.test(f)) {
        try { fs.unlinkSync(path.join(abs('build/java'), f)); } catch (_) {}
      }
    }
    const javaSrcs = fs.readdirSync(abs('src/java')).filter(f => f.endsWith('.java')).sort((a, b) => (a === 'FactorBench.java' ? -1 : b === 'FactorBench.java' ? 1 : a.localeCompare(b))).map(f => 'src/java/' + f);
    const cmdArgs = ['-encoding', 'UTF-8', '-J-Djava.io.tmpdir=' + path.join(BUILD_DIR, '.tmp'), '-d', 'build/java'].concat(javaSrcs);
    entry.commands.push('javac -encoding UTF-8 -d build/java ' + javaSrcs.join(' '));
    const r = await execCapture(JAVAC, cmdArgs);
    entry.log = (r.stdout + '\n' + r.stderr).trim().slice(-6000);
    entry.compiler = getVersionSync(JAVAC, ['-version']) + ' (HotSpot JVM 运行时 C2 JIT)';
    entry.compileNote = 'javac 编译为 JVM .class 字节码；运行时由 HotSpot C2 JIT 编译为机器码';
    entry.artifactPath = 'build/java/FactorBench.class';
    Object.assign(entry, statArtifact(abs(entry.artifactPath)));
    entry.ok = r.ok && entry.exists;
  } else if (id === 'asm') {
    fs.mkdirSync(abs('build/asm'), { recursive: true });
    const a1 = ['-f', 'win64', '-o', 'build/asm/factor_asm.obj', 'src/asm/factor.asm'];
    const a2 = ['-m64', '-no-pie', '-static-libgcc', 'build/asm/factor_asm.obj', '-o', 'build/asm/factor_asm.exe'];
    entry.commands.push('nasm ' + a1.join(' '));
    entry.commands.push('gcc ' + a2.join(' '));
    const r1 = await execCapture(NASM, a1);
    let log = (r1.stdout + '\n' + r1.stderr).trim();
    let ok = r1.ok;
    if (ok) {
      const r2 = await execCapture(GCC, a2);
      log += '\n' + (r2.stdout + '\n' + r2.stderr).trim();
      ok = r2.ok;
    }
    entry.log = log.trim().slice(-6000);
    entry.ok = ok;
    entry.compiler = getVersionSync(NASM, ['-v']) + ' / ' + getVersionSync(GCC, ['--version']);
    entry.compileNote = 'NASM 手写汇编（U512 mulx/ADX/tzcnt 宏内联 + 混合分解算法）-> COFF obj -> gcc 链接为纯原生机器码（AOT）';
    entry.artifactPath = 'build/asm/factor_asm.exe';
    Object.assign(entry, statArtifact(abs(entry.artifactPath)));
    entry.ok = entry.ok && entry.exists;
  } else if (id === 'js') {
    const r = await execCapture(NODE, ['--check', 'src/js/factor.js'], 30000);
    entry.log = (r.stdout + '\n' + r.stderr).trim().slice(-6000);
    entry.ok = r.ok;
    entry.compiler = 'Node.js ' + process.version + ' (V8 ' + process.versions.v8 + ')';
    entry.compileNote = '脚本语法校验通过；由 V8 引擎在运行时进行 Ignition/TurboFan JIT 编译为机器码';
    entry.artifactPath = 'src/js/factor.js';
    Object.assign(entry, statArtifact(abs(entry.artifactPath)));
    entry.ok = entry.ok && entry.exists;
  } else if (id === 'python') {
    fs.mkdirSync(abs('build/python'), { recursive: true });
    const code = "import py_compile,sys; py_compile.compile(sys.argv[1], cfile=sys.argv[2], doraise=True); print('py_compile OK')";
    const r = await execCapture(PYTHON, ['-c', code, 'src/python/factor.py', 'build/python/factor.pyc'], 30000);
    entry.log = (r.stdout + '\n' + r.stderr).trim().slice(-6000);
    entry.ok = r.ok;
    entry.compiler = getVersionSync(PYTHON, ['--version']) + '（解释器逐字节码执行）';
    entry.compileNote = 'CPython 解释器编排 + gmpy2（GMP 原生大数库）C 扩展加速算术（已用项目 .venv 解释器做 py_compile 校验）';
    entry.artifactPath = 'build/python/factor.pyc';
    Object.assign(entry, statArtifact(abs(entry.artifactPath)));
    entry.ok = entry.ok && entry.exists;
  } else {
    entry.log = '未知语言';
  }
  entry.buildMs = Date.now() - t0;
  return entry;
}

async function buildLanguages(ids) {
  const manifest = readManifest();
  for (const id of ids) {
    if (!LANGUAGES[id]) continue;
    manifest.languages[id] = await buildOne(id);
    writeManifest(manifest);
  }
  manifest.updatedAt = new Date().toISOString();
  writeManifest(manifest);
  return manifest;
}

module.exports = { buildLanguages, readManifest, execCapture, getVersionSync };
