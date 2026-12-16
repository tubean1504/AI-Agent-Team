// Chi phí Claude trong ngày của một dự án, tính từ log (logs/run-*.ndjson có meta.project), dùng cho ngân sách DAILY_BUDGET_USD
// và trang Trung tâm điều hành. Chi phí riêng từng lượt lấy từ analyze-usage.costDeltas (total_cost_usd cộng dồn theo session).
'use strict';
const fs = require('fs');
const path = require('path');
const usage = require('./analyze-usage');

module.exports = function createSpend({ logsDir }) {
  const cache = { key: '', val: null };
  const dayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };

  function today(projectId) {
    const start = dayStart();
    if (!fs.existsSync(logsDir)) return { total: 0, byAgent: {} };
    const files = fs.readdirSync(logsDir).filter(f => /^run-.*\.ndjson$/.test(f))
      .map(f => ({ f, st: fs.statSync(path.join(logsDir, f)) })).filter(x => x.st.mtimeMs >= start);
    const key = `${projectId}|${start}|` + files.map(x => `${x.f}:${x.st.size}`).join(',');
    if (cache.key === key) return cache.val;
    const deltas = usage.costDeltas(logsDir);
    let total = 0;
    const byAgent = {};
    for (const { f } of files) {
      const lines = fs.readFileSync(path.join(logsDir, f), 'utf8').split('\n');
      let meta = {};
      try { meta = JSON.parse(lines[0]); } catch {}
      if ((meta.project || 'default') !== projectId) continue;
      if (meta.at && Date.parse(meta.at) < start - 86400000) continue;
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].includes('"type":"result"')) continue;
        let o; try { o = JSON.parse(lines[i]); } catch { continue; }
        const c = usage.costOf(deltas, f, i, o);
        total += c;
        const a = o.agent || 'khác';
        byAgent[a] = (byAgent[a] || 0) + c;
      }
    }
    const val = { total: Math.round(total * 100) / 100, byAgent: Object.fromEntries(Object.entries(byAgent).map(([k, v]) => [k, Math.round(v * 100) / 100])) };
    Object.assign(cache, { key, val });
    return val;
  }
  return { today };
};
