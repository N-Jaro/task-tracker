'use strict';
// Cron runner for notifications (Web Push + Telegram).
// Usage:
//   node scripts/notify.js digest     (morning summary — run daily e.g. 08:30)
//   node scripts/notify.js meetings   (15-min meeting reminder — run every 5 min)
//   node scripts/notify.js test       (send a test notification immediately)
const fs = require('fs');
const path = require('path');

const envFile = path.join(__dirname, '..', '.env');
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

const notify = require('../src/notify');
const mode = process.argv[2] || 'digest';

(async () => {
  if (mode === 'digest') {
    console.log(JSON.stringify(await notify.runMorningDigest({ force: process.argv.includes('--force') })));
  } else if (mode === 'meetings') {
    console.log(JSON.stringify(await notify.runMeetingReminders({ leadMinutes: 15 })));
  } else if (mode === 'test') {
    console.log(JSON.stringify(await notify.sendAll({
      title: '🔔 ทดสอบการแจ้งเตือน',
      body: 'ระบบแจ้งเตือน work.nattapon.io ทำงานปกติแล้ว',
      url: '/#tasks',
      tag: 'test'
    })));
  } else {
    console.error('Usage: node scripts/notify.js [digest|meetings|test]');
    process.exit(1);
  }
})().catch(e => { console.error(e); process.exit(1); });
