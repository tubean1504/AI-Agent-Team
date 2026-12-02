// Giữ cho server luôn chạy:
//  - server thoát với mã 42  -> khởi động lại ngay (Tool Doctor vừa sửa code)
//  - server bị crash         -> khởi động lại (tối đa 5 lần / 2 phút), nếu server.js lỗi cú pháp thì khôi phục bản sao lưu gần nhất
'use strict';
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const SERVER = path.join(ROOT, 'server.js');
const RESTART_CODE = 42;
let crashes = [];
let child = null;

function latestBackup() {
  const dir = path.join(ROOT, 'backups');
  if (!fs.existsSync(dir)) return null;
  const list = fs.readdirSync(dir).filter(n => fs.existsSync(path.join(dir, n, 'server.js'))).sort();
  return list.length ? path.join(dir, list[list.length - 1]) : null;
}

function syntaxOk() {
  return spawnSync(process.execPath, ['--check', SERVER]).status === 0;
}

function start() {
  if (!syntaxOk()) {
    const b = latestBackup();
    if (b) {
      console.log('[launcher] server.js bị lỗi cú pháp -> khôi phục từ ' + b);
      fs.copyFileSync(path.join(b, 'server.js'), SERVER);
    }
  }
  child = spawn(process.execPath, [SERVER], { stdio: 'inherit', env: { ...process.env, AIDT_LAUNCHER: '1' } });
  child.on('exit', code => {
    child = null;
    if (code === RESTART_CODE) {
      console.log('[launcher] Khởi động lại sau khi Tool Doctor sửa lỗi...');
      return setTimeout(start, 300);
    }
    if (code === 0) return process.exit(0);
    const now = Date.now();
    crashes = crashes.filter(t => now - t < 120000).concat(now);
    if (crashes.length > 5) {
      console.log('[launcher] Server lỗi liên tục. Dừng lại. Xem thư mục logs/ hoặc khôi phục từ backups/.');
      return process.exit(1);
    }
    console.log(`[launcher] Server dừng bất thường (mã ${code}). Khởi động lại sau 2 giây...`);
    setTimeout(start, 2000);
  });
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => { if (child) child.kill(sig); process.exit(0); });
}
start();
