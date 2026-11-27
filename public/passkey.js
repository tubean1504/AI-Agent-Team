// Tiện ích passkey (WebAuthn) dùng chung cho trang đăng nhập và trang chính.
window.Passkey = (() => {
  const b2u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const u2b = s => {
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer;
  };
  async function post(url, body) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Có lỗi xảy ra');
    return data;
  }
  function friendly(e) {
    if (e && (e.name === 'NotAllowedError' || e.name === 'AbortError')) return 'Bạn đã huỷ hoặc hết thời gian xác nhận passkey.';
    if (e && e.name === 'InvalidStateError') return 'Passkey này đã được đăng ký trên thiết bị.';
    if (e && e.name === 'SecurityError') return 'Passkey chỉ hoạt động khi mở bằng địa chỉ http://localhost.';
    return (e && e.message) || 'Có lỗi xảy ra với passkey.';
  }
  const supported = () => Boolean(window.PublicKeyCredential && navigator.credentials);

  async function login() {
    const o = await post('/api/auth/passkey/options');
    const cred = await navigator.credentials.get({
      publicKey: { challenge: u2b(o.challenge), rpId: o.rpId, timeout: o.timeout, userVerification: o.userVerification, allowCredentials: [] },
    });
    return post('/api/auth/passkey/verify', {
      credential: {
        id: cred.id, type: cred.type,
        response: {
          clientDataJSON: b2u(cred.response.clientDataJSON),
          authenticatorData: b2u(cred.response.authenticatorData),
          signature: b2u(cred.response.signature),
          userHandle: cred.response.userHandle ? b2u(cred.response.userHandle) : null,
        },
      },
    });
  }

  async function register(name) {
    const o = await post('/api/me/passkeys/options');
    const cred = await navigator.credentials.create({
      publicKey: {
        ...o,
        challenge: u2b(o.challenge),
        user: { ...o.user, id: u2b(o.user.id) },
        excludeCredentials: o.excludeCredentials.map(c => ({ ...c, id: u2b(c.id) })),
      },
    });
    return post('/api/me/passkeys/verify', {
      name,
      credential: {
        id: cred.id, type: cred.type,
        response: { clientDataJSON: b2u(cred.response.clientDataJSON), attestationObject: b2u(cred.response.attestationObject) },
      },
    });
  }

  return { supported, login, register, post, friendly };
})();
