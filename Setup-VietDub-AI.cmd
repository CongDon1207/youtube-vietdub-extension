@echo off
setlocal
title VietDub AI Setup
echo This prepares local AI and registers the Chrome launcher for your Windows account.
echo Missing components will be downloaded. Keep this window open until setup finishes.
call "%~dp0VietDub-AI.cmd" /prepare
if errorlevel 1 goto failed
call "%~dp0VietDub-AI.cmd" /register
if errorlevel 1 goto failed
echo Setup complete. Open VietDub in Chrome and select local AI.
pause
exit /b 0

:failed
echo Setup failed. Check the error above and try again.
pause
exit /b 1
