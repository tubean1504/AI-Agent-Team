// Lệnh rủi ro cần người dùng duyệt (guard.js hỏi, giao diện duyệt). Lưu ở <DOCS>/command-approvals.json.
//  - Guard gặp lệnh rủi ro (xoá dữ liệu DB, xoá volume Docker...) → tạo yêu cầu "pending" và chặn lệnh.
//  - Người dùng duyệt → "approved": lần chạy kế tiếp đúng lệnh đó được qua MỘT lần ("usedAt"). Từ chối → "denied".
// Không cần thư viện ngoài; ghi qua file tạm + rename để tránh hỏng khi hai agent cùng ghi.
'use strict';
const fs = require('fs');
const path = require('path');

const norm = c => String(c || '').trim().replace(/\s+/g, ' ');
const pad = n => String(n).padStart(3, '0');

module.exports = function approvalsOf(docsDir) {
  const file = path.join(docsDir, 'command-approvals.json');
  function load() {
    try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); return { requests: Array.isArray(d.requests) ? d.requests : [] }; }
    catch { return { requests: [] }; }
  }
  function save(d) {
    fs.mkdirSync(docsDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(d, null, 2) + '\n');
    fs.renameSync(tmp, file);
  }

  // Guard gọi: đã duyệt (chưa dùng) → cho qua và đánh dấu đã dùng; chưa có → tạo yêu cầu chờ duyệt
  function check(command, reason, extra = {}) {
    const d = load(), c = norm(command);
    const ok = d.requests.find(r => r.command === c && r.status === 'approved' && !r.usedAt);
    if (ok) { ok.usedAt = new Date().toISOString(); save(d); return { allowed: true, id: ok.id }; }
    const denied = [...d.requests].reverse().find(r => r.command === c && r.status === 'denied');
    let r = d.requests.find(x => x.command === c && x.status === 'pending');
    if (!r && !denied) {
      r = { id: `C-${pad(d.requests.length + 1)}`, command: c, reason, status: 'pending', requestedAt: new Date().toISOString(), ...extra };
      d.requests.push(r);
      save(d);
    }
    return { allowed: false, id: (r || denied).id, denied: Boolean(denied && !r), note: denied?.note || '' };
  }

  const list = () => load().requests;
  const pending = () => list().filter(r => r.status === 'pending');
  const since = t => list().filter(r => Date.parse(r.requestedAt) >= t);

  function decide(id, approve, by, note = '') {
    const d = load();
    const r = d.requests.find(x => x.id === id);
    if (!r) throw new Error('Không tìm thấy yêu cầu ' + id);
    if (r.status !== 'pending') throw new Error(`${id} đã được xử lý (${r.status})`);
    Object.assign(r, { status: approve ? 'approved' : 'denied', decidedBy: by || 'user', decidedAt: new Date().toISOString(), note: String(note || '').slice(0, 1000) });
    save(d);
    return r;
  }

  return { file, check, list, pending, since, decide };
};
module.exports.norm = norm;
