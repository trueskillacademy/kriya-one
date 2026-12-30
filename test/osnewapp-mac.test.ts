import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { readPng, writePng, type Picture } from '../server/osnewappicon.ts';
import { readAppFile, slugOf } from '../server/osnewapprules.ts';
import { packApp, placesFor } from '../server/osshellpack.ts';
import { PINS, SHELL_VERSION } from '../server/osshellparts.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// Native apps on a Mac with the system's own codesign. Nothing is started: a program would open its window.
// KRIYA_SHELL_DIST=<folder with the built program> also runs the whole way with the real file and its pin.

const picture = (v: number): Picture => ({ size: 256, data: Buffer.alloc(256 * 256 * 4, v) });
const codesign = (...a: string[]) => {
  const r = spawnSync('/usr/bin/codesign', a, { encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
};
const valid = (app: string) => codesign('--verify', '--strict', app);
const plist = (app: string, key: string) => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();

describe('a packed Mac app, signed by the Mac itself', { skip: process.platform !== 'darwin' && 'Mac only' }, () => {
  const page = [{ rel: 'index.html', data: Buffer.from('<!doctype html><script src="app.js"></script>') }, { rel: 'app.js', data: Buffer.from('1') }];
  const home = tmpDir('newapp-mac');
  const shell = path.join(home, 'shell');
  fs.writeFileSync(shell, fs.readFileSync('/usr/bin/true')); // any small program will do: it is never started here
  const pack = (name: string, v = 90) => packApp({ system: 'darwin', shell, app: readAppFile({ permissions: ['microphone'], why: { microphone: 'To record you.' } }, { name, slug: slugOf(name) }), files: page, icon: picture(v), places: placesFor('darwin', home, {}) });

  test('valid; a changed or an added file is refused; made again it is valid again', async () => {
    const { path: app } = await pack('Voice notes');
    assert.deepEqual(valid(app), { ok: true, out: '' });
    fs.appendFileSync(path.join(app, 'Contents/Resources/app/web/app.js'), '2');
    assert.match(valid(app).out, /sealed resource is missing or invalid/);
    await pack('Voice notes');
    assert.ok(valid(app).ok);
    fs.writeFileSync(path.join(app, 'Contents/Resources/app/web/more.js'), '2');
    assert.ok(!valid(app).ok);
    await pack('Voice notes', 40);
    assert.ok(valid(app).ok);
    assert.deepEqual(fs.readdirSync(path.join(home, 'Applications')), ['Voice notes.app']);
  });
  test('two apps: two names, two ids for the Mac', async () => {
    const [a, b] = [await pack('One timer'), await pack('Two timer')].map((x) => x.path) as [string, string];
    assert.deepEqual([a, b].map((x) => [plist(x, 'CFBundleName'), plist(x, 'CFBundleIdentifier'), codesign('-dv', x).out.match(/^Identifier=(.*)$/m)?.[1]]), [['One timer', 'one.kriya.app.one-timer', 'one.kriya.app.one-timer'], ['Two timer', 'one.kriya.app.two-timer', 'one.kriya.app.two-timer']]);
  });
  test('a program that came through a browser: its quarantine mark does not reach the app', async () => {
    execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0081;00000000;Safari;', shell]);
    const { path: app } = await pack('Marked');
    assert.doesNotMatch(execFileSync('/usr/bin/xattr', ['-r', app], { encoding: 'utf8' }), /quarantine/);
  });
});

const DIST = process.env.KRIYA_SHELL_DIST;
describe('a native app from the real program', { skip: !(DIST && process.platform === 'darwin' && process.arch === 'arm64') && 'needs a Mac with Apple silicon and KRIYA_SHELL_DIST' }, () => {
  const png = (v: number) => `data:image/png;base64,${writePng(picture(v)).toString('base64')}`;
  const want = { kind: 'native', name: 'Glue timer', want: 'A large timer for glue and paint.', icon: { glyph: 'box', colour: 'sea', png: png(200) } };

  test('the file is the one the pin names', () => {
    const b = fs.readFileSync(path.join(DIST!, PINS['darwin-arm64']!.file));
    assert.deepEqual([b.length, crypto.createHash('sha256').update(b).digest('hex')], [PINS['darwin-arm64']!.size, PINS['darwin-arm64']!.sha256]);
  });
  test('downloaded, made, listed, opened, another icon, removed; then a file put there by hand', async () => {
    const f = await fakeNewApp({ home: tmpDir('newapp-mac-real'), real: DIST });
    try {
      const make = async (name: string) => {
        const r = await f.call('create', { ...want, name });
        assert.equal(r.status, 200, JSON.stringify(r));
        await f.until(r.app.id, 'building');
        f.job.good();
        f.job.end('done');
        const a = await f.until(r.app.id, 'ready', 'failed');
        assert.deepEqual([a.state, a.why], ['ready', null]);
        return a.id as string;
      };
      assert.deepEqual(['state', 'size'].map((k) => (f.parts.list()[0] as any)[k]), ['none', PINS['darwin-arm64']!.size]);
      assert.equal((await f.call('create', want)).code, 'no_parts');
      await f.call('parts/get', { id: 'base' });
      const id = await make('Glue timer');
      const app = path.join(f.HOME, 'home', 'Applications', 'Glue timer.app');
      assert.deepEqual(valid(app), { ok: true, out: '' });
      assert.equal(execFileSync('/usr/bin/lipo', ['-archs', path.join(app, 'Contents/MacOS/glue-timer')], { encoding: 'utf8' }).trim(), 'arm64');
      assert.equal((await f.call('open', { id })).status, 200);
      assert.deepEqual(f.started, [['/usr/bin/open', [app]]]);
      const icns = () => fs.readFileSync(path.join(app, 'Contents/Resources/icon.icns'));
      const before = icns();
      assert.equal((await f.call('icon/pick', { id, icon: { ...want.icon, glyph: 'box', png: png(60) } })).status, 200);
      assert.ok(!icns().equals(before));
      assert.equal(readPng(fs.readFileSync(path.join(app, 'Contents/Resources/app/icon.png'))).data[0], 60);
      assert.ok(valid(app).ok);
      assert.equal((await f.call('remove', { id })).status, 200);
      assert.deepEqual([(await f.call('list')).apps.length, valid(app).ok], [0, true], 'the icon goes, the program stays');

      // As the founder does it before the file is published: put in its place by hand, not runnable, marked by a browser.
      await f.call('parts/remove', { id: 'base' });
      const at = path.join(f.HOME, '.one', 'app-parts', `shell-${SHELL_VERSION}`, PINS['darwin-arm64']!.file);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, fs.readFileSync(path.join(DIST!, path.basename(at))), { mode: 0o644 });
      execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0081;00000000;Safari;', at]);
      const asked = f.down.asked;
      f.down.status = 404;
      assert.equal((await f.call('list')).parts[0].state, 'have');
      await make('By hand');
      assert.ok(valid(path.join(f.HOME, 'home', 'Applications', 'By hand.app')).ok);
      assert.equal(f.down.asked, asked, 'nothing was downloaded');

      // One byte is wrong: refused and taken away; the download that is not there yet is said calmly.
      const b = fs.readFileSync(at);
      b[b.length >> 1]! ^= 1;
      fs.writeFileSync(at, b);
      const r = await f.call('create', { ...want, name: 'Spoiled' });
      await f.until(r.app.id, 'building');
      f.job.good();
      f.job.end('done');
      assert.match((await f.until(r.app.id, 'failed', 'ready')).why, /were changed, so Kriya removed them/);
      assert.ok(!fs.existsSync(at));
      await f.call('parts/get', { id: 'base' });
      for (let i = 0; i < 100 && f.parts.list()[0]!.state === 'loading'; i++) await new Promise((ok) => setTimeout(ok, 20));
      assert.deepEqual([f.parts.list()[0]!.state, f.parts.list()[0]!.note], ['failed', 'The parts are not available yet. Nothing was downloaded.']);
    } finally {
      f.close();
    }
  });
});
