import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Browser hand-offs (server/browserhandoff.ts): a start notifies (a phone update of kind "handoff" with its link, a bus
// event, a chat line), "Done, hand back" puts "[browser handoff done · <session>]" in the asking session's inbox and
// clears the notification; reminders re-notify, the timeout gives up; a second ask in the same session re-notifies the
// same hand-off; the panel's routes list and close them.

const HOME = tmpDir('upa-bh-');
process.env.UPA_HOME = HOME;
delete process.env.UPA_LAUNCHPAD_URL;

let bh: typeof import('../server/browserhandoff.ts');
let store: typeof import('../server/store.ts').store;
let updates: typeof import('../server/updates.ts');
let bus: typeof import('../server/bus.ts').bus;
let inbox: typeof import('../server/inbox.ts');
const events: any[] = [];
const master = { session: 'master', role: 'master' as const, workerId: null };

before(async () => {
  bh = await import('../server/browserhandoff.ts');
  store = (await import('../server/store.ts')).store;
  updates = await import('../server/updates.ts');
  bus = (await import('../server/bus.ts')).bus;
  inbox = await import('../server/inbox.ts');
  store.load();
  bus.on('event', (e) => e.type === 'browser-handoff' && events.push(e.handoff));
});

beforeEach(() => {
  bh._reset();
  fs.rmSync(path.join(HOME, 'state', 'browser-handoffs.json'), { force: true });
  updates.clearUpdates('all');
  inbox.drain();
  events.length = 0;
});

after(() => {
  bh._reset();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('start notifies the phone, the panels and the chat; done hands back to the inbox and clears the phone', async () => {
  const r = bh.start({ session: 'main', reason: 'solve the CAPTCHA on the login page', item_id: undefined }, master);
  assert.equal(r.ok, true);
  assert.match(r.id, /^bh[a-z0-9]{6}$/);
  assert.match(r.text, /End your turn now; "\[browser handoff done · main\]" arrives in your inbox/);

  const u = updates.pendingUpdates().find((x) => x.kind === 'handoff')!;
  assert.ok(u, 'a phone update');
  assert.equal(u.text, 'I need you in the browser: solve the CAPTCHA on the login page');
  assert.deepEqual(u.handoff, { id: r.id, session: 'main', reason: 'solve the CAPTCHA on the login page', link: `/?handoff=${r.id}`, agent: null });
  assert.equal(events.at(-1).status, 'waiting');
  assert.equal(events.at(-1).link, `/?handoff=${r.id}`);
  assert.ok(store.chatMessages().some((m) => m.text === 'The browser needs you: solve the CAPTCHA on the login page'));

  const d = await bh.done(r.id, 'Panel user', 'typed the letters');
  assert.equal(d.handoff.status, 'done');
  const items = inbox.drain();
  assert.equal(items.length, 1);
  assert.equal(items[0]!.from, 'browser handoff done · main');
  assert.match(items[0]!.text, /handed the browser back after: solve the CAPTCHA on the login page\. They said: “typed the letters”/);
  assert.match(inbox.formatInbox(items), /^\[browser handoff done · main · \d\d:\d\d\]\n/);
  assert.equal(updates.pendingUpdates().filter((x) => x.kind === 'handoff').length, 0, 'the phone notification is cleared');
  assert.equal(events.at(-1).status, 'done');
  // Twice: no second inbox item.
  assert.equal((await bh.done(r.id, 'Panel user')).already, true);
  assert.equal(inbox.drain().length, 0);
});

test('asking again in the same session re-notifies the open hand-off instead of opening a second one', () => {
  const a = bh.start({ session: 'w1', reason: 'approve the sign-in' }, master);
  const b = bh.start({ session: 'w1', reason: 'approve the sign-in on your phone' }, master);
  assert.equal(b.id, a.id);
  assert.equal(bh.handoffs('waiting').length, 1);
  assert.equal(updates.pendingUpdates().filter((x) => x.kind === 'handoff').length, 1, 'the old notification is replaced');
});

test('reminders re-notify; the timeout gives up and tells the inbox', async () => {
  const r = bh.start({ session: 'main', reason: 'enter the code', remind_min: 0.005, timeout_min: 0.02 }, master); // 0.3 s, 1.2 s
  await sleep(450);
  const w = bh.handoffs('waiting')[0]!;
  assert.ok(w.reminders >= 1, 'reminded');
  const u = updates.pendingUpdates().filter((x) => x.kind === 'handoff');
  assert.equal(u.length, 1);
  assert.match(u[0]!.text, /^Still waiting: I need you in the browser: enter the code/);
  await sleep(1000);
  assert.equal(bh.handoffs('timeout')[0]?.id, r.id);
  const items = inbox.drain();
  assert.equal(items.at(-1)!.from, 'browser handoff timed out · main');
  assert.match(items.at(-1)!.text, /didn't hand the browser back within \d+ min \(enter the code\)/);
  assert.equal(updates.pendingUpdates().filter((x) => x.kind === 'handoff').length, 0);
});

test('0.4.10 W3: one chat line for the whole hand-off: reminders, a second ask and the end change it in place', async () => {
  const before = store.chatMessages(4000).length;
  const r = bh.start({ session: 'w3', reason: 'sign in, then hand back', remind_min: 0.005 }, master); // 0.3 s
  await sleep(450);
  bh.start({ session: 'w3', reason: 'sign in, then hand back (again)' }, master);
  await bh.done(r.id, 'Panel user');
  const lines = store.chatMessages(4000).slice(before).filter((m) => m.meta?.kind === 'browser-handoff');
  assert.equal(lines.length, 1, 'one line');
  assert.equal(lines[0]!.text, 'Browser handed back (w3): sign in, then hand back (again)');
  assert.equal(lines[0]!.meta!.status, 'done');
  assert.equal(lines[0]!.meta!.handoff, r.id);
  assert.ok((lines[0]!.meta!.reminders as number) >= 1, 'the reminder changed the line, it added none');
  inbox.drain();
});

test('cancel withdraws it without an inbox item; a restart resumes the timers', async () => {
  bh.start({ session: 'main', reason: 'x' }, master);
  assert.match((await bh.cancel('main')).text, /cancelled/);
  assert.equal(bh.handoffs('cancelled').length, 1);
  assert.equal(inbox.drain().length, 0);

  const r = bh.start({ session: 's2', reason: 'y', timeout_min: 0.01 }, master);
  bh._reset(); // the server restarted: the list comes back from the file
  assert.equal(bh.handoffs('waiting')[0]?.id, r.id);
  bh.resume();
  await sleep(900);
  assert.equal(bh.handoffs('timeout')[0]?.id, r.id);
});

test('the panel routes: list, one, done (with the viewer as who)', async () => {
  const r = bh.start({ session: 'main', reason: 'press the button' }, master);
  const call = async (method: string, p: string, body?: unknown) => {
    let out: any = null;
    const res: any = {};
    const json = (_res: unknown, status: number, b: unknown) => (out = { status, body: b });
    const url = new URL(`http://x${p}`);
    const handled = await bh.panelRoute({} as any, res, url.pathname, method, url, json as any, async () => body ?? {}, 'Panel user');
    return handled ? out : null;
  };
  assert.equal((await call('GET', '/api/browser-handoffs?status=waiting')).body.handoffs[0].id, r.id);
  assert.equal((await call('GET', `/api/browser-handoffs/${r.id}`)).body.status, 'waiting');
  assert.equal((await call('GET', '/api/browser-handoffs/bhzzzzzz')).status, 404);
  const d = await call('POST', `/api/browser-handoffs/${r.id}/done`, {});
  assert.equal(d.body.handoff.status, 'done');
  assert.equal(d.body.handoff.ended_by, 'Panel user');
  assert.equal(await call('GET', '/api/other'), null);
});
