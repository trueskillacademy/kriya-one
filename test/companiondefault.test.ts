import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

// Companion is there by default, and working in the user's apps is a part of it (server/companion.ts, agentdesktop.ts):
// what a new install and every kind of upgrade start with, that nothing starts by itself, and what off and on do.

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-companion-default-'));
const EXE = path.join(HOME, 'agent-desktop');
const TOOLS = path.join(HOME, 'tools');
Object.assign(process.env, { UPA_HOME: HOME, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_AGENT_DESKTOP_DIR: TOOLS, UPA_TMUX_SOCKET: `upa-test-companion-default-${process.pid}` });
delete process.env.UPA_LAUNCHPAD_URL;
delete process.env.KRIYA_AGENT_DESKTOP_BIN;
const OWN = path.join(HOME, '.one');
const SETTING = path.join(OWN, 'companion.json');
const FLAGS = path.join(OWN, 'hosts', 'desktop-beta.json');
fs.mkdirSync(path.dirname(FLAGS), { recursive: true });
const io = {
  read: <T>(n: string): T | null => (fs.existsSync(path.join(OWN, n)) ? (JSON.parse(fs.readFileSync(path.join(OWN, n), 'utf8')) as T) : null),
  write: (n: string, d: unknown) => fs.writeFileSync(path.join(OWN, n), JSON.stringify(d)),
};
const { store } = await import('../server/store.ts');
store.load();
const companion = await import('../server/companion.ts');
const ad = await import('../server/agentdesktop.ts');
const dd = await import('../server/desktopdriver.ts');
const { bus } = await import('../server/bus.ts');

let asked = 0; // how often the list of models was asked for
const init = () => companion.init(io, { engines: async () => (asked++, []), enginesNow: () => [], session: () => assert.fail('no engine starts'), stopMachines: () => {} });
/** What agent-desktop answers about its permission; null: it is not installed. */
const program = (access: 'granted' | 'denied' | null) => {
  if (!access) return void delete process.env.KRIYA_AGENT_DESKTOP_BIN;
  fs.writeFileSync(EXE, `#!/bin/sh\n[ "$1" = --version ] && echo "agent-desktop 1.4.1" || echo '{"ok":true,"data":{"accessibility":{"state":"${access}"}}}'\n`, { mode: 0o755 });
  process.env.KRIYA_AGENT_DESKTOP_BIN = EXE;
};
const setting = (v: object | null) => (v ? fs.writeFileSync(SETTING, JSON.stringify(v)) : fs.rmSync(SETTING, { force: true }));
/** As 0.5.9's earlier builds wrote it: on is a record, off is no record in a file that is there. */
const desktopWas = (v: 'on' | 'off' | null) => (v ? fs.writeFileSync(FLAGS, JSON.stringify({ flags: v === 'on' ? { local: { 'desktop.beta': true, updatedAt: '2026-12-24T10:00:00Z' } } : {} })) : fs.rmSync(FLAGS, { force: true }));
const now = async () => (await ad.desktopSetup()).state;

beforeEach(() => {
  ad._resetForTest();
  dd._test();
  setting(null);
  program(null);
  asked = 0;
  store.update((s) => (s.workers = []));
});
after(() => fs.rmSync(HOME, { recursive: true, force: true }));

test('a new install: Companion is on, and nothing has started, been written or downloaded', async () => {
  init();
  companion.restore();
  assert.equal(companion.isOn(), true);
  assert.deepEqual([asked, store.state.workers.length, fs.existsSync(SETTING), fs.existsSync(FLAGS), fs.existsSync(TOOLS)], [0, 0, false, false, false]);
  assert.equal(dd.isOn(), false, 'the apps are not used before the user set it up');
  assert.equal(await now(), 'new');
});

test('upgrade: a value that was never touched counts as on; on stays on; explicitly off stays off', () => {
  for (const [was, want] of [[{ choice: null }, true], [{ on: null }, true], [{ on: true }, true], [{ on: false }, false]] as const) {
    setting(was);
    init();
    assert.equal(companion.isOn(), want, JSON.stringify(was));
  }
});

test('upgrade: Desktop control was on: it works at once, with no set-up and no download, Companion on or off', async () => {
  program('granted');
  for (const c of [null, { on: true }, { on: false }]) {
    desktopWas('on');
    setting(c);
    init();
    assert.equal(dd.isOn(), true);
    assert.equal(await now(), 'ready');
  }
});

test('upgrade: Desktop control was explicitly off: never on by itself, also not when Companion goes off and on; Companion asks', async () => {
  program('granted');
  desktopWas('off');
  init();
  assert.deepEqual([companion.isOn(), dd.isOn(), await now()], [true, false, 'off']);
  await companion.setOn(false);
  await companion.setOn(true);
  assert.deepEqual([dd.isOn(), await now()], [false, 'off']);
  await ad.setDesktopBeta('local', true); // the user's click
  assert.deepEqual([dd.isOn(), await now()], [true, 'ready']);
});

test('off: also what the chat asked for in the apps ends, and stays off after a restart; on again: as it was, without a new set-up', async () => {
  program('granted');
  desktopWas('on');
  init();
  const heard: any[] = [];
  const hear = (e: any) => void (e.type === 'companion' && heard.push(e.on));
  bus.on('event', hear);
  await companion.setOn(false);
  assert.equal(dd.isOn(), false);
  assert.match(String((await dd.step('master', { op: 'read' })).error), /Companion \(Beta\)/);
  init();
  assert.deepEqual([companion.isOn(), dd.isOn()], [false, false]);
  await companion.setOn(true);
  bus.off('event', hear);
  assert.deepEqual([heard, dd.isOn(), await now()], [[false, true], true, 'ready']);
});

test('the user says no to the apps: Companion stays, and off and on do not bring them back', async () => {
  program('granted');
  desktopWas('on');
  init();
  await ad.setDesktopBeta('local', false);
  assert.deepEqual([companion.isOn(), dd.isOn(), await now()], [true, false, 'off']);
  await companion.setOn(false);
  await companion.setOn(true);
  assert.equal(dd.isOn(), false);
});

test('Companion off while the program is still downloading: the apps stay off', async () => {
  init();
  let arrive = () => {};
  const set = ad.setDesktopBeta('local', true, { fetchImpl: () => new Promise((_ok, no) => (arrive = () => no(new Error('cut')))) as any }).catch(() => null);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await now(), 'downloading');
  await companion.setOn(false);
  arrive();
  await set;
  assert.equal(dd.isOn(), false);
  await companion.setOn(true);
  assert.equal(dd.isOn(), false);
});

test('what is missing is said: the permission, the program', async () => {
  desktopWas('on');
  init();
  assert.equal(await now(), 'missing');
  program('denied');
  const s = await ad.desktopSetup();
  assert.equal(s.state, 'permission');
  assert.ok(s.why);
  program('granted');
  assert.equal(await now(), 'ready', 'allowed meanwhile: seen without a restart');
});

test('Desktop control is nowhere a thing of its own: not in the panel, Settings, Companion or Help, nor a tile in Tools', () => {
  const web = path.resolve(import.meta.dirname, '..', 'web');
  const files = fs.readdirSync(web, { recursive: true, encoding: 'utf8' }).filter((x) => /\.(js|html|md)$/.test(x) && !/(^|[\\/])vendor[\\/]/.test(x) && !x.endsWith('routes.js')); // routes.js: only a search word
  for (const x of files) assert.doesNotMatch(fs.readFileSync(path.join(web, x), 'utf8'), /desktop control \(beta\)|turn on desktop control/i, x);
  const listed = fs.readFileSync(path.join(web, 'app', 'tools.js'), 'utf8').match(/const listed = (.*);/)![1]!;
  assert.deepEqual(new Function(`return ${listed}`)()([{ slug: 'desktop' }, { slug: 'web-browser' }]), [{ slug: 'web-browser' }]);
});
