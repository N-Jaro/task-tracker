'use strict';
// Notification engine: Native Web Push (PWA) + Telegram Bot, with deduplication for Cron jobs.
const webpush = require('web-push');
const store = require('./db');
const L = require('./logic');
const calendar = require('./calendar');

let vapidReady = false;
function initVapid() {
  const pub = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const priv = (process.env.VAPID_PRIVATE_KEY || '').trim();
  if (!pub || !priv) return false;
  if (!vapidReady) {
    const subj = process.env.VAPID_SUBJECT || ('mailto:admin@' + new URL(process.env.PUBLIC_URL || 'https://work.nattapon.io').hostname);
    webpush.setVapidDetails(subj, pub, priv);
    vapidReady = true;
  }
  return true;
}

const vapidPublicKey = () => (process.env.VAPID_PUBLIC_KEY || '').trim();
const telegramConfigured = () => Boolean((process.env.TELEGRAM_BOT_TOKEN || '').trim() && (process.env.TELEGRAM_CHAT_ID || '').trim());

function deviceName(ua = '') {
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Mac OS X/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'Windows';
  return 'อุปกรณ์นี้';
}

function listSubs() {
  return store.db.prepare('SELECT endpoint, name, created FROM push_subscriptions ORDER BY created DESC').all();
}

function saveSub(sub, ua) {
  if (!sub || typeof sub.endpoint !== 'string' || !sub.keys?.p256dh || !sub.keys?.auth) {
    throw new Error('Invalid push subscription');
  }
  const name = deviceName(ua);
  store.db.prepare('INSERT OR REPLACE INTO push_subscriptions (endpoint, data, name, created) VALUES (?, ?, ?, ?)')
    .run(sub.endpoint, JSON.stringify(sub), name, Date.now());
  return { endpoint: sub.endpoint, name };
}

function removeSub(endpoint) {
  return store.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint).changes > 0;
}

async function sendWebPush({ title, body, url = '/', tag = 'tracker' }) {
  if (!initVapid()) return { ok: 0, fail: 0, configured: false };
  const rows = store.db.prepare('SELECT endpoint, data FROM push_subscriptions').all();
  const payload = JSON.stringify({ title, body, url, tag });
  let ok = 0, fail = 0;
  for (const r of rows) {
    try {
      await webpush.sendNotification(JSON.parse(r.data), payload);
      ok++;
    } catch (e) {
      fail++;
      if (e.statusCode === 404 || e.statusCode === 410) removeSub(r.endpoint);
    }
  }
  return { ok, fail, configured: true };
}

async function sendTelegram({ title, body, url }) {
  if (!telegramConfigured()) return false;
  const tok = process.env.TELEGRAM_BOT_TOKEN.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID.trim();
  const base = (process.env.PUBLIC_URL || 'https://work.nattapon.io').replace(/\/$/, '');
  const fullUrl = url && /^https?:\/\//i.test(url) ? url : (base + (url || '/'));
  const text = `${title}\n\n${body}\n\n${fullUrl}`;
  const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(10000)
  });
  return r.ok;
}

async function sendAll(msg) {
  const [push, telegram] = await Promise.all([
    sendWebPush(msg).catch(() => ({ ok: 0, fail: 1, configured: false })),
    sendTelegram(msg).catch(() => false)
  ]);
  return { push, telegram };
}

function alreadySent(key) {
  return store.db.prepare('SELECT 1 FROM notif_log WHERE k = ?').get(key) !== undefined;
}
function markSent(key) {
  store.db.prepare('INSERT OR REPLACE INTO notif_log (k, sent_at) VALUES (?, ?)').run(key, Date.now());
  // Keep log compact: prune entries older than 30 days
  store.db.prepare('DELETE FROM notif_log WHERE sent_at < ?').run(Date.now() - 30 * 864e5);
}

function ageDays(ms) {
  if (!ms) return 0;
  const now = new Date(), c = new Date(ms);
  const a = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const b = new Date(c.getFullYear(), c.getMonth(), c.getDate());
  return Math.max(0, Math.round((a - b) / 864e5));
}

async function runMorningDigest({ force = false } = {}) {
  const td = L.today();
  const key = 'digest:' + td;
  if (!force && alreadySent(key)) return { skipped: true, reason: 'already_sent' };

  const tasks = store.all('tasks');
  const open = tasks.filter(t => t.status !== 'done');
  const overdue = open.filter(t => t.due && t.due < td);
  const dueToday = open.filter(t => t.due === td);
  const stale = open.filter(t => ageDays(t.created) >= 7);
  const taskMeets = open.filter(t => t.due === td && t.start).map(t => ({ time: t.start, title: t.title }));

  let calMeets = [];
  try {
    const cal = await calendar.upcoming({ days: 1 });
    calMeets = (cal.events || []).filter(e => e.date === td).map(e => ({ time: e.allDay ? 'ทั้งวัน' : e.start, title: e.title }));
  } catch (_) {}

  const meets = [...calMeets, ...taskMeets].sort((a, b) => a.time.localeCompare(b.time));
  const lines = [];
  if (meets.length) lines.push(`📅 ประชุมวันนี้ (${meets.length}): ` + meets.slice(0, 4).map(m => `${m.time} ${m.title}`).join(' · '));
  if (overdue.length) lines.push(`⚠️ เลยกำหนด (${overdue.length}): ` + overdue.slice(0, 3).map(t => t.title).join(', '));
  if (dueToday.length) lines.push(`📌 ครบกำหนดวันนี้ (${dueToday.length}): ` + dueToday.slice(0, 3).map(t => t.title).join(', '));
  if (stale.length) lines.push(`⏱ ค้างเกิน 7 วัน: ${stale.length} งาน`);
  if (!lines.length) lines.push(`งานค้างทั้งหมด ${open.length} งาน — วันนี้ไม่มีนัดหรือเดดไลน์เร่งด่วน`);

  const res = await sendAll({
    title: `สรุปงานวันนี้ (${open.length} งานค้าง)`,
    body: lines.join('\n'),
    url: '/#tasks',
    tag: 'digest-' + td
  });
  markSent(key);
  return { sent: true, ...res };
}

function hhmmToMin(s) {
  if (!s || !/^\d{2}:\d{2}$/.test(s)) return null;
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
}

async function runMeetingReminders({ leadMinutes = 15 } = {}) {
  const td = L.today();
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();

  const items = [];
  for (const t of store.all('tasks')) {
    if (t.status !== 'done' && t.due === td && t.start) {
      items.push({ id: t.id, title: t.title, start: t.start, loc: t.loc || '' });
    }
  }
  try {
    const cal = await calendar.upcoming({ days: 1 });
    for (const e of cal.events || []) {
      if (e.date === td && !e.allDay && e.start) {
        items.push({ id: 'gcal:' + e.uid, title: e.title, start: e.start, loc: e.loc || '' });
      }
    }
  } catch (_) {}

  const sent = [];
  for (const m of items) {
    const sm = hhmmToMin(m.start);
    if (sm == null) continue;
    const diff = sm - nowMin;
    if (diff < 0 || diff > leadMinutes) continue;
    const key = `meet:${m.id}:${td}:${m.start}`;
    if (alreadySent(key)) continue;
    const body = `เริ่มเวลา ${m.start} (อีก ${diff === 0 ? 'ไม่กี่' : diff} นาที)` + (m.loc ? `\n${m.loc}` : '');
    const res = await sendAll({
      title: `📅 ใกล้ถึงเวลาประชุม: ${m.title}`,
      body,
      url: m.loc && /^https?:\/\//i.test(m.loc) ? m.loc : '/#tasks',
      tag: 'meet-' + m.start
    });
    markSent(key);
    sent.push({ title: m.title, start: m.start, ...res });
  }
  return { checked: items.length, sent };
}

module.exports = {
  vapidPublicKey,
  telegramConfigured,
  listSubs,
  saveSub,
  removeSub,
  sendAll,
  runMorningDigest,
  runMeetingReminders
};
