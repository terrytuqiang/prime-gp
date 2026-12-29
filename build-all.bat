@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "TEMP=%~dp0build\.tmp"
set "TMP=%TEMP%"
if not exist "%TEMP%" mkdir "%TEMP%"
node scripts\build.js %*
pause