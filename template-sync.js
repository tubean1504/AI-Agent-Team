// Đồng bộ bộ agent mẫu (template/) vào WORKSPACE mà không làm mất chỉnh sửa của người dùng.
// Ghi nhớ mã băm của từng file đã chép ở <WORKSPACE>/.claude/.template-manifest.json:
//   - file chưa có trong WORKSPACE                     → chép mới
//   - file trong WORKSPACE chưa bị sửa tay (hash = lần chép trước) và template đã đổi → cập nhật
//   - file đã bị người dùng sửa tay                    → GIỮ NGUYÊN, đặt bản mới ở .claude/_template-updates/ để tự so sánh
//   - lần đầu (chưa có manifest) mà file khác template:
//       file của công cụ (.claude/**, CLAUDE.md)      → sao lưu bản cũ vào .claude/_template-backup/<thời gian>/ rồi cập nhật
//       file khác (vd .gitignore)                     → giữ nguyên
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SKIP = new Set(['settings.local.json', '.template-manifest.json']);
const hash = buf => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);

function walk(dir, base = '', out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const r = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) walk(path.join(dir, e.name), r, out);
    else out.push(r);
  }
  return out;
}

module.exports = function syncTemplate(templateDir, workspace, { stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) } = {}) {
  const manifestFile = path.join(workspace, '.claude', '.template-manifest.json');
  let manifest = null;
  try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch {}
  const firstRun = !manifest;
  manifest = manifest || {};
  const report = { added: [], updated: [], kept: [], backedUp: [] };
  const ownedByTool = r => r === 'CLAUDE.md' || r.startsWith('.claude/');

  for (const r of walk(templateDir)) {
    const src = path.join(templateDir, r), dst = path.join(workspace, r);
    const tpl = fs.readFileSync(src), tplHash = hash(tpl);
    if (!fs.existsSync(dst)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, tpl);
      manifest[r] = tplHash;
      report.added.push(r);
      continue;
    }
    const curHash = hash(fs.readFileSync(dst));
    if (curHash === tplHash) { manifest[r] = tplHash; continue; }
    const untouched = manifest[r] && manifest[r] === curHash;
    if (untouched || (firstRun && ownedByTool(r))) {
      if (!untouched) {
        const bak = path.join(workspace, '.claude', '_template-backup', stamp, r);
        fs.mkdirSync(path.dirname(bak), { recursive: true });
        fs.copyFileSync(dst, bak);
        report.backedUp.push(r);
      }
      fs.writeFileSync(dst, tpl);
      manifest[r] = tplHash;
      report.updated.push(r);
    } else if (manifest[r] !== tplHash || firstRun) {
      // Người dùng đã tự sửa: không ghi đè. Để bản mới cạnh đó để họ so sánh.
      const upd = path.join(workspace, '.claude', '_template-updates', r);
      fs.mkdirSync(path.dirname(upd), { recursive: true });
      fs.writeFileSync(upd, tpl);
      report.kept.push(r);
    }
  }
  fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  return report;
};
