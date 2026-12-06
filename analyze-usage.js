#!/usr/bin/env node
// Phân tích log các lượt chạy (logs/run-*.ndjson, doctor-*.ndjson) để tìm chỗ tốn token và việc lặp.
// Không cần thư viện. Dùng bởi Tool Doctor (skill token-optimizer) hoặc chạy tay:
//   node analyze-usage.js                 # 10 lượt gần nhất → logs/usage-report.md
//   node analyze-usage.js --last 30
//   node analyze-usage.js --file logs/run-2026-11-27T05-21-04.ndjson
//   node analyze-usage.js --json          # in JSON (để script khác dùng)
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const LOGS = path.join(ROOT, 'logs');
const args = process.argv.slice(2);
const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

const BIG_OUTPUT = 15000;        // ký tự: kết quả công cụ lớn (đọc file to, log npm dài...)
const CTX_WARN = 150000;         // token ngữ cảnh mỗi lượt: session phình to
const REPEAT_READ = 3;           // đọc cùng 1 file ≥ 3 lần trong 1 session
const REPEAT_CMD = 3;            // chạy cùng 1 lệnh ≥ 3 lần
const fmt = n => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n)));
const usd = n => '$' + (n || 0).toFixed(2);
const short = (s, n = 90) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const textOf = c => (Array.isArray(c) ? c.map(x => x.text || '').join('') : String(c || ''));

// Claude Code ghi total_cost_usd (và modelUsage) CỘNG DỒN theo session: khi --resume, mỗi dòng "result"
// là tổng từ đầu session, không phải chi phí của riêng lần đó. Cộng thẳng sẽ đếm trùng nhiều lần.
// costDeltas() đọc mọi log theo thứ tự thời gian, trả Map "<tên file>:<số dòng>" → chi phí riêng của lần đó
// (= tổng hiện tại − tổng lần trước của cùng session_id). `usage` trong dòng result vốn đã là số của riêng lần đó.
const costCache = { key: '', map: new Map() };
function costDeltas(logsDir = LOGS) {
  if (!fs.existsSync(logsDir)) return new Map();
  const files = fs.readdirSync(logsDir).filter(f => /^(run|doctor)-.*\.ndjson$/.test(f)).sort();
  const key = files.map(f => { const st = fs.statSync(path.join(logsDir, f)); return `${f}:${st.size}:${st.mtimeMs}`; }).join('|');
  if (costCache.key === key && costCache.dir === logsDir) return costCache.map;
  const last = new Map(), map = new Map();
  for (const f of files) {
    const lines = fs.readFileSync(path.join(logsDir, f), 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].includes('"type":"result"')) continue;
      let o; try { o = JSON.parse(lines[i]); } catch { continue; }
      if (o.type !== 'result' || typeof o.total_cost_usd !== 'number') continue;
      const total = o.total_cost_usd, sid = o.session_id;
      const prev = sid && last.has(sid) ? last.get(sid) : null;
      // lần đầu thấy session: không có mốc → lấy cả tổng; lượt 0 turn (lỗi/hạn mức) không tốn gì
      let d = prev === null ? total : total >= prev ? total - prev : total;
      if (!o.num_turns) d = 0;
      if (sid) last.set(sid, total);
      map.set(`${f}:${i}`, d);
    }
  }
  Object.assign(costCache, { key, dir: logsDir, map });
  return map;
}
// Chi phí riêng của dòng result thứ `i` trong file log `file` (không tìm thấy → dùng số Claude báo)
const costOf = (map, file, i, o) => { const v = map.get(`${path.basename(file)}:${i}`); return typeof v === 'number' ? v : (o.total_cost_usd || 0); };

function pickFiles() {
  if (arg('--file')) return [path.resolve(arg('--file'))];
  if (!fs.existsSync(LOGS)) return [];
  const all = fs.readdirSync(LOGS).filter(f => /^(run|doctor)-.*\.ndjson$/.test(f)).sort();
  return all.slice(-Number(arg('--last', 10))).map(f => path.join(LOGS, f));
}

function analyzeFile(file) {
  return analyzeText(fs.readFileSync(file, 'utf8'), path.relative(ROOT, file).replace(/\\/g, '/'));
}

function analyzeText(text, name) {
  const run = { file: name, kind: '', task: '', routed: null, results: [], tools: {},
    bigOutputs: [], failedCmds: {}, denials: [], guardBlocks: [], gateRetries: [], tokenSwitch: 0, rateLimit: 0, stages: {} };
  const stageOf = {};                 // agent → bước đang chạy
  const deltas = costDeltas();
  const lines = String(text).split('\n');
  const pendingTool = {};             // tool_use_id → {agent, name, key}
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const agent = o.agent || 'assistant';
    switch (o.type) {
      case 'meta': run.kind = o.kind; break;
      case 'pipeline': run.task = o.task || run.task; break;
      case 'routed': run.routed = o.kind; run.task = o.message; break;
      case 'stage': if (o.status === 'run') stageOf[o.agent] = `${o.key}${o.round ? ' v' + o.round : ''}`; break;
      case 'gate_retry': run.gateRetries.push({ agent: o.agent, problems: o.problems }); break;
      case 'token_switch': run.tokenSwitch++; break;
      case 'assistant': {
        for (const c of o.message?.content || []) {
          if (c.type !== 'tool_use') continue;
          const inp = c.input || {};
          const key = inp.file_path || inp.command || inp.pattern || inp.url || inp.query || inp.notebook_path || '';
          pendingTool[c.id] = { agent, name: c.name, key: short(key, 140) };
          const t = (run.tools[agent] = run.tools[agent] || { total: 0, byName: {}, reads: {}, cmds: {} });
          t.total++;
          t.byName[c.name] = (t.byName[c.name] || 0) + 1;
          if (c.name === 'Read' && key) t.reads[key] = (t.reads[key] || 0) + 1;
          if (c.name === 'Bash' && key) t.cmds[short(key, 140)] = (t.cmds[short(key, 140)] || 0) + 1;
        }
        break;
      }
      case 'user': {
        for (const c of o.message?.content || []) {
          if (c.type !== 'tool_result') continue;
          const p = pendingTool[c.tool_use_id] || { agent, name: '?', key: '' };
          const txt = textOf(c.content);
          if (txt.length > BIG_OUTPUT) run.bigOutputs.push({ agent: p.agent, tool: p.name, key: p.key, chars: txt.length, stage: stageOf[p.agent] });
          if (c.is_error && p.name === 'Bash') run.failedCmds[`${p.agent}|${p.key}`] = (run.failedCmds[`${p.agent}|${p.key}`] || 0) + 1;
          if (/\[AI Dev Team guard\]/.test(txt)) run.guardBlocks.push({ agent: p.agent, key: p.key, why: short(txt.replace(/.*Đã chặn:\s*/, ''), 100) });
        }
        break;
      }
      case 'result': {
        const u = o.usage || {};
        const r = {
          agent, stage: stageOf[agent] || run.kind, turns: o.num_turns || 0, ms: o.duration_ms || 0, cost: costOf(deltas, name, li, o),
          input: u.input_tokens || 0, output: u.output_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0,
          models: Object.keys(o.modelUsage || {}), error: o.is_error ? short(o.result, 80) : '',
        };
        r.ctxPerTurn = r.turns ? (r.input + r.cacheRead + r.cacheWrite) / r.turns : 0;
        run.results.push(r);
        if (o.api_error_status === 429 || /limit/i.test(String(o.api_error || ''))) run.rateLimit++;
        for (const d of o.permission_denials || []) run.denials.push({ agent, tool: d.tool_name, key: short(d.tool_input?.command || d.tool_input?.file_path || '', 100) });
        break;
      }
    }
  }
  return run;
}

function findings(runs) {
  const out = [];
  const add = (level, area, what, fix, saving) => out.push({ level, area, what, fix, saving });
  const results = runs.flatMap(r => r.results.map(x => ({ ...x, file: r.file })));
  const total = results.reduce((s, r) => s + r.cost, 0) || 1;

  // 1. Session phình to (resume lại session dài → mỗi lượt đọc lại cả trăm nghìn token)
  for (const r of results.filter(x => x.ctxPerTurn > CTX_WARN)) {
    add('high', `${r.agent} · ${r.stage}`, `Ngữ cảnh trung bình ${fmt(r.ctxPerTurn)} token/lượt (${r.turns} lượt, ${usd(r.cost)})`,
      'Session quá dài. Đặt CONTEXT_RESET_TOKENS thấp hơn để mở session mới (đọc lại tài liệu thay vì kéo cả lịch sử); hoặc rút gọn prompt bước này.', 'cao');
  }
  // 2. Agent/bước chiếm phần lớn chi phí
  const byAgent = {};
  for (const r of results) byAgent[r.agent] = (byAgent[r.agent] || 0) + r.cost;
  for (const [a, c] of Object.entries(byAgent)) if (c / total > 0.4 && results.length > 3) {
    add('medium', a, `Chiếm ${Math.round((c / total) * 100)}% chi phí (${usd(c)})`, `Xem bảng chi tiết; cân nhắc MODEL_${a.toUpperCase()} rẻ hơn cho việc đơn giản, hoặc chia nhỏ việc trong plan.md.`, 'trung bình');
  }
  // 3. Lặp lại: đọc cùng file, chạy cùng lệnh, lệnh lỗi lặp
  for (const r of runs) for (const [agent, t] of Object.entries(r.tools)) {
    for (const [f, n] of Object.entries(t.reads)) if (n >= REPEAT_READ) add('medium', agent, `Đọc ${n} lần cùng file ${short(f, 70)} (${r.file})`, 'Thêm vào vai trò: đọc tài liệu 1 lần rồi ghi chú ý chính; dùng Grep/Read có offset thay vì đọc lại cả file.', 'trung bình');
    for (const [c, n] of Object.entries(t.cmds)) if (n >= REPEAT_CMD) add('low', agent, `Chạy ${n} lần lệnh: ${short(c, 70)}`, 'Nếu là test/build: chạy test đúng file liên quan khi sửa, chỉ chạy toàn bộ ở cuối.', 'thấp');
  }
  for (const r of runs) for (const [k, n] of Object.entries(r.failedCmds)) if (n >= 2) {
    const [agent, cmd] = k.split('|');
    add('high', agent, `Lệnh lỗi lặp ${n} lần: ${short(cmd, 70)}`, 'Thường do thiếu công cụ/quyền/sai đường dẫn. Thêm hướng dẫn vào vai trò/CLAUDE.md (vd: kiểm tra `where` trước, dùng lệnh thay thế) để agent không thử lại mù quáng.', 'cao');
  }
  // 4. Kết quả công cụ rất lớn
  const big = runs.flatMap(r => r.bigOutputs);
  const bigBy = {};
  for (const b of big) { const k = `${b.agent}|${b.tool}|${b.key}`; (bigBy[k] = bigBy[k] || { ...b, n: 0, chars: 0 }); bigBy[k].n++; bigBy[k].chars += b.chars; }
  for (const b of Object.values(bigBy).sort((a, b2) => b2.chars - a.chars).slice(0, 8)) {
    add(b.chars > 100000 ? 'high' : 'medium', b.agent, `${b.tool} trả về ${fmt(b.chars)} ký tự (${b.n} lần): ${short(b.key, 70)}`,
      b.tool === 'Bash' ? 'Giảm output: thêm `--silent`/`--reporter=dot`/`-q`, hoặc `| tail -n 50`; với npm install dùng `--no-audit --no-fund --loglevel=error`.'
        : 'Đọc theo đoạn (offset/limit) hoặc Grep đúng chỗ thay vì đọc cả file lớn (bundle, lock file, ảnh, dist/).', b.chars > 100000 ? 'cao' : 'trung bình');
  }
  // 5. Bị chặn quyền / guard, kiểm tra tự động bị trả lại
  const blocks = runs.flatMap(r => [...r.denials.map(d => ({ ...d, why: 'permission' })), ...r.guardBlocks]);
  if (blocks.length) add('medium', 'quyền/guard', `${blocks.length} lần bị chặn (vd: ${blocks.slice(0, 3).map(b => `${b.agent}: ${short(b.key, 40)}`).join(' | ')})`, 'Mỗi lần chặn tốn thêm lượt. Nếu chặn đúng: dặn agent trong vai trò cách làm thay thế. Nếu chặn nhầm: thu hẹp quy tắc trong guard.js/SAFE_BASH (không nới lỏng DENY).', 'trung bình');
  const retries = runs.flatMap(r => r.gateRetries);
  const retryBy = {};
  for (const g of retries) retryBy[g.agent] = (retryBy[g.agent] || 0) + 1;
  for (const [a, n] of Object.entries(retryBy)) if (n >= 2) add('medium', a, `Bị kiểm tra tự động trả lại ${n} lần`, 'Đọc lý do (problems) trong log; bổ sung vào vai trò điều agent hay quên (vd thiếu impact, test watch mode, thiếu file).', 'trung bình');
  // 6. Phân loại yêu cầu
  // Log cũ (trước khi có/sửa router) vẫn có thể ghi câu ngắn chạy cả đội: hỏi lại router.js hiện tại, đã phân loại đúng thì không báo nữa
  let classify = null; try { ({ classify } = require('./router')); } catch {}
  const stillWrong = task => !classify || classify(task).kind === 'feature';
  for (const r of runs.filter(x => x.kind === 'run' && !x.routed && x.task && x.task.split(/\s+/).length <= 8 && x.results.length >= 5 && stillWrong(x.task))) {
    add('high', 'router', `Câu ngắn "${short(r.task, 60)}" chạy cả quy trình (${r.results.length} lượt agent)`, 'Bổ sung mẫu vào router.js để nhận diện là câu hỏi/việc vận hành/sửa nhỏ.', 'cao');
  }
  const rl = runs.reduce((s, r) => s + r.rateLimit, 0);
  if (rl) add('high', 'hạn mức', `${rl} lần chạm giới hạn sử dụng (rate/usage limit)`, 'Ưu tiên giảm token ở các mục trên; thêm token dự phòng (menu 🔑); MODEL_* rẻ hơn cho BA/Tester nếu chất lượng vẫn đạt.', 'cao');
  const order = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}

function report(runs) {
  const results = runs.flatMap(r => r.results.map(x => ({ ...x, file: r.file })));
  const sum = (arr, k) => arr.reduce((s, x) => s + (x[k] || 0), 0);
  const L = [];
  L.push('# Báo cáo sử dụng token', '', `Tạo lúc ${new Date().toLocaleString('vi-VN')} · ${runs.length} lượt chạy · ${results.length} lượt agent`, '');
  L.push(`**Tổng:** ${usd(sum(results, 'cost'))} · output ${fmt(sum(results, 'output'))} token · đọc cache ${fmt(sum(results, 'cacheRead'))} · ghi cache ${fmt(sum(results, 'cacheWrite'))} · input ${fmt(sum(results, 'input'))} · ${Math.round(sum(results, 'ms') / 60000)} phút`, '');
  L.push('> Chi phí là ước tính do Claude Code báo (với gói Pro/Max là quy đổi hạn mức, không phải tiền thật).', '');
  const group = key => {
    const g = {};
    for (const r of results) { const k = key(r); const x = (g[k] = g[k] || { n: 0, turns: 0, cost: 0, output: 0, cacheRead: 0, ctx: 0 }); x.n++; x.turns += r.turns; x.cost += r.cost; x.output += r.output; x.cacheRead += r.cacheRead; x.ctx += r.ctxPerTurn; }
    return Object.entries(g).sort((a, b) => b[1].cost - a[1].cost);
  };
  L.push('## Theo agent', '', '| Agent | Lượt chạy | Lượt hội thoại | Chi phí | Output | Đọc cache | Ngữ cảnh TB/lượt |', '|---|---|---|---|---|---|---|');
  for (const [k, x] of group(r => r.agent)) L.push(`| ${k} | ${x.n} | ${x.turns} | ${usd(x.cost)} | ${fmt(x.output)} | ${fmt(x.cacheRead)} | ${fmt(x.ctx / x.n)} |`);
  L.push('', '## Theo bước (top 12)', '', '| Bước | Agent | Lượt | Chi phí | Output | Ngữ cảnh TB/lượt |', '|---|---|---|---|---|---|');
  for (const [k, x] of group(r => `${r.stage}|${r.agent}`).slice(0, 12)) { const [s, a] = k.split('|'); L.push(`| ${s} | ${a} | ${x.turns} | ${usd(x.cost)} | ${fmt(x.output)} | ${fmt(x.ctx / x.n)} |`); }
  L.push('', '## Công cụ agent dùng nhiều nhất', '');
  const tools = {};
  for (const r of runs) for (const [a, t] of Object.entries(r.tools)) for (const [n, c] of Object.entries(t.byName)) tools[`${a} · ${n}`] = (tools[`${a} · ${n}`] || 0) + c;
  L.push(Object.entries(tools).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `- ${k}: ${v}`).join('\n') || '- (không có)');
  const f = findings(runs);
  L.push('', `## Phát hiện & đề xuất tối ưu (${f.length})`, '');
  if (!f.length) L.push('Không thấy điểm lãng phí rõ rệt.');
  else {
    L.push('| Mức | Ở đâu | Phát hiện | Đề xuất | Tiết kiệm |', '|---|---|---|---|---|');
    for (const x of f) L.push(`| ${x.level} | ${x.area} | ${x.what.replace(/\|/g, '\\|')} | ${x.fix.replace(/\|/g, '\\|')} | ${x.saving} |`);
  }
  L.push('', '## Lượt chạy đã phân tích', '', ...runs.map(r => `- ${r.file} · ${r.kind}${r.routed ? ` (router: ${r.routed})` : ''} · ${short(r.task, 60) || '-'} · ${usd(r.results.reduce((s, x) => s + x.cost, 0))}`));
  return { md: L.join('\n') + '\n', findings: f };
}

module.exports = { analyzeText, analyzeFile, findings, report, costDeltas, costOf };

if (require.main === module) {
  const files = pickFiles();
  if (!files.length) { console.log('Không có log trong logs/.'); process.exit(0); }
  const runs = files.map(analyzeFile);
  const { md, findings: f } = report(runs);
  if (args.includes('--json')) { console.log(JSON.stringify({ runs, findings: f }, null, 2)); process.exit(0); }
  fs.writeFileSync(path.join(LOGS, 'usage-report.md'), md);
  console.log(md.split('\n## Công cụ')[0]);
  console.log(`\nPhát hiện: ${f.length} (${f.filter(x => x.level === 'high').length} mức cao). Báo cáo đầy đủ: logs/usage-report.md`);
}
