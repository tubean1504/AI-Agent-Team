// Hồ sơ dự án: <WORKSPACE>/.aidt/project.json. Cho biết loại dự án để quy trình tự điều chỉnh:
// phần nào có (backend/frontend và thư mục của chúng), Tester kiểm thử kiểu gì, có bước Docker không, DB nào, skill thêm cho từng vai.
// Chưa có file → coi như "fullstack" (giống hành vi cũ); BA đề xuất file này ở lượt đầu, người dùng duyệt/sửa trên giao diện.
'use strict';
const fs = require('fs');
const path = require('path');

const TYPES = {
  fullstack: { label: 'Web fullstack (Backend + Frontend)', parts: { backend: 'backend', frontend: 'frontend' }, tester: 'web', deploy: true, db: 'mysql' },
  'api-only': { label: 'Chỉ API / backend', parts: { backend: 'backend', frontend: null }, tester: 'api', deploy: true, db: 'mysql' },
  'frontend-only': { label: 'Chỉ giao diện web', parts: { backend: null, frontend: 'frontend' }, tester: 'web', deploy: true, db: 'none' },
  bot: { label: 'Bot chat (LINE / Slack / webhook)', parts: { backend: 'backend', frontend: null }, tester: 'api', deploy: true, db: 'mysql',
    skills: { backend: ['bot-webhook'], leader: ['bot-webhook'] } },
  mobile: { label: 'App mobile (kèm API nếu có)', parts: { backend: 'backend', frontend: 'mobile' }, tester: 'mobile', deploy: false, db: 'mysql' },
  library: { label: 'Thư viện / CLI / script', parts: { backend: '.', frontend: null }, tester: 'cli', deploy: false, db: 'none' },
};
const TESTERS = { web: 'giao diện web (Playwright, 3 kích thước màn hình)', api: 'API / webhook (test HTTP tự động, không có giao diện)', mobile: 'app mobile (unit/widget test, emulator nếu máy có)', cli: 'thư viện / CLI (unit + integration test, chạy lệnh thật)' };
const AGENTS = ['ba', 'leader', 'backend', 'frontend', 'tester', 'devops'];

const fileOf = workspace => path.join(workspace, '.aidt', 'project.json');

function safeDir(v, name) {
  if (v === null || v === undefined || v === false || v === '') return null;
  const s = String(v).trim().replace(/\\/g, '/').replace(/\/+$/, '') || '.';
  if (path.isAbsolute(s) || /^[a-z]:/i.test(s) || s.split('/').includes('..')) throw new Error(`parts.${name} phải là thư mục tương đối trong dự án (vd "backend", "apps/api", "."), không dùng ".." hay đường dẫn tuyệt đối`);
  return s;
}

// Gộp mặc định của loại dự án với phần người dùng/BA ghi đè; báo lỗi nếu sai định dạng
function normalize(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('project.json phải là một object JSON');
  const type = raw.type ? String(raw.type).toLowerCase() : 'fullstack';
  if (!TYPES[type]) throw new Error(`"type" phải là một trong: ${Object.keys(TYPES).join(', ')}`);
  const base = TYPES[type];
  const parts = {};
  for (const k of ['backend', 'frontend']) parts[k] = safeDir(raw.parts && k in raw.parts ? raw.parts[k] : base.parts[k], k);
  if (!parts.backend && !parts.frontend) throw new Error('Cần ít nhất một phần: parts.backend hoặc parts.frontend');
  const tester = raw.tester ? String(raw.tester).toLowerCase() : base.tester;
  if (!TESTERS[tester]) throw new Error(`"tester" phải là một trong: ${Object.keys(TESTERS).join(', ')}`);
  const skills = {};
  for (const a of AGENTS) {
    const list = [...(base.skills?.[a] || []), ...((raw.skills && Array.isArray(raw.skills[a])) ? raw.skills[a] : [])].map(String);
    const bad = list.find(s => !/^[\w-]+$/.test(s));
    if (bad) throw new Error(`Tên skill không hợp lệ: ${bad}`);
    if (list.length) skills[a] = [...new Set(list)];
  }
  return {
    type, label: base.label, parts, tester,
    deploy: typeof raw.deploy === 'boolean' ? raw.deploy : base.deploy,
    db: String(raw.db ?? base.db).slice(0, 40),
    stack: String(raw.stack || '').slice(0, 300),
    notes: String(raw.notes || '').slice(0, 2000),
    skills,
  };
}

function read(workspace) {
  const f = fileOf(workspace);
  if (!fs.existsSync(f)) return { exists: false, profile: normalize({ type: 'fullstack' }), error: null };
  try { return { exists: true, profile: normalize(JSON.parse(fs.readFileSync(f, 'utf8'))), error: null }; }
  catch (e) { return { exists: true, profile: normalize({ type: 'fullstack' }), error: e.message }; }
}

// Chỉ lưu phần người dùng chọn (type + ghi đè), không chép lại mặc định để sau này đổi mặc định vẫn ăn theo
function write(workspace, raw) {
  const p = normalize(raw);
  const out = { type: p.type };
  for (const k of ['parts', 'tester', 'deploy', 'db', 'stack', 'notes', 'skills']) if (raw[k] !== undefined && raw[k] !== '') out[k] = raw[k];
  fs.mkdirSync(path.dirname(fileOf(workspace)), { recursive: true });
  fs.writeFileSync(fileOf(workspace), JSON.stringify(out, null, 2) + '\n');
  return p;
}

const enabledParts = p => ['backend', 'frontend'].filter(k => p.parts[k]);

function promptBlock(p, agent) {
  const part = k => (p.parts[k] ? `\`${p.parts[k]}/\`` : 'KHÔNG CÓ trong dự án này');
  const sk = p.skills[agent] || [];
  return [
    `# HỒ SƠ DỰ ÁN (.aidt/project.json)`,
    `- Loại: **${p.type}** (${p.label})${p.stack ? ` · Stack: ${p.stack}` : ''}`,
    `- Phần "backend": ${part('backend')} · Phần "frontend": ${part('frontend')}${p.type === 'mobile' && p.parts.frontend ? ' (phần "frontend" ở đây là APP MOBILE)' : ''}${p.type === 'bot' ? ' (backend là server nhận webhook của nền tảng chat)' : ''}`,
    `- Kiểm thử: ${TESTERS[p.tester]} · Docker: ${p.deploy ? `có (DB: ${p.db})` : 'không'}`,
    p.notes ? `- Ghi chú dự án: ${p.notes}` : '',
    sk.length ? `- Skill cần dùng thêm cho vai trò này: ${sk.map(s => `\`${s}\``).join(', ')} (trong .claude/skills/)` : '',
    `- Chỉ làm việc trong các thư mục trên; phần ghi "KHÔNG CÓ" thì không tạo mới trừ khi nhiệm vụ yêu cầu rõ.`,
  ].filter(Boolean).join('\n');
}

module.exports = { TYPES, TESTERS, read, write, normalize, enabledParts, promptBlock, fileOf };
