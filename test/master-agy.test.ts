import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// A whole agent on Antigravity (item 107 on item 46, docs/HARNESSES.md): the master loop (server/master.ts) on the
// `agy` harness, in process. The fake `agy` (test/fixtures/fake-agy.mjs, agy 1.5.16's stream-json) runs each turn in
// real tmux with the session's own HOME, reads GEMINI.md (the master's CLAUDE.md with its @-includes inlined, split
// into rules/ files past agy's 24 KB per file) and calls the upa MCP tools from its mcp_config.json. Checked: a
// prompt → the reply in the chat, say and canvas_show over MCP, the conversation resumed on the next turn, a silent
// watchdog turn, compact = a new conversation that starts from the summary, the panel's "Antigravity · <model>" and
// its mid-turn note, and a missing sign-in said plainly with the message kept.

const REPO = path.resolve(import.meta.dirname, '..');
const tmp = tmpDir('upa-master-agy-');
const AGY_HOME = path.join(tmp, 'agent-home');
const MARKER = path.join(AGY_HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
const LOG = path.join(tmp, 'agy-calls.jsonl');
const BIN = path.join(tmp, 'bin', 'agy');
const PORT = await freePort();

fs.mkdirSync(path.dirname(BIN), { recursive: true });
fs.writeFileSync(BIN, `#!/bin/sh\nFAKE_AGY_LOG=${LOG} exec node ${path.join(REPO, 'test', 'fixtures', 'fake-agy.mjs')} "$@"\n`, { mode: 0o755 });
fs.mkdirSync(path.dirname(MARKER), { recursive: true });
fs.writeFileSync(MARKER, 'fake');

process.env.UPA_HOME = path.join(tmp, 'home');
process.env.UPA_PORT = String(PORT);
// Never the host's claude: an Antigravity master starts none.
process.env.UPA_CLAUDE_BIN = path.join(tmp, 'bin', 'no-claude');
process.env.UPA_AGY_BIN = BIN;
process.env.UPA_AGY_HOME = AGY_HOME;
process.env.UPA_TMUX_SOCKET = `upa-test-master-agy-${PORT}`;
process.env.UPA_MASTER_HARNESS = 'agy';
process.env.UPA_MASTER_HARNESS_MODEL = 'Gemini 4 Hydrogen (High)';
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
  // The memory index and the owner's instructions: CLAUDE.md includes them, GEMINI.md must carry them inline.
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

test('an Antigravity master: prompt → reply in the chat, say and canvas_show over MCP, GEMINI.md from the same source', { timeout: 90_000 }, async () => {
  assert.equal(master.masterSession.harness, 'agy');
  master.startMaster();
  const c = await send('hello agy', ['FAKE tool say {"text":"Antigravity is on it"}', 'FAKE tool canvas_show {"title":"Agy hello","markdown":"# Hi from Antigravity"}', 'FAKE say Here is your page.'].join('\n'));
  assert.ok(chat().some((m) => m.role === 'assistant' && m.text === 'Here is your page.' && !m.meta?.progress), 'the final message is the reply');
  assert.ok(chat().some((m) => m.role === 'assistant' && m.text === 'Antigravity is on it' && m.meta?.progress), 'say');
  assert.ok(store.state.canvas.items.some((i: any) => i.title === 'Agy hello'), 'canvas_show');
  assert.ok(chat().some((m) => m.role === 'activity'), 'its tool calls show as steps');
  assert.equal(c.resumed, false);
  assert.equal(c.cwd, paths.master);
  assert.deepEqual(c.argv.slice(5, 7), ['--model', 'Gemini 4 Hydrogen (High)']);
  // NAT-AGY2: the master's agy reads its sign-in where the Settings probe does: agy's file store, linked into its HOME.
  assert.equal(c.fileTokenStore, true);
  assert.equal(c.appLinked, true);
  assert.equal(c.home, path.join(paths.session('master'), 'agy'));
  // JAIL2: the stdio bridge, no token in the file (it comes from agy's environment).
  assert.equal(c.mcp.mcpServers.upa.command, process.execPath);
  assert.ok(!JSON.stringify(c.mcp).includes(master.masterSession.token));
  assert.ok(c.appLinked && c.autoUpdateOff);
  // The master's instructions: GEMINI.md first, the rest in always-on rules/ files (agy reads 24 KB of a file).
  const all = c.geminiMd + c.rules.map((f: string) => fs.readFileSync(path.join(c.home, '.gemini', 'config', 'rules', f), 'utf8').replace(/^---\ntrigger: always_on\n---\n/, '')).join('');
  assert.ok(Buffer.byteLength(c.geminiMd) <= 24_000, `GEMINI.md within agy's cap: ${Buffer.byteLength(c.geminiMd)}`);
  assert.match(all, /# Unified Personal Assistant/);
  assert.match(all, /long-lived Antigravity CLI\s+session/);
  assert.match(all, /the user drinks green tea/, 'the memory index inlined');
  assert.match(all, /Answer in English\./, 'the owner’s instructions inlined');
  assert.doesNotMatch(all, /^@/m, 'no @-include left for agy to ignore');
  assert.equal(c.projectRules, false, 'the folder itself gets no GEMINI.md / AGENTS.md');
  const v = await master.masterView();
  assert.equal(v.harness, 'agy');
  assert.equal(v.harnessLabel, 'Antigravity · Gemini 4 Hydrogen (High)');
  assert.match(v.midTurn!, /^Antigravity takes a new message at its next turn/);
  // NAT-AGY1: the context % is the last model call's prompt + answer against Gemini's 1M window (no cost: unknown).
  assert.equal(typeof v.contextPct, 'number');
  assert.ok(v.contextPct! > 0 && v.contextPct! < 1, `a small context % (${v.contextPct})`);
  assert.equal(v.autoCompactPct, 70, 'the server compacts an Antigravity master by itself');
  assert.equal(v.costUsd, null);
});

test('the next turn resumes the conversation; a quiet watchdog turn stays out of the chat', { timeout: 60_000 }, async () => {
  const first = calls()[0].conversation;
  const c = await send('and again', 'FAKE say Again done.');
  assert.equal(c.resumed, true);
  assert.equal(c.conversation, first);
  const n = chat().length;
  const m = calls().length;
  enqueue('watchdog', '[watchdog · 12:00]\nNothing in flight.\nFAKE say WATCHDOG_OK');
  await until('the watchdog turn', () => calls().length > m);
  await idle();
  assert.equal(chat().length, n, 'silent');
});

test('compact: a summary turn, then a new conversation that starts from the summary', { timeout: 90_000 }, async () => {
  await send('three');
  await send('four');
  const conv = master.masterSession.record.threadId;
  assert.ok(conv);
  assert.deepEqual(await master.requestHousekeeping('compact'), { ok: true, afterTurn: false });
  await until('compacted', () => chat().some((x) => x.meta?.kind === 'compact'));
  await idle();
  assert.match(calls().at(-1).prompt, /\[upa · housekeeping\]/);
  assert.equal(master.masterSession.record.threadId, null, 'the conversation is forgotten');
  const c = await send('after the compaction', 'FAKE say Fresh start.');
  assert.equal(c.resumed, false, 'a new conversation');
  assert.notEqual(c.conversation, conv);
  assert.match(c.prompt, /\[upa · conversation compacted\][\s\S]*Done for now\./);
  assert.ok(chat().some((x) => x.role === 'assistant' && x.text === 'Fresh start.'));
});

test('NAT-AGY1: an Antigravity master over 70% context: Kriya compacts by itself (memory saved first, the Auto-compacted note), then the % starts again', { timeout: 120_000 }, async () => {
  const instructions = fs.readFileSync(path.join(paths.master, 'CLAUDE.md'), 'utf8');
  assert.match(instructions, /The server also compacts by itself at 70% context\./, 'promised only where the server reads the context %');
  // A turn whose answer's model call holds 650k of Gemini's 1M: 65%, under the threshold.
  await send('a big read', 'FAKE context 650000\nFAKE say Read it.');
  assert.equal((await master.masterView()).contextPct, 65);
  assert.ok(!chat().some((m) => m.meta?.kind === 'autocompact'), 'no compaction under 70%');
  const before = calls().length;
  // 720k: 72% (the turn's total, 1.44M, is not the context: it would say 100%).
  await send('a bigger read', 'FAKE context 720000\nFAKE say Read that too.');
  await until('auto-compacted', () => chat().some((m) => m.meta?.kind === 'autocompact'));
  await idle();
  const note = chat().find((m) => m.meta?.kind === 'autocompact')!;
  assert.match(note.text, /^Auto-compacted at 72% \(threshold 70%\)/);
  // Kriya's housekeeping turn (memory saved, the summary written) ran on agy before the new conversation.
  const after = calls().slice(before);
  assert.ok(after.some((c) => /\[upa · housekeeping\]/.test(c.prompt)), 'the pre-compact memory-save turn');
  assert.ok(chat().some((m) => m.meta?.kind === 'compact'));
  assert.equal(master.masterSession.record.threadId, null, 'a new conversation next');
  assert.equal((await master.masterView()).contextPct, null, 'the context % starts again after the compaction');
  const c = await send('after it', 'FAKE say Small again.');
  assert.equal(c.resumed, false);
  assert.ok((await master.masterView()).contextPct! < 1);
});

test('no Antigravity sign-in: the chat says so and the message is kept', { timeout: 60_000 }, async () => {
  fs.rmSync(MARKER);
  store.postChat('user', 'are you there');
  enqueue('you', 'are you there');
  await until('the sign-in note', () => chat().some((m) => m.role === 'event' && /Antigravity is not signed in/.test(m.text)));
  assert.match(chat().findLast((m) => m.role === 'event')!.text, /sign in to Antigravity in Settings → Providers[\s\S]*kept/);
  assert.equal(store.state.inbox.length, 1, 'requeued');
});
