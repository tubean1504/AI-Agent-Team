// Phần mềm có trên máy (node, php, composer, docker...): kiểm tra một lần lúc khởi động (và khi bấm Kiểm tra lại),
// lưu logs/capabilities.json. Đưa vào prompt để agent chọn stack/lệnh theo máy; báo trên trang Trung tâm điều hành.
// Chỉ chạy các lệnh "--version" cố định bên dưới, không cài gì.
'use strict';
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const IS_WIN = process.platform === 'win32';
const TOOLS = [
  { key: 'node', label: 'Node.js', cmd: 'node --version' },
  { key: 'npm', label: 'npm', cmd: 'npm --version' },
  { key: 'php', label: 'PHP', cmd: 'php --version' },
  { key: 'composer', label: 'Composer', cmd: 'composer --version --no-ansi' },
  { key: 'python', label: 'Python', cmd: IS_WIN ? 'python --version' : 'python3 --version' },
  { key: 'java', label: 'Java', cmd: 'java -version' },
  { key: 'go', label: 'Go', cmd: 'go version' },
  { key: 'cargo', label: 'Rust (cargo)', cmd: 'cargo --version' },
  { key: 'dotnet', label: '.NET', cmd: 'dotnet --version' },
  { key: 'git', label: 'Git', cmd: 'git --version' },
  { key: 'mysql', label: 'MySQL client', cmd: 'mysql --version' },
  { key: 'docker', label: 'Docker', cmd: 'docker --version' },
  { key: 'dockerEngine', label: 'Docker engine', cmd: 'docker info --format "{{.ServerVersion}}"', timeout: 20000 },
  { key: 'flutter', label: 'Flutter', cmd: 'flutter --version', timeout: 40000 },
];

module.exports = function createCapabilities({ file, dockerBin = 'docker' }) {
  let data = null, running = null;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}

  const run = t => new Promise(resolve => {
    const cmd = dockerBin !== 'docker' ? t.cmd.replace(/^docker\b/, `"${dockerBin}"`) : t.cmd;
    exec(cmd, { timeout: t.timeout || 12000, windowsHide: true, env: process.env }, (err, stdout, stderr) => {
      const out = `${stdout || ''}\n${stderr || ''}`.trim();
      const ver = (out.match(/\d+\.\d+(\.\d+)?/) || [])[0] || '';
      // Windows: "python" có thể là lối tắt Microsoft Store (không phải Python thật)
      const ok = !err && !(t.key === 'python' && /microsoft store|was not found/i.test(out)) && (t.key !== 'dockerEngine' || Boolean(ver));
      resolve([t.key, { ok, version: ok ? ver : '', label: t.label }]);
    });
  });

  function detect() {
    if (running) return running;
    running = Promise.all(TOOLS.map(run)).then(entries => {
      data = { at: new Date().toISOString(), os: process.platform, tools: Object.fromEntries(entries) };
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data, null, 2)); } catch {}
      running = null;
      return data;
    }, () => { running = null; return data; });
    return running;
  }

  const get = () => data;

  function promptBlock() {
    if (!data?.tools) return '';
    const t = data.tools;
    const have = Object.entries(t).filter(([k, v]) => v.ok && k !== 'dockerEngine').map(([k, v]) => `${v.label}${v.version ? ' ' + v.version : ''}`);
    const miss = Object.entries(t).filter(([k, v]) => !v.ok && k !== 'dockerEngine').map(([, v]) => v.label);
    const docker = t.docker?.ok ? (t.dockerEngine?.ok ? 'Docker engine đang chạy' : 'Docker đã cài nhưng engine CHƯA CHẠY (Docker Desktop chưa mở)') : '';
    return `# PHẦN MỀM TRÊN MÁY (kiểm tra lúc ${new Date(data.at).toLocaleString('vi-VN')})\n- Có: ${have.join(', ') || '(không rõ)'}${docker ? ` · ${docker}` : ''}\n- Không có: ${miss.join(', ') || '(không)'}\nChọn stack và lệnh theo phần mềm có sẵn. Cần phần mềm chưa có thì KHÔNG tự cài: ghi câu hỏi/giả định vào hộp việc và làm phần khác.`;
  }

  // Cảnh báo cho trang Trung tâm điều hành
  function warnings() {
    if (!data?.tools) return [];
    const t = data.tools, out = [];
    if (t.docker?.ok && !t.dockerEngine?.ok) out.push({ key: 'docker-engine', title: 'Docker Desktop chưa chạy', text: 'Bước Docker sẽ bị bỏ qua hoặc lỗi nếu vẫn chưa bật khi tới bước đó.' });
    if (!t.docker?.ok) out.push({ key: 'docker', title: 'Máy chưa cài Docker', text: 'Bước đóng gói Docker sẽ không chạy được.' });
    if (!t.git?.ok) out.push({ key: 'git', title: 'Máy chưa cài Git', text: 'Không có checkpoint và lịch sử thay đổi.' });
    return out;
  }

  return { detect, get, promptBlock, warnings, TOOLS };
};
