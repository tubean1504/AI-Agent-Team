@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "APPDIR=%~dp0"
set "LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\AI Dev Team.lnk"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$w = New-Object -ComObject WScript.Shell; $s = $w.CreateShortcut($env:LNK); $s.TargetPath = Join-Path $env:APPDIR 'start.cmd'; $s.Arguments = '/autostart'; $s.WorkingDirectory = $env:APPDIR; $s.WindowStyle = 7; $s.Description = 'AI Dev Team - tu khoi dong cung Windows'; $s.Save()"

if exist "%LNK%" (
  echo.
  echo  [OK] Da bat tu khoi dong.
  echo  Moi lan dang nhap Windows, AI Dev Team se tu chay ^(cua so thu nho o thanh Taskbar^).
  echo  Mo trinh duyet vao http://localhost:3000 de dung.
  echo  Muon tat: chay file autostart-off.cmd
) else (
  echo.
  echo  [LOI] Khong tao duoc shortcut. Hay thu cach thu cong trong README ^(muc Tu khoi dong^).
)
echo.
pause
