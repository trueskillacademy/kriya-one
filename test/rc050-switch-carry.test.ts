import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// NAT-SW4 (the founder's Mac, mac-w6-verify step 3.6). Codex → Claude Code (idle switch: a carry-over is stored), then
// Claude's first turn sends it, but "Use this engine" (Antigravity) restarts the server in the middle of that turn, so
// the line that clears the carry-over after the turn never runs. The restarted server switches to Antigravity, sees a
// carry-over still pending, takes it for an unsent compaction and keeps it: Antigravity starts from "This assistant
// moved from Codex to Claude …" with the messages of THAT time, misses the newest exchange, and the console's ⇄ line
// says "Codex → Claude". A switch must carry the conversation as it is now, and say the real from → to.

const REPO = path.resolve(import.meta.dirname, '..');
const tmp = tmpDir('upa-rc050-carry-');
const AGY_LOG = path.join(tmp, 'agy-calls.jsonl');
const AGY_HOME = path.join(tmp, 'agent-home');
const PORT = await freePort();

fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'bin', 'agy'), `#!/bin/sh\nFAKE_AGY_LOG=${AGY_LOG} exec node ${path.join(REPO, 'test', 'fixtures', 'fake-agy.mjs')} "$@"\n`, { mode: 0o755 });
fs.mkdirSync(path.join(AGY_HOME, '.gemini', 'antigravity-cli'), { recursive: true });
fs.writeFileSync(path.join(AGY_HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 'fake');

process.env.UPA_HOME = path.join(tmp, 'home');
process.env.UPA_PORT = String(PORT);
process.env.UPA_CLAUDE_BIN = path.join(tmp, 'bin', 'no-claude');
process.env.UPA_AGY_BIN = path.join(tmp, 'bin', 'agy');
process.env.UPA_AGY_HOME = AGY_HOME;
process.env.UPA_TMUX_SOCKET = `upa-test-rc050-carry-${PORT}`;
process.env.UPA_MASTER_HARNESS = 'agy';
process.env.UPA_MASTER_HARNESS_MODEL = 'Gemini 4 Neon';
process.env.UPA_MASTER_EFFORT = 'medium';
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
const { carryOverText } = await import('../server/compact.ts');
const { createServer } = await import('../server/http.ts');
const { tmux } = await import('../server/tmux.ts');

let http: ReturnType<typeof createServer>;
before(async () => {
  http = createServer();
  await new Promise<void>((r) => http.listen(PORT, '127.0.0.1', r));
});
after(async () => {
  await master.masterSession.kill().catch(() => {});
  await tmux(['kill-server']).catch(() => {});
  http?.closeAllConnections();
  http?.close();
  spawnSync('tmux', ['-L', process.env.UPA_TMUX_SOCKET!, 'kill-server']);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chat = () => store.chatMessages(1000);
const lines = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
async function until(what: string, fn: () => boolean, ms = 40_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(150);
  }
  assert.fail(`timed out: ${what}\nchat: ${JSON.stringify(chat().map((m) => `${m.role}: ${m.text}`), null, 1)}`);
}

test('NAT-SW4: a carry-over left pending by a cut turn is not reused; the switch carries the newest messages and says Claude Code → Antigravity', { timeout: 60_000 }, async () => {
  // The Mac's chat: the Codex exchange (09:05), the Codex → Claude switch, then the 3.1 counting turn on Claude.
  store.postChat('user', 'Reply THREE and say what you run on.');
  store.postChat('assistant', "THREE — I'm running on Codex.");
  const stale = carryOverText('This assistant moved from Codex to Claude Code (Opus 5.5); the earlier conversation is not in this session (your memory files are).', store.chatMessages(1000));
  store.postChat('event', 'Now on Claude Code (Opus 5.5 · high) · new conversation, your last 2 messages carried over. Your memory files are kept.', { kind: 'engine-switch', from: 'codex', to: 'claude', carried: 2 });
  store.postChat('user', 'Count from 1 to 30, then say DONE.');
  store.postChat('assistant', 'I counted from 1 to 30 … DONE');
  // Claude's turn sent the carry-over, the restart cut it before it was cleared: still pending, the engine still Claude.
  store.update((s) => {
    s.carryOver = stale;
    s.masterHarness = 'claude';
  });
  assert.equal(master.masterSession.harness, 'agy');

  master.startMaster();
  await until('the switch notice', () => chat().some((m) => m.meta?.kind === 'engine-switch' && m.meta?.to === 'agy'));
  const n = chat().find((m) => m.meta?.kind === 'engine-switch' && m.meta?.to === 'agy')!;
  assert.equal(n.meta?.from, 'claude');
  assert.match(n.text, /^Now on Antigravity \(Gemini 4 Neon · medium\) · new conversation, your last \d messages carried over\./, n.text);
  assert.ok(Number(n.meta?.carried) >= 4, `carried ${n.meta?.carried}`);

  const carry = store.state.carryOver ?? '';
  assert.match(carry, /moved from Claude Code to Antigravity/, carry);
  assert.doesNotMatch(carry, /moved from Codex to Claude/, 'not the previous switch’s carry-over');
  assert.match(carry, /Count from 1 to 30/, 'the newest exchange is carried');
  assert.match(carry, /DONE/);

  // The first Antigravity turn starts from it; the console's ⇄ line names the real switch.
  store.postChat('user', 'What did you count just before?');
  enqueue('you', 'What did you count just before?\nFAKE say SIX.');
  await until('the Antigravity turn', () => lines(AGY_LOG).length > 0 && chat().some((m) => m.role === 'assistant' && m.text === 'SIX.'));
  const prompt = lines(AGY_LOG).at(-1).prompt as string;
  assert.match(prompt, /moved from Claude Code to Antigravity/);
  assert.match(prompt, /Count from 1 to 30/);
  assert.doesNotMatch(prompt, /moved from Codex to Claude/);
  assert.equal(store.state.carryOver, null, 'sent, then cleared');
  const screen = await master.masterSession.screen();
  assert.match(screen, /⇄ Engine switch: Claude Code → Antigravity/, screen);
  assert.doesNotMatch(screen, /⇄ Engine switch: Codex → Claude/, screen);
});

test('NAT-SW4: after a compaction, a switch carries that summary again with the newest messages (from the chat, not a pending carry-over)', { timeout: 60_000 }, async () => {
  while (master.masterSession.isBusy || store.state.inbox.length) await sleep(100);
  const marker = store.makeChat('event', 'Conversation compacted · memory saved', { kind: 'compact', summary: 'SUMMARY-OF-EARLIER: the user plans a trip to Goa.', removed: 9 });
  store.resetChat([marker]);
  store.postChat('user', 'Book the 7 am train.');
  store.postChat('assistant', 'Booked: 7 am, coach B2.');
  store.update((s) => (s.carryOver = 'STALE pending carry-over'));
  const { config } = await import('../server/config.ts');
  config.masterHarness = 'codex';
  master.syncMasterConfig();
  await until('the switch to Codex', () => chat().some((m) => m.meta?.kind === 'engine-switch' && m.meta?.to === 'codex'));
  const n = chat().find((m) => m.meta?.kind === 'engine-switch' && m.meta?.to === 'codex')!;
  assert.equal(n.meta?.from, 'agy');
  assert.equal(n.meta?.summary, true);
  const carry = store.state.carryOver ?? '';
  assert.match(carry, /moved from Antigravity to Codex/);
  assert.match(carry, /SUMMARY-OF-EARLIER/);
  assert.match(carry, /Booked: 7 am, coach B2\./);
  assert.doesNotMatch(carry, /STALE pending/);
});
