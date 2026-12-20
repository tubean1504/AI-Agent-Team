// Lịch sử làm việc của từng agent (trang /agent): tài liệu hiện tại, lịch sử thay đổi, các lần làm việc.
//  - Tổng quan: đọc tài liệu trong docs/features/<slug>/ (spec, thiết kế, handoff, test case) + thống kê code.
//  - Lịch sử thay đổi: kho checkpoint riêng <WORKSPACE>/.aidt-git. Mỗi commit "[aidt] trước <bước>/<agent>" hoặc
//    "[aidt] sau <bước>/<agent>" đánh dấu ranh giới một bước, nên thay đổi trong commit kế tiếp là việc của bước đó.
//  - Các lần làm việc: đọc sự kiện "stage"/"result" trong logs/run-*.ndjson.
// Chỉ đọc, không ghi gì. Không cần thư viện ngoài.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const lessonsOf = require('./lessons');
const bugsOf = require('./bugs');
const usage = require('./analyze-usage'); // costDeltas/costOf: chi phí riêng từng lần chạy

const VIEWS = {
  ba:       { docs: ['spec.md', 'spec-diagram.md'], track: ['spec.md', 'spec-diagram.md'], main: 'spec.md' },
  leader:   { docs: ['system-design.md', 'db-design.md', 'db-diagram.md', 'api-contract.md', 'plan.md'],
              track: ['system-design.md', 'db-design.md', 'db-diagram.md', 'api-contract.md', 'plan.md'], main: 'system-design.md' },
  backend:  { docs: ['handoff-backend.md'], code: 'backend', main: 'handoff-backend.md' },
  frontend: { docs: ['handoff-frontend.md'], code: 'frontend', main: 'handoff-frontend.md' },
  tester:   { docs: ['testcases.md', 'test-report.md'], track: ['testcases.md', 'test-report.md'], trackDirs: ['tests'], main: 'testcases.md' },
};
const AGENTS = Object.keys(VIEWS);
const DEVS = new Set(['backend', 'frontend']);
const MAX_DOC = 300 * 1024;
const MAX_DIFF = 400 * 1024;
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'coverage', '.git', '.next', 'target', 'storage', 'playwright-report', 'test-results']);
const CODE_EXT = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.vue', '.php', '.py', '.rs', '.go', '.java', '.kt', '.cs', '.rb',
  '.css', '.scss', '.html', '.sql', '.json', '.yml', '.yaml']);
const NO_SECRETS = [':(exclude,glob)**/.env', ':(exclude,glob)**/.env.*'];
const SLUG_RE = /^[\w.-]+$/;

// ---------- test case (bảng markdown hoặc tiêu đề "### TC-01 ...") ----------
const TC_ID = /^TC[\s_-]?(?:[A-Z]+[-_])*\d+[\w.-]*$/i; // TC-01, TC_12, TC-LOGIN-03 (cần có số: "TC-ID" là tiêu đề cột)
const splitRow = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
const isSep = cells => cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c.replace(/\s/g, '')));

function parseTestcases(text) {
  const lines = String(text || '').split(/\r?\n/);
  const tables = [];
  let headers = null, cur = null;
  const push = (hdr, cells) => {
    if (!cur || cur.headers !== hdr) { cur = { headers: hdr, rows: [] }; tables.push(cur); }
    cur.rows.push(cells);
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (l.startsWith('|')) {
      const cells = splitRow(l);
      if (isSep(cells)) continue;
      const next = (lines[i + 1] || '').trim();
      if (next.startsWith('|') && isSep(splitRow(next))) { headers = cells; cur = null; continue; }
      const id = (cells[0] || '').replace(/[*`]/g, '').trim();
      if (TC_ID.test(id)) {
        cells[0] = id;
        if (!headers) headers = cells.map((_, k) => (k ? `Cột ${k + 1}` : 'TC-ID'));
        push(headers, cells);
      }
      continue;
    }
    const m = l.match(/^(?:#{2,6}\s*|[-*]\s+)\**`?(TC[\s_-]?[\w-]+)`?\**\s*[:.\-–—)]?\s*(.*)$/i);
    if (m && TC_ID.test(m[1])) push(HEADING_HDR, [m[1], m[2].replace(/\*\*/g, '')]);
  }
  const ids = new Map();
  for (const t of tables) for (const r of t.rows) {
    let key = r[0], n = 2;
    while (ids.has(key)) key = `${r[0]} (#${n++})`;
    ids.set(key, r.join(' | '));
  }
  return { tables, ids, count: ids.size };
}
const HEADING_HDR = ['TC-ID', 'Nội dung'];

function diffTestcases(prevText, curText) {
  const a = parseTestcases(prevText).ids, b = parseTestcases(curText).ids;
  const added = [], removed = [], changed = [];
  for (const [id, row] of b) { if (!a.has(id)) added.push(id); else if (a.get(id) !== row) changed.push(id); }
  for (const id of a.keys()) if (!b.has(id)) removed.push(id);
  return { added, removed, changed, total: b.size };
}

// ---------- nhãn checkpoint ----------
function parseLabel(subject) {
  const s = String(subject || '').replace(/^\[aidt\]\s*/, '');
  let m = s.match(/^(trước|sau) ([\w-]+)\/([\w-]+)(?: vòng (\d+))? · (.+)$/);
  if (m) return { phase: m[1], key: m[2], agent: m[3], round: Number(m[4] || 0), slug: m[5].trim() };
  if (/^trước Trợ lý/.test(s)) return { phase: 'trước', key: 'chat', agent: 'assistant', text: s.replace(/^trước Trợ lý:?\s*/, '') };
  if (/^trước DevOps/.test(s)) return { phase: 'trước', key: 'docker', agent: 'devops' };
  m = s.match(/^xong tính năng · (.+)$/);
  if (m) return { phase: 'xong', slug: m[1].trim() };
  return { text: s };
}

// Hai kho checkpoint: code ở <WORKSPACE>/.aidt-git; tài liệu của đội (ngoài dự án) ở <DOCS>/.aidt-git, đường dẫn trong kho
// tài liệu tính từ <DOCS> (features/<slug>/spec.md). Backend/Frontend xem kho code; BA/Leader/Tester xem kho tài liệu.
module.exports = function createHistory({ workspace, docsDir = path.join(workspace, 'docs'), logsDir, pipeline, projectId = null }) {
  const REPOS = {
    code: { gitDir: path.join(workspace, '.aidt-git'), tree: workspace, feat: 'docs/features' },
    docs: { gitDir: path.join(docsDir, '.aidt-git'), tree: docsDir, feat: 'features' },
  };
  // Dự án cũ chưa chuyển tài liệu ra ngoài (docsDir nằm trong workspace) → tài liệu vẫn ở kho code
  const docsInside = path.resolve(docsDir).toLowerCase().startsWith(path.resolve(workspace).toLowerCase() + path.sep);
  const repoOf = agent => (VIEWS[agent].code || docsInside ? REPOS.code : REPOS.docs);
  const featuresDir = path.join(docsDir, 'features');

  function git(args, repo = REPOS.code, timeout = 20000) {
    const r = spawnSync('git', ['-c', 'core.quotepath=false', `--git-dir=${repo.gitDir}`, `--work-tree=${repo.tree}`, ...args],
      { cwd: repo.tree, encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024 });
    if (r.error) return { ok: false, out: '', error: r.error.code === 'ENOENT' ? 'Máy chưa cài Git nên không có lịch sử checkpoint.' : r.error.message };
    return { ok: r.status === 0, out: r.stdout || '', error: String(r.stderr || '').trim() };
  }

  // Toàn bộ commit (cache theo HEAD)
  const commitCache = new Map();   // kho → { head, map }
  function allCommits(repo) {
    const head = git(['rev-parse', 'HEAD'], repo);
    if (!head.ok) return { error: head.error || 'Kho checkpoint chưa có commit nào.' };
    const h = head.out.trim();
    if (commitCache.get(repo)?.head === h) return { map: commitCache.get(repo).map };
    const r = git(['log', '--format=%H%x1f%P%x1f%aI%x1f%s'], repo);
    if (!r.ok) return { error: r.error };
    const map = new Map();
    for (const line of r.out.split('\n')) {
      if (!line.trim()) continue;
      const [hash, parents, date, subject] = line.split('\x1f');
      map.set(hash, { hash, parent: (parents || '').split(' ')[0] || null, date, subject });
    }
    commitCache.set(repo, { head: h, map });
    return { map };
  }

  function attribute(c, map) {
    const own = parseLabel(c.subject);
    if (own.phase === 'sau') return { agent: own.agent, key: own.key, round: own.round, slug: own.slug };
    if (!c.parent) return { baseline: true };
    const p = map.get(c.parent);
    const pl = p ? parseLabel(p.subject) : {};
    if (pl.phase === 'trước') return { agent: pl.agent, key: pl.key, round: pl.round || 0, slug: pl.slug || null, text: pl.text };
    return { agent: null, outside: true };
  }

  function specs(agent, slug) {
    const v = VIEWS[agent];
    if (v.code) return [v.code, ...NO_SECRETS];
    const feat = repoOf(agent).feat;
    const base = slug ? `${feat}/${slug}` : null;
    const out = (v.track || []).map(f => (base ? `${base}/${f}` : `:(glob)${feat}/*/${f}`));
    for (const d of v.trackDirs || []) out.push(base ? `${base}/${d}` : `:(glob)${feat}/*/${d}/**`);
    return out;
  }

  // File này có thuộc phạm vi của agent không (chặn xem diff file ngoài phạm vi)
  function belongs(agent, file, slug) {
    const v = VIEWS[agent];
    if (/(^|\/)\.env(\.|$)/.test(file)) return false;
    if (v.code) return file === v.code || file.startsWith(v.code + '/');
    const feat = repoOf(agent).feat;
    const m = file.startsWith(feat + '/') ? file.slice(feat.length + 1).match(/^([\w.-]+)\/(.+)$/) : null;
    if (!m || (slug && m[1] !== slug)) return false;
    return (v.track || []).includes(m[2]) || (v.trackDirs || []).some(d => m[2].startsWith(d + '/'));
  }

  function history(agent, slug) {
    const repo = repoOf(agent);
    if (!fs.existsSync(repo.gitDir)) {
      return { available: false, reason: 'Chưa có kho checkpoint (.aidt-git). Lịch sử sẽ được ghi từ lần chạy tới (cần cài Git, GIT_CHECKPOINT không tắt).', commits: [] };
    }
    const all = allCommits(repo);
    if (all.error) return { available: false, reason: all.error, commits: [] };
    const r = git(['log', '-n', '200', '--format=%x1e%H', '--numstat', '--', ...specs(agent, slug)], repo);
    if (!r.ok) return { available: false, reason: r.error || 'Không đọc được lịch sử git.', commits: [] };
    const commits = [];
    for (const chunk of r.out.split('\x1e')) {
      const lines = chunk.split('\n').filter(Boolean);
      if (!lines.length) continue;
      const c = all.map.get(lines[0].trim());
      if (!c) continue;
      const files = [];
      for (const l of lines.slice(1)) {
        const [a, d, ...p] = l.split('\t');
        const file = p.join('\t');
        if (!file || !belongs(agent, file.includes(' => ') ? file.split(' => ').pop().replace(/[{}]/g, '') : file, slug)) continue;
        files.push({ path: file, add: a === '-' ? null : Number(a), del: d === '-' ? null : Number(d) });
      }
      if (!files.length) continue;
      const by = attribute(c, all.map);
      // Backend ‖ Frontend chạy song song: thay đổi trong thư mục của mình là việc của mình
      if (VIEWS[agent].code && DEVS.has(by.agent)) by.agent = agent;
      const item = {
        hash: c.hash, short: c.hash.slice(0, 7), date: c.date, label: c.subject.replace(/^\[aidt\]\s*/, ''), by,
        add: files.reduce((s, f) => s + (f.add || 0), 0), del: files.reduce((s, f) => s + (f.del || 0), 0),
        fileCount: files.length, files: files.slice(0, 200),
      };
      if (agent === 'tester' && commits.length < 60) {
        item.testcases = files.filter(f => /(^|\/)testcases\.md$/.test(f.path)).map(f => {
          const curText = git(['show', `${c.hash}:${f.path}`], repo);
          const prevText = c.parent ? git(['show', `${c.parent}:${f.path}`], repo) : { ok: false };
          return { path: f.path, ...diffTestcases(prevText.ok ? prevText.out : '', curText.ok ? curText.out : '') };
        });
      }
      commits.push(item);
    }
    return { available: true, commits, totalCheckpoints: all.map.size };
  }

  function diff(agent, commit, file, slug) {
    if (!VIEWS[agent]) throw new Error('Agent không hợp lệ');
    if (!/^[0-9a-f]{4,40}$/i.test(String(commit || ''))) throw new Error('Mã commit không hợp lệ');
    if (file && (/(^|\/)\.\.(\/|$)/.test(file) || file.startsWith(':') || !belongs(agent, file, slug))) throw new Error('File không thuộc phạm vi của agent này');
    const r = git(['show', '--format=', '--no-color', '--no-ext-diff', '-U3', commit, '--', ...(file ? [file] : specs(agent, slug))], repoOf(agent));
    if (!r.ok) throw new Error(r.error || 'Không đọc được thay đổi');
    return { text: r.out.length > MAX_DIFF ? r.out.slice(0, MAX_DIFF) + '\n… (đã cắt bớt, thay đổi quá dài)' : r.out };
  }

  // ---------- tổng quan ----------
  function readDoc(slug, name) {
    const p = path.join(featuresDir, slug, name);
    if (!fs.existsSync(p)) return null;
    const stat = fs.statSync(p);
    const content = stat.size > MAX_DOC ? fs.readFileSync(p, 'utf8').slice(0, MAX_DOC) + '\n\n… (file quá dài, đã cắt bớt)' : fs.readFileSync(p, 'utf8');
    return { name, path: `@docs/features/${slug}/${name}`, content, mtime: stat.mtime.toISOString(), size: stat.size };
  }

  function codeStats(dir) {
    const root = path.join(workspace, dir);
    if (!fs.existsSync(root)) return null;
    const byExt = new Map(), top = new Map();
    let files = 0, lines = 0, truncated = false;
    const walk = (d, first) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (files >= 8000) { truncated = true; return; }
        if (e.name.startsWith('.env')) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(p, first || e.name); continue; }
        if (!e.isFile()) continue;
        const ext = path.extname(e.name).toLowerCase();
        if (!CODE_EXT.has(ext) || e.name === 'package-lock.json' || e.name === 'composer.lock') continue;
        let n = 0;
        try { const st = fs.statSync(p); if (st.size < 512 * 1024) n = fs.readFileSync(p, 'utf8').split('\n').length; } catch {}
        files++; lines += n;
        const x = byExt.get(ext) || { ext, files: 0, lines: 0 }; x.files++; x.lines += n; byExt.set(ext, x);
        const t = first || '(gốc)'; top.set(t, (top.get(t) || 0) + 1);
      }
    };
    walk(root, null);
    return {
      files, lines, truncated,
      byExt: [...byExt.values()].sort((a, b) => b.lines - a.lines),
      dirs: [...top.entries()].map(([name, n]) => ({ name, files: n })).sort((a, b) => b.files - a.files),
    };
  }

  // Danh sách bug của tính năng + trạng thái + lịch sử đổi trạng thái (bugs/*.json), cho tab "Bug" của Tester
  function bugsView(slug) {
    if (!SLUG_RE.test(String(slug || '')) || !fs.existsSync(path.join(featuresDir, slug))) return { statuses: bugsOf.STATUSES, labels: bugsOf.STATUS_LABELS, problems: [], items: [] };
    const { bugs: list, problems } = bugsOf(path.join(featuresDir, slug)).read();
    const pick = ['id', 'title', 'status', 'severity', 'reporter', 'assignee', 'related', 'steps', 'rootCause', 'reproduce', 'fixGuidance', 'fixNote', 'impact', 'lessonCheck', 'retest', 'history'];
    return { slug, statuses: bugsOf.STATUSES, labels: bugsOf.STATUS_LABELS, problems,
      items: list.map(b => Object.fromEntries(pick.map(k => [k, k === 'history' ? (Array.isArray(b.history) ? b.history.slice(-30) : [])
        : typeof b[k] === 'string' ? b[k].slice(0, 2000) : b[k] ?? '']))) };
  }

  function overview(agent, slug) {
    const v = VIEWS[agent];
    const features = pipeline.list().filter(f => fs.existsSync(path.join(featuresDir, f.slug)));
    const hasDocs = f => v.docs.some(n => fs.existsSync(path.join(featuresDir, f.slug, n)));
    const withDocs = features.filter(hasDocs);
    // Các bản tài liệu chính theo từng tính năng (mỗi tính năng là một lần BA/Leader/Tester viết lại), mới nhất trước
    const versions = withDocs.map(f => {
      const p = path.join(featuresDir, f.slug, v.main);
      const st = fs.existsSync(p) ? fs.statSync(p) : null;
      return { slug: f.slug, task: f.task, status: f.status, file: v.main, mtime: st ? st.mtime.toISOString() : null, size: st ? st.size : 0 };
    }).sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
    const sel = (SLUG_RE.test(String(slug || '')) && features.some(f => f.slug === slug)) ? slug : (versions[0]?.slug || features[0]?.slug || null);
    const out = { features, slug: sel, docs: [], versions };
    if (sel) out.docs = v.docs.map(n => readDoc(sel, n)).filter(Boolean);
    // Tài liệu cả dự án (luồng "Phân tích dự án"), không thuộc tính năng nào: Leader = cấu trúc code, BA = spec tổng quan
    const projDoc = { leader: 'code-structure.md', ba: 'spec-overview.md' }[agent];
    if (projDoc) {
      const p = path.join(docsDir, 'overview', projDoc);
      if (fs.existsSync(p)) {
        const stat = fs.statSync(p);
        const raw = fs.readFileSync(p, 'utf8');
        out.docs.push({ name: projDoc, path: `@docs/overview/${projDoc}`, mtime: stat.mtime.toISOString(), size: stat.size,
          content: stat.size > MAX_DOC ? raw.slice(0, MAX_DOC) + '\n\n… (file quá dài, đã cắt bớt)' : raw });
      }
    }
    if (agent === 'tester') {
      const tc = out.docs.find(d => d.name === 'testcases.md');
      const parsed = parseTestcases(tc?.content || '');
      out.testcases = { tables: parsed.tables, count: parsed.count };
      if (sel) out.bugs = bugsView(sel);
    }
    if (v.code) out.code = codeStats(v.code);
    return out;
  }

  // ---------- các lần làm việc (từ log) ----------
  const logCache = new Map(); // file → { key, items }
  function parseLog(file, agent) {
    const st = fs.statSync(file);
    const key = `${agent}:${st.size}:${st.mtimeMs}`;
    const hit = logCache.get(file + '|' + agent);
    if (hit && hit.key === key) return hit.items;
    const items = [];
    let at = null, slug = null, open = null, user = null, project = 'default';
    const text = fs.readFileSync(file, 'utf8');
    const deltas = usage.costDeltas(logsDir); // total_cost_usd cộng dồn theo session
    const lines = text.split('\n');
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (!line.includes('"type":"stage"') && !line.includes('"type":"meta"') && !line.includes('"type":"pipeline"')
        && !line.includes('"type":"gate_retry"') && !(line.includes('"type":"result"') && line.includes(`"agent":"${agent}"`))) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      if (o.type === 'meta') { at = o.at; user = o.user || null; project = o.project || 'default'; continue; }
      if (o.type === 'pipeline') { slug = o.slug; continue; }
      if (o.agent !== agent) continue;
      if (o.type === 'stage') {
        if (o.status === 'run') {
          open = { at, slug, key: o.key, title: o.title, round: o.round || 0, status: 'run', durationMs: 0, cost: 0, turns: 0, retries: 0, user, project };
          items.push(open);
        } else if (o.status !== 'skip' && open && open.key === o.key) {
          open.status = o.status;
          if (o.missing?.length) open.missing = o.missing;
          open = o.status === 'done' || o.status === 'error' ? null : open;
        }
      } else if (o.type === 'result' && open) {
        open.durationMs += o.duration_ms || 0;
        open.cost += usage.costOf(deltas, file, li, o);
        open.turns += o.num_turns || 0;
      } else if (o.type === 'gate_retry' && open) open.retries++;
    }
    logCache.set(file + '|' + agent, { key, items });
    return items;
  }

  function work(agent) {
    if (!fs.existsSync(logsDir)) return [];
    const files = fs.readdirSync(logsDir).filter(f => /^run-.*\.ndjson$/.test(f)).sort().reverse();
    const out = [];
    for (const f of files) {
      // chỉ các lần làm việc của dự án đang chọn (log cũ không ghi dự án = dự án mặc định)
      try { out.push(...parseLog(path.join(logsDir, f), agent).filter(x => !projectId || x.project === projectId).reverse()); } catch {}
    }
    return out;
  }

  function agentHistory(agent, slug) {
    if (!VIEWS[agent]) throw new Error('Agent không hợp lệ');
    if (slug && !SLUG_RE.test(slug)) throw new Error('Tính năng không hợp lệ');
    const ov = overview(agent, slug);
    const scope = VIEWS[agent].code ? null : ov.slug; // code dùng chung cho mọi tính năng
    const out = { agent, ...ov, history: history(agent, scope), historyScope: scope, work: work(agent) };
    if (VIEWS[agent].code) {
      // Bài học sau khi sửa bug của dev này (docs/lessons/BE-xxx.json / FE-xxx.json), lỗi lặp nhiều lên trước
      const { lessons: all, problems } = lessonsOf(workspace, docsDir).read();
      out.lessons = {
        repeat: lessonsOf.REPEAT,
        items: all.filter(l => l.owner === agent).sort((a, b) => b.occurrences - a.occurrences || a.id.localeCompare(b.id)),
        problems: problems.filter(p => p.includes(`/${lessonsOf.OWNERS[agent]}-`)),
      };
    }
    return out;
  }

  return { agentHistory, diff, bugsView, AGENTS };
};

module.exports.parseTestcases = parseTestcases;
module.exports.diffTestcases = diffTestcases;
module.exports.parseLabel = parseLabel;
