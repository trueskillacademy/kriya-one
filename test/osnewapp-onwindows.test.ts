import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';
import { nativeOn, soon } from './osnewapp-system.ts';

nativeOn('win32');

test('a program that runs: noticed, not replaced and not removed (Windows); files say so on Linux too', { skip: process.platform !== 'linux' && 'Linux only' }, async () => {
  const { inUse, packApp, placesFor, unpackApp } = await import('../server/osshellpack.ts');
  const { readAppFile } = await import('../server/osnewapprules.ts');
  const home = tmpDir('newapp in use');
  const app = readAppFile({ permissions: ['tray'] }, { name: 'Über nap', slug: 'uber-nap' });
  const icon = { size: 256, data: Buffer.alloc(256 * 256 * 4, 90) };
  const files = [{ rel: 'index.html', data: Buffer.from('x') }];
  const ok = async () => ({ ok: true, out: '' });
  const linux = { system: 'linux' as const, shell: fs.realpathSync('/bin/sh'), app, files, icon, places: placesFor('linux', home, {}) };
  /** A shell that waits for a line: it runs under any name. */
  const begin = (file: string) => spawn(file, ['-c', 'read x'], { stdio: ['pipe', 'ignore', 'ignore'] });
  const made = await packApp(linux);
  assert.equal(inUse(made.open), false);
  const c = begin(made.open);
  try {
    await new Promise((r) => c.once('spawn', r));
    await soon(() => inUse(made.open));
    await packApp(linux); // the open one goes on
    assert.equal(c.exitCode, null);
    assert.equal(inUse(made.open), false, 'the new one is not the one that runs');
    const c2 = begin(made.open);
    await new Promise((done) => c2.once('spawn', done)); // looked at earlier, the look itself could stop the start
    await soon(() => inUse(made.open));
    await assert.rejects(unpackApp({ system: 'linux', app, places: linux.places, autostart: home }), { code: 'running', message: /Close Über nap first.*Quit/ });
    assert.ok(fs.existsSync(made.open));
    c2.kill();
    await new Promise((r) => c2.once('exit', r));
    await unpackApp({ system: 'linux', app, places: linux.places, autostart: home });
    assert.equal(fs.existsSync(made.path), false);
  } finally {
    c.kill();
  }
  // Windows: the same look at the file, before anything is made.
  const tiny = path.join(import.meta.dirname, 'fixtures', 'osnewapp', 'tiny.exe');
  const win = { ...linux, system: 'win32' as const, shell: tiny, places: placesFor('win32', home, {}), run: ok };
  const w = await packApp(win);
  fs.copyFileSync('/bin/sh', w.open);
  const r = begin(w.open);
  try {
    await new Promise((done) => r.once('spawn', done));
    await soon(() => inUse(w.open));
    await assert.rejects(packApp(win), { code: 'running' });
    await assert.rejects(unpackApp({ system: 'win32', app, places: win.places, run: ok }), { code: 'running' });
    assert.deepEqual(fs.readdirSync(win.places.programs), ['Über nap'], 'nothing half-made is left');
  } finally {
    r.kill();
  }
});
test('somebody else’s program of that name is not removed', async () => {
  const { placesFor, unpackApp } = await import('../server/osshellpack.ts');
  const places = placesFor('win32', tmpDir('newapp-theirs'), {});
  const dir = path.join(places.programs, 'Notes');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(places.menu, { recursive: true });
  fs.writeFileSync(path.join(places.menu, 'Notes.lnk'), 'theirs');
  await unpackApp({ system: 'win32', app: { id: 'one.kriya.app.notes', name: 'Notes' }, places, run: async () => ({ ok: true, out: '' }) });
  assert.ok(fs.existsSync(dir) && fs.existsSync(path.join(places.menu, 'Notes.lnk')));
});
