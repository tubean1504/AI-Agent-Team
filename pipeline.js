// Bộ điều phối đội agent: mỗi thành viên là một session Claude riêng, bàn giao bằng tài liệu.
//
//  BA (spec) → Leader (thiết kế hệ thống + DB + API + plan) → Backend ‖ Frontend (build)
//  → Frontend (tích hợp) → Tester (test) → [Leader triage → Dev fix → Tester retest] × MAX_ROUNDS
//  → DevOps (Docker: mysql + backend + frontend, chạy thử) → Leader (summary)
//
// Trạng thái lưu ở docs/features/<slug>/pipeline.json để dừng/tiếp tục được bất cứ lúc nào.
'use strict';

const fs = require('fs');
const path = require('path');

const STAGES = ['ba', 'design', 'build', 'integrate', 'test', 'fixloop', 'deploy', 'summary'];
const LABEL = { ba: 'BA', leader: 'Leader', backend: 'Backend', frontend: 'Frontend', tester: 'Tester', devops: 'DevOps' };
const OPEN = new Set(['open', 'reopened']);

class StageError extends Error {}

function slugify(text) {
  const base = String(text)
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return `${new Date().toISOString().slice(0, 10)}-${base || 'feature'}`;
}

module.exports = function createPipeline({ workspace, templateDir, maxRounds = 3, deploy = true }) {
  const featuresDir = path.join(workspace, 'docs', 'features');
  const dirOf = slug => path.join(featuresDir, slug);
  const relDir = slug => `docs/features/${slug}`;
  const statePath = slug => path.join(dirOf(slug), 'pipeline.json');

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

  function latest() {
    if (!fs.existsSync(featuresDir)) return null;
    let best = null;
    for (const d of fs.readdirSync(featuresDir)) {
      const s = load(d);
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

  // ---------- đọc bugs.md ----------
  function parseBugs(slug) {
    const f = path.join(dirOf(slug), 'bugs.md');
    if (!fs.existsSync(f)) return [];
    const field = (block, name) => {
      const m = block.match(new RegExp(`^\\s*[-*]\\s*\\**${name}\\**\\s*:\\s*\\**\\s*([^\\n*]+)`, 'mi'));
      return m ? m[1].trim() : '';
    };
    return fs.readFileSync(f, 'utf8').split(/^#{2,3}\s+(?=BUG-)/m).slice(1).map(block => {
      const id = (block.match(/^(BUG-\d+)/) || [])[1] || 'BUG-?';
      const status = (field(block, 'Status').match(/[A-Za-z]+/) || ['open'])[0].toLowerCase();
      const assignee = (field(block, 'Assignee').toLowerCase().match(/backend|frontend/) || [''])[0];
      const title = block.split('\n')[0].replace(/^BUG-\d+\s*[:\-–]?\s*/, '').trim();
      return { id, status, assignee, title };
    });
  }
  const bugCount = slug => {
    const bugs = parseBugs(slug);
    const by = s => bugs.filter(b => s(b.status)).length;
    return { total: bugs.length, open: by(s => OPEN.has(s) || s === 'assigned' || s === 'fixed'), verified: by(s => s === 'verified') };
  };

  // ---------- chạy một bước cho một thành viên ----------
  function buildPrompt(st, agent, key, body) {
    const dir = relDir(st.slug);
    const first = !st.sessions[agent];
    return [
      first ? `# VAI TRÒ CỦA BẠN (${LABEL[agent]})\n\n${roleText(agent)}\n\n---\n` : '',
      `# NHIỆM VỤ: bước "${key}"${st.round ? ` (vòng sửa lỗi ${st.round}/${maxRounds})` : ''}`,
      `Vai trò: ${agent} · Thư mục tài liệu: ${dir}/`,
      st.resumed ? '\n(TIẾP TỤC) Lần trước bước này bị gián đoạn. Kiểm tra những gì đã có rồi làm nốt, không làm lại từ đầu.\n' : '',
      body,
      '',
      `Nhắc lại: bạn làm việc trong session riêng; chỉ làm phần việc của ${LABEL[agent]}; trao đổi với đồng đội qua tài liệu trong ${dir}/ (đúng tên file); không gọi subagent. Kết thúc bằng tóm tắt 3–6 dòng.`,
    ].filter(Boolean).join('\n');
  }

  async function runStage(ctx, st, agent, key, title, body, expect = []) {
    const doneKey = `${key}:${agent}:${st.round || 0}`;
    if (st.completed[doneKey]) {
      ctx.send({ type: 'stage', key, agent, status: 'skip', title, round: st.round });
      return;
    }
    ctx.send({ type: 'stage', key, agent, status: 'run', title, round: st.round });
    const r = await ctx.runAgent({
      agent, sessionId: st.sessions[agent],
      prompt: buildPrompt(st, agent, key, body),
      extraArgs: ['--disallowedTools', 'Task'],
    });
    if (r.sessionId) st.sessions[agent] = r.sessionId;
    const missing = expect.filter(f => !fs.existsSync(f.startsWith('@/') ? path.join(workspace, f.slice(2)) : path.join(dirOf(st.slug), f)));
    const ok = r.ok && !missing.length;
    if (ok) st.completed[doneKey] = true;
    save(st);
    ctx.send({ type: 'stage', key, agent, status: ok ? 'done' : 'error', title, round: st.round, missing, files: ok ? expect.filter(f => !f.startsWith('@/')) : [], rootFiles: ok ? expect.filter(f => f.startsWith('@/')).map(f => f.slice(2)) : [], dir: relDir(st.slug) });
    if (r.stopped) throw new StageError('Đã dừng theo yêu cầu');
    if (!ok) {
      throw new StageError(missing.length
        ? `${LABEL[agent]} chưa tạo đủ tài liệu: ${missing.join(', ')}`
        : `${LABEL[agent]} dừng giữa chừng ở bước "${title}"`);
    }
  }

  async function parallel(tasks) {
    const res = await Promise.allSettled(tasks);
    const fail = res.find(r => r.status === 'rejected');
    if (fail) throw fail.reason;
  }

  // ---------- các bước ----------
  const STEP = {
    async ba(ctx, st) {
      await runStage(ctx, st, 'ba', 'ba', 'Phân tích yêu cầu → spec.md + sơ đồ spec',
        'Đọc task.md và codebase hiện có. Viết spec.md theo mẫu trong vai trò (đủ AC, main case, edge case, dữ liệu & rule nghiệp vụ). Sau đó dùng skill `mermaid-diagrams` vẽ spec-diagram.md (tổng quan chức năng, luồng nghiệp vụ, màn hình & điều hướng, vòng đời trạng thái, tuần tự) để người dùng review nhanh.',
        ['spec.md', 'spec-diagram.md']);
    },
    async design(ctx, st) {
      await runStage(ctx, st, 'leader', 'design', 'Thiết kế hệ thống, database, API, chia việc',
        'Đọc spec.md, spec-diagram.md và codebase. Dùng skill `system-design`, `database-design`, `mermaid-diagrams` để viết: system-design.md, db-design.md, db-diagram.md (sơ đồ quan hệ database: ERD đầy đủ + giải thích quan hệ), api-contract.md, plan.md (chia việc Backend/Frontend theo nhóm tính năng).',
        ['system-design.md', 'db-design.md', 'db-diagram.md', 'api-contract.md', 'plan.md']);
    },
    async build(ctx, st) {
      await parallel([
        runStage(ctx, st, 'backend', 'build', 'Xây API + database + unit test',
          'Đọc spec.md, system-design.md, db-design.md, api-contract.md và phần Backend trong plan.md. Xây backend + unit test, chạy test, viết handoff-backend.md.',
          ['handoff-backend.md']),
        runStage(ctx, st, 'frontend', 'build', 'Xây giao diện (mock API) + unit test',
          'Đọc spec.md, system-design.md, api-contract.md và phần Frontend trong plan.md. Xây giao diện dùng mock theo api-contract, unit test main case, viết handoff-frontend.md.',
          ['handoff-frontend.md']),
      ]);
    },
    async integrate(ctx, st) {
      await runStage(ctx, st, 'frontend', 'integrate', 'Ghép giao diện với API thật',
        'Đọc handoff-backend.md. Tắt mock, gắn API thật, chạy thử từng main case. Lỗi frontend tự sửa; lỗi nghi do backend/contract ghi vào bugs.md đúng mẫu trong CLAUDE.md (Status: Open, Reporter: frontend). Cập nhật handoff-frontend.md.');
    },
    async test(ctx, st) {
      await runStage(ctx, st, 'tester', 'test', 'Viết test case + kiểm thử',
        'Đọc spec.md, api-contract.md, handoff-backend.md, handoff-frontend.md. Viết testcases.md, chạy test, viết test-report.md. Mỗi lỗi thêm vào bugs.md đúng mẫu (Status: Open, Reporter: tester).',
        ['testcases.md', 'test-report.md']);
    },
    async fixloop(ctx, st) {
      for (;;) {
        if (st.fixStep === 'check') {
          // Bug chưa xong: Open/Reopened (cần Leader phân tích), Assigned (chưa sửa), Fixed (chưa kiểm lại)
          const bugs = parseBugs(st.slug);
          const pending = bugs.filter(b => OPEN.has(b.status) || b.status === 'assigned' || b.status === 'fixed');
          if (!pending.length) {
            ctx.send({ type: 'note', agent: 'tester', tone: 'good', text: st.round ? 'Tất cả bug đã được xác nhận sửa xong 🎉' : 'Không phát hiện bug 🎉' });
            break;
          }
          if (st.round >= maxRounds) {
            ctx.send({ type: 'note', agent: 'leader', tone: 'error', text: `Đã hết ${maxRounds} vòng sửa lỗi, còn ${pending.length} bug chưa xong (${pending.map(b => b.id).join(', ')}). Leader sẽ ghi vào báo cáo.` });
            break;
          }
          st.round++;
          st.fixStep = bugs.some(b => OPEN.has(b.status)) ? 'triage'
            : bugs.some(b => b.status === 'assigned') ? 'fix' : 'retest';
          save(st);
          ctx.send({ type: 'round', round: st.round, max: maxRounds, bugs: pending.map(b => `${b.id} ${b.title} [${b.status}]`) });
        }
        if (st.fixStep === 'triage') {
          const open = parseBugs(st.slug).filter(b => OPEN.has(b.status)).map(b => b.id);
          await runStage(ctx, st, 'leader', 'triage', `Phân tích root cause ${open.join(', ')}`,
            `Phân tích các bug Open/Reopened trong bugs.md: ${open.join(', ')}. Với mỗi bug: tìm root cause có bằng chứng (đọc code, log, tái hiện nếu cần), điền Root cause, Assignee (backend hoặc frontend), Fix guidance, đổi Status: Assigned. Nếu cần đổi api-contract.md thì cập nhật và ghi rõ. Viết triage-round-${st.round}.md.`,
            [`triage-round-${st.round}.md`]);
          st.fixStep = 'fix';
          save(st);
        }
        if (st.fixStep === 'fix') {
          const groups = { backend: [], frontend: [] };
          for (const b of parseBugs(st.slug)) if (b.status === 'assigned' && groups[b.assignee]) groups[b.assignee].push(b.id);
          const tasks = Object.entries(groups).filter(([, ids]) => ids.length).map(([agent, ids]) =>
            runStage(ctx, st, agent, 'fix', `Sửa ${ids.join(', ')}`,
              `Sửa các bug được Leader giao cho bạn trong bugs.md: ${ids.join(', ')} (Status: Assigned, Assignee: ${agent}). Đọc Root cause và Fix guidance; tái hiện, sửa, thêm test; điền Fix note và đổi Status: Fixed. Chạy lại test. Không sửa bug của người khác.`));
          if (!tasks.length) {
            ctx.send({ type: 'note', agent: 'leader', tone: 'error', text: 'Leader chưa assign bug nào (thiếu "Status: Assigned" + "Assignee"). Dừng vòng sửa lỗi.' });
            st.fixStep = 'check';
            save(st);
            break;
          }
          ctx.send({ type: 'assign', round: st.round, backend: groups.backend, frontend: groups.frontend });
          await parallel(tasks);
          st.fixStep = 'retest';
          save(st);
        }
        if (st.fixStep === 'retest') {
          const fixed = parseBugs(st.slug).filter(b => b.status === 'fixed').map(b => b.id);
          await runStage(ctx, st, 'tester', 'retest', `Kiểm thử lại ${fixed.join(', ') || 'các bug đã sửa'}`,
            `Kiểm thử lại các bug Status: Fixed trong bugs.md: ${fixed.join(', ') || '(xem bugs.md)'}. Đạt → Verified, chưa đạt → Reopened (kèm bằng chứng ở mục Retest). Chạy lại regression main case; lỗi mới thêm bug Status: Open. Cập nhật test-report.md (mục "Vòng ${st.round}").`);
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
        `Viết summary.md theo vai trò (phần TỔNG KẾT). Thống kê bug: tổng ${c.total}, đã xác nhận ${c.verified}, còn mở ${c.open}.`,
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

  return { create, load, latest, execute, parseBugs, runDevops, STAGES };
};
