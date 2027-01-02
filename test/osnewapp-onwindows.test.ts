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
test('another program’s Start menu entry of the same name: not replaced, and not deleted', async () => {
  const { packApp, placesFor, unpackApp } = await import('../server/osshellpack.ts');
  const { readAppFile } = await import('../server/osnewapprules.ts');
  const places = placesFor('win32', tmpDir('newapp-same-name'), {});
  const link = path.join(places.menu, 'Notes.lnk');
  /** As in a real link, the folder stands in it in Windows' own letters. */
  const wide = (s: string) => Buffer.concat([Buffer.alloc(80), Buffer.from(s, 'utf16le')]);
  const theirs = wide('C:\\Users\\Me\\AppData\\Local\\Programs\\Notes\\Notes.exe');
  fs.mkdirSync(places.menu, { recursive: true });
  fs.writeFileSync(link, theirs);
  const app = readAppFile({ permissions: [] }, { name: 'Notes', slug: 'notes' });
  const run = async (_: string, __: string[], env?: Record<string, string>) => (env && fs.writeFileSync(env.KRIYA_LINK!, wide(`C:\\Users\\Me\\AppData\\Local\\Programs\\Kriya apps\\Notes`)), { ok: true, out: '' });
  const pack = () => packApp({ system: 'win32', shell: path.join(import.meta.dirname, 'fixtures', 'osnewapp', 'tiny.exe'), app, files: [{ rel: 'index.html', data: Buffer.from('x') }], icon: { size: 256, data: Buffer.alloc(256 * 256 * 4, 90) }, places, run });
  await assert.rejects(pack(), { code: 'name_taken', message: /Notes.*another name/ });
  assert.ok(fs.readFileSync(link).equals(theirs));
  assert.equal(fs.existsSync(path.join(places.programs, 'Notes')), false, 'nothing is made');
  const remove = () => unpackApp({ system: 'win32', app, places, run });
  await remove(); // the person deleted our folder by hand, and another program has the name now
  assert.ok(fs.readFileSync(link).equals(theirs));
  fs.rmSync(link);
  const made = await pack();
  await pack(); // a change: its own entry is no hindrance
  fs.rmSync(made.path, { recursive: true }); // by hand: what is left is ours, so it is made anew, and it goes
  await pack();
  fs.rmSync(made.path, { recursive: true });
  await remove();
  assert.deepEqual(fs.readdirSync(places.menu), []);
});

test('the Start menu entry, notifications, and a person whose name has spaces and other letters', async () => {
  const { packApp, placesFor, unpackApp } = await import('../server/osshellpack.ts');
  const { readAppFile } = await import('../server/osnewapprules.ts');
  const home = path.join(tmpDir('newapp-names'), 'Łukasz van den Berg');
  const places = placesFor('win32', home, { LOCALAPPDATA: path.join(home, 'AppData', 'Local'), APPDATA: path.join(home, 'AppData', 'Roaming') });
  const ran: { file: string; args: string[]; env?: Record<string, string> }[] = [];
  let empty = Buffer.alloc(0);
  const run = async (file: string, args: string[], env?: Record<string, string>) => {
    ran.push({ file, args, env });
    if (env) empty = fs.readFileSync(path.join(env.KRIYA_MENU!, env.KRIYA_TMP!)), fs.writeFileSync(path.join(env.KRIYA_MENU!, env.KRIYA_TMP!), 'broke off'), fs.writeFileSync(env.KRIYA_LINK!, 'link');
    return { ok: true, out: '' };
  };
  const pack = (permissions: string[]) => packApp({ system: 'win32', shell: path.join(import.meta.dirname, 'fixtures', 'osnewapp', 'tiny.exe'), app: readAppFile({ permissions }, { name: '时间 & "co"', slug: 'time' }), files: [{ rel: 'index.html', data: Buffer.from('x') }], icon: { size: 256, data: Buffer.alloc(256 * 256 * 4, 90) }, places, run });
  const r = await pack(['notifications']);
  const [link, ...reg] = ran;
  assert.match(link!.file, /powershell\.exe$/);
  assert.doesNotMatch(link!.args.join(' '), /时间|Łukasz|"/, 'no name and no quote inside the script');
  assert.match(link!.env!.KRIYA_TMP!, /^[\x20-\x7e]+\.lnk$/);
  assert.equal(empty.subarray(0, 20).toString('hex'), '4c0000000114020000000000c000000000000046', 'an empty link is there for Explorer to fill in');
  assert.equal(empty.length, 80);
  assert.doesNotMatch(link!.args.join(' '), /WScript/, 'it can’t write into the folder of a person called Łukasz');
  assert.deepEqual([link!.env!.KRIYA_EXE, link!.env!.KRIYA_DIR], [r.open, r.path]);
  assert.deepEqual(fs.readdirSync(places.menu), ['时间 & co.lnk']);
  assert.deepEqual(reg.map((x) => [x.args[0], x.args[1], x.args[3], x.args[7]]), [['add', 'HKCU\\Software\\Classes\\AppUserModelId\\one.kriya.app.time', 'DisplayName', '时间 & "co"'], ['add', 'HKCU\\Software\\Classes\\AppUserModelId\\one.kriya.app.time', 'IconUri', path.join(r.path, 'app', 'icon.png')]]);
  ran.length = 0;
  await unpackApp({ system: 'win32', app: { id: 'one.kriya.app.time', name: '时间 & "co"' }, places, run });
  assert.deepEqual(ran.map((x) => x.args.slice(0, 2)), [['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'], ['delete', 'HKCU\\Software\\Classes\\AppUserModelId\\one.kriya.app.time']]);
  assert.deepEqual([fs.readdirSync(places.menu), fs.readdirSync(places.programs)], [[], []]);
  await pack([]);
  assert.equal(ran.filter((x) => x.args[0] === 'add').length, 0, 'an app without notifications is not entered');
});
