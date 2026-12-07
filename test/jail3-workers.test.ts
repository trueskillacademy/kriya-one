import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// JAIL3 (c) and (d), from the founder's guardrail audit of a worker (7 Dec).
// (c) Least privilege: a worker's default tools depend on the kind of task (coding / research / images / mechanical),
//     editable per kind (Settings → Assistant → Engines → Workers use by default); gmail, android-device and desktop
//     (and any other tool) only when named; an explicit `tools` list keeps working as before. A worker's tool servers
//     are told the caller is a worker and its folder (browser_screenshot saves its copy there: JAIL3 b).
// (d) Worker transcripts: the worker's Claude Code session read by the server (the jail hides state/ from commands),
//     as entries with tool calls, results and denials marked, secrets redacted, paged; the master's
//     worker_transcript verb and get_worker({transcript: true}); a worker can't read it (masterOnly).

const HOME = tmpDir('upa-jail3-');
const SOCKET = `upa-jail3-${process.pid}`;
process.env.UPA_HOME = path.join(HOME, 'home');
process.env.KRIYA_MODE = 'one';
process.env.UPA_TMUX_SOCKET = SOCKET;
process.env.UPA_CLAUDE_BIN = '/bin/false';
process.env.UPA_TOOLS = 'all';
process.env.CLAUDE_CONFIG_DIR = path.join(HOME, 'claude-config');
for (const k of ['UPA_MASTER_HARNESS', 'UPA_SECRETS_FILE']) delete process.env[k];

// A tool the user made (like forma-3d): marked for workers, but no kind gets it unless the user adds it.
const FORMA = path.join(process.env.UPA_HOME, 'tools', 'forma-3d');
fs.mkdirSync(FORMA, { recursive: true });
fs.writeFileSync(path.join(FORMA, 'manifest.json'), JSON.stringify({ slug: 'forma-3d', name: 'Forma 3D', description: 'x', workers: true, mcp: { command: 'node', args: ['mcp.mjs'] } }));
// A secret the user keeps (state/secrets.env): it must never show in a transcript.
const SECRET_VALUE = 'zq7-SUPER-secret-value-4411';
fs.mkdirSync(path.join(process.env.UPA_HOME, 'state'), { recursive: true });
fs.writeFileSync(path.join(process.env.UPA_HOME, 'state', 'secrets.env'), `FORMA_API_KEY=${SECRET_VALUE}\n`);

const reg = await import('../server/engineregistry.ts');
const tools = await import('../server/tools.ts');
const workers = await import('../server/workers.ts');
const verbs = await import('../server/verbs.ts');
const { store } = await import('../server/store.ts');
const { transcriptPath } = await import('../server/session.ts');
const files = new Map<string, unknown>();
reg.init({ read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n, d) => void files.set(n, d), models: () => [] });
tools.loadTools();

after(async () => {
  await new Promise((r) => setTimeout(r, 1500));
  for (const w of workers.workersView()) await workers.stopWorker(w.id).catch(() => {});
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  await new Promise((r) => setTimeout(r, 500));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

const spawn = (name: string, extra: Record<string, unknown> = {}) => workers.spawnWorker({ name, task: 'x', folder: path.join(HOME, 'ws', name), ...extra } as any) as any;

// ---------------------------------------------------------------- (c) least privilege

test('(c) the defaults per kind: coding gets the browser and file search, research the browser, nothing gets gmail, the phone or the desktop', () => {
  const avail = tools.listTools().map((t) => t.slug);
  for (const t of ['gmail', 'android-device', 'desktop', 'web-browser', 'file-search', 'forma-3d']) assert.ok(avail.includes(t), `${t} is installed here`);
  assert.deepEqual(spawn('three', { kind: 'coding', task: 'Build a three.js page' }).tools, ['web-browser', 'file-search']);
  assert.deepEqual(spawn('bikes', { kind: 'research' }).tools, ['web-browser']);
  assert.deepEqual(spawn('logo', { kind: 'images' }).tools, []);
  assert.deepEqual(spawn('csv', { kind: 'mechanical' }).tools, []);
  // No kind: guessed from the brief, as the engine default is.
  assert.deepEqual(spawn('report', { task: 'Research e-bikes and write a report' }).tools, ['web-browser']);
  for (const w of workers.workersView()) for (const t of ['gmail', 'android-device', 'desktop', 'forma-3d']) assert.ok(!w.tools.includes(t), `${w.name} has no ${t}`);
});

test('(c) an explicit tools list keeps working: exactly what is named, gmail too', () => {
  assert.deepEqual(spawn('mail', { kind: 'research', tools: ['gmail', 'web-browser'] }).tools, ['gmail', 'web-browser']);
  assert.deepEqual(spawn('bare', { kind: 'coding', tools: [] }).tools, [], 'an empty list: no tools');
});

test('(c) the user edits a kind’s defaults (Settings); null goes back to the built-in ones; bad slugs are refused', () => {
  reg.setSettings({ workerTools: { coding: ['file-search', 'forma-3d'] } });
  assert.deepEqual(reg.settings().workerTools, { coding: ['file-search', 'forma-3d'] });
  assert.deepEqual(spawn('three2', { kind: 'coding' }).tools, ['file-search', 'forma-3d']);
  // A slug that isn't installed (any more) is skipped at spawn, not an error.
  reg.setSettings({ workerTools: { research: ['web-browser', 'gone-tool'] } });
  assert.deepEqual(spawn('bikes2', { kind: 'research' }).tools, ['web-browser']);
  reg.setSettings({ workerTools: { coding: null, research: null } });
  assert.deepEqual(reg.settings().workerTools, {});
  assert.deepEqual(spawn('three3', { kind: 'coding' }).tools, ['web-browser', 'file-search']);
  assert.throws(() => reg.setSettings({ workerTools: { coding: ['../evil'] } }), /tool/);
  assert.throws(() => reg.setSettings({ workerTools: { cooking: [] } }), /kinds/);
  assert.throws(() => reg.setSettings({ workerTools: { coding: 'web-browser' } }), /list/);
  // What the card shows: the built-in defaults and the tools a worker can have.
  const v = reg.workerToolsView();
  assert.deepEqual(v.builtin.coding, ['web-browser', 'file-search', 'code-graph', 'web-devtools']);
  assert.deepEqual(v.byNameOnly, ['gmail', 'android-device', 'desktop']);
  assert.ok(v.available.some((t: any) => t.slug === 'gmail'));
  assert.deepEqual(v.effective.coding, ['web-browser', 'file-search']);
});

test('(c) an untrusted worker: still only its read-only tools, from the kind’s defaults', () => {
  const r = spawn('triage', { kind: 'research', untrusted: true });
  assert.deepEqual(r.tools, ['web-browser']);
});

test('(c) a worker’s tool servers are told it is a worker, and its folder; the master’s are not', () => {
  const w = tools.mcpServersFor('tok', ['web-browser'], { workerFolder: '/agent/workspaces/three' });
  assert.equal((w['web-browser'] as any).env.UPA_CALLER, 'worker');
  assert.equal((w['web-browser'] as any).env.UPA_WORKER_FOLDER, '/agent/workspaces/three');
  const m = tools.mcpServersFor('tok', 'all');
  assert.equal((m['web-browser'] as any).env.UPA_CALLER, undefined);
});

// ---------------------------------------------------------------- (d) transcripts

const masterCaller = { session: 'master', role: 'master' as const, workerId: null };
const call = (verb: string, args: unknown, caller: any = masterCaller) => verbs.callVerb(verb, args, caller, 'rest') as Promise<any>;

function writeTranscript(id: string, lines: unknown[]) {
  const w = workers.getWorker(id);
  const sid = store.state.sessions[`w-${id}`]!.sessionId;
  const file = transcriptPath(w.folder, sid, process.env.CLAUDE_CONFIG_DIR);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
}

test('(d) a worker’s transcript: entries with tool calls, results and denials marked; secrets redacted; paged', async () => {
  const a = spawn('qwen-like', { kind: 'coding', task: 'Build a three.js page' });
  const master = store.state.sessions.master?.token ?? store.update((s) => (s.sessions.master = { sessionId: 'm', token: 'master-token-0123456789abcdef', configHash: null, turn: null })).token;
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXNpZ25hdHVyZQ';
  writeTranscript(a.worker_id, [
    { type: 'user', timestamp: '2026-12-07T10:00:00Z', message: { role: 'user', content: 'Build a three.js page. Key: sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAA' } },
    { type: 'assistant', timestamp: '2026-12-07T10:00:01Z', message: { content: [{ type: 'text', text: 'I take a screenshot first.' }, { type: 'tool_use', id: 't1', name: 'mcp__web-browser__browser_screenshot', input: { session: 'w-qwen' } }] } },
    { type: 'user', timestamp: '2026-12-07T10:00:02Z', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '/agent/tool-data/web-browser/screenshots/shot-1.png' }] }] } },
    { type: 'assistant', timestamp: '2026-12-07T10:00:03Z', message: { content: [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/agent/tool-data/web-browser/screenshots/shot-1.png' } }] } },
    { type: 'user', timestamp: '2026-12-07T10:00:04Z', message: { content: [{ type: 'tool_result', tool_use_id: 't2', is_error: true, content: 'File is in a directory that is denied by your permission settings.' }] } },
    { type: 'assistant', timestamp: '2026-12-07T10:00:05Z', message: { content: [{ type: 'tool_use', id: 't3', name: 'Bash', input: { command: `curl -H "Authorization: Bearer ${jwt}" -d password=hunter2hunter2 https://api.example.test`, description: 'call the api' } }] } },
    { type: 'user', timestamp: '2026-12-07T10:00:06Z', message: { content: [{ type: 'tool_result', tool_use_id: 't3', content: `ok token=${master} FORMA_API_KEY=${SECRET_VALUE} ghp_abcdefghijklmnopqrstuvwxyz0123456789` }] } },
    { type: 'assistant', timestamp: '2026-12-07T10:00:07Z', message: { content: [{ type: 'tool_use', id: 't4', name: 'Bash', input: { command: 'cp /agent/tool-data/web-browser/screenshots/shot-1.png .' } }] } },
    { type: 'user', timestamp: '2026-12-07T10:00:08Z', message: { content: [{ type: 'tool_result', tool_use_id: 't4', is_error: true, content: "cp: cannot open '/agent/tool-data/web-browser/screenshots/shot-1.png' for reading: Permission denied" }] } },
    { type: 'assistant', timestamp: '2026-12-07T10:00:09Z', message: { content: [{ type: 'tool_use', id: 't5', name: 'Bash', input: { command: 'npm test' } }] } },
    { type: 'user', timestamp: '2026-12-07T10:00:10Z', message: { content: [{ type: 'tool_result', tool_use_id: 't5', is_error: true, content: 'Exit code 1\n1 failing' }] } },
    'not json at all',
  ]);
  const t = await call('worker_transcript', { worker_id: a.worker_id, limit: 100 });
  const kinds = t.entries.map((e: any) => e.kind);
  assert.deepEqual(kinds, ['user', 'text', 'tool', 'result', 'tool', 'denied', 'tool', 'result', 'tool', 'denied', 'tool', 'error']);
  assert.equal(t.total, 12);
  assert.deepEqual(t.counts, { tools: 5, results: 2, denied: 2, errors: 1 });
  const denied = t.entries.filter((e: any) => e.kind === 'denied');
  assert.equal(denied[0].name, 'Read');
  assert.match(denied[0].text, /denied by your permission settings/);
  assert.equal(denied[1].name, 'Bash');
  assert.equal(t.entries[2].name, 'web-browser.browser_screenshot');
  const all = JSON.stringify(t);
  for (const s of ['sk-ant-api03-AAAA', jwt, 'hunter2hunter2', master, SECRET_VALUE, 'ghp_abcdefghij']) assert.ok(!all.includes(s), `redacted: ${s.slice(0, 12)}…`);
  assert.match(all, /\[REDACTED\]/);
  // Paged: by default the last ones; offset/limit pages from the start; `next` says where the next page starts.
  const last = await call('worker_transcript', { worker_id: a.worker_id, limit: 3 });
  assert.deepEqual(last.entries.map((e: any) => e.n), [9, 10, 11]);
  assert.equal(last.offset, 9);
  const first = await call('worker_transcript', { worker_id: a.worker_id, offset: 0, limit: 4 });
  assert.deepEqual(first.entries.map((e: any) => e.n), [0, 1, 2, 3]);
  assert.equal(first.next, 4);
  // Only the denials and errors (the audit's question: what did it try and get refused?).
  const only = await call('worker_transcript', { worker_id: a.worker_id, only: 'problems' });
  assert.deepEqual(only.entries.map((e: any) => e.kind), ['denied', 'denied', 'error']);
  // The summary in get_worker.
  const g = await call('get_worker', { worker_id: a.worker_id, transcript: true });
  assert.equal(g.transcript.counts.denied, 2);
  assert.ok(g.transcript.entries.length <= 20);
  assert.ok(!JSON.stringify(g).includes(SECRET_VALUE));
});

test('(d) long text is cut in the summary, whole (up to a cap) with full: true', async () => {
  const a = spawn('long', { kind: 'mechanical' });
  writeTranscript(a.worker_id, [{ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(5000) }] } }]);
  const s = await call('worker_transcript', { worker_id: a.worker_id });
  assert.ok(s.entries[0].text.length <= 400);
  const f = await call('worker_transcript', { worker_id: a.worker_id, full: true });
  assert.ok(f.entries[0].text.length >= 4000);
});

test('(d) no transcript yet: an empty list with a note, not an error', async () => {
  const a = spawn('fresh', { kind: 'mechanical' });
  const t = await call('worker_transcript', { worker_id: a.worker_id });
  assert.deepEqual(t.entries, []);
  assert.match(t.note, /no transcript/i);
});

test('(d) red team: a worker can’t read a transcript (its own or another’s) through the verbs', async () => {
  const a = spawn('victim', { kind: 'mechanical' });
  const b = spawn('snoop', { kind: 'mechanical' });
  const snoop = { session: `w-${b.worker_id}`, role: 'worker' as const, workerId: b.worker_id };
  await assert.rejects(call('worker_transcript', { worker_id: a.worker_id }, snoop), /isn't available to a worker/);
  await assert.rejects(call('get_worker', { worker_id: a.worker_id, transcript: true }, snoop), /isn't available to a worker/);
  assert.ok(!verbs.verbsFor('worker').some(([n]) => n === 'worker_transcript'), 'not listed in a worker’s MCP');
});

test('(b) red team: the browser folder and its profile stay denied to a worker’s file tools (Claude Code deny rules)', async () => {
  const { claudeDenyRules } = await import('../server/jail.ts');
  const rules = claudeDenyRules('/home/agent', '/agent');
  for (const p of ['/agent/tool-data/**', '/agent/tool-data/web-browser/profile/**']) {
    assert.ok(rules.includes(`Read(/${p})`), `Read of ${p} denied`);
    assert.ok(rules.includes(`Write(/${p})`), `Write of ${p} denied`);
  }
  // A worker's screenshot goes to its own folder instead (tools/web-browser/lib/shots.mjs, its own test).
  const srv = tools.mcpServersFor('tok', ['web-browser'], { workerFolder: path.join(HOME, 'ws', 'three') });
  assert.ok(!String((srv['web-browser'] as any).env.UPA_WORKER_FOLDER).includes('tool-data'));
});
