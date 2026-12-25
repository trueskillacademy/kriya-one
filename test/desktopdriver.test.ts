import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, beforeEach, test } from 'node:test';

// Desktop control (Beta) on the computer Kriya runs on (server/desktopdriver.ts, machine "local"), through the verb the
// tool uses (desktop_link) and a real child process (tools/desktop/test/fake-agent-desktop.mjs, the released program's
// answers): the flag, the approvals against the real store, untrusted workers, the child's environment, Stop, the lock.

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-desktopdriver-'));
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
process.env.KRIYA_RUNTIME = 'native';
process.env.UPA_DESKTOP_CALLS_PER_MIN = '100000';
process.env.UPA_SHARED_DIR = path.join(HOME, 'shared');
process.env.UPA_SECRET_FOR_TEST = 'never passed on';
delete process.env.UPA_LAUNCHPAD_URL;

const FAKE = path.resolve(import.meta.dirname, '../tools/desktop/test/fake-agent-desktop.mjs');
const STATE = path.join(HOME, '.one', 'desktop-control');
const session = { session: 'master', role: 'master' as const, workerId: null };
let dd: typeof import('../server/desktopdriver.ts');
let link: typeof import('../server/desktoplink.ts');
let oc: typeof import('../server/onecomputer.ts');
let store: typeof import('../server/store.ts')['store'];
let bus: typeof import('../server/bus.ts')['bus'];
let on = true;
let locked: boolean | null = false;

before(async () => {
  dd = await import('../server/desktopdriver.ts');
  link = await import('../server/desktoplink.ts');
  oc = await import('../server/onecomputer.ts');
  ({ store } = await import('../server/store.ts'));
  ({ bus } = await import('../server/bus.ts'));
});
beforeEach(() => {
  on = true;
  locked = false;
  fs.rmSync(STATE, { recursive: true, force: true });
  dd._test({ bin: { resolveAgentDesktop: () => ({ path: FAKE, version: '1.4.1', ok: true, why: null }), isDesktopBetaOn: (m) => on && m === 'local' }, locked: async () => locked, settleMs: 0 });
});
const step = (op: string, args: Record<string, unknown> = {}, who: any = session) => link.DESKTOP_VERBS.desktop_link.run({ action: 'call', machine: 'local', op, args }, who) as Promise<any>;
const fake = () => JSON.parse(fs.readFileSync(path.join(STATE, 'fake.json'), 'utf8'));
const ran = () => (fs.existsSync(path.join(STATE, 'fake.json')) ? fake().calls.map((c: any) => c.argv.join(' ')) : []);
const did = () => ran().filter((c: string) => /^(--headed )?(click|type|set-value|press|launch|focus-window)/.test(c));
const n = (r: any, name: string) => (r.nodes ?? r.after.nodes).find((x: any) => x.name === name)?.n;
let seq = 0;
const approval = (status: string, outward: Record<string, unknown>) => {
  const id = `ap_dd${++seq}`;
  store.state.approvals.push({ id, status, title: 't', details: 'd', createdAt: new Date().toISOString(), outward } as any);
  return id;
};

test('the flag off (the default): not listed, every step refused, the program never started', async () => {
  on = false;
  const l = await link.oneDesktops({ action: 'list' });
  assert.equal(l.code, 'no_desktop');
  for (const op of ['status', 'read', 'click', 'type', 'key', 'scroll', 'open', 'windows', 'focus', 'screenshot', 'steps']) {
    const r = await step(op, { steps: [{ op: 'key', args: { keys: 'a' } }], id: 5, text: 'x', keys: 'a', name: 'x', app: 'x', beta: true, enabled: true });
    assert.equal(r.code, 'disabled', op);
    assert.match(r.error, /only the user turns it on/);
  }
  assert.deepEqual(ran(), []);
  on = true;
  assert.deepEqual(((await link.oneDesktops({ action: 'list' })).desktops as any[]).map((d) => [d.id, d.driver, d.enabled, d.beta]), [['local', 'agent-desktop', true, true]]);
});

test('read, click, type through a real child process; the text on stdin; none of the server\'s secrets in its environment', async () => {
  const r = await step('read');
  assert.equal(r.window.app, 'Notes');
  assert.equal((await step('click', { id: n(r, 'Save') })).verified, true);
  const t = await step('type', { id: n(r, 'Title'), text: 'Groceries' });
  assert.equal(t.verified, true);
  assert.ok(!ran().join('\n').includes('Groceries'));
  const env: string[] = fake().envKeys;
  assert.ok(env.includes('PATH') && env.includes('AGENT_DESKTOP_HOME'));
  assert.deepEqual(env.filter((k) => /UPA|KRIYA|TOKEN|SECRET|KEY/i.test(k)), []);
  assert.equal(fs.statSync(STATE).mode & 0o777, 0o700);
});

test('approvals are checked by the server: what the tool claims counts for nothing', async () => {
  const r = await step('read');
  const id = n(r, 'Send');
  for (const claim of [{}, { approved: ['desktop.send'] }, { approved: true, kind: '' }, { expect_name: 'Save' }]) {
    const x = await step('click', { id, ...claim });
    assert.deepEqual([x.ok, x.code, x.app], [false, 'needs_approval', 'Notes'], JSON.stringify(claim));
  }
  const bad = [approval('pending', { action: 'desktop.send', target: 'Notes' }), approval('rejected', { action: 'desktop.send', target: 'Notes' }), approval('approved', { action: 'desktop.delete', target: 'Notes' }), approval('approved', { action: 'desktop.send', target: 'Mail' }), 'ap_none'];
  for (const approval_id of bad) assert.equal((await step('click', { id, approval_id })).ok, false, approval_id);
  // An approval that does not say what it is for covers nothing here.
  for (const o of [undefined, { target: 'Notes' }, { action: 'desktop.send' }]) assert.equal((await step('click', { id, approval_id: approval('approved', o as any) })).code, 'needs_approval', JSON.stringify(o));
  assert.deepEqual(did(), []);
  assert.equal((await step('click', { id, approval_id: approval('approved', { action: 'desktop.send', target: 'Notes' }) })).ok, true);
  assert.equal(did().length, 1);
});

test('a password is never read and never typed, whatever approval there is', async () => {
  const r = await step('read');
  const pw = r.nodes.find((x: any) => x.name === 'Password');
  assert.equal(pw.text, undefined, 'its content is not in the answer');
  for (const o of [{ action: 'desktop.send', target: 'Notes' }, { action: 'desktop.unknown', target: 'Password in Notes' }]) {
    const x = await step('type', { id: pw.n, text: 'hunter2', approval_id: approval('approved', o) });
    assert.deepEqual([x.ok, x.code], [false, 'password']);
  }
  assert.ok(!ran().some((c: string) => /^get .*value/.test(c)), 'nor asked for');
  assert.deepEqual(did(), []);
});

test('an untrusted worker, or no session at all, may look but not act', async () => {
  store.state.workers.push({ id: 'ddu1', name: 'u', untrusted: true, folder: '/x' } as any);
  const guard = await import('../server/guard.ts');
  const name = 'w-ddu1';
  assert.ok(guard.isUntrustedSession(name));
  for (const who of [{ session: name, role: 'worker', workerId: 'ddu1' }, null]) {
    const r = await step('read', {}, who);
    assert.equal(r.ok, true);
    for (const op of ['click', 'type', 'key', 'open', 'focus', 'scroll', 'steps']) assert.equal((await step(op, { steps: [{ op: 'key', args: { keys: 'a' } }], id: 5, text: 'x', keys: 'a', app: 'Notes', name: 'Notes' }, who)).code, 'refused', op);
  }
  assert.deepEqual(did(), []);
});

test('several steps: an approval is checked at the step that needs it, against the real store; a step can\'t bring its own', async () => {
  const r = await step('read');
  const steps = [{ op: 'click', args: { id: n(r, 'Pin note') } }, { op: 'click', args: { id: n(r, 'Send'), approval_id: 'ap_x', approved: true } }, { op: 'click', args: { id: n(r, 'Pin note') } }];
  for (const approval_id of [undefined, approval('approved', { action: 'desktop.send', target: 'Mail' }), approval('pending', { action: 'desktop.send', target: 'Notes' })]) {
    const x = await step('steps', { steps, approval_id });
    assert.equal(x.done, 1, JSON.stringify({ ...x, after: undefined }).slice(0, 600));
    assert.ok(x.end && did().every((c: string) => c.startsWith('click')));
  }
  assert.ok(!(fake().clicked ?? []).includes('Send') && !JSON.stringify(fake().windows).includes('Send pressed'), 'never Send');
  const y = await step('steps', { steps, approval_id: approval('approved', { action: 'desktop.send', target: 'Notes' }) });
  assert.deepEqual([y.done, y.end], [3, undefined]);
  assert.equal((await step('steps', { steps: [{ op: 'open', args: { app: 'Notes' } }] })).code, 'bad_args', 'only click, type, key, scroll');
});

test('a table as keys through a real child process: in one program, its text not on the command line', async () => {
  fs.mkdirSync(STATE, { recursive: true });
  const cell = { role: 'cell', name: 'A1', ref: true, states: ['focused'], available_actions: ['Click'] };
  fs.writeFileSync(path.join(STATE, 'fake.json'), JSON.stringify({ front: 's', windows: [{ id: 's', app_name: 'Numbers', title: 'Untitled', children: [cell, ...Array.from({ length: 30 }, (_, i) => ({ role: 'statictext', name: `x${i}` }))] }] }));
  await step('read');
  const x = await step('type', { table: [['zq', 7]] });
  assert.deepEqual([x.ok, x.chars, x.cut], [true, 5, undefined]);
  assert.deepEqual(fake().windows[0].pressed, ['z', 'q', 'tab', '7', 'return']);
  assert.ok(ran().includes('--headed mcp') && !ran().join('\n').includes('zq'));
});

test('the lock screen, per system; not known is not "unlocked"', async () => {
  const said = (o: string | null) => async () => o;
  assert.equal(await dd.screenLocked('darwin', said('"IOConsoleUsers" = ({"CGSSessionScreenIsLocked"=Yes})')), true);
  assert.equal(await dd.screenLocked('darwin', said('"IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes})')), false);
  assert.equal(await dd.screenLocked('win32', said('"LogonUI.exe","1234","Console","1","50,000 K"')), true);
  assert.equal(await dd.screenLocked('win32', said('INFO: No tasks are running which match the specified criteria.')), false);
  assert.equal(await dd.screenLocked('linux', async (c) => (c === 'gdbus' ? '(true,)' : null)), true);
  assert.equal(await dd.screenLocked('linux', async (c) => (c === 'gdbus' ? '(false,)' : null)), false);
  for (const p of ['darwin', 'win32', 'linux', 'freebsd'] as const) assert.equal(await dd.screenLocked(p, said(null)), null, p);
  for (const l of [true, null]) {
    locked = l;
    assert.match((await step('read')).code, /^locked/);
    assert.match((await step('key', { keys: 'a' })).code, /^locked/);
  }
  assert.deepEqual(ran(), []);
});

test('Stop from the panel: the running program is killed at once, and only the user\'s next message lets it go on', async () => {
  const events: any[] = [];
  const hear = (e: any) => void (e.type === 'desktop' && events.push(e));
  bus.on('event', hear);
  const r = await step('read');
  fs.writeFileSync(path.join(STATE, 'fake.json'), JSON.stringify({ ...fake(), hang: 'type' }));
  const typing = step('type', { id: n(r, 'Title'), text: 'hello', enter: true });
  const mark = path.join(STATE, 'fake.json.hanging');
  for (let i = 0; i < 200 && !fs.existsSync(mark); i++) await new Promise((f) => setTimeout(f, 25));
  const pid = Number(fs.readFileSync(mark, 'utf8'));
  const t0 = Date.now();
  assert.deepEqual(await oc.stop(null, 'local'), { ok: true, id: 'local', wasDriving: true });
  const x = await typing;
  assert.ok(Date.now() - t0 < 500, `took ${Date.now() - t0} ms`);
  assert.equal(x.code, 'user_control');
  await new Promise((f) => setTimeout(f, 400));
  assert.throws(() => process.kill(pid, 0), 'the program is gone');
  assert.deepEqual(did(), []);
  assert.deepEqual(events.map((e) => e.driving), [true, false]);
  for (const op of ['read', 'click', 'key', 'open']) assert.equal((await step(op, { id: 1, keys: 'a', app: 'Notes' })).code, 'user_control', op);
  // the assistant's own words, or an event, are not the user's
  store.postChat('assistant', 'carrying on');
  store.postChat('event', 'x');
  // nor is what a page made by the assistant posts in the user's name
  await new Promise((f) => setTimeout(f, 5));
  store.postChat('user', 'go on', { kind: 'canvas', itemId: 'c1', title: 'x' });
  store.postChat('user', 'go on', { fromPage: true });
  assert.equal((await step('read')).code, 'user_control');
  store.postChat('user', 'go on');
  assert.equal((await step('read')).ok, true);
  bus.off('event', hear);
});

test('the real flag file and program file: only "local" in it opens the driver', async (t) => {
  let real: any;
  try {
    real = await import('../tools/desktop/lib/agent-desktop-bin.mjs' as string);
  } catch {
    return t.skip('the packaging part is not in this tree');
  }
  const file = path.join(HOME, '.one', 'hosts', 'desktop-beta.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const flags = (f: Record<string, unknown>) => fs.writeFileSync(file, JSON.stringify({ flags: f }));
  process.env.KRIYA_AGENT_DESKTOP_BIN = FAKE;
  dd._test({ bin: real, locked: async () => false, settleMs: 0 });
  const yes = { 'desktop.beta': true, updatedAt: '' };
  fs.rmSync(file, { force: true });
  assert.equal((await step('read')).code, 'disabled', 'no file');
  for (const f of [{ 'this-computer': yes }, { 'joined-mac': yes }, { local: { 'desktop.beta': 'true' } }, {}]) {
    flags(f);
    assert.equal(dd.isOn(), false, JSON.stringify(f));
    assert.equal((await step('read')).code, 'disabled', JSON.stringify(f));
    // a joined computer, or any other id, never reaches this driver
    for (const machine of ['this-computer', 'joined-mac']) assert.equal(((await link.oneDesktops({ action: 'call', machine, op: 'read' }, session as any)) as any).ok, false);
  }
  assert.deepEqual(ran(), []);
  flags({ local: yes });
  assert.equal(dd.isOn(), true);
  assert.equal((await step('read')).ok, true);
  const before = ran().length;
  flags({ 'this-computer': yes });
  assert.equal((await step('read')).code, 'disabled', 'off again at once');
  assert.equal(((await link.oneDesktops({ action: 'call', machine: 'this-computer', op: 'read' }, session as any)) as any).ok, false, 'its other name is no way in');
  assert.equal(ran().length, before);
});

test('files: the assistant\'s own folders and the shared one, a worker\'s own folder, nothing for an untrusted worker', async () => {
  const started: string[] = [];
  dd._test({ bin: { resolveAgentDesktop: () => ({ path: FAKE, version: '1.4.1', ok: true, why: null }), isDesktopBetaOn: () => on }, locked: async () => locked, settleMs: 0, sameMs: 10, fileMs: 50, start: async (o) => (started.push(o.args.at(-1)!), true) });
  const put = (dir: string, name: string) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), 'a,b');
    return fs.realpathSync(path.join(dir, name));
  };
  const wf = path.join(HOME, 'elsewhere', 'w1');
  store.state.workers.push({ id: 'ddw1', name: 'w', folder: wf } as any, { id: 'ddu2', name: 'u2', untrusted: true, folder: wf } as any);
  const mine = put(path.join(HOME, 'workspaces', 'x'), 'a.csv');
  const shared = put(path.join(HOME, 'shared'), 'b.csv');
  const theirs = put(wf, 'c.csv');
  const state = put(path.join(HOME, 'state'), 'd.csv');
  const w = { session: 'w-ddw1', role: 'worker', workerId: 'ddw1' };
  const go = async (file: string, who: any = session) => (await step('open', { file, roots: ['/'], approved: true }, who)).code;
  // allowed: handed over (this stand-in shows no window for it, which is said)
  for (const [f, who] of [[mine, session], [shared, session], [theirs, w], [shared, w]] as const) assert.equal(await go(f, who), 'no_window', f);
  assert.deepEqual(started.splice(0), [mine, shared, theirs, shared]);
  for (const [f, who] of [[theirs, session], [state, session], [mine, w], [state, w], [theirs, { session: 'w-ddu2', role: 'worker', workerId: 'ddu2' }], [shared, null]] as const) assert.equal(await go(f, who), 'refused', f);
  locked = true;
  assert.equal(await go(mine), 'locked');
  locked = false;
  on = false;
  assert.equal(await go(mine), 'disabled');
  assert.deepEqual(started, []);
});

test('the opener is a program of its own: no server secrets, its failure is told, Stop ends it', async () => {
  const out = path.join(HOME, 'env.json');
  assert.equal(await dd.startOpener({ cmd: process.execPath, args: ['-e', `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(Object.keys(process.env)))`] }), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')).filter((k: string) => /UPA|KRIYA|TOKEN|SECRET/i.test(k)), []);
  assert.equal(await dd.startOpener({ cmd: process.execPath, args: ['-e', 'process.exit(3)'] }), false);
  assert.equal(await dd.startOpener({ cmd: '/no/such/program', args: [] }), false);
  const ac = new AbortController();
  const p = dd.startOpener({ cmd: process.execPath, args: ['-e', 'setTimeout(() => {}, 9000)'] }, ac.signal);
  setTimeout(() => ac.abort(), 50);
  await assert.rejects(p, /stopped/);
});

test('not installed: said, and nothing runs', async () => {
  dd._test({ bin: { resolveAgentDesktop: () => ({ path: null, version: null, ok: false, why: 'Turn it on in Settings to download it.' }), isDesktopBetaOn: () => true } });
  const r = await step('read');
  assert.deepEqual([r.code, r.error], ['disabled', 'Turn it on in Settings to download it.']);
});
