import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
// @ts-expect-error: a plain .mjs fixture
import { start as fakeAnthropic } from './fixtures/fake-anthropic.mjs';

// A whole agent on a local model (item 46, docs/HARNESSES.md): the master loop (server/master.ts) on the `local`
// harness, in process. A fake `claude` (test/fixtures/fake-claude-local.mjs) in real tmux talks to a fake Anthropic
// Messages endpoint (test/fixtures/fake-anthropic.mjs) at ANTHROPIC_BASE_URL, the llm service the agent chose
// (UPA_MASTER_LLM_SERVICE, not the default one). Checked: an inbox prompt → the reply in the chat (SAY line split off),
// say and canvas_show over MCP during the turn, a silent watchdog turn, compact (summary carried into a new
// conversation), auto-compact skipped (the context % is unknown), the env (no Claude login, nothing on argv) and the
// panel's "Local · <model>".

const REPO = path.resolve(import.meta.dirname, '..');
const tmp = tmpDir('upa-master-local-');
const LOG = path.join(tmp, 'anthropic.jsonl');
const SERVICES = path.join(tmp, 'services.json');
const CLAUDE_HOME = path.join(tmp, 'claude-login');
const PORT = await freePort();
let llm: { port: number; close: () => Promise<void> };
let other: { port: number; close: () => Promise<void> };

llm = await fakeAnthropic({
  log: LOG,
  steps: [
    { when: 'hello local', name: 'mcp__upa__say', input: { text: 'Looking at it now' } },
    { when: 'hello local', name: 'mcp__upa__canvas_show', input: { title: 'Local hello', markdown: '# Hello from the local model' } },
  ],
  replies: [
    { when: '[upa · housekeeping]', text: 'SUMMARY: the user greeted the local assistant.' },
    { when: '[watchdog', text: 'WATCHDOG_OK' },
    { when: 'hello local', text: 'SAY: Hello, I put it on the canvas.\nThe canvas shows a hello page.' },
  ],
  text: 'Fine.',
});
// The default llm service: the agent didn't choose it, so nothing may reach it.
other = await fakeAnthropic({ log: path.join(tmp, 'other.jsonl'), text: 'wrong endpoint' });
fs.writeFileSync(SERVICES, JSON.stringify({ schema: 1, services: {
  other: { kind: 'llm', label: 'Other', url: `http://127.0.0.1:${other.port}`, model: 'other-model', models: ['other-model'], health_path: '/health', default: true },
  spark: { kind: 'llm', label: 'Spark', url: `http://127.0.0.1:${llm.port}`, model: 'fake-local', models: ['fake-local', 'fake-local-big'], health_path: '/health' },
} }));
// The host's own Claude login: the local master must not see it.
fs.mkdirSync(CLAUDE_HOME, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_HOME, '.credentials.json'), '{"claudeAiOauth":{"accessToken":"sk-ant-oat01-fake-test"}}');

process.env.UPA_HOME = path.join(tmp, 'home');
process.env.CLAUDE_CONFIG_DIR = CLAUDE_HOME;
process.env.UPA_PORT = String(PORT);
process.env.UPA_CLAUDE_BIN = path.join(REPO, 'test', 'fixtures', 'fake-claude-local.mjs');
process.env.UPA_TMUX_SOCKET = `upa-test-master-local-${PORT}`;
process.env.UPA_SERVICES_FILE = SERVICES;
process.env.UPA_MASTER_HARNESS = 'local';
process.env.UPA_MASTER_HARNESS_MODEL = 'fake-local-big';
process.env.UPA_MASTER_LLM_SERVICE = 'spark';
process.env.UPA_WATCHDOG_MIN = '0';
process.env.UPA_TOOLS = 'none';
delete process.env.UPA_NO_AGENTS;
delete process.env.UPA_SESSION_USER;
delete process.env.UPA_LAUNCHPAD_URL;

const { store } = await import('../server/store.ts');
store.load();
const { loadTools } = await import('../server/tools.ts');
loadTools();
const { enqueue } = await import('../server/inbox.ts');
const master = await import('../server/master.ts');
const ac = await import('../server/autocompact.ts');
const { createServer } = await import('../server/http.ts');
const { tmux } = await import('../server/tmux.ts');
const { paths } = await import('../server/config.ts');

let http: ReturnType<typeof createServer>;
before(async () => {
  // The MCP endpoint the session's tools call (apiUrl() is this port).
  http = createServer();
  await new Promise<void>((r) => http.listen(PORT, '127.0.0.1', r));
  ac.setThresholds({ master: 1 });
});

after(async () => {
  await master.masterSession.kill().catch(() => {});
  await tmux(['kill-server']).catch(() => {});
  http?.closeAllConnections();
  http?.close();
  await llm.close();
  await other.close();
  spawnSync('tmux', ['-L', process.env.UPA_TMUX_SOCKET!, 'kill-server']);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const requests = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const turns = () => requests().filter((r) => r.path === '/v1/messages' && r.toolResults === 0);
const chat = () => store.chatMessages(1000);
async function until(what: string, fn: () => boolean, ms = 40_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(150);
  }
  assert.fail(`timed out: ${what}\nchat: ${JSON.stringify(chat().map((m) => m.text))}\nscreen:\n${await master.masterSession.screen(40).catch(() => '')}`);
}
const idle = async () => {
  for (let i = 0; i < 3; i++) {
    await until('the master is idle', () => !master.masterSession.isBusy && !store.state.inbox.length);
    await sleep(600);
  }
};

test('a local master: inbox → reply in the chat, say and canvas_show over MCP, on the chosen endpoint and model, no Claude login', { timeout: 120_000 }, async () => {
  assert.equal(master.masterSession.harness, 'local');
  master.startMaster();
  store.postChat('user', 'hello local');
  enqueue('you (spoken)', 'hello local');
  await until('the reply', () => chat().some((m) => m.role === 'assistant' && m.text === 'The canvas shows a hello page.'));
  await idle();
  const reply = chat().find((m) => m.role === 'assistant' && m.text === 'The canvas shows a hello page.')!;
  assert.equal(reply.meta?.say, 'Hello, I put it on the canvas.', 'the SAY line is split off for the voice');
  assert.ok(chat().some((m) => m.role === 'assistant' && m.text === 'Looking at it now' && m.meta?.progress), 'say: a progress note during the turn');
  assert.ok(store.state.canvas.items.some((i: any) => i.title === 'Local hello'), 'canvas_show reached the canvas');
  const reqs = requests().filter((r) => r.path === '/v1/messages');
  assert.ok(reqs.length >= 3);
  assert.ok(reqs.every((r) => r.model === 'fake-local-big'), 'the agent’s model, not the service default');
  assert.ok(reqs.every((r) => !r.oauth && !r.xApiKey), 'no Claude credential reached the local model');
  assert.ok(!fs.existsSync(path.join(tmp, 'other.jsonl')), 'nothing went to the default llm service');
  const fake = JSON.parse(fs.readFileSync(path.join(paths.session('master'), 'fake-env.json'), 'utf8'));
  assert.equal(fake.env.ANTHROPIC_BASE_URL, `http://127.0.0.1:${llm.port}`);
  assert.equal(fake.env.CLAUDE_CONFIG_DIR, path.join(paths.session('master'), 'claude-local'));
  assert.equal(fake.env.ANTHROPIC_API_KEY, '');
  assert.equal(fake.loginInHome, false, 'its Claude Code home has no login');
  assert.ok(!fake.argv.join(' ').includes('127.0.0.1:' + llm.port), 'the endpoint is in the env file, not on argv');
  assert.equal(fake.argv[fake.argv.indexOf('--model') + 1], 'fake-local-big');
  const v = await master.masterView();
  assert.equal(v.harness, 'local');
  assert.equal(v.harnessLabel, 'Local · fake-local-big');
  assert.equal(v.contextPct, null, 'unknown, not the 200k estimate');
  assert.equal(v.costUsd, null);
  assert.equal(v.rateLimits, null, 'no Claude plan limits');
  assert.match(fs.readFileSync(path.join(paths.master, 'CLAUDE.md'), 'utf8'), /long-lived Claude Code\s+session inside the upa server, on a local model \(fake-local-big\)/);
});

test('a watchdog turn that finds nothing stays silent; auto-compact is skipped because the context % is unknown', { timeout: 60_000 }, async () => {
  const before = chat().length;
  const n = turns().length;
  enqueue('watchdog', '[watchdog · 12:00]\nNothing in flight.');
  await until('the watchdog turn', () => turns().length > n);
  await idle();
  assert.equal(chat().length, before, 'nothing in the chat');
  // The threshold is 1 % and the fake's status line says 4 %: a Claude master would compact now.
  await sleep(1500);
  assert.ok(!turns().some((t) => t.prompt.includes('[upa · housekeeping]')), 'no auto-compaction');
  assert.ok(!chat().some((m) => /^Auto-compacted/.test(m.text)));
});

test('compact: the summary turn, then a new conversation that starts from it', { timeout: 90_000 }, async () => {
  for (const t of ['one', 'two', 'three']) {
    const n = turns().length;
    store.postChat('user', t);
    enqueue('you', t);
    await until(`turn ${t}`, () => turns().length > n);
    await idle();
  }
  const sid = master.masterSession.record.sessionId;
  assert.deepEqual(await master.requestHousekeeping('compact'), { ok: true, afterTurn: false });
  await until('compacted', () => chat().some((m) => m.meta?.kind === 'compact'));
  await idle();
  assert.notEqual(master.masterSession.record.sessionId, sid, 'a new conversation');
  const n = turns().length;
  store.postChat('user', 'after');
  enqueue('you', 'after');
  await until('the next turn', () => turns().length > n);
  await idle();
  const next = turns().at(-1)!;
  assert.match(next.prompt, /\[upa · conversation compacted\][\s\S]*SUMMARY: the user greeted the local assistant\./);
  assert.match(next.prompt, /after/);
});

test("a local agent's workers run on its harness, endpoint and model by default; harness on spawn_worker still overrides it", async () => {
  const workers = await import('../server/workers.ts');
  const w = workers.spawnWorker({ name: 'lw', task: 'x', folder: path.join(tmp, 'work', 'lw') });
  const s = workers.spawnWorker({ name: 'lw-alias', task: 'x', folder: path.join(tmp, 'work', 'lw2'), model: 'sonnet' });
  const c = workers.spawnWorker({ name: 'cw', task: 'x', folder: path.join(tmp, 'work', 'cw'), harness: 'claude' });
  try {
    const got = (id: string) => store.state.workers.find((x) => x.id === id)!;
    assert.equal(w.harness, 'local');
    assert.equal(w.model, 'fake-local-big', "the agent's model");
    assert.equal(got(w.worker_id).llmService, 'spark', "the agent's endpoint, not the default llm service");
    assert.equal(s.model, 'fake-local-big', 'a Claude alias means the local default');
    assert.equal(c.harness, undefined, 'claude, as asked');
    assert.equal(c.model, 'sonnet');
  } finally {
    for (const id of [w.worker_id, s.worker_id, c.worker_id]) await workers.stopWorker(id).catch(() => {});
  }
});

test('after a restart the local master resumes its conversation (--resume, found by stat in its own 0700 home)', { timeout: 60_000 }, async () => {
  const { fileExists } = await import('../server/session.ts');
  assert.equal(fileExists(path.join(paths.session('master'), 'claude-local')), true);
  assert.equal(fileExists(path.join(paths.session('master'), 'nope')), false);
  const sid = master.masterSession.record.sessionId;
  await master.restartMaster();
  const n = turns().length;
  store.postChat('user', 'still there?');
  enqueue('you', 'still there?');
  await until('the turn after the restart', () => turns().length > n);
  await idle();
  const fake = JSON.parse(fs.readFileSync(path.join(paths.session('master'), 'fake-env.json'), 'utf8'));
  assert.equal(fake.argv[fake.argv.indexOf('--resume') + 1], sid, `resumed, not a new --session-id: ${fake.argv.join(' ')}`);
});
