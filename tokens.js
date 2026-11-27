// Quản lý nhiều Claude token, tự chuyển token khác khi token hiện tại hỏng (hết hạn, bị thu hồi, hết hạn mức).
// Token lưu mã hoá AES-256-GCM trong data/tokens.json (khoá suy ra từ data/secret.key).
// Token trong .env (CLAUDE_CODE_OAUTH_TOKEN / ANTHROPIC_API_KEY) luôn được coi là một token dự phòng tên ".env".
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Dấu hiệu token hỏng / hết hạn mức trong output của Claude Code
const AUTH_ERR = /invalid api key|invalid (bearer|oauth|x-api-key)|oauth token (has )?expired|token (has been )?(revoked|expired)|authentication_error|authentication failed|unauthorized|\b401\b|please run \/login|not logged in|credit balance is too low|usage limit|limit reached|rate_limit_error|exceeded your|quota/i;

const kindOf = t => (/^sk-ant-api/.test(t) ? 'api' : 'oauth');

module.exports = function createTokens({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'tokens.json');
  const secretFile = path.join(dataDir, 'secret.key');
  if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  const KEY = crypto.createHash('sha256').update(fs.readFileSync(secretFile, 'utf8').trim() + ':claude-tokens').digest();

  const encrypt = text => {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
    const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
  };
  const decrypt = enc => {
    const b = Buffer.from(enc, 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  };

  let db = { activeId: null, tokens: [], envStatus: {} };
  try { db = { ...db, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  const save = () => {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };

  const envValue = () => process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.ANTHROPIC_API_KEY || '';

  // Danh sách tất cả token (kể cả .env), kèm giá trị thật, chỉ dùng nội bộ
  function all() {
    const list = db.tokens.map(t => ({ ...t, source: 'saved' }));
    const ev = envValue();
    if (ev) {
      list.push({
        id: 'env', label: '.env', source: 'env', tail: ev.slice(-6), kind: kindOf(ev),
        status: db.envStatus.status || 'unknown', lastError: db.envStatus.lastError || null,
        lastCheckedAt: db.envStatus.lastCheckedAt || null, lastUsedAt: db.envStatus.lastUsedAt || null,
      });
    }
    return list;
  }
  const value = t => (t.source === 'env' ? envValue() : decrypt(t.enc));

  function setStatus(id, patch) {
    if (id === 'env') { db.envStatus = { ...db.envStatus, ...patch }; }
    else { const t = db.tokens.find(x => x.id === id); if (t) Object.assign(t, patch); }
    save();
  }

  // Thứ tự dùng: token đang chọn → các token còn tốt (đã thêm trước, .env sau cùng). Token "failed" bị bỏ qua.
  function candidates() {
    const list = all().filter(t => t.status !== 'failed');
    list.sort((a, b) => (b.id === db.activeId) - (a.id === db.activeId) || (a.source === 'env') - (b.source === 'env'));
    return list;
  }

  function current() {
    const t = candidates()[0];
    return t ? { id: t.id, label: t.label, kind: t.kind, value: value(t) } : null;
  }

  function envFor(tok, base = process.env) {
    const env = { ...base };
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    delete env.ANTHROPIC_API_KEY;
    if (tok) env[tok.kind === 'api' ? 'ANTHROPIC_API_KEY' : 'CLAUDE_CODE_OAUTH_TOKEN'] = tok.value;
    return env;
  }

  function markFailed(id, reason) {
    setStatus(id, { status: 'failed', lastError: String(reason || 'Token lỗi').slice(0, 300), lastCheckedAt: new Date().toISOString() });
    if (db.activeId === id) { db.activeId = candidates()[0]?.id || null; save(); }
    return current();
  }
  function markOk(id) {
    setStatus(id, { status: 'ok', lastError: null, lastUsedAt: new Date().toISOString() });
  }

  function publicList() {
    const cur = current();
    return all().map(t => ({
      id: t.id, label: t.label, source: t.source, kind: t.kind, masked: `••••${t.tail}`,
      status: t.status, lastError: t.lastError, lastCheckedAt: t.lastCheckedAt, lastUsedAt: t.lastUsedAt,
      active: cur?.id === t.id, createdAt: t.createdAt || null,
    }));
  }

  function add(label, token) {
    token = String(token || '').trim();
    if (!/^sk-ant-[\w-]{20,}$/.test(token)) throw new Error('Token không đúng định dạng (phải bắt đầu bằng sk-ant-...).');
    if (all().some(t => value(t) === token)) throw new Error('Token này đã có trong danh sách.');
    const t = {
      id: crypto.randomUUID(), label: String(label || '').trim().slice(0, 40) || `Token ${db.tokens.length + 1}`,
      enc: encrypt(token), tail: token.slice(-6), kind: kindOf(token), status: 'unknown',
      lastError: null, createdAt: new Date().toISOString(),
    };
    db.tokens.push(t);
    save();
    return t.id;
  }
  function remove(id) {
    if (id === 'env') throw new Error('Token trong .env chỉ xoá được bằng cách sửa file .env.');
    db.tokens = db.tokens.filter(t => t.id !== id);
    if (db.activeId === id) db.activeId = null;
    save();
  }
  function activate(id) {
    const t = all().find(x => x.id === id);
    if (!t) throw new Error('Không tìm thấy token.');
    db.activeId = id;
    if (t.status === 'failed') setStatus(id, { status: 'unknown', lastError: null });
    save();
  }
  function get(id) {
    const t = all().find(x => x.id === id);
    return t ? { id: t.id, label: t.label, kind: t.kind, value: value(t) } : null;
  }

  return { AUTH_ERR, current, envFor, markFailed, markOk, publicList, add, remove, activate, get, setStatus, hasAny: () => Boolean(current()) };
};
