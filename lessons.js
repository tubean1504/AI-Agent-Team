// Bài học của dev (lessons learned) sau khi sửa bug, dùng chung cho mọi tính năng.
//  - Mỗi bài học là một file JSON trong <WORKSPACE>/docs/lessons/: BE-001.json (Backend), FE-001.json (Frontend).
//    Tiền tố riêng → Backend và Frontend ghi song song không trùng số, không đè nhau.
//  - Trước khi sửa bug: dev đối chiếu bug với bài học đã có (công cụ đưa bản tóm tắt vào prompt) và rà code tìm chỗ bị lỗi tương tự.
//  - Sau khi sửa: tạo bài học mới hoặc cập nhật bài học cũ (tăng occurrences, thêm bug vào "bugs"), ghi "lessonCheck" trong file bug.
//  - lessons.md do công cụ TỰ SINH để người dùng đọc (agent không sửa).
'use strict';

const fs = require('fs');
const path = require('path');

const OWNERS = { backend: 'BE', frontend: 'FE' };
const PREFIX_OWNER = { BE: 'backend', FE: 'frontend' };
const REQUIRED = ['title', 'pattern', 'rootCause', 'fix', 'prevention'];
const REPEAT = 2; // gặp từ 2 lần trở lên = lỗi hay lặp lại
const ACTIONS = ['created', 'updated', 'none'];
const GENERATED_MARK = '<!-- AUTO-GENERATED';
const arr = v => (Array.isArray(v) ? v.map(String).filter(Boolean) : v ? [String(v)] : []);

const GUIDE_SRC = path.join(__dirname, 'lessons-guide.md');
const GUIDE = 'HUONG-DAN.md';

// docsDir: thư mục tài liệu của đội (ngoài dự án). Không truyền → <WORKSPACE>/docs như bản cũ.
// rel = đường dẫn ghi trong thông báo/prompt cho agent (tuyệt đối khi tài liệu nằm ngoài dự án).
module.exports = function lessonsOf(workspace, docsDir = null) {
  const dir = docsDir ? path.join(docsDir, 'lessons') : path.join(workspace, 'docs', 'lessons');
  const rel = docsDir ? dir.replace(/\\/g, '/') : `docs/lessons`;
  const guide = `${rel}/${GUIDE}`;

  // Đặt/cập nhật hướng dẫn cho agent ở docs/lessons/HUONG-DAN.md (bản gốc: lessons-guide.md của công cụ)
  function ensureGuide() {
    try {
      if (!fs.existsSync(GUIDE_SRC)) return;
      const src = fs.readFileSync(GUIDE_SRC, 'utf8');
      const dst = path.join(dir, GUIDE);
      if (fs.existsSync(dst) && fs.readFileSync(dst, 'utf8') === src) return;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(dst, src);
    } catch {}
  }

  // Đọc toàn bộ bài học + danh sách lỗi định dạng (để trả lại agent sửa)
  function read() {
    const lessons = [], problems = [];
    if (!fs.existsSync(dir)) return { lessons, problems };
    for (const name of fs.readdirSync(dir).filter(n => n.toLowerCase().endsWith('.json')).sort()) {
      const f = `${rel}/${name}`;
      let raw;
      try { raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8').replace(/^﻿/, '')); }
      catch (e) { problems.push(`${f}: không phải JSON hợp lệ (${e.message})`); continue; }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { problems.push(`${f}: phải là một object JSON`); continue; }
      const id = String(raw.id || name.replace(/\.json$/i, ''));
      const m = id.match(/^(BE|FE)-\d{3,}$/);
      if (!m) problems.push(`${f}: "id" phải có dạng BE-001 (Backend) hoặc FE-001 (Frontend)`);
      else if (`${id}.json` !== name) problems.push(`${f}: tên file phải trùng id (${id}.json)`);
      const owner = m ? PREFIX_OWNER[m[1]] : String(raw.owner || '');
      if (raw.owner && m && raw.owner !== owner) problems.push(`${f}: "owner" phải là "${owner}" (theo tiền tố ${m[1]})`);
      for (const k of REQUIRED) if (!String(raw[k] || '').trim()) problems.push(`${f}: thiếu "${k}"`);
      const bugs = arr(raw.bugs);
      if (!bugs.length) problems.push(`${f}: "bugs" phải liệt kê ít nhất một bug dạng "<tính năng>/BUG-001"`);
      lessons.push({
        ...raw, id, owner,
        keywords: arr(raw.keywords), files: arr(raw.files), bugs,
        occurrences: Math.max(Number(raw.occurrences) || 0, bugs.length, 1),
      });
    }
    return { lessons, problems };
  }

  const list = () => read().lessons;
  const byOwner = owner => list().filter(l => l.owner === owner);
  const nextId = owner => {
    const p = OWNERS[owner];
    const nums = list().filter(l => l.id.startsWith(p + '-')).map(l => Number(l.id.split('-')[1]) || 0);
    return `${p}-${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(3, '0')}`;
  };

  // Tóm tắt ngắn đưa vào prompt (bản đầy đủ nằm trong file JSON). Lỗi hay lặp lại lên trước.
  function digest(owners, { onlyRepeat = false, maxChars = 6000 } = {}) {
    const ls = list().filter(l => owners.includes(l.owner) && (!onlyRepeat || l.occurrences >= REPEAT))
      .sort((a, b) => b.occurrences - a.occurrences || a.id.localeCompare(b.id));
    const lines = [];
    let size = 0, cut = 0;
    for (const l of ls) {
      const line = `- ${l.id}${l.occurrences >= REPEAT ? ` [LẶP ${l.occurrences} lần]` : ''}: ${l.title} · Dấu hiệu: ${l.pattern}` +
        (l.keywords.length ? ` · Từ khoá: ${l.keywords.join(', ')}` : '') + ` · Phòng tránh: ${l.prevention}`;
      if (size + line.length > maxChars) { cut++; continue; }
      lines.push(line.replace(/\r?\n/g, ' '));
      size += line.length;
    }
    if (cut) lines.push(`- … và ${cut} bài học khác, xem ${rel}/`);
    return { text: lines.join('\n'), count: ls.length };
  }

  // Sinh lessons.md (chỉ để đọc)
  function render() {
    if (!fs.existsSync(dir)) return;
    const ls = list().sort((a, b) => b.occurrences - a.occurrences || a.id.localeCompare(b.id));
    const cell = v => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    const out = [
      `${GENERATED_MARK} từ docs/lessons/*.json. Đừng sửa file này: sửa file JSON của từng bài học. -->`,
      '# Bài học sau khi sửa bug', '',
      `Tổng: ${ls.length} · Backend: ${ls.filter(l => l.owner === 'backend').length} · Frontend: ${ls.filter(l => l.owner === 'frontend').length} · Hay lặp lại (≥ ${REPEAT} lần): ${ls.filter(l => l.occurrences >= REPEAT).length}`, '',
      '| ID | Bài học | Số lần gặp | Bug |', '|---|---|---|---|',
      ...ls.map(l => `| ${l.id} | ${cell(l.title)} | ${l.occurrences}${l.occurrences >= REPEAT ? ' 🔁' : ''} | ${cell(l.bugs.join(', '))} |`), '',
    ];
    for (const l of ls) {
      out.push(`## ${l.id}: ${l.title}${l.occurrences >= REPEAT ? ` (🔁 lặp ${l.occurrences} lần)` : ''}`,
        `- Dấu hiệu: ${l.pattern}`, `- Nguyên nhân gốc: ${l.rootCause}`, `- Cách sửa đúng: ${l.fix}`, `- Phòng tránh: ${l.prevention}`);
      if (l.keywords.length) out.push(`- Từ khoá tìm kiếm: ${l.keywords.join(', ')}`);
      if (l.files.length) out.push(`- File/vùng code hay gặp: ${l.files.join(', ')}`);
      out.push(`- Bug: ${l.bugs.join(', ')}`, '');
    }
    fs.writeFileSync(path.join(dir, 'lessons.md'), out.join('\n'));
  }

  // Kiểm tra phần bài học của một bug đã sửa (gọi từ verify() của bước fix)
  function checkBug(bug, slug, agent) {
    const problems = [];
    const id = bug.id;
    const lc = bug.lessonCheck;
    if (!lc || typeof lc !== 'object' || Array.isArray(lc)) {
      return [`${id}: thiếu "lessonCheck" (đối chiếu bài học + rà chỗ lỗi tương tự theo ${guide})`];
    }
    const { lessons, problems: fmt } = read();
    const known = new Set(lessons.map(l => l.id));
    const similar = arr(lc.similar);
    if (!Array.isArray(lc.similar)) problems.push(`${id}: "lessonCheck.similar" phải là mảng id bài học giống bug này (không có thì để [])`);
    for (const s of similar) if (!known.has(s)) problems.push(`${id}: "lessonCheck.similar" có ${s} nhưng không có file ${rel}/${s}.json`);
    const action = String(lc.action || '');
    if (!ACTIONS.includes(action)) problems.push(`${id}: "lessonCheck.action" phải là created, updated hoặc none`);
    if (String(lc.sameIssueElsewhere || '').trim().length < 10) {
      problems.push(`${id}: "lessonCheck.sameIssueElsewhere" phải ghi kết quả rà code tìm chỗ bị lỗi tương tự (đã tìm gì, ở đâu, sửa thêm chỗ nào hoặc không còn chỗ nào)`);
    }
    if (similar.length && action === 'none') problems.push(`${id}: bug giống bài học ${similar.join(', ')} (lỗi lặp lại) nên phải "action": "updated" và cập nhật bài học đó`);
    if (action === 'none' && !String(lc.note || '').trim()) problems.push(`${id}: "action": "none" thì phải ghi lý do ở "lessonCheck.note" (vd lỗi gõ nhầm, không có gì để rút ra)`);
    if (action === 'created' || action === 'updated') {
      const lid = String(lc.lesson || '');
      const lesson = lessons.find(l => l.id === lid);
      if (!lesson) problems.push(`${id}: "lessonCheck.lesson" phải là id bài học đã ${action === 'created' ? 'tạo' : 'cập nhật'} (có file ${rel}/<id>.json)`);
      else {
        if (lesson.owner !== agent && action === 'created') problems.push(`${id}: bài học mới của ${agent} phải có tiền tố ${OWNERS[agent]}- (vd ${nextId(agent)})`);
        if (!lesson.bugs.includes(`${slug}/${id}`)) problems.push(`${id}: bài học ${lid} chưa có "${slug}/${id}" trong "bugs"`);
      }
    }
    return problems;
  }

  // Lỗi định dạng ở file bài học của agent này (hoặc file không rõ chủ) — kiểm tra một lần mỗi bước
  function formatProblems(agent) {
    return read().problems.filter(p => p.startsWith(`${rel}/${OWNERS[agent]}-`) || !(p.startsWith(`${rel}/BE-`) || p.startsWith(`${rel}/FE-`)))
      .map(p => `Bài học sai định dạng: ${p}`);
  }

  return { dir, rel, guide, ensureGuide, read, list, byOwner, nextId, digest, render, checkBug, formatProblems };
};

module.exports.REPEAT = REPEAT;
module.exports.OWNERS = OWNERS;
