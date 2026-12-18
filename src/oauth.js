'use strict';
// OAuth 2.1 provider for the MCP endpoint (used by claude.ai custom connectors).
// The SDK's mcpAuthRouter handles metadata, dynamic client registration, PKCE checks and the token endpoint;
// this file stores clients, codes and tokens, and shows the approval screen (password required).
const crypto = require('crypto');
const { db } = require('./db');
const { page, hasSession, sha } = require('./auth');
const { InvalidTokenError, InvalidGrantError } = require('@modelcontextprotocol/sdk/server/auth/errors.js');

const ACCESS_TTL = 24 * 3600;        // seconds
const REFRESH_TTL = 180 * 24 * 3600; // seconds

function pruneClients(maxAgeMs = 24 * 3600e3) {
  const now = Date.now();
  db.prepare(`DELETE FROM oauth_clients WHERE created < ?
    AND client_id NOT IN (SELECT client_id FROM oauth_tokens WHERE expires > ?)
    AND client_id NOT IN (SELECT client_id FROM oauth_codes WHERE expires > ?)`).run(now - maxAgeMs, now, now);
}

const clientsStore = {
  getClient(id) {
    const r = db.prepare('SELECT data FROM oauth_clients WHERE client_id = ?').get(id);
    return r ? JSON.parse(r.data) : undefined;
  },
  registerClient(client) {
    pruneClients();
    if (db.prepare('SELECT COUNT(*) n FROM oauth_clients').get().n >= 50) pruneClients(10 * 60e3);
    const n = db.prepare('SELECT COUNT(*) n FROM oauth_clients').get().n;
    if (n >= 50) throw new Error('too many registered clients');
    const full = { ...client, client_id: client.client_id || crypto.randomUUID(), client_id_issued_at: Math.floor(Date.now() / 1000) };
    db.prepare('INSERT INTO oauth_clients (client_id, data, created) VALUES (?, ?, ?)').run(full.client_id, JSON.stringify(full), Date.now());
    return full;
  }
};

function issueTokens(clientId, resource, scopes) {
  const access = crypto.randomBytes(32).toString('base64url');
  const refresh = crypto.randomBytes(32).toString('base64url');
  const now = Date.now(), ins = db.prepare('INSERT INTO oauth_tokens (token_hash, kind, client_id, resource, scopes, expires, created) VALUES (?, ?, ?, ?, ?, ?, ?)');
  ins.run(sha(access), 'access', clientId, resource || null, scopes || '', now + ACCESS_TTL * 1000, now);
  ins.run(sha(refresh), 'refresh', clientId, resource || null, scopes || '', now + REFRESH_TTL * 1000, now);
  return { access_token: access, token_type: 'bearer', expires_in: ACCESS_TTL, refresh_token: refresh, ...(scopes ? { scope: scopes } : {}) };
}

const provider = {
  clientsStore,

  async authorize(client, params, res) {
    const id = crypto.randomBytes(24).toString('base64url');
    db.prepare('INSERT INTO oauth_pending (id, client_id, params, expires) VALUES (?, ?, ?, ?)')
      .run(id, client.client_id, JSON.stringify({ ...params, resource: params.resource ? String(params.resource) : undefined }), Date.now() + 10 * 60e3);
    const name = client.client_name || 'แอปพลิเคชัน AI';
    res.type('html').send(page({
      title: 'อนุญาตการเข้าถึง',
      intro: `${name} ขอสิทธิ์อ่านและแก้ไขงานและโครงการในระบบติดตามงานของคุณ ใส่รหัสผ่านเพื่ออนุญาต หรือปิดหน้านี้เพื่อปฏิเสธ`,
      action: '/oauth/approve', hidden: { req: id }, button: 'อนุญาต',
      needPassword: !hasSession(res.req)
    }));
  },

  async challengeForAuthorizationCode(client, code) {
    const r = db.prepare('SELECT challenge, client_id FROM oauth_codes WHERE code_hash = ?').get(sha(code));
    if (!r || r.client_id !== client.client_id) throw new InvalidGrantError('Invalid authorization code');
    return r.challenge;
  },

  async exchangeAuthorizationCode(client, code, _verifier, redirectUri) {
    const r = db.prepare('SELECT * FROM oauth_codes WHERE code_hash = ?').get(sha(code));
    db.prepare('DELETE FROM oauth_codes WHERE code_hash = ?').run(sha(code)); // single use
    if (!r || r.client_id !== client.client_id || r.expires < Date.now()) throw new InvalidGrantError('Invalid authorization code');
    if (redirectUri && redirectUri !== r.redirect_uri) throw new InvalidGrantError('redirect_uri mismatch');
    return issueTokens(client.client_id, r.resource, r.scopes);
  },

  async exchangeRefreshToken(client, refreshToken) {
    const h = sha(refreshToken);
    const r = db.prepare(`SELECT * FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh'`).get(h);
    if (!r || r.client_id !== client.client_id || r.expires < Date.now()) throw new InvalidGrantError('Invalid refresh token');
    db.prepare('DELETE FROM oauth_tokens WHERE token_hash = ?').run(h); // rotate
    return issueTokens(client.client_id, r.resource, r.scopes);
  },

  async verifyAccessToken(token) {
    const r = db.prepare(`SELECT * FROM oauth_tokens WHERE token_hash = ? AND kind = 'access'`).get(sha(token));
    if (!r || r.expires < Date.now()) throw new InvalidTokenError('Invalid or expired token');
    return { token, clientId: r.client_id, scopes: r.scopes ? r.scopes.split(' ') : [], expiresAt: Math.floor(r.expires / 1000) };
  },

  async revokeToken(client, { token }) {
    db.prepare('DELETE FROM oauth_tokens WHERE token_hash = ? AND client_id = ?').run(sha(token), client.client_id);
  }
};

// Called by POST /oauth/approve once the password (or a web session) is confirmed.
function approve(reqId) {
  const row = db.prepare('SELECT client_id, params, expires FROM oauth_pending WHERE id = ?').get(reqId);
  db.prepare('DELETE FROM oauth_pending WHERE id = ?').run(reqId);
  if (!row || row.expires < Date.now()) return null;
  const params = JSON.parse(row.params);
  const code = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO oauth_codes (code_hash, client_id, challenge, redirect_uri, resource, scopes, expires) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(sha(code), row.client_id, params.codeChallenge, params.redirectUri, params.resource ? String(params.resource) : null, (params.scopes || []).join(' '), Date.now() + 10 * 60e3);
  const u = new URL(params.redirectUri);
  u.searchParams.set('code', code);
  if (params.state) u.searchParams.set('state', params.state);
  return u.toString();
}
function pendingExists(id) {
  const r = db.prepare('SELECT expires FROM oauth_pending WHERE id = ?').get(id);
  return !!r && r.expires > Date.now();
}

// Lists and revokes connected AI apps (shown on the page's settings dialog).
function listConnections() {
  return db.prepare(`SELECT c.client_id, c.data, MAX(t.created) last FROM oauth_tokens t JOIN oauth_clients c ON c.client_id = t.client_id
                     WHERE t.expires > ? GROUP BY c.client_id ORDER BY last DESC`).all(Date.now())
    .map(r => ({ id: r.client_id, name: JSON.parse(r.data).client_name || r.client_id, lastAuthorized: r.last }));
}
function revokeClient(id) {
  const n = db.prepare('DELETE FROM oauth_tokens WHERE client_id = ?').run(id).changes;
  db.prepare('DELETE FROM oauth_codes WHERE client_id = ?').run(id);
  db.prepare('DELETE FROM oauth_clients WHERE client_id = ?').run(id);
  return n;
}

setInterval(() => {
  const now = Date.now();
  db.prepare('DELETE FROM oauth_pending WHERE expires < ?').run(now);
  db.prepare('DELETE FROM oauth_codes WHERE expires < ?').run(now);
  db.prepare('DELETE FROM oauth_tokens WHERE expires < ?').run(now);
  pruneClients();
}, 3600e3).unref();

module.exports = { provider, approve, pendingExists, listConnections, revokeClient };
