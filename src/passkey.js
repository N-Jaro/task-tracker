'use strict';
// WebAuthn / Passkey (Fingerprint / Face ID / Windows Hello) authentication for single-user login.
const crypto = require('crypto');
const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse
} = require('@simplewebauthn/server');
const { db } = require('./db');

const RP_NAME = 'ระบบติดตามงาน';
const CHALLENGE_TTL = 5 * 60e3;

function rpConfig(publicUrl) {
  const u = new URL(publicUrl);
  return { rpID: u.hostname, origin: u.origin };
}

function listPasskeys() {
  return db.prepare('SELECT id, name, created FROM passkeys ORDER BY created DESC').all();
}

function hasPasskeys() {
  return db.prepare('SELECT 1 FROM passkeys LIMIT 1').get() !== undefined;
}

function removePasskey(id) {
  return db.prepare('DELETE FROM passkeys WHERE id = ?').run(id).changes > 0;
}

function saveChallenge(challenge, kind) {
  const id = crypto.randomBytes(16).toString('base64url');
  db.prepare('INSERT INTO webauthn_challenges (id, challenge, kind, expires) VALUES (?, ?, ?, ?)')
    .run(id, challenge, kind, Date.now() + CHALLENGE_TTL);
  return id;
}

function consumeChallenge(id, kind) {
  const row = db.prepare('SELECT challenge, kind, expires FROM webauthn_challenges WHERE id = ?').get(id);
  db.prepare('DELETE FROM webauthn_challenges WHERE id = ?').run(id);
  if (!row || row.kind !== kind || row.expires < Date.now()) return null;
  return row.challenge;
}

function defaultDeviceName(ua = '') {
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Mac OS X/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'Windows';
  return 'อุปกรณ์นี้';
}

async function beginRegister(publicUrl) {
  const { rpID } = rpConfig(publicUrl);
  const existing = db.prepare('SELECT id, transports FROM passkeys').all();
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userName: 'admin',
    userDisplayName: 'เจ้าของระบบติดตามงาน',
    userID: Buffer.from('tracker-owner'),
    attestationType: 'none',
    excludeCredentials: existing.map(k => ({
      id: k.id,
      transports: k.transports ? JSON.parse(k.transports) : undefined
    })),
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'required'
    }
  });
  const challengeId = saveChallenge(options.challenge, 'reg');
  return { challengeId, options };
}

async function finishRegister(publicUrl, { challengeId, response, name }, ua) {
  const expectedChallenge = consumeChallenge(challengeId, 'reg');
  if (!expectedChallenge) throw new Error('คำขอหมดอายุ กรุณาลองใหม่');
  const { rpID, origin } = rpConfig(publicUrl);
  const verification = await verifyRegistrationResponse({
    response,
    expectedChallenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: true
  });
  if (!verification.verified || !verification.registrationInfo) {
    throw new Error('ไม่สามารถยืนยันลายนิ้วมือ/Passkey ได้');
  }
  const { credential } = verification.registrationInfo;
  const label = String(name || '').trim().slice(0, 80) || defaultDeviceName(ua);
  db.prepare('INSERT OR REPLACE INTO passkeys (id, public_key, counter, transports, name, created) VALUES (?, ?, ?, ?, ?, ?)')
    .run(
      credential.id,
      Buffer.from(credential.publicKey).toString('base64url'),
      credential.counter || 0,
      JSON.stringify(credential.transports || []),
      label,
      Date.now()
    );
  return { id: credential.id, name: label };
}

async function beginAuth(publicUrl) {
  const { rpID } = rpConfig(publicUrl);
  const keys = db.prepare('SELECT id, transports FROM passkeys').all();
  if (!keys.length) return null;
  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: 'required',
    allowCredentials: keys.map(k => ({
      id: k.id,
      transports: k.transports ? JSON.parse(k.transports) : undefined
    }))
  });
  const challengeId = saveChallenge(options.challenge, 'auth');
  return { challengeId, options };
}

async function finishAuth(publicUrl, { challengeId, response }) {
  const expectedChallenge = consumeChallenge(challengeId, 'auth');
  if (!expectedChallenge) throw new Error('คำขอหมดอายุ กรุณาลองใหม่');
  const credId = response?.id;
  const row = credId ? db.prepare('SELECT * FROM passkeys WHERE id = ?').get(credId) : null;
  if (!row) throw new Error('ไม่พบ Passkey นี้ในระบบ');
  const { rpID, origin } = rpConfig(publicUrl);
  const verification = await verifyAuthenticationResponse({
    response,
    expectedChallenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: true,
    credential: {
      id: row.id,
      publicKey: new Uint8Array(Buffer.from(row.public_key, 'base64url')),
      counter: row.counter,
      transports: row.transports ? JSON.parse(row.transports) : undefined
    }
  });
  if (!verification.verified) throw new Error('ยืนยันตัวตนไม่สำเร็จ');
  db.prepare('UPDATE passkeys SET counter = ? WHERE id = ?').run(verification.authenticationInfo.newCounter, row.id);
  return true;
}

setInterval(() => {
  db.prepare('DELETE FROM webauthn_challenges WHERE expires < ?').run(Date.now());
}, 3600e3).unref();

module.exports = { listPasskeys, hasPasskeys, removePasskey, beginRegister, finishRegister, beginAuth, finishAuth };
