'use strict';
// Rules shared by the REST API and the MCP tools: validation, dates, evaluation rounds.
const crypto = require('crypto');
const { PAGE } = require('./catalog');

const pad = n => String(n).padStart(2, '0');
// "Today" in the user's time zone (set TZ=Asia/Bangkok on the server).
function today() { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function addDays(s, n) { const [y, m, d] = s.split('-').map(Number); const x = new Date(y, m - 1, d + n); return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate()); }
// Evaluation round Y (Buddhist year) runs 14 Nov (Y-1) to 13 Nov Y.
function roundOf(s) { if (!s) return null; const [y, m, d] = s.split('-').map(Number); return (m > 11 || (m === 11 && d >= 14)) ? y + 544 : y + 543; }
function isDate(s) {
  if (s === '') return true;
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}
function isTime(s) {
  if (s === '') return true;
  if (typeof s !== 'string' || !/^\d{2}:\d{2}$/.test(s)) return false;
  const [h, m] = s.split(':').map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}
const newId = (prefix = '') => (prefix ? prefix + '-' : '') + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');

const TASK_STATUS = ['todo', 'doing', 'done'];
const PROJECT_STATUS = ['active', 'planning', 'hold', 'done'];

function evalMissing(t) {
  const m = [];
  if (!t.page) m.push('page'); else if (PAGE[t.page]?.c.length && !t.cat) m.push('cat');
  if (!t.date) m.push('date');
  if (t.share === '' || t.share == null) m.push('share');
  if (!t.ev) m.push('ev');
  return m;
}
const eoState = t => t.entered ? 'entered' : evalMissing(t).length ? 'needs_info' : 'ready';

class InputError extends Error {}
const str = (v, max, name) => { if (v == null) return ''; if (typeof v !== 'string') throw new InputError(name + ' must be text'); if (v.length > max) throw new InputError(name + ' is too long'); return v.trim(); };

// Cleans a task coming from the page or from AI. `prev` is the stored task when updating.
function cleanTask(input, prev = {}) {
  const t = { ...prev, ...input };
  t.title = str(t.title, 500, 'title');
  if (!t.title) throw new InputError('title is required');
  t.project = str(t.project, 100, 'project');
  t.status = t.status || 'todo'; if (!TASK_STATUS.includes(t.status)) throw new InputError('status must be todo, doing or done');
  t.priority = t.priority || 'normal'; if (!['normal', 'high', 'low'].includes(t.priority)) throw new InputError('priority must be normal, high or low');
  for (const k of ['due', 'date', 'doneAt']) { t[k] = t[k] || ''; if (!isDate(t[k])) throw new InputError(k + ' must be YYYY-MM-DD'); }
  for (const k of ['start', 'end']) { t[k] = t[k] || ''; if (!isTime(t[k])) throw new InputError(k + ' must be HH:MM'); }
  t.loc = str(t.loc, 500, 'loc');
  t.notes = str(t.notes, 20000, 'notes');
  t.eval = !!t.eval; t.entered = !!t.entered;
  t.page = t.page || ''; if (t.page && !PAGE[t.page]) throw new InputError('unknown E-Office page: ' + t.page);
  t.cat = str(t.cat, 500, 'cat');
  if (t.cat && t.page && PAGE[t.page].c.length && !PAGE[t.page].c.includes(t.cat)) throw new InputError('cat must be one of the categories of page ' + t.page + ' (see eoffice_catalog)');
  if (t.share === '' || t.share == null) t.share = ''; else { t.share = Number(t.share); if (!(t.share >= 0 && t.share <= 1)) throw new InputError('share must be between 0 and 1'); }
  t.ev = str(t.ev, 2000, 'ev');
  if (t.status === 'done' && !t.doneAt) t.doneAt = today();
  if (t.status !== 'done') t.doneAt = '';
  t.created = t.created || Date.now();
  delete t.id; delete t.updated;
  return t;
}
function cleanProject(input, prev = {}) {
  const p = { ...prev, ...input };
  p.name = str(p.name, 300, 'name'); if (!p.name) throw new InputError('name is required');
  p.status = p.status || 'active'; if (!PROJECT_STATUS.includes(p.status)) throw new InputError('status must be active, planning, hold or done');
  p.kind = p.kind || 'work'; if (!['work', 'personal'].includes(p.kind)) throw new InputError('kind must be work or personal');
  p.desc = str(p.desc, 5000, 'desc');
  p.page = p.page || ''; if (p.page && !PAGE[p.page]) throw new InputError('unknown E-Office page: ' + p.page);
  p.cat = str(p.cat, 500, 'cat');
  p.created = p.created || Date.now();
  delete p.id; delete p.updated;
  return p;
}

module.exports = { today, addDays, roundOf, evalMissing, eoState, cleanTask, cleanProject, newId, InputError, TASK_STATUS, PROJECT_STATUS };
