'use strict';
// SQLite storage. Projects and tasks are stored as JSON documents (same shape the web page uses).
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, 'tracker.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tasks    (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS meta     (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_clients (client_id TEXT PRIMARY KEY, data TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_codes (code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, challenge TEXT NOT NULL,
  redirect_uri TEXT NOT NULL, resource TEXT, scopes TEXT, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_pending (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, params TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_tokens (token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, client_id TEXT NOT NULL,
  resource TEXT, scopes TEXT, expires INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, public_key TEXT NOT NULL, counter INTEGER NOT NULL,
  transports TEXT, name TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS webauthn_challenges (id TEXT PRIMARY KEY, challenge TEXT NOT NULL, kind TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, data TEXT NOT NULL, name TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS notif_log (k TEXT PRIMARY KEY, sent_at INTEGER NOT NULL);
`);

const COLS = { projects: 'projects', tasks: 'tasks' };
const col = c => { if (!COLS[c]) throw new Error('bad collection'); return COLS[c]; };

function all(c) {
  return db.prepare(`SELECT id, data FROM ${col(c)}`).all().map(r => ({ id: r.id, ...JSON.parse(r.data) }));
}
function get(c, id) {
  const r = db.prepare(`SELECT data FROM ${col(c)} WHERE id = ?`).get(id);
  return r ? { id, ...JSON.parse(r.data) } : null;
}
function put(c, obj) {
  const { id, ...rest } = obj;
  if (!id || typeof id !== 'string' || id.length > 100) throw new Error('bad id');
  rest.updated = Date.now();
  db.prepare(`INSERT INTO ${col(c)} (id, data, updated) VALUES (?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated = excluded.updated`)
    .run(id, JSON.stringify(rest), rest.updated);
  bump();
  return { id, ...rest };
}
function remove(c, id) {
  const n = db.prepare(`DELETE FROM ${col(c)} WHERE id = ?`).run(id).changes;
  if (n) bump();
  return n > 0;
}
// A counter the web page polls, so changes made by AI show up without reloading.
function bump() { db.prepare(`INSERT INTO meta (k, v) VALUES ('version', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`).run(String(Date.now())); }
function version() { return Number(db.prepare(`SELECT v FROM meta WHERE k = 'version'`).get()?.v || 0); }

module.exports = { db, all, get, put, remove, version, DATA_DIR };
