'use strict';
// MCP tools: what Claude (or any MCP client) can do with the tracker.
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { z } = require('zod');
const store = require('./db');
const L = require('./logic');
const calendar = require('./calendar');
const { AREAS, PAGE, BASE } = require('./catalog');

const INSTRUCTIONS = `This is the user's personal work tracker (ระบบติดตามงาน): projects, tasks, and tags that map tasks to the
College of Computing (KKU) E-Office workload evaluation. Dates are YYYY-MM-DD (Christian year) in Asia/Bangkok time.
Before creating a task, call list_projects to find the right project; pass project by id or by (part of) its name.
For E-Office tagging call eoffice_catalog to get page ids and the exact Thai category text. An evaluation round Y
(Buddhist year) runs 14 Nov (Y-1) to 13 Nov Y and is decided by the task's work date. Never invent evidence (ev).
When a project is finished, call close_project to mark it done, archive all its tasks, and store a completion summary.
When preparing E-Office evaluations, call eoffice_checklist and project_eval_summary to review summarized completed work.
The user writes in Thai and English; keep titles in the language the user used.`;

const ok = data => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 1) }] });
const fail = msg => ({ isError: true, content: [{ type: 'text', text: msg }] });
const wrap = fn => async args => { try { return await fn(args); } catch (e) { return fail(e instanceof L.InputError ? e.message : 'Error: ' + e.message); } };

function resolveProject(ref) {
  if (ref == null || ref === '') return '';
  const ps = store.all('projects');
  const byId = ps.find(p => p.id === ref); if (byId) return byId.id;
  const q = String(ref).toLowerCase();
  const exact = ps.filter(p => p.name.toLowerCase() === q); if (exact.length === 1) return exact[0].id;
  const hits = ps.filter(p => p.name.toLowerCase().includes(q) || (p.desc || '').toLowerCase().includes(q));
  if (hits.length === 1) return hits[0].id;
  if (!hits.length) throw new L.InputError(`No project matches "${ref}". Call list_projects, or create_project first.`);
  throw new L.InputError(`"${ref}" matches several projects: ${hits.map(p => `${p.id} (${p.name})`).join('; ')}. Pass the id.`);
}
const view = t => {
  const p = t.project ? store.get('projects', t.project) : null;
  return { ...t, project_name: p?.name || '', ...(t.eval ? { eoffice: { page_name: PAGE[t.page]?.n || '', round: L.roundOf(t.date || t.due), state: L.eoState(t), missing: t.entered ? [] : L.evalMissing(t) } } : {}) };
};

// Fields Claude may set on a task (shared by create and update).
const taskFields = {
  project: z.string().optional().describe('Project id or (part of) its name; "" for no project'),
  status: z.enum(['todo', 'doing', 'done']).optional().describe('todo = ยังไม่เริ่ม, doing = กำลังทำ, done = เสร็จแล้ว'),
  due: z.string().optional().describe('Due or meeting date YYYY-MM-DD, or "" to clear'),
  start: z.string().optional().describe('Optional meeting start time HH:MM (24h, e.g. 13:30)'),
  end: z.string().optional().describe('Optional meeting end time HH:MM (24h, e.g. 15:00)'),
  loc: z.string().optional().describe('Optional meeting location or video call URL'),
  priority: z.enum(['normal', 'high', 'low']).optional(),
  notes: z.string().optional().describe('Replaces the notes. To add a line instead, use append_note on update_task.'),
  eval: z.boolean().optional().describe('true if this work counts for the E-Office evaluation'),
  page: z.string().optional().describe('E-Office page id from eoffice_catalog, e.g. acad1, re2, manage'),
  cat: z.string().optional().describe('Exact Thai category text from eoffice_catalog for that page'),
  date: z.string().optional().describe('Date the work was done (YYYY-MM-DD); decides the evaluation round'),
  share: z.number().min(0).max(1).optional().describe('User\'s share of the work, 0–1'),
  ev: z.string().optional().describe('Evidence: file name, link, or where it is kept. Only what the user said.'),
  entered: z.boolean().optional().describe('true once the item has been entered in E-Office')
};

function buildServer() {
  const s = new McpServer({ name: 'nattapon-task-tracker', version: '1.0.0' }, { instructions: INSTRUCTIONS });
  const RO = { readOnlyHint: true, openWorldHint: false };

  s.registerTool('summary', { title: 'Overview', description: 'Counts of open, overdue and due-this-week tasks, E-Office items waiting to be entered this round, and each active project\'s progress.', inputSchema: {}, annotations: RO },
    wrap(async () => {
      const td = L.today(), wk = L.addDays(td, 7), ts = store.all('tasks'), open = ts.filter(t => t.status !== 'done' && !t.archived), r = L.roundOf(td);
      const allP = store.all('projects');
      const projects = allP.filter(p => p.status === 'active' || p.status === 'planning').map(p => {
        const pt = ts.filter(t => t.project === p.id); return { id: p.id, name: p.name, status: p.status, done: pt.filter(t => t.status === 'done').length, total: pt.length };
      });
      const eoTasks = ts.filter(t => t.eval && !t.entered && L.roundOf(t.date || t.due) === r).length;
      const eoProjs = allP.filter(p => p.status === 'done' && p.kind !== 'personal' && p.page && !p.entered && L.roundOf(p.closedAt) === r).length;
      return ok({ today: td, current_round: r, open: open.length, overdue: open.filter(t => t.due && t.due < td).map(view), due_7_days: open.filter(t => t.due && t.due >= td && t.due <= wk).map(view),
        eoffice_to_enter: eoTasks + eoProjs, projects });
    }));

  s.registerTool('list_projects', { title: 'List projects', description: 'List projects with id, name, status, kind, description, default E-Office page/category and task counts.',
    inputSchema: { status: z.enum(['active', 'planning', 'hold', 'done', 'open', 'all']).optional().describe('open = active + planning (default all)'), kind: z.enum(['work', 'personal']).optional() }, annotations: RO },
    wrap(async ({ status = 'all', kind }) => {
      const ts = store.all('tasks');
      return ok(store.all('projects').filter(p => (status === 'all' || (status === 'open' ? ['active', 'planning'].includes(p.status) : p.status === status)) && (!kind || p.kind === kind))
        .map(p => { const pt = ts.filter(t => t.project === p.id); return { ...p, tasks_open: pt.filter(t => t.status !== 'done').length, tasks_done: pt.filter(t => t.status === 'done').length }; }));
    }));

  s.registerTool('list_tasks', { title: 'List tasks', description: 'Find tasks. All filters are optional and combine. Sorted by due date.',
    inputSchema: {
      project: z.string().optional().describe('Project id or name'),
      status: z.enum(['todo', 'doing', 'done', 'open', 'all']).optional().describe('open = todo + doing (default open)'),
      due_before: z.string().optional().describe('Only tasks due on or before this date (YYYY-MM-DD)'),
      eval_only: z.boolean().optional().describe('Only tasks tagged for the E-Office evaluation'),
      round: z.number().int().optional().describe('E-Office round (Buddhist year, e.g. 2570)'),
      include_archived: z.boolean().optional().describe('Include archived tasks from closed projects (default false)'),
      query: z.string().optional().describe('Text to search in title and notes'),
      limit: z.number().int().min(1).max(500).optional()
    }, annotations: RO },
    wrap(async ({ project, status = 'open', due_before, eval_only, round, include_archived = false, query, limit = 100 }) => {
      const pid = project ? resolveProject(project) : null, q = query?.toLowerCase();
      const ts = store.all('tasks').filter(t => (include_archived || !t.archived) && (!pid || t.project === pid) && (status === 'all' || (status === 'open' ? t.status !== 'done' : t.status === status))
        && (!due_before || (t.due && t.due <= due_before)) && (!eval_only || t.eval) && (!round || L.roundOf(t.date || t.due) === round)
        && (!q || (t.title + ' ' + (t.notes || '')).toLowerCase().includes(q)));
      ts.sort((a, b) => (a.due || '9999') < (b.due || '9999') ? -1 : 1);
      return ok({ count: ts.length, tasks: ts.slice(0, limit).map(view) });
    }));

  s.registerTool('get_task', { title: 'Get a task', description: 'Get one task by id.', inputSchema: { id: z.string() }, annotations: RO },
    wrap(async ({ id }) => { const t = store.get('tasks', id); return t ? ok(view(t)) : fail('No task with id ' + id); }));

  s.registerTool('create_task', { title: 'Create a task', description: 'Add a task. If the project has a default E-Office page/category and eval is true, they are used unless given.',
    inputSchema: { title: z.string().describe('What needs doing'), ...taskFields }, annotations: { destructiveHint: false, openWorldHint: false } },
    wrap(async (a) => {
      const pid = resolveProject(a.project), p = pid ? store.get('projects', pid) : null;
      const input = { ...a, project: pid };
      if (a.eval) {
        if (!a.page && p?.page) { input.page = p.page; if (!a.cat && p.cat) input.cat = p.cat; }
        if (!a.date) input.date = a.due || L.today();
        if (a.share == null) input.share = 1;
      }
      const t = store.put('tasks', { id: L.newId('t'), ...L.cleanTask(input) });
      return ok({ created: view(t) });
    }));

  s.registerTool('update_task', { title: 'Update a task', description: 'Change fields of a task. Only the fields you pass change. append_note adds a dated line to the notes.',
    inputSchema: { id: z.string(), title: z.string().optional(), append_note: z.string().optional().describe('Line to add to the notes, prefixed with today\'s date'), ...taskFields }, annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    wrap(async ({ id, append_note, ...a }) => {
      const prev = store.get('tasks', id); if (!prev) return fail('No task with id ' + id);
      const input = { ...a }; if ('project' in a) input.project = resolveProject(a.project);
      if (append_note) input.notes = ((a.notes ?? prev.notes ?? '') + (prev.notes || a.notes ? '\n' : '') + `[${L.today()}] ${append_note}`).trim();
      for (const k of Object.keys(input)) if (input[k] === undefined) delete input[k];
      const t = store.put('tasks', { id, ...L.cleanTask(input, prev) });
      return ok({ updated: view(t) });
    }));

  s.registerTool('delete_task', { title: 'Delete a task', description: 'Delete a task permanently. Only when the user asked to delete it.', inputSchema: { id: z.string() }, annotations: { destructiveHint: true, openWorldHint: false } },
    wrap(async ({ id }) => { const t = store.get('tasks', id); if (!t) return fail('No task with id ' + id); store.remove('tasks', id); return ok({ deleted: { id, title: t.title } }); }));

  const projFields = {
    status: z.enum(['active', 'planning', 'hold', 'done']).optional().describe('active = กำลังดำเนินการ, planning = วางแผน, hold = พักไว้, done = เสร็จสิ้น'),
    kind: z.enum(['work', 'personal']).optional().describe('personal projects never count for E-Office'),
    desc: z.string().optional().describe('Description and current status'),
    summary: z.string().optional().describe('Completion summary of what was accomplished in this project (for E-Office evaluation)'),
    page: z.string().optional().describe('Default E-Office page id for its tasks'),
    cat: z.string().optional().describe('Default E-Office category (exact Thai text)'),
    entered: z.boolean().optional().describe('true once this closed project has been entered in E-Office')
  };
  s.registerTool('create_project', { title: 'Create a project', description: 'Add a project.', inputSchema: { name: z.string(), ...projFields }, annotations: { destructiveHint: false, openWorldHint: false } },
    wrap(async a => ok({ created: store.put('projects', { id: L.newId('p'), ...L.cleanProject(a) }) })));

  s.registerTool('update_project', { title: 'Update a project', description: 'Change a project\'s name, status, description or E-Office defaults. Only passed fields change.',
    inputSchema: { id: z.string().describe('Project id or name'), name: z.string().optional(), ...projFields }, annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    wrap(async ({ id, ...a }) => {
      const pid = resolveProject(id), prev = store.get('projects', pid);
      for (const k of Object.keys(a)) if (a[k] === undefined) delete a[k];
      return ok({ updated: store.put('projects', { id: pid, ...L.cleanProject(a, prev) }) });
    }));

  s.registerTool('close_project', { title: 'Close project & archive tasks', description: 'Mark a project as done, archive all its tasks (marking them done), and generate or save a completion summary for E-Office evaluation.',
    inputSchema: { id: z.string().describe('Project id or name'), summary: z.string().optional().describe('Optional custom summary of what was accomplished; auto-generated from tasks if omitted') },
    annotations: { destructiveHint: false, openWorldHint: false } },
    wrap(async ({ id, summary }) => {
      const pid = resolveProject(id);
      if (!pid) return fail('No project specified');
      const res = L.closeProject(store, pid, { summary });
      return ok({ closed: res.project, archived_tasks: res.archived_count });
    }));

  s.registerTool('project_eval_summary', { title: 'Project evaluation summary', description: 'Get a complete summary of a project (especially closed/done projects) and all its tasks, notes, dates, and E-Office evidence so AI can prepare E-Office evaluation entries.',
    inputSchema: { id: z.string().describe('Project id or name') }, annotations: RO },
    wrap(async ({ id }) => {
      const pid = resolveProject(id);
      const p = pid ? store.get('projects', pid) : null;
      if (!p) return fail('No project matches ' + id);
      const pts = store.all('tasks').filter(t => t.project === pid);
      const autoSummary = p.summary || L.buildProjectSummary(p, pts);
      return ok({
        project: { id: p.id, name: p.name, status: p.status, kind: p.kind, closedAt: p.closedAt || '', desc: p.desc || '', page: p.page || '', page_name: PAGE[p.page]?.n || '', cat: p.cat || '' },
        summary: autoSummary,
        task_counts: { total: pts.length, done: pts.filter(t => t.status === 'done').length, archived: pts.filter(t => t.archived).length, eval_tagged: pts.filter(t => t.eval).length },
        tasks: pts.map(t => ({ id: t.id, title: t.title, status: t.status, archived: !!t.archived, date: t.date || t.doneAt || '', notes: t.notes || '', eval: !!t.eval, page: t.page || '', cat: t.cat || '', share: t.share, ev: t.ev || '', entered: !!t.entered, missing: t.eval && !t.entered ? L.evalMissing(t) : [] }))
      });
    }));

  s.registerTool('eoffice_catalog', { title: 'E-Office categories', description: 'The 5 evaluation areas, their E-Office pages (ids, Thai names, links) and the exact Thai categories each page accepts. Pages with an empty category list take no category.', inputSchema: {}, annotations: RO },
    wrap(async () => ok({ rounds: 'Round Y (Buddhist year) = 14 Nov (Y-1) to 13 Nov Y', areas: AREAS.map(a => ({ area: a.id, name: a.th, volume_weight_of_40: a.w, pages: a.pages.map(p => ({ id: p.id, name: p.n, url: BASE + p.u, categories: p.c })) })) })));

  s.registerTool('eoffice_checklist', { title: 'E-Office checklist', description: 'Items tagged for evaluation in a round, grouped by area and page, each with state (needs_info / ready / entered) and missing fields, plus summaries of closed projects for that round.',
    inputSchema: { round: z.number().int().optional().describe('Buddhist year; default the current round') }, annotations: RO },
    wrap(async ({ round }) => {
      const r0 = L.roundOf(L.today()), r = round || r0, allTasks = store.all('tasks'), ev = allTasks.filter(t => t.eval && L.roundOf(t.date || t.due) === r);
      const allProjs = store.all('projects');
      const closedProjects = allProjs
        .filter(p => p.status === 'done' && p.kind !== 'personal' && p.closedAt && L.roundOf(p.closedAt) === r)
        .map(p => {
          const pts = allTasks.filter(t => t.project === p.id);
          return { kind: 'project', id: p.id, title: p.name, page: p.page || '', page_name: PAGE[p.page]?.n || '', cat: p.cat || '', date: p.closedAt, entered: !!p.entered, state: p.entered ? 'entered' : (p.page ? 'ready' : 'needs_info'), task_count: pts.length, summary: p.summary || L.buildProjectSummary(p, pts) };
        });
      const activeProjects = r === r0 ? allProjs
        .filter(p => (p.status === 'active' || p.status === 'planning') && p.kind !== 'personal' && p.page && PAGE[p.page] && !ev.some(t => t.project === p.id))
        .map(p => {
          const pts = allTasks.filter(t => t.project === p.id);
          return { kind: 'active_project', id: p.id, title: p.name, page: p.page, page_name: PAGE[p.page].n, cat: p.cat || '', status: p.status, state: 'in_progress', done: pts.filter(t => t.status === 'done').length, total: pts.length };
        }) : [];
      return ok({ round: r, period: `14 พ.ย. ${r - 1} – 13 พ.ย. ${r}`,
        areas: AREAS.map(a => ({
          area: a.id, name: a.th,
          items: [
            ...closedProjects.filter(p => PAGE[p.page]?.area === a.id),
            ...ev.filter(t => PAGE[t.page]?.area === a.id).map(t => ({ kind: 'task', id: t.id, title: t.title, archived: !!t.archived, page: t.page, page_name: PAGE[t.page].n, cat: t.cat, date: t.date, share: t.share, ev: t.ev, state: L.eoState(t), missing: t.entered ? [] : L.evalMissing(t) })),
            ...activeProjects.filter(p => PAGE[p.page]?.area === a.id)
          ]
        })),
        not_assigned_to_page: [
          ...closedProjects.filter(p => !PAGE[p.page]).map(p => ({ kind: 'project', id: p.id, title: p.title, summary: p.summary })),
          ...ev.filter(t => !PAGE[t.page]).map(t => ({ kind: 'task', id: t.id, title: t.title }))
        ] });
    }));

  s.registerTool('upcoming_meetings', { title: 'Upcoming Google Calendar meetings', description: 'List upcoming meetings from the user\'s connected Google Calendar (.ics feed) for the next N days (default 14).',
    inputSchema: { days: z.number().int().min(1).max(30).optional() }, annotations: RO },
    wrap(async ({ days = 14 }) => ok(await calendar.upcoming({ days }))));

  return s;
}

module.exports = { buildServer };
