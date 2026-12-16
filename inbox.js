// Hộp việc của một tính năng: câu hỏi, đề xuất lệch thiết kế, giả định mà agent nêu ra trong lúc làm.
// Mỗi mục là một file JSON trong <DOCS>/features/<slug>/inbox/<ID>.json (giống bug: mỗi mục một file → làm song song không ghi đè).
//   - Q = câu hỏi (thường về spec), D = quyết định / đề xuất kỹ thuật (lệch thiết kế), A = giả định đang dùng
//   - ID = <Q|D|A>-<agent>-<số>, vd D-backend-001 (agent nằm trong ID nên Backend ‖ Frontend không trùng số)
//   - Agent không dừng chờ: làm tiếp theo "proposal" (đề xuất / giả định); chỉ "blocking": "stage" khi cả bước không làm được
//   - Leader trả lời mục gửi Leader, BA trả lời mục gửi BA; việc vượt thẩm quyền thì chuyển người dùng ("status": "escalated")
//   - inbox.md do công cụ TỰ SINH để người dùng đọc
'use strict';

const fs = require('fs');
const path = require('path');

const TYPES = { question: 'Q', decision: 'D', assumption: 'A' };
const TYPE_LABEL = { question: 'Câu hỏi', decision: 'Quyết định kỹ thuật', assumption: 'Giả định' };
const AGENTS = ['ba', 'leader', 'backend', 'frontend', 'tester', 'devops'];
const TO = ['ba', 'leader', 'user'];
const BLOCKING = ['none', 'partial', 'stage'];
const STATUSES = ['open', 'escalated', 'answered'];
// Lý do Leader/BA chuyển cho người dùng
const ESCALATE = { scope: 'đổi phạm vi / tiêu chí chấp nhận', infra: 'đổi hạ tầng / thêm dịch vụ', data: 'ảnh hưởng dữ liệu đang có',
  cost: 'phát sinh chi phí', security: 'bảo mật / quyền truy cập', conflict: 'trái quyết định đã duyệt', business: 'quy tắc nghiệp vụ chưa có trong yêu cầu' };
const ID_RE = /^(Q|D|A)-(ba|leader|backend|frontend|tester|devops)-(\d{3,})$/;
const GENERATED_MARK = '<!-- AUTO-GENERATED';
const pad = n => String(n).padStart(3, '0');
const str = v => (v === undefined || v === null ? '' : String(v)).trim();

module.exports = function inboxOf(featureDir) {
  const dir = path.join(featureDir, 'inbox');
  const mdFile = path.join(featureDir, 'inbox.md');
  const fileOf = id => path.join(dir, `${id}.json`);

  // Đọc toàn bộ mục + danh sách lỗi định dạng (để trả lại agent sửa)
  function read() {
    const items = [], problems = [];
    if (!fs.existsSync(dir)) return { items, problems };
    for (const name of fs.readdirSync(dir).filter(n => n.toLowerCase().endsWith('.json')).sort()) {
      const rel = `inbox/${name}`;
      let raw;
      try { raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8').replace(/^﻿/, '')); }
      catch (e) { problems.push(`${rel}: không phải JSON hợp lệ (${e.message})`); continue; }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { problems.push(`${rel}: phải là một object JSON`); continue; }
      const id = str(raw.id) || name.replace(/\.json$/i, '');
      const m = id.match(ID_RE);
      const type = str(raw.type).toLowerCase();
      const from = str(raw.from).toLowerCase();
      if (!m) problems.push(`${rel}: "id" phải có dạng Q-backend-001 / D-frontend-002 / A-ba-001`);
      else if (`${id}.json` !== name) problems.push(`${rel}: tên file phải trùng id (${id}.json)`);
      if (!TYPES[type]) problems.push(`${rel}: "type" phải là question, decision hoặc assumption`);
      else if (m && m[1] !== TYPES[type]) problems.push(`${rel}: id bắt đầu bằng ${m[1]} nhưng "type" là ${type} (Q = question, D = decision, A = assumption)`);
      if (!AGENTS.includes(from)) problems.push(`${rel}: "from" phải là một trong ${AGENTS.join(', ')}`);
      else if (m && m[2] !== from) problems.push(`${rel}: id ghi agent "${m[2]}" nhưng "from" là "${from}"`);
      if (!str(raw.title)) problems.push(`${rel}: thiếu "title"`);
      if (!str(raw.proposal)) problems.push(`${rel}: thiếu "proposal" (đề xuất của bạn / giả định đang dùng để làm tiếp)`);
      const to = type === 'assumption' ? 'user' : str(raw.to).toLowerCase() || 'leader';
      if (!TO.includes(to)) problems.push(`${rel}: "to" phải là ba, leader hoặc user`);
      const blocking = str(raw.blocking).toLowerCase() || 'none';
      if (!BLOCKING.includes(blocking)) problems.push(`${rel}: "blocking" phải là none, partial hoặc stage`);
      const status = str(raw.status).toLowerCase() || 'open';
      if (!STATUSES.includes(status)) problems.push(`${rel}: "status" phải là open, escalated hoặc answered`);
      if (status === 'answered' && !str(raw.answer?.text) && !str(raw.answer?.choice)) problems.push(`${rel}: "status": "answered" nhưng thiếu "answer.text" hoặc "answer.choice"`);
      if (status === 'escalated' && ['leader', 'ba'].includes(to) && !ESCALATE[str(raw.review?.escalateReason)]) {
        problems.push(`${rel}: chuyển người dùng thì "review.escalateReason" phải là một trong ${Object.keys(ESCALATE).join(', ')}`);
      }
      items.push({ ...raw, id, type, from, to, blocking, status: STATUSES.includes(status) ? status : 'open', title: str(raw.title) });
    }
    return { items, problems };
  }
  const list = () => read().items;
  const get = id => list().find(x => x.id === id) || null;

  function write(item) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = fileOf(item.id) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(item, null, 2) + '\n');
    fs.renameSync(tmp, fileOf(item.id));
  }

  // Mục gửi thẳng người dùng (giả định, hoặc "to": "user") → chuyển trạng thái escalated, không cần Leader/BA xem
  function autoEscalate() {
    const changed = [];
    for (const it of list()) {
      if (it.status === 'open' && it.to === 'user') { write({ ...it, status: 'escalated' }); changed.push(it.id); }
    }
    return changed;
  }

  // Người dùng (hoặc công cụ thay mặt) trả lời
  function answer(id, { by, choice, text }) {
    if (!/^[\w-]+$/.test(String(id || ''))) throw new Error('Mã mục không hợp lệ');
    const it = get(id);
    if (!it) throw new Error('Không tìm thấy mục ' + id);
    if (it.status === 'answered') throw new Error(`${id} đã được trả lời (${it.answer?.by || ''}): ${it.answer?.text || it.answer?.choice || ''}`);
    if (!str(choice) && !str(text)) throw new Error('Hãy chọn một phương án hoặc nhập câu trả lời');
    const opt = (Array.isArray(it.options) ? it.options : []).find(o => str(o.key) === str(choice));
    if (str(choice) && !opt && str(choice) !== 'proposal') throw new Error('Phương án không có trong mục này');
    const next = { ...it, status: 'answered',
      answer: { by: str(by) || 'user', choice: str(choice) || null, text: str(text) || (opt ? str(opt.text) : choice === 'proposal' ? `Đồng ý: ${str(it.proposal)}` : ''), at: new Date().toISOString() } };
    write(next);
    render();
    return next;
  }

  const forUser = () => list().filter(x => x.status === 'escalated');
  const blockingForUser = () => forUser().filter(x => x.blocking === 'stage');
  const openFor = role => list().filter(x => x.status === 'open' && x.to === role);
  const nextId = (type, agent) => {
    const p = TYPES[type];
    const nums = list().map(x => x.id.match(ID_RE)).filter(m => m && m[1] === p && m[2] === agent).map(m => Number(m[3]));
    return `${p}-${agent}-${pad((nums.length ? Math.max(...nums) : 0) + 1)}`;
  };

  // Câu trả lời đã chốt, để đưa vào prompt các bước sau (mới với agent này thì đánh dấu đã gửi)
  function answersFor(agent, max = 20) {
    const done = list().filter(x => x.status === 'answered' && x.answer);
    const fresh = done.filter(x => !(x.delivered || []).includes(agent) && (x.from === agent || x.answer.by === 'user'));
    const lines = done.slice(-max).map(x => `- ${x.id}${fresh.includes(x) ? ' (MỚI)' : ''} [${TYPE_LABEL[x.type]}, ${x.from} hỏi, ${x.answer.by} trả lời] ${x.title} → ${x.answer.text || x.answer.choice}`);
    const markDelivered = () => { for (const x of fresh) { const cur = get(x.id); if (cur) write({ ...cur, delivered: [...new Set([...(cur.delivered || []), agent])] }); } };
    return { lines, fresh, markDelivered };
  }

  // Sinh inbox.md (chỉ để đọc)
  function render() {
    const items = list();
    if (!items.length) return;
    const cell = v => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    const ST = { open: 'chờ Leader/BA', escalated: 'chờ bạn', answered: 'đã trả lời' };
    const out = [
      `${GENERATED_MARK} từ thư mục inbox/*.json. Đừng sửa file này: sửa file JSON của từng mục. -->`,
      '# Câu hỏi, quyết định, giả định', '',
      `Tổng: ${items.length} · chờ bạn: ${items.filter(x => x.status === 'escalated').length} · đã trả lời: ${items.filter(x => x.status === 'answered').length}`, '',
      '| ID | Loại | Từ → tới | Tiêu đề | Chặn | Trạng thái |', '|---|---|---|---|---|---|',
      ...items.map(x => `| ${cell(x.id)} | ${TYPE_LABEL[x.type] || x.type} | ${x.from} → ${x.to} | ${cell(x.title)} | ${x.blocking} | ${ST[x.status] || x.status} |`), '',
    ];
    for (const x of items) {
      out.push(`## ${x.id}: ${x.title}`);
      if (x.context) out.push(`- Bối cảnh: ${cell(x.context)}`);
      if (Array.isArray(x.refs) && x.refs.length) out.push(`- Liên quan: ${x.refs.join('; ')}`);
      if (Array.isArray(x.options)) for (const o of x.options) out.push(`- Phương án ${o.key}: ${cell(o.text)}${o.pros ? ` · được: ${cell(o.pros)}` : ''}${o.cons ? ` · mất: ${cell(o.cons)}` : ''}`);
      out.push(`- Đề xuất / giả định: ${cell(x.proposal)}`);
      if (x.review) out.push(`- ${x.review.by || 'Leader'} nhận định: ${cell(x.review.assessment)}${x.review.recommendation ? ` · đề xuất: ${cell(x.review.recommendation)}` : ''}${x.review.escalateReason ? ` · chuyển bạn vì: ${ESCALATE[x.review.escalateReason] || x.review.escalateReason}` : ''}`);
      if (x.answer) out.push(`- Trả lời (${x.answer.by}): ${cell(x.answer.text || x.answer.choice)}`);
      out.push('');
    }
    fs.writeFileSync(mdFile, out.join('\n'));
  }

  return { dir, read, list, get, write, autoEscalate, answer, forUser, blockingForUser, openFor, nextId, answersFor, render };
};

module.exports.TYPES = TYPES;
module.exports.TYPE_LABEL = TYPE_LABEL;
module.exports.ESCALATE = ESCALATE;
module.exports.ID_RE = ID_RE;
