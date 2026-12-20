'use strict';
// Model + effort cho từng agent và từng công việc (bước) của agent.
// Lưu ở agent-models.json cạnh server.js (dùng chung mọi dự án). Sửa trong Trung tâm điều hành (/control#models).
// Thứ tự ưu tiên khi chạy: công việc (bước:agent) > agent > .env (MODEL_<VAI>, EFFORT_<VAI>, EFFORT_DEFAULT) > MODEL_PRESET > mặc định.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'agent-models.json');
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODELS = ['fable', 'opus', 'sonnet', 'haiku'];   // gợi ý; ô nhập nhận cả tên model đầy đủ
const MODEL_RE = /^[\w.\-[\]]{1,80}$/;

// Agent và các công việc của agent (key bước trong pipeline.js)
const AGENTS = {
  ba: { label: 'BA', tasks: { ba: 'Phân tích yêu cầu → spec', specfix: 'Sửa spec theo review', overview: 'Spec tổng quan dự án có sẵn', coverage: 'Review ảnh hưởng nghiệp vụ (vòng sửa lỗi)', inbox: 'Xử lý câu hỏi/đề xuất' } },
  leader: { label: 'Leader', tasks: { scan: 'Đọc cấu trúc code dự án có sẵn', specreview: 'Review spec', brief: 'Brief gọn (luồng gọn)', design: 'Thiết kế hệ thống', tcreview: 'Review test case', triage: 'Phân tích root cause bug', impactreview: 'Review đánh giá ảnh hưởng', summary: 'Tổng kết', inbox: 'Xử lý câu hỏi/đề xuất' } },
  backend: { label: 'Backend', tasks: { build: 'Xây API + database', fix: 'Sửa bug' } },
  frontend: { label: 'Frontend', tasks: { build: 'Xây giao diện', integrate: 'Ghép API thật', fix: 'Sửa bug' } },
  tester: { label: 'Tester', tasks: { report: 'Tái hiện lỗi người dùng báo', testplan: 'Viết test case', test: 'Kiểm thử', retest: 'Kiểm thử lại' } },
  devops: { label: 'DevOps', tasks: { deploy: 'Đóng gói Docker (trong quy trình)', docker: 'Nút Dựng Docker bằng AI' } },
  reviewer: { label: 'Reviewer tài liệu', tasks: {} },
  assistant: { label: 'Trợ lý (chat nhanh)', tasks: {} },
};

const taskKey = stage => String(stage || '').replace(/^inbox\d+$/, 'inbox');

function clean(v) {
  const o = {};
  const m = String(v?.model || '').trim();
  if (m && MODEL_RE.test(m)) o.model = m;
  const e = String(v?.effort || '').trim().toLowerCase();
  if (EFFORTS.includes(e)) o.effort = e;
  return o;
}

function normalize(data) {
  const out = { agents: {}, tasks: {} };
  for (const [a, def] of Object.entries(AGENTS)) {
    const v = clean(data?.agents?.[a]);
    if (Object.keys(v).length) out.agents[a] = v;
    for (const t of Object.keys(def.tasks)) {
      const k = `${t}:${a}`;
      const tv = clean(data?.tasks?.[k]);
      if (Object.keys(tv).length) out.tasks[k] = tv;
    }
  }
  return out;
}

let cache = null, cacheMtime = 0;
function get() {
  try {
    const m = fs.statSync(FILE).mtimeMs;
    if (!cache || m !== cacheMtime) { cache = normalize(JSON.parse(fs.readFileSync(FILE, 'utf8'))); cacheMtime = m; }
  } catch { cache = normalize({}); cacheMtime = 0; }
  return cache;
}

function save(data) {
  const n = normalize(data);
  fs.writeFileSync(FILE, JSON.stringify(n, null, 2));
  cache = n; cacheMtime = fs.statSync(FILE).mtimeMs;
  return n;
}

// Giá trị cài trong giao diện cho một lượt chạy ('' = chưa cài, dùng .env/preset)
function pick(agent, stage) {
  const s = get();
  const t = stage ? s.tasks[`${taskKey(stage)}:${agent}`] || {} : {};
  const a = s.agents[agent] || {};
  return { model: t.model || a.model || '', effort: t.effort || a.effort || '' };
}

module.exports = { AGENTS, EFFORTS, MODELS, MODEL_RE, get, save, pick, taskKey };
