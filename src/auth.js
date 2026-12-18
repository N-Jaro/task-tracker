'use strict';
// Single-user password login for the web page, with sessions stored hashed in SQLite.
const crypto = require('crypto');
const { db } = require('./db');

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const SESSION_DAYS = 30;
const COOKIE = 'tt_sid';

// Password hash format: scrypt:<salt hex>:<hash hex>   (create with: npm run hash-password)
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt:${salt.toString('hex')}:${h.toString('hex')}`;
}
function checkPassword(pw) {
  const stored = process.env.ADMIN_PASSWORD_HASH || '';
  const [kind, saltHex, hashHex] = stored.split(':');
  if (kind !== 'scrypt' || !saltHex || !hashHex || typeof pw !== 'string' || !pw) return false;
  const h = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(hashHex, 'hex');
  return want.length === h.length && crypto.timingSafeEqual(h, want);
}

// Slows down guessing: 5 failed tries per IP per 15 minutes, then a lockout until the window ends.
const fails = new Map();
function limited(ip) {
  const f = fails.get(ip); if (!f) return false;
  if (Date.now() - f.start > 15 * 60e3) { fails.delete(ip); return false; }
  return f.n >= 5;
}
function noteFail(ip) { const f = fails.get(ip); if (!f || Date.now() - f.start > 15 * 60e3) fails.set(ip, { n: 1, start: Date.now() }); else f.n++; }
function verifyLogin(ip, pw) {
  if (limited(ip)) return 'locked';
  if (checkPassword(pw)) { fails.delete(ip); return 'ok'; }
  noteFail(ip); return 'bad';
}

function createSession(res) {
  const tok = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (hash, expires) VALUES (?, ?)').run(sha(tok), Date.now() + SESSION_DAYS * 864e5);
  res.cookie(COOKIE, tok, { httpOnly: true, secure: process.env.COOKIE_SECURE !== 'false', sameSite: 'lax', maxAge: SESSION_DAYS * 864e5, path: '/' });
}
function hasSession(req) {
  const tok = req.cookies?.[COOKIE]; if (!tok) return false;
  const r = db.prepare('SELECT expires FROM sessions WHERE hash = ?').get(sha(tok));
  return !!r && r.expires > Date.now();
}
function endSession(req, res) {
  const tok = req.cookies?.[COOKIE]; if (tok) db.prepare('DELETE FROM sessions WHERE hash = ?').run(sha(tok));
  res.clearCookie(COOKIE, { path: '/' });
}
function requireSession(req, res, next) {
  if (hasSession(req)) return next();
  if (req.originalUrl.startsWith('/api/')) return res.status(401).json({ error: 'login required' });
  res.redirect('/login');
}
setInterval(() => {
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(now);
  for (const [ip, f] of fails) if (now - f.start > 15 * 60e3) fails.delete(ip);
}, 3600e3).unref();

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// One page used for both the normal login and the "allow AI access" screen.
function page({ title, intro = '', error = '', action, hidden = {}, button, needPassword = true, hasPasskeys = false }) {
  const pkBtn = hasPasskeys ? `<button type="button" id="pkBtn" class="pk">เข้าสู่ระบบด้วยลายนิ้วมือ / Face ID</button><p id="pkErr" class="err" hidden></p><div class="sep">หรือใช้รหัสผ่าน</div>` : '';
  const pkScript = hasPasskeys ? `<script>
(function(){
  const b=document.getElementById('pkBtn'),e=document.getElementById('pkErr');
  if(!b||!window.PublicKeyCredential){if(b)b.hidden=true;return;}
  const dec=s=>{s=s.replace(/-/g,'+').replace(/_/g,'/');while(s.length%4)s+='=';return Uint8Array.from(atob(s),c=>c.charCodeAt(0));};
  const enc=buf=>btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
  b.onclick=async()=>{
    e.hidden=true;b.disabled=true;
    try{
      const r1=await fetch('/auth/passkey/options',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      const {challengeId,options,error}=await r1.json();if(!r1.ok)throw new Error(error||'เริ่มยืนยันไม่สำเร็จ');
      const pk={...options,challenge:dec(options.challenge),allowCredentials:(options.allowCredentials||[]).map(c=>({...c,id:dec(c.id)}))};
      const cred=await navigator.credentials.get({publicKey:pk});
      const resp={id:cred.id,rawId:enc(cred.rawId),type:cred.type,authenticatorAttachment:cred.authenticatorAttachment||undefined,
        response:{clientDataJSON:enc(cred.response.clientDataJSON),authenticatorData:enc(cred.response.authenticatorData),signature:enc(cred.response.signature),userHandle:cred.response.userHandle?enc(cred.response.userHandle):null},
        clientExtensionResults:cred.getClientExtensionResults?cred.getClientExtensionResults():{}};
      const r2=await fetch('/auth/passkey/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({challengeId,response:resp})});
      const j2=await r2.json();if(!r2.ok)throw new Error(j2.error||'ยืนยันตัวตนไม่สำเร็จ');
      location.href='/';
    }catch(err){if(err.name!=='AbortError'&&err.name!=='NotAllowedError'){e.textContent=err.message;e.hidden=false;}b.disabled=false;}
  };
})();
</script>` : '';
  return `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="robots" content="noindex">
<style>:root{color-scheme:light dark;--acc:#e5481d}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--acc);font:16px/1.6 "IBM Plex Sans Thai",system-ui,sans-serif}
form{background:Canvas;color:CanvasText;padding:28px;border-radius:16px;width:min(380px,calc(100% - 32px));display:grid;gap:12px}
h1{margin:0;font-size:26px;line-height:1.15}p{margin:0;opacity:.8}input,button{font:inherit;min-height:46px;border-radius:10px;padding:0 12px;border:1px solid #8885}
button{background:var(--acc);color:#fff;border-color:var(--acc);font-weight:600;cursor:pointer}
button.pk{background:CanvasText;color:Canvas;border-color:CanvasText}
.sep{text-align:center;font-size:13px;opacity:.6;margin:2px 0}.err{color:var(--acc);font-weight:600}</style></head>
<body><form method="post" action="${esc(action)}"><h1>${esc(title)}</h1>${intro ? `<p>${esc(intro)}</p>` : ''}${error ? `<p class="err">${esc(error)}</p>` : ''}
${pkBtn}
${Object.entries(hidden).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')}
${needPassword ? '<label for="pw">รหัสผ่าน</label><input id="pw" name="password" type="password" autocomplete="current-password" required' + (hasPasskeys ? '' : ' autofocus') + '>' : ''}
<button>${esc(button)}</button></form>${pkScript}</body></html>`;
}

module.exports = { hashPassword, verifyLogin, createSession, hasSession, endSession, requireSession, page, sha };
