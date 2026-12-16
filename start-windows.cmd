@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || goto failed
where.exe node.exe >nul 2>&1 || goto neednode
node.exe -e "const v = process.versions.node.split('.').map(Number); process.exit(process.arch === 'x64' && v[0] === 24 && v[1] >= 19 ? 0 : 1)" || goto neednode
where.exe npm.cmd >nul 2>&1 || goto neednode
if not exist "scripts\portable-start.mjs" goto failed
set "BROWSER_FLAG="
if /i "%~1"=="--no-open" set "BROWSER_FLAG=--no-open"
node.exe scripts\portable-start.mjs --prepare %BROWSER_FLAG%
if errorlevel 1 goto failed
exit /b 0

:neednode
echo Install Node.js 24.x for Windows x64, version 24.19.0 or later in 24.x, including npm.
echo Download from https://nodejs.org/en/download and run start-windows.cmd again.
goto stop

:failed
echo Startup failed. Extract the full ZIP to a new writable folder and check the error above.
:stop
pause
exit /b 1
