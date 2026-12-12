import assert from 'node:assert/strict';
import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentPorts, freePort, killTracked, spawnTracked, tmpDir } from './harness.ts';

// Codex workers (item 37, docs/HARNESSES.md) through the real server: the master spawns a worker with harness codex
// over MCP; a fake `codex` (test/fixtures/fake-codex.mjs, the same JSONL events as codex-cli 0.166.0) runs each turn in
// real tmux, reads the brief, calls the upa MCP tools from its config.toml (progress, ask_master, finish) and its
// result reaches the master's inbox like a Claude worker's. Also: a message mid-turn, stop, a usage limit, an
// expired sign-in, and no sign-in at all.

const REPO = path.resolve(import.meta.dirname, '..');
const tmp = tmpDir('upa-codex-');
const HOME = path.join(tmp, 'home');
const AUTH = path.join(tmp, 'codex-auth');
const LOG = path.join(tmp, 'codex-calls.jsonl');
const BIN = path.join(tmp, 'bin', 'codex');
// The master, woken by the inbox items: a stand-in that sits idle, never the host's real `claude`.
const CLAUDE = path.join(tmp, 'bin', 'claude');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-master-token';
const SOCKET = `upa-test-codex-${PORT}`;
let server: ChildProcess;

fs.mkdirSync(path.dirname(BIN), { recursive: true });
fs.writeFileSync(BIN, `#!/bin/sh\nFAKE_CODEX_LOG=${LOG} exec node ${path.join(REPO, 'test', 'fixtures', 'fake-codex.mjs')} "$@"\n`, { mode: 0o755 });
fs.writeFileSync(CLAUDE, '#!/bin/sh\nexec sleep 600\n', { mode: 0o755 });
fs.mkdirSync(AUTH, { recursive: true });
// Obviously fake: the server never reads it, the turn script only checks that it exists.
fs.writeFileSync(path.join(AUTH, 'auth.json'), '{"OPENAI_API_KEY":"sk-fake-test"}');

const agent = async (verb: string, args: unknown = {}) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const state = () => JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8'));
// (?? []: until the server's first save, the file is the one this test seeded, which has no inbox.)
const inbox = (id: string) => ((state().inbox ?? []) as { from: string; text: string }[]).filter((i) => i.from.includes(id));
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const callsOf = (name: string) => calls().filter((c) => c.cwd === path.join(tmp, 'work', name));
const worker = async (id: string) => (await agent('get_worker', { worker_id: id })).body;
async function until<T>(what: string, fn: () => Promise<T> | T, ms = 30_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await sleep(150);
  }
  assert.fail(`timed out: ${what}\ninbox: ${JSON.stringify(state().inbox?.map((i: any) => i.from))}\ncalls: ${calls().length}`);
}
async function spawnCodex(name: string, task: string, extra: Record<string, unknown> = {}) {
  const r = await agent('spawn_worker', { name, task, folder: path.join(tmp, 'work', name), harness: 'codex', ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.worker_id as string;
}

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  const env: Record<string, string> = { ...(process.env as Record<string, string>), UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: 'pw-test', UPA_TMUX_SOCKET: SOCKET, UPA_CLAUDE_BIN: CLAUDE, UPA_CODEX_BIN: BIN, UPA_CODEX_AUTH_DIR: AUTH, UPA_TOOLS: 'none', UPA_LIMIT_GRACE_MS: '200' };
  delete env.UPA_SESSION_USER;
  delete env.UPA_LAUNCHPAD_URL;
  server = spawnTracked('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});

after(async () => {
  await killTracked(server);
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a codex worker gets the brief and AGENTS.md, reports progress and finishes into the master inbox like a Claude worker', { timeout: 60_000 }, async () => {
  const r = await agent('spawn_worker', { name: 'cx-report', task: 'Write the report.\nFAKE progress Read the data\nFAKE finish done Report written to report.md', folder: path.join(tmp, 'work', 'cx-report'), harness: 'codex', model: 'gpt-5.5' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.harness, 'codex');
  assert.equal(r.body.model, 'gpt-5.5');
  const id = r.body.worker_id;
  const done = await until('the finished item', () => inbox(id).find((i) => /finished: done/.test(i.from)));
  assert.equal(done.from, `worker "cx-report" (${id}) finished: done`);
  assert.match(done.text, /^Summary: Report written to report\.md\nVerification: checked by the fake\nFolder: /);

  // finish arrives mid-turn; the token counts once the turn ends.
  const w = await until('the turn ended', async () => {
    const v = await worker(id);
    return v.tokens ? v : null;
  });
  assert.equal(w.status, 'done');
  assert.equal(w.harness, 'codex');
  assert.equal(w.harnessLabel, 'Codex');
  assert.deepEqual(w.progress.map((p: any) => p.text), ['Read the data']);
  // What Codex can't report is unknown, not zero.
  assert.equal(w.contextPct, null);
  assert.equal(w.costUsd, null);
  assert.deepEqual(w.tokens, { input_tokens: 1200, output_tokens: 34 });

  const [c] = callsOf('cx-report');
  assert.ok(c, 'codex ran');
  assert.deepEqual(c.argv, ['exec', '--json', '--skip-git-repo-check', '-'], 'the first turn starts a thread; nothing secret or long on the command line');
  assert.equal(c.cwd, path.join(tmp, 'work', 'cx-report'));
  assert.match(c.prompt, /^# Brief from the master assistant/);
  assert.match(c.prompt, /## Protocol \(upa MCP tools\)/);
  assert.match(c.agentsMd, /Nobody watches this terminal/);
  assert.match(c.agentsMd, /## Protocol \(upa MCP tools\)/, 'AGENTS.md from the same source as the brief');
  assert.ok(c.authLinked, 'the sign-in is linked into its CODEX_HOME, not copied');
  assert.ok(c.tokenSet);
  assert.match(c.toml, /^model = "gpt-5\.5"$/m);
  assert.match(c.toml, /^bearer_token_env_var = "UPA_TOKEN"$/m);
  assert.doesNotMatch(c.toml, new RegExp(state().sessions[`w-${id}`].token), 'the token is not in config.toml');
  // The prompt file is gone after the turn; the screen shows the events.
  assert.ok(!fs.existsSync(path.join(HOME, 'state', 'sessions', `w-${id}`, 'prompt.txt')));
  const screen = (await agent('get_worker', { worker_id: id, screen: true })).body.screen;
  assert.match(screen, /Progress: Read the data/);
  // NAT-AGY4: the verbose console: the turn with its engine, its prompt, its end.
  assert.match(screen, /^╭─ [\d:]+ · Codex · /m);
  assert.match(screen, /^❯ /m);
  assert.match(screen, /^╰─ Turn done · /m);
});

test('ask_master, then the answer resumes the same Codex thread; a message sent mid-turn becomes the next turn', { timeout: 60_000 }, async () => {
  const id = await spawnCodex('cx-ask', 'Pick a colour.\nFAKE ask Red or blue?\nFAKE sleep 1500');
  await until('the question', () => inbox(id).find((i) => /asks/.test(i.from)));
  assert.match(inbox(id).find((i) => /asks/.test(i.from))!.text, /^Red or blue\?/);
  // Mid-turn (the fake still sleeps): queued, delivered when the turn ends.
  assert.equal((await agent('message_worker', { worker_id: id, text: 'Blue.\nFAKE finish done Picked blue' })).status, 200);
  await until('finished', () => inbox(id).find((i) => /finished: done/.test(i.from)));
  const cs = callsOf('cx-ask');
  assert.equal(cs.length, 2);
  assert.ok(!cs[0].resumed);
  assert.deepEqual(cs[1].argv, ['exec', '--json', '--skip-git-repo-check', 'resume', cs[0].thread, '-']);
  assert.match(cs[1].prompt, /^\[master\] Blue\./);
  assert.equal((await worker(id)).status, 'done');
});

test('WT3: How it was done and the Transcript from its own events, every turn kept with its times', { timeout: 60_000 }, async () => {
  const id = await spawnCodex('cx-steps', 'Two turns.\nFAKE progress Looking at the data\nFAKE ask Which file?\nFAKE sleep 1200');
  await until('the question', () => inbox(id).find((i) => /asks/.test(i.from)));
  assert.equal((await agent('message_worker', { worker_id: id, text: 'data.csv\nFAKE finish done Read data.csv' })).status, 200);
  await until('finished', () => inbox(id).find((i) => /finished: done/.test(i.from)));
  const steps = path.join(HOME, 'state', 'sessions', `w-${id}`, 'steps.jsonl');
  await until('both turns kept', () => fs.existsSync(steps) && fs.readFileSync(steps, 'utf8').split('\n').filter((l) => l.includes('"k":"end"')).length === 2);
  assert.equal(fs.statSync(steps).mode & 0o777, 0o600);
  const t = (await agent('worker_timeline', { worker_id: id })).body.timeline as string;
  assert.match(t, /^Engine: Codex/m);
  assert.doesNotMatch(t, /started not yet|keeps its own session log/);
  assert.match(t, /^── Looking at the data$/m);
  assert.match(t, /Asked the master: Which file\?/);
  assert.match(t, /Message from the master: data\.csv/);
  assert.match(t, /Reported: done/);
  assert.match(t, /\+\d\d:\d\d {2}Reported: done/);
  const x = (await agent('worker_transcript', { worker_id: id, limit: 100 })).body;
  assert.ok(x.total >= 6, JSON.stringify(x));
  assert.ok(x.entries.some((e: any) => e.kind === 'user' && /data\.csv/.test(e.text)), 'the second prompt');
  assert.ok(x.entries.some((e: any) => e.kind === 'tool' && /progress/i.test(e.name)), 'its tool calls');
  // Never a session token in it.
  assert.ok(!JSON.stringify(x).includes(state().sessions[`w-${id}`].token));
});

test('stop ends the running codex turn', { timeout: 60_000 }, async () => {
  const id = await spawnCodex('cx-stop', 'Long job.\nFAKE progress started\nFAKE sleep 20000');
  await until('working', async () => (await worker(id)).progress.length > 0);
  assert.equal((await agent('stop_worker', { worker_id: id })).status, 200);
  await until('the tmux session is gone', () => spawnSync('tmux', ['-L', SOCKET, 'has-session', '-t', `=upa-w-${id}`]).status !== 0, 10_000);
  await sleep(500);
  assert.equal((await worker(id)).status, 'stopped');
  assert.deepEqual(inbox(id).filter((i) => /stalled/.test(i.from)), []);
});

test('a usage limit shows plainly and the worker waits for the time Codex names, then continues', { timeout: 60_000 }, async () => {
  const id = await spawnCodex('cx-limit', 'Big job.\nFAKE limit');
  const w = await until('waiting for the reset', async () => {
    const v = await worker(id);
    return v.waitingForReset ? v : null;
  });
  assert.equal(w.status, 'idle');
  assert.match(w.waitingLabel, /^waiting for reset \(\d\d:\d\d\)$/);
  const now = Math.floor(Date.now() / 1000);
  assert.ok(w.waitingForReset > now && w.waitingForReset <= now + 70, `about a minute: ${w.waitingForReset - now}`);
  assert.match(w.progress.at(-1).text, /^Codex usage limit reached: You've hit your usage limit/);
  assert.deepEqual(inbox(id), [], 'not reported stalled');
});

test('an expired sign-in stalls the worker with a plain "sign in to Codex" message', { timeout: 60_000 }, async () => {
  const id = await spawnCodex('cx-auth', 'Job.\nFAKE auth');
  const s = await until('stalled', () => inbox(id).find((i) => /stalled/.test(i.from)));
  assert.match(s.text, /sign in to Codex in Settings → Providers/);
  assert.match(s.text, /401 Unauthorized/);
  assert.equal((await worker(id)).status, 'stalled');
});

test('without a Codex sign-in, spawn_worker says to sign in to Codex in Settings → Providers', { timeout: 30_000 }, async () => {
  fs.renameSync(path.join(AUTH, 'auth.json'), path.join(AUTH, 'auth.json.off'));
  try {
    const r = await agent('spawn_worker', { name: 'cx-nologin', task: 'x', folder: path.join(tmp, 'work', 'cx-nologin'), harness: 'codex' });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.error, /^Codex is not signed in for this agent: sign in to Codex in Settings → Providers$/);
    // A Claude worker is unaffected by the Codex sign-in.
    assert.equal((await agent('spawn_worker', { name: 'cl-ok', task: 'x', folder: path.join(tmp, 'work', 'cl-ok') })).body.harness, undefined);
  } finally {
    fs.renameSync(path.join(AUTH, 'auth.json.off'), path.join(AUTH, 'auth.json'));
  }
});

test('when the server cannot tell, the turn script checks the sign-in and the worker stalls with the same message', { timeout: 30_000 }, async () => {
  // A folder the server may not look into (in the container it is the session user's): spawn can't tell, the turn can.
  fs.chmodSync(AUTH, 0o000);
  try {
    const id = await spawnCodex('cx-late', 'Job.\nFAKE finish done never');
    const s = await until('stalled', () => inbox(id).find((i) => /stalled/.test(i.from)));
    assert.match(s.text, /Codex is not signed in for this agent: sign in to Codex in Settings → Providers/);
    assert.deepEqual(callsOf('cx-late'), [], 'codex never ran');
  } finally {
    fs.chmodSync(AUTH, 0o755);
  }
});
