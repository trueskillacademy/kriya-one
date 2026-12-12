import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// NAT-SW1 / SW2 / SW3, the state an engine switch leaves behind (the founder's Mac). Every engine of the master
// shares its session folder (sessions/master) and tmux name (upa-master). The Mac: a Claude Code turn in flight,
// Codex's turn files from minutes earlier still in the folder, then a switch to Antigravity. The new session took the
// Claude turn record over, read Codex's turn.exit / turn.err, and the chat said "The turn ended early: Antigravity:
// …codex_login… Failed to refresh token"; the old session lived on, so the view said "Thinking…" with an old
// context %.
//
// 1. That state at start (the restart onto Antigravity): no stale error, nothing of it left, a clean view, the notice.
// 2. A switch while the server runs (config changed, syncMasterConfig) during an Antigravity turn: it waits for the
//    reply, then switches.
// 3. A lingering old session in upa-master (an idle TUI) and an old status.json: the switch ends that session and
//    the new view shows neither.

const REPO = path.resolve(import.meta.dirname, '..');
const tmp = tmpDir('upa-nat-w6-stale-');
const AUTH = path.join(tmp, 'codex-auth');
const CODEX_LOG = path.join(tmp, 'codex-calls.jsonl');
const AGY_LOG = path.join(tmp, 'agy-calls.jsonl');
const AGY_HOME = path.join(tmp, 'agent-home');
const PORT = await freePort();
// The Mac's real Codex turn files (step THREE of /shared/host-jobs/mac-engine-switch-test), 3½ minutes before E1.
const MAC_STDERR = fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'codex-failures', 'mac-guard-codex-THREE.turn.err'), 'utf8');
const MAC_JSONL = fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'codex-failures', 'mac-guard-codex-THREE.turn.jsonl'), 'utf8');

fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'bin', 'codex'), `#!/bin/sh\nFAKE_CODEX_LOG=${CODEX_LOG} exec node ${path.join(REPO, 'test', 'fixtures', 'fake-codex.mjs')} "$@"\n`, { mode: 0o755 });
fs.writeFileSync(path.join(tmp, 'bin', 'agy'), `#!/bin/sh\nFAKE_AGY_LOG=${AGY_LOG} exec node ${path.join(REPO, 'test', 'fixtures', 'fake-agy.mjs')} "$@"\n`, { mode: 0o755 });
fs.mkdirSync(AUTH, { recursive: true });
fs.writeFileSync(path.join(AUTH, 'auth.json'), '{"OPENAI_API_KEY":"sk-fake-test"}');
fs.mkdirSync(path.join(AGY_HOME, '.gemini', 'antigravity-cli'), { recursive: true });
fs.writeFileSync(path.join(AGY_HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 'fake');

process.env.UPA_HOME = path.join(tmp, 'home');
process.env.UPA_PORT = String(PORT);
process.env.UPA_CLAUDE_BIN = path.join(tmp, 'bin', 'no-claude');
process.env.UPA_CODEX_BIN = path.join(tmp, 'bin', 'codex');
process.env.UPA_CODEX_AUTH_DIR = AUTH;
process.env.UPA_AGY_BIN = path.join(tmp, 'bin', 'agy');
process.env.UPA_AGY_HOME = AGY_HOME;
process.env.UPA_TMUX_SOCKET = `upa-test-nat-w6-stale-${PORT}`;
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
const { createServer } = await import('../server/http.ts');
const { tmux, hasSession } = await import('../server/tmux.ts');
const { config, paths } = await import('../server/config.ts');

const DIR = paths.session('master');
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
const texts = () => chat().map((m) => `${m.role}: ${m.text}`);
const lines = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const notices = () => chat().filter((m) => m.meta?.kind === 'engine-switch' && !m.meta?.pending);
async function until(what: string, fn: () => boolean | Promise<boolean>, ms = 40_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(150);
  }
  assert.fail(`timed out: ${what}\nchat: ${JSON.stringify(texts(), null, 1)}`);
}
const noStaleError = () => {
  assert.ok(!chat().some((m) => m.meta?.error), `no error in the chat: ${JSON.stringify(texts(), null, 1)}`);
  assert.ok(!texts().some((t) => /ended early|refresh token|codex_login|routing discovery|not signed in/i.test(t)), JSON.stringify(texts(), null, 1));
};

test('the Mac state at start: a Claude turn record, Codex’s old turn files, an old context % → no stale error, a clean view, the notice', { timeout: 60_000 }, async () => {
  // What the Mac had: on Claude Code, a turn in flight (its session gone with it), Codex's failed turn from 3 minutes
  // earlier (exit 1, its TLS stderr), an Antigravity status.json from before that.
  fs.mkdirSync(DIR, { recursive: true });
  store.update((s) => {
    s.masterHarness = 'claude';
    s.sessions.master = { sessionId: 'claude-session-1', token: 'a'.repeat(48), configHash: 'x', turn: { sentAt: Date.now() - 30_000, transcriptOffset: 0 }, threadId: 'old-codex-thread' };
  });
  store.postChat('user', 'first');
  store.postChat('assistant', 'first answer');
  store.postChat('user', 'second, while on Claude');
  fs.writeFileSync(path.join(DIR, 'turn.err'), MAC_STDERR);
  fs.writeFileSync(path.join(DIR, 'turn.exit'), '1\n');
  fs.writeFileSync(path.join(DIR, 'turn.jsonl'), MAC_JSONL);
  fs.writeFileSync(path.join(DIR, 'status.json'), JSON.stringify({ harness: 'agy', model: { id: 'x', display_name: 'Gemini 3 Pro' }, context_window: { used_percentage: 63, used_tokens: 630000, context_window_size: 1000000 } }));
  assert.equal(await hasSession('upa-master'), false);

  master.startMaster();
  await until('the switch notice', () => notices().length === 1);
  await sleep(1500); // what a wrong resume would post comes within a poll or two
  noStaleError();
  assert.ok(!chat().some((m) => m.meta?.pending), 'nothing to wait for: the Claude turn died with its session');
  assert.match(notices()[0]!.text, /^Now on Antigravity \(Gemini 4 Neon · medium\) · new conversation, your last 3 messages carried over\. Your memory files are kept\.$/);
  assert.deepEqual({ from: notices()[0]!.meta!.from, to: notices()[0]!.meta!.to, carried: notices()[0]!.meta!.carried }, { from: 'claude', to: 'agy', carried: 3 });
  for (const f of master.MASTER_TURN_FILES) assert.equal(fs.existsSync(path.join(DIR, f)), false, f);
  const rec = store.state.sessions.master!;
  assert.equal(rec.turn, null);
  assert.equal(rec.threadId, null);
  assert.notEqual(rec.sessionId, 'claude-session-1');
  const v = await master.masterView();
  assert.equal(v.harness, 'agy');
  assert.equal(v.status, 'idle');
  assert.equal(v.contextPct, null, 'the old 63% is gone');
  assert.equal(v.model, null, 'no old model name');
  assert.equal(await master.masterSession.screen(), '', 'no Codex stderr in the console');
  // And the first Antigravity turn is a fresh one.
  store.postChat('user', 'hello agy');
  enqueue('you', 'hello agy\nFAKE say Hello from Antigravity.');
  await until('the Antigravity reply', () => chat().some((m) => m.role === 'assistant' && m.text === 'Hello from Antigravity.'));
  const c = lines(AGY_LOG).at(-1);
  assert.equal(c.resumed, false);
  assert.match(c.prompt, /moved from Claude Code to Antigravity[\s\S]*second, while on Claude/);
  noStaleError();
});

test('a switch while the server runs, mid-turn: the Antigravity reply comes first, then Codex takes over', { timeout: 60_000 }, async () => {
  while (master.masterSession.isBusy || store.state.inbox.length) await sleep(100);
  store.postChat('user', 'a slow one');
  enqueue('you', 'a slow one\nFAKE sleep 3000\nFAKE say The slow Antigravity reply.');
  await until('the Antigravity turn is running', () => master.masterSession.isBusy && lines(AGY_LOG).length >= 2);
  // Settings applied another engine to the live config (as applySavedEngineToRuntime does).
  config.masterHarness = 'codex';
  config.masterHarnessModel = 'gpt-5.5';
  master.syncMasterConfig();
  assert.equal(master.masterSession.harness, 'agy', 'not under the running turn');
  assert.equal(((await master.masterView()) as any).harnessSwitch?.note, 'Switches to Codex after this reply');
  await until('the Codex notice', () => notices().length === 2, 30_000);
  const reply = chat().findIndex((m) => m.role === 'assistant' && m.text === 'The slow Antigravity reply.');
  const n = chat().indexOf(notices()[1]!);
  assert.ok(reply >= 0 && reply < n, `the reply first: ${JSON.stringify(texts(), null, 1)}`);
  assert.match(notices()[1]!.text, /^Now on Codex \(gpt-5\.5 · medium\) · new conversation, your last 6 messages carried over\./);
  assert.equal(master.masterSession.harness, 'codex');
  assert.equal(store.state.masterHarness, 'codex');
  noStaleError();
  // Codex's first turn: a new thread, the carried-over messages, no Antigravity leftovers.
  store.postChat('user', 'codex now');
  enqueue('you', 'codex now\nFAKE say Codex here.');
  await until('the Codex reply', () => chat().some((m) => m.role === 'assistant' && m.text === 'Codex here.'));
  const c = lines(CODEX_LOG).at(-1);
  assert.equal(c.resumed, false);
  assert.match(c.prompt, /moved from Antigravity to Codex[\s\S]*The slow Antigravity reply\./);
  noStaleError();
});

test('SW2: the old engine’s session (an idle TUI in upa-master) ends on the switch; its status.json does not reach the new view', { timeout: 60_000 }, async () => {
  while (master.masterSession.isBusy || store.state.inbox.length) await sleep(100);
  // Something of the old engine still in upa-master (as Claude Code's idle TUI stays), and a status with a context %.
  await tmux(['new-session', '-d', '-s', 'upa-master', 'sleep 600']);
  assert.equal(await hasSession('upa-master'), true);
  fs.writeFileSync(path.join(DIR, 'status.json'), JSON.stringify({ harness: 'agy', model: { id: 'x', display_name: 'Old model' }, context_window: { used_percentage: 41 } }));
  assert.equal((await master.masterView()).status, 'working', 'the stand-in reads as a live session before the switch');
  config.masterHarness = 'agy';
  config.masterHarnessModel = 'Gemini 4 Neon';
  master.syncMasterConfig();
  await until('the notice', () => notices().length === 3);
  assert.equal(await hasSession('upa-master'), false, 'the old session ended');
  const v = await master.masterView();
  assert.equal(v.harness, 'agy');
  assert.equal(v.status, 'idle', 'no false "Thinking…"');
  assert.equal(v.contextPct, null, 'no stale context %');
  // Integration (NAT-AGY4 console): the earlier turns stay as scrollback (steps.jsonl is kept), each marked by its
  // engine and the switches between them; nothing of the old session reads as live.
  const screen = await master.masterSession.screen();
  assert.match(screen, /⇄ Engine switch: Antigravity → Codex/, screen);
  assert.match(screen.trim().split('\n').at(-1)!, /^╰─ Turn done/, screen);
  assert.doesNotMatch(screen, /⚠ stderr|⎿ running|didn't finish|refresh token|codex_login/, screen);
  noStaleError();
});
