// 0.5.7 integration follow-up (found by 057-install-update): on Linux, Settings → Updates said "Kriya One updates with
// its package (.deb or AppImage)" even for an instance installed with the one-line installer (install.sh), where
// running that installer again is how it updates. The server now says how this copy was installed
// (status().installer: 'install.sh' when its app is ~/Kriya/app/<version>, as for "Roll back"), and the card and the
// refusal of an in-place update say the right thing for each.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

const ROOT = tmpDir('kriya-nat-lnx4-');
const up = await import('../server/nativeupdater.ts');
const linuxOnly = process.platform !== 'linux' ? 'Linux only (no in-place update there)' : false;

function installShLayout(name: string) {
  const kdir = path.join(ROOT, name, 'Kriya');
  const app = path.join(kdir, 'app', '0.5.7');
  fs.mkdirSync(path.join(app, 'deploy', 'one'), { recursive: true });
  fs.writeFileSync(path.join(app, 'deploy', 'one', 'install.sh'), '#!/bin/sh\n');
  const inst = path.join(kdir, 'work');
  fs.mkdirSync(inst, { recursive: true });
  return { kdir, app, inst };
}

describe('Settings → Updates on a Linux install.sh install', () => {
  const env = { ...process.env, KRIYA_RUNTIME: 'native' };
  test('status() says how this copy was installed and its instance name', () => {
    const { app, inst } = installShLayout('a');
    const s = up.status(inst, env, app);
    assert.equal(s.installer, 'install.sh');
    assert.equal(s.instance, 'work');
    // A .deb / AppImage (its app is not in <Kriya>/app/<version>): no installer named, the package text stays.
    const deb = path.join(ROOT, 'opt', 'kriya-one', 'resources', 'kriya');
    fs.mkdirSync(path.join(deb, 'deploy', 'one'), { recursive: true });
    fs.writeFileSync(path.join(deb, 'deploy', 'one', 'install.sh'), '#!/bin/sh\n');
    assert.equal(up.status(inst, env, deb).installer, null);
  });

  test('an in-place Update is refused with the right words: run the one-line installer again (install.sh), the package (.deb/AppImage)', { skip: linuxOnly }, async () => {
    const ctx = { json: () => {}, readJson: async () => ({}), restartSelf: () => assert.fail('must not restart') };
    const prev = process.env.KRIYA_RUNTIME;
    process.env.KRIYA_RUNTIME = 'native';
    try {
      const msg = up.packageUpdateMessage('install.sh', 'work');
      assert.match(msg, /installed with the one-line installer/);
      assert.match(msg, /curl -fsSL https:\/\/getkriya\.in\/install\.sh \| sh -s -- --name work/);
      assert.doesNotMatch(msg, /\.deb|AppImage/);
      assert.match(up.packageUpdateMessage('install.sh', 'assistant'), /install\.sh \| sh$|install\.sh \| sh[^ ]/);
      assert.match(up.packageUpdateMessage(null, 'assistant'), /updates with its package \(\.deb or AppImage\)/);
      await assert.rejects(up.route({} as never, {} as never, '/api/one/update/apply', 'POST', ctx), (e: Error & { status?: number }) => e.status === 409);
    } finally {
      if (prev === undefined) delete process.env.KRIYA_RUNTIME;
      else process.env.KRIYA_RUNTIME = prev;
    }
  });

  test('the card: install.sh → the one-line installer again (with --name when not "assistant"); otherwise the package text', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'one', 'cards', 'system.js'), 'utf8');
    assert.match(src, /up\?\.installer === 'install\.sh'/);
    assert.match(src, /'data-update-how': 'install-sh'/);
    assert.match(src, /installed with the one-line installer/);
  });
});
