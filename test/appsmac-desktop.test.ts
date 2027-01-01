// REMOTENATIVE1, Kriya's own desktop program on the Mac (desktop/appsmac.mjs, preload.cjs) with a played Electron: it says
// which joined Mac this is, and the page can't pass it a command, a path or an address.
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { BAD, CODE, home, ORIGIN, play, preload, SECRET } from './appsmac-rig.ts';

const { joined, plainEnv }: any = await import('../desktop/appsmac.mjs' as any);

describe('REMOTENATIVE1: which Mac is this', () => {
  const two = () => home(['.kriya-host', { key: 'k1', url: 'https://other.example' }], ['.kriya-host-box', { key: 'k2', url: `${ORIGIN}/` }], ['.kriya-host-gone', { key: 'k3', url: ORIGIN, revoked: true }]);
  test('the Kriya Host that is joined to this server is asked first; only the secret goes along', async () => {
    const h = two();
    const s = play({ home: h });
    assert.deepEqual(await s.here(SECRET), { ok: true });
    assert.deepEqual(s.ran.map((r: any) => [r.file, r.args, r.env.KRIYA_HOST_HOME]), [[path.join(h, '.kriya-host-box', 'bin', 'kriya-host'), ['here', SECRET], path.join(h, '.kriya-host-box')]]);
    assert.deepEqual(joined(h, ORIGIN).map((x: any) => path.basename(x.dir)), ['.kriya-host-box', '.kriya-host']);
  });
  test('no: not joined, every one says no, another system, this Mac’s own Kriya, another page', async () => {
    for (const o of [{}, { home: two(), exec: () => ({ ok: false, out: 'key kh_secret' }) }, { home: two(), platform: 'linux' }, { home: two(), target: { mode: 'local', origin: ORIGIN } }, { home: two(), allowed: false }]) assert.deepEqual(await play(o).here(SECRET), { ok: false });
  });
  test('anything else than a secret starts nothing', async () => {
    const s = play({ home: two() });
    for (const b of [...BAD, CODE, `${SECRET}x`, `${SECRET}\n`]) assert.deepEqual(await s.here(b), { ok: false });
    assert.equal(s.ran.length, 0);
  });
  test('nothing of the program’s own settings reaches what it starts', () => {
    assert.deepEqual(plainEnv({ HOME: '/h', KRIYA_TOKEN: 'x', NODE_OPTIONS: '--require x', PATH: '/evil' } as any), { HOME: '/h', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' });
  });
  test('the page of a Kriya elsewhere gets this call and one text; the page of this Mac’s own Kriya does not', () => {
    const { roles, sent } = preload();
    roles('remote').appsHere({ toString: () => 'x' }, 'more');
    assert.deepEqual(sent, [['kriya:apps-here', 'x']]);
    assert.ok(!('appsHere' in roles('local')));
  });
});
