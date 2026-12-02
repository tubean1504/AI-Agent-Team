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

rem Logic khoi dong chung cho moi he dieu hanh nam trong start.js
node start.js %*
if errorlevel 1 pause
