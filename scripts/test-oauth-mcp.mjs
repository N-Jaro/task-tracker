// End-to-end test of the connector flow, the way claude.ai does it:
// discover metadata -> register client -> authorize (password) -> token (PKCE) -> call MCP tools -> refresh.
// Usage: BASE=http://localhost:3000 PASSWORD=... node scripts/test-oauth-mcp.mjs
import crypto from 'crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BASE = process.env.BASE || 'http://localhost:3000', PW = process.env.PASSWORD;
const j = async r => { const t = await r.text(); try { return JSON.parse(t); } catch { return t; } };
const check = (cond, msg) => { if (!cond) { console.error('FAIL:', msg); process.exit(1); } console.log('ok  ', msg); };

// 1. unauthenticated MCP call must point to the resource metadata
let r = await fetch(BASE + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
check(r.status === 401 && /resource_metadata/.test(r.headers.get('www-authenticate') || ''), '401 with resource_metadata hint');
const prm = await j(await fetch(BASE + '/.well-known/oauth-protected-resource/mcp'));
check(prm.authorization_servers?.length, 'protected resource metadata');
const asm = await j(await fetch(BASE + '/.well-known/oauth-authorization-server'));
check(asm.registration_endpoint && asm.code_challenge_methods_supported?.includes('S256'), 'authorization server metadata');

// 2. dynamic client registration
const redirect = 'https://claude.ai/api/mcp/auth_callback';
const reg = await j(await fetch(asm.registration_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ client_name: 'Test Claude', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }) }));
check(reg.client_id, 'client registered');

// 3. authorize -> approval page -> wrong password -> right password -> redirect with code
const verifier = crypto.randomBytes(32).toString('base64url');
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
const au = new URL(asm.authorization_endpoint);
Object.entries({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', resource: BASE + '/mcp' }).forEach(([k, v]) => au.searchParams.set(k, v));
const html = await (await fetch(au)).text();
const reqId = html.match(/name="req" value="([^"]+)"/)?.[1];
check(reqId && html.includes('Test Claude'), 'approval page shown');
r = await fetch(BASE + '/oauth/approve', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ req: reqId, password: 'wrong' }) });
check(r.status === 401, 'wrong password refused');
r = await fetch(BASE + '/oauth/approve', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ req: reqId, password: PW }) });
const loc = new URL(r.headers.get('location'));
check(r.status === 302 && loc.searchParams.get('state') === 'xyz' && loc.searchParams.get('code'), 'redirected with code');

// 4. token exchange: wrong verifier fails, right one works
const tok = (extra) => fetch(asm.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: reg.client_id, redirect_uri: redirect, ...extra }) });
r = await tok({ grant_type: 'authorization_code', code: loc.searchParams.get('code'), code_verifier: 'x'.repeat(43) });
check(r.status >= 400, 'bad PKCE verifier refused');
r = await tok({ grant_type: 'authorization_code', code: loc.searchParams.get('code'), code_verifier: verifier });
const tokens = await j(r);
check(tokens.access_token && tokens.refresh_token, 'tokens issued');

// 5. MCP calls
const client = new Client({ name: 'test', version: '1' });
await client.connect(new StreamableHTTPClientTransport(new URL(BASE + '/mcp'), { requestInit: { headers: { Authorization: 'Bearer ' + tokens.access_token } } }));
const tools = (await client.listTools()).tools.map(t => t.name);
check(tools.includes('create_task') && tools.includes('eoffice_checklist'), 'tools: ' + tools.join(', '));
const call = async (name, args = {}) => { const res = await client.callTool({ name, arguments: args }); return { err: res.isError, data: (() => { try { return JSON.parse(res.content[0].text); } catch { return res.content[0].text; } })() }; };
let c = await call('create_task', { title: 'ตรวจข้อสอบกลางภาค', project: 'Data Structure', due: '2026-12-25', eval: false });
check(!c.err && c.data.created.project === 'data-structures', 'create_task resolves project by name');
const id = c.data.created.id;
c = await call('create_task', { title: 'บรรยาย ทสจ. ขอนแก่น', project: 'ทสจ', eval: true, date: '2026-11-20', ev: 'หนังสือเชิญ' });
check(!c.err && c.data.created.page === 'acad1' && c.data.created.cat && c.data.created.share === 1 && c.data.created.eoffice.state === 'ready' && c.data.created.eoffice.round === 2570, 'eval task gets project defaults, round 2570, ready');
c = await call('update_task', { id, status: 'doing', append_note: 'เริ่มตรวจแล้ว 30 ชุด' });
check(!c.err && c.data.updated.status === 'doing' && /\[2026-12-\d\d\] เริ่มตรวจ/.test(c.data.updated.notes), 'update_task + append_note');
c = await call('create_task', { title: 'x', project: 'Earth' });
check(c.err && /several projects/.test(c.data), 'ambiguous project name refused: ' + String(c.data).slice(0, 60));
c = await call('update_task', { id, cat: 'nope', page: 'acad1' });
check(c.err, 'invalid category refused');
c = await call('summary');
check(!c.err && c.data.open >= 1 && c.data.due_7_days.length >= 1, 'summary');
c = await call('eoffice_checklist', { round: 2570 });
check(!c.err && c.data.areas.find(a => a.area === 'service').items.length >= 1, 'eoffice_checklist');
c = await call('list_tasks', { project: 'data-structures' });
check(!c.err && c.data.count === 1, 'list_tasks by project');
c = await call('delete_task', { id });
check(!c.err, 'delete_task');
await client.close();

// 6. refresh rotates; old refresh token stops working
r = await tok({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
const t2 = await j(r);
check(t2.access_token && t2.access_token !== tokens.access_token, 'refresh issues new token');
r = await tok({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
check(r.status >= 400, 'old refresh token rejected');
r = await fetch(BASE + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer nope' }, body: '{}' });
check(r.status === 401, 'bad bearer token refused');
console.log('\nAll checks passed.');
