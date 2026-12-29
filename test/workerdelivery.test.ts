import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Item 93 through the real worker loop (server/workers.ts) and a fake `claude` in real tmux:
// (a) a turn that ends on an API error (Claude Code shows "API Error: …", goes idle, fires no Stop hook) is continued
//     automatically after a backoff, a bounded number of times, with the messages that came meanwhile; the watchdog
//     digest says so; after the last retry the worker is reported stalled.
// (b) a message sent while the worker is in its last turn (it already called finish) is not lost: the worker gets it as
//     its next prompt; message_worker says what happened. Its report goes out when that turn ends, not later
//     (COMPACT-STUCK1), and says that the message waits.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-delivery-'));
const promptsFile = path.join(tmp, 'prompts.jsonl');
const modesDir = path.join(tmp, 'modes');
fs.mkdirSync(modesDir);
const fake = path.join(tmp, 'fake-claude.mjs');
// Per session: modes/<state dir name> holds one mode per line, used one per prompt (then "reply"):
//   reply     answer and fire the Stop hook
//   apierror  show Claude Code's API error and go idle, no Stop hook
//   hold      show a spinner until the file <state>/release appears, then answer and fire the Stop hook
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
const stop = (reply) => {
  fs.writeFileSync(path.join(state, 'status.json'), JSON.stringify({ session_id: sid }));
  fs.writeFileSync(path.join(state, 'stop.json'), JSON.stringify({ session_id: sid, last_assistant_message: reply }));
};
process.stdout.write(' Claude Code (fake)\\n\\n');
box();
process.stdin.setRawMode?.(true);
process.stdout.write('\\x1b[?2004h');
let buf = '';
let pasting = false;
let prompt = '';
let busy = false;
function run(text) {
  fs.appendFileSync(${JSON.stringify(promptsFile)}, JSON.stringify({ state: me, text }) + '\\n');
  process.stdout.write('\\n❯ ' + text.split('\\n')[0].slice(0, 80) + '\\n\\n');
  const mode = nextMode();
  if (mode === 'apierror') {
    process.stdout.write('● Bash(npm test)\\n  ⎿  ok\\n  ⎿  API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}\\n\\n');
    box();
    fs.writeFileSync(path.join(state, 'status.json'), JSON.stringify({ session_id: sid }));
    return;
  }
  if (mode === 'hold') {
    busy = true;
    process.stdout.write('✢ Working… (1s)\\n\\n');
    box();
    const t = setInterval(() => {
      const rel = path.join(state, 'release');
      if (!fs.existsSync(rel)) return;
      fs.rmSync(rel);
      clearInterval(t);
      busy = false;
      process.stdout.write('● Done with that.\\n\\n');
      box();
      stop('Done with that.');
    }, 100);
    return;
  }
  process.stdout.write('● Working on it.\\n\\n');
  box();
  stop('Working on it.');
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
    if (cr === -1) return;
    prompt += buf.slice(0, cr);
    buf = buf.slice(cr + 1);
    const text = prompt.replace(/\\r/g, '\\n').trim();
    prompt = '';
    if (!text || busy) continue;
    run(text);
  }
});
`,
  { mode: 0o755 },
);
process.env.UPA_HOME = path.join(tmp, 'home');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
process.env.UPA_CLAUDE_BIN = fake;
process.env.UPA_TMUX_SOCKET = `upa-test-delivery-${process.pid}`;
process.env.UPA_TOOLS = 'none';
process.env.UPA_API_ERROR_GRACE_MS = '200';
process.env.UPA_API_ERROR_BACKOFF_MS = '300';
process.env.UPA_API_ERROR_RETRIES = '2';
delete process.env.UPA_SESSION_USER;
delete process.env.UPA_LAUNCHPAD_URL;

const { store } = await import('../server/store.ts');
store.load();
const { paths } = await import('../server/config.ts');
const workers = await import('../server/workers.ts');
const watchdog = await import('../server/watchdog.ts');
const { tmux } = await import('../server/tmux.ts');

after(async () => {
  for (const w of store.state.workers) await workers.stopWorker(w.id).catch(() => {});
  await tmux(['kill-server']).catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const prompts = (id: string) => (fs.existsSync(promptsFile) ? fs.readFileSync(promptsFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { state: string; text: string }) : []).filter((p) => p.state === `w-${id}`).map((p) => p.text);
async function until(what: string, fn: () => boolean, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(100);
  }
  assert.fail(`timed out: ${what}\nworkers: ${JSON.stringify(workers.workersView().map((w) => [w.name, w.status]))}\ninbox: ${JSON.stringify(store.state.inbox.map((i) => i.from))}`);
}
const view = (id: string) => workers.workerView(workers.getWorker(id));
const inboxAbout = (id: string) => store.state.inbox.filter((i) => i.from.includes(id));
const finishedItems = (id: string) => inboxAbout(id).filter((i) => /finished/.test(i.from));
const modes = (id: string, ...m: string[]) => fs.writeFileSync(path.join(modesDir, `w-${id}`), m.join('\n') + '\n');
const release = (id: string) => fs.writeFileSync(path.join(paths.session(`w-${id}`), 'release'), '');
const done = (id: string, summary = 'all done') => workers.finish(id, { status: 'done', summary, verification: 'checked' });

test('(b) a message sent after finish but before the turn ends is delivered; the report goes out when the turn ends', { timeout: 120_000 }, async () => {
  const { worker_id: id } = workers.spawnWorker({ name: 'late-msg', task: 'Write a report.', folder: path.join(tmp, 'b1') });
  modes(id, 'hold', 'hold');
  await until('the brief turn runs', () => prompts(id).length === 1 && view(id).status === 'working');

  // The worker calls finish in its turn; the master's message comes before the turn has ended.
  done(id, 'first report');
  const r = workers.messageWorker(id, 'Also add a chart.');
  assert.equal(r.delivery, 'next-turn', JSON.stringify(r));
  assert.match(r.note, /next prompt when the turn ends/);
  await sleep(300);
  assert.deepEqual(finishedItems(id), [], 'no report before the turn has ended');

  release(id);
  await until('the message arrives as the next prompt', () => prompts(id).length === 2);
  assert.match(prompts(id)[1], /\[master\] Also add a chart\./);
  assert.match(prompts(id)[1], /The master has that report/);
  assert.equal(finishedItems(id).length, 1, 'the report did not wait for the message');
  assert.match(finishedItems(id)[0].text, /first report[\s\S]*1 message you sent it waits/);
  assert.equal(view(id).status, 'working');

  // It finishes again, its turn ends with nothing pending: exactly one more report.
  done(id, 'second report with chart');
  release(id);
  await until('the second report', () => finishedItems(id).length === 2);
  assert.match(finishedItems(id)[1].text, /second report with chart/);
  assert.doesNotMatch(finishedItems(id)[1].text, /waits/);
  assert.equal(view(id).status, 'done');
  await sleep(500);
  assert.equal(finishedItems(id).length, 2);
  assert.equal(prompts(id).length, 2, 'no reminder after a finished turn');

  // A message after the report: it resumes, and says so.
  const r2 = workers.messageWorker(id, 'One more thing.');
  assert.equal(r2.delivery, 'resumed', JSON.stringify(r2));
  await until('resumed with the message', () => prompts(id).length === 3);
  assert.match(prompts(id)[2], /One more thing\./);
  done(id);
});

test('(b) a finish with nothing pending is reported when its turn ends', { timeout: 60_000 }, async () => {
  const { worker_id: id } = workers.spawnWorker({ name: 'plain', task: 'Write a report.', folder: path.join(tmp, 'b2') });
  modes(id, 'hold');
  await until('the brief turn runs', () => prompts(id).length === 1 && view(id).status === 'working');
  done(id, 'plain report');
  release(id);
  await until('the finished report', () => finishedItems(id).length === 1);
  assert.match(finishedItems(id)[0].text, /plain report/);
  assert.equal(prompts(id).length, 1);
});

test('(a) a turn stuck on an API error is continued after a backoff, with the messages that came meanwhile', { timeout: 120_000 }, async () => {
  const { worker_id: id } = workers.spawnWorker({ name: 'api-err', task: 'Write a report.', folder: path.join(tmp, 'a1') });
  modes(id, 'apierror', 'hold');
  await until('the brief turn runs', () => prompts(id).length === 1);
  const r = workers.messageWorker(id, 'Use the new data.');
  assert.equal(r.delivery, 'next-turn');
  await until('the automatic continue', () => prompts(id).length === 2, 40_000);
  assert.match(prompts(id)[1], /stopped on an API error \(API Error: 500 .*\)/);
  assert.match(prompts(id)[1], /automatic retry 1 of 2/);
  assert.match(prompts(id)[1], /\[master\] Use the new data\./);
  assert.deepEqual(inboxAbout(id), [], 'not reported stalled');
  // The digest: it hit an API error, being retried (⚠).
  let item = (await watchdog.snapshot()).active.find((a) => a.label.includes(id));
  assert.ok(item?.flags.some((f) => /API error .*automatic "continue" 1 of 2/.test(f)), JSON.stringify(item));

  done(id);
  release(id);
  await until('finished', () => finishedItems(id).length === 1);
  assert.equal(view(id).apiError?.retrying, false);
  assert.equal(view(id).apiError?.count, 1);
});

test('(a) the retries are bounded: after them the worker is reported stalled, with the error', { timeout: 120_000 }, async () => {
  const { worker_id: id } = workers.spawnWorker({ name: 'api-dead', task: 'Write a report.', folder: path.join(tmp, 'a2') });
  modes(id, 'apierror', 'apierror', 'apierror', 'apierror');
  await until('stalled', () => view(id).status === 'stalled', 90_000);
  assert.equal(prompts(id).length, 3, 'the brief and 2 automatic continues, no more');
  const st = inboxAbout(id).filter((i) => /stalled/.test(i.from));
  assert.equal(st.length, 1);
  assert.match(st[0].text, /API error .*2 automatic "continue"/);
  const item = (await watchdog.snapshot()).active.find((a) => a.label.includes(id));
  assert.ok(item?.flags.some((f) => /retries didn't help/.test(f)), JSON.stringify(item));
  assert.match(watchdog.digest(await watchdog.snapshot()), /⚠ its turn stopped on an API error/);
  // A message continues it (the master's retry), with a fresh streak.
  modes(id, 'reply');
  assert.equal(workers.messageWorker(id, 'Try again.').delivery, 'resumed');
  await until('the retry prompt', () => prompts(id).length === 4);
});
