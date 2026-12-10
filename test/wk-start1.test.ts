import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// WK-START1: when a brand-new worker (or a worker resumed right after Kriya restart) exits immediately with zero
// output and no events, workers.ts performs 1 bounded clean automatic retry without stalling or spamming duplicates.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-wkstart1-'));
const modesDir = path.join(tmp, 'modes');
const runsFile = path.join(tmp, 'runs.jsonl');
fs.mkdirSync(modesDir);

const fake = path.join(tmp, 'fake-claude.mjs');
// Per-session mode queue (one per line):
//   exit-now   exits immediately right after receiving the prompt (zero output, no Stop hook)
//   reply      answers normally and writes stop.json
fs.writeFileSync(
  fake,
  `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
process.title = 'claude';
const args = process.argv.slice(2);
const sid = args.includes('--session-id') ? args[args.indexOf('--session-id') + 1] : args[args.indexOf('--resume') + 1];
const state = process.env.UPA_STATE;
const me = path.basename(state);
const rule = '─'.repeat(60);
const box = () => process.stdout.write(rule + '\\n❯ \\n' + rule + '\\n  worker · Opus · $0\\n');
const nextMode = () => {
  const f = path.join(${JSON.stringify(modesDir)}, me);
  const lines = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\\n').filter(Boolean) : [];
  const m = lines.shift() ?? 'reply';
  fs.writeFileSync(f, lines.join('\\n') + (lines.length ? '\\n' : ''));
  return m;
};
process.stdout.write(' Claude Code (fake)\\n\\n');
box();
process.stdin.setRawMode?.(true);
process.stdout.write('\\x1b[?2004h');
let buf = '';
let pasting = false;
let prompt = '';
function run(text) {
  const mode = nextMode();
  fs.appendFileSync(${JSON.stringify(runsFile)}, JSON.stringify({ state: me, mode, firstLine: text.split('\\n')[0].slice(0, 60) }) + '\\n');
  if (mode === 'exit-now') {
    process.exit(1);
  }
  process.stdout.write('\\n● Recovered cleanly.\\n\\n');
  box();
  fs.writeFileSync(path.join(state, 'status.json'), JSON.stringify({ session_id: sid }));
  fs.writeFileSync(path.join(state, 'stop.json'), JSON.stringify({ session_id: sid, last_assistant_message: 'Recovered cleanly.' }));
}
process.stdin.on('data', (d) => {
  buf += String(d);
  for (;;) {
    if (pasting) {
      const end = buf.indexOf('\\x1b[201~');
      if (end === -1) return;
      prompt += buf.slice(0, end);
      buf = buf.slice(end + 6);
      pasting = false;
      continue;
    }
    const start = buf.indexOf('\\x1b[200~');
    const cr = buf.indexOf('\\r');
    if (start !== -1 && (cr === -1 || start < cr)) {
      prompt += buf.slice(0, start);
      buf = buf.slice(start + 6);
      pasting = true;
      continue;
    }
    if (cr !== -1) {
      const text = (prompt + buf.slice(0, cr)).trim();
      prompt = '';
      buf = buf.slice(cr + 1);
      if (text) run(text);
      continue;
    }
    prompt += buf;
    buf = '';
    return;
  }
});
`,
  { mode: 0o755 },
);

const sock = `upa-wkstart1-${process.pid}`;
process.env.UPA_HOME = path.join(tmp, 'home');
process.env.UPA_CLAUDE_BIN = fake;
process.env.UPA_TMUX_SOCKET = sock;
process.env.UPA_WORKER_NUDGES = '0';
process.env.UPA_WORKER_STARTUP_RETRY_MS = '100';
process.env.UPA_WORKER_STARTUP_GRACE_MS = '30000';
process.env.UPA_JAIL = '0';

const [{ bus }, { store }, { isStartupEmptyExit, spawnWorker, finish, getWorker }] = await Promise.all([
  import('../server/bus.ts'),
  import('../server/store.ts'),
  import('../server/workers.ts'),
]);

after(() => {
  try {
    execFileSync('tmux', ['-L', sock, 'kill-server'], { stdio: 'ignore' });
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function waitFor(fn: () => boolean, ms = 25_000, label = 'condition') {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`timed out waiting for ${label}`);
}

test('WK-START1 unit: isStartupEmptyExit only triggers on immediate zero-output exit and is bounded to 1 retry', () => {
  assert.equal(isStartupEmptyExit({ ok: false, reason: 'exited', text: '' }, { isBrief: true, wasResume: false, sawEvent: false, elapsedMs: 1200, alreadyRetried: false }), true);
  assert.equal(isStartupEmptyExit({ ok: false, reason: 'error', error: 'session not ready (exited)', text: '' }, { isBrief: true, wasResume: false, sawEvent: false, elapsedMs: 500, alreadyRetried: false }), true);
  assert.equal(isStartupEmptyExit({ ok: false, reason: 'exited', text: '' }, { isBrief: false, wasResume: true, sawEvent: false, elapsedMs: 40_000, alreadyRetried: false }), true);
  // Bounded: never retries a second time
  assert.equal(isStartupEmptyExit({ ok: false, reason: 'exited', text: '' }, { isBrief: true, wasResume: false, sawEvent: false, elapsedMs: 1200, alreadyRetried: true }), false);
  // Not empty / saw events / outside grace window / succeeded
  assert.equal(isStartupEmptyExit({ ok: false, reason: 'exited', text: 'partial output' }, { isBrief: true, wasResume: false, sawEvent: false, elapsedMs: 1200, alreadyRetried: false }), false);
  assert.equal(isStartupEmptyExit({ ok: false, reason: 'exited', text: '' }, { isBrief: true, wasResume: false, sawEvent: true, elapsedMs: 1200, alreadyRetried: false }), false);
  assert.equal(isStartupEmptyExit({ ok: false, reason: 'exited', text: '' }, { isBrief: true, wasResume: false, sawEvent: false, elapsedMs: 45_000, alreadyRetried: false }), false);
  assert.equal(isStartupEmptyExit({ ok: true, reason: 'done', text: '' }, { isBrief: true, wasResume: false, sawEvent: false, elapsedMs: 100, alreadyRetried: false }), false);
});

test('WK-START1 integration: immediate zero-output exit on startup retries once cleanly and recovers without stalling', { timeout: 35_000 }, async () => {
  const activities: string[] = [];
  const onEv = (e: any) => {
    if (e.type === 'activity' && e.who === 'worker:boot-recover') activities.push(e.text);
  };
  bus.on('event', onEv);
  try {
    const folder = path.join(tmp, 'w1');
    const r = spawnWorker({ name: 'boot-recover', task: 'check startup recovery', folder });
    const stateName = `w-${r.worker_id}`;
    fs.writeFileSync(path.join(modesDir, stateName), 'exit-now\nreply\n');

    await waitFor(
      () => {
        const lines = fs.existsSync(runsFile) ? fs.readFileSync(runsFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
        return lines.filter((x) => x.state === stateName).length >= 2;
      },
      25_000,
      'retry turn to run',
    );
    finish(r.worker_id, { status: 'done', summary: 'recovered after startup exit', verification: 'ok' });
    await waitFor(() => getWorker(r.worker_id).status === 'done', 10_000, 'worker done');

    const runs = fs.readFileSync(runsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.state === stateName);
    assert.deepEqual(runs.map((x) => x.mode), ['exit-now', 'reply']);
    assert.ok(activities.some((a) => /retrying once/i.test(a)), `expected retry activity log, got: ${JSON.stringify(activities)}`);
    // No stalled inbox entry for this worker!
    const stalled = store.state.inbox.filter((i) => i.from.includes(r.worker_id) && i.from.includes('stalled'));
    assert.equal(stalled.length, 0, JSON.stringify(stalled));
  } finally {
    bus.off('event', onEv);
  }
});

test('WK-START1 integration: a second consecutive immediate zero-output exit stalls cleanly (no infinite loop)', { timeout: 35_000 }, async () => {
  const folder = path.join(tmp, 'w2');
  const r = spawnWorker({ name: 'boot-double-fail', task: 'fail twice', folder });
  const stateName = `w-${r.worker_id}`;
  fs.writeFileSync(path.join(modesDir, stateName), 'exit-now\nexit-now\n');

  await waitFor(() => getWorker(r.worker_id).status === 'stalled', 25_000, 'worker stalled after 1 retry');
  const runs = fs.readFileSync(runsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.state === stateName);
  assert.deepEqual(runs.map((x) => x.mode), ['exit-now', 'exit-now']);
  const stalled = store.state.inbox.filter((i) => i.from.includes(r.worker_id) && i.from.includes('stalled'));
  assert.equal(stalled.length, 1, 'exactly one stalled notification');
});
