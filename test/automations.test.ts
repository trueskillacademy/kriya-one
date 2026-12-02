import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

// Automations (server/automations.ts, server/autotriggers.ts), in process on a temp home and a fake clock, with the
// worker spawner replaced (the runs' workers are records the test finishes through workers.finish): a schedule fires
// once, a missed one runs once or is skipped, a failed run is retried once, a run over its time is stopped, and the
// event triggers (a file landing, a webhook with a bad and a good token, a board card moving, a local page changing
// past a threshold, an email rule over a fake IMAP server, a phrase) start runs; an approval inside a run pauses it.

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-auto-'));
const SHARED = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-auto-shared-'));
process.env.UPA_HOME = HOME;
process.env.UPA_SHARED_DIR = SHARED;
process.env.TZ = 'Asia/Kolkata';
process.env.UPA_INBOUND_TOKEN = 'inbound-test-token-not-real';

// A fake launchpad agent API (the task board) and a test page.
let cards: any[] = [];
let page = '<html><body><h1>Gold</h1><p>Price: <span id="gold" class="px big">2,000.00</span> INR</p></body></html>';
const fake = http.createServer((req, res) => {
  if (req.url?.startsWith('/agent-api/board')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ cards, me: { id: 'u_me', name: 'Me' } }));
  }
  if (req.url === '/page') return res.writeHead(200, { 'content-type': 'text/html' }), res.end(page);
  res.writeHead(404).end();
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
const FAKE = `http://127.0.0.1:${(fake.address() as net.AddressInfo).port}`;
process.env.UPA_LAUNCHPAD_TOKEN = 'lp-test-token-not-real';

const { store } = await import('../server/store.ts');
const { loadTools } = await import('../server/tools.ts');
const auto = await import('../server/automations.ts');
const workers = await import('../server/workers.ts');
const canvas = await import('../server/canvas.ts');
const { callVerb } = await import('../server/verbs.ts');
const { enqueue } = await import('../server/inbox.ts');
const { bus } = await import('../server/bus.ts');
store.load();
loadTools();

const MIN = 60_000;
let NOW = Date.parse('2026-10-30T04:00:00Z'); // Friday 09:30 IST
auto.clock.now = () => NOW;

const spawned: any[] = [];
const stopped: string[] = [];
const messages: { id: string; text: string }[] = [];
const awaiting: string[] = [];
auto.setDeps({
  spawn: (a) => {
    const id = `w${spawned.length}x${Math.random().toString(36).slice(2, 6)}`;
    store.state.workers.push({ id, name: a.name, task: a.task, approach: a.approach ?? '', verification: a.verification ?? '', folder: a.folder!, model: a.model ?? 'sonnet', effort: a.effort ?? 'medium', tools: [], extraDirs: [], status: 'working', progress: [], result: null, pending: [], briefSent: true, nudges: 0, costUsd: 0.25, createdAt: new Date(NOW).toISOString(), finishedAt: null } as any);
    spawned.push({ id, ...a });
    return { worker_id: id };
  },
  stop: async (id) => {
    stopped.push(id);
    const w = store.state.workers.find((x) => x.id === id);
    if (w) w.status = 'stopped';
  },
  message: (id, text) => void messages.push({ id, text }),
  awaitAnswer: (id) => void awaiting.push(id),
  cost: () => 0.25,
});
workers.workerHooks.end.push(auto.onWorkerEnd);
bus.on('event', (e: any) => e.type === 'approval' && auto.onApproval(e.approval));

after(() => fake.close());

beforeEach(async () => {
  for (const a of auto.listAutomations()) await auto.deleteAutomation(a.id);
  store.state.inbox = [];
  spawned.length = stopped.length = messages.length = awaiting.length = 0;
  NOW = Date.parse('2026-10-30T04:00:00Z');
});

const inbox = (from: RegExp) => store.state.inbox.filter((i) => from.test(i.from));
const runsOf = (id: string) => auto.history(id, 100);
const finish = (i: number, status: 'done' | 'failed', summary: string) => workers.finish(spawned[i].id, { status, summary, verification: 'checked' });

test('the seeded example: "every weekday 10:00 IST" fires once, publishes the same canvas item every run, notifies the inbox', async () => {
  const a = auto.createAutomation({ name: 'Stocks vs gold', when: 'Every weekday 10:00 IST', task: 'Compare 10 stock prices with gold; chart them.', model: 'opus', effort: 'high', canvas_title: 'Stocks vs gold' });
  assert.deepEqual(a.trigger, { type: 'schedule', when: 'Every weekday 10:00 IST', cron: '0 10 * * 1-5', timezone: 'Asia/Kolkata' });
  assert.equal(a.nextRunAt, '2026-10-30T04:30:00.000Z');

  await auto.tick((NOW = Date.parse('2026-10-30T04:29:00Z')));
  assert.equal(spawned.length, 0);
  await auto.tick((NOW = Date.parse('2026-10-30T04:30:20Z')));
  await auto.tick((NOW = Date.parse('2026-10-30T04:31:00Z')));
  assert.equal(spawned.length, 1, 'fires exactly once');
  assert.equal(spawned[0].model, 'opus');
  assert.equal(spawned[0].effort, 'high');
  assert.match(spawned[0].task, /Compare 10 stock prices/);
  assert.match(spawned[0].task, /automation_approval/);
  // The next one: Monday (the weekend is skipped).
  assert.equal(auto.getAutomation(a.id).nextRunAt, '2026-11-02T04:30:00.000Z');

  // The worker writes its page and finishes: the run publishes v1, the inbox gets 3 lines, the master no worker note.
  fs.writeFileSync(path.join(spawned[0].folder, 'output', 'index.html'), '<h1>Stocks vs gold</h1><svg></svg>');
  finish(0, 'done', 'Gold +0.4% today\nTCS, Infosys beat gold\n3 of 10 below gold\nfourth line dropped');
  const runs = runsOf(a.id);
  assert.equal(runs[0].status, 'done');
  assert.equal(runs[0].costUsd, 0.25);
  assert.equal(runs[0].canvas?.version, 1);
  const done = inbox(/^automation Stocks vs gold · done$/);
  assert.equal(done.length, 1);
  assert.match(done[0].text, /^Gold \+0.4% today\nTCS, Infosys beat gold\n3 of 10 below gold\n/);
  assert.doesNotMatch(done[0].text, /fourth line/);
  assert.equal(inbox(/^worker /).length, 0);

  // Run it by hand: a new version of the SAME item.
  const r2 = await auto.runNow('Stocks vs gold');
  assert.equal(r2.status, 'running');
  fs.writeFileSync(path.join(spawned[1].folder, 'output', 'index.html'), '<h1>v2</h1>');
  finish(1, 'done', 'second run');
  const item = canvas.getItem(auto.getAutomation(a.id).canvasItemId!);
  assert.equal(item.versions.length, 2);
  assert.equal(item.title, 'Stocks vs gold');
  assert.equal(store.state.canvas.items.filter((i) => i.title === 'Stocks vs gold').length, 1);
});

test('missed runs: run once at start or skip, per automation; then back on schedule', async () => {
  const once = auto.createAutomation({ name: 'Once', when: 'every day at 10:00', task: 't' });
  const skip = auto.createAutomation({ name: 'Skip', when: 'every day at 10:00', task: 't', missed: 'skip' });
  // The machine was off from 09:30 IST until 14:00 IST, then the server starts again (a fresh load from disk).
  auto.reload();
  await auto.tick((NOW = Date.parse('2026-10-30T08:30:00Z')));
  const a = runsOf(once.id);
  assert.equal(a.length, 1);
  assert.equal(a[0].source, 'missed');
  assert.equal(a[0].scheduledFor, '2026-10-30T04:30:00.000Z');
  const b = runsOf(skip.id);
  assert.equal(b.length, 1);
  assert.equal(b[0].status, 'skipped');
  assert.match(String(b[0].error), /machine was off/);
  assert.equal(spawned.length, 1);
  assert.equal(auto.getAutomation(once.id).nextRunAt, '2026-10-31T04:30:00.000Z');
  assert.equal(auto.getAutomation(skip.id).nextRunAt, '2026-10-31T04:30:00.000Z');
  // A tick shortly after the time (not off): a normal run.
  finish(0, 'done', 'ok');
  await auto.tick((NOW = Date.parse('2026-10-31T04:31:00Z')));
  assert.equal(runsOf(skip.id)[0].source, 'schedule');
});

test('a failed run is retried once; a second failure is reported as failed', async () => {
  const a = auto.createAutomation({ name: 'Flaky', when: 'every day at 10:00', task: 't' });
  await auto.runNow(a.id);
  finish(0, 'failed', 'site down');
  assert.equal(spawned.length, 2, 'a second worker');
  assert.match(spawned[1].task, /attempt 2/);
  let r = runsOf(a.id)[0];
  assert.equal(r.status, 'running');
  assert.equal(r.attempt, 2);
  assert.equal(inbox(/^automation /).length, 0, 'nothing reported between the attempts');
  finish(1, 'failed', 'still down');
  r = runsOf(a.id)[0];
  assert.equal(r.status, 'failed');
  assert.equal(r.costUsd, 0.5);
  assert.equal(inbox(/^automation Flaky · failed$/).length, 1);

  // retry: false reports the first failure.
  // An edit that sends the name it already has (the launchpad's form does) is fine; another's name is not.
  auto.updateAutomation(a.id, { name: 'Flaky', retry: false });
  auto.createAutomation({ name: 'Other', task: 't' });
  assert.throws(() => auto.updateAutomation(a.id, { name: 'other' }), /already an automation called/);
  await auto.runNow(a.id);
  finish(2, 'failed', 'nope');
  assert.equal(spawned.length, 3);
  assert.equal(inbox(/^automation Flaky · failed$/).length, 2);
});

test('max runtime: a run over its time is stopped, retried once, then reported', async () => {
  const a = auto.createAutomation({ name: 'Slow', task: 't', max_runtime_min: 10 });
  await auto.runNow(a.id);
  await auto.tick((NOW += 9 * MIN));
  assert.equal(stopped.length, 0);
  await auto.tick((NOW += 2 * MIN));
  assert.deepEqual(stopped, [spawned[0].id]);
  assert.equal(spawned.length, 2, 'retried');
  await auto.tick((NOW += 11 * MIN));
  assert.equal(runsOf(a.id)[0].status, 'timeout');
  assert.match(inbox(/^automation Slow · failed$/)[0].text, /Stopped after 10 min/);
});

test('file trigger: a PDF landing in /shared/Inbox fires once, after its size held still', async () => {
  fs.mkdirSync(path.join(SHARED, 'Inbox'), { recursive: true });
  fs.writeFileSync(path.join(SHARED, 'Inbox', 'old.pdf'), 'x');
  const a = auto.createAutomation({ name: 'Invoices', trigger: { type: 'file', folder: '/Inbox'.replace('/', `${SHARED}/`), glob: '*.pdf' }, task: 'File the invoice.' });
  await auto.tick((NOW += MIN)); // takes stock: old.pdf doesn't fire
  fs.writeFileSync(path.join(SHARED, 'Inbox', 'inv-7.pdf'), 'pdf');
  fs.writeFileSync(path.join(SHARED, 'Inbox', 'notes.txt'), 'no');
  await auto.tick((NOW += MIN));
  assert.equal(spawned.length, 0, 'seen once: waits for its size to hold');
  await auto.tick((NOW += MIN));
  assert.equal(spawned.length, 1);
  assert.match(spawned[0].task, /inv-7\.pdf/);
  assert.equal(runsOf(a.id)[0].source, 'file');
  finish(0, 'done', 'filed');
  await auto.tick((NOW += MIN));
  assert.equal(spawned.length, 1, 'not again');
  assert.throws(() => auto.createAutomation({ name: 'Bad', trigger: { type: 'file', folder: '/etc' }, task: 't' }), /shared folder/);
});

test('webhook: the agent-side check refuses a bad token and runs with the payload on the right one', async () => {
  const a = auto.createAutomation({ name: 'Hook', trigger: { type: 'webhook' }, task: 'Handle the order.' });
  assert.match(String(a.webhook?.tokenHint), /^…/);
  assert.equal(JSON.stringify(a).includes(auto.webhookToken(a.id)), false, 'the view never holds the token');
  assert.throws(() => auto.webhook(a.id, 'not-the-token', { order: 1 }), (e: any) => e.status === 401);
  assert.equal(spawned.length, 0);
  auto.webhook(a.id, auto.webhookToken(a.id), { order: 42 });
  assert.equal(spawned.length, 1);
  assert.match(spawned[0].task, /"order": 42/);
  assert.equal(auto.listAutomations()[0].name, 'Hook');
});

test('page trigger: a local page watched by selector fires past the 1% threshold ("tell me if gold moves more than 1%")', async () => {
  const a = auto.createAutomation({ name: 'Gold watch', trigger: { type: 'page', url: `${FAKE}/page`, selector: 'span#gold.px', threshold_pct: 1, interval_min: 5 }, task: null, notify: 'phone' });
  await auto.tick((NOW += MIN)); // baseline 2000
  page = page.replace('2,000.00', '2,010.00'); // +0.5%
  await auto.tick((NOW += 2 * MIN));
  await auto.tick((NOW += 5 * MIN));
  assert.equal(runsOf(a.id).length, 0);
  page = page.replace('2,010.00', '2,030.50'); // +1.5% from the baseline
  await auto.tick((NOW += 5 * MIN));
  const runs = runsOf(a.id);
  assert.equal(runs.length, 1);
  const note = inbox(/^automation Gold watch · done$/)[0].text;
  assert.match(note, /2000 → 2030.5 \(\+1.53%\)/);
  assert.match(note, /phone/);
  // A text watch (no threshold) fires on any change of the element's text.
  const t = auto.createAutomation({ name: 'Heading', trigger: { type: 'page', url: `${FAKE}/page`, selector: 'h1', interval_min: 1 }, task: null });
  await auto.tick((NOW += 5 * MIN));
  page = page.replace('<h1>Gold</h1>', '<h1>Gold &amp; silver</h1>');
  await auto.tick((NOW += 5 * MIN));
  assert.match(runsOf(t.id)[0].summary, /"Gold" → "Gold & silver"/);
});

test('an approval inside a run pauses it (not counted against its runtime) and the decision goes to the run', async () => {
  const a = auto.createAutomation({ name: 'Mailer', task: 'Email the report.', max_runtime_min: 10 });
  await auto.runNow(a.id);
  const wid = spawned[0].id;
  // The master can't call it; the run's worker can.
  await assert.rejects(callVerb('automation_approval', { title: 'x' }, { session: 'master', role: 'master', workerId: null }, 'mcp'), /isn't available/);
  const res: any = await callVerb('automation_approval', { title: 'Email the report to the team', details: 'to: team@example.test' }, { session: `w-${wid}`, role: 'worker', workerId: wid }, 'mcp');
  assert.match(res.approval_id, /^a/);
  assert.deepEqual(awaiting, [wid]);
  assert.equal(runsOf(a.id)[0].status, 'awaiting-approval');
  assert.match(inbox(/^automation Mailer · waiting for approval$/)[0].text, /paused/);
  // An hour waiting for the user: no timeout.
  await auto.tick((NOW += 60 * MIN));
  assert.equal(stopped.length, 0);
  canvas.decide(res.approval_id, 'approve', null);
  assert.equal(messages.length, 1);
  assert.match(messages[0].text, /APPROVED/);
  assert.equal(runsOf(a.id)[0].status, 'running');
  await auto.tick((NOW += 5 * MIN));
  assert.equal(stopped.length, 0, 'the wait did not count');
  finish(0, 'done', 'sent');
  assert.equal(runsOf(a.id)[0].status, 'done');
  // Outside a run it is refused.
  await assert.rejects(callVerb('automation_approval', { title: 'x' }, { session: 'w-other', role: 'worker', workerId: 'wnone' }, 'mcp'), /only for a worker running an automation/);
});

test('a spoken phrase, a clicker button and the verbs', async () => {
  const a: any = await callVerb('automation_create', { name: 'Stocks update', task: 'Update the stocks chart.', phrases: ['stocks update'], button: 'a' }, { session: 'master', role: 'master', workerId: null }, 'mcp');
  enqueue('you (spoken)', 'Stocks update!');
  await new Promise((r) => setImmediate(r));
  // (startAutomations hooks the inbox in the server; here the hook is called directly.)
  await auto.onUserMessage(store.state.inbox.at(-1)!);
  assert.equal(spawned.length, 1);
  assert.equal(runsOf(a.id)[0].source, 'phrase');
  // The master reacting to the same words a moment later: the same run.
  const again: any = await callVerb('automation_run_now', { id: 'stocks update' }, { session: 'master', role: 'master', workerId: null }, 'mcp');
  assert.equal(again.note, 'it was started a moment ago');
  finish(0, 'done', 'ok');
  assert.equal(auto.runButton('a').status, 'running');
  assert.throws(() => auto.runButton('b'), /no automation on clicker button B/);
  const list: any = await callVerb('automation_list', {}, { session: 'master', role: 'master', workerId: null }, 'mcp');
  assert.equal(list.automations[0].task, 'Update the stocks chart.');
  await callVerb('automation_pause', { id: a.id }, { session: 'master', role: 'master', workerId: null }, 'mcp');
  assert.equal(auto.getAutomation(a.id).paused, true);
  const h: any = await callVerb('automation_history', { id: a.id }, { session: 'master', role: 'master', workerId: null }, 'mcp');
  assert.equal(h.runs.length, 2);
  await assert.rejects(callVerb('automation_create', { name: 'Cal', trigger: { type: 'calendar' }, task: 't' }, { session: 'master', role: 'master', workerId: null }, 'mcp'), /no calendar source/);
  await assert.rejects(callVerb('automation_create', { name: 'Mail', trigger: { type: 'email', from: 'bank' }, task: 't' }, { session: 'master', role: 'master', workerId: null }, 'mcp'), /opt-in/);
  await callVerb('automation_delete', { id: a.id }, { session: 'master', role: 'master', workerId: null }, 'mcp');
  assert.equal(auto.listAutomations().length, 0);
});

test('a condition on the payload, and a scheduled web job (a playbook with inputs)', async () => {
  const a = auto.createAutomation({ name: 'Big orders', trigger: { type: 'webhook' }, condition: { path: 'amount', op: 'gte', value: 1000 }, task: 'Thank the customer.' });
  assert.equal(auto.webhook(a.id, auto.webhookToken(a.id), { amount: 10 }).status, 'condition');
  assert.equal(auto.webhook(a.id, auto.webhookToken(a.id), { amount: 5000 }).status, 'running');
  const w = auto.createAutomation({ name: '26AS', when: 'every month on the 1st at 08:00', playbook_id: 'pb_0123456789', playbook_inputs: { 'assessment year': '2026-27' } });
  await auto.runNow(w.id);
  assert.match(spawned.at(-1).task, /playbook_get\("pb_0123456789"\)/);
  assert.match(spawned.at(-1).task, /assessment year: 2026-27/);
});

test('email rule (opt-in) over a fake IMAP server: only new matching mail fires', async () => {
  const mails = [{ uid: 5, from: 'bank@example.test', subject: 'Statement' }];
  const imap = net.createServer((s) => {
    s.write('* OK fake IMAP ready\r\n');
    let buf = '';
    s.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const [tag, cmd, ...rest] = line.split(' ');
        const arg = rest.join(' ');
        if (cmd === 'LOGIN') s.write(arg === '"user@example.test" "app-password-fake"' ? `${tag} OK logged in\r\n` : `${tag} NO bad login\r\n`);
        else if (cmd === 'EXAMINE') s.write(`* ${mails.length} EXISTS\r\n* OK [UIDNEXT ${Math.max(...mails.map((m) => m.uid)) + 1}] next\r\n${tag} OK [READ-ONLY] done\r\n`);
        else if (cmd === 'UID' && rest[0] === 'SEARCH') {
          const from = Number(rest[2].split(':')[0]);
          const want = arg.match(/FROM "([^"]+)"/)?.[1];
          const hits = mails.filter((m) => m.uid >= from && (!want || m.from.includes(want))).map((m) => m.uid);
          s.write(`* SEARCH ${hits.join(' ')}\r\n${tag} OK search done\r\n`);
        } else if (cmd === 'UID' && rest[0] === 'FETCH') {
          const m = mails.find((x) => x.uid === Number(rest[1]))!;
          const head = `From: ${m.from}\r\nSubject: ${m.subject}\r\n\r\n`;
          s.write(`* 1 FETCH (UID ${m.uid} BODY[HEADER.FIELDS (FROM SUBJECT DATE)] {${head.length}}\r\n${head})\r\n${tag} OK fetched\r\n`);
        } else if (cmd === 'LOGOUT') s.end(`* BYE\r\n${tag} OK bye\r\n`);
        else s.write(`${tag} BAD unknown\r\n`);
      }
    });
  });
  await new Promise<void>((r) => imap.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { UPA_IMAP_HOST: '127.0.0.1', UPA_IMAP_PORT: String((imap.address() as net.AddressInfo).port), UPA_IMAP_TLS: '0', UPA_IMAP_USER: 'user@example.test', UPA_IMAP_PASSWORD: 'app-password-fake' });
  try {
    const a = auto.createAutomation({ name: 'Bank mail', trigger: { type: 'email', from: 'bank', opt_in: true, interval_min: 1 }, task: null });
    await auto.tick((NOW += 2 * MIN)); // takes stock: uid 5 is old
    mails.push({ uid: 6, from: 'shop@example.test', subject: 'Sale' }, { uid: 7, from: 'bank@example.test', subject: 'OTP changed' });
    await auto.tick((NOW += 2 * MIN));
    const runs = runsOf(a.id);
    assert.equal(runs.length, 1);
    assert.match(runs[0].summary, /bank@example.test: OTP changed/);
    await auto.tick((NOW += 2 * MIN));
    assert.equal(runsOf(a.id).length, 1);
    // A wrong password: the error is kept on the trigger, without the password.
    process.env.UPA_IMAP_PASSWORD = 'wrong';
    await auto.tick((NOW += 2 * MIN));
    const err = JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'automations.json'), 'utf8')).automations[0].triggerState.error;
    assert.match(err, /IMAP login failed/);
    assert.doesNotMatch(err, /wrong/);
  } finally {
    imap.close();
    for (const k of ['UPA_IMAP_HOST', 'UPA_IMAP_PORT', 'UPA_IMAP_TLS', 'UPA_IMAP_USER', 'UPA_IMAP_PASSWORD']) delete process.env[k];
  }
});
