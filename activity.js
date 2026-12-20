// Theo dõi đội agent đang làm gì (trang Trung tâm điều hành): đọc luồng sự kiện của job (cùng dòng ghi log)
// → trạng thái từng agent, dòng hoạt động (đọc/sửa file, chạy lệnh, trao đổi, lỗi), file đã sửa (+/− dòng), token ngữ cảnh, chi phí.
// Chỉ giữ trong bộ nhớ; khi khởi động lại công cụ thì đọc lại các log gần nhất (replay) để không trắng trang.
'use strict';
const fs = require('fs');
const path = require('path');

const MAX_ITEMS = 300;
const short = (s, n = 160) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const lines = s => (s ? String(s).replace(/\r?\n$/, '').split('\n').length : 0);

function describe(name, input = {}, root = '') {
  const f = p => { const s = String(p || ''); return root && s.toLowerCase().startsWith(root.toLowerCase()) ? s.slice(root.length).replace(/^[\\/]+/, '') : s; };
  switch (name) {
    case 'Read': return { kind: 'read', text: `Đọc ${f(input.file_path)}` };
    case 'Write': return { kind: 'edit', text: `Ghi ${f(input.file_path)}`, file: f(input.file_path), add: lines(input.content), del: 0 };
    case 'Edit': return { kind: 'edit', text: `Sửa ${f(input.file_path)}`, file: f(input.file_path), add: lines(input.new_string), del: lines(input.old_string) };
    case 'MultiEdit': {
      const ed = Array.isArray(input.edits) ? input.edits : [];
      return { kind: 'edit', text: `Sửa ${f(input.file_path)}`, file: f(input.file_path), add: ed.reduce((s, e) => s + lines(e.new_string), 0), del: ed.reduce((s, e) => s + lines(e.old_string), 0) };
    }
    case 'Bash': return { kind: 'cmd', text: input.description ? `${input.description}` : `Chạy ${short(input.command, 120)}`, cmd: short(input.command, 300) };
    case 'Glob': return { kind: 'read', text: `Tìm file ${short(input.pattern, 80)}` };
    case 'Grep': return { kind: 'read', text: `Tìm trong code: ${short(input.pattern, 80)}` };
    case 'TodoWrite': return { kind: 'plan', text: 'Cập nhật danh sách việc', todos: Array.isArray(input.todos) ? input.todos.map(t => ({ text: short(t.content, 120), status: t.status })) : null };
    case 'WebSearch': return { kind: 'web', text: `Tra cứu web: ${short(input.query, 80)}` };
    case 'WebFetch': return { kind: 'web', text: `Đọc trang web: ${short(input.url, 100)}` };
    default:
      if (/^mcp__playwright__/.test(name)) return { kind: 'browser', text: `Trình duyệt: ${name.replace(/^mcp__playwright__(browser_)?/, '').replace(/_/g, ' ')}${input.url ? ` ${short(input.url, 80)}` : ''}` };
      return { kind: 'tool', text: `Dùng công cụ ${name}` };
  }
}

module.exports = function createActivity({ root = () => '' } = {}) {
  const scopes = new Map();   // slug (hoặc "chat") → { key, task, flow, status, agents: { <agent>: {...} } }
  // Mỗi dự án có hoạt động riêng: khoá = "<mã dự án>|<slug>" (log cũ không ghi dự án = "default")
  let currentKey = 'chat', currentProject = 'default';
  const id = (project, key) => `${project || 'default'}|${key}`;
  const scope = key => {
    const k = id(currentProject, key);
    if (!scopes.has(k)) scopes.set(k, { key, project: currentProject, task: '', flow: '', status: '', agents: {}, updatedAt: 0 });
    return scopes.get(k);
  };
  const agentOf = (sc, name) => {
    if (!sc.agents[name]) sc.agents[name] = { agent: name, state: 'idle', title: '', lastText: '', lastAt: 0, ctx: 0, cost: 0, turns: 0, items: [], files: {}, todos: null, sessions: {} };
    return sc.agents[name];
  };
  const push = (a, item, at) => {
    a.items.push({ at: at || Date.now(), ...item });
    if (a.items.length > MAX_ITEMS) a.items.splice(0, a.items.length - MAX_ITEMS);
    a.lastAt = at || Date.now();
  };

  // at: thời điểm (khi đọc lại log cũ thì không có, dùng thời gian file)
  function track(obj, at) {
    if (!obj || typeof obj !== 'object') return;
    const now = at || Date.now();
    if (obj.type === 'pipeline') { currentKey = obj.slug; const sc = scope(obj.slug); Object.assign(sc, { task: obj.task || sc.task, flow: obj.flow || sc.flow, status: 'running', updatedAt: now }); return; }
    if (obj.type === 'pipeline_end') { const sc = scope(obj.slug || currentKey); sc.status = obj.status; sc.updatedAt = now; return; }
    if (obj.type === 'meta') currentProject = obj.project || 'default';
    if (obj.type === 'meta' || obj.type === 'job') { if (obj.kind && obj.kind !== 'run') currentKey = obj.kind; else if (obj.type === 'meta') currentKey = 'chat'; return; }
    const name = obj.agent;
    if (!name) return;
    const sc = scope(currentKey);
    sc.updatedAt = now;
    const a = agentOf(sc, name);
    if (obj.type === 'stage') {
      a.state = obj.status === 'skip' ? 'done' : obj.status;
      a.title = obj.title || a.title;
      const label = { run: 'Bắt đầu', done: 'Xong', error: 'Chưa xong', wait: 'Chờ bạn', skip: 'Đã xong trước đó' }[obj.status] || obj.status;
      push(a, { kind: 'stage', status: obj.status, text: `${label}: ${obj.title || ''}${obj.waiting?.length ? ` (${obj.waiting.join(', ')})` : ''}${obj.missing?.length ? ` · thiếu ${obj.missing.join(', ')}` : ''}` }, now);
      return;
    }
    if (obj.type === 'assistant' && obj.message) {
      const u = obj.message.usage;
      if (u) { const c = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0); if (c) a.ctx = c; }
      for (const c of obj.message.content || []) {
        if (c.type === 'tool_use') {
          const d = describe(c.name, c.input || {}, root());
          if (d.todos) a.todos = d.todos;
          if (d.file) { const fi = a.files[d.file] || (a.files[d.file] = { file: d.file, add: 0, del: 0, edits: 0 }); fi.add += d.add || 0; fi.del += d.del || 0; fi.edits++; }
          push(a, { kind: d.kind, text: d.text, file: d.file, add: d.add, del: d.del, cmd: d.cmd }, now);
          if (a.state === 'idle') a.state = 'run';
        } else if (c.type === 'text' && String(c.text || '').trim()) {
          a.lastText = short(c.text, 240);
        }
      }
      return;
    }
    if (obj.type === 'user' && obj.message) {
      for (const c of obj.message.content || []) {
        if (c.type !== 'tool_result' || !c.is_error) continue;
        const t = Array.isArray(c.content) ? c.content.map(x => x.text || '').join(' ') : String(c.content || '');
        push(a, { kind: /Cần duyệt/.test(t) ? 'wait' : 'error', text: short(t.replace(/^.*?\[AI Dev Team guard\]\s*/, ''), 220) }, now);
      }
      return;
    }
    if (obj.type === 'result') {
      a.turns += obj.num_turns || 0;
      // total_cost_usd cộng dồn theo session (--resume): lấy phần tăng thêm
      if (typeof obj.total_cost_usd === 'number') {
        const prev = obj.session_id ? a.sessions[obj.session_id] : undefined;
        const d = prev === undefined ? obj.total_cost_usd : Math.max(0, obj.total_cost_usd - prev);
        if (obj.session_id) a.sessions[obj.session_id] = obj.total_cost_usd;
        if (obj.num_turns) a.cost += d;
      }
      if (obj.is_error || (obj.subtype && obj.subtype !== 'success')) push(a, { kind: 'error', text: `Kết thúc lỗi: ${short(obj.result, 200)}` }, now);
      if (obj.result && !obj.is_error) a.lastText = short(obj.result, 240);
      return;
    }
    if (obj.type === 'note') { push(a, { kind: 'note', text: short(obj.text, 240), tone: obj.tone }, now); return; }
    if (obj.type === 'gate_retry') { push(a, { kind: 'error', text: `Kiểm tra tự động chưa đạt, làm lại (lần ${obj.attempt}): ${short((obj.problems || []).join(' · '), 200)}` }, now); return; }
    if (obj.type === 'stderr' && /\[AI Dev Team guard\] Cần duyệt/.test(obj.text || '')) push(a, { kind: 'wait', text: short(obj.text, 220) }, now);
  }

  // Đọc lại log cũ (khi khởi động) để trang có dữ liệu
  function replay(file) {
    let at;
    try { at = fs.statSync(file).mtimeMs; } catch { return; }
    const keep = currentKey, keepProject = currentProject;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let o; try { o = JSON.parse(line); } catch { continue; }
      track(o, at);
    }
    currentKey = keep; currentProject = keepProject;
  }

  function snapshot(key, project) {
    const sc = scopes.get(id(project, key));
    if (!sc) return null;
    const agents = {};
    for (const [k, a] of Object.entries(sc.agents)) {
      agents[k] = { agent: a.agent, state: a.state, title: a.title, lastText: a.lastText, lastAt: a.lastAt, ctx: a.ctx, cost: Math.round(a.cost * 100) / 100, turns: a.turns,
        todos: a.todos, files: Object.values(a.files).sort((x, y) => y.add + y.del - (x.add + x.del)).slice(0, 40), items: a.items.slice(-150).reverse() };
    }
    return { key: sc.key, task: sc.task, flow: sc.flow, status: sc.status, updatedAt: sc.updatedAt, agents };
  }

  // current(project): slug đang chạy nếu thuộc dự án đó, khác dự án thì null
  return { track, replay, snapshot, current: project => (project === undefined || project === currentProject ? currentKey : null), keys: () => [...scopes.keys()] };
};
module.exports.describe = describe;
