// AI Dev Team - local web app
// Chạy đội agent (BA, Leader, Backend, Frontend, Tester) qua Claude Code CLI,
// kèm Tool Doctor: tự điều tra và sửa lỗi của chính công cụ.
// Không cần cài thư viện: chỉ cần Node.js 18+ và Claude Code.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync, execFile } = require('child_process');

const ROOT = __dirname;
loadEnv(path.join(ROOT, '.env'));
const auth = require('./auth')({ dataDir: path.join(ROOT, 'data') });
const tokens = require('./tokens')({ dataDir: path.join(ROOT, 'data') });
const redmine = require('./redmine')({ dataDir: path.join(ROOT, 'data') }); // nhận yêu cầu từ Redmine (issue giao cho BA/Leader)
const router = require('./router');
const syncTemplate = require('./template-sync');

const PORT = Number(process.env.PORT) || 3000;
// Dự án: "Mặc định" = WORKSPACE trong .env; thêm/chọn dự án khác trên giao diện (projects.json). Đổi được khi không có việc đang chạy.
const DEFAULT_WORKSPACE = path.resolve(process.env.WORKSPACE || path.join(ROOT, 'workspace'));
const projects = require('./projects')({ file: path.join(ROOT, 'projects.json'), root: ROOT, defaultPath: DEFAULT_WORKSPACE });
const profiles = require('./profile');
// Lịch sử trò chuyện: chats/<dự án>/<người dùng>/ (ngoài thư mục dự án)
const chats = require('./chats')({ root: path.join(ROOT, 'chats') });
const uploads = require('./uploads'); // ảnh chụp màn hình / PDF đính kèm trong ô chat → <WORKSPACE>/.aidt/uploads
let WORKSPACE = path.resolve(projects.current().path);
// Tài liệu của đội (spec, thiết kế, bug, bài học, tổng quan) nằm NGOÀI dự án: project-docs/<dự án>/ (git-ignore trong công cụ)
let DOCS = path.resolve(projects.current().docs);
const CLAUDE_BIN = resolveClaudeBin();
const makePipeline = (ws, docs) => require('./pipeline')({
  workspace: ws, docsDir: docs, templateDir: path.join(ROOT, 'template'),
  // Phần mềm có trên máy: đưa vào prompt để agent chọn stack/lệnh phù hợp (capabilities.js)
  machinePrompt: () => capabilities.promptBlock(),
  // MAX_FIX_ROUNDS: số vòng tối đa trước khi tạm dừng hỏi bạn (mặc định 5; 0 = không giới hạn, chạy đến khi hết bug)
  maxRounds: /^\d+$/.test(String(process.env.MAX_FIX_ROUNDS || '').trim()) ? Number(process.env.MAX_FIX_ROUNDS) : 5,
  reopenLimit: Math.max(1, Number(process.env.REOPEN_LIMIT) || 3),
  deploy: (process.env.DOCKER_DEPLOY || 'on').toLowerCase() !== 'off',
  gate: ['strict', 'warn', 'off'].includes(String(process.env.QUALITY_GATE).toLowerCase()) ? String(process.env.QUALITY_GATE).toLowerCase() : 'strict',
  gateRetries: Math.max(0, Number(process.env.GATE_RETRIES ?? 1) || 0),
  gateTimeoutMin: Math.max(1, Number(process.env.GATE_TIMEOUT_MIN) || 10),
  // Session của một agent lớn hơn ngần này token thì bước sau mở session mới (đọc lại tài liệu) để đỡ tốn token. 0 = tắt
  contextReset: /^\d+$/.test(String(process.env.CONTEXT_RESET_TOKENS || '').trim()) ? Number(process.env.CONTEXT_RESET_TOKENS) : 120000,
  // REVIEW_GATE: tạm dừng chờ bạn duyệt sau các bước này (mặc định "ba,design"; "off" = chạy thẳng không dừng)
  reviewGate: (v => (['off', 'none', '0'].includes(v) ? [] : v.split(/[\s,]+/).filter(Boolean)))(String(process.env.REVIEW_GATE ?? 'ba,design').toLowerCase().trim()),
  // DOC_REVIEW: reviewer độc lập chấm spec/thiết kế theo review-rubric.md (warn = chỉ báo [mặc định], strict = chưa đạt thì trả lại agent, off = tắt)
  docReview: ['strict', 'warn', 'off'].includes(String(process.env.DOC_REVIEW).toLowerCase()) ? String(process.env.DOC_REVIEW).toLowerCase() : 'warn',
  reviewMinScore: Math.min(10, Math.max(1, Number(process.env.REVIEW_MIN_SCORE) || 7)),
  rubricFile: path.join(ROOT, 'review-rubric.md'),
  evalDir: path.join(ROOT, 'eval', 'cases'),
});
let pipeline = makePipeline(WORKSPACE, DOCS);
// MODEL_PRESET: chọn model theo vai khi chưa đặt MODEL_<VAI> riêng. quality (mặc định) = model mặc định của Claude Code cho mọi vai.
// Đổi preset xong nên chạy vài case trong eval/cases rồi xem `node eval.js` để chắc chất lượng không giảm.
const MODEL_PRESETS = {
  quality: {},
  balanced: { leader: 'opus', ba: 'sonnet', backend: 'sonnet', frontend: 'sonnet', tester: 'sonnet', devops: 'sonnet', assistant: 'sonnet' },
  economy: { leader: 'sonnet', ba: 'haiku', backend: 'sonnet', frontend: 'sonnet', tester: 'sonnet', devops: 'haiku', assistant: 'haiku' },
};
const MODEL_PRESET = MODEL_PRESETS[String(process.env.MODEL_PRESET || '').toLowerCase()] ? String(process.env.MODEL_PRESET).toLowerCase() : 'quality';
// Reviewer chấm tài liệu chỉ đọc và trả JSON: mặc định dùng model nhanh, rẻ
const MODEL_DEFAULTS = { reviewer: 'haiku' };
const envModelFor = agent => process.env[`MODEL_${String(agent).toUpperCase()}`] || MODEL_PRESETS[MODEL_PRESET][agent] || MODEL_DEFAULTS[agent] || '';
// Effort (--effort): EFFORT_<VAI> > EFFORT_DEFAULT; trống = mặc định của Claude Code
const envEffortFor = agent => (v => (agentModels.EFFORTS.includes(v) ? v : ''))(String(process.env[`EFFORT_${String(agent).toUpperCase()}`] || process.env.EFFORT_DEFAULT || '').toLowerCase().trim());
// Cài trong Trung tâm điều hành (/control#models, agent-models.js) được ưu tiên: công việc > agent > .env > preset
const agentModels = require('./agent-models');
const modelFor = (agent, stage) => agentModels.pick(agent, stage).model || envModelFor(agent);
const effortFor = (agent, stage) => agentModels.pick(agent, stage).effort || envEffortFor(agent);
const evaluation = require('./eval');
const ROUTER = (process.env.REQUEST_ROUTER || 'on').toLowerCase() !== 'off';
const GUARD = (process.env.AGENT_GUARD || 'on').toLowerCase() !== 'off';
const GIT_CHECKPOINT = (process.env.GIT_CHECKPOINT || 'on').toLowerCase() !== 'off';
const DOCKER_BIN = process.env.DOCKER_BIN || 'docker';
const IS_WIN = process.platform === 'win32';
const OS_LABEL = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform] || process.platform;
const START_FILE = IS_WIN ? 'start.cmd' : 'start.sh';
// Chỉ nghe trên máy này (mặc định). Máy chủ từ xa: nên dùng SSH tunnel; HOST=0.0.0.0 là mở ra mạng (tự chịu rủi ro).
const HOST = process.env.HOST || '127.0.0.1';
// Trên Linux/macOS các tiến trình con chạy trong nhóm riêng để "Dừng" tắt được cả cây (npm → node → ...)
const DETACH = !IS_WIN;
function killTree(child, signal = 'SIGTERM') {
  if (!child || child.exitCode !== null) return;
  if (IS_WIN) return execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {});
  try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch {} }
  setTimeout(() => { if (child.exitCode === null) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} } }, 5000).unref();
}
const LOGS = path.join(ROOT, 'logs');
// Trung tâm điều hành: agent đang làm gì (activity.js), phần mềm trên máy (capabilities.js), chi phí trong ngày (spend.js)
const activity = require('./activity')({ root: () => WORKSPACE });
const capabilities = require('./capabilities')({ file: path.join(LOGS, 'capabilities.json'), dockerBin: process.env.DOCKER_BIN || 'docker' });
const spend = require('./spend')({ logsDir: LOGS });
// Giới hạn: ngân sách Claude mỗi ngày cho một dự án (USD, 0 = tắt) · thời gian tối đa một lượt agent (phút) · số lượt tối đa một bước (0 = không giới hạn)
const num = (v, d) => (/^\d+(\.\d+)?$/.test(String(v ?? '').trim()) ? Number(v) : d);
const DAILY_BUDGET_USD = num(process.env.DAILY_BUDGET_USD, 0);
const STEP_TIMEOUT_MIN = num(process.env.STEP_TIMEOUT_MIN, 90);
const STEP_MAX_TURNS = num(process.env.STEP_MAX_TURNS, 0);
// Che secret trong log và luồng gửi trình duyệt (token, API key, mật khẩu trong lệnh/output). Giữ JSON hợp lệ: chỉ thay phần giá trị.
const SECRET_PATTERNS = [
  [/sk-ant-[A-Za-z0-9_-]{10,}/g, 'sk-ant-***'],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, '$1***'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, 'gh_***'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, 'github_pat_***'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, 'xox-***'],
  [/\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{10,}/g, '$1_$2_***'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, 'AIza***'],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{20,}/g, '$1***'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[^"]*?-----END [A-Z ]*PRIVATE KEY-----/g, '-----PRIVATE KEY ***-----'],
  [/(?<![A-Z0-9_])([A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|_PWD|TOKEN|_KEY|APIKEY|CREDENTIAL)[A-Z0-9_]*)(\s*[=:]\s*)(?!\*\*\*)([^\s"'\\,;]{4,})/g, '$1$2***'],
  [/(\\"(?:password|passwd|secret|token|api_?key|access_?token|client_?secret)\\"\s*:\s*\\")([^"\\]{3,})(\\")/gi, '$1***$3'],
];
const redact = line => SECRET_PATTERNS.reduce((t, [re, to]) => t.replace(re, to), line);
const BACKUPS = path.join(ROOT, 'backups');
// Lịch sử làm việc của từng agent (trang /agent): tài liệu, lịch sử thay đổi từ checkpoint, các lần làm việc từ log
const makeHistory = () => require('./history')({ workspace: WORKSPACE, docsDir: DOCS, logsDir: LOGS, pipeline, projectId: projects.current().id });
let agentHistory = makeHistory();

// Chuyển sang dự án khác: mọi chỗ dùng WORKSPACE đọc giá trị mới; tạo lại bộ điều phối + lịch sử cho thư mục mới
function useWorkspace(p) {
  WORKSPACE = path.resolve(p.path);
  DOCS = path.resolve(p.docs || projects.docsOf(p));
  pipeline = makePipeline(WORKSPACE, DOCS);
  agentHistory = makeHistory();
  console.log('  Đổi dự án → ' + WORKSPACE);
}

// Nhận một thư mục làm dự án: ghi hồ sơ theo loại đã chọn (nếu chưa có); dự án có sẵn CLAUDE.md riêng thì chép sang
// CLAUDE.project.md trước khi bộ agent mẫu đồng bộ vào (CLAUDE.md của công cụ dặn agent đọc file này)
function adoptProject(dir, type) {
  if (type && profiles.TYPES[type] && !fs.existsSync(profiles.fileOf(dir))) profiles.write(dir, { type });
  const md = path.join(dir, 'CLAUDE.md');
  const keep = path.join(dir, 'CLAUDE.project.md');
  if (fs.existsSync(md) && !fs.existsSync(keep) && !fs.existsSync(path.join(dir, '.claude', '.template-manifest.json'))
    && !fs.readFileSync(md, 'utf8').includes('Quy tắc chung của AI Dev Team')) fs.copyFileSync(md, keep);
}
// Thư mục đã có code/tài liệu của người dùng chưa (bỏ qua những thứ công cụ tự tạo) → giao diện đề nghị BA + Leader phân tích
const TOOL_MADE = new Set(['.git', '.aidt', '.aidt-git', '.claude', 'CLAUDE.md', 'CLAUDE.project.md', '.mcp.json', 'node_modules', '.DS_Store', 'Thumbs.db']);
function hasExistingCode(dir) {
  try { return fs.readdirSync(dir).some(n => !TOOL_MADE.has(n)); } catch { return false; }
}
const RESTART_CODE = 42;
const UNDER_LAUNCHER = process.env.AIDT_LAUNCHER === '1';
const AUTO_FIX = (process.env.AUTO_FIX || 'on').toLowerCase() !== 'off';
const AUTO_FIX_PER_HOUR = 3;
const IGNORE = new Set(['node_modules', '.git', '.aidt-git', 'logs', '.env', 'vendor', 'target', 'dist', 'build', '.next', 'backups']);

let current = null;          // job đang chạy (1 job tại một thời điểm, có thể gồm nhiều session song song)
let lastJob = null;          // job vừa xong (giữ luồng sự kiện để trang tải lại giữa chừng vẫn nhận nốt phần cuối)
const autoFixTimes = [];

// ---------- helpers ----------
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const i = line.indexOf('=');
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    if (!(k in process.env)) process.env[k] = v;
  }
}

function resolveClaudeBin() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const local = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return fs.existsSync(local) ? local : 'claude';
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const rel = p => path.relative(ROOT, p).replace(/\\/g, '/');
const q = s => (IS_WIN ? `"${s}"` : s); // quote tham số khi chạy qua cmd trên Windows

function copyDirNoOverwrite(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDirNoOverwrite(s, d);
    else if (!fs.existsSync(d)) fs.copyFileSync(s, d);
  }
}

function ensureWorkspace() {
  fs.mkdirSync(WORKSPACE, { recursive: true });
  // Nâng cấp từ bản cũ: CLAUDE.md cũ bắt mọi session đóng vai Leader → cất đi, dùng quy tắc chung mới
  const md = path.join(WORKSPACE, 'CLAUDE.md');
  if (fs.existsSync(md) && fs.readFileSync(md, 'utf8').includes('Vai trò: AGENT LEADER')) {
    fs.renameSync(md, path.join(WORKSPACE, `CLAUDE.old-${stamp()}.md`));
  }
  // Đồng bộ template: file chưa bị sửa tay được cập nhật, file người dùng đã sửa được giữ nguyên
  try {
    const r = syncTemplate(path.join(ROOT, 'template'), WORKSPACE, { stamp: stamp() });
    if (r.added.length || r.updated.length || r.kept.length) {
      console.log(`  [template] thêm ${r.added.length}, cập nhật ${r.updated.length}${r.backedUp.length ? ` (bản cũ ở .claude/_template-backup/)` : ''}` +
        (r.kept.length ? `, giữ bản bạn đã sửa ${r.kept.length} file (bản mới ở .claude/_template-updates/): ${r.kept.join(', ')}` : ''));
    }
  } catch (e) {
    console.log('  [template] Không đồng bộ được, chép file còn thiếu: ' + e.message);
    copyDirNoOverwrite(path.join(ROOT, 'template'), WORKSPACE);
  }
  ensureMcp();
  fs.mkdirSync(DOCS, { recursive: true });
  migrateDocs();
  excludeFromProjectGit();
}

// Bản cũ để tài liệu trong <dự án>/docs/: chuyển các phần do công cụ tạo ra thư mục tài liệu ngoài dự án (một lần).
// Chỉ chuyển đúng các mục của công cụ; tài liệu riêng của dự án trong docs/ giữ nguyên.
const TOOL_DOCS = ['features', 'overview', 'lessons', 'devops.json', 'deploy-report.md'];
function migrateDocs() {
  const old = path.join(WORKSPACE, 'docs');
  if (path.resolve(old) === path.resolve(DOCS) || !fs.existsSync(old)) return;
  for (const name of TOOL_DOCS) {
    const src = path.join(old, name), dst = path.join(DOCS, name);
    if (!fs.existsSync(src)) continue;
    if (fs.existsSync(dst)) { console.log(`  [docs] Bỏ qua ${name}: đã có ở ${DOCS} (bản trong dự án giữ nguyên, hãy tự gộp nếu cần)`); continue; }
    try {
      fs.cpSync(src, dst, { recursive: true });
      fs.rmSync(src, { recursive: true, force: true });
      console.log(`  [docs] Đã chuyển docs/${name} → ${dst}`);
    } catch (e) { console.log(`  [docs] Không chuyển được docs/${name}: ${e.message}`); }
  }
  try { if (!fs.readdirSync(old).length) fs.rmdirSync(old); } catch {}
}

// Dự án có git riêng: thêm file cấu hình agent của công cụ vào .git/info/exclude (chỉ trên máy này, không sửa .gitignore)
// để không bị commit nhầm. File dự án đã commit từ trước (vd CLAUDE.md gốc) thì git vẫn theo dõi: chỉ cảnh báo.
const AGENT_FILES = ['.claude/', '.aidt/', '.aidt-git/', 'CLAUDE.md', 'CLAUDE.project.md', '.mcp.json'];
const EXCLUDE_MARK = '# AI Dev Team: file cấu hình agent, chỉ bỏ qua trên máy này';
let gitWarnings = [];
function excludeFromProjectGit() {
  gitWarnings = [];
  const dotGit = path.join(WORKSPACE, '.git');
  if (!fs.existsSync(dotGit) || !fs.statSync(dotGit).isDirectory()) return;
  const file = path.join(dotGit, 'info', 'exclude');
  try {
    const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const have = new Set(cur.split(/\r?\n/).map(l => l.trim()));
    const add = AGENT_FILES.filter(x => !have.has(x) && !have.has('/' + x));
    if (add.length) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${cur && !cur.endsWith('\n') ? '\n' : ''}${have.has(EXCLUDE_MARK) ? '' : EXCLUDE_MARK + '\n'}${add.join('\n')}\n`);
    }
  } catch (e) { console.log('  [git] Không ghi được .git/info/exclude: ' + e.message); }
  // File đã được git theo dõi thì exclude không có tác dụng
  const r = spawnSync('git', ['ls-files', '--', ...AGENT_FILES.map(x => x.replace(/\/$/, ''))], { cwd: WORKSPACE, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (!r.error && r.status === 0) {
    const tracked = [...new Set(r.stdout.split(/\r?\n/).filter(Boolean).map(x => (x.includes('/') ? x.split('/')[0] + '/' : x)))];
    if (tracked.length) gitWarnings = tracked;
  }
}
// ---------- checkpoint: kho git RIÊNG (.aidt-git) trong WORKSPACE, không đụng git của dự án ----------
// Xem lại:  git --git-dir=.aidt-git --work-tree=. log --oneline
// Quay lại: git --git-dir=.aidt-git --work-tree=. checkout <commit> -- <file hoặc thư mục>
let gitMissing = false;
// Checkpoint cả code (kho trong dự án) lẫn tài liệu của đội (kho riêng trong thư mục tài liệu ngoài dự án), cùng nhãn
// Chạy BẤT ĐỒNG BỘ: dự án lớn (hàng chục nghìn file) lần đầu "git add" mất vài phút, spawnSync sẽ treo cả server
// (mọi trang không tải được). Các lần checkpoint xếp hàng nối tiếp để hai bước song song (BE ‖ FE) không tranh index.lock.
let ckptQueue = Promise.resolve();
function checkpoint(label) {
  const ws = WORKSPACE, docs = DOCS;
  const p = ckptQueue.then(async () => {
    const code = await checkpointRepo(label, ws, true);
    if (path.resolve(docs) !== path.resolve(path.join(ws, 'docs'))) { try { fs.mkdirSync(docs, { recursive: true }); await checkpointRepo(label, docs, false); } catch {} }
    return code;
  });
  ckptQueue = p.catch(() => null);
  return p;
}
const gitAsync = (args, opts = {}) => new Promise(resolve => {
  let stdout = '', done = false;
  const finish = r => { if (!done) { done = true; resolve(r); } };
  let child;
  try { child = spawn('git', args, { windowsHide: true, ...opts }); } catch (error) { return finish({ error, status: null, stdout: '' }); }
  const timer = setTimeout(() => { try { child.kill(); } catch {} }, 600000);
  child.stdout?.on('data', d => { stdout += d; });
  child.stderr?.on('data', () => {});
  child.on('error', error => { clearTimeout(timer); finish({ error, status: null, stdout }); });
  child.on('close', status => { clearTimeout(timer); finish({ status, stdout }); });
});
async function checkpointRepo(label, tree, isProject) {
  if (!GIT_CHECKPOINT || gitMissing) return null;
  const WORKSPACE = tree;   // (giữ tên biến cũ trong thân hàm)
  const gitDir = path.join(WORKSPACE, '.aidt-git');
  const git = (...a) => gitAsync([`--git-dir=${gitDir}`, `--work-tree=${WORKSPACE}`, ...a], { cwd: WORKSPACE });
  try {
    if (!fs.existsSync(gitDir)) {
      const r = await gitAsync(['init', '--bare', '-q', gitDir]);
      if (r.error) { gitMissing = true; console.log('  [checkpoint] Không có git, bỏ qua checkpoint. Cài Git for Windows: https://git-scm.com/download/win'); return null; }
      await git('config', 'core.bare', 'false');
      await git('config', 'core.autocrlf', 'false');
      await git('config', 'user.name', 'AI Dev Team');
      await git('config', 'user.email', 'checkpoint@ai-dev-team.local');
      fs.mkdirSync(path.join(gitDir, 'info'), { recursive: true });
      fs.writeFileSync(path.join(gitDir, 'info', 'exclude'),
        ['.aidt-git/', '.git/', 'node_modules/', 'dist/', 'build/', 'coverage/', '.next/', 'target/', 'vendor/',
         '*.db-shm', '*.db-wal', 'playwright-report/', 'test-results/', '.claude/settings.local.json', ''].join('\n'));
      // Dự án đã có git riêng: ẩn .aidt-git khỏi git đó (chỉ trên máy này, không sửa .gitignore của bạn)
      const ownExclude = path.join(WORKSPACE, '.git', 'info', 'exclude');
      if (isProject && fs.existsSync(path.join(WORKSPACE, '.git')) && !fs.statSync(path.join(WORKSPACE, '.git')).isFile()) {
        try {
          const cur = fs.existsSync(ownExclude) ? fs.readFileSync(ownExclude, 'utf8') : '';
          if (!cur.includes('.aidt-git')) { fs.mkdirSync(path.dirname(ownExclude), { recursive: true }); fs.appendFileSync(ownExclude, '\n.aidt-git/\n'); }
        } catch {}
      }
    }
    await git('add', '-A');
    if (!(await git('status', '--porcelain')).stdout.trim()) return null;
    const r = await git('commit', '-q', '--no-verify', '-m', `[aidt] ${label}`);
    return r.status === 0 ? (await git('rev-parse', '--short', 'HEAD')).stdout.trim() : null;
  } catch { return null; }
}

// Playwright MCP (Microsoft) cho Tester/Frontend: tự mở trình duyệt, xem và chụp giao diện.
// Ghi/gộp vào <WORKSPACE>/.mcp.json (không xoá cấu hình MCP khác của người dùng). Tắt bằng PLAYWRIGHT_MCP=off.
const PLAYWRIGHT_MCP = (process.env.PLAYWRIGHT_MCP || 'on').toLowerCase() !== 'off';
// PLAYWRIGHT_HEADED=on: mở cửa sổ trình duyệt thật để xem agent thao tác (máy chủ không có màn hình thì để off)
const PLAYWRIGHT_HEADED = ['on', '1', 'true', 'yes'].includes(String(process.env.PLAYWRIGHT_HEADED || 'off').toLowerCase());
function ensureMcp() {
  if (!PLAYWRIGHT_MCP) return;
  const file = path.join(WORKSPACE, '.mcp.json');
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  cfg.mcpServers = cfg.mcpServers || {};
  const args = ['-y', '@playwright/mcp@latest', ...(PLAYWRIGHT_HEADED ? [] : ['--headless']), '--isolated'];
  const want = IS_WIN ? { command: 'cmd', args: ['/c', 'npx', ...args] } : { command: 'npx', args };
  const cur = cfg.mcpServers.playwright;
  // Mục do công cụ tạo (có @playwright/mcp + --isolated) thì cập nhật theo PLAYWRIGHT_HEADED; người dùng tự cấu hình khác thì giữ nguyên
  const ours = !cur || (Array.isArray(cur.args) && cur.args.some(a => String(a).startsWith('@playwright/mcp')) && cur.args.includes('--isolated'));
  if (!ours || JSON.stringify(cur) === JSON.stringify(want)) return;
  cfg.mcpServers.playwright = want;
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
}

// "@docs/..." = thư mục tài liệu của đội (ngoài dự án); còn lại tính từ thư mục dự án
function safePath(relPath) {
  let base = WORKSPACE, r = String(relPath || '.');
  if (r === '@docs' || r.startsWith('@docs/')) { base = DOCS; r = r.slice(6) || '.'; }
  const p = path.resolve(base, r);
  if (p !== base && !p.startsWith(base + path.sep)) throw new Error('Đường dẫn không hợp lệ');
  return p;
}

function keepNewest(dir, n) {
  if (!fs.existsSync(dir)) return;
  const items = fs.readdirSync(dir).sort();
  for (const name of items.slice(0, Math.max(0, items.length - n))) {
    fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
}

// ---------- quyền cho agent (chạy tự động, không có ai bấm Approve) ----------
//  full (mặc định): được chạy mọi lệnh, trừ danh sách cấm (deny).
//  safe: chỉ các lệnh trong danh sách cho phép.
const PERMISSION_LEVEL = (process.env.AGENT_PERMISSION || 'full').toLowerCase();
const BASE_TOOLS = ['Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep', 'Task', 'TodoWrite', 'WebSearch', 'WebFetch'];
const SAFE_BASH = [
  'npm', 'npx', 'pnpm', 'yarn', 'node', 'php', 'composer', 'mvn', './mvnw', './gradlew', 'gradle', 'java', 'javac',
  'python', 'python3', 'pip', 'go', 'dotnet', 'cargo', 'rustc', 'rustfmt', 'mysql', 'psql', 'sqlite3', 'docker', 'curl',
  'ls', 'cat', 'head', 'tail', 'grep', 'find', 'wc', 'which', 'where', 'echo', 'pwd', 'cd', 'mkdir', 'cp', 'mv', 'touch',
  'sort', 'uniq', 'sed', 'awk', 'tree', 'test', 'git status', 'git diff', 'git log', 'git init', 'git add',
].map(c => `Bash(${c}:*)`);
const DENY = [
  'Read(./.env)', 'Read(./.env.*)', 'Read(**/.env)', 'Edit(./.env)', 'Write(./.env)',
  'Read(./data/**)', 'Edit(./data/**)', 'Write(./data/**)',
  'Bash(git push:*)', 'Bash(rm -rf /:*)', 'Bash(rm -rf ~:*)', 'Bash(sudo:*)',
  'Bash(shutdown:*)', 'Bash(reboot:*)', 'Bash(format:*)', 'Bash(del /s:*)', 'Bash(rd /s:*)',
];

function writePermissions(dir, { allowDirs = [], approvals = null } = {}) {
  const file = path.join(dir, '.claude', 'settings.local.json');
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const mcp = PLAYWRIGHT_MCP ? ['mcp__playwright'] : [];
  cfg.permissions = {
    allow: PERMISSION_LEVEL === 'safe' ? [...BASE_TOOLS, ...mcp, ...SAFE_BASH] : [...BASE_TOOLS, ...mcp, 'Bash'],
    deny: DENY,
  };
  // Thư mục ngoài cwd agent được đọc/ghi (vd thư mục tài liệu của đội nằm ngoài dự án)
  if (allowDirs.length) cfg.permissions.additionalDirectories = allowDirs.map(d => path.resolve(d));
  // Lớp chặn thứ hai (guard.js, hook PreToolUse): đọc nội dung lệnh thật, chặn lệnh nguy hiểm và ghi/xoá ngoài thư mục được phép.
  // Giữ nguyên các hook khác của người dùng; chỉ thay hook guard của công cụ.
  cfg.hooks = cfg.hooks || {};
  const others = (cfg.hooks.PreToolUse || []).filter(h => !JSON.stringify(h).includes('guard.js'));
  if (GUARD) {
    const qa = a => `"${String(a).replace(/\\/g, '/')}"`; // dấu / để hook chạy đúng cả qua Git Bash trên Windows
    const command = [qa(process.execPath), qa(path.join(ROOT, 'guard.js')), '--root', qa(dir), '--protect', qa(ROOT),
      ...allowDirs.flatMap(d => ['--allow', qa(d)]), ...(approvals ? ['--approvals', qa(approvals)] : [])].join(' ');
    cfg.hooks.PreToolUse = [...others, { matcher: 'Bash|Write|Edit|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command, timeout: 15 }] }];
  } else {
    cfg.hooks.PreToolUse = others;
  }
  if (!cfg.hooks.PreToolUse.length) delete cfg.hooks.PreToolUse;
  if (!Object.keys(cfg.hooks).length) delete cfg.hooks;
  // Chạy tự động nên không có ai bấm "trust" MCP của dự án → bật sẵn các MCP server trong .mcp.json
  if (PLAYWRIGHT_MCP) cfg.enableAllProjectMcpServers = true;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
}

// ---------- phát hiện lỗi công cụ ----------
// Chỉ bắt lỗi của công cụ / môi trường, không bắt lỗi nghiệp vụ của sản phẩm (vd test 401 của app).
const TOOL_ERR = /requires approval|permission to use|haven't granted|not allowed|was blocked|denied by|command not found|is not recognized as an internal|ENOENT|EACCES|spawn /i;
const STDERR_NOISE = /^(\(node:\d+\) )?(warning|deprecationwarning|experimentalwarning)/i;

function toText(content) {
  if (Array.isArray(content)) return content.map(x => x.text || '').join(' ');
  return String(content || '');
}

function collectErrors(obj, errors, agent = '') {
  const tag = agent ? `[${agent}] ` : '';
  if (obj.type === 'user') {
    for (const c of obj.message?.content || []) {
      if (c.type === 'tool_result' && c.is_error) {
        const t = toText(c.content);
        // Lệnh rủi ro đang chờ người dùng duyệt: không phải lỗi công cụ (không gọi Tool Doctor)
        if (TOOL_ERR.test(t) && !t.includes('[AI Dev Team guard] Cần duyệt')) errors.push(tag + 'Công cụ bị lỗi: ' + t.slice(0, 400));
      }
    }
  } else if (obj.type === 'result') {
    if (obj.is_error || (obj.subtype && obj.subtype !== 'success')) {
      errors.push(`${tag}Kết thúc lỗi (${obj.subtype || 'error'}): ${String(obj.result || '').slice(0, 300)}`);
    }
    if (Array.isArray(obj.permission_denials) && obj.permission_denials.length) {
      const names = obj.permission_denials.map(d => d.tool_name + (d.tool_input?.command ? `: ${d.tool_input.command}` : ''));
      errors.push(tag + 'Bị từ chối quyền: ' + names.slice(0, 5).join(' | '));
    }
  }
}

// ---------- chạy job: một hoặc nhiều session Claude, stream NDJSON về trình duyệt ----------
// Mỗi agent (BA, Leader, Backend, Frontend, Tester, Doctor) là một tiến trình `claude -p` riêng,
// có session riêng (resume bằng --resume <session_id>).
function startJob(res, { kind, user, run, onFinish, afterEnd, overBudget = false }) {
  fs.mkdirSync(LOGS, { recursive: true });
  keepNewest(LOGS, 60);
  const logFile = path.join(LOGS, `${kind}-${stamp()}.ndjson`);
  const log = fs.createWriteStream(logFile);
  const project = projects.current().id;
  log.write(JSON.stringify({ type: 'meta', kind, user: user?.username || null, project, at: new Date().toISOString() }) + '\n');

  // subs: các trang trình duyệt "nối lại" vào job (tải lại trang, mở tab khác) qua /api/job/attach
  const job = { id: `${stamp()}-${Math.random().toString(36).slice(2, 8)}`, kind, user: user?.username || null,
    startedAt: Date.now(), children: new Set(), stopped: false, ended: false, errors: [], lines: [], subs: new Set(), project, overBudget };
  activity.track({ type: 'meta', kind, project });
  current = job;

  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  const send = obj => {
    if (job.ended) return;   // job đã bị buộc kết thúc (Dừng khi bị treo): bỏ qua phần chạy muộn
    const line = redact(JSON.stringify(obj)) + '\n';
    try { activity.track(JSON.parse(line)); } catch {}
    log.write(line);
    if (job.lines.length < 20000) job.lines.push(line);
    try { res.write(line); } catch {}
    for (const s of job.subs) { try { s.write(line); } catch {} }
  };
  // Kết thúc job (một lần): báo done, giải phóng "current", đóng mọi luồng
  job.finish = () => {
    if (job.ended) return;
    send({ type: 'done', stopped: job.stopped });
    job.ended = true;
    if (current === job) current = null;
    lastJob = job;
    log.end();
    try { res.end(); } catch {}
    for (const s of job.subs) { try { s.end(); } catch {} }
    job.subs.clear();
  };
  job.send = send;
  send({ type: 'job', id: job.id, kind });

  // Chạy một lượt `claude -p` với một token cụ thể
  const runOnce = ({ agent, prompt, sessionId, cwd, extraArgs, stage }, tok) => new Promise(resolve => {
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits'];
    if (sessionId && /^[\w-]+$/.test(sessionId)) args.push('--resume', sessionId);
    const model = modelFor(agent, stage);
    if (model && /^[\w.\-[\]]+$/.test(model)) args.push('--model', model);
    const effort = effortFor(agent, stage);
    if (effort) args.push('--effort', effort);
    args.push(...extraArgs);
    if (STEP_MAX_TURNS > 0 && cwd === WORKSPACE && !extraArgs.includes('--max-turns')) args.push('--max-turns', String(STEP_MAX_TURNS));

    const errs = [];
    let authReason = null;
    let child;
    try {
      child = spawn(q(CLAUDE_BIN), args, { cwd, env: tokens.envFor(tok), shell: IS_WIN, windowsHide: true, detached: DETACH });
    } catch (e) {
      errs.push(`[${agent}] Không chạy được Claude Code: ${e.message}`);
      return resolve({ ok: false, sessionId, errs });
    }
    job.children.add(child);
    // Một lượt agent chạy quá STEP_TIMEOUT_MIN phút (treo, lặp vô hạn): dừng để không đốt token
    let overtime = false;
    const stepTimer = STEP_TIMEOUT_MIN > 0 ? setTimeout(() => { overtime = true; errs.push(`[${agent}] Chạy quá ${STEP_TIMEOUT_MIN} phút cho một lượt nên đã dừng (STEP_TIMEOUT_MIN)`); send({ type: 'note', agent, tone: 'error', text: `⏱ ${agent} chạy quá ${STEP_TIMEOUT_MIN} phút cho một lượt nên đã dừng.` }); killTree(child); }, STEP_TIMEOUT_MIN * 60000) : null;

    let buf = '', sid = sessionId || null, resultOk = false, ctxTokens = 0, turns = 0, modelUsed = null, resultText = '';
    const handleLine = line => {
      if (!line.trim()) return;
      let obj;
      try { obj = JSON.parse(line); } catch { obj = { type: 'log', text: line }; }
      obj.agent = agent;
      if (obj.session_id) sid = obj.session_id;
      // Kích thước ngữ cảnh hiện tại của session = token đầu vào của lượt gần nhất (dùng để quyết định mở session mới)
      if (obj.type === 'assistant' && obj.message?.usage) {
        const u = obj.message.usage;
        const c = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        if (c) ctxTokens = c;
      }
      if (obj.type === 'system' && obj.model) modelUsed = obj.model;
      if (obj.type === 'result') { turns = obj.num_turns || 0; resultText = String(obj.result || ''); }
      if (obj.type === 'result') {
        resultOk = !obj.is_error && (!obj.subtype || obj.subtype === 'success');
        if (!resultOk && tokens.AUTH_ERR.test(String(obj.result || ''))) authReason = String(obj.result).slice(0, 200);
      }
      collectErrors(obj, errs, agent);
      send(obj);
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); handleLine(line); }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', t => {
      const s = t.trim();
      if (s && tokens.AUTH_ERR.test(s)) authReason = authReason || s.slice(0, 200);
      if (s && !STDERR_NOISE.test(s)) errs.push(`[${agent}] stderr: ${s.slice(0, 400)}`);
      send({ type: 'stderr', agent, text: t });
    });
    child.on('error', err => errs.push(`[${agent}] Không chạy được Claude Code (${CLAUDE_BIN}): ${err.message}`));
    child.on('close', code => {
      if (stepTimer) clearTimeout(stepTimer);
      if (buf.trim()) handleLine(buf);
      job.children.delete(child);
      if (code !== 0 && code !== null && !job.stopped) errs.push(`[${agent}] Claude Code thoát với mã ${code}`);
      const ok = code === 0 && resultOk && !job.stopped;
      if (ok) authReason = null;
      resolve({ ok: ok && !overtime, code, sessionId: sid, stopped: job.stopped, errs, authReason, ctxTokens, turns, model: modelUsed, resultText, overtime });
    });
    child.stdin.end(prompt);
  });

  // Chạy agent; nếu token hỏng thì đánh dấu, tự chuyển sang token kế tiếp và chạy lại (giữ nguyên session)
  const runAgent = async ({ agent, prompt, sessionId, cwd = WORKSPACE, extraArgs = [], stage = '' }) => {
    if (job.stopped) return { ok: false, stopped: true, sessionId };
    // Ngân sách trong ngày của dự án (DAILY_BUDGET_USD): hết thì không chạy tiếp, quy trình tạm dừng chờ bạn
    if (DAILY_BUDGET_USD > 0 && kind === 'run' && !job.overBudget) {
      const spent = spend.today(job.project).total;
      if (spent >= DAILY_BUDGET_USD) {
        send({ type: 'note', agent, tone: 'error', text: `💰 Đã dùng $${spent.toFixed(2)} / ngân sách $${DAILY_BUDGET_USD} hôm nay của dự án. Tạm dừng, không chạy thêm.` });
        return { ok: false, sessionId, budget: { spent, limit: DAILY_BUDGET_USD } };
      }
    }
    // Đội agent (cwd = dự án) được làm việc trong thư mục tài liệu ngoài dự án
    if (cwd === WORKSPACE && !extraArgs.includes('--add-dir')) extraArgs = [...extraArgs, '--add-dir', q(DOCS)];
    for (let attempt = 0; attempt < 10; attempt++) {
      const tok = tokens.current();
      if (!tok) {
        send({ type: 'token_exhausted', agent });
        return { ok: false, sessionId, noToken: true };
      }
      const r = await runOnce({ agent, prompt, sessionId, cwd, extraArgs, stage }, tok);
      if (r.ok) { tokens.markOk(tok.id); return r; }
      if (r.authReason && !r.stopped) {
        const next = tokens.markFailed(tok.id, r.authReason);
        send({ type: 'token_switch', agent, from: tok.label, to: next?.label || null, reason: r.authReason });
        if (next) continue; // chạy lại bước này bằng token mới
        send({ type: 'token_exhausted', agent });
        return { ok: false, sessionId, noToken: true };
      }
      job.errors.push(...r.errs);
      return r;
    }
    return { ok: false, sessionId };
  };

  // Chạy một lệnh thường (docker...) và stream từng dòng output về giao diện
  const runCmd = (cmd, args, { agent = 'devops', cwd = WORKSPACE } = {}) => new Promise(resolve => {
    if (job.stopped) return resolve({ code: null, stopped: true });
    let child;
    try { child = spawn(cmd, args, { cwd, env: process.env, windowsHide: true, detached: DETACH }); }
    catch (e) { send({ type: 'docker_log', agent, text: e.message, error: true }); return resolve({ code: -1 }); }
    job.children.add(child);
    const onData = d => { for (const line of String(d).split(/\r?\n/)) if (line.trim()) send({ type: 'docker_log', agent, text: line.slice(0, 500) }); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', e => send({ type: 'docker_log', agent, error: true,
      text: e.code === 'ENOENT' ? 'Không tìm thấy lệnh docker. Hãy cài Docker Desktop: https://www.docker.com/products/docker-desktop/' : e.message }));
    child.on('close', code => { job.children.delete(child); resolve({ code, stopped: job.stopped }); });
  });

  // Chạy lệnh kiểm tra (quality gate: npm test, npm run build...) và gom output; Dừng sẽ huỷ được
  const exec = (command, { cwd = WORKSPACE, timeoutMs = 600000, env = {} } = {}) => new Promise(resolve => {
    if (job.stopped) return resolve({ code: null, stopped: true, out: '' });
    let child, out = '', timedOut = false;
    try { child = spawn(command, { cwd, env: { ...process.env, ...env }, shell: true, windowsHide: true, detached: DETACH }); }
    catch (e) { return resolve({ code: -1, out: e.message }); }
    job.children.add(child);
    const add = d => { out += d; if (out.length > 200000) out = out.slice(-100000); };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.on('error', e => { out += `\n${e.message}`; });
    child.on('close', code => { clearTimeout(timer); job.children.delete(child); resolve({ code: timedOut ? -1 : code, out, timedOut, stopped: job.stopped }); });
  });
  const ckpt = async label => {
    // Lần đầu với dự án lớn: chụp toàn bộ dự án có thể mất vài phút (chạy nền, giao diện vẫn dùng được)
    if (GIT_CHECKPOINT && !gitMissing && !fs.existsSync(path.join(WORKSPACE, '.aidt-git'))) send({ type: 'note', agent: 'leader', text: '💾 Đang tạo bản lưu (checkpoint) đầu tiên của dự án để có thể hoàn tác. Dự án lớn có thể mất vài phút, chỉ làm một lần.' });
    const id = await checkpoint(label);
    if (id) send({ type: 'checkpoint', id, label });
    return id;
  };

  const ctx = { send, runAgent, runCmd, exec, checkpoint: ckpt, user, stopped: () => job.stopped };
  (async () => {
    try {
      await run(ctx);
    } catch (e) {
      job.errors.push('Lỗi công cụ: ' + e.message);
      send({ type: 'stderr', text: String(e.stack || e) });
    }
    try {
      for (const extra of (onFinish ? onFinish(job) : []) || []) send(extra);
    } catch (e) { send({ type: 'stderr', text: String(e.stack || e) }); }
    // Gợi ý tối ưu (không tốn token): phân tích nhanh lượt vừa chạy, có lãng phí mức cao thì gợi ý cho Tool Doctor tối ưu
    if (kind === 'run' && !job.stopped) {
      try {
        const f = usage.findings([usage.analyzeText(job.lines.join(''), rel(logFile))]).filter(x => x.level === 'high');
        if (f.length) send({ type: 'usage_hint', findings: f.slice(0, 3).map(x => `${x.area}: ${x.what}`) });
      } catch {}
    }
    const uniq = [...new Set(job.errors)];
    if (uniq.length && kind === 'run' && !job.stopped) {
      send({ type: 'tool_error', errors: uniq.slice(0, 10), log: rel(logFile), autoFix: AUTO_FIX });
    }
    if (job.ended) return;   // đã bị buộc kết thúc khi Dừng
    job.finish();
    if (afterEnd) afterEnd();
  })();
}

function stopJob(job) {
  if (!job || job.ended) return;
  job.stopped = true;
  for (const child of job.children) killTree(child);
  // Bị treo (tiến trình không thoát, bước chờ mãi): sau 10 giây buộc kết thúc để giao diện và lần chạy sau không bị kẹt
  setTimeout(() => {
    if (job.ended) return;
    for (const child of job.children) killTree(child, 'SIGKILL');
    job.send({ type: 'stderr', text: '⏹ Việc không tự dừng sau 10 giây nên đã buộc kết thúc.' });
    job.finish();
  }, 10000).unref();
}

// Trang tải lại / tab khác: phát lại luồng sự kiện của job (từ dòng `from`) rồi nhận tiếp dòng mới đến khi xong
function attachJob(req, res, url) {
  const id = String(url.searchParams.get('id') || '');
  const job = current || (lastJob && lastJob.id === id ? lastJob : null);
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  if (!job) return res.end(JSON.stringify({ type: 'done', none: true, attachHeader: true }) + '\n');
  let from = job.id === id ? Math.max(0, Number(url.searchParams.get('from')) || 0) : 0;
  if (from > job.lines.length) from = 0;
  res.write(JSON.stringify({ type: 'job', id: job.id, kind: job.kind, attachHeader: true, from, running: !job.ended,
    user: job.user, startedAt: job.startedAt }) + '\n');
  for (const line of job.lines.slice(from)) res.write(line);
  if (job.ended) return res.end();
  job.subs.add(res);
  req.on('close', () => job.subs.delete(res));
}

// ---------- đội agent ----------
function runTeam(res, body, user) {
  // onboard = nhận dự án có sẵn: Leader đọc cấu trúc code, BA viết spec tổng quan (docs/overview/)
  let mode = ['feature', 'resume', 'docker', 'onboard'].includes(body.mode) ? body.mode : 'chat';
  let message = String(body.message || '').trim();
  // Phân loại trước khi chạy cả đội: câu hỏi / việc vận hành / sửa nhỏ → Trợ lý, đỡ tốn 8 bước quy trình.
  // "/team ..." hoặc body.force = ép chạy cả đội.
  // Báo lỗi / fix bug (ở cả hai chế độ) → luồng sửa lỗi của đội (mode "bugfix") để không lọt bug.
  // "/nhanh ..." hoặc body.assistant = chỉ để Trợ lý làm.
  let routed = null, lite = false;
  if (mode === 'feature' || mode === 'chat') {
    const c = body.assistant ? { kind: 'small', forcedAssistant: true } : router.classify(message);
    message = router.stripForce(message) || message;
    // "/gon ..." = luồng gọn (brief.md thay spec + thiết kế, Tester chỉ test main case, bỏ Docker)
    if (c.flow === 'lite') lite = true;
    if (c.forced || body.force) mode = 'feature';
    else if (c.forcedAssistant) mode = 'chat';
    else if (ROUTER && c.kind === 'bug') { mode = 'bugfix'; routed = { ...c, message }; }
    else if (mode === 'feature' && ROUTER && c.kind !== 'feature') { mode = 'chat'; routed = { ...c, message }; }
  }
  // Ảnh/PDF đính kèm (đã tải lên qua /api/uploads): thêm danh sách đường dẫn vào cuối yêu cầu để agent mở bằng Read
  const att = ['feature', 'chat', 'bugfix'].includes(mode) ? uploads.promptBlock(WORKSPACE, body.attachments) : { files: [], text: '' };
  if (!message && att.files.length) message = 'Xem tệp đính kèm.';
  if (!['resume', 'docker', 'onboard'].includes(mode) && !message) return json(res, 400, { error: 'Bạn chưa nhập yêu cầu.' });
  message += att.text;
  if (current) return json(res, 409, { error: 'Đang có việc chạy. Hãy đợi xong hoặc bấm Dừng.' });
  if (!tokens.hasAny()) {
    return json(res, 400, { error: 'Không còn Claude token dùng được. Super Admin hãy vào menu 🔑 Claude token để thêm hoặc bật lại token.' });
  }
  ensureWorkspace();
  // approvals: lệnh rủi ro (xoá dữ liệu DB, volume Docker) chờ người dùng duyệt thay vì chặn hẳn (approvals.js)
  writePermissions(WORKSPACE, { allowDirs: [DOCS], approvals: DOCS });

  if (mode === 'feature' || mode === 'resume' || mode === 'bugfix' || mode === 'onboard') {
    let st, overBudget = false;
    if (mode === 'resume') {
      st = pipeline.load(body.slug);
      if (!st) return json(res, 404, { error: 'Không tìm thấy quy trình để tiếp tục.' });
      if (st.status === 'done') return json(res, 400, { error: 'Quy trình này đã hoàn thành.' });
      st.resumed = true;
      // Tạm dừng vì hết ngân sách: bấm Tiếp tục = đồng ý chạy vượt ngân sách cho lượt này
      if (st.pausedFor === 'budget') { overBudget = true; st.pausedFor = null; }
      // Đang chờ duyệt: có góp ý → làm lại bước đó theo góp ý; không có → coi như duyệt
      if (st.awaitingReview && String(body.revise || '').trim()) st.reviseNote = String(body.revise).trim().slice(0, 4000);
    } else {
      st = mode === 'onboard'
        ? pipeline.create(`Phân tích dự án có sẵn: đọc cấu trúc code và viết spec tổng quan (${pipeline.OVERVIEW_FILES.structure}, ${pipeline.OVERVIEW_FILES.spec})${message ? `\nGhi chú của người dùng: ${message}` : ''}`, user, 'onboard')
        : pipeline.create(message, user, mode === 'bugfix' ? 'bugfix' : lite ? 'lite' : 'feature');
    }
    return startJob(res, { kind: 'run', user, overBudget, run: async ctx => {
      if (routed) ctx.send({ type: 'routed', kind: routed.kind, reason: routed.reason, message: routed.message });
      await pipeline.execute(ctx, st);
      await redmineReport(ctx, st.slug);
    } });
  }

  if (mode === 'docker') {
    return startJob(res, { kind: 'run', user, run: ctx => pipeline.runDevops(ctx, message) });
  }

  // Hỏi nhanh: một session trợ lý riêng (giữ ngữ cảnh qua sessionId phía trình duyệt)
  startJob(res, {
    kind: 'run', user,
    run: async ctx => {
      if (routed) ctx.send({ type: 'routed', kind: routed.kind, reason: routed.reason, message: routed.message });
      await ctx.checkpoint(`trước Trợ lý: ${message.slice(0, 60)}`);
      // Tài liệu của đội nằm ngoài dự án: nhắc Trợ lý ở tin nhắn đầu của mỗi session
      const docsNote = body.sessionId ? '' : `(Ghi chú của công cụ: tài liệu của đội — spec, thiết kế, bug, test, bài học, tổng quan — nằm NGOÀI dự án ở \`${DOCS.replace(/\\/g, '/')}/\`; "docs/features", "docs/lessons", "docs/overview" trong CLAUDE.md nghĩa là thư mục đó. Không tạo các thư mục này trong dự án.)\n\n`;
      const r = await ctx.runAgent({ agent: 'assistant', prompt: docsNote + message, sessionId: body.sessionId });
      if (r.sessionId) ctx.send({ type: 'chat_session', sessionId: r.sessionId });
    },
  });
}

// ---------- Redmine: nhận issue giao cho BA (luồng đầy đủ) / Leader (luồng gọn); bug → luồng sửa lỗi ----------
// "/redmine 123 124, #125 [ba|leader] [ghi chú]" trong ô chat = nhận các ticket đó thành một yêu cầu
const REDMINE_CMD = /^\s*\/?redmine((?:[\s,;]+#?\d+)+)(?:\s+(ba|leader)\b)?\s*([\s\S]*)$/i;
const MAX_TICKETS = 10;
const isBugText = t => router.classify(t).kind === 'bug';
async function runRedmine(res, body, user) {
  if (current) return json(res, 409, { error: 'Đang có việc chạy. Hãy đợi xong hoặc bấm Dừng.' });
  if (!tokens.hasAny()) return json(res, 400, { error: 'Không còn Claude token dùng được. Super Admin hãy vào menu 🔑 Claude token để thêm hoặc bật lại token.' });
  const pid = projects.current().id;
  const ids = redmine.parseIds(body.issues ?? body.issue);
  if (!ids.length) return json(res, 400, { error: 'Chưa có số ticket Redmine (vd. 123).' });
  if (ids.length > MAX_TICKETS) return json(res, 400, { error: `Tối đa ${MAX_TICKETS} ticket cho một lần nhận.` });
  if (!redmine.configured(pid)) return json(res, 400, { error: 'Dự án này chưa cấu hình Redmine. Super Admin vào Trung tâm điều hành → 📋 Nhận việc từ Redmine để cấu hình.' });
  const note = String(body.message || '').trim().slice(0, 4000);
  let issues = [], files = [];
  try {
    ensureWorkspace();
    for (const id of ids) {
      try { issues.push(await redmine.getIssue(pid, id)); } catch (e) { throw new Error(`Ticket #${id}: ${e.message}`); }
    }
    for (const i of issues) files.push(...await redmine.fetchAttachments(pid, i, f => uploads.save(WORKSPACE, f), Math.max(0, 8 - files.length)));
  } catch (e) { return json(res, 400, { error: e.message }); }
  if (current) return json(res, 409, { error: 'Đang có việc chạy. Hãy đợi xong hoặc bấm Dừng.' });
  // Vai: ghi rõ (nút / "/redmine 123 leader") > người được giao trên Redmine > BA
  const role = ['ba', 'leader'].includes(body.role) ? body.role : issues.map(i => redmine.roleOf(pid, i)).find(Boolean) || 'ba';
  // Ghi chú người dùng mô tả lỗi, hoặc mọi ticket là bug (tracker Bug hay tiêu đề báo lỗi) → luồng sửa lỗi
  const flow = note && isBugText(note) ? 'bugfix' : redmine.flowOf(issues, role, isBugText);
  writePermissions(WORKSPACE, { allowDirs: [DOCS], approvals: DOCS });
  const userFiles = (Array.isArray(body.attachments) ? body.attachments : []).filter(f => uploads.resolve(WORKSPACE, f));
  const st = pipeline.create(redmine.taskText(pid, issues, note) + uploads.promptBlock(WORKSPACE, [...userFiles, ...files]).text, user, flow);
  st.redmine = { project: pid, issues: issues.map(i => i.id), url: redmine.issueUrl(pid, issues[0].id), role };
  pipeline.save(st);
  const tag = issues.map(i => '#' + i.id).join(', ');
  return startJob(res, { kind: 'run', user, run: async ctx => {
    ctx.send({ type: 'note', agent: role, text: `📋 Nhận ticket Redmine ${tag}: ${issues.map(i => `#${i.id} ${i.subject}${redmine.isBug(i, isBugText) ? ' (bug)' : ''}`).join(' · ')} → ${flow === 'bugfix' ? 'luồng sửa lỗi' : flow === 'lite' ? 'luồng gọn (Leader viết brief)' : 'luồng đầy đủ (BA viết spec)'}` });
    for (const i of issues) {
      try { await redmine.addNote(pid, i.id, `AI Dev Team (${role === 'leader' ? 'Leader' : 'BA'}) đã nhận yêu cầu${issues.length > 1 ? ` (cùng ${tag})` : ''}, đang xử lý. Mã quy trình: ${st.slug}`, redmine.statusOf(pid, 'progress')); }
      catch (e) { ctx.send({ type: 'note', agent: role, tone: 'error', text: `Không ghi được ghi chú lên Redmine #${i.id}: ${e.message}` }); }
    }
    await pipeline.execute(ctx, st);
    await redmineReport(ctx, st.slug);
  } });
}
const redmineIds = r => (r ? [].concat(r.issues || r.issue || []) : []);
// Quy trình nhận từ Redmine đã xong: gửi tóm tắt (summary.md) lên từng ticket, mỗi ticket một lần
async function redmineReport(ctx, slug) {
  const st = pipeline.load(slug);
  if (!st?.redmine || st.status !== 'done') return;
  const done = st.redmine.reported || {};
  const todo = redmineIds(st.redmine).filter(id => !done[id]);
  if (!todo.length) return;
  let sum = '';
  try { sum = fs.readFileSync(path.join(DOCS, 'features', slug, 'summary.md'), 'utf8'); } catch {}
  for (const id of todo) {
    try {
      await redmine.addNote(st.redmine.project, id, `AI Dev Team đã hoàn thành yêu cầu (quy trình ${slug}).\n\n${redact(sum).slice(0, 20000) || '(không có summary.md)'}`, redmine.statusOf(st.redmine.project, 'done'));
      done[id] = new Date().toISOString();
      ctx.send({ type: 'note', agent: 'leader', text: `📋 Đã gửi kết quả lên Redmine #${id}` });
    } catch (e) { ctx.send({ type: 'note', agent: 'leader', tone: 'error', text: `Không gửi được kết quả lên Redmine #${id}: ${e.message}` }); }
  }
  st.redmine.reported = done;
  pipeline.save(st);
}

// ---------- Trung tâm điều hành (public/control.html) ----------
const TEAM = ['ba', 'leader', 'backend', 'frontend', 'tester', 'devops'];
// Hộp việc của các tính năng gần đây (mới nhất trước)
function inboxAll(limit = 15) {
  const items = [];
  for (const f of pipeline.list().filter(x => x.status !== 'legacy').slice(0, limit)) {
    const v = pipeline.inboxView(f.slug);
    if (v) for (const it of v.items) items.push({ ...it, slug: f.slug, feature: String(f.task || '').split('\n')[0].slice(0, 120) });
  }
  return { items, commands: pipeline.approvals.list().slice(-50).reverse() };
}
function stageView(st) {
  const order = pipeline.FLOWS[st.flow] || pipeline.STAGES;
  const done = k => Object.keys(st.completed || {}).some(x => x.startsWith(k + ':'));
  const idx = order.indexOf(st.stage);
  return order.map((k, i) => ({ key: k,
    state: st.status === 'done' ? 'done' : k === st.stage ? ({ running: 'run', waiting: 'wait', review: 'wait' }[st.status] || st.status) : (idx >= 0 && i < idx) || done(k) ? 'done' : 'todo' }));
}
function controlOverview(slugParam) {
  const features = pipeline.list().filter(x => x.status !== 'legacy').slice(0, 15).map(f => ({ slug: f.slug, task: String(f.task || '').split('\n')[0].slice(0, 120), status: f.status, updatedAt: f.updatedAt }));
  // slug của dự án khác (vừa đổi dự án) hoặc đã bị xoá → dùng tính năng mới nhất
  const slug = (slugParam && pipeline.load(slugParam) ? slugParam : null) || features[0]?.slug || null;
  const st = slug ? pipeline.load(slug) : null;
  const pid = projects.current().id;
  const live = current && current.kind === 'run' && activity.current(pid) === slug;
  const snap = slug ? activity.snapshot(slug, pid) : null;
  const all = inboxAll();
  const agents = TEAM.map(k => {
    const a = snap?.agents?.[k] || {};
    const mine = all.items.filter(x => x.slug === slug && x.from === k);
    let state = a.state || 'idle';
    if (state === 'run' && !live) state = st?.status === 'waiting' ? 'wait' : 'idle';
    return { agent: k, state, title: a.title || '', lastText: a.lastText || '', lastAt: a.lastAt || 0, ctx: a.ctx || 0, cost: a.cost || 0,
      lastItem: a.items?.[0] || null, files: (a.files || []).length, raised: mine.length, waitingUser: mine.filter(x => x.status === 'escalated').length };
  });
  const decisions = all.items.filter(x => x.status === 'answered' && x.answer).sort((x, y) => String(y.answer.at || '').localeCompare(String(x.answer.at || ''))).slice(0, 8);
  const sp = spend.today(projects.current().id);
  return {
    project: (({ id, name }) => ({ id, name }))(projects.current()), busy: Boolean(current), busyKind: current?.kind || null, live,
    features, feature: st ? { slug, task: String(st.task || ''), status: st.status, flow: st.flow || 'feature', stage: st.stage, round: st.round || 0,
      createdAt: st.createdAt, updatedAt: st.updatedAt, error: st.error || null, reviewStage: st.awaitingReview || null, pausedFor: st.pausedFor || null,
      stages: stageView(st), cost: Math.round(Object.values(snap?.agents || {}).reduce((s, a) => s + (a.cost || 0), 0) * 100) / 100 } : null,
    inbox: { items: all.items.filter(x => x.status === 'escalated'), commands: all.commands.filter(c => c.status === 'pending') },
    agents, decisions,
    spend: { today: sp.total, byAgent: sp.byAgent, budget: DAILY_BUDGET_USD },
    env: { warnings: capabilities.warnings(), tools: capabilities.get()?.tools || null, at: capabilities.get()?.at || null },
    limits: { stepTimeoutMin: STEP_TIMEOUT_MIN, stepMaxTurns: STEP_MAX_TURNS },
  };
}
// Việc trong plan.md của một agent: các dòng "- [ ]" / "- [x]" trong mục có tên agent
function planTasks(slug, agent) {
  const LBL = { backend: /backend|api|server/i, frontend: /frontend|giao diện|ui|mobile|app/i, tester: /test/i, devops: /devops|docker/i, ba: /\bba\b|spec/i, leader: /leader/i };
  let text = '';
  try { text = fs.readFileSync(path.join(DOCS, 'features', slug, 'plan.md'), 'utf8'); } catch { return []; }
  const out = [];
  let inSec = false, level = 0;
  for (const line of text.split(/\r?\n/)) {
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { if (inSec && h[1].length <= level) inSec = false; if (LBL[agent]?.test(h[2])) { inSec = true; level = h[1].length; } continue; }
    const m = inSec && line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (m) out.push({ done: m[1] !== ' ', text: m[2].trim().slice(0, 200) });
  }
  return out.slice(0, 60);
}
function controlAgent(agent, slugParam) {
  if (!TEAM.includes(agent)) throw new Error('Agent không hợp lệ');
  const slug = slugParam || pipeline.list().find(x => x.status !== 'legacy')?.slug || null;
  if (slug && !pipeline.load(slug)) throw new Error('Không tìm thấy tính năng');
  const st = slug ? pipeline.load(slug) : null;
  const pid = projects.current().id;
  const a = slug ? activity.snapshot(slug, pid)?.agents?.[agent] : null;
  const live = current && current.kind === 'run' && activity.current(pid) === slug;
  let state = a?.state || 'idle';
  if (state === 'run' && !live) state = st?.status === 'waiting' ? 'wait' : 'idle';
  const raised = slug ? (pipeline.inboxView(slug)?.items || []).filter(x => x.from === agent) : [];
  let structure = null;
  const projDoc = { leader: 'code-structure.md', ba: 'spec-overview.md' }[agent];
  if (projDoc) { try { structure = { name: projDoc, mtime: fs.statSync(path.join(DOCS, 'overview', projDoc)).mtime.toISOString() }; } catch {} }
  return { agent, slug, feature: st ? { task: String(st.task || '').split('\n')[0].slice(0, 160), status: st.status, stage: st.stage } : null, live,
    state, title: a?.title || '', lastText: a?.lastText || '', lastAt: a?.lastAt || 0, ctx: a?.ctx || 0, cost: a?.cost || 0, turns: a?.turns || 0,
    items: a?.items || [], files: a?.files || [], todos: a?.todos || null, plan: slug ? planTasks(slug, agent) : [], raised, structure };
}

// ---------- Tool Doctor ----------
const TOOL_JS = ['server.js', 'launcher.js', 'auth.js', 'pipeline.js', 'tokens.js', 'bugs.js', 'guard.js', 'router.js', 'template-sync.js', 'analyze-usage.js', 'history.js', 'lessons.js', 'eval.js', 'projects.js', 'profile.js', 'chats.js', 'uploads.js', 'inbox.js', 'approvals.js', 'activity.js', 'capabilities.js', 'spend.js', 'redmine.js'];
const usage = require('./analyze-usage');
const BACKUP_ITEMS = [...TOOL_JS, 'lessons-guide.md', 'review-rubric.md', 'eval', 'projects.json', 'start.js', 'autostart.js', 'start.cmd', 'start.sh', 'CLAUDE.md', 'public', 'template', '.claude/agents', '.claude/skills'].filter((x, i, a) => a.indexOf(x) === i);
const WATCH_SKIP = new Set(['node_modules', 'logs', 'backups', 'workspace', '.env', '.git', 'vendor', 'data']);

function makeBackup() {
  const dir = path.join(BACKUPS, stamp());
  for (const item of BACKUP_ITEMS) {
    const src = path.join(ROOT, item);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(dir, item), { recursive: true });
  }
  keepNewest(BACKUPS, 10);
  return dir;
}

function snapshot(dir = ROOT, base = '', out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (WATCH_SKIP.has(e.name) || (e.name === 'settings.local.json')) continue;
    const p = path.join(dir, e.name), r = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) snapshot(p, r, out);
    else { const s = fs.statSync(p); out[r] = `${s.mtimeMs}:${s.size}`; }
  }
  return out;
}

function diffSnap(before, after) {
  const changed = [];
  for (const k of Object.keys(after)) if (before[k] !== after[k]) changed.push(k);
  return changed;
}

function buildOptimizePrompt(body, backupDir) {
  return [
    'Bạn là TOOL DOCTOR của ứng dụng AI Dev Team. Nhiệm vụ lần này: TỐI ƯU LUỒNG LÀM VIỆC VÀ TOKEN của đội agent.',
    'Dùng skill `token-optimizer` (.claude/skills/token-optimizer/SKILL.md) và làm đúng các bước trong đó; tuân thủ giới hạn an toàn trong CLAUDE.md.',
    '',
    `Số lượt chạy gần nhất cần phân tích: ${Math.min(50, Math.max(3, Number(body.last) || 15))} (lệnh: node analyze-usage.js --last <số>)`,
    body.note ? `Ghi chú của người dùng: ${String(body.note).slice(0, 1000)}` : '',
    `- Thư mục dự án của đội agent (WORKSPACE): ${WORKSPACE}`,
    `- Thư mục tài liệu của đội (ngoài dự án: features/<slug>/, lessons/, overview/): ${DOCS}`,
    `- Bản sao lưu trước khi sửa: ${rel(backupDir)}`,
    `- Cấu hình hiện tại: MAX_FIX_ROUNDS=${process.env.MAX_FIX_ROUNDS || '(mặc định 5)'}, CONTEXT_RESET_TOKENS=${process.env.CONTEXT_RESET_TOKENS || '(mặc định 120000)'}, QUALITY_GATE=${process.env.QUALITY_GATE || 'strict'}, MODEL_PRESET=${MODEL_PRESET}, model: ${['LEADER', 'BA', 'BACKEND', 'FRONTEND', 'TESTER', 'DEVOPS', 'REVIEWER'].map(a => `${a}=${modelFor(a.toLowerCase()) || 'mặc định'}`).join(', ')}, REVIEW_GATE=${process.env.REVIEW_GATE ?? 'ba,design'}, DOC_REVIEW=${process.env.DOC_REVIEW || 'warn'}`,
    '',
    'Kết thúc bằng báo cáo ngắn tiếng Việt: top chỗ tốn token, đã tối ưu gì (file), đề xuất người dùng tự làm, ước tính tiết kiệm.',
  ].filter(Boolean).join('\n');
}

function buildDoctorPrompt(body, backupDir) {
  if (body.optimize) return buildOptimizePrompt(body, backupDir);
  const errors = (Array.isArray(body.errors) ? body.errors : [String(body.errors || '')]).slice(0, 10);
  return [
    'Bạn là TOOL DOCTOR của ứng dụng AI Dev Team. Làm đúng quy trình trong CLAUDE.md của thư mục này.',
    '',
    body.manual ? 'Người dùng báo lỗi công cụ:' : 'Ứng dụng tự phát hiện lỗi trong lượt chạy gần nhất của đội agent:',
    ...errors.map(e => '- ' + e),
    '',
    'Thông tin:',
    `- Log lượt chạy lỗi: ${body.log || '(không có)'}  (NDJSON, trong thư mục logs/)`,
    `- Thư mục dự án của đội agent (WORKSPACE): ${WORKSPACE}`,
    `- Thư mục tài liệu của đội (ngoài dự án: features/<slug>/, lessons/, overview/): ${DOCS}`,
    `- Bản sao lưu trước khi sửa: ${rel(backupDir)}`,
    `- Hệ điều hành: ${OS_LABEL} (${process.platform} ${os.release()}) · Node ${process.version} · khởi động bằng ${START_FILE}`,
    `- Claude Code: ${CLAUDE_BIN} · Quyền agent: ${PERMISSION_LEVEL} · Chạy qua launcher: ${UNDER_LAUNCHER ? 'có' : 'không'}`,
    '',
    'Kết thúc bằng báo cáo ngắn, tiếng Việt dễ hiểu cho người mới: Nguyên nhân · Đã sửa gì · Người dùng cần làm gì tiếp.',
  ].join('\n');
}

function runDoctor(res, body, user) {
  if (current) return json(res, 409, { error: 'Đang có việc chạy. Hãy đợi xong hoặc bấm Dừng.' });
  if (body.auto) {
    const now = Date.now();
    while (autoFixTimes.length && now - autoFixTimes[0] > 3600e3) autoFixTimes.shift();
    if (!AUTO_FIX) return json(res, 403, { error: 'Tự sửa đang tắt (AUTO_FIX=off).' });
    if (autoFixTimes.length >= AUTO_FIX_PER_HOUR) {
      return json(res, 429, { error: `Tool Doctor đã tự sửa ${AUTO_FIX_PER_HOUR} lần trong 1 giờ. Tạm dừng tự sửa để tránh lặp; bạn có thể bấm sửa thủ công.` });
    }
    autoFixTimes.push(now);
  }
  writePermissions(ROOT, { allowDirs: [WORKSPACE, DOCS] });
  const backupDir = makeBackup();
  const before = snapshot();
  let restart = false;

  startJob(res, {
    kind: 'doctor',
    user,
    run: ctx => ctx.runAgent({ agent: 'doctor', prompt: buildDoctorPrompt(body, backupDir), cwd: ROOT, extraArgs: ['--add-dir', q(WORKSPACE), '--add-dir', q(DOCS)] }),
    onFinish: () => {
      const out = [];
      const changed = diffSnap(before, snapshot());
      if (changed.length) out.push({ type: 'doctor_changes', files: changed, backup: rel(backupDir) });
      const jsChanged = changed.filter(f => TOOL_JS.includes(f));
      for (const f of jsChanged) {
        const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)]);
        if (r.status !== 0) {
          fs.copyFileSync(path.join(backupDir, f), path.join(ROOT, f));
          out.push({ type: 'doctor_rollback', file: f, reason: String(r.stderr).slice(0, 500) });
        } else if (f !== 'launcher.js') restart = true;
      }
      if (restart) out.push({ type: 'restart', supported: UNDER_LAUNCHER });
      else if (changed.some(f => f.startsWith('public/'))) out.push({ type: 'reload' });
      return out;
    },
    afterEnd: () => {
      if (restart && UNDER_LAUNCHER) setTimeout(() => process.exit(RESTART_CODE), 600);
    },
  });
}

// ---------- kiểm tra một Claude token (gửi 1 câu hỏi ngắn) ----------
function checkToken(id) {
  const tok = tokens.get(id);
  if (!tok) return Promise.reject(new Error('Không tìm thấy token.'));
  return new Promise(resolve => {
    let out = '', err = '', done = false;
    const child = spawn(q(CLAUDE_BIN), ['-p', '--output-format', 'json', '--max-turns', '1'],
      { cwd: WORKSPACE, env: tokens.envFor(tok), shell: IS_WIN, windowsHide: true, detached: DETACH });
    const finish = (ok, reason) => {
      if (done) return; done = true;
      clearTimeout(timer);
      const at = new Date().toISOString();
      tokens.setStatus(id, ok ? { status: 'ok', lastError: null, lastCheckedAt: at } : { status: 'failed', lastError: String(reason).slice(0, 300), lastCheckedAt: at });
      resolve({ ok, reason: ok ? null : String(reason).slice(0, 300) });
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish(false, 'Quá thời gian chờ (90 giây)');
    }, 90000);
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => finish(false, e.message));
    child.on('close', code => {
      let obj = null;
      for (const line of out.trim().split(/\r?\n/).reverse()) { try { obj = JSON.parse(line); break; } catch {} }
      if (obj && !obj.is_error) finish(true);
      else finish(false, (obj && obj.result) || err.trim() || `Claude Code thoát với mã ${code}`);
    });
    child.stdin.end('Trả lời đúng một chữ: OK');
  });
}

// ---------- Docker của dự án trong WORKSPACE ----------
function dockerExec(args, timeout = 30000) {
  return new Promise(resolve => {
    execFile(DOCKER_BIN, args, { cwd: WORKSPACE, timeout, maxBuffer: 20 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code === 'ENOENT' ? 'ENOENT' : (typeof err.code === 'number' ? err.code : 1)) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}
const composeFile = () => ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'].find(f => fs.existsSync(path.join(WORKSPACE, f))) || null;

async function dockerStatus() {
  const out = { engine: 'unknown', version: null, composeFile: composeFile(), services: [], appUrl: null };
  const v = await dockerExec(['version', '--format', '{{.Server.Version}}'], 15000);
  if (v.code === 'ENOENT') { out.engine = 'not_installed'; return out; }
  if (v.code !== 0) { out.engine = 'not_running'; out.detail = (v.stderr || v.stdout).trim().slice(0, 300); return out; }
  out.engine = 'running';
  out.version = v.stdout.trim();
  if (!out.composeFile) return out;
  const ps = await dockerExec(['compose', 'ps', '-a', '--format', 'json'], 20000);
  let rows = [];
  const txt = ps.stdout.trim();
  try { rows = txt.startsWith('[') ? JSON.parse(txt) : txt.split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l)); } catch {}
  out.services = rows.map(r => ({
    service: r.Service || r.Name, state: r.State, health: r.Health || '', status: r.Status || '',
    ports: [...new Set((r.Publishers || []).filter(x => x.PublishedPort).map(x => x.PublishedPort))],
  }));
  const fe = out.services.find(x => /front|web|nginx|client|ui/i.test(x.service) && x.state === 'running' && x.ports.length);
  if (fe) out.appUrl = `http://localhost:${fe.ports[0]}`;
  return out;
}

// ---------- http ----------

function listTree(dir, base = '', out = [], depth = 0) {
  if (depth > 6 || out.length > 800) return out;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
  for (const e of entries) {
    if (IGNORE.has(e.name)) continue;
    const r = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) { out.push({ path: r, type: 'dir', depth }); listTree(path.join(dir, e.name), r, out, depth + 1); }
    else out.push({ path: r, type: 'file', depth });
  }
  return out;
}

function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readBody(req, limit = 1e6) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', c => { b += c; if (b.length > limit) req.destroy(); });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } });
  });
}

function serveFile(res, file, type) {
  res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    // ----- công khai -----
    if (req.method === 'GET' && url.pathname === '/login') return serveFile(res, path.join(ROOT, 'public', 'login.html'), 'text/html');
    if (req.method === 'GET' && url.pathname === '/passkey.js') return serveFile(res, path.join(ROOT, 'public', 'passkey.js'), 'application/javascript');
    if (req.method === 'GET' && url.pathname.startsWith('/vendor/')) {
      const name = path.basename(url.pathname);
      const file = path.join(ROOT, 'public', 'vendor', name);
      if (!fs.existsSync(file)) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': (name.endsWith('.css') ? 'text/css' : 'application/javascript') + '; charset=utf-8', 'Cache-Control': 'no-cache' });
      return fs.createReadStream(file).pipe(res);
    }
    if (await auth.handle(req, res, url)) return; // /api/auth/*, /api/me*, /api/users*

    // ----- phải đăng nhập -----
    const user = auth.getUser(req);
    if (!user) {
      if (url.pathname.startsWith('/api/')) return json(res, 401, { error: 'Phiên đăng nhập đã hết. Hãy đăng nhập lại.' });
      res.writeHead(302, { Location: '/login' });
      return res.end();
    }
    if (req.method === 'POST' && !String(req.headers['content-type'] || '').includes('application/json')) {
      return json(res, 415, { error: 'Yêu cầu không hợp lệ' });
    }
    if (user.mustChangePassword && req.method === 'POST' && ['/api/run', '/api/doctor'].includes(url.pathname)) {
      return json(res, 403, { error: 'Bạn cần đổi mật khẩu trước khi sử dụng.' });
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      return serveFile(res, path.join(ROOT, 'public', 'index.html'), 'text/html');
    }
    // ----- Lịch sử làm việc của agent: đã gộp vào Trung tâm điều hành (#agent/<tên>/<tab>), link cũ chuyển hướng -----
    if (req.method === 'GET' && (url.pathname === '/agent' || url.pathname === '/agent.html')) {
      const a = /^[a-z]{2,10}$/.test(url.searchParams.get('a') || '') ? url.searchParams.get('a') : 'ba';
      const tab = { history: 'history', work: 'work', lessons: 'lessons' }[url.searchParams.get('tab')] || 'docs';
      const slug = /^[\w.-]+$/.test(url.searchParams.get('slug') || '') ? url.searchParams.get('slug') : '';
      res.writeHead(302, { Location: `/control${slug ? '?slug=' + encodeURIComponent(slug) : ''}#agent/${a}/${tab}` });
      return res.end();
    }
    if (req.method === 'GET' && url.pathname === '/api/agent-history') {
      try { return json(res, 200, agentHistory.agentHistory(String(url.searchParams.get('agent') || ''), String(url.searchParams.get('slug') || ''))); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    // Danh sách bug + trạng thái của một tính năng (tab "Bug" của Tester, tự làm mới)
    if (req.method === 'GET' && url.pathname === '/api/bugs') {
      try { return json(res, 200, agentHistory.bugsView(String(url.searchParams.get('slug') || ''))); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/agent-history/diff') {
      const q = k => String(url.searchParams.get(k) || '');
      try { return json(res, 200, agentHistory.diff(q('agent'), q('commit'), q('file'), q('slug'))); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    // ----- Trung tâm điều hành: đội đang làm gì, việc chờ bạn, chi phí, phần mềm trên máy -----
    if (req.method === 'GET' && (url.pathname === '/control' || url.pathname === '/control.html')) {
      return serveFile(res, path.join(ROOT, 'public', 'control.html'), 'text/html');
    }
    if (req.method === 'GET' && url.pathname === '/api/control') {
      try { return json(res, 200, controlOverview(String(url.searchParams.get('slug') || ''))); }
      catch (e) { return json(res, 500, { error: e.message }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/control/agent') {
      try { return json(res, 200, controlAgent(String(url.searchParams.get('agent') || ''), String(url.searchParams.get('slug') || ''))); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/capabilities') return json(res, 200, { ...(capabilities.get() || {}), warnings: capabilities.warnings() });
    if (req.method === 'POST' && url.pathname === '/api/capabilities/refresh') { await capabilities.detect(); return json(res, 200, { ...(capabilities.get() || {}), warnings: capabilities.warnings() }); }
    // ----- Model + effort theo agent / công việc (Trung tâm điều hành #models). Xem: mọi user · sửa: Super Admin -----
    if (url.pathname === '/api/agent-models') {
      const view = () => ({ agents: agentModels.AGENTS, efforts: agentModels.EFFORTS, models: agentModels.MODELS, settings: agentModels.get(),
        fallback: Object.fromEntries(Object.keys(agentModels.AGENTS).map(a => [a, { model: envModelFor(a), effort: envEffortFor(a) }])),
        preset: MODEL_PRESET, canEdit: user.role === 'superadmin' });
      if (req.method === 'GET') return json(res, 200, view());
      if (req.method === 'POST') {
        if (user.role !== 'superadmin') return json(res, 403, { error: 'Chỉ Super Admin mới đổi được model/effort.' });
        const body = await readBody(req);
        agentModels.save(body.settings || {});
        return json(res, 200, { ok: true, ...view() });
      }
    }
    // ----- Claude token (chỉ Super Admin) -----
    if (url.pathname.startsWith('/api/tokens')) {
      if (user.role !== 'superadmin') return json(res, 403, { error: 'Chỉ Super Admin mới quản lý được Claude token.' });
      try {
        const body = req.method === 'POST' ? await readBody(req) : {};
        if (req.method === 'GET' && url.pathname === '/api/tokens') return json(res, 200, { tokens: tokens.publicList() });
        if (req.method === 'POST' && url.pathname === '/api/tokens') {
          const id = tokens.add(body.label, body.token);
          const check = await checkToken(id);
          if (check.ok && body.activate) tokens.activate(id);
          return json(res, 200, { ok: true, id, check, tokens: tokens.publicList() });
        }
        if (req.method === 'POST' && url.pathname === '/api/tokens/check') {
          const check = await checkToken(body.id);
          return json(res, 200, { ok: true, check, tokens: tokens.publicList() });
        }
        if (req.method === 'POST' && url.pathname === '/api/tokens/activate') { tokens.activate(body.id); return json(res, 200, { ok: true, tokens: tokens.publicList() }); }
        if (req.method === 'POST' && url.pathname === '/api/tokens/delete') { tokens.remove(body.id); return json(res, 200, { ok: true, tokens: tokens.publicList() }); }
        return json(res, 404, { error: 'Not found' });
      } catch (e) { return json(res, 400, { error: e.message }); }
    }
    // ----- Redmine: xem issue giao cho BA/Leader (mọi user); cấu hình (chỉ Super Admin) -----
    if (url.pathname.startsWith('/api/redmine')) {
      const pid = projects.current().id;
      try {
        if (req.method === 'GET' && url.pathname === '/api/redmine') {
          const config = redmine.publicConfig(pid);
          // Issue đã nhận (quy trình có st.redmine) để giao diện đánh dấu
          const taken = {};
          for (const f of pipeline.list().filter(x => x.status !== 'legacy').slice(0, 200)) {
            const s = pipeline.load(f.slug);
            if (s?.redmine && s.redmine.project === pid) for (const id of redmineIds(s.redmine)) taken[id] = taken[id] || { slug: s.slug, status: s.status };
          }
          return json(res, 200, { config, taken, roles: config.configured ? await redmine.listIssues(pid) : null });
        }
        if (user.role !== 'superadmin') return json(res, 403, { error: 'Chỉ Super Admin mới cấu hình được Redmine.' });
        const body = req.method === 'POST' ? await readBody(req) : {};
        if (req.method === 'POST' && url.pathname === '/api/redmine/config') return json(res, 200, { ok: true, config: redmine.setConfig(pid, body) });
        if (req.method === 'POST' && url.pathname === '/api/redmine/test') return json(res, 200, { ok: true, ...(await redmine.test(pid)) });
        if (req.method === 'POST' && url.pathname === '/api/redmine/delete') { redmine.removeConfig(pid); return json(res, 200, { ok: true }); }
        return json(res, 404, { error: 'Not found' });
      } catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/info') {
      return json(res, 200, {
        workspace: WORKSPACE, project: (({ id, name }) => ({ id, name }))(projects.current()), claudeBin: CLAUDE_BIN,
        hasToken: tokens.hasAny(), token: tokens.current()?.label || null,
        busy: Boolean(current), busyKind: current?.kind || null, jobId: current?.id || null,
        lastJob: lastJob ? { id: lastJob.id, lines: lastJob.lines.length } : null,
        autoFix: AUTO_FIX, launcher: UNDER_LAUNCHER, permission: PERMISSION_LEVEL,
        // Tài liệu tổng quan (luồng nhận dự án có sẵn) đã có chưa
        overview: Object.values(pipeline.OVERVIEW_FILES).filter(f => fs.existsSync(path.join(DOCS, f))).map(f => `@docs/${f}`),
        docs: DOCS, gitWarnings,
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/run') {
      const body = await readBody(req);
      // "/redmine 123 124 [leader] [ghi chú]" trong ô chat = nhận các ticket Redmine đó (ô chat cũng gửi kèm body.redmine = danh sách số ticket)
      const rm = ['chat', 'feature', undefined].includes(body.mode) && String(body.message || '').match(REDMINE_CMD);
      if (rm) { body.mode = 'redmine'; body.issues = [...redmine.parseIds(body.redmine), ...redmine.parseIds(rm[1])]; body.role = rm[2] ? rm[2].toLowerCase() : body.role; body.message = rm[3]; }
      else if (['chat', 'feature', undefined].includes(body.mode) && redmine.parseIds(body.redmine).length) { body.mode = 'redmine'; body.issues = body.redmine; }
      return body.mode === 'redmine' ? runRedmine(res, body, user) : runTeam(res, body, user);
    }
    if (req.method === 'POST' && url.pathname === '/api/doctor') return runDoctor(res, await readBody(req), user);
    // ----- Docker -----
    if (req.method === 'GET' && url.pathname === '/api/docker/status') return json(res, 200, await dockerStatus());
    if (req.method === 'GET' && url.pathname === '/api/docker/logs') {
      const svc = String(url.searchParams.get('service') || '');
      if (svc && !/^[\w.-]+$/.test(svc)) return json(res, 400, { error: 'Tên service không hợp lệ' });
      const r = await dockerExec(['compose', 'logs', '--no-color', '--tail', '300', ...(svc ? [svc] : [])], 30000);
      return json(res, 200, { text: (r.stdout + r.stderr).slice(-200000) || '(chưa có log)' });
    }
    if (req.method === 'POST' && ['/api/docker/up', '/api/docker/down'].includes(url.pathname)) {
      if (current) return json(res, 409, { error: 'Đang có việc chạy. Hãy đợi xong hoặc bấm Dừng.' });
      if (!composeFile()) return json(res, 400, { error: 'Dự án chưa có docker-compose.yml. Hãy bấm "Dựng Docker bằng AI" trước.' });
      const up = url.pathname.endsWith('/up');
      return startJob(res, {
        kind: 'docker', user,
        run: async ctx => {
          ctx.send({ type: 'stage', key: 'docker', agent: 'devops', status: 'run', title: up ? 'docker compose up -d --build' : 'docker compose down' });
          const r = await ctx.runCmd(DOCKER_BIN, up ? ['compose', 'up', '-d', '--build'] : ['compose', 'down']);
          ctx.send({ type: 'stage', key: 'docker', agent: 'devops', status: r.code === 0 ? 'done' : 'error', title: up ? 'Build & chạy Docker' : 'Dừng Docker' });
          ctx.send({ type: 'docker_result', ok: r.code === 0, action: up ? 'up' : 'down', status: await dockerStatus() });
        },
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/stop') { const was = Boolean(current); stopJob(current); return json(res, 200, { ok: true, wasRunning: was }); }
    if (req.method === 'GET' && url.pathname === '/api/job/attach') return attachJob(req, res, url);
    if (req.method === 'GET' && url.pathname === '/api/pipeline/latest') {
      const st = pipeline.latest();
      return json(res, 200, st ? { slug: st.slug, task: st.task, status: st.status, stage: st.stage, round: st.round, error: st.error || null, updatedAt: st.updatedAt,
        reviewStage: st.awaitingReview || null, dir: `@docs/features/${st.slug}` } : {});
    }
    if (req.method === 'GET' && url.pathname === '/api/pipeline/list') return json(res, 200, { features: pipeline.list() });
    // ---------- hộp việc: câu hỏi / đề xuất / giả định của agent và lệnh rủi ro chờ duyệt ----------
    if (req.method === 'GET' && url.pathname === '/api/inbox' && url.searchParams.get('all')) return json(res, 200, inboxAll());
    if (req.method === 'GET' && url.pathname === '/api/inbox') {
      const slug = String(url.searchParams.get('slug') || '') || pipeline.latest()?.slug || '';
      const v = slug ? pipeline.inboxView(slug) : null;
      return json(res, 200, v ? { ...v, dir: `@docs/features/${slug}` } : { slug: null, items: [], commands: [] });
    }
    if (req.method === 'POST' && url.pathname === '/api/inbox/answer') {
      const body = await readBody(req);
      try {
        if (!pipeline.load(body.slug)) return json(res, 404, { error: 'Không tìm thấy tính năng' });
        const it = pipeline.inbox(body.slug).answer(String(body.id || ''), { by: 'user', choice: body.choice, text: String(body.text || '').slice(0, 4000) });
        it.answer.username = user.username;
        pipeline.inbox(body.slug).write(it);
        return json(res, 200, { ok: true, item: it, blocking: pipeline.inbox(body.slug).blockingForUser().length });
      } catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (req.method === 'POST' && url.pathname === '/api/inbox/command') {
      const body = await readBody(req);
      try { return json(res, 200, { ok: true, request: pipeline.approvals.decide(String(body.id || ''), Boolean(body.approve), user.username, body.note) }); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    // ---------- dự án (chọn: mọi người dùng; thêm/xoá: Super Admin) ----------
    if (req.method === 'GET' && url.pathname === '/api/projects') {
      return json(res, 200, { projects: projects.list(), current: projects.current().id, canManage: user.role === 'superadmin',
        types: Object.fromEntries(Object.entries(profiles.TYPES).map(([k, v]) => [k, v.label])) });
    }
    if (req.method === 'POST' && ['/api/projects', '/api/projects/select', '/api/projects/delete'].includes(url.pathname)) {
      const body = await readBody(req);
      if (current) return json(res, 409, { error: 'Đang có việc chạy. Hãy đợi xong hoặc bấm Dừng rồi mới đổi dự án.' });
      try {
        if (url.pathname === '/api/projects/select') {
          const p = projects.select(body.id);
          useWorkspace(p);
          return json(res, 200, { ok: true, project: p, projects: projects.list() });
        }
        if (user.role !== 'superadmin') return json(res, 403, { error: 'Chỉ Super Admin mới thêm/xoá được dự án.' });
        if (url.pathname === '/api/projects') {
          const p = projects.add({ name: body.name, path: body.path });
          const hasCode = hasExistingCode(p.path);
          adoptProject(p.path, body.type);
          if (body.select) { projects.select(p.id); useWorkspace(p); }
          return json(res, 200, { ok: true, project: p, hasCode, projects: projects.list() });
        }
        const wasCurrent = projects.current().id === body.id;
        projects.remove(body.id);
        if (wasCurrent) useWorkspace(projects.current());
        return json(res, 200, { ok: true, projects: projects.list() });
      } catch (e) { return json(res, 400, { error: e.message }); }
    }
    // ---------- tệp đính kèm trong ô chat (ảnh chụp giao diện lỗi, PDF) ----------
    if (req.method === 'POST' && url.pathname === '/api/uploads') {
      const body = await readBody(req, 15e6);   // base64 của tệp tối đa 10 MB
      try { ensureWorkspace(); return json(res, 200, { ok: true, ...uploads.save(WORKSPACE, body) }); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/uploads/file') {
      const abs = uploads.resolve(WORKSPACE, url.searchParams.get('f'));
      if (!abs) return json(res, 404, { error: 'Không tìm thấy tệp.' });
      res.writeHead(200, { 'Content-Type': uploads.mimeOf(abs), 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
      return fs.createReadStream(abs).pipe(res);
    }
    // ---------- lịch sử trò chuyện (của người dùng đang đăng nhập, trong dự án đang chọn) ----------
    if (url.pathname.startsWith('/api/chats')) {
      const pid = projects.current().id, who = user.username;
      try {
        if (req.method === 'GET' && url.pathname === '/api/chats') return json(res, 200, { projectId: pid, chats: chats.list(pid, who) });
        if (req.method === 'GET' && url.pathname === '/api/chats/get') return json(res, 200, { projectId: pid, chat: chats.get(pid, who, url.searchParams.get('id')) });
        if (req.method === 'POST') {
          const body = await readBody(req, 4e6);  // cuộc trò chuyện dài có thể vài MB
          if (url.pathname === '/api/chats/save') return json(res, 200, { ok: true, projectId: pid, ...chats.save(pid, who, body) });
          if (url.pathname === '/api/chats/rename') return json(res, 200, { ok: true, ...chats.rename(pid, who, body.id, body.title) });
          if (url.pathname === '/api/chats/delete') { chats.remove(pid, who, body.id); return json(res, 200, { ok: true }); }
        }
        return json(res, 404, { error: 'Not found' });
      } catch (e) { return json(res, 400, { error: e.message }); }
    }
    // Hồ sơ dự án đang chọn (.aidt/project.json)
    if (req.method === 'GET' && url.pathname === '/api/project-profile') {
      const r = profiles.read(WORKSPACE);
      let raw = null;
      try { raw = fs.readFileSync(profiles.fileOf(WORKSPACE), 'utf8'); } catch {}
      return json(res, 200, { ...r, raw, testers: profiles.TESTERS,
        types: Object.fromEntries(Object.entries(profiles.TYPES).map(([k, v]) => [k, { label: v.label, parts: v.parts, tester: v.tester, deploy: v.deploy, db: v.db }])) });
    }
    if (req.method === 'POST' && url.pathname === '/api/project-profile') {
      const body = await readBody(req);
      if (current) return json(res, 409, { error: 'Đang có việc chạy. Hãy đợi xong rồi mới sửa hồ sơ dự án.' });
      try { return json(res, 200, { ok: true, profile: profiles.write(WORKSPACE, body.profile || {}) }); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    // Đánh giá chất lượng đội agent (chỉ đọc pipeline.json/bugs/log, ghi logs/eval-report.md)
    if (req.method === 'GET' && url.pathname === '/api/eval') {
      try { return json(res, 200, evaluation.build({ workspace: WORKSPACE, root: ROOT, docsDir: DOCS })); }
      catch (e) { return json(res, 500, { error: e.message }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/files') {
      ensureWorkspace();
      // Tài liệu của đội (ngoài dự án) hiện như một thư mục ảo "@docs" đầu cây
      const docs = [{ path: '@docs', type: 'dir', depth: 0, label: '📚 Tài liệu của đội (ngoài dự án)' }, ...listTree(DOCS, '@docs', [], 1)];
      return json(res, 200, { files: [...docs, ...listTree(WORKSPACE)] });
    }
    if (req.method === 'GET' && url.pathname === '/api/file') {
      const p = safePath(url.searchParams.get('p'));
      if (fs.statSync(p).size > 300 * 1024) return json(res, 200, { content: '(File quá lớn để xem ở đây)' });
      return json(res, 200, { content: fs.readFileSync(p, 'utf8') });
    }
    json(res, 404, { error: 'Not found' });
  } catch (e) {
    json(res, 500, { error: e.message });
  }
});

// Tắt server (Ctrl+C, systemd/launchd stop): dừng luôn các session Claude và lệnh con đang chạy, không để sót tiến trình
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => { try { stopJob(current); } catch {} setTimeout(() => process.exit(0), 300); });
}

process.on('uncaughtException', e => {
  try { fs.mkdirSync(LOGS, { recursive: true }); fs.appendFileSync(path.join(LOGS, 'server-crash.log'), `[${new Date().toISOString()}] ${e.stack}\n`); } catch {}
  console.error(e);
  process.exit(1);
});

ensureWorkspace();
// Cổng bận: nếu là chính AI Dev Team đang chạy → báo rồi thoát; nếu là tiến trình cũ chưa nhả cổng
// (vừa khởi động lại sau khi Tool Doctor sửa) → thử lại vài lần thay vì thoát luôn; app khác chiếm cổng → báo rõ.
let listenTries = 0;
function probeOwnApp(cb) {
  const r = http.get({ host: '127.0.0.1', port: PORT, path: '/login', timeout: 3000 }, res => {
    let b = '';
    res.on('data', d => { b += d; });
    res.on('end', () => cb(/AI Dev Team/i.test(b)));
  });
  r.on('timeout', () => r.destroy());
  r.on('error', () => cb(false));
}
server.on('error', e => {
  if (e.code !== 'EADDRINUSE') throw e;
  if (++listenTries <= 10) {
    if (listenTries === 1) console.log(`  Cổng ${PORT} đang bận, kiểm tra lại...`);
    return setTimeout(() => {
      probeOwnApp(own => {
        if (own && listenTries >= 3) {
          console.log('');
          console.log(`  AI Dev Team đã đang chạy ở cổng ${PORT} (có thể đã tự khởi động cùng máy).`);
          console.log(`  Mở trình duyệt vào http://localhost:${PORT} để dùng. Cửa sổ này có thể đóng.`);
          return process.exit(0);
        }
        server.listen(PORT, HOST);
      });
    }, 1000);
  }
  console.log('');
  console.log(`  Cổng ${PORT} đang bị một chương trình khác dùng. Đổi PORT trong .env (vd PORT=3100) rồi chạy lại ${START_FILE}.`);
  process.exit(0);
});
// Phần mềm trên máy: kiểm tra nền lúc khởi động. Trung tâm điều hành: đọc lại vài log gần nhất để có dữ liệu ngay.
capabilities.detect().catch(() => {});
try {
  for (const f of fs.readdirSync(LOGS).filter(n => /^run-.*\.ndjson$/.test(n)).sort().slice(-6)) activity.replay(path.join(LOGS, f));
} catch {}

server.listen(PORT, HOST, () => {
  if (!['127.0.0.1', 'localhost', '::1'].includes(HOST)) {
    console.log(`  [CẢNH BÁO] Đang mở ra mạng (HOST=${HOST}). Ai vào được mạng này đều thấy trang đăng nhập. Nên dùng SSH tunnel thay thế.`);
  }
  console.log('');
  console.log('  AI Dev Team đang chạy:  http://localhost:' + PORT);
  console.log('  Thư mục dự án:          ' + WORKSPACE + ` (${projects.current().name})`);
  console.log('  Tài liệu của đội:        ' + DOCS + ' (ngoài dự án)');
  console.log('  Claude Code:            ' + CLAUDE_BIN);
  console.log('  Quyền agent:            ' + (PERMISSION_LEVEL === 'safe' ? 'safe (chỉ lệnh trong danh sách)' : 'full (mọi lệnh trừ danh sách cấm)'));
  console.log('  Tool Doctor tự sửa:     ' + (AUTO_FIX ? 'bật' : 'tắt'));
  console.log('  Giới hạn:               ' + `ngân sách ${DAILY_BUDGET_USD > 0 ? '$' + DAILY_BUDGET_USD + '/ngày/dự án' : 'không đặt (DAILY_BUDGET_USD)'} · tối đa ${STEP_TIMEOUT_MIN} phút/lượt agent${STEP_MAX_TURNS ? ` · ${STEP_MAX_TURNS} lượt/bước` : ''}`);
  console.log('  Trung tâm điều hành:    http://localhost:' + PORT + '/control');
  console.log('  Trình duyệt của agent:  ' + (!PLAYWRIGHT_MCP ? 'tắt (PLAYWRIGHT_MCP=off)' : PLAYWRIGHT_HEADED ? 'HIỆN cửa sổ (PLAYWRIGHT_HEADED=on)' : 'chạy ẩn (headless)'));
  console.log('  Claude token:           ' + (tokens.current() ? `đang dùng "${tokens.current().label}"` : 'CHƯA CÓ - điền vào .env hoặc thêm trong app'));
  console.log('');
});
