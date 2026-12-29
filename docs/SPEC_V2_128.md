# PRIME GP · 128 位最优算法与硬件加速版（v2 总规范）

本规范取代旧版 100 位规范中关于**输入上限、步数对齐、预热数、算法策略、编译参数**的内容；CLI 输出主 JSON 字段保持向后兼容并新增算法与硬件特征字段。

## 1. 核心变化（用户明确要求）
1. **不要求步数对齐**：每种语言使用自己最高效的算法与底层算术优化，不要互相强求 `rhoSteps` 相同；但**所有语言最终返回的素因子分解必须完全正确且完全一致**（升序、含重数、乘积 == N、每个因子都是素数）。
2. **输入上限 128 位**：接受 `2 <= N <= 10^128 - 1`（最大 128 个十进制数字，比特长度最大 **426 bit**）。位数 > 128 或非纯数字返回错误 JSON `{"ok":false,"error":"..."}`。
3. **固定 8×64 limb 容量足够**：512 位无符号整数（U512）容量 `2^512` 远大于 `10^128 < 2^426`；Montgomery 乘法中间结果 `a*b`（两个 < 2^426）经 REDC 后 < 2n < 2^427，同样稳稳放进 8 limbs（上下无需 10 limbs，8 limbs 即安全，但宽乘积临时数组用 16 limbs）。
4. 为所有语言提供经过随机对拍的 512 位 Montgomery 参考实现：`docs/u512_mont.h`（已通过 900 组随机 BigInt 交叉测试 0 失败）。**鼓励在此基础上做硬件加速升级**（BMI2 `mulx`、ADX `adcx/adox` 双进位链、完全宏展开/寄存器常驻 CIOS、快速 GCD 等），不强制逐行照抄。
5. 提供经过**梯子群律自检（与仿射公式 1~200 倍点比对通过）与真实素因子命中测试**的 ECM Stage 1 + Stage 2（大步小步 BSGS）与 Pollard p-1 数学参考蓝图：`docs/reference-algorithms.js`（JS BigInt 版，供移植数学公式与状态转移用，禁止照抄它的低效写法——注意它曾有的坑都已修好：梯子 `ladderStep` 中 `bit=1` 返回 `[R0+R1, 2*R1]`、`bit=0` 返回 `[2*R0, R0+R1]`，必须保持 `R1 - R0 = P` 差分不变量！Suyama 参数 `u=σ²-5, v=4σ, x0=u³, z0=v³, a24 = (v-u)³(3u+v) / (16*u³*v) mod n`，只需 `xDBL`/`xADD` 用到 `a24`，点 `P=[u3,v3]`）。
   - **重要取模优化**：在 `xDBL`、`xADD`、`ladderStep` 中，加减法**不要做 `% n`**（结果只是 O(n) 或 O(2n)，平方后一次性 `% n` 即可），只有乘法和平方之后才做 `% n`！参考库已按此优化。`xDBL` 公式：`A=X+Z, AA=(A*A)%n, B=X-Z, BB=(B*B)%n, E=AA-BB, X2=(AA*BB)%n, Z2=(E*(BB+(a24*E)%n))%n`。`xADD(P,Q,D,n)` 公式：`A=P[0]+P[1], B=P[0]-P[1], C=Q[0]+Q[1], Dd=Q[0]-Q[1], DA=(Dd*A)%n, CB=(C*B)%n, s=DA+CB, d=DA-CB, X=(D[1]*((s*s)%n))%n, Z=(D[0]*((d*d)%n))%n`。
   - ECM Stage 2 BSGS 参考在 `reference-algorithms.js` 的 `ecmFindFactor` 内（Fibonacci 差分链生成 baby points `B_j=[j]Q`，`j=1..m`；步长 `S=[m]Q`，大点差分链 `G_k = G_{k-1} + S`（差分 `D=G_{k-2}`），批量乘积 `∏(bX[j]*Gz - Gx*bZ[j]) mod n` 后取 gcd，若 `g==n` 逐项回代定位）。默认 `m ≈ sqrt(B2-B1)`，推荐 **`B2 ≈ 25*B1`**（保持每曲线总模乘数适中），默认分级阶梯建议（可按语言速度微调）：
     - Level 0（小因子预清理后）：`B1=2000, B2=50000, maxCurves=25`
     - Level 1（瞄准 ~20 位）：`B1=11000, B2=275000, maxCurves=80`
     - Level 2（瞄准 ~25 位）：`B1=50000, B2=1250000, maxCurves=200`
     - Level 3（瞄准 ~30 位）：`B1=250000, B2=6250000, maxCurves=400`（若 runner 超时由外部终止）
     - 对 `--algo ecm` 或 `--algo auto`：每完成一级若还有未分解合数余因子就升级到下一级循环直到完全分解（子问题各自独立做 ECM 或共享总预算皆可，所有非素数合数余因子最终必须分解到素数）。

## 2. 统一命令行接口（所有 6 个程序必须支持）
- `--number N`：十进制大整数（`2 <= N < 10^128`）。必传。
- `--warmup K`：非负整数（0..50），默认 0。在正式计时器**之前**用下面 8 个固定预热数循环跑 `K` 次完整 `factorCore`（下标 `i % 8`），并累计 `warmupChecksum`；预热结束后清零所有计时计数器（`rhoSteps` 等只统计正式运行）。
  - `warmupChecksum` 精确规则：初始 0，对每个预热结果的所有素因子（含重数）执行 `chk = (chk + Number(f % 65536n)) >>> 0`（即按 uint32 相加因子模 65536 的余数）。
  - 8 个固定预热数（已生成在 `docs/warmup-numbers-v2.json`，长度 120~127 位，每个含一个 9~10 位小素因子，所以每次预热 Pollard 只需约几万到几十万步即可分解出小因子，剩余余因子被 MR 判为大素数——预热非常快但覆盖了 8 limb 全宽算术与 JIT 编译路径！）：
  - W0 = `914381237002331794658760647846546071436552608006375270884572915730940509961330182589934103424207315403436091796510065351`（120 位）
  - W1 = `9354130107811563378256243044704525521207187593897151924060592765680215965531698260238290553326693459323324887206085470429`（121 位）
  - W2 = `53228526142573849605997488554126842099620814965808930111992997196230671489781600661175028062336020813595243742240754706517`（122 位）
  - W3 = `969815618173257608310202994259610611780166134336344425877637546535032096280494495153929433364360710226088750900874153732733`（123 位）
  - W4 = `6099057013951442281645644182519825640636650677260373779398047934490567918131559833172841383811389743864648657920878928946483`（124 位）
  - W5 = `72746978579902699950280538836594839785270376503597793143806559113590530433085732427675953345510375057392598354681363231217893`（125 位）
  - W6 = `898975845732900109068401077314477924872948856324699876474439276684736598254140333134119643777025402150800279866139803019074213`（126 位）
  - W7 = `4225459176268709596971128949016194687108739561075608169237457602975383564648207058910376227151261212232872661316272694282769801`（127 位）
- `--algo MODE`：`MODE ∈ {auto, pollard, pminus1, ecm}`，默认 **`auto`**。四种模式语义严格如下：
  - `pollard`：**只**用「试除（推荐前 512~1024 个小素数，也可按语言习惯 256~1024）+ Miller-Rabin 素性检验 + 优化 Pollard-Brent ρ」完整分解。**禁止用 ECM 或 p-1**。批大小 `m` 自由调优（如 256/512/1024，按语言实测最优选），允许改 `MAX_ATTEMPT_STEPS`（建议 ≥ 2 亿）。这条赛道用于真实展示 Pollard-ρ 的 `O(√p)` 撞墙。
  - `pminus1`：试除 + MR + **Pollard p-1 Stage 1**（默认 `B1=100000`，若传了 `--b1` 则用传入值；底数 `a=2`，模幂用各语言最快的 `powmod`/Montgomery 幂；每若干素数幂做一次 `gcd(a-1, n)`，若 `g==n` 可回退较小 B1 重试一次避免 overshoot）。记录 p-1 直接找到并进入素因子结果的因子个数到 `statsExtra.pm1Hits`。**p-1 没分解掉的剩余合数回退到优化 Pollard-Brent**（保证程序在正常预设上最终输出完整分解；在硬素数题上回退 Pollard 超时是真实且预期的）。
  - `ecm`：试除 + MR + **极短 Pollard 预清理**（预算最多 ~20 万步，只剥 8 位以下小因子，防止琐碎小因子拖慢 ECM；预清理计数计入 `rhoSteps`）+ **纯 ECM（Stage 1 + Stage 2 BSGS）** 分级阶梯分解其余合数（见上面 Level 0~3，参数可被 `--b1`、`--b2`、`--curves` 覆盖——当 `--b1` 或 `--b2` 显式传入时使用该固定 B1/B2 执行 ECM 分级直到分解完，`--curves` 作为每级最多尝试曲线数上限，默认省略时按上面的分级阶梯）。记录 `statsExtra.ecmCurves`、`ecmStage1Hits`、`ecmStage2Hits`。
  - `auto`：**本语言最高效的自由混合策略**（推荐流水线：试除 + MR → 低成本 Pollard p-1 预检（如 B1=20000~50000，成本几毫秒~几十毫秒，抓光滑大因子） → 针对本语言速度调优的 Pollard-Brent 主循环（`m` 和步数预算按语言实测调到最优；对小/中素因子极快） → 对顽固大合数余因子自动升级 ECM Stage1+2 分级兜底）。`auto` 要保证在预设题上又快又稳地给出完整分解！
- 可选参数 `--b1 INT`、`--b2 INT`、`--curves INT`（非负整数，默认 0 表示未指定）。支持 `--flag value` 空格分隔形式即可（后端统一用空格分隔传参）。
- `--progress 0|1`（默认 0）。为 `1` 时在 **stderr** 输出以 `FBPROG ` 开头的单行紧凑 JSON 进度（**stdout 只能输出最终那一行主 JSON，绝不能有任何多余字符**！）：
  - p-1 阶段结束或命中时：`FBPROG {"method":"pm1","b1":100000,"found":true,"factorDigits":22}`（found 表示 p-1 是否命中了非平凡因子）。
  - ECM 曲线进度（**必须节流**：只在第 1 条曲线、距离上次进度输出 ≥ 150ms、或命中因子、或当前级别结束时输出，禁止每条几毫秒的曲线都刷管道）：`FBPROG {"method":"ecm","curves":12,"maxCurves":80,"b1":11000,"found":false,"stage":1}`；命中时 `{"method":"ecm","curves":13,"maxCurves":80,"b1":11000,"found":true,"stage":2,"factorDigits":20}`（stage 为命中阶段 1 或 2，factorDigits 为找到的因子十进制位数）。
  - 进度输出只能在每条曲线结束或阶段边界执行，**绝不能放在 Pollard 步循环或曲线点乘梯子内部**（避免干扰 `kernelTimeNs` 计时纯度）。

## 3. 输出 JSON 契约（stdout 最后一行且唯一输出）
保留原有 17 个必填字段，新增 4 个必填字段：
- `ok`: `true`
- `language`: 字符串，固定为各自标识：`"c"`, `"rust"`, `"java"`, `"js"`, `"python"`, `"asm"`
- `number`: 规范化十进制字符串（无多余前导零）
- `digits`: `number` 的十进制位数（整数）
- `bits`: 二进制位长度（整数，`bitlen(N)`）
- `factors`: 十进制素因子字符串数组（升序、含重数、乘积 == N、每个都是素数）
- `factorCount`: `factors.length`
- `kernelTimeNs`: 整数纳秒（≥1），只包住正式 `factorCore(N)`（试除+MR+分解算法+排序）核心时间，不含命令行解析、`N` 解析进 limb、小素数筛初始化、预热、十进制字符串格式化与 JSON 拼接
- `totalTimeNs`: 整数纳秒（≥ kernelTimeNs），从进程主函数入口到打印 JSON 之前
- `warmup`: 整数 K
- `warmupChecksum`: 无符号 32 位整数（按上面规则）
- `rhoSteps`: 正式计时内 Pollard ρ 迭代总步数（uint64；未跑 Pollard 则为 0）
- `rhoAttempts`: Pollard attempt 次数
- `gcdCalls`: 计时内大数 gcd 调用次数（合理统计即可）
- `mrTests`: 实际执行的 MR 测试基数个数（`a < 2` 跳过不计）
- `trialDivisions`: 试除取模次数（合理统计）
- `engine`: 执行/引擎描述字符串（例如 `"native-aot"`、`"native-aot-gmp"`、`"jit-c2"`、`"v8-jit"`、`"python-gmp"` / `"python-int"`、`"native-asm-adx"`）
- **新增** `algo`: 请求的模式字符串（`"auto"`/`"pollard"`/`"pminus1"`/`"ecm"`）
- **新增** `algoUsed`: 人类可读的核心算法描述短字符串（如 `"P-1 + Pollard-Brent"`、`"Pollard-Brent (m=512)"`、`"ECM S1+S2 (分级阶梯)"`、`"混合策略 (P-1 → Pollard → ECM)"`）
- **新增** `optFeatures`: 人类可读的优化/硬件加速说明字符串（如 `"U512 Montgomery + BMI2 mulx + ADX adcx/adox + BMI1 tzcnt"`、`"gmpy2 (GMP) mpz 原生运算"`）
- **新增** `statsExtra`: 对象，包含整数字段：`pm1Hits`（p-1 直接抓到的因子数）、`pollardFinds`（Pollard 抓到的非平凡分裂次数）、`ecmCurves`（计时内累计测试曲线数）、`ecmStage1Hits`（ECM Stage 1 命中因子次数）、`ecmStage2Hits`（ECM Stage 2 命中因子次数）、`maxB1Used`（计时内实际使用的最大 B1）。没有用到对应算法时填 `0`。

## 4. Miller-Rabin 基数（统一 24 个固定基数，保证素性判断可靠一致）
- 前 16 个小素数：`2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53`
- 后 8 个固定 64 位常数：`11400714819323198485, 13787848793156543929, 10723151780598845931, 15485907386658061715, 11935478331139676353, 14029467366897019727, 1609587929392839161, 18397679294719823053`
- `a = base % n`，若 `a < 2` 跳过且不记 `mrTests`。分解出的小素因子也建议过一遍 MR 或简单素性确认。后端会用独立的 BigInt 素性检验（多基数）和 BigInt 重乘严格校验每个因子！

## 5. 工具链与环境硬约束（Windows，必读！）
- 项目根目录 `<root>` = 本项目源码根目录（`start.bat` 或 `server.js` 所在目录，所有路径在程序内均动态解析，不硬编码本机路径）。
- **子进程 Temp ACL 限制**：所有编译和运行命令必须设置环境变量 `TEMP` 和 `TMP`（以及 `TMPDIR`）为 `<root>\build\.tmp`（该目录已存在）。Java/Javac 必须额外带 `-Djava.io.tmpdir=<root>\build\.tmp`，否则子进程写系统 Temp 会 `Permission denied`！
- PowerShell 执行策略：调用脚本用 `powershell -NoProfile -ExecutionPolicy Bypass -File ...` 或内联命令。
- 工具链绝对路径：
  - GCC：`toolchains\mingw64\bin\gcc.exe`（GCC 16.2.0，WinLibs）
  - NASM：`toolchains\nasm\nasm.exe`（2.16.03）
  - JDK 21：`toolchains\jdk21\bin\javac.exe` 与 `toolchains\jdk21\bin\java.exe`（系统 PATH 的 java 是 JRE 8，千万别用系统 java 跑！）
  - Rust：`rustc`（在 PATH，`x86_64-pc-windows-gnu`）
  - Node：`node`（v26）；Python 运行优先用项目虚拟环境 `python.exe`：`<root>\.venv\Scripts\python.exe`（已安装 `gmpy2 2.3.2`，GMP 原生速度！系统 `python` 仍在 PATH 作为兜底）。
- CPU 硬件（Intel i7-10510U，Comet Lake，4 核 8 线程）：**支持 SSE4.2、AVX、AVX2、BMI1、BMI2、ADX；不支持 AVX-512**（已用 CPUID 实测确认）。
- **MinGW AVX 栈对齐大坑（此前已踩过）**：GCC `-march=native` 或任何开启 `-mavx/-mavx2` 时可能对栈对象生成 `vmovdqa %ymm0`（32 字节对齐），而 Windows PE 栈只保证 16 字节对齐 -> 崩溃 `0xC0000005`（退出码 `-1073741819` / `3221225477`）。**规避方法**：
  - C 如需 SIMD 向量指令，用 GCC 的 `__attribute__((aligned(32)))` 或对结构体栈变量强制对齐，或直接**避免 AVX 向量指令**：`-march=x86-64-v2 -mtune=native -mbmi -mbmi2 -madx -mno-avx -mno-avx2` 可以同时获得全部 BMI1/BMI2/ADX 标量指令且不生成 AVX 指令（编译后请用 `objdump -d` 或直接 **50 次连续运行压测**确认零崩溃）！
  - 纯手写汇编里直接写 `mulx`、`adcx`、`adox`、`tzcnt`（纯通用寄存器指令）完全不涉及 XMM/YMM 对齐问题。
- 修改边界：**每个子 Agent 只修改本语言目录下的源码和本语言 `build/` 产物**（见各自任务指定的路径）。**严禁修改** `lib/`、`server.js`、`public/`、`scripts/build.js`（lead 统一维护后端前端与构建脚本）。
- 禁止把已知答案硬编码进程序（不许根据 `number` 查表返回因子！后端核验只传 `--number` 给被测程序，已知答案只存在后端）。

## 6. 交付自检要求（子 Agent 完成后在最终汇报中写明）
1. 给出确切的编译命令（与后端 `lib/builder.js` 保持一致，写进汇报）和产物路径、文件大小。
2. 跑至少 **50 次连续独立子进程**随机抽测不同位数（含 30/50/80/100/120/128 位预设或自造大数），检查退出码 0、stdout 是合法 JSON、`ok===true`、所有因子乘积精确等于 N 且每个因子通过素性测试、无崩溃（特别是开 BMI2/ADX/AVX2 的必须测满 50 次！）。
3. 对 4 种 `--algo`（`auto`, `pollard`, `pminus1`, `ecm`）都在 `d128-easy`、`d50-standard` 上验证返回完整正确分解。
4. 专项验证：
   - `--algo pminus1` 在进阶预设 `ap-pm1`（N 见下）上 `pm1Hits >= 1` 且核心耗时极短（毫秒级）。
   - `--algo ecm` 在进阶预设 `ap-ecm20`（N 见下）上能找到正确的 20 位素因子（剩余为素数，乘积=N），报告曲线数与核心耗时（C/Rust/ASM/gmpy2 目标几秒内；Java/JS 目标几十秒内）。
   - 进阶预设 N 在 `lib/algo-presets.json`（JSON 数组，含 `N` 和参考 `factors`，只许用来测试，不许硬编码进程序！）中可读取。
5. 汇报在安静 CPU 下（串行测、不要与别的压测并发）`d128-easy`、`d128-standard`、`d100-master` 在 `--algo auto` 下的实测 `kernelTimeNs` 中位数（3 次取中位）以及 `--algo pollard` 下的耗时。

## 7. 补充：梯子公式已修正与非负模规则（所有子 Agent 必读）
- 早前内联改写曾把 `ladderStep` 的 bit=1 分支误写为 `2*R0`，**现已修复并经仿射群 `m=1..200` 0 误差验证 + 15 位素因子 Stage 2 命中实测**。正确不变量为 `R1 - R0 = P`：`sum = R0+R1`；`bit=1` 返回 `[sum, 2*R1]`，`bit=0` 返回 `[2*R0, sum]`。请务必用你自己的 `scalarMulX` 在素数 `p=1000003` 上与简单仿射点加做 `m=1..150` 自检，0 不匹配再上大题。
- BigInt/JS/Python `mpz` 域：乘法结果取非负模 `((x % n) + n) % n`（JS `%` 遇负数会得负余数），保证每次返回的 `X, Z` 都在 `[0, n)`。
- 固定 U512 Montgomery 域（C/Rust/ASM）：点坐标全部以 Mont 域存储并始终保持 `< n`——加减法必须用 `add_mod`/`sub_mod` 归约到 `< n`（不要省略模归约，否则后续 `mont_mul` 输入可能 >= n 破坏一次条件减不变量）；乘法全用 `mont_mul`；`a24` 先 `toMont` 再用 `mont_mul` 与 `E` 相乘。求 gcd 时可直接 `gcd(Z_mont, n)`（n 为奇数时与 `gcd(fromMont(Z), n)` 完全等价）。