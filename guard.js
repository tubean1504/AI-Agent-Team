#!/usr/bin/env node
// Hook PreToolUse của Claude Code: lớp chặn thứ hai, chạy TRƯỚC mỗi lệnh Bash / mỗi lần ghi file của agent.
// Danh sách deny trong settings chỉ so khớp tiền tố lệnh nên dễ lách (vd `rm -rf ../x`, `cd .. && rm`, PowerShell).
// Guard đọc nội dung lệnh thật và chặn:
//   - lệnh phá huỷ / ảnh hưởng hệ thống (git push, reset --hard, format, shutdown, cài global, curl | sh...)
//   - xoá / di chuyển / ghi file NGOÀI thư mục được phép (dự án; Tool Doctor: mã nguồn công cụ + WORKSPACE)
//   - đụng vào .env và data/ của công cụ AI Dev Team
// Cách dùng (server.js tự ghi vào .claude/settings.local.json):
//   node guard.js --root <thư mục dự án> [--allow <thư mục khác>]... [--protect <thư mục công cụ>] [--approvals <thư mục tài liệu>]
// Có --approvals: lệnh RỦI RO (xoá dữ liệu DB, xoá volume Docker...) không chặn hẳn mà chờ người dùng duyệt (approvals.js):
// lần đầu tạo yêu cầu "pending" + chặn; người dùng duyệt trên giao diện → lần chạy sau đúng lệnh đó được qua một lần.
// Trả mã 2 + lý do trên stderr  → Claude Code chặn công cụ và cho agent biết lý do để chọn cách khác.
'use strict';
const path = require('path');
const fs = require('fs');

const args = process.argv.slice(2);
const opt = name => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const norm = p => path.resolve(p).replace(/[\\/]+$/, '');
const IS_WIN = process.platform === 'win32';
const same = (a, b) => (IS_WIN ? a.toLowerCase() === b.toLowerCase() : a === b);
const inside = (p, dir) => same(p, dir) || (IS_WIN ? p.toLowerCase().startsWith(dir.toLowerCase() + path.sep) : p.startsWith(dir + path.sep));

// Lệnh rủi ro: làm mất dữ liệu đang có nhưng đôi khi cần (dựng lại DB dev, xoá volume) → hỏi người dùng thay vì chặn hẳn
const NEEDS_APPROVAL = [
  [/\b(artisan)\s+(migrate:fresh|migrate:reset|migrate:refresh|db:wipe)\b/i, 'xoá và dựng lại toàn bộ database (Laravel)'],
  [/\bprisma\s+(migrate\s+reset|db\s+push\b[^|;&]*--force-reset)/i, 'xoá và dựng lại toàn bộ database (Prisma)'],
  [/\b(rails|rake)\s+db:(drop|reset|schema:load)\b/i, 'xoá database (Rails)'],
  [/\bmanage\.py\s+flush\b|\bdjango-admin\s+flush\b/i, 'xoá dữ liệu database (Django)'],
  [/\b(sequelize|knex|typeorm)\b[^|;&]*\b(db:drop|schema:drop|migrate:rollback\s+--all)\b/i, 'xoá database / schema'],
  [/\bdrop\s+(database|schema|table)\b|\btruncate\s+(table\s+)?\w/i, 'lệnh SQL xoá bảng / database / dữ liệu'],
  [/\bdocker(-compose|\s+compose)\b[^|;&]*\bdown\b[^|;&]*\s(-v|--volumes)\b/i, 'xoá volume Docker (mất dữ liệu database trong container)'],
  [/\bdocker\s+volume\s+(rm|remove)\b/i, 'xoá volume Docker (mất dữ liệu)'],
];
const APPROVALS = opt('--approvals')[0] || null;
function needsApproval(cmd) {
  if (!APPROVALS) return;
  const hit = NEEDS_APPROVAL.find(([re]) => re.test(cmd));
  if (!hit) return;
  let r;
  try { r = require(path.join(__dirname, 'approvals.js'))(APPROVALS).check(cmd, hit[1]); }
  catch (e) { block(`${hit[1]} (không ghi được yêu cầu duyệt: ${e.message})`); }
  if (r.allowed) return;
  // Thông báo có dấu "Cần duyệt" để server không coi là lỗi của công cụ (không gọi Tool Doctor)
  process.stderr.write(r.denied
    ? `[AI Dev Team guard] Cần duyệt (${r.id}): người dùng đã TỪ CHỐI lệnh này (${hit[1]})${r.note ? `, ghi chú: ${r.note}` : ''}. Không chạy lại, không tìm cách khác làm việc tương đương; làm theo hướng khác an toàn hơn.\n`
    : `[AI Dev Team guard] Cần duyệt (${r.id}): ${hit[1]}. Lệnh đã được gửi người dùng duyệt. Không tìm cách khác để làm việc tương đương. Làm tiếp phần việc không cần lệnh này; nếu cả bước phụ thuộc vào nó thì ghi rõ trong tóm tắt và kết thúc bước, công cụ sẽ hỏi người dùng rồi giao lại cho bạn.\n`);
  process.exit(2);
}

function block(reason) {
  process.stderr.write(`[AI Dev Team guard] Đã chặn: ${reason}. Hãy dùng cách khác an toàn hơn, chỉ thao tác trong thư mục dự án.\n`);
  process.exit(2);
}

// ---------- lệnh Bash nguy hiểm (bất kể thư mục) ----------
const DANGER = [
  [/\bgit\s+push\b/i, 'git push (không được đẩy code lên remote)'],
  [/\bgit\s+reset\s+[^|;&]*--hard\b/i, 'git reset --hard (mất thay đổi chưa commit)'],
  [/\bgit\s+clean\s+[^|;&]*-[a-z]*f/i, 'git clean -f (xoá file chưa theo dõi)'],
  [/\bgit\s+(checkout|restore)\s+(--\s+)?\.(\s|$)/i, 'git checkout/restore . (huỷ toàn bộ thay đổi)'],
  [/\bgit\s+(branch\s+-D|filter-branch|update-ref\s+-d)\b/i, 'thao tác git xoá lịch sử/nhánh'],
  [/\bdd\s+[^|;&]*\bof=/i, 'ghi thẳng ra thiết bị bằng dd'],
  [/\breg(\.exe)?\s+(delete|add|import)\b/i, 'sửa Windows Registry'],
  [/\b(setx|bcdedit|netsh|sc(\.exe)?\s+(delete|config|stop))\b/i, 'đổi cấu hình hệ thống Windows'],
  [/\b(set-executionpolicy|disable-windowsoptionalfeature|stop-computer|restart-computer)\b/i, 'đổi cấu hình hệ thống bằng PowerShell'],
  [/\b(npm|pnpm|yarn)\s+(i|install|add|remove|uninstall|rm)\b[^|;&]*\s(-g|--global)\b|\byarn\s+global\b/i, 'cài/gỡ gói global (ảnh hưởng toàn máy)'],
  [/\b(npm|pnpm|yarn)\s+publish\b/i, 'publish package'],
  [/\bcomposer\s+global\b/i, 'cài gói composer global (ảnh hưởng toàn máy)'],
  [/\bcargo\s+(install|uninstall|publish)\b/i, 'cargo install/publish (cài công cụ ra toàn máy / đẩy crate)'],
  [/\brustup\s+(install|uninstall|default|update|toolchain|target|component|override|self)\b/i, 'đổi toolchain Rust của máy (rustup)'],
  [/\b(curl|wget|iwr|invoke-webrequest|irm|invoke-restmethod)\b[^|]*\|\s*(sh|bash|zsh|iex|invoke-expression|powershell|pwsh|python3?|node)\b/i, 'tải script từ mạng và chạy thẳng'],
  [/\bchmod\s+(-R\s+)?[0-7]*777\s+\/(\s|$)/i, 'đổi quyền toàn hệ thống'],
  [/:\(\)\s*\{\s*:\|:&\s*\};:/, 'fork bomb'],
  [/\b(docker\s+(system|volume|image)\s+prune)\b[^|;&]*(-a|--all|--volumes)/i, 'xoá toàn bộ dữ liệu Docker trên máy'],
];

// So với TÊN lệnh (từ đầu mỗi đoạn lệnh), để `grep format src/` không bị chặn nhầm
const DANGER_CMD = [
  [/^(sudo|runas|doas|su)$/i, 'chạy lệnh với quyền quản trị'],
  [/^(shutdown|reboot|poweroff|halt|stop-computer|restart-computer)$/i, 'tắt/khởi động lại máy'],
  [/^(format|diskpart|mkfs(\.\w+)?|fdisk|format-volume|clear-disk)$/i, 'định dạng ổ đĩa'],
];

// Lệnh làm mất/di chuyển file: kiểm tra đích có nằm trong thư mục được phép không
const DESTRUCTIVE = /^(rm|rmdir|unlink|del|erase|rd|mv|move|shred|truncate|remove-item|ri|move-item|mi|rename-item|ren|cp|copy|copy-item|xcopy|robocopy|tee|chmod|chown)$/i;

function splitCommands(cmd) {
  // Tách theo && || ; | và xuống dòng (đủ dùng cho kiểm tra, không phải parser shell đầy đủ)
  return cmd.split(/&&|\|\||;|\||\r?\n/).map(s => s.trim()).filter(Boolean);
}
function tokens(part) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(part))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
const expandHome = t => t.replace(/^~(?=$|[\\/])/, require('os').homedir()).replace(/^\$HOME\b|^%USERPROFILE%/i, require('os').homedir());
// /c/Users/x (Git Bash) → C:\Users\x
const fromMsys = t => (IS_WIN ? (/^\/[a-z](\/|$)/i.test(t) ? `${t[1].toUpperCase()}:\\${t.slice(3).replace(/\//g, '\\')}` : t) : t.replace(/\\/g, '/'));

function checkBash(cmd, root, allowed, protect) {
  // Kho checkpoint .aidt-git: agent chỉ được xem (diff/log/show/status), không được ghi/đổi
  if (/\.aidt-git/i.test(cmd) && !/^\s*git\s+(--git-dir[= ]\S+\s+)?(--work-tree[= ]\S+\s+)?(diff|log|show|status)\b[^|;&]*$/i.test(cmd.trim())) {
    block('chỉ được xem kho checkpoint .aidt-git (git diff/log/show/status), không được thay đổi');
  }
  for (const [re, why] of DANGER) if (why && re.test(cmd)) block(why);
  needsApproval(cmd);
  let cwd = root;
  for (const part of splitCommands(cmd)) {
    const t = tokens(part);
    if (!t.length) continue;
    let i = 0;
    while (i < t.length && /^\w+=/.test(t[i])) i++; // VAR=x cmd
    if (/^(cmd(\.exe)?)$/i.test(t[i] || '') && /^\/[ck]$/i.test(t[i + 1] || '')) i += 2;
    if (/^(powershell|pwsh)(\.exe)?$/i.test(t[i] || '')) { i++; while (i < t.length && /^-/.test(t[i])) i++; }
    const name = (t[i] || '').replace(/\.exe$/i, '');
    const rest = t.slice(i + 1);
    for (const [re, why] of DANGER_CMD) if (re.test(name)) block(why);
    if (/^(cd|pushd|set-location|sl|chdir)$/i.test(name)) {
      const dest = rest.find(x => !x.startsWith('-'));
      if (dest) cwd = path.resolve(cwd, fromMsys(expandHome(dest)));
      continue;
    }
    // Mọi lệnh: không được nhắc tới .env / data/ của công cụ
    if (protect) {
      for (const raw of rest) {
        if (!raw || raw.startsWith('-')) continue;
        const abs = norm(path.resolve(cwd, fromMsys(expandHome(raw))));
        if (inside(abs, path.join(protect, 'data')) || /^\.env(\..*)?$/i.test(path.basename(abs)) && same(path.dirname(abs), protect)) {
          block(`đụng vào .env hoặc data/ của công cụ AI Dev Team (${raw})`);
        }
      }
    }
    if (!DESTRUCTIVE.test(name)) continue;
    let targets = rest.filter(x => x && !/^-{1,2}\w|^\/[a-z]{1,2}$/i.test(x) && !/^\d+$/.test(x));
    if (/^(cp|copy|copy-item|xcopy|robocopy)$/i.test(name)) targets = targets.slice(-1); // chép: chỉ đích cần nằm trong vùng được phép
    const recursive = rest.some(x => /^-[a-z]*r|^--recursive$|^-recurse$|^\/s$/i.test(x));
    // mv/cp: chỉ đích cuối cùng và nguồn (nếu là mv) cần nằm trong vùng được phép
    for (const raw of targets) {
      if (/^[|<>]/.test(raw) || /^\$\(|`/.test(raw)) continue;
      if (/^(\/|[a-z]:\\?|~)$/i.test(raw)) block(`${name} vào thư mục gốc của ổ đĩa / thư mục người dùng`);
      const abs = norm(path.resolve(cwd, fromMsys(expandHome(raw.replace(/[*?].*$/, '') || '.'))));
      if (protect && (inside(abs, path.join(protect, 'data')) || same(abs, path.join(protect, '.env')))) block(`${name} đụng vào dữ liệu nhạy cảm của công cụ (${raw})`);
      if (!allowed.some(d => inside(abs, d))) block(`${name} ra ngoài thư mục được phép (${raw} → ${abs})`);
      if (recursive && /^(rm|rmdir|rd|del|remove-item|ri)$/i.test(name) && allowed.some(d => same(abs, d))) block(`xoá toàn bộ thư mục dự án (${raw})`);
      if (/^(rm|rmdir|rd|del|remove-item|ri|mv|move|move-item)$/i.test(name) && /(^|[\\/])\.git([\\/]|$)/.test(abs)) block(`${name} đụng vào thư mục .git`);
    }
  }
}

function checkWrite(file, allowed, protect) {
  if (!file) return;
  const abs = norm(path.resolve(fromMsys(expandHome(String(file)))));
  if (protect && (inside(abs, path.join(protect, 'data')) || same(abs, path.join(protect, '.env')))) block(`ghi vào dữ liệu nhạy cảm của công cụ (${file})`);
  if (!allowed.some(d => inside(abs, d))) block(`ghi file ra ngoài thư mục được phép (${abs})`);
  if (/(^|[\\/])\.aidt-git([\\/]|$)/.test(abs)) block('ghi vào kho checkpoint .aidt-git của công cụ');
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { input += d; });
process.stdin.on('end', () => {
  let ev;
  try { ev = JSON.parse(input || '{}'); } catch { process.exit(0); } // không đọc được → không cản trở (deny list vẫn còn)
  const root = norm(opt('--root')[0] || ev.cwd || process.cwd());
  const protect = opt('--protect')[0] ? norm(opt('--protect')[0]) : null;
  const tmp = [require('os').tmpdir(), process.env.TEMP, process.env.TMP, IS_WIN ? null : '/tmp'].filter(Boolean).map(norm);
  const allowed = [root, ...opt('--allow').map(norm), ...tmp];
  const ti = ev.tool_input || {};
  const tool = String(ev.tool_name || '');
  if (tool === 'Bash') checkBash(String(ti.command || ''), root, allowed, protect);
  else if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) checkWrite(ti.file_path || ti.notebook_path, allowed, protect);
  process.exit(0);
});
