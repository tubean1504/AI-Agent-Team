// Lịch sử trò chuyện trên giao diện: lưu phía server, TÁCH THEO DỰ ÁN và theo NGƯỜI DÙNG.
//   chats/<projectId>/<username>/<chatId>.json  (nằm cạnh server.js, KHÔNG nằm trong dự án: agent không đọc được,
//   checkpoint .aidt-git không chụp, người dùng khác không xem được)
// Mỗi cuộc giữ: tiêu đề, nội dung hiển thị (HTML do chính người đó tạo), tiến độ, sessionId của Trợ lý để trò chuyện tiếp đúng ngữ cảnh.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_HTML = 3 * 1024 * 1024;
const ID = /^[\w-]{1,64}$/;

module.exports = function createChats({ root }) {
  const safe = s => String(s || '').replace(/[^\w.-]/g, '_').slice(0, 64) || '_';
  const dirOf = (projectId, user) => path.join(root, safe(projectId), safe(user));
  const fileOf = (projectId, user, id) => {
    if (!ID.test(String(id || ''))) throw new Error('Mã cuộc trò chuyện không hợp lệ');
    return path.join(dirOf(projectId, user), `${id}.json`);
  };
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

  function list(projectId, user) {
    const dir = dirOf(projectId, user);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => read(path.join(dir, f))).filter(Boolean)
      .map(({ id, title, createdAt, updatedAt, lastSlug, sessionId }) => ({ id, title, createdAt, updatedAt, lastSlug: lastSlug || null, hasSession: Boolean(sessionId) }))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  function get(projectId, user, id) {
    const c = read(fileOf(projectId, user, id));
    if (!c) throw new Error('Không tìm thấy cuộc trò chuyện');
    return c;
  }

  function save(projectId, user, body) {
    const html = String(body.html || '');
    if (html.length > MAX_HTML) throw new Error('Cuộc trò chuyện quá dài để lưu (trên 3 MB). Hãy bắt đầu cuộc trò chuyện mới.');
    const now = new Date().toISOString();
    let id = body.id && ID.test(String(body.id)) ? String(body.id) : null;
    const old = id ? read(fileOf(projectId, user, id)) : null;
    if (!old) id = `${now.slice(0, 10)}-${crypto.randomBytes(4).toString('hex')}`;
    const title = String(old?.title || body.title || 'Cuộc trò chuyện').replace(/\s+/g, ' ').trim().slice(0, 80);
    const chat = {
      id, title, createdAt: old?.createdAt || now, updatedAt: now,
      sessionId: /^[\w-]{0,100}$/.test(String(body.sessionId || '')) ? String(body.sessionId || '') : '',
      lastSlug: /^[\w.-]{0,120}$/.test(String(body.lastSlug || '')) ? (body.lastSlug || null) : null,
      round: Number(body.round) || 0,
      steps: body.steps && typeof body.steps === 'object' ? body.steps : {},
      stageTitle: body.stageTitle && typeof body.stageTitle === 'object' ? body.stageTitle : {},
      html,
    };
    fs.mkdirSync(dirOf(projectId, user), { recursive: true });
    fs.writeFileSync(fileOf(projectId, user, id), JSON.stringify(chat));
    return { id, title, updatedAt: now };
  }

  function rename(projectId, user, id, title) {
    const c = get(projectId, user, id);
    c.title = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 80) || c.title;
    fs.writeFileSync(fileOf(projectId, user, id), JSON.stringify(c));
    return { id, title: c.title };
  }

  function remove(projectId, user, id) {
    const f = fileOf(projectId, user, id);
    if (!fs.existsSync(f)) throw new Error('Không tìm thấy cuộc trò chuyện');
    fs.unlinkSync(f);
  }

  return { list, get, save, rename, remove };
};
