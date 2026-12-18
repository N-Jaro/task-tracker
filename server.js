'use strict';
// ระบบติดตามงาน: web page + REST API (password login) + MCP endpoint (OAuth) in one process.
const fs = require('fs');
const path = require('path');

// Load .env if present (without overriding env vars already set in DirectAdmin / Docker).
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    process.env[m[1]] = v;
  }
}
if (!process.env.TZ) process.env.TZ = 'Asia/Bangkok';

const express = require('express');
const cookieParser = require('cookie-parser');
const { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } = require('@modelcontextprotocol/sdk/server/auth/router.js');
const { requireBearerAuth } = require('@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');

const store = require('./src/db');
const L = require('./src/logic');
const { AREAS, BASE } = require('./src/catalog');
const auth = require('./src/auth');
const oauth = require('./src/oauth');
const calendar = require('./src/calendar');
const passkey = require('./src/passkey');
const notify = require('./src/notify');
const { buildServer } = require('./src/mcp');

const PUBLIC_URL = (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '');
const PORT = Number(process.env.PORT || 3000);
if (!process.env.ADMIN_PASSWORD_HASH) console.warn('WARNING: ADMIN_PASSWORD_HASH is not set, so nobody can log in. Run: npm run hash-password');

const app = express();
app.set('trust proxy', 1);           // behind Nginx
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
  next();
});
app.use(cookieParser());

app.get('/healthz', (req, res) => res.json({ ok: true }));

/* ---------- OAuth (metadata, client registration, authorize, token, revoke) for the MCP connector ---------- */
const mcpUrl = new URL(PUBLIC_URL + '/mcp');
app.use(mcpAuthRouter({ provider: oauth.provider, issuerUrl: new URL(PUBLIC_URL), resourceServerUrl: mcpUrl, resourceName: 'ระบบติดตามงาน' }));
app.post('/oauth/approve', express.urlencoded({ extended: false }), (req, res) => {
  const id = String(req.body.req || '');
  if (!oauth.pendingExists(id)) return res.status(400).type('html').send(auth.page({ title: 'คำขอหมดอายุ', intro: 'กรุณาเริ่มเชื่อมต่อใหม่จากแอป AI', action: '#', button: 'ปิด', needPassword: false }));
  const r = auth.hasSession(req) ? 'ok' : auth.verifyLogin(req.ip, req.body.password);
  if (r !== 'ok') return res.status(401).type('html').send(auth.page({
    title: 'อนุญาตการเข้าถึง', error: r === 'locked' ? 'ลองผิดหลายครั้ง กรุณารอ 15 นาที' : 'รหัสผ่านไม่ถูกต้อง',
    action: '/oauth/approve', hidden: { req: id }, button: 'อนุญาต' }));
  const to = oauth.approve(id);
  if (!to) return res.status(400).send('Request expired');
  res.redirect(302, to);
});

/* ---------- MCP endpoint (stateless Streamable HTTP) ---------- */
const bearer = requireBearerAuth({ verifier: oauth.provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) });
app.post('/mcp', bearer, express.json({ limit: '1mb' }), async (req, res) => {
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error('mcp error', e);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
  }
});
const noSession = (req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
app.get('/mcp', bearer, noSession);
app.delete('/mcp', bearer, noSession);

/* ---------- Web login ---------- */
app.get('/login', (req, res) => auth.hasSession(req) ? res.redirect('/') : res.type('html').send(auth.page({ title: 'ระบบติดตามงาน', action: '/login', button: 'เข้าสู่ระบบ', hasPasskeys: passkey.hasPasskeys() })));
app.post('/login', express.urlencoded({ extended: false }), (req, res) => {
  const r = auth.verifyLogin(req.ip, req.body.password);
  if (r !== 'ok') return res.status(401).type('html').send(auth.page({ title: 'ระบบติดตามงาน', error: r === 'locked' ? 'ลองผิดหลายครั้ง กรุณารอ 15 นาที' : 'รหัสผ่านไม่ถูกต้อง', action: '/login', button: 'เข้าสู่ระบบ', hasPasskeys: passkey.hasPasskeys() }));
  auth.createSession(res); res.redirect('/');
});
app.post('/auth/passkey/options', express.json({ limit: '64kb' }), async (req, res) => {
  try {
    const out = await passkey.beginAuth(PUBLIC_URL);
    if (!out) return res.status(404).json({ error: 'ยังไม่ได้ลงทะเบียนลายนิ้วมือ' });
    res.json(out);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/auth/passkey/verify', express.json({ limit: '64kb' }), async (req, res) => {
  try {
    await passkey.finishAuth(PUBLIC_URL, req.body || {});
    auth.createSession(res);
    res.json({ ok: true });
  } catch (e) { res.status(401).json({ error: e.message }); }
});
app.post('/logout', (req, res) => { auth.endSession(req, res); res.redirect('/login'); });

/* ---------- REST API for the web page (session cookie) ---------- */
const api = express.Router();
api.use(auth.requireSession);
api.use(express.json({ limit: '15mb' }));
// Cross-site requests can't add this header, so it blocks CSRF on top of SameSite cookies.
api.use((req, res, next) => (req.method === 'GET' || req.get('X-Tracker') === '1') ? next() : res.status(403).json({ error: 'missing header' }));

const UPLOAD_DIR = path.join(store.DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const SAFE_FILE = /^[a-zA-Z0-9._-]{1,120}$/;
api.post('/upload', (req, res) => {
  try {
    const dataUrl = String(req.body?.dataUrl || '');
    const m = dataUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return res.status(400).json({ error: 'รองรับเฉพาะไฟล์ภาพ JPG, PNG, WebP' });
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > 4 * 1024 * 1024) return res.status(400).json({ error: 'ไฟล์ภาพใหญ่เกิน 4 MB' });
    const file = `${L.newId('img')}.${ext}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, file), buf);
    res.json({ file });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
const ALLOWED_DOC_EXT = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'zip']);
api.post('/upload-file', (req, res) => {
  try {
    const dataUrl = String(req.body?.dataUrl || '');
    const origName = String(req.body?.name || 'file').replace(/[\\/\r\n]/g, '').slice(0, 180) || 'file';
    const ext = (origName.includes('.') ? origName.split('.').pop() : '').toLowerCase();
    if (!ALLOWED_DOC_EXT.has(ext)) return res.status(400).json({ error: 'รองรับไฟล์ PDF, Word, Excel, PowerPoint, TXT, CSV, ZIP' });
    const comma = dataUrl.indexOf(';base64,');
    if (!dataUrl.startsWith('data:') || comma < 0) return res.status(400).json({ error: 'ข้อมูลไฟล์ไม่ถูกต้อง' });
    const buf = Buffer.from(dataUrl.slice(comma + 8), 'base64');
    if (!buf.length || buf.length > 10 * 1024 * 1024) return res.status(400).json({ error: 'ไฟล์ใหญ่เกิน 10 MB' });
    const file = `${L.newId('doc')}.${ext}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, file), buf);
    res.json({ file, name: origName });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
api.get('/uploads/:file', (req, res) => {
  const f = req.params.file;
  if (!SAFE_FILE.test(f)) return res.status(400).end();
  const full = path.join(UPLOAD_DIR, f);
  if (!fs.existsSync(full)) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.sendFile(full);
});
api.delete('/uploads/:file', (req, res) => {
  const f = req.params.file;
  if (!SAFE_FILE.test(f)) return res.status(400).json({ error: 'bad file' });
  const full = path.join(UPLOAD_DIR, f);
  if (fs.existsSync(full)) fs.unlinkSync(full);
  res.json({ deleted: true });
});
api.get('/data', (req, res) => res.json({ version: store.version(), today: L.today(), projects: store.all('projects'), tasks: store.all('tasks') }));
api.get('/version', (req, res) => res.json({ version: store.version() }));
for (const c of ['projects', 'tasks']) {
  const clean = c === 'tasks' ? L.cleanTask : L.cleanProject;
  api.put(`/${c}/:id`, (req, res) => {
    try {
      const id = req.params.id;
      if (!id || id.length > 100) throw new L.InputError('bad id');
      const prev = store.get(c, id) || {};
      res.json(store.put(c, { id, ...clean(req.body || {}, prev) }));
    } catch (e) { res.status(e instanceof L.InputError ? 400 : 500).json({ error: e.message }); }
  });
  api.delete(`/${c}/:id`, (req, res) => res.json({ deleted: store.remove(c, req.params.id) }));
}
api.post('/projects/:id/close', (req, res) => {
  try { res.json(L.closeProject(store, req.params.id, { summary: req.body?.summary })); }
  catch (e) { res.status(e instanceof L.InputError ? 400 : 500).json({ error: e.message }); }
});
api.post('/projects/:id/reopen', (req, res) => {
  try { res.json(L.reopenProject(store, req.params.id)); }
  catch (e) { res.status(e instanceof L.InputError ? 400 : 500).json({ error: e.message }); }
});
api.get('/export', (req, res) => {
  res.set('Content-Disposition', `attachment; filename="tracker-backup-${L.today()}.json"`);
  res.json({ exported: new Date().toISOString(), projects: store.all('projects'), tasks: store.all('tasks') });
});
api.get('/connections', (req, res) => res.json(oauth.listConnections()));
api.delete('/connections/:id', (req, res) => res.json({ revoked: oauth.revokeClient(req.params.id) }));
api.get('/passkeys', (req, res) => res.json(passkey.listPasskeys()));
api.post('/passkeys/register/options', async (req, res) => {
  try { res.json(await passkey.beginRegister(PUBLIC_URL)); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
api.post('/passkeys/register/verify', async (req, res) => {
  try { res.json(await passkey.finishRegister(PUBLIC_URL, req.body || {}, req.get('user-agent'))); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
api.delete('/passkeys/:id', (req, res) => res.json({ deleted: passkey.removePasskey(req.params.id) }));
api.get('/push/config', (req, res) => res.json({
  vapidPublicKey: notify.vapidPublicKey(),
  telegramConfigured: notify.telegramConfigured(),
  subscriptions: notify.listSubs()
}));
api.post('/push/subscribe', (req, res) => {
  try { res.json(notify.saveSub(req.body, req.get('user-agent'))); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
api.delete('/push/subscribe', (req, res) => res.json({ deleted: notify.removeSub(String(req.body?.endpoint || '')) }));
api.post('/push/test', async (req, res) => {
  try {
    res.json(await notify.sendAll({
      title: '🔔 ทดสอบการแจ้งเตือน',
      body: 'ระบบแจ้งเตือน work.nattapon.io ทำงานปกติแล้ว',
      url: '/#tasks',
      tag: 'test'
    }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
api.get('/calendar', async (req, res) => {
  try {
    const days = Math.min(30, Math.max(1, Number(req.query.days) || 14));
    res.json(await calendar.upcoming({ days, force: req.query.refresh === '1' }));
  } catch (e) { res.status(502).json({ configured: true, events: [], error: e.message }); }
});
app.use('/api', api);

/* ---------- Public PWA assets (must load without session for Home Screen install) ---------- */
const pubDir = path.join(__dirname, 'public');
for (const f of ['manifest.webmanifest', 'sw.js', 'icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'badge-96.png']) {
  app.get('/' + f, (req, res) => res.sendFile(path.join(pubDir, f)));
}

/* ---------- Web page ---------- */
const catalogJs = `window.AREAS=${JSON.stringify(AREAS).replace(/</g, '\\u003c')};window.EO_BASE=${JSON.stringify(BASE)};`;
app.get('/catalog.js', auth.requireSession, (req, res) => res.type('application/javascript').send(catalogJs));
app.use(auth.requireSession, express.static(pubDir, { index: 'index.html', maxAge: 0 }));

app.listen(PORT, () => console.log(`ระบบติดตามงาน on :${PORT}  (public URL ${PUBLIC_URL}, data in ${store.DATA_DIR})`));
