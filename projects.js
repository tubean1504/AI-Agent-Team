// Danh sách dự án mà đội agent làm việc (chọn trên giao diện). Lưu ở projects.json cạnh server.js (chỉ tên + đường dẫn).
// Dự án "default" luôn có: thư mục WORKSPACE trong .env (hoặc ./workspace). Xoá dự án chỉ bỏ khỏi danh sách, KHÔNG xoá file.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

// Tài liệu của đội agent (spec, thiết kế, bug, bài học, tổng quan) nằm NGOÀI dự án để không bị commit vào git dự án:
// mặc định <công cụ>/project-docs/<tên-dự-án>-<id>/ (đường dẫn lưu cùng dự án trong projects.json, đổi được bằng "docsPath").
const asciiSlug = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '') || 'du-an';

module.exports = function createProjects({ file, root, defaultPath, docsRoot = path.join(root, 'project-docs') }) {
  const norm = p => path.resolve(String(p || '').trim());
  const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  const inside = (child, parent) => same(child, parent) || (process.platform === 'win32' ? child.toLowerCase() : child).startsWith((process.platform === 'win32' ? parent.toLowerCase() : parent) + path.sep);

  function load() {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { current: d.current || 'default', projects: Array.isArray(d.projects) ? d.projects : [] };
    } catch { return { current: 'default', projects: [] }; }
  }
  const save = d => fs.writeFileSync(file, JSON.stringify(d, null, 2));
  const builtin = () => ({ id: 'default', name: 'Mặc định (.env)', path: defaultPath, builtin: true });
  const docsOf = p => path.resolve(p.docsPath || path.join(docsRoot, p.id === 'default' ? 'default' : `${asciiSlug(p.name)}-${p.id}`));

  function list() {
    const d = load();
    const all = [builtin(), ...d.projects];
    const cur = all.find(p => p.id === d.current) ? d.current : 'default';
    return all.map(p => ({ ...p, docs: docsOf(p), current: p.id === cur, exists: fs.existsSync(p.path) }));
  }

  function current() {
    return list().find(p => p.current) || builtin();
  }

  // Chặn đường dẫn nguy hiểm: thư mục gốc ổ đĩa, thư mục home, mã nguồn công cụ (trừ workspace*/), dữ liệu nhạy cảm
  function validatePath(raw) {
    if (!raw || !path.isAbsolute(String(raw).trim())) throw new Error('Hãy nhập đường dẫn tuyệt đối, ví dụ D:\\Projects\\shop hoặc /home/ban/shop');
    const p = norm(raw);
    if (same(p, path.parse(p).root)) throw new Error('Không dùng thư mục gốc của ổ đĩa làm dự án');
    if (same(p, os.homedir())) throw new Error('Không dùng cả thư mục home làm dự án, hãy chọn một thư mục con');
    if (inside(p, root)) {
      const relTop = path.relative(root, p).split(path.sep)[0];
      if (!/^workspace/i.test(relTop)) throw new Error('Không đặt dự án bên trong thư mục mã nguồn của AI Dev Team (trừ thư mục workspace...)');
    }
    if (inside(root, p)) throw new Error('Thư mục dự án không được chứa thư mục AI Dev Team');
    return p;
  }

  function add({ name, path: dir }) {
    const n = String(name || '').trim().slice(0, 60);
    if (!n) throw new Error('Hãy nhập tên dự án');
    const p = validatePath(dir);
    if (list().some(x => same(norm(x.path), p))) throw new Error('Dự án với thư mục này đã có trong danh sách');
    if (fs.existsSync(p) && !fs.statSync(p).isDirectory()) throw new Error('Đường dẫn này là một file, không phải thư mục');
    fs.mkdirSync(p, { recursive: true });
    const d = load();
    const proj = { id: crypto.randomBytes(5).toString('hex'), name: n, path: p, createdAt: new Date().toISOString() };
    proj.docsPath = docsOf(proj);   // cố định đường dẫn tài liệu (đổi tên dự án sau này không làm lạc tài liệu)
    d.projects.push(proj);
    save(d);
    return { ...proj, docs: proj.docsPath };
  }

  function select(id) {
    const p = list().find(x => x.id === id);
    if (!p) throw new Error('Không tìm thấy dự án');
    if (!fs.existsSync(p.path)) fs.mkdirSync(p.path, { recursive: true });
    const d = load();
    d.current = p.id;
    save(d);
    return { ...p, current: true };
  }

  function remove(id) {
    if (id === 'default') throw new Error('Không xoá được dự án mặc định');
    const d = load();
    const before = d.projects.length;
    d.projects = d.projects.filter(p => p.id !== id);
    if (d.projects.length === before) throw new Error('Không tìm thấy dự án');
    if (d.current === id) d.current = 'default';
    save(d);
  }

  return { list, current, add, select, remove, docsOf };
};
