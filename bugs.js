// Bug tracker của một tính năng: mỗi bug là một file JSON trong docs/features/<slug>/bugs/BUG-001.json.
//  - Mỗi bug một file → Backend và Frontend sửa song song không ghi đè lẫn nhau.
//  - JSON → công cụ đọc chắc chắn, không phụ thuộc định dạng markdown.
//  - bugs.md được công cụ TỰ SINH từ các file JSON để người dùng đọc (agent không sửa bugs.md).
//  - Dữ liệu cũ (chỉ có bugs.md viết tay) được chuyển sang JSON một lần, bản gốc giữ ở bugs.legacy.md.
'use strict';

const fs = require('fs');
const path = require('path');

// Vòng đời: open (mới báo) → assigned (Leader bàn giao dev) → fixing (dev đang sửa) → fixed (sửa xong, đợi test)
// → retesting (Tester đang test lại) → verified (test đạt) | reopened (chưa đạt). wontfix: Leader chấp nhận không sửa
const STATUSES = ['open', 'assigned', 'fixing', 'fixed', 'retesting', 'verified', 'reopened', 'wontfix'];
// Nhãn tiếng Việt cho giao diện
const STATUS_LABELS = { open: 'Mới báo', assigned: 'Đã bàn giao dev', fixing: 'Đang fix', fixed: 'Fix xong, đợi test',
  retesting: 'Đang test lại', verified: 'Test đạt', reopened: 'Mở lại', wontfix: 'Không sửa' };
const ASSIGNEES = ['backend', 'frontend'];
const FIELDS = ['id', 'title', 'status', 'severity', 'reporter', 'related', 'steps', 'actual', 'expected',
  'rootCause', 'reproduce', 'assignee', 'fixGuidance', 'fixNote', 'impact', 'lessonCheck', 'retest', 'history'];
const GENERATED_MARK = '<!-- AUTO-GENERATED';

// Chuẩn hoá trạng thái (chấp nhận cả tiếng Việt, hoa/thường, emoji thừa)
const STATUS_ALIASES = [
  [/won'?t ?fix|wontfix|không sửa|khong sua|rejected|duplicate|by design/i, 'wontfix'],
  [/re-?open|mở lại|mo lai/i, 'reopened'],
  [/re-?test|testing|đang test|dang test|đang kiểm thử|dang kiem thu/i, 'retesting'],
  [/verif|đã xác nhận|da xac nhan|\bđạt\b|closed|done/i, 'verified'],
  [/fixing|đang sửa|dang sua|đang fix|dang fix|in.?progress/i, 'fixing'],
  [/fix|đã sửa|da sua|resolved/i, 'fixed'],
  [/assign|đã giao|da giao|bàn giao|ban giao/i, 'assigned'],
  [/open|mở|\bmo\b|new|mới/i, 'open'],
];
function normStatus(v) {
  const s = String(v || '').trim();
  if (!s) return 'open';
  for (const [re, val] of STATUS_ALIASES) if (re.test(s)) return val;
  return s.toLowerCase();
}
function normAssignee(v) {
  const m = String(v || '').toLowerCase().match(/backend|frontend|\bbe\b|\bfe\b/);
  if (!m) return '';
  return m[0] === 'be' ? 'backend' : m[0] === 'fe' ? 'frontend' : m[0];
}
const pad = n => String(n).padStart(3, '0');

// ---------- đọc bugs.md viết tay (dữ liệu cũ), dung sai cao ----------
const MD_KEYS = {
  status: /status|trạng thái|trang thai/i, severity: /severity|mức độ|muc do/i, reporter: /reporter|người báo|nguoi bao/i,
  related: /related|liên quan|lien quan/i, steps: /steps|các bước|cac buoc|tái hiện/i, actual: /actual|thực tế|thuc te/i,
  expected: /expected|mong đợi|mong doi/i, rootCause: /root ?cause|nguyên nhân|nguyen nhan/i,
  assignee: /assignee|người sửa|nguoi sua|giao cho/i, fixGuidance: /fix guidance|hướng sửa|huong sua/i,
  fixNote: /fix note|ghi chú sửa|ghi chu sua/i, retest: /retest|kiểm thử lại|kiem thu lai/i,
};
function parseLegacyMarkdown(text) {
  const bugs = [];
  const parts = String(text).split(/^#{1,4}\s*(?=\**\s*BUG[-_ ]?\d+)/im).slice(1);
  for (const block of parts) {
    const head = block.split('\n')[0];
    const num = (head.match(/BUG[-_ ]?(\d+)/i) || [])[1];
    if (!num) continue;
    const bug = { id: `BUG-${pad(Number(num))}`, title: head.replace(/\**\s*BUG[-_ ]?\d+\s*\**\s*[:\-–]?\s*/i, '').replace(/\*+/g, '').trim() };
    for (const line of block.split('\n').slice(1)) {
      const m = line.match(/^\s*(?:[-*]\s*)?\**([^:*：]{2,30}?)\**\s*[:：]\s*\**\s*(.*)$/);
      if (!m) continue;
      const key = Object.keys(MD_KEYS).find(k => MD_KEYS[k].test(m[1]));
      if (key && bug[key] === undefined) bug[key] = m[2].replace(/\*+$/, '').trim();
    }
    bug.status = normStatus(bug.status);
    bug.assignee = normAssignee(bug.assignee);
    bugs.push(bug);
  }
  return bugs;
}

module.exports = function bugsOf(featureDir) {
  const dir = path.join(featureDir, 'bugs');
  const mdFile = path.join(featureDir, 'bugs.md');

  function migrateLegacy() {
    if (fs.existsSync(dir) || !fs.existsSync(mdFile)) return 0;
    const text = fs.readFileSync(mdFile, 'utf8');
    if (text.includes(GENERATED_MARK)) return 0;
    const bugs = parseLegacyMarkdown(text);
    fs.mkdirSync(dir, { recursive: true });
    for (const b of bugs) fs.writeFileSync(path.join(dir, `${b.id}.json`), JSON.stringify(b, null, 2) + '\n');
    fs.copyFileSync(mdFile, path.join(featureDir, 'bugs.legacy.md'));
    render();
    return bugs.length;
  }

  // Đọc toàn bộ bug + danh sách lỗi định dạng (để công cụ yêu cầu agent sửa lại)
  function read() {
    migrateLegacy();
    const bugs = [], problems = [];
    if (!fs.existsSync(dir)) return { bugs, problems };
    for (const name of fs.readdirSync(dir).filter(n => n.toLowerCase().endsWith('.json')).sort()) {
      const rel = `bugs/${name}`;
      let raw;
      try { raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8').replace(/^﻿/, '')); }
      catch (e) { problems.push(`${rel}: không phải JSON hợp lệ (${e.message})`); continue; }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { problems.push(`${rel}: phải là một object JSON`); continue; }
      const id = String(raw.id || name.replace(/\.json$/i, ''));
      if (!/^BUG-\d{3,}$/.test(id)) problems.push(`${rel}: "id" phải có dạng BUG-001`);
      else if (`${id}.json` !== name) problems.push(`${rel}: tên file phải trùng id (${id}.json)`);
      if (!String(raw.title || '').trim()) problems.push(`${rel}: thiếu "title"`);
      const status = String(raw.status || '').toLowerCase();
      if (!STATUSES.includes(status)) problems.push(`${rel}: "status" phải là một trong ${STATUSES.join(', ')} (đang là "${raw.status ?? ''}")`);
      const assignee = String(raw.assignee || '').toLowerCase();
      if (assignee && !ASSIGNEES.includes(assignee)) problems.push(`${rel}: "assignee" phải là backend hoặc frontend`);
      if (['assigned', 'fixing'].includes(status) && !assignee) problems.push(`${rel}: status "${status}" nhưng chưa có "assignee"`);
      if (raw.history !== undefined && !Array.isArray(raw.history)) problems.push(`${rel}: "history" phải là mảng [{ "at", "by", "status", "note" }]`);
      bugs.push({ ...raw, id, title: String(raw.title || '').trim(), status: STATUSES.includes(status) ? status : normStatus(raw.status), assignee: normAssignee(assignee) });
    }
    return { bugs, problems };
  }

  const list = () => read().bugs;

  // Sinh bugs.md (chỉ để đọc) từ các file JSON
  function render() {
    if (!fs.existsSync(dir)) return;
    const bugs = [];
    for (const name of fs.readdirSync(dir).filter(n => n.toLowerCase().endsWith('.json')).sort()) {
      try { bugs.push(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8').replace(/^﻿/, ''))); } catch { bugs.push({ id: name, title: '(file JSON lỗi định dạng)' }); }
    }
    const cell = v => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    const out = [
      `${GENERATED_MARK} từ thư mục bugs/*.json. Đừng sửa file này: sửa file JSON của từng bug. -->`,
      '# Bugs', '',
      `Tổng: ${bugs.length} · ` + STATUSES.map(s => `${s}: ${bugs.filter(b => String(b.status).toLowerCase() === s).length}`).join(' · '), '',
      '| ID | Tiêu đề | Status | Severity | Assignee |', '|---|---|---|---|---|',
      ...bugs.map(b => `| ${cell(b.id)} | ${cell(b.title)} | ${cell(b.status)} | ${cell(b.severity)} | ${cell(b.assignee)} |`), '',
    ];
    const LABELS = { status: 'Status', severity: 'Severity', reporter: 'Reporter', related: 'Related', steps: 'Steps', actual: 'Actual',
      expected: 'Expected', rootCause: 'Root cause', reproduce: 'Reproduce', assignee: 'Assignee', fixGuidance: 'Fix guidance', fixNote: 'Fix note', retest: 'Retest' };
    for (const b of bugs) {
      out.push(`## ${b.id}: ${b.title || ''}`);
      for (const k of Object.keys(LABELS)) {
        if (b[k] !== undefined && b[k] !== '') out.push(`- ${LABELS[k]}: ${Array.isArray(b[k]) ? b[k].join('; ') : String(b[k]).replace(/\r?\n/g, '\n  ')}`);
        if (k === 'fixNote' && b.impact && typeof b.impact === 'object') {
          const im = b.impact, arr = v => (Array.isArray(v) ? v.join('; ') : String(v ?? ''));
          out.push(`- Impact: rủi ro **${im.risk || '?'}**${im.contractChanged ? ' · **đổi api-contract**' : ''}${im.report ? ` · chi tiết: ${im.report}` : ''}`);
          if (im.changed) out.push(`  - Đã sửa: ${arr(im.changed)}`);
          if (im.affected) out.push(`  - Có thể ảnh hưởng: ${arr(im.affected)}`);
          if (im.affectedFeatures) out.push(`  - Tính năng ảnh hưởng: ${arr(im.affectedFeatures)}`);
          if (im.retestCases) out.push(`  - Cần test lại: ${arr(im.retestCases)}`);
        }
        if (k === 'fixNote' && b.lessonCheck && typeof b.lessonCheck === 'object') {
          const lc = b.lessonCheck, arr = v => (Array.isArray(v) ? v.join(', ') : String(v ?? ''));
          const act = { created: 'tạo bài học mới', updated: 'cập nhật bài học', none: 'không rút bài học' }[lc.action] || lc.action || '?';
          out.push(`- Bài học: ${act}${lc.lesson ? ` **${lc.lesson}**` : ''}${arr(lc.similar) ? ` · giống bài học: ${arr(lc.similar)} (lỗi lặp lại)` : ''}${lc.note ? ` · ${lc.note}` : ''}`);
          if (lc.sameIssueElsewhere) out.push(`  - Rà chỗ lỗi tương tự: ${String(lc.sameIssueElsewhere).replace(/\r?\n/g, ' ')}`);
        }
      }
      if (Array.isArray(b.history) && b.history.length) {
        out.push('- Lịch sử trạng thái:');
        for (const h of b.history) out.push(`  - ${h?.at || ''} · ${h?.by || '?'} → ${h?.status || '?'}${h?.note ? `: ${String(h.note).replace(/\r?\n/g, ' ')}` : ''}`);
      }
      for (const k of Object.keys(b)) if (!FIELDS.includes(k)) out.push(`- ${k}: ${typeof b[k] === 'object' ? JSON.stringify(b[k]) : b[k]}`);
      out.push('');
    }
    fs.writeFileSync(mdFile, out.join('\n'));
  }

  // Ghi lịch sử trạng thái thay agent khi agent đổi "status" mà quên thêm dòng vào "history" (sau mỗi bước).
  // only(bug) chọn bug được ghi (bước BE ‖ FE chạy song song: mỗi bước chỉ chạm bug của mình).
  function track(by, only = () => true) {
    if (!fs.existsSync(dir)) return [];
    const changed = [];
    for (const name of fs.readdirSync(dir).filter(n => /^BUG-\d{3,}\.json$/i.test(n))) {
      const file = path.join(dir, name);
      let raw;
      try { raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { continue; }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      if (raw.history !== undefined && !Array.isArray(raw.history)) continue;
      const status = String(raw.status || '').toLowerCase();
      if (!STATUSES.includes(status) || !only({ ...raw, status, assignee: normAssignee(raw.assignee) })) continue;
      const hist = raw.history || [];
      if (String(hist[hist.length - 1]?.status || '').toLowerCase() === status) continue;
      raw.history = [...hist, { at: new Date().toISOString(), by, status, note: 'công cụ ghi (agent đổi trạng thái nhưng chưa ghi history)' }];
      fs.writeFileSync(file, JSON.stringify(raw, null, 2) + '\n');
      changed.push(raw.id || name);
    }
    return changed;
  }

  return { dir, read, list, render, migrateLegacy, track };
};

module.exports.parseLegacyMarkdown = parseLegacyMarkdown;
module.exports.STATUSES = STATUSES;
module.exports.STATUS_LABELS = STATUS_LABELS;
module.exports.normStatus = normStatus;
