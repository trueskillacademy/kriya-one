import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, test } from 'node:test';
import type { TurnEnd } from '../server/inbox.ts';
import type { InboxItem } from '../server/store.ts';

// SENDNOW1: a message the user sends while Kriya works goes into the running turn. The real master loop (server/master.ts) and
// the real session on a fake Claude Code in real tmux, which the test moves on by hand (fixtures/fake-claude-steps.mjs).

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-sendnow-'));
const fake = path.join(tmp, 'fake');
fs.mkdirSync(fake);
const bin = path.join(tmp, 'claude.mjs');
fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'fake-claude-steps.mjs'), bin);
fs.chmodSync(bin, 0o755);
Object.assign(process.env, { UPA_HOME: path.join(tmp, 'home'), CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), UPA_CLAUDE_BIN: bin, UPA_TMUX_SOCKET: `upa-test-sendnow-${process.pid}`, UPA_WATCHDOG_MIN: '0', UPA_TTS_URL: 'http://127.0.0.1:9' });
for (const k of ['UPA_NO_AGENTS', 'UPA_SESSION_USER', 'UPA_LAUNCHPAD_URL']) delete process.env[k];

const { store } = await import('../server/store.ts');
store.load();
(await import('../server/tools.ts')).loadTools();
const { enqueue, origin, turnEvents } = await import('../server/inbox.ts');
const { withFiles } = await import('../server/files.ts');
const sendnow = await import('../server/sendnow.ts');
const master = await import('../server/master.ts');
const { tmux } = await import('../server/tmux.ts');

after(async () => {
  await master.masterSession.kill().catch(() => {});
  await tmux(['kill-server']).catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
});

const ends: TurnEnd[] = [];
turnEvents.on('end', (e: TurnEnd) => ends.push({ ...e, items: [...e.items] }));
const lines = (f: string) => (fs.existsSync(path.join(fake, f)) ? fs.readFileSync(path.join(fake, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).text as string) : []);
/** The program has it in its queue. */
const queued = (n: number) => until(`${n} in the queue`, () => lines('queued.jsonl').length >= was.queued + n);
const go = (f: string) => fs.writeFileSync(path.join(fake, f), '');
const chat = () => store.chatMessages(100);
async function until(what: string, fn: () => unknown, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 30))) if (fn()) return;
  assert.fail(`timed out: ${what}\n${JSON.stringify({ chat: chat().map((m) => [m.role, m.text, m.meta?.sent]), inbox: store.state.inbox, prompts: lines('prompts.jsonl'), read: lines('read.jsonl') }, null, 1)}`);
}
/** As POST /api/chat does it. */
function send(text: string, o: { from?: string; files?: string[]; waits?: boolean; at?: string } = {}): { item: InboxItem; sent: () => unknown } {
  const m = store.postChat('user', text);
  const item = origin.run(o.at ?? 'panel:a', () => enqueue(o.from ?? 'you', withFiles(text, (o.files ?? []).map((p) => ({ path: p, name: path.basename(p) }))), { chat: m.id, waits: o.waits }));
  return { item, sent: () => chat().find((x) => x.id === m.id)?.meta?.sent };
}
let began = false;
/** A turn that runs, and takes messages. */
async function working(text: string) {
  const n = lines('prompts.jsonl').length;
  const r = send(text);
  if (!began) (began = true), master.startMaster();
  await until(`the turn of “${text}”`, () => lines('prompts.jsonl').length === n + 1 && master.masterSession.takes);
  await new Promise((f) => setTimeout(f, 1700)); // the session looks once more whether the prompt went in, then reads the transcript
  return r;
}
const idle = () => until('idle, nothing waiting', () => !master.masterSession.isBusy && !store.state.inbox.length && !store.state.inTurn?.length);
const replies = () => chat().filter((m) => m.role === 'assistant').map((m) => m.text);
let was = { ends: 0, prompts: 0, read: 0, replies: 0, queued: 0 };
afterEach(async () => {
  await idle();
  was = { ends: ends.length, prompts: lines('prompts.jsonl').length, read: lines('read.jsonl').length, replies: replies().length, queued: lines('queued.jsonl').length };
});
const now = () => ({ ends: ends.slice(was.ends), prompts: lines('prompts.jsonl').slice(was.prompts), read: lines('read.jsonl').slice(was.read), replies: replies().slice(was.replies) });

test('a second message reaches the running turn: one reply covers both, and the message says where it is', async () => {
  const a = await working('write the letter');
  const b = send('it is for Asha');
  assert.equal(store.state.inbox.length, 0, 'not waiting');
  assert.equal(b.sent(), 'soon');
  assert.ok(sendnow.wentIn(b.item));
  await queued(1);
  go('step');
  await until('read', () => b.sent() === 'in');
  go('end');
  await idle();
  assert.deepEqual(now().replies, ['answered: write the letter + it is for Asha']);
  assert.equal(now().prompts.length, 1);
  assert.deepEqual(now().ends.map((e) => e.items.map((i) => i.id)), [[a.item.id, b.item.id]], 'the reply belongs to both');
  assert.equal(b.sent(), undefined, 'answered: nothing to show');
  assert.match(now().read[0]!, new RegExp(`^\\[you · \\d\\d:\\d\\d · #${b.item.id}, sent while you work`), 'who sent it, and how');
});

test('three quick messages arrive in order and once each; line breaks and files survive', async () => {
  await working('plan the trip');
  const list = 'take along:\n- a tent\n- two lamps\n\n  indented';
  for (const [t, files] of [['one', []], [list, ['/home/x/map one.png']], ['one', []]] as const) send(t, { files: [...files] });
  await queued(3);
  go('step');
  await until('all read', () => now().read.length === 3);
  go('end');
  await idle();
  const got = now().read.map((t) => t.slice(t.indexOf('\n') + 1));
  assert.deepEqual(got, ['one', `${list}\n\nAttached files:\n- /home/x/map one.png`, 'one']);
  assert.equal(now().prompts.length, 1);
  assert.equal(now().replies.length, 1);
});

test('too late for the turn: the first reply is there, and the message runs as the next turn and is answered', async () => {
  const a = await working('first thing');
  const b = send('second thing');
  const c = send('third thing');
  await queued(2);
  go('end');
  await until('the next turn', () => now().prompts.length === 2);
  await until('its first reply', () => now().replies.length === 1);
  assert.deepEqual(now().replies, ['answered: first thing']);
  await until('taken in', () => b.sent() === 'in');
  go('step');
  await until('the third, read in the second’s turn', () => c.sent() === 'in');
  go('end');
  await idle();
  assert.deepEqual(now().replies, ['answered: first thing', 'answered: second thing + third thing']);
  assert.deepEqual(now().ends.map((e) => [e.items.map((i) => i.id), e.text]), [[[a.item.id], 'answered: first thing'], [[b.item.id, c.item.id], 'answered: second thing + third thing']]);
});

test('too late, and answered in no time: each message has its reply, and the work is over', async () => {
  await working('a first job');
  send('answer at once: one');
  send('answer at once: two');
  await queued(2);
  go('end');
  await until('all three replies', () => now().replies.length === 3, 15_000);
  await idle();
  assert.deepEqual(now().replies, ['answered: a first job', 'answered: answer at once: one', 'answered: answer at once: two']);
  assert.equal(now().prompts.length, 3);
});

test('spoken: the reply has its spoken line, for the one who asked', async () => {
  await working('tidy the notes');
  send('and read me the first', { from: 'you (spoken)', at: 'panel:phone' });
  await queued(1);
  go('step');
  await until('read', () => now().read.length === 1);
  go('end');
  await idle();
  const m = chat().findLast((x) => x.role === 'assistant')!;
  assert.match(String(m.meta!.say), /^spoken tidy the notes/);
  assert.deepEqual(m.meta!.origin, ['panel:a', 'panel:phone']);
});

test('a voice session: what is said during the turn is worked on at once, and every spoken turn ends with the one reply', async () => {
  const { VoiceSession } = await import('../server/voicesession.ts');
  const got: any[] = [];
  const ws: any = Object.assign(new EventEmitter(), { isOpen: true, close() {}, send: (m: unknown) => void (typeof m === 'string' ? got.push(JSON.parse(m)) : m && !Buffer.isBuffer(m) && got.push(m)) });
  new VoiceSession(ws, { kind: 'cookie' });
  const of = (type: string) => got.filter((e) => e.type === type);
  const tell = (text: string) => ws.emit('text', JSON.stringify({ type: 'text', text }));
  tell('tidy the notes aloud');
  if (!began) (began = true), master.startMaster();
  await until('the turn', () => now().prompts.length === 1 && master.masterSession.takes);
  await new Promise((f) => setTimeout(f, 1700));
  tell('and the letters');
  await queued(1);
  go('step');
  await until('read', () => now().read.length === 1);
  go('end');
  await idle();
  await until('both are done', () => of('done').length === 2);
  const turns = of('transcript').map((e) => e.turn);
  assert.equal(new Set(turns).size, 2);
  assert.deepEqual(of('done').map((e) => e.turn).sort(), [...turns].sort());
  assert.equal(of('reply').length, 1);
  assert.equal(of('thinking').findLast((e) => e.turn === turns[1]).state, 'working');
  ws.emit('close');
});

test('worker news, the watchdog, approvals, canvas notes and what is not surely the user’s wait for the next turn', async () => {
  await working('a long job');
  for (const from of ['worker "seo" (w1) finished: done', 'watchdog', 'approval', 'approval (spoken)', 'canvas c1 "Post" v1', 'automation x · done']) enqueue(from, `from ${from}`);
  const page = send('from a page', { waits: true, at: 'page' });
  const own = send('my own words');
  assert.equal(store.state.inbox.length, 7);
  assert.deepEqual([page.sent(), own.sent()], ['waits', 'soon'], 'the user’s own goes past them');
  await queued(1);
  go('step');
  await until('read', () => own.sent() === 'in');
  assert.equal(now().read.length, 1);
  go('end');
  await until('their turn', () => now().prompts.length === 2);
  assert.match(now().prompts[1]!, /worker "seo"[\s\S]*watchdog[\s\S]*approval[\s\S]*canvas c1[\s\S]*automation x[\s\S]*from a page/);
  go('end');
});

test('a file that waits stays in front of what the same person writes after it', async () => {
  await working('a job');
  const file = send('(a file)', { from: 'you (telegram)', waits: true, at: 'telegram:1' });
  const text = send('sum it up', { from: 'you (telegram)', at: 'telegram:1' });
  assert.deepEqual([file.sent(), text.sent()], ['waits', 'waits']);
  go('end');
  await until('both', () => now().prompts.length === 2);
  assert.match(now().prompts[1]!, /\(a file\)[\s\S]*sum it up/);
  go('end');
});

test('Stop still stops everything: what was handed over and not read does not run, and says so', async () => {
  await working('a wrong job');
  const b = send('more of it');
  await queued(1);
  await master.interruptMaster();
  await idle();
  assert.equal(b.sent(), 'stopped');
  assert.deepEqual(now().ends.map((e) => e.reason), ['cancelled']);
  await working('a new job'); // what was queued must not come along with it
  assert.equal(now().prompts.length, 2);
  assert.doesNotMatch(now().prompts[1]!, /more of it/);
  assert.match(now().prompts[1]!, /a new job/);
  go('end');
});

test('Stop in the same moment as the message: it does not run after Stop', async () => {
  for (const wait of [0, 60, 150]) {
    await working(`job ${wait}`);
    const b = send(`late words ${wait}`);
    await new Promise((r) => setTimeout(r, wait));
    await master.interruptMaster();
    await idle();
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(b.sent(), 'stopped', `after ${wait} ms`);
    assert.equal(now().replies.filter((t) => /late words/.test(t)).length, 0);
    await working(`next ${wait}`);
    assert.doesNotMatch(now().prompts.at(-1)!, /late words/);
    go('end');
    await idle();
  }
});

test('the turn fails before it read the message: it comes with the next turn, once', async () => {
  process.env.UPA_API_ERROR_GRACE_MS = '500';
  await working('a job that fails');
  const b = send('still wanted');
  await queued(1);
  const back: InboxItem[] = [];
  turnEvents.once('back', (i: InboxItem[]) => back.push(...i));
  go('fail');
  await until('it is asked again', () => now().prompts.some((p) => /still wanted/.test(p)));
  await until('it can end', () => master.masterSession.takes);
  await new Promise((r) => setTimeout(r, 1700));
  go('end');
  await idle();
  assert.equal(now().prompts.filter((p) => /still wanted/.test(p)).length, 1);
  assert.match(now().replies.at(-1)!, /still wanted/);
  assert.ok(!back.length || back[0]!.id === b.item.id);
});

test('compacting: a message waits, and comes after it', async () => {
  const n = now().prompts.length;
  await master.requestHousekeeping('compact');
  await until('it compacts', () => now().prompts.length === n + 1);
  const b = send('after the compaction');
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(b.sent(), 'waits');
  assert.equal(now().read.length, 0);
  go('end');
  await until('its turn', () => now().prompts.length === n + 2);
  assert.match(now().prompts.at(-1)!, /after the compaction/);
  go('end');
});

test('a turn that is starting: the message goes in as soon as it has begun', async () => {
  await new Promise((r) => setTimeout(r, 4000)); // the program is up again, and the loop at rest
  await master.masterSession.kill();
  go('slow');
  const n = now().prompts.length;
  const a = send('begin');
  const b = send('and this');
  assert.equal(a.sent(), undefined);
  assert.equal(b.sent(), 'soon');
  assert.equal(store.state.inbox.length, 1, 'kept in the inbox until then');
  fs.rmSync(path.join(fake, 'slow'));
  await until('begun', () => now().prompts.length === n + 1);
  await until('handed over', () => !store.state.inbox.length);
  await queued(1);
  go('step');
  await until('read', () => b.sent() === 'in');
  go('end');
  await idle();
  assert.equal(now().replies.at(-1), 'answered: begin + and this');
});

test('an engine that takes nothing during a turn: the message waits, and says so', () => {
  const items: InboxItem[] = [];
  let can = false;
  // Never opened (Codex, Antigravity): waits.
  const a = store.postChat('user', 'x');
  const item: InboxItem = { id: 'i-x', ts: new Date().toISOString(), from: 'you', text: 'x', chat: a.id };
  sendnow.closeTurn();
  store.update((s) => s.inbox.push(item));
  sendnow.arrived(item);
  assert.equal(chat().find((m) => m.id === a.id)!.meta!.sent, 'waits');
  assert.equal(sendnow.wentIn(item), false);
  // Opened, and not yet taking: kept, then handed over once.
  const given: string[] = [];
  sendnow.openTurn({ items, takes: () => can, hand: (_t, id) => void given.push(id) });
  assert.deepEqual([given, store.state.inbox.length], [[], 1]);
  can = true;
  sendnow.pull();
  sendnow.pull();
  assert.deepEqual([given, store.state.inbox.length, items.length], [['i-x'], 0, 1]);
  sendnow.closeTurn();
  store.update((s) => (s.inTurn = []));
});
