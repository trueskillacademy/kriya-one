import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// NAT-SW5 (Kriya Lab, a real run): after a switch from Claude Code to Codex or Antigravity, Claude Code stayed in the
// upa-master tmux pane, so the master read "working" until the next message. Here a real Claude-like TUI is started
// by the master itself (Session.ensure, the warm start), then the engine changes; checked: the pane and its process
// are gone once the switch is done, and the new engine's view is idle.

const REPO = path.resolve(import.meta.dirname, '..');
const tmp = tmpDir('upa-rc050-kill-');
const AUTH = path.join(tmp, 'codex-auth');
const PORT = await freePort();
fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'bin', 'claude'), `#!/bin/sh\nexec node ${path.join(REPO, 'test', 'fixtures', 'fake-claude-local.mjs')} "$@"\n`, { mode: 0o755 });
fs.writeFileSync(path.join(tmp, 'bin', 'codex'), `#!/bin/sh\nexec node ${path.join(REPO, 'test', 'fixtures', 'fake-codex.mjs')} "$@"\n`, { mode: 0o755 });
fs.mkdirSync(AUTH, { recursive: true });
fs.writeFileSync(path.join(AUTH, 'auth.json'), '{"OPENAI_API_KEY":"sk-fake-test"}');

process.env.UPA_HOME = path.join(tmp, 'home');
process.env.UPA_PORT = String(PORT);
process.env.UPA_CLAUDE_BIN = path.join(tmp, 'bin', 'claude');
process.env.UPA_CODEX_BIN = path.join(tmp, 'bin', 'codex');
process.env.UPA_CODEX_AUTH_DIR = AUTH;
process.env.UPA_TMUX_SOCKET = `upa-test-rc050-kill-${PORT}`;
// RESTART=1: the switch the way Settings makes it: the backend on Claude Code exits (fixture), this one starts on Codex.
const RESTART = process.env.RC050_SW5_RESTART === '1';
process.env.UPA_MASTER_HARNESS = 'claude';
if (RESTART) {
  const old = spawnSync(process.execPath, [path.join(REPO, 'test', 'fixtures', 'rc050-old-claude-backend.ts')], { env: { ...process.env, ...agentPorts(await freePort(2)) }, encoding: 'utf8', timeout: 60_000 });
  assert.equal(old.status, 0, `the old backend: ${old.stdout}\n${old.stderr}`);
  process.env.UPA_MASTER_HARNESS = 'codex';
}
// What the real Claude Code did on the Lab: it outlived its pane's hang-up (the guard wrapper between them).
process.env.FAKE_CLAUDE_IGNORE_HUP = '1';
process.env.UPA_WATCHDOG_MIN = '0';
process.env.UPA_TOOLS = 'none';
delete process.env.UPA_NO_AGENTS;
delete process.env.UPA_SESSION_USER;
delete process.env.UPA_LAUNCHPAD_URL;

const { store } = await import('../server/store.ts');
store.load();
const { loadTools } = await import('../server/tools.ts');
loadTools();
const master = await import('../server/master.ts');
const { createServer } = await import('../server/http.ts');
const { tmux, hasSession } = await import('../server/tmux.ts');
const { config } = await import('../server/config.ts');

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
  spawnSync('pkill', ['-f', tmp]);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chat = () => store.chatMessages(1000);
// The fake renames itself 'claude' (process.title), so it is found by its cwd: the master's folder in this test's home.
const fakeClaudes = () =>
  fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p)).filter((p) => {
    try {
      return fs.readlinkSync(`/proc/${p}/cwd`) === path.join(tmp, 'home', 'master') && fs.readFileSync(`/proc/${p}/comm`, 'utf8').trim() === 'claude';
    } catch {
      return false;
    }
  });
async function until(what: string, fn: () => boolean | Promise<boolean>, ms = 40_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(150);
  }
  assert.fail(`timed out: ${what}\nchat: ${JSON.stringify(chat().map((m) => `${m.role}: ${m.text}`), null, 1)}`);
}

test('NAT-SW5 (restart): Claude Code left idle in upa-master by the backend before, this one starts on Codex: the pane and process end', { skip: !RESTART && 'run with RC050_SW5_RESTART=1 (see the next file)', timeout: 90_000 }, async () => {
  assert.equal(await hasSession('upa-master'), true, 'Claude Code lives on in tmux across the restart');
  assert.ok(fakeClaudes().length > 0);
  master.startMaster();
  await until('the switch notice', () => chat().some((m) => m.meta?.kind === 'engine-switch' && m.meta?.to === 'codex' && !m.meta?.pending));
  await sleep(3000);
  assert.equal(await hasSession('upa-master'), false, 'the Claude Code pane is gone');
  assert.deepEqual(fakeClaudes(), [], 'no Claude Code process left');
  const v = await master.masterView();
  assert.equal(v.harness, 'codex');
  assert.equal(v.status, 'idle', 'not "working"');
});

test('NAT-SW5: Claude Code warm in upa-master, then a switch to Codex: its pane and process end, the view is idle', { skip: RESTART, timeout: 90_000 }, async () => {
  master.startMaster();
  await until('Claude Code warm in upa-master', async () => (await hasSession('upa-master')) && fakeClaudes().length > 0);
  await until('Claude idle', async () => (await master.masterView()).status === 'idle');
  config.masterHarness = 'codex';
  master.syncMasterConfig();
  await until('the switch notice', () => chat().some((m) => m.meta?.kind === 'engine-switch' && m.meta?.to === 'codex' && !m.meta?.pending));
  await sleep(3000); // anything that would bring Claude back comes within a poll or two
  assert.equal(await hasSession('upa-master'), false, 'the Claude Code pane is gone');
  assert.deepEqual(fakeClaudes(), [], 'no Claude Code process left');
  const v = await master.masterView();
  assert.equal(v.harness, 'codex');
  assert.equal(v.status, 'idle', 'not "working"');
});
