@echo off
setlocal
set "PSModulePath="
set "ps=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if "%~1"=="" goto manual
if /i "%~1"=="/prepare" (
    "%ps%" -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0local-ai\Start-VietDub.ps1" -Full -PrepareOnly
    exit /b
)
if /i "%~1"=="/register" (
    "%ps%" -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0local-ai\ChromeHost.ps1" -Register
    exit /b
)
if /i "%~1"=="/stop" (
    "%ps%" -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0local-ai\Start-VietDub.ps1" -Stop
    exit /b
)
rem Chrome supplies the calling extension origin. Keep stdout reserved for native messaging.
"%ps%" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "%~dp0local-ai\ChromeHost.ps1" -Origin "%~1"
exit /b

:manual
title VietDub AI
echo VietDub AI - Windows x64
echo First run sets up Whisper and Ollama. Choose translation models in the extension.
echo Neu chi dung Google Dich va Google TTS, ban co the dong cua so nay.
echo.
"%ps%" -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0local-ai\Start-VietDub.ps1" -Full
if errorlevel 1 (
    echo.
    echo Cai dat hoac khoi dong that bai. Kiem tra loi o tren va thu lai.
    pause
    exit /b 1
)
