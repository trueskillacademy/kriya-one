// REMOTENATIVE1, "Set up this MacBook" (desktop/appssetup.mjs, preload.cjs) with a played Electron: without the person's yes
// nothing is fetched, started or changed, and the page gives a join code and nothing else.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { BAD, CODE, home, ORIGIN, play as played, preload, ROOT, SECRET } from './appsmac-rig.ts';

const { installAppsSetup, installArgs, sumOf }: any = await import('../desktop/appssetup.mjs' as any);
const SUM = 'f'.repeat(64);
const play = (o: any = {}) =>
  played(o, (ipcMain, common, s) => {
    installAppsSetup({ ipcMain, app: { name: 'Kriya One' }, dialog: { showMessageBox: async (_w: any, q: any) => (s.asked.push(q), await o.wait, { response: o.answer ?? 0 }) } } as any, { ...common, server: () => 'Work box', appRoot: () => o.root ?? ROOT, owner: () => null, arch: o.arch ?? 'arm64', fetchImpl: async (u: string, i: any) => (s.fetched.push([u, i.redirect]), o.fetch?.() ?? { ok: true, status: 200, text: async () => `${'0'.repeat(64)}  kriya-host-linux-arm64\n${SUM}  kriya-host-darwin-arm64\n` }) } as any);
    s.setup = (x: unknown) => s.h['kriya:apps-setup']({}, x);
  });

describe('REMOTENATIVE1: the one-time set-up', () => {
  test('no yes: nothing is fetched, started or changed', async () => {
    const s = play({ answer: 1 });
    assert.deepEqual(await s.setup(CODE), { ok: false, cancelled: true });
    assert.deepEqual([s.asked.length, s.fetched.length, s.ran.length], [1, 0, 0]);
    const q = s.asked[0];
    assert.ok(q.message.includes('Work box') && q.detail.includes(ORIGIN), 'it names the server');
    assert.deepEqual([q.defaultId, q.cancelId, q.buttons[1]], [1, 1, 'Not now'], 'Return and Esc say no');
  });
  test('yes: the installer inside the program, with what is known here', async () => {
    const s = play();
    assert.deepEqual(await s.setup(CODE), { ok: true });
    const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    assert.deepEqual(s.fetched, [[`https://getkriya.in/host/${v}/SHA256SUMS`, 'error']]);
    assert.equal(s.ran[0].file, '/bin/sh');
    assert.deepEqual(s.ran[0].args, [path.join(ROOT, 'host', 'install', 'install.sh'), '--url', ORIGIN, '--portal', 'https://getkriya.in', '--version', v, '--sha256', SUM, '--join', CODE, '--apps-only']);
  });
  test('joined to this server already: brought up to date, not joined again and not made smaller', async () => {
    const s = play({ home: home(['.kriya-host', { key: 'k', url: ORIGIN }]) });
    await s.setup(CODE);
    assert.ok(!s.ran[0].args.includes('--join') && !s.ran[0].args.includes('--apps-only'));
  });
  test('anything else than a join code is refused before the question', async () => {
    const s = play();
    for (const b of [...BAD, SECRET, 'abcd-efgh-jkmn', 'ABCD-EFGH-JKMI']) assert.equal((await s.setup(b)).error, 'not allowed', String(b));
    for (const o of [{ platform: 'win32' }, { target: { mode: 'local', origin: ORIGIN } }, { allowed: false }]) assert.equal((await play(o).setup(CODE)).error, 'not allowed');
    assert.deepEqual([s.asked.length, s.fetched.length, s.ran.length], [0, 0, 0]);
  });
  test('no download, no sum, a failed installer: said, and the code is not in the log', async () => {
    for (const fetch of [() => Promise.reject(new Error('offline')), () => ({ ok: false, status: 404 }), () => ({ ok: true, status: 200, text: async () => `${SUM}  other` })]) {
      const s = play({ fetch });
      const r = await s.setup(CODE);
      assert.ok(!r.ok && /Nothing was changed/.test(r.error));
      assert.equal(s.ran.length, 0);
    }
    const s = play({ exec: () => ({ ok: false, out: `no such code ${CODE}` }) });
    assert.match((await s.setup(CODE)).error, /log on this MacBook/);
    assert.ok(s.log.length && !s.log.join().includes(CODE));
  });
  test('one at a time', async () => {
    let go = () => {};
    const s = play({ wait: new Promise<void>((r) => (go = r)) });
    const one = s.setup(CODE);
    assert.match((await s.setup(CODE)).error, /already/);
    go();
    assert.equal((await one).ok, true);
    assert.equal(s.asked.length, 1);
  });
  test('the sum is that of the right file, whole', () => {
    assert.equal(sumOf(`${SUM}  kriya-host-darwin-arm64.sig\n`, 'kriya-host-darwin-arm64'), null);
    assert.equal(sumOf(`${SUM} *kriya-host-darwin-arm64`, 'kriya-host-darwin-arm64'), SUM);
    assert.equal(sumOf('abc  kriya-host-darwin-arm64', 'kriya-host-darwin-arm64'), null);
    assert.ok(!installArgs({ script: 's', origin: ORIGIN, version: '1.0.0', sha256: SUM, code: null }).includes('--join'));
  });
  test('the page of a Kriya elsewhere gets this call and one text; the page of this Mac’s own Kriya gets none', () => {
    const { roles, sent } = preload();
    const remote = roles('remote');
    remote.appsSetup(CODE, '--url', 'https://evil.example');
    assert.deepEqual(sent, [['kriya:apps-setup', CODE]]);
    assert.ok(!('appsSetup' in roles('local')));
  });
});
