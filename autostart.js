#!/usr/bin/env node
// Bật / tắt tự khởi động AI Dev Team cùng máy.
//   node autostart.js on | off | status   [--dry-run]
//   Windows : shortcut trong thư mục Startup (chạy start.cmd /autostart, cửa sổ thu nhỏ)
//   macOS   : LaunchAgent ~/Library/LaunchAgents/com.aidevteam.app.plist (chạy khi đăng nhập)
//   Linux   : systemd user service ~/.config/systemd/user/ai-dev-team.service;
//             không có systemd → ~/.config/autostart/ai-dev-team.desktop (khi đăng nhập màn hình)
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT = __dirname;
const action = (process.argv[2] || 'status').toLowerCase();
const DRY = process.argv.includes('--dry-run');
const HOME = os.homedir();
const NODE = process.execPath;
const START = path.join(ROOT, 'start.js');
const LOGS = path.join(ROOT, 'logs');
// dịch vụ nền không có PATH của bạn → lưu lại để tìm được claude, git, npm, docker
const PATH_ENV = process.env.PATH || '';
let PORT = 3000;
try { const m = fs.readFileSync(path.join(ROOT, '.env'), 'utf8').match(/^\s*PORT\s*=\s*(\d+)/m); if (m) PORT = Number(m[1]); } catch {}
const URL = `http://localhost:${PORT}`;

const run = (cmd, a) => (DRY ? (console.log('  [dry-run] ' + [cmd, ...a].join(' ')), { status: 0, stdout: '' }) : spawnSync(cmd, a, { encoding: 'utf8' }));
function write(file, content, mode) {
  if (DRY) { console.log(`  [dry-run] ghi ${file}:\n${content.split('\n').map(l => '    ' + l).join('\n')}`); return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  if (mode) try { fs.chmodSync(file, mode); } catch {}
}
function remove(file) {
  if (!fs.existsSync(file)) return false;
  if (DRY) console.log('  [dry-run] xoá ' + file); else fs.unlinkSync(file);
  return true;
}
const xml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ok = m => console.log('\n  [OK] ' + m);
const info = m => console.log('  ' + m);

// ---------- Windows ----------
function windows() {
  const lnk = path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'AI Dev Team.lnk');
  if (action === 'on') {
    const ps = `$w = New-Object -ComObject WScript.Shell; $s = $w.CreateShortcut('${lnk.replace(/'/g, "''")}'); $s.TargetPath = '${path.join(ROOT, 'start.cmd').replace(/'/g, "''")}'; $s.Arguments = '/autostart'; $s.WorkingDirectory = '${ROOT.replace(/'/g, "''")}'; $s.WindowStyle = 7; $s.Description = 'AI Dev Team - tu khoi dong cung Windows'; $s.Save()`;
    run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps]);
    if (DRY || fs.existsSync(lnk)) ok('Đã bật tự khởi động. Mỗi lần đăng nhập Windows, app tự chạy (cửa sổ thu nhỏ ở Taskbar).');
    else console.log('\n  [LỖI] Không tạo được shortcut. Làm thủ công theo README (mục Tự khởi động).');
  } else if (action === 'off') {
    remove(lnk) ? ok('Đã tắt tự khởi động.') : info('Tự khởi động đang tắt sẵn.');
  } else info(fs.existsSync(lnk) ? 'Tự khởi động: BẬT (' + lnk + ')' : 'Tự khởi động: TẮT');
}

// ---------- macOS ----------
function mac() {
  const label = 'com.aidevteam.app';
  const plist = path.join(HOME, 'Library', 'LaunchAgents', `${label}.plist`);
  if (action === 'on') {
    write(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(NODE)}</string><string>${xml(START)}</string><string>--autostart</string></array>
  <key>WorkingDirectory</key><string>${xml(ROOT)}</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(PATH_ENV)}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${xml(path.join(LOGS, 'autostart.log'))}</string>
  <key>StandardErrorPath</key><string>${xml(path.join(LOGS, 'autostart.log'))}</string>
</dict>
</plist>
`);
    if (!DRY) fs.mkdirSync(LOGS, { recursive: true });
    run('launchctl', ['unload', plist]);
    run('launchctl', ['load', '-w', plist]);
    ok('Đã bật tự khởi động (LaunchAgent). App chạy ngay bây giờ và mỗi lần đăng nhập macOS. Mở ' + URL);
    info('Log khi chạy nền: logs/autostart.log');
  } else if (action === 'off') {
    if (fs.existsSync(plist)) { run('launchctl', ['unload', '-w', plist]); remove(plist); ok('Đã tắt tự khởi động và dừng app chạy nền.'); }
    else info('Tự khởi động đang tắt sẵn.');
  } else info(fs.existsSync(plist) ? 'Tự khởi động: BẬT (' + plist + ')' : 'Tự khởi động: TẮT');
}

// ---------- Linux ----------
function linux() {
  const unit = path.join(HOME, '.config', 'systemd', 'user', 'ai-dev-team.service');
  const desktop = path.join(HOME, '.config', 'autostart', 'ai-dev-team.desktop');
  const hasSystemd = !DRY ? spawnSync('systemctl', ['--user', 'show-environment'], { encoding: 'utf8' }).status === 0 : !process.argv.includes('--no-systemd');
  const q = s => `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`;
  if (action === 'on') {
    if (hasSystemd) {
      write(unit, `[Unit]
Description=AI Dev Team (doi agent Claude Code)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${ROOT}
ExecStart=${q(NODE)} ${q(START)} --autostart
Environment="PATH=${PATH_ENV.replace(/(["\\])/g, '\\$1')}"
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`);
      run('systemctl', ['--user', 'daemon-reload']);
      run('systemctl', ['--user', 'enable', '--now', 'ai-dev-team.service']);
      ok('Đã bật tự khởi động (systemd user service). App chạy ngay bây giờ và mỗi lần bạn đăng nhập. Mở ' + URL);
      info('Xem log:   journalctl --user -u ai-dev-team -f');
      info('Máy chủ không đăng nhập màn hình (Ubuntu server): chạy thêm  sudo loginctl enable-linger ' + os.userInfo().username + '  để app chạy cả khi chưa đăng nhập.');
    } else {
      write(desktop, `[Desktop Entry]
Type=Application
Name=AI Dev Team
Comment=Tu khoi dong AI Dev Team
Exec=${q(NODE)} ${q(START)} --autostart
Path=${ROOT}
Terminal=false
X-GNOME-Autostart-enabled=true
`);
      ok('Máy không có systemd user: đã thêm vào Autostart của môi trường đồ hoạ. App sẽ chạy khi bạn đăng nhập màn hình.');
    }
  } else if (action === 'off') {
    let done = false;
    if (fs.existsSync(unit)) { run('systemctl', ['--user', 'disable', '--now', 'ai-dev-team.service']); remove(unit); run('systemctl', ['--user', 'daemon-reload']); done = true; }
    if (remove(desktop)) done = true;
    done ? ok('Đã tắt tự khởi động.') : info('Tự khởi động đang tắt sẵn.');
  } else info(fs.existsSync(unit) || fs.existsSync(desktop) ? `Tự khởi động: BẬT (${fs.existsSync(unit) ? unit : desktop})` : 'Tự khởi động: TẮT');
}

if (!['on', 'off', 'status'].includes(action)) { console.log('Dùng: node autostart.js on | off | status'); process.exit(1); }
({ win32: windows, darwin: mac }[process.platform] || linux)();
console.log('');
