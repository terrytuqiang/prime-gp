# 百位大数质因分解 · 六语言统一算法与接口规范 (v1.0)

本规范是 C / Rust / Java / JavaScript / Python / x86-64 汇编 六个实现**必须严格对齐**的契约。
目的：在完全相同的数学流程、确定性常数与终止条件下比较语言与运行时的执行性能。
除特别注明的底层实现方式（如 C/Rust/ASM 使用 Montgomery 模乘）外，**任何分支、循环次数、GCD 结果、找到的因子与各项计数器必须在六种语言间完全一致**。

项目根目录（绝对路径）：
    <项目根目录（factorbench 克隆目录）>

## 0. 构建与测试环境注意事项（务必阅读）

- 可用工具链（均已安装好，不要重新下载）：
  - GCC: `<root>/toolchains/mingw64/bin/gcc.exe`（MinGW-w64 UCRT GCC 16.2.0）
  - NASM: `<root>/toolchains/nasm/nasm.exe`（2.16.03）
  - JDK 21: `<root>/toolchains/jdk21/bin/javac.exe` 与 `<root>/toolchains/jdk21/bin/java.exe`（Amazon Corretto 21.0.13.1）
  - Rust: `D:/Rust/cargo/bin/rustc.exe`（rustc 1.101.0，`x86_64-pc-windows-gnu`，已在 PATH）
  - Node.js: `node`（v26.15.1，已在 PATH）
  - Python: `python`（CPython 3.13.17，已在 PATH）
  （上面尖括号内 `<root>` 表示项目根目录，实际路径如上，Windows 下路径分隔符用反斜杠即可。）
- **重要：编译和运行所有子进程前必须设置环境变量 `TEMP`、`TMP`、`TMPDIR` 指向 `<root>/build/.tmp`（先创建该目录）**，否则系统默认 Temp 目录 ACL 会报 `Permission denied`。
- 运行 GCC 编译链接时建议把 `<root>/toolchains/mingw64/bin` 放到 `PATH` 最前面。
- 本机 PowerShell 默认禁止直接执行 `.ps1` 脚本。直接用内联 PowerShell 命令，或 `powershell -NoProfile -ExecutionPolicy Bypass -File ...`。
- 文件所有权：每个子 agent **只能写入分配给自己的目录**（如 `src/c/` 和 `build/c/`），不要修改其他语言目录、`lib/`、`public/`、`server.js`、`docs/`、`scripts/` 或根目录配置。
- 只读参考文件（所有子 agent 都可以读）：
  - `docs/u384_mont.h`：已通过 1500 组随机大数与 Node BigInt 交叉验证（0 失败）的 384 位整数 + Montgomery 模乘 + Stein GCD + 十进制转换 C 参考实现（其中那个有符号比较循环已修好，请直接读取当前最新版本）。
  - `lib/primes.js`：Node 端参考算法实现（`factorReference`、`isPrime` 等），生成预设参考答案所用的就是这套逻辑。
  - `lib/presets-data.json`：预设测试数据，包含 `N`（十进制字符串）、标准答案 `factors`（升序十进制字符串数组）以及参考统计 `ref.rhoSteps` 等。可用于自检比对！**严禁在你的程序里读取此文件或硬编码答案！程序必须只根据命令行输入的 `--number` 真正计算分解。**

## 1. 命令行接口（所有语言一致）

程序接收参数（顺序可能变化，按 flag 名解析，支持 `--key value` 形式）：
- `--number <十进制字符串>`：必填。非负十进制整数（无前导零，解析时自然兼容前导零更好），范围 `2 <= N < 10^100`（最多 100 位）。若 `N < 2`、位数超过 100 或包含非法字符：向 stdout 输出 `{"ok":false,"error":"..."}` 并以非零退出码退出。
- `--warmup <非负整数>`：可选，默认 `0`（范围限制 0..50，超出钳制）。
- 忽略不认识的额外 flag（不要因此崩溃）。

程序每次运行只处理一个 `--number`，向 **stdout 输出且仅输出一个 JSON 对象**（建议单行），不要输出任何额外说明文字、日志或进度条到 stdout（诊断信息可写 stderr，但正常情况 stderr 应为空）。成功退出码为 `0`。

## 2. 输出 JSON 格式（字段名与类型必须完全一致）

    {
      "ok": true,
      "language": "c",
      "number": "123456789...",
      "digits": 100,
      "bits": 332,
      "factors": ["1000003", "..."],
      "factorCount": 5,
      "kernelTimeNs": 12345678,
      "totalTimeNs": 23456789,
      "warmup": 0,
      "warmupChecksum": 123456,
      "rhoSteps": 3695352,
      "rhoAttempts": 5,
      "gcdCalls": 12345,
      "mrTests": 98,
      "trialDivisions": 40,
      "engine": "native-aot"
    }

字段说明：
- `language`：分别为 `"c"`, `"rust"`, `"java"`, `"js"`, `"python"`, `"asm"`。
- `engine`：分别为 `"native-aot"`（c/rust/asm）、`"jit-bytecode"`（java）、`"jit"`（js）、`"interpreted"`（python）。
- `number`：规范化（去掉前导零）后的输入十进制字符串。
- `digits`：十进制位数；`bits`：二进制位数（`floor(log2(N)) + 1`）。
- `factors`：**按数值从小到大排序**后的素因子十进制字符串数组（含重数，如 `N=12` -> `["2","2","3"]`）。十进制字符串转换在 `kernelTimeNs` 计时结束之后进行。
- `kernelTimeNs`：核心分解耗时（整数，纳秒）。**唯一主基准指标**。
- `totalTimeNs`：从 `main` 函数入口开始，到准备输出 JSON 之前（包含参数解析、小素数表生成、warmup、核心分解、十进制字符串与 JSON 序列化）的总耗时（纳秒）。在最后写 stdout 之前记录 `totalTimeNs`。
- `warmup`：实际执行的 warmup 次数。
- `warmupChecksum`：warmup 过程中对分解出的因子做的非负整数哈希累加结果（例如 `checksum = (checksum * 31 + factorValueLow64) & 0xFFFFFFFF`，用普通整数累加即可），并**必须写入输出 JSON**。这样编译器/JVM 无法死代码消除 warmup 计算。
- 计数器（`rhoSteps`, `rhoAttempts`, `gcdCalls`, `mrTests`, `trialDivisions`）：**只统计正式目标 `N` 的核心分解过程，绝不统计 warmup！在启动核心计时器之前清零**。这些计数器在给定相同 `N` 时，必须与 `--warmup` 取值无关，且在六种语言间完全一致。

## 3. 计时边界（严格）

    tTotalStart = now_ns()                  // main 第一行
    parse args (N, warmup)
    build IS_PRIME_0_2000 and SMALL_PRIMES (first 256 primes, sieve limit 2000)
    warmChecksum = 0
    for i in 0 .. warmup-1:
        ws = WARMUP_NUMBERS[i % 8]
        fs = factorCore(ws)                 // 同样的核心函数，但使用局部/dummy stats，不污染正式 stats
        accumulate fs into warmChecksum     // 例如 checksum = (checksum * 31 + low64OfFirstFactorOrAllFactors) & 0xFFFFFFFF

    reset official stats = {0,0,0,0,0}      // 清零正式计数器
    tKernelStart = now_ns()                 // 紧挨着核心分解之前
    factors = factorCore(N)                 // 包含试除、MR、Pollard、递归、数值升序排序
    tKernelEnd = now_ns()                   // 分解与排序刚结束立刻读表
    kernelTimeNs = tKernelEnd - tKernelStart

    convert factors to decimal strings, compute digits/bits, build JSON string
    tTotalEnd = now_ns()
    totalTimeNs = tTotalEnd - tTotalStart
    write JSON to stdout (single JSON object), exit 0

各语言计时 API：
- C / ASM：Windows `QueryPerformanceCounter` + `QueryPerformanceFrequency`（频率在 warmup 前查询一次保存）。纳秒计算用整数防止精度损失：C 中 `ns = (uint64_t)(((__uint128_t)(count - start) * 1000000000ULL) / freq)`。ASM 中可用 `mul` + `div` 计算 `(delta * 1000000000) / freq`。
- Rust：`std::time::Instant::now()`，`elapsed().as_nanos()`（转 u64）。
- Java：`System.nanoTime()`。
- JavaScript：`process.hrtime.bigint()`（转为 Number 纳秒整数，远小于 2^53）。
- Python：`time.perf_counter_ns()`。

## 4. 预计算小素数表（计时器之外构建）

用埃氏筛筛选 `0..2000`：
- `IS_PRIME_0_2000[x]`（布尔/字节数组，`0 <= x <= 2000`）：`x` 是否为素数。筛法后 `IS_PRIME_0_2000[0]=IS_PRIME_0_2000[1]=0`。
- `SMALL_PRIMES`：按升序排列的前 **256** 个素数（`2, 3, 5, ..., 1619`，第 256 个是 `1619`）。

## 5. 确定性 Miller-Rabin 素性测试（24 固定基数）

固定基数数组（前 16 个小素数 + 8 个固定 64 位无符号常数，全部给十进制值以免各语言符号位差异）：

    MR_BASES = [
      2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53,
      11400714819323198485,
      13787848793156543929,
      10723151780598845931,
      15485907386658061715,
      11935478331139676353,
      14029467366897019727,
      1609587929392839161,
      18397679294719823053
    ]

（C/Rust/ASM 中后 8 个用 `uint64_t` / `u64` 常量初始化 U384；Java 用 `new BigInteger("11400714819323198485")` 字符串构造；JS 用 `11400714819323198485n` BigInt 字面量；Python 直接整数字面量。）

精确伪代码：

    modPow(a, d, n):   // 要求 a < n, d >= 1, 左到右平方-乘
        hb = bit_length(d) - 1     // d 的最高有效位下标
        res = a
        for i = hb - 1 down to 0:
            res = mulMod(res, res, n)
            if ((d >> i) & 1) == 1:
                res = mulMod(res, a, n)
        return res

    isPrime(n):
        if n < 2: return false
        if n <= 2000: return IS_PRIME_0_2000[n]      // 注意 <=2000，不是 <2000！
        if n % 2 == 0: return false
        nm1 = n - 1
        s = number of trailing zero bits of nm1      // ctz(nm1)
        d = nm1 >> s
        for bi in 0 .. 23:
            a = MR_BASES[bi] mod n
            if a < 2: continue                       // 跳过且不计 mrTests
            stats.mrTests += 1                       // 仅 collectStats=true 时累加
            x = modPow(a, d, n)
            if x == 1 or x == nm1: continue
            composite = true
            for j in 0 .. (s - 2):                   // 循环 max(0, s-1) 次（即 j = 0; j < s-1; j++）
                x = mulMod(x, x, n)
                if x == nm1:
                    composite = false
                    break
            if composite:
                return false
        return true

## 6. Pollard-Brent ρ 算法（严格固定流程与计数）

`MAX_ATTEMPT_STEPS = 100000000`（单次 attempt 的步数安全上限，超过则放弃本次 attempt 进入下一组参数）。

`gcd(a, b)`：返回非负最大公约数（C/Rust/ASM 用 `u384_gcd` / 等价移植；Python `math.gcd`；Java `BigInteger.gcd`；JS 用辗转相除 `%`）。

只会在 `n` 为奇合数且不被前 256 个小素数整除时调用。精确伪代码（普通域写法）：

    pollardBrent(n):
        if n % 2 == 0: return 2
        for attempt in 0, 1, 2, ... (上限 1000000):
            stats.rhoAttempts += 1                  // 仅 collectStats=true
            c = attempt + 1                         // 普通整数
            y = attempt + 2                         // 普通整数起点
            m = 128
            r = 1, q = 1, g = 1
            x = 0, ys = 0
            steps = 0
            aborted = false
            while g == 1:
                x = y
                repeat r times:                     // for i = 0; i < r; i++
                    y = (y*y + c) mod n
                    stats.rhoSteps += 1             // 仅 collectStats=true
                    steps += 1
                    if steps > MAX_ATTEMPT_STEPS: aborted = true; break
                if aborted: break
                k = 0
                while k < r and g == 1:
                    ys = y
                    lim = min(m, r - k)             // m 与 r,k 为普通整数
                    repeat lim times:               // for i = 0; i < lim; i++
                        y = (y*y + c) mod n
                        diff = |x - y|              // x >= y ? x - y : y - x
                        q = (q * diff) mod n
                        stats.rhoSteps += 1         // 仅 collectStats=true
                        steps += 1
                        if steps > MAX_ATTEMPT_STEPS: aborted = true; break
                    if aborted: break
                    g = gcd(q, n)
                    stats.gcdCalls += 1             // 仅 collectStats=true
                    k += m                          // 注意 k 每次加 m=128，不是 lim
                if aborted: break
                r = r * 2
            if aborted: continue                    // 下一次 attempt
            if g == n:
                do:
                    ys = (ys*ys + c) mod n
                    stats.rhoSteps += 1             // 仅 collectStats=true
                    diff = |x - ys|
                    g = gcd(diff, n)
                    stats.gcdCalls += 1             // 仅 collectStats=true
                while g <= 1                        // 即 while (g == 1)
            if g > 1 and g < n:
                return g
            // 否则 g == n（退化），继续下一次 attempt
        error "pollard exceeded attempts"

对照 `lib/primes.js` 中的 `pollardBrent`：除了 `collectStats` 开关外，控制流必须一字不差！

**Montgomery 域等价性说明（给 C/Rust/ASM）**：
- 设 `R = 2^384`，`n` 为奇数，故 `gcd(R, n) = 1`。
- 所有 `y`, `x`, `ys`, `q`, `cMont`, `oneMont` 都保存 Montgomery 表示（即 `X*R mod n` 形式，数值范围 `[0, n)`）。
- `c = attempt + 1`、`y0 = attempt + 2` 是普通小整数且远小于 `n`，用 `to_mont(u384_from_u64(c))` 和 `to_mont(u384_from_u64(y0))` 转换。
- `f(y) = u384_add_mod(mont_mul_raw(y, y, &ctx), cMont, n)`（`mont_mul_raw` 结果已 `< n`，再加 `cMont` 用 `u384_add_mod` 保证 `< n`）。
- `q` 初值为 `ctx.one_mont`（即 `toMont(1)`）。
- 蒙域差值 `diff`：计算 `(x >= y) ? (x - y) : (n - (y - x))` 或者无符号差 `(x >= y) ? (x - y) : (y - x)` 都可以让 `gcd(q_mont, n)` 与普通域 `gcd(q_normal, n)` 在每个 gcd 调用点相等！原因：蒙域中 `y_mont ≡ Y*R (mod n)`，乘积 `∏(x_mont - y_mont) ≡ R^k * ∏(X - Y) (mod n)`，与 `±R^k * ∏|X-Y|` 只差模 `n` 的因子 `±1` 和单位因子 `R^k`（`gcd(R,n)=1`），因此与 `n` 的最大公约数完全一致。推荐直接写：`U384 diff = (u384_cmp(x, y) >= 0) ? u384_sub(x, y) : u384_sub(y, x);`（蒙域数值绝对差）。
- 因此 `g = u384_gcd(q, ctx.n)` 直接返回**普通整数因子 `g`**（无需 `from_mont`！），可直接与普通整数 `1`、`ctx.n` 比较，也可直接递归传入 `factorRec(g)` 或 `factorRec(n / g)`（把 `g` 当普通 U384 整数用）。
- `factorRec` 里的除法 `remaining / p`、`n / g`（C/Rust/ASM）需要一个 U384 除以 U384（或除以 u64）的函数：`docs/u384_mont.h` 里有 `u384_mod_u64_rem`（除以 u64 同时得商和余数）。对于 `n / g`（U384/U384），写一个按位移位减法的长除法（384 次迭代，只在分解出因子后调用几次，完全不在 Pollard 内层循环里，耗时忽略不计），例如：
    U384 u384_div_u384(U384 a, U384 b) {
        U384 q = u384_zero(), r = u384_zero();
        int hi = u384_bitlen(a);
        for (int i = hi - 1; i >= 0; i--) {
            r = u384_shl_bits(r, 1);
            r.v[0] |= (uint64_t)u384_bit(a, (unsigned)i);
            if (u384_cmp(r, b) >= 0) { r = u384_sub(r, b); q.v[i/64] |= (1ULL << (i%64)); }
        }
        return q;
    }
- Miller-Rabin 在蒙域中：`a` 先算 `a_mod = u384_mod(MR_BASES_U384[bi], n)`，`u384_cmp(a_mod, u384_from_u64(2)) < 0` 则跳过（不计 mrTests），然后 `am = to_mont(a_mod, &ctx)`，`modPow` 起始 `res = am`（不要额外乘 1），循环 `i = hb - 1` 到 `0`：`res = mont_mul_raw(res, res, &ctx)`，`if (u384_bit(d, i)) res = mont_mul_raw(res, am, &ctx)`。比较 `x == 1` 用 `u384_cmp(x, ctx.one_mont) == 0`，`x == nm1` 用 `u384_cmp(x, ctx.nm1_mont) == 0`。
- `docs/u384_mont.h` 已提供：`mont_init`, `mont_mul_raw`, `to_mont`, `from_mont`, `u384_add_mod`, `u384_sub`, `u384_cmp`, `u384_gcd`, `u384_mod`, `u384_shr_bits`, `u384_shl_bits`, `u384_ctz`, `u384_bit`, `u384_bitlen`, `u384_from_dec`, `u384_to_dec`, `u384_from_u64`。可直接复制使用！

## 7. 核心分解流程与试除（所有语言一致）

    factorCore(N, collectStats):
        factors = []               // 存数值（U384 / BigInt）
        remaining = N
        for i in 0 .. 255:
            p = SMALL_PRIMES[i]    // 普通整数（2..1619）
            if p*p > remaining: break       // 精确整数比较
            if collectStats: stats.trialDivisions += 1
            while remaining % p == 0:
                factors.push(p)
                remaining = remaining / p
            if remaining == 1: break
        if remaining > 1:
            factorRec(remaining, factors, collectStats)
        sort factors ascending numerically
        return factors

    factorRec(n, factors, collectStats):
        if n == 1: return
        if n % 2 == 0:
            factors.push(2)
            factorRec(n / 2, factors, collectStats)
            return
        if isPrime(n, collectStats):      // isPrime 内部的 mrTests 仅在 collectStats=true 时累加
            factors.push(n)
            return
        g = pollardBrent(n, collectStats)
        factorRec(g, factors, collectStats)
        factorRec(n / g, factors, collectStats)

注意 `trialDivisions` 的精确位置：先判断 `p*p > remaining`（break 不加计数），未 break 则 `trialDivisions += 1`，然后执行 `while (remaining % p == 0)`，再检查 `if remaining == 1: break`。

## 8. 固定 Warmup 合数表（8 个，约 32~35 位）

用于预热 JIT（编译热点循环与 BigInt 运算路径），它们在正式计时前分解，结果通过 `warmupChecksum` 输出。

    WARMUP_NUMBERS = [
      "46645745757113681135868642380230507",
      "13293488676556267155858488798577707",
      "7953469183167006763903941086277947",
      "74719605388980730831499010346163911",
      "44717751632187767592701190717788777",
      "46390201750124912866629175372060987",
      "17388252712228358669222655771801971",
      "7398461043524272505368261429683187"
    ]

## 9. 自检清单（每个子 agent 交付前必须全部通过）

1. `lib/presets-data.json` 中每个 preset：你的程序输出的 `factors`（排序后）必须与文件中的 `factors` 数组**逐项完全相同**！并且 `rhoSteps` 必须与 `ref.rhoSteps` **完全相同**！（若 preset 没有 `ref.rhoSteps` 或为空则只核对 `factors`）。`lib/primes.js` 是生成这些参考值的实现，如有分歧请对照它逐行排查，确保你的实现与规范伪代码一致。
2. 边界用例：`2, 3, 4, 12, 100, 1619, 1621, 1997, 1999, 2000, 2003` 及乘积自验。
3. 对同一个 `N`（如 100 位 preset），分别用 `--warmup 0`、`--warmup 3` 运行：输出的 `factors`, `rhoSteps`, `rhoAttempts`, `gcdCalls`, `mrTests`, `trialDivisions` 必须**完全不变**。
4. 同一命令连续跑两次，`factors` 与所有计数器完全一致（完全确定性）。
5. `kernelTimeNs > 0` 且 `totalTimeNs >= kernelTimeNs`（对极小的 N 若分辨率导致极端情况，确保 `kernelTimeNs >= 1`）。
6. 完成后用中文简要汇报：源文件路径、编译产物路径、使用的编译命令、预设测试结果（含 `rhoSteps` 与 `ref` 比对结果）、典型 kernelTimeMs。