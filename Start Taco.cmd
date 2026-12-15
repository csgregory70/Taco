@echo off
setlocal
cd /d "%~dp0"
set "NODE=node.exe"
if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" set "NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
set "MODE="
if /i "%~1"=="--clear" set "MODE=--clear"
"%NODE%" --no-warnings server.mjs --open %MODE%
if errorlevel 1 pause
