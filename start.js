#!/usr/bin/env node
// Khởi động AI Dev Team trên mọi hệ điều hành (Windows, macOS, Linux/Ubuntu).
//   node start.js               chạy app, mở trình duyệt khi sẵn sàng
//   node start.js --autostart   chạy khi tự khởi động cùng máy (không mở trình duyệt)
//   node start.js --no-browser  không mở trình duyệt (máy chủ không có màn hình)
// start.cmd (Windows), start.sh (Linux/macOS), start.command (macOS, nhấp đúp) đều gọi file này.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const ROOT = __dirname;
process.chdir(ROOT);
const PLATFORM = process.platform; // win32 | darwin | linux
const args = process.argv.slice(2).map(a => a.toLowerCase());
const AUTOSTART = args.includes('--autostart') || args.includes('/autostart');
const NO_BROWSER = AUTOSTART || args.includes('--no-browser');
const START_FILE = PLATFORM === 'win32' ? 'start.cmd' : 'start.sh';

function fail(msg) { console.log(`\n  [LỖI] ${msg}\n`); process.exit(1); }

// ---------- Node.js ----------
const major = Number(process.versions.node.split('.')[0]);
if (major < 18) fail(`Cần Node.js 18 trở lên (máy đang có ${process.version}). Tải bản LTS tại https://nodejs.org`);

// ---------- .env ----------
const envFile = path.join(ROOT, '.env');
if (!fs.existsSync(envFile)) {
  fs.copyFileSync(path.join(ROOT, '.env.example'), envFile);
  try { if (PLATFORM !== 'win32') fs.chmodSync(envFile, 0o600); } catch {}
  console.log('\n  Đã tạo file .env (lần chạy đầu).');
  console.log('  Điền CLAUDE_CODE_OAUTH_TOKEN (lấy bằng lệnh: claude setup-token), lưu lại, rồi chạy lại ' + START_FILE + '.');
  console.log('  File: ' + envFile + '\n');
  if (!AUTOSTART) openEditor(envFile);
  process.exit(0);
}
const env = {};
for (const raw of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const m = raw.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/i);
  if (m && !raw.trim().startsWith('#')) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const PORT = Number(process.env.PORT || env.PORT) || 3000;

// ---------- Claude Code ----------
function which(cmd) {
  const r = spawnSync(PLATFORM === 'win32' ? 'where' : 'sh', PLATFORM === 'win32' ? [cmd] : ['-c', `command -v ${cmd}`], { encoding: 'utf8' });
  return r.status === 0 ? String(r.stdout).split(/\r?\n/)[0].trim() : null;
}
const claudeBin = process.env.CLAUDE_BIN || env.CLAUDE_BIN
  || [path.join(os.homedir(), '.local', 'bin', PLATFORM === 'win32' ? 'claude.exe' : 'claude')].find(f => fs.existsSync(f))
  || which('claude');
if (!claudeBin) {
  console.log('\n  [CẢNH BÁO] Chưa thấy Claude Code (lệnh "claude"). Cài theo https://docs.claude.com/en/docs/claude-code/setup');
  console.log('  Đã cài mà vẫn báo: điền đường dẫn vào CLAUDE_BIN trong .env. App vẫn khởi động để bạn đăng nhập.\n');
}
if (!which('git')) console.log('  [Gợi ý] Chưa có git: checkpoint trước mỗi bước sẽ tắt. Cài git để có thể quay lại phiên bản cũ.');

// ---------- mở editor / trình duyệt ----------
function hasDisplay() {
  if (PLATFORM === 'win32' || PLATFORM === 'darwin') return true;
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}
function launch(cmd, a) {
  try { const c = spawn(cmd, a, { detached: true, stdio: 'ignore', windowsHide: true }); c.on('error', () => {}); c.unref(); return true; } catch { return false; }
}
function openEditor(file) {
  if (PLATFORM === 'win32') return launch('notepad', [file]);
  if (PLATFORM === 'darwin') return launch('open', ['-e', file]);
  if (hasDisplay() && which('xdg-open')) return launch('xdg-open', [file]);
  console.log(`  Mở bằng trình soạn thảo, ví dụ:  nano "${file}"`);
}
function openBrowser(url) {
  if (PLATFORM === 'win32') return launch('cmd', ['/c', 'start', '""', url]);
  if (PLATFORM === 'darwin') return launch('open', [url]);
  if (hasDisplay() && which('xdg-open')) return launch('xdg-open', [url]);
  console.log(`  Máy không có màn hình: mở ${url} trên trình duyệt (máy chủ từ xa: ssh -L ${PORT}:localhost:${PORT} <user>@<máy-chủ>).`);
}
function waitAndOpen(url, tries = 40) {
  const req = http.get(url + '/login', { timeout: 1500 }, res => { res.resume(); openBrowser(url); });
  req.on('error', () => (tries > 0 ? setTimeout(() => waitAndOpen(url, tries - 1), 500) : null));
  req.on('timeout', () => req.destroy());
}

if (PLATFORM === 'win32') {
  try { spawnSync('chcp', ['65001'], { stdio: 'ignore', shell: true }); } catch {}
  process.title = 'AI Dev Team';
}
if (!NO_BROWSER) setTimeout(() => waitAndOpen(`http://localhost:${PORT}`), 1500);
require('./launcher');
