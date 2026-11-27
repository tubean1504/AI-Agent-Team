@echo off
chcp 65001 >nul
cd /d "%~dp0"
title AI Dev Team

where node >nul 2>nul
if errorlevel 1 (
  echo [LOI] Chua cai Node.js. Tai tai https://nodejs.org ^(ban LTS^) roi chay lai.
  pause
  exit /b 1
)

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo Da tao file .env. Hay dien CLAUDE_CODE_OAUTH_TOKEN vao file vua mo, luu lai, roi chay lai start.cmd
  notepad ".env"
  exit /b 0
)

rem Khi tu khoi dong cung Windows (/autostart): khong tu mo trinh duyet
if /i not "%~1"=="/autostart" (
  start "" /b cmd /c "timeout /t 2 >nul & start "" http://localhost:3000"
)
node launcher.js
pause
