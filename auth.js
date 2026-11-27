// Xác thực cho AI Dev Team: user + mật khẩu (scrypt), phiên đăng nhập (cookie ký HMAC), passkey (WebAuthn).
// Chỉ dùng thư viện có sẵn của Node.js.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const COOKIE = 'aidt_session';
const SESSION_DAYS = 7;
const CHALLENGE_TTL = 5 * 60 * 1000;

// ---------- tiện ích ----------
const b64u = buf => Buffer.from(buf).toString('base64url');
const fromB64u = s => Buffer.from(String(s || ''), 'base64url');
const sha256 = data => crypto.createHash('sha256').update(data).digest();
const now = () => Date.now();

function json(res, code, data, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', c => { b += c; if (b.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// ---------- CBOR tối giản (đủ cho WebAuthn) ----------
function cborDecode(buf, pos = 0) {
  const ib = buf[pos++];
  const mt = ib >> 5, ai = ib & 31;
  const len = () => {
    if (ai < 24) return ai;
    if (ai === 24) return buf[pos++];
    if (ai === 25) { const v = buf.readUInt16BE(pos); pos += 2; return v; }
    if (ai === 26) { const v = buf.readUInt32BE(pos); pos += 4; return v; }
    if (ai === 27) { const v = Number(buf.readBigUInt64BE(pos)); pos += 8; return v; }
    throw new Error('CBOR: độ dài không hỗ trợ');
  };
  switch (mt) {
    case 0: { const v = len(); return [v, pos]; }
    case 1: { const v = len(); return [-1 - v, pos]; }
    case 2: { const n = len(); return [buf.subarray(pos, pos + n), pos + n]; }
    case 3: { const n = len(); return [buf.toString('utf8', pos, pos + n), pos + n]; }
    case 4: { const n = len(); const a = []; for (let i = 0; i < n; i++) { let v; [v, pos] = cborDecode(buf, pos); a.push(v); } return [a, pos]; }
    case 5: { const n = len(); const m = new Map(); for (let i = 0; i < n; i++) { let k, v; [k, pos] = cborDecode(buf, pos); [v, pos] = cborDecode(buf, pos); m.set(k, v); } return [m, pos]; }
    case 6: { len(); return cborDecode(buf, pos); }
    case 7:
      if (ai === 20) return [false, pos];
      if (ai === 21) return [true, pos];
      if (ai === 22 || ai === 23) return [null, pos];
      throw new Error('CBOR: kiểu đơn không hỗ trợ');
    default: throw new Error('CBOR: kiểu không hỗ trợ');
  }
}

function parseAuthData(buf) {
  const out = { rpIdHash: buf.subarray(0, 32), flags: buf[32], counter: buf.readUInt32BE(33) };
  out.userPresent = Boolean(out.flags & 0x01);
  out.userVerified = Boolean(out.flags & 0x04);
  if (out.flags & 0x40) {
    const idLen = buf.readUInt16BE(53);
    out.credentialId = buf.subarray(55, 55 + idLen);
    [out.coseKey] = cborDecode(buf, 55 + idLen);
  }
  return out;
}

function coseToPem(m) {
  const kty = m.get(1);
  let jwk;
  if (kty === 2 && m.get(-1) === 1) jwk = { kty: 'EC', crv: 'P-256', x: b64u(m.get(-2)), y: b64u(m.get(-3)) };
  else if (kty === 3) jwk = { kty: 'RSA', n: b64u(m.get(-1)), e: b64u(m.get(-2)) };
  else throw new Error('Loại khoá passkey không hỗ trợ');
  return crypto.createPublicKey({ key: jwk, format: 'jwk' }).export({ type: 'spki', format: 'pem' });
}

// ---------- mật khẩu ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${b64u(salt)}$${b64u(hash)}`;
}
function checkPassword(pw, stored) {
  const [alg, salt, hash] = String(stored || '').split('$');
  if (alg !== 'scrypt') return false;
  const h = crypto.scryptSync(String(pw), fromB64u(salt), 64);
  const expected = fromB64u(hash);
  return expected.length === h.length && crypto.timingSafeEqual(h, expected);
}
function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Mật khẩu cần ít nhất 8 ký tự.';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Mật khẩu cần có cả chữ và số.';
  return null;
}
function validateUsername(u) {
  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(String(u || ''))) return 'Tên đăng nhập 3–32 ký tự, chỉ gồm chữ không dấu, số, dấu . _ -';
  return null;
}
function randomPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (const b of crypto.randomBytes(14)) s += alphabet[b % alphabet.length];
  return s.slice(0, 10) + crypto.randomInt(10, 99);
}

// ---------- module ----------
module.exports = function createAuth({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const usersFile = path.join(dataDir, 'users.json');
  const secretFile = path.join(dataDir, 'secret.key');
  const initialPwFile = path.join(dataDir, 'admin-initial-password.txt');

  if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  const SECRET = Buffer.from(fs.readFileSync(secretFile, 'utf8').trim(), 'hex');

  let db = { users: [] };
  try { db = JSON.parse(fs.readFileSync(usersFile, 'utf8')); } catch {}
  const save = () => {
    const tmp = usersFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, usersFile);
  };

  // Super admin mặc định
  if (!db.users.some(u => u.role === 'superadmin')) {
    const username = process.env.ADMIN_USERNAME || 'admin';
    const password = process.env.ADMIN_PASSWORD || randomPassword();
    db.users.push({
      id: crypto.randomUUID(), username, role: 'superadmin', passwordHash: hashPassword(password),
      mustChangePassword: true, sessionVersion: 1, passkeys: [], createdAt: new Date().toISOString(),
    });
    save();
    if (!process.env.ADMIN_PASSWORD) {
      fs.writeFileSync(initialPwFile, `Tài khoản super admin mặc định\nTên đăng nhập: ${username}\nMật khẩu: ${password}\n\nĐăng nhập xong sẽ được yêu cầu đổi mật khẩu; file này tự xoá sau khi đổi.\n`, { mode: 0o600 });
    }
    console.log('');
    console.log('  ★ Đã tạo SUPER ADMIN mặc định');
    console.log('    Tên đăng nhập: ' + username);
    console.log('    Mật khẩu:      ' + (process.env.ADMIN_PASSWORD ? '(lấy từ ADMIN_PASSWORD trong .env)' : password));
    console.log('    (Bắt buộc đổi mật khẩu ở lần đăng nhập đầu)');
  }

  // Đặt lại mật khẩu admin từ .env (khi quên mật khẩu): ADMIN_RESET=yes + ADMIN_USERNAME + ADMIN_PASSWORD
  if (String(process.env.ADMIN_RESET || '').toLowerCase() === 'yes' && process.env.ADMIN_PASSWORD) {
    const username = process.env.ADMIN_USERNAME || 'admin';
    let u = db.users.find(x => x.username.toLowerCase() === username.toLowerCase());
    if (!u) {
      u = { id: crypto.randomUUID(), username, passkeys: [], sessionVersion: 0, createdAt: new Date().toISOString() };
      db.users.push(u);
    }
    u.role = 'superadmin';
    u.passwordHash = hashPassword(process.env.ADMIN_PASSWORD);
    u.mustChangePassword = false;
    u.sessionVersion = (u.sessionVersion || 0) + 1;
    save();
    console.log('');
    console.log(`  ★ Đã đặt lại mật khẩu Super Admin "${username}" theo ADMIN_PASSWORD trong .env`);
    console.log('    → Hãy XOÁ dòng ADMIN_RESET=yes trong .env sau khi đăng nhập được.');
  }

  const findUser = id => db.users.find(u => u.id === id);
  const findByName = name => db.users.find(u => u.username.toLowerCase() === String(name || '').toLowerCase());
  const publicUser = u => ({
    id: u.id, username: u.username, role: u.role, mustChangePassword: Boolean(u.mustChangePassword),
    createdAt: u.createdAt, lastLoginAt: u.lastLoginAt || null,
    passkeys: (u.passkeys || []).map(p => ({ id: p.id, name: p.name, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt || null })),
  });

  // ---- phiên đăng nhập ----
  const sign = payload => b64u(crypto.createHmac('sha256', SECRET).update(payload).digest());
  function setSession(res, user) {
    const payload = b64u(JSON.stringify({ u: user.id, v: user.sessionVersion, e: now() + SESSION_DAYS * 864e5 }));
    return `${COOKIE}=${payload}.${sign(payload)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}`;
  }
  function getUser(req) {
    const raw = parseCookies(req)[COOKIE];
    if (!raw || !raw.includes('.')) return null;
    const [payload, sig] = raw.split('.');
    const expected = sign(payload);
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    let data;
    try { data = JSON.parse(fromB64u(payload).toString('utf8')); } catch { return null; }
    if (!data.e || data.e < now()) return null;
    const user = findUser(data.u);
    if (!user || user.sessionVersion !== data.v) return null;
    return user;
  }
  const clearCookie = `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;

  // ---- chống dò mật khẩu ----
  const failures = new Map(); // key -> {count, until}
  function isLocked(key) { const f = failures.get(key); return f && f.until > now(); }
  function fail(key) {
    const f = failures.get(key) || { count: 0, until: 0 };
    f.count++;
    if (f.count >= 5) { f.until = now() + 5 * 60 * 1000; f.count = 0; }
    failures.set(key, f);
  }

  // ---- WebAuthn ----
  const challenges = new Map(); // challenge(b64u) -> {type, userId, exp}
  function newChallenge(type, userId) {
    for (const [k, v] of challenges) if (v.exp < now()) challenges.delete(k);
    const c = b64u(crypto.randomBytes(32));
    challenges.set(c, { type, userId, exp: now() + CHALLENGE_TTL });
    return c;
  }
  function rpFrom(req) {
    const host = String(req.headers.host || 'localhost');
    return { rpId: host.replace(/:\d+$/, ''), origin: `http://${host}` };
  }
  function checkClientData(req, clientDataJSON, type) {
    const cd = JSON.parse(fromB64u(clientDataJSON).toString('utf8'));
    if (cd.type !== type) throw new Error('Sai loại yêu cầu passkey');
    const ch = challenges.get(cd.challenge);
    if (!ch || ch.exp < now() || ch.type !== type) throw new Error('Phiên passkey đã hết hạn, hãy thử lại');
    challenges.delete(cd.challenge);
    const { origin } = rpFrom(req);
    if (cd.origin !== origin && cd.origin !== origin.replace('http://', 'https://')) throw new Error('Nguồn truy cập không hợp lệ');
    return ch;
  }

  // ---------- router ----------
  async function handle(req, res, url) {
    const p = url.pathname;
    if (!p.startsWith('/api/auth/') && !p.startsWith('/api/me') && !p.startsWith('/api/users')) return false;
    if (req.method !== 'GET' && !String(req.headers['content-type'] || '').includes('application/json')) {
      json(res, 415, { error: 'Yêu cầu không hợp lệ' }); return true;
    }
    try {
      const body = req.method === 'POST' ? await readBody(req) : {};

      // ----- công khai -----
      if (req.method === 'POST' && p === '/api/auth/login') {
        const key = `${String(body.username || '').toLowerCase()}|${req.socket.remoteAddress}`;
        if (isLocked(key)) return json(res, 429, { error: 'Sai quá nhiều lần. Thử lại sau 5 phút.' }), true;
        const u = findByName(body.username);
        if (!u || !checkPassword(body.password, u.passwordHash)) {
          fail(key);
          return json(res, 401, { error: 'Tên đăng nhập hoặc mật khẩu không đúng.' }), true;
        }
        failures.delete(key);
        u.lastLoginAt = new Date().toISOString(); save();
        return json(res, 200, { ok: true, mustChangePassword: Boolean(u.mustChangePassword) }, { 'Set-Cookie': setSession(res, u) }), true;
      }
      if (req.method === 'POST' && p === '/api/auth/logout') {
        return json(res, 200, { ok: true }, { 'Set-Cookie': clearCookie }), true;
      }
      if (req.method === 'POST' && p === '/api/auth/passkey/options') {
        const { rpId } = rpFrom(req);
        return json(res, 200, { challenge: newChallenge('webauthn.get'), rpId, timeout: 60000, userVerification: 'preferred', allowCredentials: [] }), true;
      }
      if (req.method === 'POST' && p === '/api/auth/passkey/verify') {
        const c = body.credential || {};
        const r = c.response || {};
        checkClientData(req, r.clientDataJSON, 'webauthn.get');
        let owner = null, pk = null;
        for (const u of db.users) { const k = (u.passkeys || []).find(x => x.id === c.id); if (k) { owner = u; pk = k; break; } }
        if (!owner) throw new Error('Passkey này chưa được đăng ký cho tài khoản nào');
        const authData = fromB64u(r.authenticatorData);
        const ad = parseAuthData(authData);
        if (!ad.rpIdHash.equals(sha256(rpFrom(req).rpId))) throw new Error('Passkey không thuộc trang này');
        if (!ad.userPresent) throw new Error('Chưa xác nhận trên thiết bị');
        const signed = Buffer.concat([authData, sha256(fromB64u(r.clientDataJSON))]);
        if (!crypto.verify('sha256', signed, pk.publicKey, fromB64u(r.signature))) throw new Error('Chữ ký passkey không hợp lệ');
        if (ad.counter && pk.counter && ad.counter <= pk.counter) throw new Error('Passkey có dấu hiệu bị sao chép');
        pk.counter = ad.counter; pk.lastUsedAt = new Date().toISOString();
        owner.lastLoginAt = pk.lastUsedAt; save();
        return json(res, 200, { ok: true, mustChangePassword: Boolean(owner.mustChangePassword) }, { 'Set-Cookie': setSession(res, owner) }), true;
      }

      // ----- cần đăng nhập -----
      const me = getUser(req);
      if (!me) return json(res, 401, { error: 'Chưa đăng nhập' }), true;

      if (req.method === 'GET' && p === '/api/me') return json(res, 200, publicUser(me)), true;

      if (req.method === 'POST' && p === '/api/me/password') {
        if (!checkPassword(body.current, me.passwordHash)) return json(res, 400, { error: 'Mật khẩu hiện tại không đúng.' }), true;
        const err = validatePassword(body.next);
        if (err) return json(res, 400, { error: err }), true;
        if (body.next === body.current) return json(res, 400, { error: 'Mật khẩu mới phải khác mật khẩu cũ.' }), true;
        me.passwordHash = hashPassword(body.next);
        me.mustChangePassword = false;
        me.sessionVersion++;
        save();
        if (me.role === 'superadmin' && fs.existsSync(initialPwFile)) fs.rmSync(initialPwFile, { force: true });
        return json(res, 200, { ok: true }, { 'Set-Cookie': setSession(res, me) }), true;
      }

      if (req.method === 'POST' && p === '/api/me/passkeys/options') {
        const { rpId } = rpFrom(req);
        return json(res, 200, {
          challenge: newChallenge('webauthn.create', me.id),
          rp: { name: 'AI Dev Team', id: rpId },
          user: { id: b64u(Buffer.from(me.id)), name: me.username, displayName: me.username },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
          authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'preferred' },
          excludeCredentials: (me.passkeys || []).map(k => ({ type: 'public-key', id: k.id })),
          attestation: 'none', timeout: 60000,
        }), true;
      }
      if (req.method === 'POST' && p === '/api/me/passkeys/verify') {
        const c = body.credential || {};
        const r = c.response || {};
        const ch = checkClientData(req, r.clientDataJSON, 'webauthn.create');
        if (ch.userId !== me.id) throw new Error('Phiên passkey không khớp tài khoản');
        const [att] = cborDecode(fromB64u(r.attestationObject));
        const ad = parseAuthData(att.get('authData'));
        if (!ad.rpIdHash.equals(sha256(rpFrom(req).rpId))) throw new Error('Passkey không thuộc trang này');
        if (!ad.userPresent || !ad.credentialId) throw new Error('Thiết bị không trả về passkey hợp lệ');
        const id = b64u(ad.credentialId);
        if (db.users.some(u => (u.passkeys || []).some(k => k.id === id))) throw new Error('Passkey này đã được đăng ký');
        me.passkeys = me.passkeys || [];
        me.passkeys.push({
          id, publicKey: coseToPem(ad.coseKey), counter: ad.counter,
          name: String(body.name || '').trim().slice(0, 40) || `Passkey ${me.passkeys.length + 1}`,
          createdAt: new Date().toISOString(),
        });
        save();
        return json(res, 200, { ok: true, user: publicUser(me) }), true;
      }
      if (req.method === 'POST' && p === '/api/me/passkeys/delete') {
        me.passkeys = (me.passkeys || []).filter(k => k.id !== body.id);
        save();
        return json(res, 200, { ok: true, user: publicUser(me) }), true;
      }

      // ----- chỉ super admin -----
      if (p.startsWith('/api/users')) {
        if (me.role !== 'superadmin') return json(res, 403, { error: 'Chỉ Super Admin mới được quản lý người dùng.' }), true;
        if (req.method === 'GET' && p === '/api/users') return json(res, 200, { users: db.users.map(publicUser) }), true;
        if (req.method === 'POST' && p === '/api/users') {
          const e1 = validateUsername(body.username); if (e1) return json(res, 400, { error: e1 }), true;
          if (findByName(body.username)) return json(res, 400, { error: 'Tên đăng nhập đã tồn tại.' }), true;
          const e2 = validatePassword(body.password); if (e2) return json(res, 400, { error: e2 }), true;
          const role = body.role === 'superadmin' ? 'superadmin' : 'user';
          const u = {
            id: crypto.randomUUID(), username: body.username, role, passwordHash: hashPassword(body.password),
            mustChangePassword: body.mustChangePassword !== false, sessionVersion: 1, passkeys: [],
            createdAt: new Date().toISOString(), createdBy: me.username,
          };
          db.users.push(u); save();
          return json(res, 200, { ok: true, user: publicUser(u) }), true;
        }
        if (req.method === 'POST' && p === '/api/users/reset') {
          const u = findUser(body.id); if (!u) return json(res, 404, { error: 'Không tìm thấy người dùng.' }), true;
          const e = validatePassword(body.password); if (e) return json(res, 400, { error: e }), true;
          u.passwordHash = hashPassword(body.password); u.mustChangePassword = true; u.sessionVersion++; save();
          return json(res, 200, { ok: true }), true;
        }
        if (req.method === 'POST' && p === '/api/users/delete') {
          const u = findUser(body.id); if (!u) return json(res, 404, { error: 'Không tìm thấy người dùng.' }), true;
          if (u.id === me.id) return json(res, 400, { error: 'Không thể tự xoá tài khoản của mình.' }), true;
          if (u.role === 'superadmin' && db.users.filter(x => x.role === 'superadmin').length <= 1) {
            return json(res, 400, { error: 'Phải còn ít nhất 1 Super Admin.' }), true;
          }
          db.users = db.users.filter(x => x.id !== u.id); save();
          return json(res, 200, { ok: true }), true;
        }
      }
      json(res, 404, { error: 'Not found' });
      return true;
    } catch (e) {
      json(res, 400, { error: e.message });
      return true;
    }
  }

  return { handle, getUser, publicUser };
};
