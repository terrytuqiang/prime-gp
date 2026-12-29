# PRIME GP · 六语言 128 位大数质因分解性能对比与进阶算法实验室（v2）

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node >= 18](https://img.shields.io/badge/Node-%3E%3D18-339933.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20x86--64-0078D6.svg)]()
[![Languages](https://img.shields.io/badge/languages-C%20%7C%20Rust%20%7C%20Java%20%7C%20JS%20%7C%20Python%20%7C%20ASM-blueviolet.svg)]()

使用 **C / Rust / Java / JavaScript / Python / x86-64 汇编（NASM）** 六种语言实现大数质因分解程序，配备本地 Web 可视化平台。

在 v2 中，我们响应最新需求做了全面升级：
1. **上限提升至 128 位十进制整数**（最大 `10^128 - 1`，约 426 bit；C/Rust/汇编的底层 Montgomery 算术从 384 位（6×64 limb）扩容至 **512 位（8×64 limb）**）。
2. **不再强求算法步数对齐**：每种语言可以自由采用自己最高效的算法组合（`Pollard p-1` + 调优 `Pollard-Brent ρ` + `ECM 椭圆曲线法 Stage 1 + Stage 2`）与底层加速技术（BMI2 `mulx`、ADX `adcx/adox`、BMI1 `tzcnt`、HotSpot `modPow` intrinsics、`gmpy2`/GMP 等）。
3. **新增「进阶算法实验室」**：支持同题多算法横向对决、跨语言算法矩阵、Pollard 撞墙 vs ECM 突围的复杂度分叉实验，以及 CPU 硬件指令集实时透视面板。
4. **结果仍然 100% 严格核验**：虽然算法路径、步数和底层算术各不相同，但每个语言返回的升序素因子列表必须通过后端独立重乘（`∏ factors === N`）与多基数 Miller-Rabin 素性复核；正确实现下所有完成者的因子列表依然**完全一致**。

---

## 📊 本机真实跑分摘录（Intel i7-10510U，512 位全宽、安静 CPU）

> 全部通过独立 BigInt 乘积与素性核验；v2 不要求 Pollard 步数对齐，只要求最终分解结果完全一致。所有测试已写入 `scripts/test-v2.js` 验收（最终 `total failed checks = 0`）。

### 1. 主赛场：128 位热身题 `d128-easy`（`auto` 最优混合策略，3 轮中位数）

| 排名 | 语言 | 核心中位耗时 | **耗时倍数（基准 Rust）** | 外部端到端中位 | 默认预热 |
|---|---|---|---|---|---|
| 🥇 1 | **Rust** | **226.6 ms** | **×1.00** | 488.7 ms | 0 |
| 🥈 2 | **C** | **241.5 ms** | **×1.07** | 458.9 ms | 0 |
| 🥉 3 | **汇编 x86-64** | **466.6 ms** | **×2.06** | 757.2 ms | 0 |
| 4 | **Java** | **854.9 ms** | **×3.77** | 2,572.0 ms | 5 |
| 5 | **Python（gmpy2/GMP）** | **2,004.2 ms** | **×8.84** | 3,475.3 ms | 0 |
| 6 | **JavaScript（V8）** | **2,184.0 ms** | **×9.64** | 6,704.1 ms | 4 |

- 六语言返回的素因子 **6/6 完全一致**，独立数学核验 **100% 通过**。
- 128 位进阶标准题 `d128-standard` 单次安静抽测：`auto` 下 Rust 187 ms、ASM 234 ms、C 259 ms、Java 1.43 s、JS 2.61 s、Python(gmp) 2.78 s，同样六方因子完全一致。
- 经典 100 位 `d100-master`：`auto` 分流下 Rust 低至 **63 ms**、C **117 ms**（v1 纯 Pollard 需要 ~767 ms），而 `--algo pollard` 纯迭代赛道则约 400~600 ms。

### 2. 进阶实验室：算法复杂度带来的「数量级碾压」

**（A）P-1 光滑素因子题 `ap-pm1`（22 位素因子，但其 `p−1` 最大素因子仅 1049）**
- 纯 `Pollard-ρ`：期望迭代量 `~√10^22 = 10^11` 步，**全部语言在 10 秒超时阈值下撞墙未完成**。
- `P-1` 赛道：所有语言在 **1~13 ms** 内通过 `pm1Hits = 1` 直接抓出 22 位素因子！以 C 为例：C·auto **8.85 ms** vs C·ECM **4.96 s**（差 **560 倍**）vs C·Pollard-ρ **超时 ≥10 s**（相差 3 个数量级！）。

**（B）20 位大素因子突围题 `ap-ecm20`（100 位半素数，20 位 × 80 位素因子，Pollard-ρ 绝望）**
- 纯 `Pollard-ρ`（C 与 Python 实测）：均在 **10 秒超时红线**终止未完成（期望耗时小时级）。
- 纯 `ECM`（`--algo ecm`，安静环境串行单轮 QA 实测）：六语言**全部成功突围并给出正确因子**——Rust **2.16 s**、Python(gmp) **2.74 s**、Java **3.33 s**、C **3.71 s**、汇编 **3.88 s**、JS **17.39 s**（Web 矩阵同场另测得 Python·ECM 3.27 s vs C·ECM 4.94 s，体现不同 σ 曲线序列的概率命中差异）。

**（C）复杂度阶梯分叉实验（C 语言同语言对比 Pollard vs ECM，超时阈值 10 秒，固定 N 为 100 位半素数）**

| 最小素因子位数 | 纯 Pollard-ρ | 纯 ECM | 当档冠军 |
|---|---|---|---|
| 10 位 | 17.87 ms | **14.51 ms** | ECM |
| 12 位 | 136.1 ms | **54.45 ms** | ECM（快 2.5×） |
| 14 位 | **4.02 s** | **82.51 ms** | ECM（快 **48.7×**） |
| 16 位 | **⏱ 超时（≥10 s）** | **1.85 s** | ECM（Pollard 撞墙） |

**环境彩蛋发现**：子 Agent 在优化 JS 时实测发现，本机 Node v26.15.1 内置的 **V8 14.6 的 `BigInt %` 大数除法异常慢**（426 位 `(a*b)%n` 串行约 2.0~2.4 µs，比 Electron 内嵌 V8 15.2 慢约 3~4 倍）！JS 子 Agent 因此在热路径中用**纯 BigInt 移位与位运算实现 Montgomery REDC**（单次降到 ~0.6 µs），让模幂提速 2 倍以上——这也是为什么现在 JS 在 128 位素数题（`prime128`）的 MR 模幂能跑进 11.5 ms 的重要原因。

---

## 🖼️ 界面与实验实拍

**128 位巅峰对决主赛场（3 轮中位成绩、领奖台与基准倍数公式）**：

![128位主赛场成绩与领奖台](screenshots/02-128-podium-leaderboard.png)

**进阶算法实验室 · P-1 毫秒秒杀 vs Pollard-ρ 撞墙超时**：

![P-1对决](screenshots/05-lab-pm1-battle.png)

**进阶算法实验室 · 复杂度阶梯分叉曲线（Pollard 撞墙红线 vs ECM 平缓突围）**：

![复杂度阶梯分叉](screenshots/07-lab-complexity-ladder.png)

---

## ✨ 六种语言的执行与加速形态

| 语言 | 执行形态 | 算术与指令加速 | 混合分解算法工具箱 |
|---|---|---|---|
| **C** | AOT 原生机器码 | U512 Montgomery 模乘、BMI1/BMI2/ADX（`-mbmi -mbmi2 -madx` 配合 `-mno-avx` 避免栈对齐坑） | p-1 + 调优 Pollard-Brent + Montgomery 域 ECM（S1+S2） |
| **Rust** | AOT 原生机器码 | `opt-level=3` + fat LTO + `target-cpu=native`、纯 `std` 手写内联汇编/内在函数 Montgomery | p-1 + Pollard-Brent + ECM（Montgomery 域） |
| **汇编 x86-64** | 纯手写 NASM 机器码 | 宏内联 Montgomery（消除函数调用与寄存器压栈）、`mulx`/`adcx`/`adox`/`tzcnt`、无分支模减 | 汇编级 p-1 + Pollard + ECM |
| **Java** | javac 字节码 → HotSpot C2 JIT | `BigInteger` + JVM 内建 `modPow` intrinsics（内部 Montgomery 优化） | `modPow` 加速 p-1 + 调优 Pollard + BigInt 局部变量 ECM |
| **JavaScript** | Node V8 TurboFan JIT | 原生 C++ `BigInt` + 纯局部 BigInt 标量内联梯子（消除点运算数组分配） | 调优批大小 `m` 的 Pollard + 分块指数 p-1 + 低分配 ECM BSGS |
| **Python** | CPython 3.13 解释编排 + **gmpy2 (GMP)** C 扩展 | `gmpy2.mpz` 的乘法/取模/`gcd`/`powmod`/`invert` 直接在 GNU GMP 汇编层运行（也支持 `--engine int` 纯 CPython int 对照） | GMP `powmod` 加速 MR/p-1 + gmpy2 Pollard + GMP ECM |

> 透明说明：Python 仍然是 CPython 解释执行字节码，但用户要求「用能找到的最高效算法与底层加速」，因此引入了 `gmpy2`（GMP 大数库的 Python C 扩展），让循环里的大数乘法与取模不再是 CPython `int` 解释开销；在进阶实验室或命令行加 `--engine int` 可随时切回纯 CPython `int` 对比。

## 🧮 四种统一 `--algo` 模式

所有 6 个程序都接受统一 CLI 参数：`--number N`、`--warmup K`、`--algo MODE`（可选 `--b1`、`--b2`、`--curves`、`--progress 1`）：

- **`--algo auto`**（主赛场默认）：各语言自选最高效混合流水线。推荐架构：试除 + 24 基数 Miller-Rabin → 低成本 Pollard p-1 预检 → 针对该语言调优的 Pollard-Brent → 顽固大合数余因子交给 ECM Stage 1+2 分级阶梯兜底。
- **`--algo pollard`**：**只**用试除 + MR + 调优 Pollard-Brent（不允许用 p-1 和 ECM，批大小 `m` 可自由调优）。用于纯粹检验 Pollard-ρ 的 `O(√p)` 复杂度极限——遇到 20 位以上素因子会真实撞墙。
- **`--algo pminus1`**：试除 + MR + Pollard p-1 Stage 1（默认 `B1 = 100000`），统计 `pm1Hits`；剩余未分解部分回退到 Pollard-Brent。遇到 `p−1` 光滑的大素数因子（例如实验室专属 `P-1 光滑因子乐园` 预设，`p−1` 最大素因子只有 1049）时毫秒级秒杀。
- **`--algo ecm`**：试除 + MR + 极短 Pollard 小因子预清理 + **纯 ECM（Suyama 曲线参数化 + Montgomery XZ 投影点运算 + Stage 1 素数幂梯子 + Stage 2 大步小步 BSGS 扩展）**分级阶梯分解。

进度事件：加 `--progress 1` 时，程序向 **stderr** 输出 `FBPROG {json}` 进度行（ECM 曲线进度带 150ms 节流、P-1 命中事件等），绝不污染 stdout 的唯一最终 JSON，也绝不放在内层计算热循环里干扰计时。后端实时解析并通过 NDJSON 流推送给前端。

---

## 🚀 进阶算法实验室（Web 界面新增专区）

首页顶部「快速直达」点 **🚀 进阶算法实验室**，或向下滚动找到 `ADV` 发光专区，包含三个子实验室：

1. **⚔️ 同题多算法对决**
   - 内置 5 道进阶专属题（也可自定义任意 2~128 位整数）：
     - `P-1 光滑因子乐园（22 位素因子）`：`p−1` 高度光滑，P-1 主场秒杀；
     - `ECM 突围（20 位大素因子）`：20 位素因子 × 80 位大素数的 100 位半素数，纯 Pollard 撞墙超时、ECM 突围；
     - `ECM 攻坚（22 位大素因子）`：更高难度的 110 位半素数 ECM 测试；
     - `Pollard 甜区（12 位多因子）`：小素因子场景纯 Pollard 反杀 ECM；
     - `128 位混合攻坚`：128 位多因子综合考验。
   - 支持两种编排：**同语言比算法**（选 1 个语言跑 4 种算法）或 **跨语言矩阵**（多语言 × 多算法）。
   - 实时显示：每个组合的运行卡片（实时秒表、当前 ECM 曲线数）、**stderr 进度流滚动终端**、随时完成的排行榜（**超时项标红且不参与 ×N 倍数分母计算**）、核心耗时对数条形图（含超时上限红柱与参考线）、命中因子来源归因堆叠图、参考分解结果与数据洞察。
2. **📈 复杂度分叉实验（Pollard vs ECM）**
   - 固定 N 的总位数（100 / 120 / 128 位），自动构造最小素因子位数递增（如 `10, 12, 14, 16, 18` 位）的精确双素数半素数 `N = p × Q`。
   - 设置超时红线（如 10 秒），画出各语言 Pollard 与 ECM 的**对数耗时折线**（触发超时的点用红色菱形画在超时阈值线上）。直观看到 Pollard 曲线撞向红线、ECM 曲线平缓延伸的分叉瞬间。
3. **🖥️ CPU 指令集与加速透视**
   - 后端编译并运行真实的 **CPUID 探针程序**（`scripts/cpu-info.c`），实时展示本机 SSE4.2 / BMI1 / BMI2 / ADX / AVX / AVX2 / AVX-512 / POPCNT / LZCNT 支持情况与每项指令对大数分解的作用。
   - 展示 6 个程序的编译命令、优化特征（含每次真实运行返回的 `optFeatures`）与一键重编译/查看源码按钮。

---

## 🎯 主赛场与经典功能

- **12 道主预设**（预设卡分组切换：`128 位进阶专区（新）` / `经典 30~100 位` / `全部预设`）：
  - `128位 · 百二八热身`（默认选中，最小素因子约 11 位）、`128位 · 百二八标准`（约 12 位）、`128位 · 百二八硬核`（约 13 位）、`128位 · 纯素数试金石`、`128位 · 小因子连击`，以及原 7 道 30~100 位经典题。
- **随机生成器**：支持 10~128 位总位数、4~16 位小素因子，精确控制十进制位数。
- **科学交替赛 / 同屏并行赛**：拉丁方轮换顺序减少热机与缓存偏差，支持 1~30 轮统计与「中位 / 最快单次 / 平均」三种基准口径。
- **基准耗时倍数（×N）**：以运行时间最少的程序为基准 `×1.00`，其余程序 `倍数 = 该程序耗时 ÷ 基准耗时`（可切换相对速度 %）。
- **三层计时**：`kernelTimeNs`（核心分解，主指标）、`totalTimeNs`（进程内全程含预热）、`externalMs`（外部端到端）。预热采用 8 组 120~127 位固定大数（`docs/warmup-numbers-v2.json`），充分热身 C2/TurboFan 代码路径。
- **六语言独立控制台**：按当前所选算法策略单独调用任意语言分解当前 N，查看因子、详情与历史调用记录。
- **源码浏览器与构建管理**：语法高亮（自动发现 `src/` 下的辅助头文件/模块）、编译命令、产物大小与 SHA256、在线一键重编译、历史战绩与 HTML/JSON 报告导出。

---

## 🧪 关于出题规模的数学说明（重要）

- 128 位 `N` 若由两个约 64 位素数相乘（RSA 型半素数），纯 Pollard-ρ 期望需要 `√p ≈ 10^32` 次迭代，对任何语言都是天文数字；即便是 ECM 也无法处理 64 位的大素因子（那种规模属于 GNFS 数域筛的领域，单机需要数小时到数月）。
- 因此主赛场的 128 位题采用 **「可控小素因子（11~13 位）× 大素数因子」** 构造，既保证精确的 128 位十进制位数，又能让全部 6 种语言在可接受的秒级~几十秒级时间内完整分解。
- 进阶实验室的 20~22 位素因子半素数则是为了**专门展示 ECM 相对 Pollard-ρ 的算法复杂度代差**而设计，配合可设置的超时红线（10~30s），可清晰观察撞墙与突围。

## 🚀 快速启动（Windows）

便携工具链（GCC 16、NASM 2.16、Corretto JDK 21）均在项目 `toolchains/` 内；Python 的 GMP 加速库安装在项目本地虚拟环境 `.venv/` 内（不污染系统 Python）。

- **一键启动**：直接双击 `start.bat`。若缺少工具链、`.venv` 或编译产物，会自动安装/编译并用 `node server.js --open` 启动服务并打开浏览器（默认 `http://127.0.0.1:3210`，端口被占会自动递增）。
- **命令行启动 / 重编译 / 测试**：
  ```bat
  node scripts\build.js          :: 编译/校验全部 6 个程序并更新 build/manifest.json
  node scripts\build.js c asm     :: 只编译指定语言
  node server.js --open           :: 启动 Web 服务并打开浏览器
  node scripts\test-v2.js         :: v2 完整验收测试（128 位边界、auto 四语言一致性、4 算法模式、P-1/ECM 专属预设、进度流）
  ```

> **Windows 环境硬约束**：本机运行沙箱进程不能写系统默认 Temp 目录（ACL 拒绝）。后端 `lib/config.js` 与构建脚本强制把子进程 `TEMP`、`TMP`、`TMPDIR` 指向项目内 `build/.tmp`，JVM 参数也带 `-Djava.io.tmpdir=<项目>/build/.tmp`（`javac` 用 `-J-Djava.io.tmpdir=...`）。请勿改回系统 Temp。PowerShell 调用 `.ps1` 脚本时需加 `-ExecutionPolicy Bypass`。

## 📡 后端 API 一览（零外部 npm 依赖，原生 `http`）

| 接口 | 说明 |
|---|---|
| `GET /api/status` | CPU/CPUID 指令集、工具链版本、6 语言构建清单、主预设与进阶预设（不含答案因子） |
| `POST /api/benchmark` | 主赛场 NDJSON 流式对决（支持 `algo: auto\|pollard\|pminus1\|ecm`、`rounds`、`mode`、`warmup`、`timeoutMs`） |
| `POST /api/factor` | 单语言单次调用（支持 `algo`、`engine`、`b1/b2/curves`） |
| `POST /api/sweep` | 经典规模扫描 NDJSON 流（支持 `algo`） |
| `POST /api/algo/battle` | 进阶实验室·同题多算法对决 NDJSON 流（事件：`algo_session` / `run_start` / `progress` / `run_result` / `algo_summary` / `done`） |
| `POST /api/algo/ladder` | 进阶实验室·复杂度阶梯 NDJSON 流（事件：`ladder_start` / `ladder_point_start` / `progress` / `ladder_point_summary` / `ladder_summary`） |
| `POST /api/build`、`POST /api/cancel` | 在线重编译、终止当前所有子进程树（`taskkill /T /F`） |
| `GET /api/source?lang=c\|...\|spec` | 读取源代码（含自动发现的辅助头文件）与 v2 规范 |

## 📂 关键文件

- `docs/SPEC_V2_128.md`：v2 128 位接口、算法模式与硬件约束总规范
- `docs/u512_mont.h`：经 BigInt 随机对拍的 512 位 Montgomery 参考头文件
- `docs/reference-algorithms.js`：经梯子群律自检的 ECM S1+S2 BSGS 与 p-1 参考数学蓝图
- `lib/presets-data.json`、`lib/algo-presets.json`：主预设与进阶预设（`factors` 答案仅存后端，绝不传给被测子进程）
- `lib/runner.js`：子进程执行、超时杀树、`stderr` 进度流解析与 BigInt 独立核验
- `public/js/lab.js`：进阶算法实验室前端控制与 ECharts 可视化
- `scripts/test-v2.js`：v2 端到端验收测试脚本