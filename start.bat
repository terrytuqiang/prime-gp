@echo off
chcp 65001 >nul
cd /d "%~dp0"
setlocal
if not exist "toolchains\mingw64\bin\gcc.exe" (
  echo [PRIME GP] 未检测到 MinGW GCC，正在自动安装便携工具链...
  powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\setup-toolchains.ps1"
  if errorlevel 1 (echo 工具链安装失败 & pause & exit /b 1)
)
if not exist "toolchains\jdk21\bin\javac.exe" (
  echo [PRIME GP] 未检测到 JDK 21，正在自动安装便携 JDK...
  powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\setup-toolchains.ps1"
  if errorlevel 1 (echo JDK 安装失败 & pause & exit /b 1)
)
if not exist ".venv\Scripts\python.exe" (
  echo [PRIME GP] 正在创建 Python 虚拟环境并安装 gmpy2 (GMP) 加速库...
  python -m venv .venv
  ".venv\Scripts\python.exe" -m pip install --disable-pip-version-check gmpy2
)
if not exist "build\c\factor_c.exe" goto DO_BUILD
if not exist "build\rust\factor_rust.exe" goto DO_BUILD
if not exist "build\java\FactorBench.class" goto DO_BUILD
if not exist "build\asm\factor_asm.exe" goto DO_BUILD
goto START_SERVER
:DO_BUILD
echo [PRIME GP] 正在编译原生与字节码程序...
node scripts\build.js
:START_SERVER
echo [PRIME GP] 正在启动 Web 实验室（将自动打开浏览器）...
node server.js --open
pause