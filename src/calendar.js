'use strict';
// Lightweight zero-dependency Google Calendar (.ics) feed reader with 5-min cache and RRULE expansion.
const CACHE_MS = 5 * 60e3;
let cache = { at: 0, urlKey: '', events: [] };

const pad = n => String(n).padStart(2, '0');
const fmtDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtTime = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function unescapeIcs(s) {
  return String(s || '')
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

// Parse ICS datetime: YYYYMMDD (all-day), YYYYMMDDTHHMMSSZ (UTC), or YYYYMMDDTHHMMSS (local/TZID).
function parseIcsDate(val) {
  if (!val) return null;
  const mDate = val.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (mDate) {
    return { date: new Date(+mDate[1], +mDate[2] - 1, +mDate[3]), allDay: true };
  }
  const mDt = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!mDt) return null;
  const [, y, mo, d, h, mi, s, z] = mDt;
  const dt = z === 'Z'
    ? new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s))
    : new Date(+y, +mo - 1, +d, +h, +mi, +s);
  return { date: dt, allDay: false };
}

function parseRrule(raw) {
  const r = {};
  for (const part of String(raw || '').split(';')) {
    const [k, v] = part.split('=');
    if (k && v) r[k.toUpperCase()] = v;
  }
  return r;
}

const DAY_MAP = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

function expandEvent(ev, winStart, winEnd) {
  const out = [];
  const durMs = ev.end ? Math.max(0, ev.end.date - ev.start.date) : (ev.start.allDay ? 864e5 : 3600e3);
  const exSet = new Set(ev.exdates.map(fmtDate));

  const pushIfInWindow = (startDt) => {
    const endDt = new Date(startDt.getTime() + durMs);
    if (endDt < winStart || startDt > winEnd) return;
    if (exSet.has(fmtDate(startDt))) return;
    out.push({
      uid: ev.uid + (ev.rrule ? '@' + fmtDate(startDt) : ''),
      title: ev.title,
      date: fmtDate(startDt),
      start: ev.start.allDay ? '' : fmtTime(startDt),
      end: ev.start.allDay ? '' : fmtTime(endDt),
      allDay: ev.start.allDay,
      loc: ev.loc,
      desc: ev.desc
    });
  };

  if (!ev.rrule) {
    pushIfInWindow(ev.start.date);
    return out;
  }

  const r = parseRrule(ev.rrule);
  const freq = r.FREQ;
  const interval = Math.max(1, parseInt(r.INTERVAL || '1', 10) || 1);
  const count = r.COUNT ? parseInt(r.COUNT, 10) : Infinity;
  const until = r.UNTIL ? parseIcsDate(r.UNTIL)?.date : null;
  const hardEnd = until && until < winEnd ? until : winEnd;

  if (ev.start.date > hardEnd) return out;

  let cur = new Date(ev.start.date.getTime());
  let seen = 0;

  if (freq === 'DAILY') {
    if (cur < winStart && count === Infinity) {
      const skip = Math.floor((winStart - cur) / (interval * 864e5));
      if (skip > 1) cur = new Date(cur.getTime() + (skip - 1) * interval * 864e5);
    }
    for (let guard = 0; guard < 1500 && cur <= hardEnd && seen < count; guard++) {
      seen++;
      pushIfInWindow(cur);
      cur = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + interval, cur.getHours(), cur.getMinutes(), cur.getSeconds());
    }
  } else if (freq === 'WEEKLY') {
    const byDays = r.BYDAY
      ? r.BYDAY.split(',').map(d => DAY_MAP[d.slice(-2)]).filter(n => n !== undefined)
      : [cur.getDay()];
    const weekStart = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() - cur.getDay(), cur.getHours(), cur.getMinutes(), cur.getSeconds());
    let w = weekStart;
    if (w < winStart && count === Infinity) {
      const skipW = Math.floor((winStart - w) / (interval * 7 * 864e5));
      if (skipW > 1) w = new Date(w.getFullYear(), w.getMonth(), w.getDate() + (skipW - 1) * interval * 7, w.getHours(), w.getMinutes(), w.getSeconds());
    }
    for (let guard = 0; guard < 600 && w <= hardEnd && seen < count; guard++) {
      for (const dow of byDays.sort((a, b) => a - b)) {
        const occ = new Date(w.getFullYear(), w.getMonth(), w.getDate() + dow, cur.getHours(), cur.getMinutes(), cur.getSeconds());
        if (occ < ev.start.date || occ > hardEnd) continue;
        seen++;
        if (seen > count) break;
        pushIfInWindow(occ);
      }
      w = new Date(w.getFullYear(), w.getMonth(), w.getDate() + interval * 7, cur.getHours(), cur.getMinutes(), cur.getSeconds());
    }
  } else if (freq === 'MONTHLY') {
    for (let guard = 0; guard < 240 && cur <= hardEnd && seen < count; guard++) {
      seen++;
      pushIfInWindow(cur);
      cur = new Date(cur.getFullYear(), cur.getMonth() + interval, ev.start.date.getDate(), cur.getHours(), cur.getMinutes(), cur.getSeconds());
    }
  } else {
    pushIfInWindow(ev.start.date);
  }
  return out;
}

function parseIcs(text, winStart, winEnd) {
  const unfolded = String(text || '').replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);
  const results = [];
  let ev = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      ev = { uid: '', title: '', loc: '', desc: '', start: null, end: null, rrule: '', exdates: [], status: '' };
      continue;
    }
    if (line === 'END:VEVENT') {
      if (ev && ev.start && ev.status !== 'CANCELLED') {
        results.push(...expandEvent(ev, winStart, winEnd));
      }
      ev = null;
      continue;
    }
    if (!ev) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).split(';')[0].toUpperCase();
    const val = line.slice(colon + 1);
    if (key === 'UID') ev.uid = val.trim();
    else if (key === 'SUMMARY') ev.title = unescapeIcs(val);
    else if (key === 'LOCATION') ev.loc = unescapeIcs(val);
    else if (key === 'DESCRIPTION') ev.desc = unescapeIcs(val);
    else if (key === 'STATUS') ev.status = val.trim().toUpperCase();
    else if (key === 'DTSTART') ev.start = parseIcsDate(val.trim());
    else if (key === 'DTEND') ev.end = parseIcsDate(val.trim());
    else if (key === 'RRULE') ev.rrule = val.trim();
    else if (key === 'EXDATE') {
      for (const part of val.split(',')) {
        const p = parseIcsDate(part.trim());
        if (p) ev.exdates.push(p.date);
      }
    }
  }
  return results;
}

function getUrls() {
  return (process.env.GCAL_ICS_URL || '')
    .split(',')
    .map(s => s.trim())
    .filter(s => /^https?:\/\//i.test(s));
}

async function upcoming({ days = 14, force = false } = {}) {
  const urls = getUrls();
  if (!urls.length) return { configured: false, events: [] };

  const urlKey = urls.join('|') + '|' + days;
  if (!force && cache.urlKey === urlKey && Date.now() - cache.at < CACHE_MS) {
    return { configured: true, events: cache.events };
  }

  const now = new Date();
  const winStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
  const winEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 23, 59, 59);

  const all = [];
  for (const url of urls) {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`Calendar feed HTTP ${r.status}`);
    const txt = await r.text();
    all.push(...parseIcs(txt, winStart, winEnd));
  }

  all.sort((a, b) => (a.date + (a.start || '00:00')).localeCompare(b.date + (b.start || '00:00')));
  cache = { at: Date.now(), urlKey, events: all };
  return { configured: true, events: all };
}

module.exports = { upcoming, parseIcs };
