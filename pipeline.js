// Bộ điều phối đội agent: mỗi thành viên là một session Claude riêng, bàn giao bằng tài liệu.
//
//  BA (spec) → Leader (thiết kế hệ thống + DB + API + plan) → Backend ‖ Frontend (build)
//  → Frontend (tích hợp) → Tester (test) → [Leader triage → Dev fix → Tester retest] × MAX_ROUNDS
//  → DevOps (Docker: mysql + backend + frontend, chạy thử) → Leader (summary)
//
// Sau mỗi bước công cụ TỰ KIỂM TRA (verify): đủ tài liệu, tài liệu không rỗng, file bug đúng định dạng,
// và chạy test/build thật (quality gate). Chưa đạt → trả lại cho chính agent đó sửa (tối đa GATE_RETRIES lần).
// Trước mỗi bước lưu checkpoint (kho git riêng .aidt-git) để có thể quay lại.
// Trạng thái lưu ở docs/features/<slug>/pipeline.json để dừng/tiếp tục được bất cứ lúc nào.
'use strict';

const fs = require('fs');
const path = require('path');
const bugsOf = require('./bugs');
const lessonsOf = require('./lessons');

const STAGES = ['ba', 'design', 'build', 'integrate', 'test', 'fixloop', 'deploy', 'summary'];
const LABEL = { ba: 'BA', leader: 'Leader', backend: 'Backend', frontend: 'Frontend', tester: 'Tester', devops: 'DevOps' };
const OPEN = new Set(['open', 'reopened']);
const PENDING = new Set(['open', 'reopened', 'assigned', 'fixed']);
const MIN_DOC_BYTES = 80;

class StageError extends Error {}

function slugify(text) {
  const base = String(text)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return `${new Date().toISOString().slice(0, 10)}-${base || 'feature'}`;
}

module.exports = function createPipeline({
  workspace, templateDir, maxRounds = 10, deploy = true,
  gate = 'strict', gateRetries = 1, gateTimeoutMin = 10, reopenLimit = 3, contextReset = 120000,
  osLabel = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform] || process.platform,
}) {
  // maxRounds = 0 → không giới hạn số vòng (vẫn có chốt bug bị mở lại quá reopenLimit lần)
  const roundCap = st => (st.roundLimit ?? (maxRounds > 0 ? maxRounds : Infinity));
  const capText = st => (Number.isFinite(roundCap(st)) ? `/${roundCap(st)}` : '');
  const featuresDir = path.join(workspace, 'docs', 'features');
  const dirOf = slug => path.join(featuresDir, slug);
  const relDir = slug => `docs/features/${slug}`;
  const statePath = slug => path.join(dirOf(slug), 'pipeline.json');
  const bugs = slug => bugsOf(dirOf(slug));
  // Bài học sau khi sửa bug (docs/lessons/BE-xxx.json, FE-xxx.json), dùng chung mọi tính năng
  const lessons = lessonsOf(workspace);
  const lessonBlock = (owners, opts) => {
    const d = lessons.digest(owners, opts);
    return d.count ? d.text : '(chưa có bài học nào)';
  };

  function roleText(agent) {
    for (const base of [path.join(workspace, '.claude', 'roles'), path.join(templateDir, '.claude', 'roles')]) {
      const f = path.join(base, `${agent}.md`);
      if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
    }
    return `Bạn là ${LABEL[agent] || agent} của đội.`;
  }

  function save(st) {
    st.updatedAt = new Date().toISOString();
    fs.writeFileSync(statePath(st.slug), JSON.stringify(st, null, 2));
  }

  function load(slug) {
    if (!/^[\w.-]+$/.test(String(slug || ''))) return null;
    try { return JSON.parse(fs.readFileSync(statePath(slug), 'utf8')); } catch { return null; }
  }

  // Liệt kê mọi tính năng, kể cả thư mục cũ chưa có pipeline.json (đánh dấu legacy, không tiếp tục được)
  function list() {
    if (!fs.existsSync(featuresDir)) return [];
    return fs.readdirSync(featuresDir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => {
      const s = load(e.name);
      if (s) return { slug: s.slug, task: s.task, status: s.status, stage: s.stage, updatedAt: s.updatedAt };
      const t = path.join(featuresDir, e.name, 'task.md');
      return { slug: e.name, task: fs.existsSync(t) ? fs.readFileSync(t, 'utf8').replace(/^#.*\n+/, '').split('\n')[0].slice(0, 200) : '', status: 'legacy', stage: null,
        updatedAt: fs.statSync(path.join(featuresDir, e.name)).mtime.toISOString() };
    }).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  function latest() {
    let best = null;
    for (const it of list()) {
      if (it.status === 'legacy') continue;
      const s = load(it.slug);
      if (s && (!best || s.updatedAt > best.updatedAt)) best = s;
    }
    return best;
  }

  function create(task, user) {
    let slug = slugify(task);
    for (let i = 2; fs.existsSync(dirOf(slug)); i++) slug = `${slugify(task)}-${i}`;
    fs.mkdirSync(dirOf(slug), { recursive: true });
    fs.writeFileSync(path.join(dirOf(slug), 'task.md'),
      `# Yêu cầu\n\n${task}\n\n---\nNgười yêu cầu: ${user?.username || 'không rõ'} · Thời gian: ${new Date().toLocaleString('vi-VN')}\n`);
    const st = {
      slug, task, user: user?.username || null, status: 'new', stage: STAGES[0],
      round: 0, fixStep: 'check', sessions: {}, completed: {}, createdAt: new Date().toISOString(),
    };
    save(st);
    return st;
  }

  // ---------- bug (bugs/*.json; bugs.md tự sinh) ----------
  const parseBugs = slug => bugs(slug).list();
  const bugCount = slug => {
    const all = parseBugs(slug);
    return {
      total: all.length,
      open: all.filter(b => PENDING.has(b.status)).length,
      verified: all.filter(b => b.status === 'verified').length,
      wontfix: all.filter(b => b.status === 'wontfix').length,
    };
  };

  // ---------- quality gate: lệnh kiểm tra thật cho backend/ và frontend/ ----------
  function gateCommands(part) {
    const custom = path.join(workspace, '.aidt', 'gates.json');
    if (fs.existsSync(custom)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(custom, 'utf8'));
        if (Array.isArray(cfg[part])) return { dir: cfg.dirs?.[part] || part, cmds: cfg[part].map(String), source: '.aidt/gates.json' };
      } catch (e) { return { dir: part, cmds: [], error: `.aidt/gates.json lỗi định dạng: ${e.message}` }; }
    }
    const has = f => fs.existsSync(path.join(workspace, part, f));
    const cmds = [], sources = [], pre = [];
    // Rust
    if (has('Cargo.toml')) { cmds.push('cargo test'); sources.push('Cargo.toml'); }
    // PHP / Laravel
    if (has('composer.json')) {
      let cs = {};
      try { cs = JSON.parse(fs.readFileSync(path.join(workspace, part, 'composer.json'), 'utf8')).scripts || {}; } catch (e) { return { dir: part, cmds: [], error: `${part}/composer.json lỗi định dạng: ${e.message}` }; }
      if (!has('vendor')) pre.push('composer install --no-interaction --no-progress');
      if (has('artisan')) cmds.push('php artisan test');
      else if (cs.test) cmds.push('composer test');
      sources.push('composer.json');
    }
    // Node
    if (has('package.json')) {
      let scripts = {};
      try { scripts = JSON.parse(fs.readFileSync(path.join(workspace, part, 'package.json'), 'utf8')).scripts || {}; } catch (e) { return { dir: part, cmds: [], error: `${part}/package.json lỗi định dạng: ${e.message}` }; }
      const node = [];
      if (scripts.test && !/no test specified/i.test(scripts.test)) node.push('npm test');
      if (part === 'frontend' && scripts.build) node.push('npm run build');
      if (node.length && !has('node_modules')) pre.push('npm install --no-audit --no-fund');
      cmds.push(...node);
      sources.push('package.json');
    }
    return { dir: part, cmds, pre, source: sources.map(s => `${part}/${s}`).join(', ') };
  }

  async function runGates(ctx, st, parts) {
    const problems = [], lines = [];
    for (const part of parts) {
      const g = gateCommands(part);
      if (g.error) { problems.push(g.error); continue; }
      if (!g.cmds.length) { lines.push(`- ${part}: không có lệnh test/build để chạy (bỏ qua)`); continue; }
      const cwd = path.join(workspace, g.dir);
      if (!fs.existsSync(cwd)) { lines.push(`- ${part}: chưa có thư mục ${g.dir}/ (bỏ qua)`); continue; }
      for (const p of g.pre || []) {
        ctx.send({ type: 'note', agent: part, text: `🚦 Cài thư viện cho ${g.dir}/ trước khi kiểm tra (${p})…` });
        await ctx.exec(p, { cwd, timeoutMs: gateTimeoutMin * 60e3 });
      }
      for (const cmd of g.cmds) {
        ctx.send({ type: 'note', agent: part, text: `🚦 Kiểm tra tự động: \`${cmd}\` trong ${g.dir}/` });
        const r = await ctx.exec(cmd, { cwd, timeoutMs: gateTimeoutMin * 60e3, env: { CI: 'true', FORCE_COLOR: '0' } });
        if (r.stopped) throw new StageError('Đã dừng theo yêu cầu');
        const ok = r.code === 0;
        lines.push(`- ${ok ? '✅' : '❌'} \`${cmd}\` trong ${g.dir}/ → ${r.timedOut ? `quá ${gateTimeoutMin} phút` : `mã ${r.code}`}`);
        ctx.send({ type: 'note', agent: part, tone: ok ? 'good' : 'error', text: `${ok ? '✅ Đạt' : '❌ Chưa đạt'}: \`${cmd}\` (${g.dir}/)` });
        if (!ok) {
          const tail = String(r.out || '').replace(/\x1b\[[0-9;]*m/g, '').slice(-3500);
          if (/is not recognized as an internal|command not found|not found in PATH|ENOENT/i.test(tail)) {
            problems.push(`Máy chưa cài công cụ để chạy \`${cmd}\` (lỗi môi trường, không phải lỗi code). Ghi rõ vào handoff phần mềm cần cài và link chính thức; người dùng cài xong bấm Tiếp tục. Log:\n\`\`\`\n${tail.slice(-800)}\n\`\`\``);
            break;
          }
          problems.push(`Lệnh \`${cmd}\` trong \`${g.dir}/\` ${r.timedOut ? `chạy quá ${gateTimeoutMin} phút (script test có đang ở chế độ watch không?)` : `thất bại (mã ${r.code})`}.\nLog cuối:\n\`\`\`\n${tail}\n\`\`\``);
          break;
        }
      }
    }
    const report = path.join(dirOf(st.slug), 'gate-report.md');
    const head = fs.existsSync(report) ? '' : '# Kiểm tra tự động (quality gate)\n\nCông cụ tự chạy test/build sau mỗi bước. File này do công cụ ghi.\n';
    fs.appendFileSync(report, `${head}\n## ${new Date().toLocaleString('vi-VN')}${st.round ? ` · vòng ${st.round}` : ''}\n${lines.join('\n')}\n`);
    return problems;
  }

  // ---------- kiểm tra kết quả một bước ----------
  async function verify(ctx, st, agent, key, expect, opts, startedAt) {
    const problems = [];
    for (const f of expect) {
      const p = f.startsWith('@/') ? path.join(workspace, f.slice(2)) : path.join(dirOf(st.slug), f);
      const name = f.startsWith('@/') ? f.slice(2) : f;
      if (!fs.existsSync(p)) { problems.push(`Thiếu file \`${name}\``); continue; }
      if (fs.statSync(p).size < MIN_DOC_BYTES) problems.push(`File \`${name}\` gần như trống (dưới ${MIN_DOC_BYTES} byte)`);
    }
    for (const f of opts.fresh || []) {
      const p = path.join(dirOf(st.slug), f);
      if (!fs.existsSync(p) || fs.statSync(p).mtimeMs < startedAt - 1000) problems.push(`Chưa cập nhật \`${f}\` trong bước này`);
    }
    const b = bugs(st.slug);
    const { bugs: allBugs, problems: bugProblems } = b.read();
    problems.push(...bugProblems.map(p => `File bug sai định dạng: ${p}`));
    // Bước fix: mỗi bug được giao phải đã sửa (fixed) và có đánh giá ảnh hưởng (skill impact-analysis)
    for (const id of opts.fixBugs || []) {
      const bug = allBugs.find(x => x.id === id);
      if (!bug) { problems.push(`Không tìm thấy bugs/${id}.json`); continue; }
      if (bug.status !== 'fixed') { problems.push(`${id}: chưa đổi "status": "fixed" (đang là "${bug.status}"). Chưa sửa được thì ghi rõ lý do trong "fixNote" và vẫn phải xử lý`); continue; }
      const im = bug.impact;
      if (!im || typeof im !== 'object') { problems.push(`${id}: thiếu "impact" (đánh giá ảnh hưởng theo skill impact-analysis)`); continue; }
      if (!['low', 'medium', 'high'].includes(String(im.risk || '').toLowerCase())) problems.push(`${id}: "impact.risk" phải là low, medium hoặc high`);
      if (!Array.isArray(im.retestCases) || !im.retestCases.length) problems.push(`${id}: "impact.retestCases" phải liệt kê test case Tester cần chạy lại`);
      if (!Array.isArray(im.changed) || !im.changed.length) problems.push(`${id}: "impact.changed" phải liệt kê file/hàm đã sửa`);
      // Bài học: đã đối chiếu bài học cũ, rà chỗ lỗi tương tự, tạo/cập nhật bài học (docs/lessons/HUONG-DAN.md)
      problems.push(...lessons.checkBug(bug, st.slug, agent));
    }
    if (opts.fixBugs?.length) {
      problems.push(...lessons.formatProblems(agent));
      try { lessons.render(); } catch {}
    }
    b.render();
    if (opts.gate?.length && gate !== 'off' && !problems.length) {
      const gp = await runGates(ctx, st, opts.gate);
      if (gp.length && gate === 'warn') {
        ctx.send({ type: 'note', agent, tone: 'error', text: `⚠️ Kiểm tra tự động chưa đạt nhưng QUALITY_GATE=warn nên vẫn đi tiếp. Xem gate-report.md.` });
      } else problems.push(...gp);
    }
    return problems;
  }

  // ---------- chạy một bước cho một thành viên ----------
  function buildPrompt(st, agent, key, body) {
    const dir = relDir(st.slug);
    const first = !st.sessions[agent];
    const renewed = first && st.resets?.[agent];
    return [
      first ? `# VAI TRÒ CỦA BẠN (${LABEL[agent]})\n\n${roleText(agent)}\n\n---\n` : '',
      renewed ? `(SESSION MỚI để tiết kiệm token) Bạn đã làm các bước trước của tính năng này trong session cũ; mọi kết quả đã nằm trong tài liệu ở ${dir}/ và trong code. Chỉ đọc lại những file cần cho bước này (đọc theo đoạn/Grep khi file lớn), không đọc lại toàn bộ dự án.\n` : '',
      `# NHIỆM VỤ: bước "${key}"${st.round ? ` (vòng sửa lỗi ${st.round}${capText(st)})` : ''}`,
      `Vai trò: ${agent} · Thư mục tài liệu: ${dir}/ · Máy: ${osLabel} (dùng lệnh phù hợp hệ điều hành này)`,
      st.resumed ? '\n(TIẾP TỤC) Lần trước bước này bị gián đoạn. Kiểm tra những gì đã có rồi làm nốt, không làm lại từ đầu.\n' : '',
      body,
      '',
      `Nhắc lại: bạn làm việc trong session riêng; chỉ làm phần việc của ${LABEL[agent]}; trao đổi với đồng đội qua tài liệu trong ${dir}/ (đúng tên file; bug là các file ${dir}/bugs/BUG-xxx.json theo mẫu trong CLAUDE.md, không sửa bugs.md); không gọi subagent. Công cụ sẽ tự kiểm tra kết quả (tài liệu, file bug, test/build) sau bước này. Kết thúc bằng tóm tắt 3–6 dòng.`,
    ].filter(Boolean).join('\n');
  }

  async function runStage(ctx, st, agent, key, title, body, expect = [], opts = {}) {
    const doneKey = `${key}:${agent}:${st.round || 0}`;
    const finish = (status, extra = {}) => ctx.send({ type: 'stage', key, agent, status, title, round: st.round, dir: relDir(st.slug), ...extra });
    if (st.completed[doneKey]) { finish('skip'); return; }
    finish('run');
    if (ctx.checkpoint) ctx.checkpoint(`trước ${key}/${agent}${st.round ? ` vòng ${st.round}` : ''} · ${st.slug}`);
    // Tối ưu token: session đã quá lớn → mở session mới cho bước này (tài liệu bàn giao đủ để làm tiếp)
    st.ctx = st.ctx || {};
    if (contextReset > 0 && st.sessions[agent] && (st.ctx[agent] || 0) > contextReset) {
      ctx.send({ type: 'note', agent, text: `♻️ Session của ${LABEL[agent]} đã ~${Math.round(st.ctx[agent] / 1000)}k token, mở session mới cho bước này để tiết kiệm token (đọc lại tài liệu cần thiết).` });
      st.resets = st.resets || {};
      st.resets[agent] = (st.resets[agent] || 0) + 1;
      st.sessions[agent] = null;
      st.ctx[agent] = 0;
      save(st);
    }
    const startedAt = Date.now();
    let prompt = buildPrompt(st, agent, key, body);
    for (let attempt = 0; ; attempt++) {
      const r = await ctx.runAgent({ agent, sessionId: st.sessions[agent], prompt, extraArgs: ['--disallowedTools', 'Task'] });
      if (r.sessionId) st.sessions[agent] = r.sessionId;
      if (r.ctxTokens) st.ctx[agent] = r.ctxTokens;
      save(st);
      if (r.stopped) { finish('error'); throw new StageError('Đã dừng theo yêu cầu'); }
      if (!r.ok) { finish('error'); throw new StageError(`${LABEL[agent]} dừng giữa chừng ở bước "${title}"`); }
      const problems = await verify(ctx, st, agent, key, expect, opts, startedAt);
      if (!problems.length) break;
      if (attempt >= gateRetries) {
        finish('error', { missing: problems.map(p => p.split('\n')[0]) });
        throw new StageError(`${LABEL[agent]} chưa đạt kiểm tra tự động ở bước "${title}": ${problems.map(p => p.split('\n')[0]).join(' · ')}`);
      }
      ctx.send({ type: 'gate_retry', agent, attempt: attempt + 1, max: gateRetries, problems: problems.map(p => p.split('\n')[0]) });
      prompt = [
        `# KIỂM TRA TỰ ĐỘNG CHƯA ĐẠT (bước "${key}"${st.round ? `, vòng sửa lỗi ${st.round}${capText(st)}` : ''}, lần sửa ${attempt + 1}/${gateRetries})`,
        `Vai trò: ${agent} · Thư mục tài liệu: ${relDir(st.slug)}/`,
        'Công cụ vừa kiểm tra kết quả bước của bạn và thấy các vấn đề sau:',
        ...problems.map(p => `- ${p}`),
        '',
        'Hãy sửa cho đạt (đọc log, tìm nguyên nhân, sửa code/tài liệu, tự chạy lại lệnh kiểm tra). Không đổi script test sang bỏ qua test hoặc xoá test để cho qua.',
        'Kết thúc bằng tóm tắt 3–6 dòng.',
      ].join('\n');
    }
    // Checkpoint SAU bước: thay đổi trong commit này đúng là việc của bước này (trang lịch sử agent dựa vào nhãn này)
    if (ctx.checkpoint) ctx.checkpoint(`sau ${key}/${agent}${st.round ? ` vòng ${st.round}` : ''} · ${st.slug}`);
    st.completed[doneKey] = true;
    save(st);
    finish('done', { files: expect.filter(f => !f.startsWith('@/')), rootFiles: expect.filter(f => f.startsWith('@/')).map(f => f.slice(2)) });
  }

  async function parallel(tasks) {
    const res = await Promise.allSettled(tasks);
    const fail = res.find(r => r.status === 'rejected');
    if (fail) throw fail.reason;
  }

  // Lỗi hay lặp lại (bài học gặp ≥ 2 lần) → nhắc dev tránh ngay khi viết code mới
  const repeatHint = agent => {
    const d = lessons.digest([agent], { onlyRepeat: true, maxChars: 3000 });
    return d.count ? `\n\nLỖI HAY LẶP LẠI của ${LABEL[agent]} (từ bài học ở docs/lessons/), tránh mắc lại khi viết code:\n${d.text}` : '';
  };

  const BUG_HOW = (dir, who) => `Mỗi lỗi là một file mới \`${dir}/bugs/BUG-xxx.json\` (số tiếp theo sau các file đã có) đúng mẫu trong CLAUDE.md, \`"status": "open"\`, \`"reporter": "${who}"\`.`;

  // ---------- các bước ----------
  const STEP = {
    async ba(ctx, st) {
      await runStage(ctx, st, 'ba', 'ba', 'Phân tích yêu cầu → spec.md + sơ đồ spec',
        'Đọc task.md và codebase hiện có. Viết spec.md theo mẫu trong vai trò (đủ AC, main case, edge case, dữ liệu & rule nghiệp vụ). Sau đó dùng skill `mermaid-diagrams` vẽ spec-diagram.md (tổng quan chức năng, luồng nghiệp vụ, màn hình & điều hướng, vòng đời trạng thái, tuần tự) để người dùng review nhanh.',
        ['spec.md', 'spec-diagram.md']);
    },
    async design(ctx, st) {
      await runStage(ctx, st, 'leader', 'design', 'Thiết kế hệ thống, database, API, chia việc',
        'Đọc spec.md, spec-diagram.md và codebase. Dùng skill `system-design`, `database-design`, `mermaid-diagrams` để viết: system-design.md, db-design.md, db-diagram.md (sơ đồ quan hệ database: ERD đầy đủ + giải thích quan hệ), api-contract.md, plan.md (chia việc Backend/Frontend theo nhóm tính năng). Trong plan.md ghi rõ lệnh test của mỗi phần (script `test` chạy một lần rồi thoát, công cụ sẽ tự chạy để kiểm tra).',
        ['system-design.md', 'db-design.md', 'db-diagram.md', 'api-contract.md', 'plan.md']);
    },
    async build(ctx, st) {
      await parallel([
        runStage(ctx, st, 'backend', 'build', 'Xây API + database + unit test',
          'Đọc spec.md, system-design.md, db-design.md, api-contract.md và phần Backend trong plan.md. Xây backend + unit test, chạy test cho pass, viết handoff-backend.md.' + repeatHint('backend'),
          ['handoff-backend.md'], { gate: ['backend'] }),
        runStage(ctx, st, 'frontend', 'build', 'Xây giao diện (mock API) + unit test',
          'Đọc spec.md, system-design.md, api-contract.md và phần Frontend trong plan.md. Xây giao diện dùng mock theo api-contract, unit test main case, đảm bảo `npm test` và `npm run build` pass, viết handoff-frontend.md.' + repeatHint('frontend'),
          ['handoff-frontend.md'], { gate: ['frontend'] }),
      ]);
    },
    async integrate(ctx, st) {
      await runStage(ctx, st, 'frontend', 'integrate', 'Ghép giao diện với API thật',
        `Đọc handoff-backend.md. Tắt mock, gắn API thật, chạy thử từng main case. Lỗi frontend tự sửa; lỗi nghi do backend/contract thì báo bug. ${BUG_HOW(relDir(st.slug), 'frontend')} Cập nhật handoff-frontend.md (mục "Tích hợp").`,
        ['handoff-frontend.md'], { fresh: ['handoff-frontend.md'], gate: ['frontend'] });
    },
    async test(ctx, st) {
      await runStage(ctx, st, 'tester', 'test', 'Viết test case + kiểm thử',
        `Đọc spec.md, api-contract.md, handoff-backend.md, handoff-frontend.md. Viết testcases.md, chạy test, viết test-report.md. ${BUG_HOW(relDir(st.slug), 'tester')}`,
        ['testcases.md', 'test-report.md']);
    },
    async fixloop(ctx, st) {
      // Vòng lặp: Tester báo bug → Leader phân tích + giao → Dev sửa + đánh giá ảnh hưởng → Tester test lại theo đánh giá
      // → còn bug (mở lại hoặc bug mới) thì quay lại Leader. Dừng khi HẾT bug.
      // Chốt an toàn: quá số vòng (MAX_FIX_ROUNDS) hoặc một bug bị mở lại quá REOPEN_LIMIT lần → tạm dừng chờ bạn,
      // bấm "Tiếp tục quy trình" để chạy tiếp.
      st.reopens = st.reopens || {};
      if (st.resumed) {
        if (st.round >= roundCap(st) && Number.isFinite(roundCap(st))) st.roundLimit = st.round + Math.max(1, maxRounds || 1);
        for (const id of st.stalled || []) st.reopens[id] = 0;
        st.stalled = [];
        save(st);
      }
      const dir = relDir(st.slug);
      for (;;) {
        if (st.fixStep === 'check') {
          // Bug chưa xong: open/reopened (cần Leader phân tích), assigned (chưa sửa), fixed (chưa kiểm lại)
          const all = parseBugs(st.slug);
          const pending = all.filter(b => PENDING.has(b.status));
          if (!pending.length) {
            ctx.send({ type: 'note', agent: 'tester', tone: 'good', text: st.round ? `Tất cả bug đã được xác nhận sửa xong sau ${st.round} vòng 🎉` : 'Không phát hiện bug 🎉' });
            break;
          }
          const stalled = Object.entries(st.reopens).filter(([id, n]) => n >= reopenLimit && pending.some(b => b.id === id)).map(([id]) => id);
          if (stalled.length) {
            st.stalled = stalled;
            save(st);
            ctx.send({ type: 'note', agent: 'leader', tone: 'error', text: `⏸ ${stalled.join(', ')} đã bị mở lại ${reopenLimit} lần. Tạm dừng để bạn xem (đọc bugs/, impact-round-*.md, triage-round-*.md). Có thể nhắn Trợ lý hướng xử lý, rồi bấm Tiếp tục.` });
            throw new StageError(`${stalled.join(', ')} bị mở lại ${reopenLimit} lần, cần bạn xem trước khi chạy tiếp`);
          }
          if (st.round >= roundCap(st)) {
            ctx.send({ type: 'note', agent: 'leader', tone: 'error', text: `⏸ Đã chạy ${st.round} vòng sửa lỗi, còn ${pending.length} bug (${pending.map(b => b.id).join(', ')}). Bấm Tiếp tục để chạy thêm.` });
            throw new StageError(`Đã hết ${st.round} vòng sửa lỗi, còn ${pending.length} bug chưa xong`);
          }
          st.round++;
          st.fixStep = all.some(b => OPEN.has(b.status)) ? 'triage'
            : all.some(b => b.status === 'assigned') ? 'fix' : 'retest';
          save(st);
          ctx.send({ type: 'round', round: st.round, max: Number.isFinite(roundCap(st)) ? roundCap(st) : null, bugs: pending.map(b => `${b.id} ${b.title} [${b.status}${st.reopens[b.id] ? `, mở lại ${st.reopens[b.id]} lần` : ''}]`) });
        }
        if (st.fixStep === 'triage') {
          const open = parseBugs(st.slug).filter(b => OPEN.has(b.status));
          const reopened = open.filter(b => b.status === 'reopened').map(b => `${b.id} (mở lại ${st.reopens[b.id] || 1} lần)`);
          await runStage(ctx, st, 'leader', 'triage', `Phân tích root cause ${open.map(b => b.id).join(', ')}`,
            `Phân tích các bug open/reopened trong ${dir}/bugs/: ${open.map(b => b.id).join(', ')}. Với mỗi bug: tìm root cause có bằng chứng (đọc code, log, tái hiện nếu cần), điền "rootCause", "assignee" (backend hoặc frontend), "fixGuidance", đổi "status": "assigned" (hoặc "wontfix" kèm lý do nếu chấp nhận không sửa). Nếu cần đổi api-contract.md thì cập nhật và ghi rõ.` +
            (reopened.length ? ` Bug bị MỞ LẠI: ${reopened.join(', ')}: đọc "retest" của Tester và impact-round-${st.round - 1}-*.md để xác định sửa sai hướng hay đánh giá ảnh hưởng bỏ sót, ghi rõ trong fixGuidance.` : '') +
            ` Đối chiếu với BÀI HỌC đã có (docs/lessons/, bản đầy đủ trong file JSON); bug giống bài học nào thì ghi id bài học (vd BE-003) và cách sửa đã biết vào "fixGuidance":\n${lessonBlock(['backend', 'frontend'], { maxChars: 4000 })}\n` +
            ` Viết triage-round-${st.round}.md.`,
            [`triage-round-${st.round}.md`]);
          const still = parseBugs(st.slug).filter(b => OPEN.has(b.status)).map(b => b.id);
          if (still.length) ctx.send({ type: 'note', agent: 'leader', tone: 'error', text: `Leader chưa xử lý: ${still.join(', ')} (vẫn open/reopened), sẽ xem lại ở vòng sau.` });
          st.fixStep = 'fix';
          save(st);
        }
        if (st.fixStep === 'fix') {
          const groups = { backend: [], frontend: [] };
          for (const b of parseBugs(st.slug)) if (b.status === 'assigned' && groups[b.assignee]) groups[b.assignee].push(b.id);
          // Ghi nhớ bug giao cho ai ở vòng này (để resume giữa chừng vẫn kiểm tra đúng)
          st.assigned = st.assigned || {};
          if (!st.assigned[st.round]) st.assigned[st.round] = groups;
          const plan = st.assigned[st.round];
          save(st);
          lessons.ensureGuide();
          const tasks = Object.entries(plan).filter(([, ids]) => ids.length).map(([agent, ids]) =>
            runStage(ctx, st, agent, 'fix', `Sửa ${ids.join(', ')} + đánh giá ảnh hưởng`,
              `Sửa các bug Leader giao cho bạn: ${ids.map(id => `${dir}/bugs/${id}.json`).join(', ')} ("status": "assigned", "assignee": "${agent}"). Đọc rootCause và fixGuidance; tái hiện, sửa, thêm test; điền "fixNote" và đổi "status": "fixed". Chạy lại test. Không sửa bug của người khác.\n` +
              `TRƯỚC KHI SỬA, làm theo hướng dẫn bài học ${lessons.guide} (đọc một lần): (1) đối chiếu từng bug với BÀI HỌC đã có dưới đây (đọc file docs/lessons/<id>.json nếu nghi giống); (2) rà code tìm chỗ khác bị lỗi tương tự (Grep theo dấu hiệu/từ khoá) và sửa luôn trong phạm vi code của bạn.\n` +
              `Bài học hiện có của bạn (lỗi lặp nhiều ở trên):\n${lessonBlock([agent], { maxChars: 5000 })}\n` +
              `SAU KHI SỬA: tạo bài học mới (id tiếp theo: ${lessons.nextId(agent)}) hoặc cập nhật bài học giống (tăng "occurrences", thêm "${st.slug}/BUG-xxx" vào "bugs", bổ sung dấu hiệu/phòng tránh), và điền "lessonCheck" (similar, action, lesson, sameIssueElsewhere, note) vào từng file bug đã sửa. Không sửa docs/lessons/lessons.md (công cụ tự sinh).\n` +
              `SAU KHI SỬA: dùng skill \`impact-analysis\` để đánh giá ảnh hưởng: viết ${dir}/impact-round-${st.round}-${agent}.md và điền "impact" (risk, changed, affected, contractChanged, retestCases, report) vào từng file bug đã sửa. Tester sẽ test lại dựa trên đánh giá này.`,
              [`impact-round-${st.round}-${agent}.md`], { gate: [agent], fixBugs: ids }));
          if (!tasks.length) {
            const anyFixed = parseBugs(st.slug).some(b => b.status === 'fixed');
            if (!anyFixed) {
              ctx.send({ type: 'note', agent: 'leader', tone: 'error', text: 'Leader chưa giao bug nào ("status": "assigned" + "assignee"). Quay lại để Leader xử lý.' });
              st.fixStep = 'check';
              save(st);
              continue;
            }
          } else {
            ctx.send({ type: 'assign', round: st.round, backend: plan.backend, frontend: plan.frontend });
            await parallel(tasks);
          }
          st.fixStep = 'retest';
          save(st);
        }
        if (st.fixStep === 'retest') {
          const fixedBugs = parseBugs(st.slug).filter(b => b.status === 'fixed');
          const fixed = fixedBugs.map(b => b.id);
          const impactFiles = ['backend', 'frontend'].map(a => `impact-round-${st.round}-${a}.md`).filter(f => fs.existsSync(path.join(dirOf(st.slug), f)));
          const plan = fixedBugs.map(b => `  - ${b.id} [rủi ro ${b.impact?.risk || '?'}${b.impact?.contractChanged ? ', ĐỔI CONTRACT' : ''}]: chạy lại ${(b.impact?.retestCases || []).join(', ') || '(dev chưa ghi, tự xác định)'}`).join('\n');
          await runStage(ctx, st, 'tester', 'retest', `Kiểm thử lại ${fixed.join(', ') || 'các bug đã sửa'} theo đánh giá ảnh hưởng`,
            `Kiểm thử lại các bug "status": "fixed" trong ${dir}/bugs/: ${fixed.join(', ') || '(xem thư mục bugs/)'}.\n` +
            `Đánh giá ảnh hưởng của dev: ${impactFiles.map(f => `${dir}/${f}`).join(', ') || '(không có file)'}. Tóm tắt test cần chạy lại:\n${plan}\n` +
            `Ưu tiên rủi ro high → medium → low; bug đổi contract thì test cả phía bên kia. Đạt → "verified", chưa đạt → "reopened" (kèm bằng chứng ở "retest"). Chạy thêm regression main case; lỗi mới thì ${BUG_HOW(dir, 'tester')} Cập nhật test-report.md (mục "Vòng ${st.round}", có bảng TC chạy lại theo đánh giá ảnh hưởng).`,
            [], { fresh: ['test-report.md'] });
          // Đếm số lần mỗi bug bị mở lại (để phát hiện vòng lặp không tiến triển)
          const after = parseBugs(st.slug);
          for (const id of fixed) if (after.find(b => b.id === id)?.status === 'reopened') st.reopens[id] = (st.reopens[id] || 0) + 1;
          const fresh = after.filter(b => b.status === 'open').map(b => b.id);
          const re = fixed.filter(id => after.find(b => b.id === id)?.status === 'reopened');
          const ok = fixed.filter(id => after.find(b => b.id === id)?.status === 'verified');
          ctx.send({ type: 'note', agent: 'tester', tone: re.length || fresh.length ? 'error' : 'good',
            text: `Vòng ${st.round}: đạt ${ok.length}${ok.length ? ` (${ok.join(', ')})` : ''} · mở lại ${re.length}${re.length ? ` (${re.join(', ')})` : ''} · bug mới ${fresh.length}${fresh.length ? ` (${fresh.join(', ')})` : ''}${re.length || fresh.length ? ' → chuyển Leader phân tích' : ''}` });
          st.fixStep = 'check';
          save(st);
        }
      }
    },
    async deploy(ctx, st) {
      if (!deploy) {
        ctx.send({ type: 'note', agent: 'devops', text: 'Bỏ qua bước Docker (DOCKER_DEPLOY=off).' });
        return;
      }
      await runStage(ctx, st, 'devops', 'deploy', 'Đóng gói Docker (MySQL + Backend + Frontend) và chạy thử',
        'Dùng skill `docker-deploy`. Đọc system-design.md, db-design.md, handoff-backend.md, handoff-frontend.md và code. Tạo/cập nhật ở thư mục gốc dự án: docker-compose.yml (mysql, backend, frontend), backend/Dockerfile, frontend/Dockerfile, frontend/nginx.conf, .dockerignore, .env.example, .env, .gitattributes, DEPLOY.md. Nếu máy có Docker: chạy `docker compose up -d --build`, kiểm tra mọi service healthy, gọi thử /api/health và trang chủ, để container chạy sẵn. Viết deploy-report.md (kết quả, URL truy cập, thay đổi code nếu có).',
        ['@/docker-compose.yml', '@/DEPLOY.md', 'deploy-report.md']);
    },
    async summary(ctx, st) {
      const c = bugCount(st.slug);
      await runStage(ctx, st, 'leader', 'summary', 'Tổng kết → summary.md',
        `Viết summary.md theo vai trò (phần TỔNG KẾT). Thống kê bug: tổng ${c.total}, đã xác nhận ${c.verified}, không sửa (wontfix) ${c.wontfix}, còn mở ${c.open}. Kết quả kiểm tra tự động ở gate-report.md.`,
        ['summary.md']);
    },
  };

  async function execute(ctx, st) {
    ctx.send({ type: 'pipeline', slug: st.slug, dir: relDir(st.slug), task: st.task, stage: st.stage, round: st.round, resumed: Boolean(st.resumed) });
    try {
      for (let i = Math.max(0, STAGES.indexOf(st.stage)); i < STAGES.length; i++) {
        st.stage = STAGES[i];
        st.status = 'running';
        save(st);
        await STEP[st.stage](ctx, st);
        st.resumed = false;
      }
      st.status = 'done';
      st.stage = 'done';
      save(st);
      if (ctx.checkpoint) ctx.checkpoint(`xong tính năng · ${st.slug}`);
      ctx.send({ type: 'pipeline_end', status: 'done', slug: st.slug, dir: relDir(st.slug), bugs: bugCount(st.slug) });
    } catch (e) {
      st.status = ctx.stopped() ? 'stopped' : 'error';
      st.error = e.message;
      st.resumed = false;
      save(st);
      ctx.send({ type: 'pipeline_end', status: st.status, slug: st.slug, dir: relDir(st.slug), error: e.message });
      if (!(e instanceof StageError)) throw e;
    }
  }

  // DevOps chạy riêng (nút "Build & chạy bằng AI" trong màn hình Docker), không thuộc tính năng nào.
  // Session DevOps lưu ở docs/devops.json để lần sau nhớ việc đã làm.
  async function runDevops(ctx, note) {
    const stateFile = path.join(workspace, 'docs', 'devops.json');
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    let ds = {};
    try { ds = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
    const first = !ds.sessionId;
    ctx.send({ type: 'stage', key: 'docker', agent: 'devops', status: 'run', title: 'Dựng/cập nhật Docker cho toàn dự án và chạy thử' });
    if (ctx.checkpoint) ctx.checkpoint('trước DevOps dựng Docker');
    const prompt = [
      first ? `# VAI TRÒ CỦA BẠN (DevOps)\n\n${roleText('devops')}\n\n---\n` : '',
      '# NHIỆM VỤ: dựng hoặc cập nhật môi trường Docker cho TOÀN BỘ dự án hiện tại, rồi chạy thử.',
      'Dùng skill `docker-deploy`. Đọc code trong backend/, frontend/ và tài liệu mới nhất trong docs/features/ (system-design, db-design, handoff).',
      'Tạo/cập nhật: docker-compose.yml, Dockerfile, nginx.conf, .dockerignore, .env.example, .env, .gitattributes, DEPLOY.md.',
      'Nếu máy có Docker: `docker compose up -d --build`, kiểm tra healthy, gọi thử /api/health và trang chủ, để container chạy sẵn.',
      'Viết docs/deploy-report.md (kết quả, URL truy cập, thay đổi code nếu có).',
      note ? `\nGhi chú của người dùng: ${note}` : '',
      '\nKết thúc bằng tóm tắt 3–6 dòng, ghi rõ URL mở app.',
    ].filter(Boolean).join('\n');
    const r = await ctx.runAgent({ agent: 'devops', prompt, sessionId: ds.sessionId, extraArgs: ['--disallowedTools', 'Task'] });
    if (r.sessionId) { ds.sessionId = r.sessionId; ds.updatedAt = new Date().toISOString(); fs.writeFileSync(stateFile, JSON.stringify(ds, null, 2)); }
    const ok = r.ok && fs.existsSync(path.join(workspace, 'docker-compose.yml'));
    ctx.send({ type: 'stage', key: 'docker', agent: 'devops', status: ok ? 'done' : 'error', title: 'Dựng/cập nhật Docker cho toàn dự án và chạy thử',
      files: [], rootFiles: ok ? ['docker-compose.yml', 'DEPLOY.md', 'docs/deploy-report.md'].filter(f => fs.existsSync(path.join(workspace, f))) : [], dir: '' });
    ctx.send({ type: 'docker_changed' });
  }

  return { create, load, latest, list, execute, parseBugs, runDevops, STAGES };
};
