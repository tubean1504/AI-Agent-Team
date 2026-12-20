#!/usr/bin/env node
// Đánh giá CHẤT LƯỢNG đội agent (khác analyze-usage.js chỉ đo chi phí/token).
// Đọc docs/features/*/pipeline.json, bugs/*.json, eval-result.json trong WORKSPACE + chi phí trong logs/run-*.ndjson,
// rồi gom theo "phiên bản" đội agent (toolVersion = hash của pipeline.js + vai trò + CLAUDE.md + rubric)
// để so sánh trước/sau mỗi lần sửa prompt, vai trò, model. Không cần thư viện, chỉ đọc (ghi logs/eval-report.md).
//   node eval.js                         # WORKSPACE lấy từ biến môi trường, mặc định ./workspace
//   node eval.js --workspace D:\du-an    # chỉ định thư mục dự án
//   node eval.js --json                  # in JSON
// Bộ case mẫu: eval/cases/<id>.json. Chạy một case: nhắn "/team [eval:<id>] <nội dung task trong file>".
'use strict';
const fs = require('fs');
const path = require('path');
const usage = require('./analyze-usage'); // costDeltas/costOf: chi phí riêng từng lần chạy

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const f1 = v => (v == null ? '-' : (Math.round(v * 10) / 10).toString());
const pct = v => (v == null ? '-' : `${Math.round(v * 100)}%`);
const usd = v => (v == null ? '-' : `$${v.toFixed(2)}`);
const cell = v => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

// Chi phí theo tính năng: dòng "pipeline" cho biết slug, các dòng "result" sau đó cộng vào slug đó
function costBySlug(root) {
  const logs = path.join(root, 'logs');
  const out = {};
  if (!fs.existsSync(logs)) return out;
  const deltas = usage.costDeltas(logs); // total_cost_usd cộng dồn theo session → lấy phần riêng mỗi lần
  for (const f of fs.readdirSync(logs).filter(x => /^run-.*\.ndjson$/.test(x))) {
    let slug = null;
    const lines = fs.readFileSync(path.join(logs, f), 'utf8').split('\n');
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (!line.includes('"pipeline') && !line.includes('"result"')) continue;
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (o.type === 'pipeline' && o.slug) slug = o.slug;
      else if (o.type === 'result' && slug && typeof o.total_cost_usd === 'number') {
        const c = out[slug] = out[slug] || { cost: 0, minutes: 0 };
        c.cost += usage.costOf(deltas, f, li, o);
        c.minutes += (o.duration_ms || 0) / 60000;
      }
    }
  }
  return out;
}

// docsDir: thư mục tài liệu của đội (ngoài dự án, project-docs/<dự án>/); không có → <WORKSPACE>/docs như bản cũ
function collect({ workspace, root, docsDir = path.join(workspace, 'docs') }) {
  const dir = path.join(docsDir, 'features');
  const costs = costBySlug(root);
  const rows = [];
  if (!fs.existsSync(dir)) return rows;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const fd = path.join(dir, e.name);
    const st = readJson(path.join(fd, 'pipeline.json'));
    if (!st) continue;
    const bugs = [];
    const bd = path.join(fd, 'bugs');
    if (fs.existsSync(bd)) for (const b of fs.readdirSync(bd).filter(x => /^BUG-.*\.json$/i.test(x))) { const j = readJson(path.join(bd, b)); if (j) bugs.push(j); }
    const ev = readJson(path.join(fd, 'eval-result.json'));
    const results = Array.isArray(ev?.results) ? ev.results : null;
    const m = st.metrics || {};
    rows.push({
      slug: st.slug, task: String(st.task || '').slice(0, 80), date: String(st.createdAt || '').slice(0, 10),
      version: st.toolVersion || '(cũ)', evalCase: st.evalCase || null, status: st.status, stage: st.stage,
      models: st.models || {}, rounds: st.round || 0,
      bugs: bugs.length, verified: bugs.filter(b => b.status === 'verified').length,
      open: bugs.filter(b => ['open', 'reopened', 'assigned', 'fixing', 'fixed', 'retesting'].includes(b.status)).length,
      reopens: Object.values(st.reopens || {}).reduce((a, b) => a + b, 0),
      gateRetries: m.gateRetries ?? null, reviewBa: m.review?.ba ?? null, reviewDesign: m.review?.design ?? null,
      acPass: results ? results.filter(r => r.pass === true).length : null, acTotal: results ? results.length : null,
      cost: costs[st.slug]?.cost ?? null, minutes: costs[st.slug]?.minutes ?? null,
    });
  }
  return rows.sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function summarize(rows) {
  const groups = {};
  for (const r of rows) (groups[r.version] = groups[r.version] || []).push(r);
  return Object.entries(groups).map(([version, rs]) => {
    const vals = k => rs.map(r => r[k]).filter(v => typeof v === 'number');
    const ac = rs.filter(r => r.acTotal);
    return {
      version, features: rs.length, from: rs[0].date, to: rs[rs.length - 1].date,
      doneRate: rs.filter(r => r.status === 'done').length / rs.length,
      rounds: avg(vals('rounds')), bugs: avg(vals('bugs')), reopens: avg(vals('reopens')), gateRetries: avg(vals('gateRetries')),
      reviewBa: avg(vals('reviewBa')), reviewDesign: avg(vals('reviewDesign')),
      acRate: ac.length ? ac.reduce((a, r) => a + r.acPass, 0) / ac.reduce((a, r) => a + r.acTotal, 0) : null,
      cost: avg(vals('cost')), minutes: avg(vals('minutes')),
    };
  });
}

function render(rows, groups, workspace) {
  const L = [];
  L.push('# Đánh giá chất lượng đội agent', '');
  L.push(`Tạo lúc ${new Date().toLocaleString('vi-VN')} · WORKSPACE: \`${workspace}\` · ${rows.length} tính năng`, '');
  L.push('> Chỉ số tốt: tỉ lệ hoàn thành và AC đạt **cao**; số vòng sửa, bug, bug mở lại, lần bị gate trả lại **thấp**; điểm reviewer **cao**; chi phí **thấp**.',
    '> So sánh công bằng nhất: chạy CÙNG một case trong `eval/cases/` trước và sau khi sửa (nhắn `/team [eval:<id>] <task>`). Chi phí lấy từ log (giữ 60 lượt gần nhất).', '');
  if (!rows.length) { L.push('Chưa có tính năng nào có pipeline.json.'); return L.join('\n'); }
  L.push('## Theo phiên bản đội agent', '');
  L.push('| Phiên bản | Số tính năng | Thời gian | Hoàn thành | Vòng sửa TB | Bug TB | Mở lại TB | Gate trả lại TB | Reviewer spec | Reviewer thiết kế | AC đạt | Chi phí TB | Phút TB |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const g of groups) L.push(`| ${g.version} | ${g.features} | ${g.from} → ${g.to} | ${pct(g.doneRate)} | ${f1(g.rounds)} | ${f1(g.bugs)} | ${f1(g.reopens)} | ${f1(g.gateRetries)} | ${f1(g.reviewBa)} | ${f1(g.reviewDesign)} | ${pct(g.acRate)} | ${usd(g.cost)} | ${f1(g.minutes)} |`);
  L.push('', '## Từng tính năng', '');
  L.push('| Ngày | Tính năng | Case | Phiên bản | Trạng thái | Vòng | Bug (xác nhận/còn) | Mở lại | Gate trả lại | Reviewer spec/TK | AC đạt | Chi phí | Model |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    const models = Object.entries(r.models).map(([a, m]) => `${a}:${String(m).replace(/^claude-/, '')}`).join(', ') || '-';
    L.push(`| ${r.date} | ${cell(r.task)} | ${r.evalCase || '-'} | ${r.version} | ${r.status}${r.status === 'done' ? '' : ` (${r.stage})`} | ${r.rounds} | ${r.bugs} (${r.verified}/${r.open}) | ${r.reopens} | ${r.gateRetries ?? '-'} | ${f1(r.reviewBa)}/${f1(r.reviewDesign)} | ${r.acTotal ? `${r.acPass}/${r.acTotal}` : '-'} | ${usd(r.cost)} | ${cell(models)} |`);
  }
  return L.join('\n') + '\n';
}

function build({ workspace, root = __dirname, write = true, docsDir }) {
  const rows = collect({ workspace, root, docsDir });
  const groups = summarize(rows);
  const markdown = render(rows, groups, workspace);
  const file = path.join(root, 'logs', 'eval-report.md');
  if (write) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, markdown); }
  return { file: path.relative(root, file).replace(/\\/g, '/'), markdown, groups, rows };
}

module.exports = { build, collect, summarize };

if (require.main === module) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--workspace');
  const workspace = path.resolve(i >= 0 && args[i + 1] ? args[i + 1] : process.env.WORKSPACE || path.join(__dirname, 'workspace'));
  // Thư mục tài liệu: --docs <thư mục>, không có thì tra projects.json theo thư mục dự án
  const j = args.indexOf('--docs');
  let docsDir = j >= 0 && args[j + 1] ? path.resolve(args[j + 1]) : null;
  if (!docsDir) {
    try {
      const prj = require('./projects')({ file: path.join(__dirname, 'projects.json'), root: __dirname, defaultPath: path.resolve(process.env.WORKSPACE || path.join(__dirname, 'workspace')) });
      docsDir = prj.list().find(p => path.resolve(p.path).toLowerCase() === workspace.toLowerCase())?.docs || null;
    } catch {}
  }
  const r = build({ workspace, docsDir: docsDir || undefined });
  if (args.includes('--json')) console.log(JSON.stringify({ groups: r.groups, rows: r.rows }, null, 2));
  else { console.log(r.markdown); console.log(`Đã ghi ${r.file}`); }
}
