@echo off
setlocal
cd /d "%~dp0.."
node --no-warnings scripts\preview-records.mjs
if errorlevel 1 pause
endlocal
