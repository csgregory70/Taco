@echo off
setlocal
cd /d "%~dp0"
set "NODE=node.exe"
if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" set "NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
"%NODE%" --no-warnings server.mjs --open
if errorlevel 1 pause
