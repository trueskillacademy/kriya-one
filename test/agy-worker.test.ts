import assert from 'node:assert/strict';
import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentPorts, freePort, killTracked, spawnTracked, tmpDir } from './harness.ts';

// Antigravity workers (item 107, docs/HARNESSES.md) through the real server: the master spawns a worker with harness
// agy over MCP; a fake `agy` (test/fixtures/fake-agy.mjs, agy 1.5.16's stream-json) runs each turn in real tmux with
// the session's own HOME, reads the brief, calls the upa MCP tools from its mcp_config.json (progress, ask_master,
// finish) and its result reaches the master's inbox like a Claude worker's. Also: a message mid-turn and the resumed
// conversation, stop, a usage limit, an expired sign-in, and no sign-in at all.

const REPO = path.resolve(import.meta.dirname, '..');
const tmp = tmpDir('upa-agy-');
const HOME = path.join(tmp, 'home');
// The home whose ~/.gemini holds the sign-in and conversations (the container's /home/agent).
const AGY_HOME = path.join(tmp, 'agent-home');
const MARKER = path.join(AGY_HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
const LOG = path.join(tmp, 'agy-calls.jsonl');
const BIN = path.join(tmp, 'bin', 'agy');
const CLAUDE = path.join(tmp, 'bin', 'claude');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-master-token';
const SOCKET = `upa-test-agy-${PORT}`;
let server: ChildProcess;

fs.mkdirSync(path.dirname(BIN), { recursive: true });
fs.writeFileSync(BIN, `#!/bin/sh\nFAKE_AGY_LOG=${LOG} exec node ${path.join(REPO, 'test', 'fixtures', 'fake-agy.mjs')} "$@"\n`, { mode: 0o755 });
fs.writeFileSync(CLAUDE, '#!/bin/sh\nexec sleep 600\n', { mode: 0o755 });
fs.mkdirSync(path.dirname(MARKER), { recursive: true });
fs.writeFileSync(MARKER, 'fake');
fs.mkdirSync(path.join(AGY_HOME, '.ssh'));
fs.writeFileSync(path.join(AGY_HOME, '.gemini', 'GEMINI.md'), "the user's own global rules");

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
async function spawnAgy(name: string, task: string, extra: Record<string, unknown> = {}) {
  const r = await agent('spawn_worker', { name, task, folder: path.join(tmp, 'work', name), harness: 'agy', ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.worker_id as string;
}

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  const env: Record<string, string> = { ...(process.env as Record<string, string>), UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: 'pw-test', UPA_TMUX_SOCKET: SOCKET, UPA_CLAUDE_BIN: CLAUDE, UPA_AGY_BIN: BIN, UPA_AGY_HOME: AGY_HOME, UPA_TOOLS: 'none', UPA_LIMIT_GRACE_MS: '200' };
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

test('an agy worker gets the brief and GEMINI.md in its own HOME, reports progress and finishes into the master inbox', { timeout: 60_000 }, async () => {
  const r = await agent('spawn_worker', { name: 'ag-report', task: 'Write the report.\nFAKE progress Read the data\nFAKE finish done Report written to report.md', folder: path.join(tmp, 'work', 'ag-report'), harness: 'agy', model: 'Gemini 4 Hydrogen (High)', effort: 'high' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.harness, 'agy');
  assert.equal(r.body.model, 'Gemini 4 Hydrogen (High)');
  const id = r.body.worker_id;
  const done = await until('the finished item', () => inbox(id).find((i) => /finished: done/.test(i.from)));
  assert.equal(done.from, `worker "ag-report" (${id}) finished: done`);
  assert.match(done.text, /^Summary: Report written to report\.md\nVerification: checked by the fake\nFolder: /);

  const w = await until('the turn ended', async () => {
    const v = await worker(id);
    return v.tokens ? v : null;
  });
  assert.equal(w.status, 'done');
  assert.equal(w.harness, 'agy');
  assert.equal(w.harnessLabel, 'Antigravity');
  assert.deepEqual(w.progress.map((p: any) => p.text), ['Read the data']);
  // NAT-AGY1: the context % from the last model call (2400 in + 42 out of Gemini's 1M); what agy can't report (cost)
  // is unknown, not zero.
  assert.equal(w.contextPct, 0.2);
  assert.equal(w.costUsd, null);
  assert.deepEqual(w.tokens, { input_tokens: 2400, output_tokens: 42 });

  const [c] = callsOf('ag-report');
  assert.ok(c, 'agy ran');
  const sess = path.join(HOME, 'state', 'sessions', `w-${id}`);
  assert.deepEqual(c.argv, ['--output-format', 'stream-json', '--input-format', 'stream-json', '--dangerously-skip-permissions', '--model', 'Gemini 4 Hydrogen (High)', '--print='], 'a new conversation; nothing secret or long on the command line');
  assert.equal(c.cwd, path.join(tmp, 'work', 'ag-report'));
  assert.equal(c.home, path.join(sess, 'agy'), 'its own HOME');
  assert.ok(c.appLinked, 'the sign-in and conversations are the real ~/.gemini/antigravity-cli, linked');
  assert.equal(c.fileTokenStore, true, 'NAT-AGY2: a worker\'s agy reads the sign-in from agy\'s file store, as the Settings probe does');
  assert.ok(c.autoUpdateOff);
  assert.match(c.prompt, /^# Brief from the master assistant/);
  assert.match(c.prompt, /## Protocol \(upa MCP tools\)/);
  assert.match(c.geminiMd, /^# GEMINI\.md: Kriya worker/);
  assert.match(c.geminiMd, /Nobody watches this terminal/);
  assert.doesNotMatch(c.geminiMd, /the user's own global rules/);
  assert.equal(c.projectRules, false, 'nothing written into the project folder');
  // JAIL2: upa is the stdio bridge (the token comes from agy's environment), never the token in the file.
  assert.deepEqual(c.mcp.mcpServers.upa, { command: process.execPath, args: [path.join(REPO, 'bin', 'upa-mcp-stdio.mjs'), `${BASE}/mcp`] });
  assert.ok(!fs.readFileSync(path.join(sess, 'agy', '.gemini', 'config', 'mcp_config.json'), 'utf8').includes(state().sessions[`w-${id}`].token), 'no token in mcp_config.json');
  assert.equal(fs.statSync(path.join(sess, 'agy', '.gemini', 'config')).mode & 0o7777, 0o1775, 'its config folder sticky');
  assert.equal(fs.statSync(path.join(sess, 'agy', '.gemini', 'config', 'mcp_config.json')).mode & 0o777, 0o640);
  assert.equal(fs.readlinkSync(path.join(sess, 'agy', '.ssh')), path.join(AGY_HOME, '.ssh'), "the agent's own dotfiles reach its commands");
  assert.ok(!fs.existsSync(path.join(sess, 'prompt.jsonl')), 'the prompt file is gone after the turn');
  const screen = (await agent('get_worker', { worker_id: id, screen: true })).body.screen;
  assert.match(screen, /Progress: Read the data/);
  // NAT-AGY4: the verbose console: the turn, its prompt, the conversation, the turn's end.
  assert.match(screen, /^◇ Antigravity conversation /m);
  assert.match(screen, /^╭─ [\d:]+ · Antigravity · /m);
  assert.match(screen, /^❯ /m);
  assert.match(screen, /^╰─ Turn done · /m);
});

test('ask_master, then the answer resumes the same conversation; a message sent mid-turn becomes the next turn', { timeout: 60_000 }, async () => {
  const id = await spawnAgy('ag-ask', 'Pick a colour.\nFAKE ask Red or blue?\nFAKE sleep 1500');
  await until('the question', () => inbox(id).find((i) => /asks/.test(i.from)));
  assert.match(inbox(id).find((i) => /asks/.test(i.from))!.text, /^Red or blue\?/);
  assert.equal((await agent('message_worker', { worker_id: id, text: 'Blue.\nFAKE finish done Picked blue' })).status, 200);
  await until('finished', () => inbox(id).find((i) => /finished: done/.test(i.from)));
  const cs = callsOf('ag-ask');
  assert.equal(cs.length, 2);
  assert.ok(!cs[0].resumed);
  assert.deepEqual(cs[1].argv.slice(-3), ['--conversation', cs[0].conversation, '--print=']);
  assert.match(cs[1].prompt, /^\[master\] Blue\./);
  assert.equal((await worker(id)).status, 'done');
});

test('WT3: How it was done and the Transcript from its own events, every turn kept with its times', { timeout: 60_000 }, async () => {
  const id = await spawnAgy('ag-steps', 'Two turns.\nFAKE progress Looking at the data\nFAKE ask Which file?\nFAKE sleep 1200');
  await until('the question', () => inbox(id).find((i) => /asks/.test(i.from)));
  assert.equal((await agent('message_worker', { worker_id: id, text: 'data.csv\nFAKE finish done Read data.csv' })).status, 200);
  await until('finished', () => inbox(id).find((i) => /finished: done/.test(i.from)));
  const steps = path.join(HOME, 'state', 'sessions', `w-${id}`, 'steps.jsonl');
  await until('both turns kept', () => fs.existsSync(steps) && fs.readFileSync(steps, 'utf8').split('\n').filter((l) => l.includes('"k":"end"')).length === 2);
  assert.equal(fs.statSync(steps).mode & 0o777, 0o600);
  const t = (await agent('worker_timeline', { worker_id: id })).body.timeline as string;
  assert.match(t, /^Engine: Antigravity/m);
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

test('stop ends the running agy turn', { timeout: 60_000 }, async () => {
  const id = await spawnAgy('ag-stop', 'Long job.\nFAKE progress started\nFAKE sleep 20000');
  await until('working', async () => (await worker(id)).progress.length > 0);
  assert.equal((await agent('stop_worker', { worker_id: id })).status, 200);
  await until('the tmux session is gone', () => spawnSync('tmux', ['-L', SOCKET, 'has-session', '-t', `=upa-w-${id}`]).status !== 0, 10_000);
  await sleep(500);
  assert.equal((await worker(id)).status, 'stopped');
  assert.deepEqual(inbox(id).filter((i) => /stalled/.test(i.from)), []);
});

test('a quota limit shows plainly and the worker waits (agy names no reset: it looks again later), not stalled', { timeout: 60_000 }, async () => {
  const id = await spawnAgy('ag-limit', 'Big job.\nFAKE limit');
  const w = await until('waiting for the reset', async () => {
    const v = await worker(id);
    return v.waitingForReset ? v : null;
  });
  assert.equal(w.status, 'idle');
  assert.match(w.waitingLabel, /^waiting for reset \(\d\d:\d\d\)$/);
  assert.match(w.progress.at(-1).text, /^Antigravity usage limit reached: You have exhausted your quota on this model\./);
  assert.deepEqual(inbox(id), [], 'not reported stalled');
});

test('an expired sign-in stalls the worker with a plain "sign in to Antigravity" message', { timeout: 60_000 }, async () => {
  const id = await spawnAgy('ag-auth', 'Job.\nFAKE auth');
  const s = await until('stalled', () => inbox(id).find((i) => /stalled/.test(i.from)));
  assert.match(s.text, /sign in to Antigravity in Settings → Providers/);
  assert.match(s.text, /authentication required/);
  assert.equal((await worker(id)).status, 'stalled');
});

test('without any sign-in the first turn stops before the model and the worker stalls with the same message', { timeout: 30_000 }, async () => {
  fs.renameSync(MARKER, `${MARKER}.off`);
  try {
    const id = await spawnAgy('ag-nologin', 'Job.\nFAKE finish done never');
    const s = await until('stalled', () => inbox(id).find((i) => /stalled/.test(i.from)));
    assert.match(s.text, /Antigravity is not signed in for this agent: sign in to Antigravity in Settings → Providers/);
    assert.equal(inbox(id).filter((i) => /finished/.test(i.from)).length, 0);
  } finally {
    fs.renameSync(`${MARKER}.off`, MARKER);
  }
});
