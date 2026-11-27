@echo off
chcp 65001 >nul
set "LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\AI Dev Team.lnk"
if exist "%LNK%" (
  del "%LNK%"
  echo  [OK] Da tat tu khoi dong. App van chay binh thuong khi ban mo start.cmd.
) else (
  echo  Tu khoi dong dang tat san.
)
echo.
pause
