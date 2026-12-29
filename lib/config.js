
'use strict';
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(ROOT, 'build');
const TMP_DIR = path.join(BUILD_DIR, '.tmp');
const TOOLS_DIR = path.join(ROOT, 'toolchains');
const MAX_DIGITS = 128;
fs.mkdirSync(TMP_DIR, { recursive: true });
fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });

function firstExisting(candidates) {
  for (const c of candidates) {
    try { if (c && fs.existsSync(c)) return c; } catch (_) {}
  }
  return candidates[0];
}

function resolveOnPath(name) {
  try {
    const r = spawnSync('where.exe', [name], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    if (r.status === 0 && r.stdout) {
      const lines = r.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const nonStub = lines.find(l => !l.toLowerCase().includes('windowsapps')) || lines[0];
      if (nonStub) return nonStub;
    }
  } catch (_) {}
  return name;
}

const MINGW_BIN = path.join(TOOLS_DIR, 'mingw64', 'bin');
const JDK_HOME = path.join(TOOLS_DIR, 'jdk21');
const GCC = firstExisting([path.join(MINGW_BIN, 'gcc.exe'), resolveOnPath('gcc.exe')]);
const NASM = firstExisting([path.join(TOOLS_DIR, 'nasm', 'nasm.exe'), resolveOnPath('nasm.exe')]);
const JAVAC = firstExisting([path.join(JDK_HOME, 'bin', 'javac.exe'), resolveOnPath('javac.exe')]);
const JAVA = firstExisting([path.join(JDK_HOME, 'bin', 'java.exe'), resolveOnPath('java.exe')]);
const RUSTC = resolveOnPath('rustc.exe');
const PYTHON_VENV = path.join(ROOT, '.venv', 'Scripts', 'python.exe');
const PYTHON = firstExisting([PYTHON_VENV, resolveOnPath('python.exe')]);
const NODE = process.execPath;

const LANG_ORDER = ['c', 'rust', 'java', 'js', 'python', 'asm'];

const ALGOS = [
  { id: 'auto', label: '最优混合策略', short: 'auto', desc: '各语言自选最高效组合（试除 + p-1 + Pollard-ρ + ECM）' },
  { id: 'pollard', label: '纯 Pollard-ρ (Brent)', short: 'Pollard-ρ', desc: '调优 Pollard-Brent 主循环，不用 p-1 与 ECM（步数不再强制对齐）' },
  { id: 'pminus1', label: 'Pollard p-1 优先', short: 'P-1', desc: 'Stage 1（默认 B1=100000）抓光滑 p−1 因子，剩余回退 Pollard-ρ' },
  { id: 'ecm', label: '椭圆曲线 ECM', short: 'ECM', desc: 'Suyama 曲线 Montgomery XZ 点乘，Stage 1 + Stage 2 大步小步 BSGS' },
];

const LANGUAGES = {
  c: {
    id: 'c', name: 'C', shortName: 'C', monogram: 'C', order: 1,
    color: '#38bdf8', color2: '#2563eb', textDark: false,
    engineClass: 'AOT', engineLabel: 'AOT 机器码', engineShort: 'AOT',
    runtimeDesc: 'GCC 16 -O3 + BMI1/BMI2/ADX 标量指令集编译的原生 x86-64 机器码',
    languageTag: 'c',
    optTags: ['BMI2/ADX', 'U512 Montgomery', 'P-1 / ECM'],
    sourceFiles: [
      { label: 'factor.c', rel: 'src/c/factor.c' },
      { label: 'u512_mont.h', rel: 'src/c/u512_mont.h', optional: true },
    ],
    defaultWarmup: 0,
    defaultTimeoutMs: 90000,
    exeRel: 'build/c/factor_c.exe',
  },
  rust: {
    id: 'rust', name: 'Rust', shortName: 'Rust', monogram: 'Rs', order: 2,
    color: '#fb923c', color2: '#ea580c', textDark: false,
    engineClass: 'AOT', engineLabel: 'AOT 机器码', engineShort: 'AOT',
    runtimeDesc: 'rustc opt-level=3 + fat LTO + target-cpu=native 原生机器码',
    languageTag: 'rust',
    optTags: ['target-cpu=native', 'LTO', 'P-1 / ECM'],
    sourceFiles: [{ label: 'factor.rs', rel: 'src/rust/factor.rs' }],
    defaultWarmup: 0,
    defaultTimeoutMs: 90000,
    exeRel: 'build/rust/factor_rust.exe',
  },
  java: {
    id: 'java', name: 'Java', shortName: 'Java', monogram: 'Jv', order: 3,
    color: '#f43f5e', color2: '#b91c1c', textDark: false,
    engineClass: 'JIT', engineLabel: 'JIT 字节码', engineShort: 'JIT',
    runtimeDesc: 'javac 21 字节码 + HotSpot C2 JIT（内建模幂 intrinsics）',
    languageTag: 'java',
    optTags: ['HotSpot modPow', 'C2 JIT', 'P-1 / ECM'],
    sourceFiles: [{ label: 'FactorBench.java', rel: 'src/java/FactorBench.java' }],
    defaultWarmup: 5,
    defaultTimeoutMs: 90000,
    classDirRel: 'build/java',
    mainClass: 'FactorBench',
  },
  js: {
    id: 'js', name: 'JavaScript', shortName: 'JS', monogram: 'JS', order: 4,
    color: '#facc15', color2: '#eab308', textDark: true,
    engineClass: 'JIT', engineLabel: 'V8 JIT', engineShort: 'JIT',
    runtimeDesc: 'Node.js V8 TurboFan JIT + BigInt 混合算法与低分配优化',
    languageTag: 'javascript',
    optTags: ['V8 TurboFan', 'BigInt', '调优 m / ECM'],
    sourceFiles: [{ label: 'factor.js', rel: 'src/js/factor.js' }],
    defaultWarmup: 4,
    defaultTimeoutMs: 90000,
    scriptRel: 'src/js/factor.js',
  },
  python: {
    id: 'python', name: 'Python', shortName: 'Python', monogram: 'Py', order: 5,
    color: '#34d399', color2: '#0ea5e9', textDark: false,
    engineClass: '解释', engineLabel: '解释 + GMP', engineShort: '解释',
    runtimeDesc: 'CPython 3.13 + gmpy2（GMP C 汇编大数库）加速混合算法',
    languageTag: 'python',
    optTags: ['gmpy2 / GMP', 'powmod', 'P-1 / ECM'],
    sourceFiles: [{ label: 'factor.py', rel: 'src/python/factor.py' }],
    defaultWarmup: 0,
    defaultTimeoutMs: 90000,
    scriptRel: 'src/python/factor.py',
  },
  asm: {
    id: 'asm', name: '汇编 x86-64', shortName: 'ASM', monogram: 'ASM', order: 6,
    color: '#a78bfa', color2: '#7c3aed', textDark: false,
    engineClass: 'AOT', engineLabel: 'AOT 机器码', engineShort: 'AOT',
    runtimeDesc: 'NASM 手写 x86-64 汇编（mulx / ADX / tzcnt 宏内联）',
    languageTag: 'nasm',
    optTags: ['手写宏内联', 'mulx/ADX', 'tzcnt'],
    sourceFiles: [{ label: 'factor.asm', rel: 'src/asm/factor.asm' }],
    defaultWarmup: 0,
    defaultTimeoutMs: 90000,
    exeRel: 'build/asm/factor_asm.exe',
  },
};

function defaultWarmups() {
  const out = {};
  for (const id of LANG_ORDER) out[id] = LANGUAGES[id].defaultWarmup;
  return out;
}

function makeEnv(forBuild = false, extra = {}) {
  const env = Object.assign({}, process.env, {
    TEMP: TMP_DIR,
    TMP: TMP_DIR,
    TMPDIR: TMP_DIR,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
  });
  if (forBuild) {
    env.PATH = MINGW_BIN + path.delimiter + (env.PATH || '');
  }
  return Object.assign(env, extra);
}

function commonCliArgs(args) {
  const out = ['--number', String(args.N), '--warmup', String(args.warmup || 0)];
  const algo = ['auto', 'pollard', 'pminus1', 'ecm'].includes(args.algo) ? args.algo : 'auto';
  out.push('--algo', algo);
  for (const k of ['b1', 'b2', 'curves']) {
    if (args[k] != null && Number(args[k]) > 0) out.push('--' + k, String(Math.floor(Number(args[k]))));
  }
  if (args.progress) out.push('--progress', '1');
  if (Array.isArray(args.extraArgs) && args.extraArgs.length) {
    for (const a of args.extraArgs.slice(0, 8)) {
      if (/^[\w=.+-]+$/.test(String(a))) out.push(String(a));
    }
  }
  return out;
}

function runCommand(cmd, args) {
  const cli = commonCliArgs(args);
  switch (cmd) {
    case 'c':
      return { bin: path.join(ROOT, LANGUAGES.c.exeRel), args: cli, label: 'factor_c.exe' };
    case 'rust':
      return { bin: path.join(ROOT, LANGUAGES.rust.exeRel), args: cli, label: 'factor_rust.exe' };
    case 'asm':
      return { bin: path.join(ROOT, LANGUAGES.asm.exeRel), args: cli, label: 'factor_asm.exe' };
    case 'java':
      return {
        bin: JAVA,
        args: [
          '-Djava.io.tmpdir=' + TMP_DIR,
          '-Dfile.encoding=UTF-8',
          '-Xms128m',
          '-Xmx1536m',
          '-cp', path.join(ROOT, 'build', 'java'),
          'FactorBench',
        ].concat(cli),
        label: 'java FactorBench',
      };
    case 'js':
      return {
        bin: NODE,
        args: ['--no-warnings', path.join(ROOT, LANGUAGES.js.scriptRel)].concat(cli),
        label: 'node factor.js',
      };
    case 'python': {
      const pyArgs = ['-B', '-X', 'utf8', path.join(ROOT, LANGUAGES.python.scriptRel)].concat(cli);
      if (args.engine && ['auto', 'gmp', 'int'].includes(args.engine)) pyArgs.push('--engine', args.engine);
      return { bin: PYTHON, args: pyArgs, label: 'python factor.py' };
    }
    default:
      throw new Error('未知语言: ' + cmd);
  }
}

function checkArtifactReady(id) {
  try {
    switch (id) {
      case 'c': return fs.existsSync(path.join(ROOT, LANGUAGES.c.exeRel));
      case 'rust': return fs.existsSync(path.join(ROOT, LANGUAGES.rust.exeRel));
      case 'asm': return fs.existsSync(path.join(ROOT, LANGUAGES.asm.exeRel));
      case 'java': return fs.existsSync(path.join(ROOT, 'build', 'java', 'FactorBench.class'));
      case 'js': return fs.existsSync(path.join(ROOT, LANGUAGES.js.scriptRel));
      case 'python': return fs.existsSync(path.join(ROOT, LANGUAGES.python.scriptRel));
      default: return false;
    }
  } catch (_) { return false; }
}

module.exports = {
  ROOT, BUILD_DIR, TMP_DIR, TOOLS_DIR, MINGW_BIN, JDK_HOME, MAX_DIGITS,
  GCC, NASM, JAVAC, JAVA, RUSTC, PYTHON, PYTHON_VENV, NODE,
  LANG_ORDER, LANGUAGES, ALGOS, defaultWarmups, makeEnv, runCommand, checkArtifactReady,
};
