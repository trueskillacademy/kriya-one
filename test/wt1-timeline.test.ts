import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';
import { FARMHOUSE_SECRET, FARMHOUSE_TOOL_CALLS, farmhouseLines } from './fixtures/farmhouse-session.ts';

// WT1 (founder, 7 Dec): "How it was done": a worker's Claude Code session summarised as a high-level timeline (worker
// started, read this file, wrote this file, ran the server, took a screenshot…), not its verbose output. Deterministic
// (no model): one line per step from the tool and its input, runs of the same kind grouped, denied (red) and failed
// (amber) steps marked with their reason, times and pauses, phases from the worker's progress notes, the start and the
// end. The master gets the same summary, compact (worker_timeline, get_worker({timeline: true})); workers can't.

const HOME = tmpDir('upa-wt1-');
const SOCKET = `upa-wt1-${process.pid}`;
process.env.UPA_HOME = path.join(HOME, 'home');
process.env.KRIYA_MODE = 'one';
process.env.UPA_TMUX_SOCKET = SOCKET;
process.env.UPA_CLAUDE_BIN = '/bin/false';
process.env.UPA_TOOLS = 'all';
process.env.CLAUDE_CONFIG_DIR = path.join(HOME, 'claude-config');
for (const k of ['UPA_MASTER_HARNESS', 'UPA_SECRETS_FILE']) delete process.env[k];

const tl = await import('../server/workertimeline.ts');
const { redactor } = await import('../server/workertranscript.ts');
const workers = await import('../server/workers.ts');
const verbs = await import('../server/verbs.ts');
const { store } = await import('../server/store.ts');
const { transcriptPath } = await import('../server/session.ts');

after(async () => {
  await new Promise((r) => setTimeout(r, 1500));
  for (const w of workers.workersView()) await workers.stopWorker(w.id).catch(() => {});
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  await new Promise((r) => setTimeout(r, 500));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

const FOLDER = path.join(HOME, 'ws', 'farmhouse');
const START = Date.parse('2026-12-07T10:00:00Z');
const SHOT = 'shot-2026-12-07T10-14-02-000Z-farm.png';
fs.mkdirSync(path.join(FOLDER, '.screenshots'), { recursive: true });
fs.writeFileSync(path.join(FOLDER, '.screenshots', SHOT), 'png');
const redact = redactor([]);
const rows = <T extends { kind: string }>(t: { steps: T[] }): T[] => t.steps.filter((s) => s.kind !== 'milestone');

test('the fixture has the farmhouse worker’s shape: 43 tool calls', () => {
  const calls = farmhouseLines(FOLDER, START).map((l) => JSON.parse(l)).flatMap((e) => (e.type === 'assistant' ? e.message.content.filter((c: any) => c.type === 'tool_use') : []));
  assert.equal(calls.length, FARMHOUSE_TOOL_CALLS);
});

test('the farmhouse session reads naturally in 15–20 rows, in order, grouped', () => {
  const t = tl.summarize(farmhouseLines(FOLDER, START), { folder: FOLDER, redact });
  const r = rows(t);
  assert.ok(r.length >= 15 && r.length <= 20, `${r.length} rows:\n${r.map((s) => s.label).join('\n')}`);
  const labels = r.map((s) => s.label);
  const want: (string | RegExp)[] = [
    'Updated its to-do list',
    'Listed the folder, checked the node and npm versions',
    'Installed three (npm)',
    'Looked for files (controls/*.js), read 3 files: package.json, OrbitControls.js, GLTFLoader.js',
    'Wrote 3 files: index.html, main.js, style.css',
    'Edited main.js (3 changes), then checked its syntax',
    'Started a web server on port 8471',
    'Checked 2 addresses: http://localhost:8471/, http://localhost:8471/main.js',
    'Opened http://localhost:8471/ in the browser and took a screenshot',
    /^Read 3 files: shot-.*\.png, screenshots, console\.log, listed web-browser$/,
    'Read the page, read the browser console',
    'Message from the master: the texture warning matters, fix it before you finish.',
    'Edited main.js (2 changes), then checked its syntax',
    'Opened http://localhost:8471/ in the browser, took a screenshot and looked at it',
    'Looked at the running processes',
    'Stopped process 4242',
    'Committed “Farmhouse scene with three.js”',
    'Reported: done',
  ];
  assert.equal(labels.length, want.length, labels.join('\n'));
  want.forEach((w, i) => (typeof w === 'string' ? assert.equal(labels[i], w) : assert.match(labels[i]!, w)));
  // Each group keeps its items (expandable).
  assert.deepEqual(r[2]!.items!.map((i) => i.label), ['Created package.json (npm init)', 'Installed three (npm)']);
  assert.equal(r[3]!.items!.length, 4);
  assert.equal(r[5]!.items!.length, 4, 'three edits and the check');
  // The kinds the page draws icons for.
  assert.deepEqual(r.map((s) => s.kind), ['plan', 'look', 'install', 'look', 'write', 'edit', 'server', 'network', 'browser', 'look', 'browser', 'message', 'edit', 'browser', 'look', 'stop', 'git', 'finish']);
  assert.deepEqual(r.map((s) => s.cat), ['other', 'files', 'commands', 'files', 'files', 'files', 'commands', 'commands', 'browser', 'files', 'browser', 'other', 'files', 'browser', 'commands', 'commands', 'commands', 'other']);
});

test('denied (red) and failed (amber) steps keep their one-line reason; a failed try then a good one is one row', () => {
  const r = rows(tl.summarize(farmhouseLines(FOLDER, START), { folder: FOLDER, redact }));
  const denied = r.filter((s) => s.status === 'denied');
  assert.deepEqual(denied.map((s) => s.label.slice(0, 12)), ['Read 3 files', 'Stopped proc']);
  assert.equal(denied[0]!.reason, 'File is in a directory that is denied by your permission settings.');
  assert.match(denied[1]!.reason!, /^bash: line 1: kill: \(4242\) - Operation not permitted \(EPERM\)$/, 'not "Exit code 1"');
  const fin = r.at(-1)!;
  assert.equal(fin.status, 'ok');
  assert.deepEqual(fin.retried, { count: 1, reason: 'outputs must be absolute paths: index.html' });
  assert.deepEqual(fin.items!.map((i) => i.status), ['failed', 'ok']);
  // The details: the full command, the path, a short excerpt of the result.
  const kill = r.find((s) => s.kind === 'stop')!;
  assert.equal(kill.detail?.command, 'kill 4242');
  const wrote = r.find((s) => s.kind === 'write')!;
  assert.equal(wrote.items![0]!.detail?.path, `${FOLDER}/index.html`);
  const server = r.find((s) => s.kind === 'server')!;
  assert.equal(server.detail?.command, 'python3 -m http.server 8471');
});

test('phases from the progress notes; times, pauses; counts; tokens; redaction', () => {
  const t = tl.summarize(farmhouseLines(FOLDER, START), { folder: FOLDER, redact });
  assert.deepEqual(t.phases, ['Setting up: npm and three.js', 'Writing the scene', 'Checking it in the browser', 'Wrapping up']);
  const r = rows(t);
  assert.equal(r[0]!.phase, 0);
  assert.equal(r.find((s) => s.kind === 'write')!.phase, 1);
  assert.equal(r.at(-1)!.phase, 3);
  // The model's 4-minute pause before it wrote the page shows as a gap.
  const wrote = r.find((s) => s.kind === 'write')!;
  assert.equal(wrote.ts, '2026-12-07T10:05:30.000Z');
  assert.ok(wrote.gapS >= 230, `gap ${wrote.gapS}`);
  assert.ok(r[1]!.gapS < 30);
  assert.deepEqual(t.counts, { toolCalls: 43, filesRead: 4, filesWritten: 3, commands: 14, pages: 1, screenshots: 2, denied: 5, failed: 1 });
  assert.equal(t.first, '2026-12-07T10:00:00.000Z');
  assert.equal(t.last, '2026-12-07T10:10:20.000Z');
  assert.ok(t.tokens && t.tokens.input > 50_000 && t.tokens.output > 4000, JSON.stringify(t.tokens));
  // The fake key in a curl command is never shown, not even in the details.
  const all = JSON.stringify(t);
  assert.ok(!all.includes(FARMHOUSE_SECRET));
  assert.match(all, /\[REDACTED\]/);
});

test('a screenshot gets its thumbnail when the copy is in the worker’s folder (.screenshots/), not otherwise', () => {
  const r = rows(tl.summarize(farmhouseLines(FOLDER, START), { folder: FOLDER, redact }));
  assert.deepEqual(r.filter((s) => s.shot).map((s) => s.shot), [SHOT, SHOT]);
  const none = rows(tl.summarize(farmhouseLines(FOLDER, START, 'shot-missing.png'), { folder: FOLDER, redact }));
  assert.equal(none.filter((s) => s.shot).length, 0);
  // Only a shot-*.png right in <folder>/.screenshots, never through a link or up the tree.
  assert.equal(tl.shotFile(FOLDER, SHOT), path.join(fs.realpathSync(FOLDER), '.screenshots', SHOT));
  for (const bad of ['../x.png', 'shot-../../etc.png', 'shot-a.jpg', '.screenshots', 'shot-a.png/..']) assert.equal(tl.shotFile(FOLDER, bad), null, bad);
  fs.symlinkSync('/etc/hostname', path.join(FOLDER, '.screenshots', 'shot-link.png'));
  assert.equal(tl.shotFile(FOLDER, 'shot-link.png'), null, 'a link');
});

test('Bash: a short label for common commands, the first words otherwise', () => {
  const cases: [string, string, string?][] = [
    ['npm install three', 'Installed three (npm)', 'install'],
    ['npm i -D vite typescript', 'Installed vite, typescript (npm)', 'install'],
    ['npm ci', 'Installed the dependencies (npm)', 'install'],
    ['pip install -q requests', 'Installed requests (pip)', 'install'],
    ['python3 -m http.server 8471', 'Started a web server on port 8471', 'server'],
    ['python3 -m http.server', 'Started a web server on port 8000', 'server'],
    ['npx http-server -p 5173', 'Started a web server on port 5173', 'server'],
    ['npm run dev', 'Started the dev server (npm run dev)', 'server'],
    ['curl -s http://localhost:8471/', 'Checked http://localhost:8471/', 'network'],
    ['curl -sL -o three.zip https://example.test/three.zip', 'Downloaded https://example.test/three.zip', 'network'],
    ['node --check main.js', 'Checked JavaScript syntax (main.js)', 'check'],
    ['python3 -m py_compile server.py', 'Checked Python syntax (server.py)', 'check'],
    ['git commit -m "Add the barn"', 'Committed “Add the barn”', 'git'],
    ['git add -A && git commit -qm "x"', 'Committed “x”', 'git'],
    ['git status', 'Looked at git status', 'look'],
    ['npm test', 'Ran tests', 'test'],
    ['npx playwright test', 'Ran tests', 'test'],
    ['pytest -q tests/', 'Ran tests', 'test'],
    ['node --test test/', 'Ran tests', 'test'],
    ['kill 4242', 'Stopped process 4242', 'stop'],
    ['pkill -f "http.server 8471"', 'Stopped “http.server 8471”', 'stop'],
    ['cd /work/farm && ls -la', 'Listed the folder', 'look'],
    ['cat package.json', 'Looked at package.json', 'look'],
    ['mkdir -p assets/models', 'Made the folder assets/models', 'run'],
    ['FOO=1 ./build.sh --release', 'Ran ./build.sh --release', 'run'],
    ['ffmpeg -i in.mp4 -vf scale=640:-1 out.mp4', 'Ran ffmpeg -i in.mp4 -vf scale=640:-1 out.mp4', 'run'],
  ];
  for (const [cmd, label, kind] of cases) {
    const b = tl.bashLabel(cmd);
    assert.equal(b.label, label, cmd);
    if (kind) assert.equal(b.kind, kind, `${cmd}: kind`);
  }
  // Claude Code's own description is the label when no rule knows the command.
  assert.equal(tl.bashLabel('./scripts/render-all.sh 3', 'Render the frames').label, 'Render the frames');
  // A command still running in the background says so.
  assert.equal(tl.bashLabel('node server.js', undefined, true).label, 'Started node server.js in the background');
});

test('other tools: friendly names', () => {
  const one = (name: string, input: unknown, result = 'ok') => (tl.summarize([
    JSON.stringify({ type: 'assistant', timestamp: '2026-12-07T10:00:00Z', message: { content: [{ type: 'tool_use', id: 'a', name, input }] } }),
    JSON.stringify({ type: 'user', timestamp: '2026-12-07T10:00:01Z', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: result }] } }),
  ], { folder: FOLDER, redact })).steps[0]!;
  assert.equal(one('Read', { file_path: `${FOLDER}/index.html` }).label, 'Read index.html');
  assert.equal(one('Write', { file_path: `${FOLDER}/index.html`, content: 'x' }).label, 'Wrote index.html');
  assert.equal(one('MultiEdit', { file_path: `${FOLDER}/server.py`, edits: [{}, {}, {}] }).label, 'Edited server.py (3 changes)');
  assert.equal(one('Edit', { file_path: `${FOLDER}/server.py`, old_string: 'a', new_string: 'b' }).label, 'Edited server.py');
  assert.equal(one('mcp__web-browser__browser_open', { url: 'http://localhost:8471/' }).label, 'Opened http://localhost:8471/ in the browser');
  assert.equal(one('mcp__web-browser__browser_screenshot', {}).label, 'Took a screenshot');
  assert.equal(one('mcp__web-browser__browser_act', { instruction: 'click Start' }).label, 'In the browser: click Start');
  assert.equal(one('WebFetch', { url: 'https://example.test/a' }).label, 'Fetched https://example.test/a');
  assert.equal(one('WebSearch', { query: 'three.js fog' }).label, 'Searched the web for “three.js fog”');
  assert.equal(one('Grep', { pattern: 'TODO' }).label, 'Searched the code for “TODO”');
  assert.equal(one('mcp__upa__finish', { status: 'done' }).label, 'Reported: done');
  assert.equal(one('mcp__upa__ask_master', { question: 'Which port?' }).label, 'Asked the master: Which port?');
  assert.equal(one('mcp__upa__request_approval', { title: 'Delete old builds' }).label, 'Asked for approval: Delete old builds');
  assert.equal(one('mcp__gmail__search_threads', { query: 'x' }).label, 'Gmail: search threads');
  assert.equal(one('mcp__file-search__search', { query: 'invoice' }).label, 'Searched files for “invoice”');
  assert.equal(one('Task', { description: 'Review the scene' }).label, 'Started a helper: Review the scene');
  const m = one('mcp__upa__progress', { text: 'Half way' });
  assert.equal(m.kind, 'milestone');
});

test('while it runs: the last step without a result is "running"; text alone is not a step', () => {
  const lines = farmhouseLines(FOLDER, START).slice(0, 12); // up to npm install's call, before its result
  const t = tl.summarize(lines, { folder: FOLDER, redact });
  const r = rows(t);
  assert.equal(r.at(-1)!.status, 'running');
  assert.equal(r.at(-1)!.label, 'Installed three (npm)');
});

test('the compact text the master reads', () => {
  const t = tl.summarize(farmhouseLines(FOLDER, START), { folder: FOLDER, redact });
  const text = tl.timelineText({ ...t, title: 'farmhouse', task: 'Build a three.js farmhouse scene', engine: 'Qwen Code · qwen3-coder', status: 'done', result: { status: 'done', summary: 'The farmhouse scene renders.' }, durationS: 620, costUsd: null });
  assert.match(text, /^How it was done: farmhouse \(done\)\n/);
  assert.match(text, /Qwen Code · qwen3-coder/);
  assert.match(text, /── Writing the scene/);
  assert.match(text, /\+05:30 {2}Wrote 3 files: index\.html, main\.js, style\.css {2}\(after a 4 min pause\)/);
  assert.match(text, /DENIED Stopped process 4242: bash: line 1: kill: \(4242\) - Operation not permitted \(EPERM\)/);
  assert.match(text, /Reported: done \(1 failed try before: outputs must be absolute paths: index\.html\)/);
  assert.match(text, /End: done · 10 min 20 s · cost unknown · \d[\d,]* in \/ \d[\d,]* out tokens/);
  assert.ok(text.split('\n').length < 32, 'compact');
  fs.writeFileSync(path.join(process.env.KRIYA_WT1_OUT ?? HOME, 'farmhouse-timeline.txt'), text + '\n');
});

// ---------------------------------------------------------------- the server: the worker's own session, the verbs

const masterCaller = { session: 'master', role: 'master' as const, workerId: null };
const call = (verb: string, args: unknown, caller: any = masterCaller) => verbs.callVerb(verb, args, caller, 'rest') as Promise<any>;

test('worker_timeline and get_worker({timeline: true}) for the master; the panel’s full view; workers can’t', async () => {
  const a = workers.spawnWorker({ name: 'farmhouse', task: 'Build a three.js farmhouse scene', folder: FOLDER, kind: 'coding' } as any) as any;
  const w = workers.getWorker(a.worker_id);
  const sid = store.state.sessions[`w-${a.worker_id}`]!.sessionId;
  const file = transcriptPath(w.folder, sid, process.env.CLAUDE_CONFIG_DIR);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, farmhouseLines(FOLDER, START).join('\n') + '\n');
  const full = workers.workerTimeline(a.worker_id);
  assert.equal(full.title, 'farmhouse');
  assert.equal(full.task, 'Build a three.js farmhouse scene');
  assert.ok(full.engine);
  assert.equal(rows(full).length, 18);
  assert.equal(full.counts.denied, 5);
  const v = await call('worker_timeline', { worker_id: a.worker_id });
  assert.equal(v.worker, 'farmhouse');
  assert.equal(v.counts.toolCalls, 43);
  assert.match(v.timeline, /Started a web server on port 8471/);
  assert.ok(!JSON.stringify(v).includes(FARMHOUSE_SECRET));
  const g = await call('get_worker', { worker_id: a.worker_id, timeline: true });
  assert.match(g.timeline, /How it was done: farmhouse/);
  const b = workers.spawnWorker({ name: 'snoop', task: 'x', folder: path.join(HOME, 'ws', 'snoop'), kind: 'mechanical' } as any) as any;
  const snoop = { session: `w-${b.worker_id}`, role: 'worker' as const, workerId: b.worker_id };
  await assert.rejects(call('worker_timeline', { worker_id: a.worker_id }, snoop), /isn't available to a worker/);
  await assert.rejects(call('get_worker', { worker_id: a.worker_id, timeline: true }, snoop), /isn't available to a worker/);
  assert.ok(!verbs.verbsFor('worker').some(([n]) => n === 'worker_timeline'));
  // No session yet: empty, with a note.
  const fresh = workers.workerTimeline(b.worker_id);
  assert.deepEqual(fresh.steps, []);
  assert.match(fresh.note!, /no steps yet|no transcript/i);
});

test('the page’s “Copy as text”: the timeline route’s JSON carries the master verb’s compact text, as it is', async () => {
  // A finished worker seeded in the store (the browser test does the same): no process behind it, so the timeline —
  // and its text — is the same on every call, with no “now” in it.
  const id = 'w_copy0001';
  const folder = path.join(HOME, 'ws', 'copytext');
  const sid = '22222222-2222-4333-8444-666666666666';
  store.update((s) => {
    s.sessions[`w-${id}`] = { sessionId: sid, token: 'worker-token-copy-0123456789abcdef', configHash: null, turn: null };
    s.workers.push({ id, name: 'copytext', task: 'Build a farmhouse scene', approach: '', verification: '', folder, model: 'sonnet', effort: 'medium', tools: [], extraDirs: [], status: 'done', progress: [], result: { status: 'done', summary: 'The farmhouse scene renders.', verification: '', outputs: [] }, pending: [], briefSent: true, nudges: 0, costUsd: 0.37, createdAt: new Date(START).toISOString(), finishedAt: '2026-12-07T10:10:20.000Z' });
  });
  const file = transcriptPath(folder, sid, process.env.CLAUDE_CONFIG_DIR);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, farmhouseLines(FOLDER, START).join('\n') + '\n');
  // What GET /api/workers/<id>/timeline returns: http.ts serialises workerTimeline() as its JSON.
  const route = workers.workerTimeline(id);
  // The master verb’s compact form: the same text (timelineText over the same summary), no second formatter.
  const v = await call('worker_timeline', { worker_id: id });
  assert.equal(typeof route.text, 'string', 'the route’s JSON has a text field');
  assert.equal(route.text, v.timeline);
  assert.match(route.text, /^How it was done: copytext \(done\)\n/);
  assert.match(route.text, /Started a web server on port 8471/);
  assert.match(route.text, /End: done · 10 min 20 s · \$0\.37/);
  assert.ok(!route.text.includes(FARMHOUSE_SECRET));
});
