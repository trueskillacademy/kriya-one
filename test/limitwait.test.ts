import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Limit-aware workers (item 44) through the real worker loop (server/workers.ts): a fake `claude` in real tmux ends a
// turn with Claude Code's usage-limit message, or the master's status.json says the 5-hour window is at 97%. The
// worker waits for the reset ("waiting for reset (HH:MM)", no "call finish" reminders, no stalled report), the
// watchdog lists it as waiting (no ⚠), and a moment after the reset it gets "continue where you stopped" (or, held,
// its brief).

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-limitwait-'));
const replyFile = path.join(tmp, 'reply');
const promptsFile = path.join(tmp, 'prompts.jsonl');
const fake = path.join(tmp, 'fake-claude.mjs');
fs.writeFileSync(
  fake,
  `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
process.title = 'claude';
const args = process.argv.slice(2);
const sid = args.includes('--session-id') ? args[args.indexOf('--session-id') + 1] : args[args.indexOf('--resume') + 1];
const state = process.env.UPA_STATE;
const rule = '─'.repeat(60);
const box = () => process.stdout.write(rule + '\\n❯ \\n' + rule + '\\n  worker · Opus · $0\\n');
process.stdout.write(' Claude Code (fake)\\n\\n');
box();
process.stdin.setRawMode?.(true);
process.stdout.write('\\x1b[?2004h');
let buf = '';
let pasting = false;
let prompt = '';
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
    if (cr === -1) return;
    prompt += buf.slice(0, cr);
    buf = buf.slice(cr + 1);
    const text = prompt.replace(/\\r/g, '\\n').trim();
    prompt = '';
    if (!text) continue;
    fs.appendFileSync(${JSON.stringify(promptsFile)}, JSON.stringify({ state: path.basename(state), text }) + '\\n');
    const reply = fs.readFileSync(${JSON.stringify(replyFile)}, 'utf8');
    process.stdout.write('● ' + reply + '\\n\\n');
    box();
    fs.writeFileSync(path.join(state, 'status.json'), JSON.stringify({ session_id: sid }));
    fs.writeFileSync(path.join(state, 'stop.json'), JSON.stringify({ session_id: sid, last_assistant_message: reply }));
  }
});
`,
  { mode: 0o755 },
);
process.env.UPA_HOME = path.join(tmp, 'home');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
process.env.UPA_CLAUDE_BIN = fake;
process.env.UPA_TMUX_SOCKET = `upa-test-limitwait-${process.pid}`;
process.env.UPA_LIMIT_GRACE_MS = '300';
process.env.UPA_TOOLS = 'none';
process.env.TZ = 'Asia/Kolkata';
delete process.env.UPA_SESSION_USER;
delete process.env.UPA_LAUNCHPAD_URL;
fs.writeFileSync(replyFile, 'Working on it.');

const { store } = await import('../server/store.ts');
store.load();
const { paths } = await import('../server/config.ts');
const workers = await import('../server/workers.ts');
const watchdog = await import('../server/watchdog.ts');
const { resetClock } = await import('../server/limits.ts');
const { tmux } = await import('../server/tmux.ts');

after(async () => {
  for (const w of store.state.workers) await workers.stopWorker(w.id).catch(() => {});
  await tmux(['kill-server']).catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const prompts = (id: string) => (fs.existsSync(promptsFile) ? fs.readFileSync(promptsFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { state: string; text: string }) : []).filter((p) => p.state === `w-${id}`).map((p) => p.text);
async function until(what: string, fn: () => boolean, ms = 40_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(100);
  }
  assert.fail(`timed out: ${what}\nworkers: ${JSON.stringify(workers.workersView().map((w) => [w.name, w.status, w.waitingForReset]))}\ninbox: ${JSON.stringify(store.state.inbox.map((i) => i.from))}`);
}
const view = (id: string) => workers.workerView(workers.getWorker(id));
const inboxAbout = (id: string) => store.state.inbox.filter((i) => i.from.includes(id));

test('a turn that ends on the usage limit waits for the reset, unnudged, and then continues where it stopped', { timeout: 120_000 }, async () => {
  const resets = Math.floor(Date.now() / 1000) + 10;
  fs.writeFileSync(replyFile, `Claude AI usage limit reached|${resets}`);
  const { worker_id: id } = workers.spawnWorker({ name: 'limited', task: 'Write a report.', folder: path.join(tmp, 'w1') });
  await until('it waits for the reset', () => view(id).waitingForReset === resets);
  fs.writeFileSync(replyFile, 'Back at it.');
  const v = view(id);
  assert.equal(v.status, 'idle');
  assert.equal(v.waitingLabel, `waiting for reset (${resetClock(resets, 'Asia/Kolkata')})`);
  await sleep(1200);
  assert.equal(prompts(id).length, 1, 'only the brief: no "call finish" reminder while it waits');
  assert.ok(!prompts(id).some((p) => /Reminder from upa/.test(p)));
  assert.deepEqual(inboxAbout(id), [], 'not reported stalled');

  // The watchdog lists it as waiting, without ⚠.
  const snap = await watchdog.snapshot();
  const item = snap.active.find((a) => a.label.includes(id));
  assert.ok(item, JSON.stringify(snap.active));
  assert.match(item!.status, /^waiting for reset \(\d\d:\d\d\)$/);
  assert.deepEqual(item!.flags, []);
  assert.ok(!watchdog.digest(snap).includes('⚠'), watchdog.digest(snap));

  // A message meanwhile waits with it (it would only meet the limit again).
  workers.messageWorker(id, 'Also add a chart.');
  await sleep(500);
  assert.equal(prompts(id).length, 1);

  // A minute (here 300 ms) after the reset: "continue where you stopped", with the message.
  await until('the continue prompt', () => prompts(id).length >= 2, 15_000);
  assert.match(prompts(id)[1], /usage limit has reset \(\d\d:\d\d\): continue where you stopped/);
  assert.match(prompts(id)[1], /Also add a chart\./);
  assert.equal(view(id).waitingForReset, null);
  workers.finish(id, { status: 'done', summary: 'report written', verification: 'read it' });
  assert.equal(view(id).status, 'done');
});

test('at >= 95% of the 5-hour window new worker turns are held until the reset', { timeout: 120_000 }, async () => {
  const resets = Math.floor(Date.now() / 1000) + 10;
  const masterDir = paths.session('master');
  fs.mkdirSync(masterDir, { recursive: true });
  fs.writeFileSync(path.join(masterDir, 'status.json'), JSON.stringify({ rate_limits: { five_hour: { used_percentage: 97, resets_at: resets }, seven_day: { used_percentage: 40, resets_at: resets + 86400 } } }));
  fs.writeFileSync(replyFile, 'Done for now.');
  const { worker_id: id } = workers.spawnWorker({ name: 'held', task: 'Summarise the logs.', folder: path.join(tmp, 'w2') });
  await until('held', () => view(id).waitingForReset === resets);
  assert.equal(view(id).status, 'idle');
  assert.match(String(view(id).waitingLabel), /^waiting for reset \(\d\d:\d\d\)$/);
  await sleep(1000);
  assert.equal(prompts(id).length, 0, 'the brief waits');
  assert.equal(workers.waitingSummary(), `1 worker waiting for the ${resetClock(resets, 'Asia/Kolkata')} reset`);

  // After the reset (status.json still says 97%, but for a window that has ended), the brief goes.
  await until('the brief after the reset', () => prompts(id).length === 1, 15_000);
  assert.match(prompts(id)[0], /^# Brief/);
  assert.ok(!/continue where you stopped/.test(prompts(id)[0]), 'held, not stopped: just the brief');
  assert.equal(workers.waitingSummary(), '');
  await workers.stopWorker(id);
});
