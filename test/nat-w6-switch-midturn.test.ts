import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// NAT-SW1 / SW3 (found on the founder's Mac): an engine switch made while the master is mid-turn. Settings → Engine
// restarts the server onto the new engine; the old engine's turn lives on in tmux (upa-master). Before the fix, the
// new engine's session took the old turn record over (master loop: `if (record.turn) runTurn(null)`), so the reply
// was lost and the chat showed the other engine's stderr as "The turn ended early: Antigravity: …".
//
// Here, for real: a first backend (test/fixtures/nat-w6-old-backend.ts) runs the master on the fake Codex, sends a
// message and exits while Codex is mid-turn (as the restart does). This process is the restarted backend, now on
// Antigravity (the fake agy). Checked: the switch waits for Codex's reply ("switches after this reply"), the reply
// reaches the chat, no error and no stale stderr shows, the old turn files are gone, the chat says what the switch
// did ("Now on Antigravity (…) · new conversation, your last N messages carried over"), and the next message runs on
// Antigravity in a new conversation that carries the last messages over.

const REPO = path.resolve(import.meta.dirname, '..');
const tmp = tmpDir('upa-nat-w6-midturn-');
const AUTH = path.join(tmp, 'codex-auth');
const CODEX_LOG = path.join(tmp, 'codex-calls.jsonl');
const AGY_LOG = path.join(tmp, 'agy-calls.jsonl');
const AGY_HOME = path.join(tmp, 'agent-home');
const PORT = await freePort();
const OLD_PORT = await freePort(2);

fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'bin', 'codex'), `#!/bin/sh\nFAKE_CODEX_LOG=${CODEX_LOG} exec node ${path.join(REPO, 'test', 'fixtures', 'fake-codex.mjs')} "$@"\n`, { mode: 0o755 });
fs.writeFileSync(path.join(tmp, 'bin', 'agy'), `#!/bin/sh\nFAKE_AGY_LOG=${AGY_LOG} exec node ${path.join(REPO, 'test', 'fixtures', 'fake-agy.mjs')} "$@"\n`, { mode: 0o755 });
fs.mkdirSync(AUTH, { recursive: true });
fs.writeFileSync(path.join(AUTH, 'auth.json'), '{"OPENAI_API_KEY":"sk-fake-test"}');
fs.mkdirSync(path.join(AGY_HOME, '.gemini', 'antigravity-cli'), { recursive: true });
fs.writeFileSync(path.join(AGY_HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 'fake');

process.env.UPA_HOME = path.join(tmp, 'home');
process.env.UPA_CLAUDE_BIN = path.join(tmp, 'bin', 'no-claude');
process.env.UPA_CODEX_BIN = path.join(tmp, 'bin', 'codex');
process.env.UPA_CODEX_AUTH_DIR = AUTH;
process.env.UPA_AGY_BIN = path.join(tmp, 'bin', 'agy');
process.env.UPA_AGY_HOME = AGY_HOME;
process.env.UPA_TMUX_SOCKET = `upa-test-nat-w6-midturn-${PORT}`;
process.env.UPA_WATCHDOG_MIN = '0';
process.env.UPA_TOOLS = 'none';
delete process.env.UPA_NO_AGENTS;
delete process.env.UPA_SESSION_USER;
delete process.env.UPA_LAUNCHPAD_URL;

// The backend before the switch: Codex, mid-turn when it exits.
const old = spawnSync(process.execPath, [path.join(REPO, 'test', 'fixtures', 'nat-w6-old-backend.ts')], {
  env: { ...process.env, ...agentPorts(OLD_PORT), FAKE_CODEX_LOG: CODEX_LOG, OLD_TURN_MS: '5000' },
  encoding: 'utf8',
  timeout: 60_000,
});
assert.equal(old.status, 0, `the old backend: ${old.stdout}\n${old.stderr}`);

// The restarted backend: on Antigravity now.
process.env.UPA_PORT = String(PORT);
process.env.UPA_MASTER_HARNESS = 'agy';
process.env.UPA_MASTER_HARNESS_MODEL = 'Gemini 4 Neon';
process.env.UPA_MASTER_EFFORT = 'medium';

const { store } = await import('../server/store.ts');
store.load();
const { loadTools } = await import('../server/tools.ts');
loadTools();
const { enqueue } = await import('../server/inbox.ts');
const master = await import('../server/master.ts');
const { createServer } = await import('../server/http.ts');
const { tmux, hasSession } = await import('../server/tmux.ts');
const { paths } = await import('../server/config.ts');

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

test('NAT-SW1: switching engines mid-turn waits for the reply; no stale error; SW3: the chat says what the switch did', { timeout: 90_000 }, async () => {
  const dir = paths.session('master');
  assert.ok(store.state.sessions.master?.turn, 'Codex was mid-turn when the old backend went');
  assert.equal(store.state.masterHarness, 'codex');
  assert.equal(await hasSession('upa-master'), true, 'its turn lives on in tmux');
  assert.equal(master.masterSession.harness, 'agy');

  master.startMaster();
  // The switch waits: the old engine finishes, the chat says so.
  await until('the "after this reply" note', () => chat().some((m) => m.meta?.kind === 'engine-switch' && m.meta?.pending));
  assert.match(chat().find((m) => m.meta?.pending)!.text, /^Switching to Antigravity after this reply: Codex finishes the turn it is on first\.$/);
  const v = await master.masterView();
  assert.equal(v.harness, 'codex', 'still Codex while it finishes');
  assert.deepEqual((v as any).harnessSwitch, { from: 'codex', to: 'agy', note: 'Switches to Antigravity after this reply' });

  await until('the switch notice', () => chat().some((m) => m.meta?.kind === 'engine-switch' && !m.meta?.pending));
  const texts = chat().map((m) => `${m.role}: ${m.text}`);
  // The reply survived, and came before the switch.
  const reply = chat().findIndex((m) => m.role === 'assistant' && m.text === 'The Codex reply survived the switch.');
  const notice = chat().findIndex((m) => m.meta?.kind === 'engine-switch' && !m.meta?.pending);
  assert.ok(reply >= 0, `the reply reached the chat: ${JSON.stringify(texts)}`);
  assert.ok(reply < notice, 'reply first, then the switch');
  // No error, no other engine's stderr.
  assert.ok(!chat().some((m) => m.meta?.error), `no error in the chat: ${JSON.stringify(texts)}`);
  assert.ok(!texts.some((t) => /ended early|refresh token|codex_login|not signed in/i.test(t)), JSON.stringify(texts));
  // SW3: one line about the conversation.
  const n = chat()[notice]!;
  assert.match(n.text, /^Now on Antigravity \(Gemini 4 Neon · medium\) · new conversation, your last \d messages carried over\. Your memory files are kept\.$/);
  assert.equal(n.meta?.from, 'codex');
  assert.equal(n.meta?.to, 'agy');
  assert.ok(Number(n.meta?.carried) >= 3, `carried ${n.meta?.carried}`);
  // SW2: the old engine's session and files are gone; the new engine's view starts clean.
  assert.equal(master.masterSession.harness, 'agy');
  assert.equal(store.state.masterHarness, 'agy');
  assert.equal(store.state.sessions.master!.turn, null);
  assert.equal(store.state.sessions.master!.threadId, null);
  assert.equal(await hasSession('upa-master'), false);
  for (const f of ['turn.jsonl', 'turn.err', 'turn.exit', 'status.json', 'prompt.txt']) assert.equal(fs.existsSync(path.join(dir, f)), false, f);
  const after = await master.masterView();
  assert.equal(after.harness, 'agy');
  assert.equal(after.harnessLabel, 'Antigravity · Gemini 4 Neon');
  assert.equal(after.status, 'idle', 'no false "Thinking…"');
  assert.equal(after.contextPct, null, 'no context % until its first turn');
  assert.equal((after as any).harnessSwitch, undefined);
  // Integration (NAT-AGY4 console): steps.jsonl is kept across a switch, so the console keeps the old engine's turns
  // as finished history (scrollback). Nothing of it reads as live: no stderr, no running tool, no unfinished turn.
  const screen = await master.masterSession.screen();
  assert.match(screen, /^╭─ .* · Codex · /m, 'the Codex turn stays as scrollback');
  assert.match(screen, /The Codex reply survived the switch\./);
  assert.match(screen.trim().split('\n').at(-1)!, /^╰─ Turn done/, 'it ends finished');
  assert.doesNotMatch(screen, /⚠ stderr|⎿ running|didn't finish|⏹|refresh token|codex_login/, screen);
});

test('the next message runs on Antigravity in a new conversation that carries the last messages over', { timeout: 60_000 }, async () => {
  const before = lines(AGY_LOG).length;
  store.postChat('user', 'and now?');
  enqueue('you', 'and now?\nFAKE say Antigravity here.');
  await until('the Antigravity turn', () => lines(AGY_LOG).length > before && chat().some((m) => m.role === 'assistant' && m.text === 'Antigravity here.'));
  const c = lines(AGY_LOG).at(-1);
  assert.equal(c.resumed, false, 'a new conversation');
  assert.match(c.prompt, /moved from Codex to Antigravity/);
  assert.match(c.prompt, /write the long report/, 'the last messages carried over');
  assert.match(c.prompt, /The Codex reply survived the switch\./, 'including the reply the switch waited for');
  assert.equal(lines(CODEX_LOG).length, 1, 'Codex ran once (the old turn), never again');
  // Integration (NAT-AGY4 console): the switch is marked between the Codex turn and the first Antigravity turn.
  const screen = await master.masterSession.screen();
  const codexAt = screen.search(/^╭─ .* · Codex · /m);
  const switchAt = screen.indexOf('⇄ Engine switch: Codex → Antigravity');
  const agyAt = screen.search(/^╭─ .* · Antigravity · /m);
  assert.ok(codexAt >= 0 && codexAt < switchAt && switchAt < agyAt, screen);
  assert.match(screen, /● Antigravity here\./);
});
