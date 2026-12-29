#Requires -Version 5.1
# Reproducible portable toolchain setup for PRIME GP (FactorBench 100).
# Run with: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup-toolchains.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$tc = Join-Path $root "toolchains"
$dl = Join-Path $tc "_dl"
New-Item -ItemType Directory -Force -Path $dl | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $root "build/.tmp") | Out-Null
$env:TEMP = Join-Path $root "build/.tmp"
$env:TMP = $env:TEMP
$sevenZip = "C:\Program Files\7-Zip\7z.exe"
if (-not (Test-Path $sevenZip)) { $sevenZip = (Get-Command 7z.exe -ErrorAction Stop).Source }

$winlibsUrl = "https://github.com/brechtsanders/winlibs_mingw/releases/download/16.2.0posix-23.1.3-14.0.0-ucrt-r3/winlibs-x86_64-posix-seh-gcc-16.2.0-mingw-w64ucrt-14.0.0-r3.7z"
$correttoUrl = "https://corretto.aws/downloads/latest/amazon-corretto-21-x64-windows-jdk.zip"
$nasmUrl = "https://www.nasm.us/pub/nasm/releasebuilds/2.16.03/win64/nasm-2.16.03-win64.zip"

function Download-File($url, $dest) {
  if ((Test-Path $dest) -and (Get-Item $dest).Length -gt 1MB) { Write-Host "Using cached $dest"; return }
  Write-Host "Downloading $url"
  & curl.exe -L --fail --retry 3 --connect-timeout 20 --max-time 600 -sS -o $dest $url
  if ($LASTEXITCODE -ne 0) { throw "Download failed: $url" }
}

if (-not (Test-Path "$tc\mingw64\bin\gcc.exe")) {
  Download-File $winlibsUrl "$dl\winlibs.7z"
  & $sevenZip x "$dl\winlibs.7z" -o"$tc" -y | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "7z extract WinLibs failed" }
}

if (-not (Test-Path "$tc\nasm\nasm.exe")) {
  Download-File $nasmUrl "$dl\nasm.zip"
  $ntmp = "$tc\_nasm_extract"
  if (Test-Path $ntmp) { Remove-Item -Recurse -Force $ntmp }
  & $sevenZip x "$dl\nasm.zip" -o"$ntmp" -y | Out-Null
  $nasmExe = Get-ChildItem $ntmp -Recurse -Filter nasm.exe | Select-Object -First 1
  if (-not $nasmExe) { throw "nasm.exe not found in archive" }
  Move-Item $nasmExe.Directory.FullName "$tc\nasm"
  Remove-Item -Recurse -Force $ntmp -ErrorAction SilentlyContinue
}

if (-not (Test-Path "$tc\jdk21\bin\javac.exe")) {
  Download-File $correttoUrl "$dl\corretto21.zip"
  $jtmp = "$tc\_jdk_extract"
  if (Test-Path $jtmp) { Remove-Item -Recurse -Force $jtmp }
  & $sevenZip x "$dl\corretto21.zip" -o"$jtmp" -y | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "7z extract JDK failed" }
  $javacFile = Get-ChildItem $jtmp -Recurse -Filter javac.exe | Where-Object { $_.Directory.Name -eq "bin" } | Select-Object -First 1
  if (-not $javacFile) { throw "javac.exe not found in archive" }
  $realJdk = $javacFile.Directory.Parent.FullName
  if (-not $realJdk.StartsWith($jtmp)) { throw "Unexpected JDK path: $realJdk" }
  if (Test-Path "$tc\jdk21") { throw "jdk21 exists but javac missing; please remove $tc\jdk21 manually first" }
  Move-Item $realJdk "$tc\jdk21"
  Remove-Item -Recurse -Force $jtmp -ErrorAction SilentlyContinue
}

if (-not (Test-Path "$root\public\vendor\echarts.min.js")) {
  New-Item -ItemType Directory -Force -Path "$root\public\vendor" | Out-Null
  & curl.exe -L --fail --retry 3 -sS -o "$root\public\vendor\echarts.min.js" "https://cdn.jsdelivr.net/npm/echarts@5.6.0/dist/echarts.min.js"
}

& "$tc\mingw64\bin\gcc.exe" --version | Select-Object -First 1
& "$tc\nasm\nasm.exe" -v
& "$tc\jdk21\bin\javac.exe" -version
rustc --version
node --version
python --version
Write-Host "All toolchains ready!" -ForegroundColor Green