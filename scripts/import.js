'use strict';
// Imports projects and tasks from a JSON file: { "projects": [ {id, ...} ], "tasks": [ {id, ...} ] }
// Usage: node scripts/import.js seed.json      (existing items with the same id are overwritten)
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

const store = require('../src/db');
const L = require('../src/logic');

const file = process.argv[2];
if (!file) { console.error('Usage: node scripts/import.js <file.json>'); process.exit(1); }
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
let n = 0;
for (const p of data.projects || []) { store.put('projects', { id: p.id, ...L.cleanProject(p) }); n++; }
for (const t of data.tasks || []) { store.put('tasks', { id: t.id, ...L.cleanTask(t) }); n++; }
console.log(`Imported ${n} items into ${store.DATA_DIR}`);
