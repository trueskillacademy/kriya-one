import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// A whole agent on Codex (item 46, docs/HARNESSES.md): the master loop (server/master.ts) on the `codex` harness, in
// process. The fake `codex` (test/fixtures/fake-codex.mjs, codex-cli 0.166.0's JSONL events) runs each turn in real
// tmux, reads AGENTS.md (the master's CLAUDE.md with its @-includes inlined) from its CODEX_HOME and calls the upa MCP
// tools from its config.toml. Checked: a prompt → the reply in the chat, say and canvas_show over MCP, the thread
// resumed on the next turn, a silent watchdog turn, compact = a new thread that starts from the summary, the panel's
// "Codex · <model>" and its mid-turn note, and a missing sign-in said plainly.

const REPO = path.resolve(import.meta.dirname, '..');
const tmp = tmpDir('upa-master-codex-');
const AUTH = path.join(tmp, 'codex-auth');
const LOG = path.join(tmp, 'codex-calls.jsonl');
const BIN = path.join(tmp, 'bin', 'codex');
const PORT = await freePort();

fs.mkdirSync(path.dirname(BIN), { recursive: true });
fs.writeFileSync(BIN, `#!/bin/sh\nFAKE_CODEX_LOG=${LOG} exec node ${path.join(REPO, 'test', 'fixtures', 'fake-codex.mjs')} "$@"\n`, { mode: 0o755 });
fs.mkdirSync(AUTH, { recursive: true });
fs.writeFileSync(path.join(AUTH, 'auth.json'), '{"OPENAI_API_KEY":"sk-fake-test"}');

process.env.UPA_HOME = path.join(tmp, 'home');
process.env.UPA_PORT = String(PORT);
// Never the host's claude: a Codex master starts none.
process.env.UPA_CLAUDE_BIN = path.join(tmp, 'bin', 'no-claude');
process.env.UPA_CODEX_BIN = BIN;
process.env.UPA_CODEX_AUTH_DIR = AUTH;
process.env.UPA_TMUX_SOCKET = `upa-test-master-codex-${PORT}`;
process.env.UPA_MASTER_HARNESS = 'codex';
process.env.UPA_MASTER_HARNESS_MODEL = 'gpt-5.5';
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
const { createServer } = await import('../server/http.ts');
const { tmux } = await import('../server/tmux.ts');
const { paths } = await import('../server/config.ts');

let http: ReturnType<typeof createServer>;
before(async () => {
  http = createServer();
  await new Promise<void>((r) => http.listen(PORT, '127.0.0.1', r));
  // The memory index and the owner's instructions: CLAUDE.md includes them, AGENTS.md must carry them inline.
  fs.mkdirSync(paths.memory, { recursive: true });
  fs.writeFileSync(path.join(paths.memory, 'MEMORY.md'), '# Memory index\n\n- [Tea](tea.md) — the user drinks green tea\n');
  fs.writeFileSync(path.join(paths.master, 'INSTRUCTIONS.md'), 'Answer in English.');
});

after(async () => {
  await master.masterSession.kill().catch(() => {});
  await tmux(['kill-server']).catch(() => {});
  http?.closeAllConnections();
  http?.close();
  spawnSync('tmux', ['-L', process.env.UPA_TMUX_SOCKET!, 'kill-server']);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const chat = () => store.chatMessages(1000);
async function until(what: string, fn: () => boolean, ms = 40_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(150);
  }
  assert.fail(`timed out: ${what}\nchat: ${JSON.stringify(chat().map((m) => m.text))}\ncalls: ${calls().length}\nscreen:\n${await master.masterSession.screen(40).catch(() => '')}`);
}
const idle = async () => {
  for (let i = 0; i < 3; i++) {
    await until('the master is idle', () => !master.masterSession.isBusy && !store.state.inbox.length);
    await sleep(500);
  }
};
/** A message: the chat shows `shown`, the inbox carries the fake's script too (so a carried-over chat replays nothing). */
async function send(shown: string, script = '') {
  const n = calls().length;
  store.postChat('user', shown);
  enqueue('you', script ? `${shown}\n${script}` : shown);
  await until(`the turn for "${shown}"`, () => calls().length > n);
  await idle();
  return calls().at(-1);
}

test('a Codex master: prompt → reply in the chat, say and canvas_show over MCP, AGENTS.md from the same source', { timeout: 90_000 }, async () => {
  assert.equal(master.masterSession.harness, 'codex');
  master.startMaster();
  const c = await send('hello codex', ['FAKE tool say {"text":"Codex is on it"}', 'FAKE tool canvas_show {"title":"Codex hello","markdown":"# Hi from Codex"}', 'FAKE say Here is your page.'].join('\n'));
  assert.ok(chat().some((m) => m.role === 'assistant' && m.text === 'Here is your page.' && !m.meta?.progress), 'the final message is the reply');
  assert.ok(chat().some((m) => m.role === 'assistant' && m.text === 'Codex is on it' && m.meta?.progress), 'say');
  assert.ok(store.state.canvas.items.some((i: any) => i.title === 'Codex hello'), 'canvas_show');
  assert.ok(chat().some((m) => m.role === 'activity'), 'its tool calls show as steps');
  assert.equal(c.resumed, false);
  assert.equal(c.cwd, paths.master);
  assert.match(c.toml, /^model = "gpt-5\.5"$/m);
  assert.match(c.toml, /\[mcp_servers\.upa\][\s\S]*bearer_token_env_var = "UPA_TOKEN"/);
  assert.ok(c.tokenSet && c.authLinked);
  assert.match(c.agentsMd, /# Unified Personal Assistant/);
  assert.match(c.agentsMd, /long-lived Codex\s+session/);
  assert.match(c.agentsMd, /the user drinks green tea/, 'the memory index inlined');
  assert.match(c.agentsMd, /Answer in English\./, 'the owner’s instructions inlined');
  // NAT-AGY1: Codex reports no context %, so the server never compacts it by itself and the instructions don't say so.
  assert.doesNotMatch(c.agentsMd, /The server also compacts by itself/);
  assert.doesNotMatch(fs.readFileSync(path.join(paths.master, 'CLAUDE.md'), 'utf8'), /The server also compacts by itself/);
  assert.doesNotMatch(c.agentsMd, /^@/m, 'no @-include left for Codex to ignore');
  assert.ok(!fs.existsSync(path.join(paths.master, 'AGENTS.md')), 'the folder itself gets no AGENTS.md');
  const v = await master.masterView();
  assert.equal(v.harness, 'codex');
  assert.equal(v.harnessLabel, 'Codex · gpt-5.5');
  assert.match(v.midTurn!, /next turn/);
  assert.equal(v.contextPct, null);
  assert.equal(v.costUsd, null);
});

test('the next turn resumes the thread; a quiet watchdog turn stays out of the chat', { timeout: 60_000 }, async () => {
  const first = calls()[0].thread;
  const c = await send('and again', 'FAKE say Again done.');
  assert.equal(c.resumed, true);
  assert.equal(c.thread, first);
  const n = chat().length;
  const m = calls().length;
  enqueue('watchdog', '[watchdog · 12:00]\nNothing in flight.\nFAKE say WATCHDOG_OK');
  await until('the watchdog turn', () => calls().length > m);
  await idle();
  assert.equal(chat().length, n, 'silent');
});

test('compact: a summary turn, then a new thread that starts from the summary', { timeout: 90_000 }, async () => {
  await send('three');
  await send('four');
  const thread = master.masterSession.record.threadId;
  assert.ok(thread);
  assert.deepEqual(await master.requestHousekeeping('compact'), { ok: true, afterTurn: false });
  await until('compacted', () => chat().some((x) => x.meta?.kind === 'compact'));
  await idle();
  assert.match(calls().at(-1).prompt, /\[upa · housekeeping\]/);
  assert.equal(master.masterSession.record.threadId, null, 'the thread is forgotten');
  const c = await send('after the compaction', 'FAKE say Fresh start.');
  assert.equal(c.resumed, false, 'a new thread');
  assert.notEqual(c.thread, thread);
  assert.match(c.prompt, /\[upa · conversation compacted\][\s\S]*Done for now\./);
  assert.ok(chat().some((x) => x.role === 'assistant' && x.text === 'Fresh start.'));
});

test('no Codex sign-in: the chat says so and the message is kept', { timeout: 60_000 }, async () => {
  fs.rmSync(path.join(AUTH, 'auth.json'));
  store.postChat('user', 'are you there');
  enqueue('you', 'are you there');
  await until('the sign-in note', () => chat().some((m) => m.role === 'event' && /Codex is not signed in/.test(m.text)));
  assert.match(chat().findLast((m) => m.role === 'event')!.text, /sign in to Codex in Settings → Providers[\s\S]*kept/);
  assert.equal(store.state.inbox.length, 1, 'requeued');
});
