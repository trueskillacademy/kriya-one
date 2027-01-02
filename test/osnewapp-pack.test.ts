import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { ICNS_TYPES, readPng, resize, toIcns, toIco, writePng, type Picture } from '../server/osnewappicon.ts';
import { cleanName, cleanWant, fileNameOf, needsMore, readAppFile, readWebFiles, slugOf } from '../server/osnewapprules.ts';
import { desktopEntry, packApp, placesFor, startCommand, windowsExe } from '../server/osshellpack.ts';
import { Data, NtExecutable, NtExecutableResource, Resource } from '../server/vendor-winres/index.js';
import { tmpDir } from './harness.ts';

// Names, the list of what a program may use, the app's files, and the packed result for each system, looked at as files.

const icon: Picture = { size: 256, data: Buffer.from(Array.from({ length: 256 * 256 }, (_, i) => [i % 256, 40, 90, 255]).flat()) };
const TINY = path.join(import.meta.dirname, 'fixtures', 'osnewapp', 'tiny.exe');
const app = (name = 'Voice notes', o: object = {}) => readAppFile({ permissions: ['microphone', 'computer-sound'], why: { microphone: 'To record <you> & "me".' }, ...o }, { name, slug: slugOf(name) });
const page = [{ rel: 'index.html', data: Buffer.from('<!doctype html><script src="app.js"></script>') }, { rel: 'js/app.js', data: Buffer.from('1') }];

describe('names', () => {
  test('odd ones become a proper id and file name, and stay as they were for people', () => {
    for (const [name, slug, file] of [
      ['Glue timer', 'glue-timer', 'Glue timer'], ['Müller & Söhne', 'muller-sohne', 'Müller & Söhne'], ['Straße', 'strasse', 'Straße'], ['../../etc/passwd', 'etc-passwd', 'etc passwd'],
      ['CON', 'con-app', 'CON app'], ['a:b*c?', 'a-b-c', 'a b c'], ['3D viewer', 'd-viewer', '3D viewer'], ['...dots...', 'dots', 'dots'], ['"; rm -rf ~', 'rm-rf', '; rm -rf ~'], ['$(id) `x`', 'id-x', '$(id) `x`'],
    ] as const) {
      assert.equal(cleanName(name), name);
      assert.equal(slugOf(name), slug, name);
      assert.equal(fileNameOf(name), file, name);
    }
    for (const n of ['ಟಿಪ್ಪಣಿ', '时间', 'Ω']) assert.match(slugOf(n), /^app-[0-9a-f]{6}$/);
    assert.notEqual(slugOf('时间'), slugOf('时钟'));
  });
  test('refused or cleaned: empty, too long, hidden characters', () => {
    for (const n of ['', '   ', '🎉', '...', 'x'.repeat(41), 7, null]) assert.throws(() => cleanName(n), { code: 'name' });
    assert.equal(cleanName('  a\n b\u202Egpj\u200b '), 'a bgpj');
    assert.throws(() => cleanWant('x'), { code: 'want' });
    assert.throws(() => cleanWant('x'.repeat(20_001)), { code: 'want' });
    assert.equal(cleanWant('a list\r\nof\u0007 things'), 'a list\nof things');
  });
  test('taken: the next free one', () => assert.equal(slugOf('Timer', (s) => s === 'timer' || s === 'timer-2'), 'timer-3'));
  test('what needs more than the ready-made program', () => {
    assert.equal(needsMore('Talk to my USB label printer'), 'USB');
    assert.equal(needsMore('A timer that also works offline'), null);
  });
});

describe('the list of what a program may use', () => {
  test('a good one: the name and id are Kriya’s own', () => {
    const a = app();
    assert.deepEqual([a.id, a.name, a.permissions], ['one.kriya.app.voice-notes', 'Voice notes', ['microphone', 'computer-sound']]);
    assert.deepEqual(readAppFile({}, { name: 'X1', slug: 'x1' }).permissions, []);
  });
  test('wrong ones are refused', () => {
    for (const [o, code] of [
      [{ permissions: ['camera'] }, 'permission'], [{ permissions: ['__proto__'] }, 'permission'], [{ permissions: [1] }, 'permission'], [{ permissions: ['files', 'files'] }, 'app_file'], [{ permissions: 'files' }, 'app_file'],
      [{ permissions: [], why: { files: 'x' } }, 'app_file'], [{ permissions: ['files'], why: { files: '' } }, 'app_file'], [{ permissions: ['files'], why: { files: 'x'.repeat(161) } }, 'app_file'],
      [{ id: 'com.apple.finder' }, 'app_file'], [{ name: 'Finder' }, 'app_file'], [{ window: { width: 1, height: 1 } }, 'app_file'], [{ window: { width: NaN, height: 500 } }, 'app_file'], [[], 'app_file'], [null, 'app_file'], ['x', 'app_file'],
    ] as [unknown, string][]) assert.throws(() => readAppFile(o, { name: 'X1', slug: 'x1' }), { code }, JSON.stringify(o));
    assert.throws(() => readAppFile({}, { name: 'X1', slug: '../x' }), { code: 'app_file' });
  });
});

describe('the app’s files', () => {
  const dir = (files: Record<string, string>) => {
    const d = tmpDir('newapp-web');
    for (const [f, t] of Object.entries(files)) fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }), fs.writeFileSync(path.join(d, f), t);
    return d;
  };
  const ok = { 'index.html': '<script src="a.js"></script><a href="https://x.org">x</a>', 'a.js': '1' };
  test('plain files, in order; hidden ones stay out', () => assert.deepEqual(readWebFiles(dir({ ...ok, 'img/b.png': 'x', '.env': 'secret' })).map((f) => f.rel), ['a.js', 'img/b.png', 'index.html']));
  test('refused', () => {
    for (const [files, code] of [
      [{ 'a.js': '1' }, 'files'], [{ ...ok, 'run.exe': 'x' }, 'files'], [{ ...ok, 'aux.js': 'x' }, 'files'],
      [{ 'index.html': '<script src="https://cdn.x/a.js"></script>' }, 'outside'], [{ 'index.html': '<link href=//cdn.x/a.css>' }, 'outside'], [{ 'index.html': '<script>alert(1)</script>' }, 'inline'], [{ 'index.html': '<b onclick="x()">' }, 'inline'],
    ] as [Record<string, string>, string][]) assert.throws(() => readWebFiles(dir(files)), { code }, JSON.stringify(files));
    const d = dir(ok);
    fs.symlinkSync('/etc/passwd', path.join(d, 'p.txt'));
    assert.throws(() => readWebFiles(d), { code: 'files' });
    assert.throws(() => readWebFiles(dir(ok), { files: 1, bytes: 1e6 }), { code: 'files' });
  });
});

describe('the icon', () => {
  test('there and back, smaller, and in the two systems’ files', () => {
    assert.deepEqual(readPng(writePng(icon)), icon);
    const small = resize(icon, 16);
    assert.deepEqual([small.data.length, small.data[1], small.data[3]], [16 * 16 * 4, 40, 255]);
    const ico = toIco(icon);
    assert.equal(ico.readUInt16LE(4), 7);
    const at = ico.readUInt32LE(6 + 16 * 2 + 12);
    assert.equal(readRaw(ico.subarray(at)), 32);
    const icns = toIcns(icon);
    assert.equal(icns.readUInt32BE(4), icns.length);
    const types: string[] = [];
    for (let i = 8; i < icns.length; i += icns.readUInt32BE(i + 4)) types.push(icns.toString('latin1', i, i + 4));
    assert.deepEqual(types, ICNS_TYPES.map((t) => t[0]));
  });
  const readRaw = (b: Buffer) => b.readUInt32BE(16);
  test('anything else is refused', () => {
    const good = writePng(icon);
    const broken = Buffer.from(good);
    broken[good.length - 30]! ^= 1;
    for (const b of [Buffer.from('x'), good.subarray(0, 200), broken, Buffer.alloc(100), writePng({ size: 8, data: Buffer.alloc(256) })]) assert.throws(() => readPng(b), /not a picture/);
  });
});

describe('packed', () => {
  const shell = () => {
    const f = path.join(tmpDir('newapp-shell'), 'shell');
    fs.writeFileSync(f, 'the program');
    return f;
  };
  const tree = (d: string): string[] => fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(d, path.join(e.parentPath, e.name))).sort();
  const places = (home = tmpDir('newapp-home')) => ({ home, ...{ mac: placesFor('darwin', home, {}), win: placesFor('win32', home, {}), linux: placesFor('linux', home, {}) } });

  test('Mac: a bundle with its own name, id, icon and questions; signed last; the program unchanged', async () => {
    const at = places();
    const ran: string[][] = [];
    let atSigning: string[] = [];
    const a = app('Müller’s <notes>');
    const r = await packApp({ system: 'darwin', shell: shell(), app: a, files: page, icon, places: at.mac, run: async (f, x) => (ran.push([f, ...x]), (atSigning = tree(x.at(-1)!)), { ok: true, out: '' }) });
    assert.equal(r.path, path.join(at.home, 'Applications', 'Müller’s notes.app'));
    assert.deepEqual(startCommand('darwin', r.open), ['/usr/bin/open', [r.path]]);
    assert.deepEqual(tree(r.path), ['Contents/Info.plist', 'Contents/MacOS/muller-s-notes', 'Contents/PkgInfo', 'Contents/Resources/app/app.json', 'Contents/Resources/app/icon.png', 'Contents/Resources/app/web/index.html', 'Contents/Resources/app/web/js/app.js', 'Contents/Resources/icon.icns']);
    assert.deepEqual(atSigning, tree(r.path), 'every file was in when it was signed');
    assert.deepEqual(ran.map((x) => x.slice(0, 4)), [['/usr/bin/codesign', '--force', '--sign', '-'], ['/usr/bin/codesign', '--verify', '--strict', ran[1]!.at(-1)!]]);
    assert.equal(fs.readFileSync(path.join(r.path, 'Contents/MacOS/muller-s-notes'), 'utf8'), 'the program');
    assert.ok(fs.statSync(path.join(r.path, 'Contents/MacOS/muller-s-notes')).mode & 0o111);
    const plist = fs.readFileSync(path.join(r.path, 'Contents/Info.plist'), 'utf8');
    for (const s of ['<string>Müller’s &lt;notes&gt;</string>', '<string>one.kriya.app.muller-s-notes</string>', '<key>NSMicrophoneUsageDescription</key>\n  <string>To record &lt;you&gt; &amp; &quot;me&quot;.</string>', '<key>NSAudioCaptureUsageDescription</key>']) assert.ok(plist.includes(s), s);
    const none = await packApp({ system: 'darwin', shell: shell(), app: readAppFile({}, { name: 'Timer', slug: 'timer' }), files: page, icon, places: at.mac, run: async () => ({ ok: true, out: '' }) });
    assert.doesNotMatch(fs.readFileSync(path.join(none.path, 'Contents/Info.plist'), 'utf8'), /UsageDescription/, 'not listed: the Mac itself refuses');
  });
  test('Mac: signing fails: said why, nothing is left, the earlier version stays', async () => {
    const at = places();
    const go = (ok: boolean, out = '') => packApp({ system: 'darwin', shell: shell(), app: app(), files: page, icon, places: at.mac, run: async () => ({ ok, out }) });
    const first = await go(true);
    await assert.rejects(go(false, 'error: the codesign_allocate helper tool cannot be found or used'), { code: 'signing', message: /Command Line Tools/ });
    assert.deepEqual(fs.readdirSync(at.mac.programs), ['Voice notes.app']);
    assert.ok(fs.existsSync(first.path));
  });
  test('Windows: the icon and the names are in the .exe, its code is not touched, and again over an earlier one', async () => {
    const at = places();
    const ran: any[] = [];
    const go = () => packApp({ system: 'win32', shell: TINY, app: app('Größe "x"'), files: page, icon, places: at.win, run: async (f, x, env) => (ran.push({ f, x, env }), { ok: true, out: '' }) });
    const r = await go();
    assert.deepEqual(tree(r.path), ['Größe x.exe', 'app/app.json', 'app/icon.png', 'app/web/index.html', 'app/web/js/app.js']);
    const read = (b: Buffer) => NtExecutableResource.from(NtExecutable.from(b)).entries;
    const res = read(fs.readFileSync(r.open));
    const v = Resource.VersionInfo.fromEntries(res)[0];
    assert.deepEqual([v.getStringValues(v.getAllLanguagesForStringValues()[0]).FileDescription, v.getStringValues(v.getAllLanguagesForStringValues()[0]).OriginalFilename], ['Größe "x"', 'Größe x.exe']);
    assert.equal(Resource.IconGroupEntry.fromEntries(res)[0].icons.length, 7);
    const text = (b: Buffer) => Buffer.from(NtExecutable.from(b).getAllSections().find((s: any) => s.info.name === '.text').data);
    assert.ok(text(fs.readFileSync(r.open)).equals(text(fs.readFileSync(TINY))));
    assert.doesNotMatch(ran[0].x.join(' '), /Größe/, 'no name inside the script');
    assert.equal(ran[0].env.KRIYA_EXE, r.open);
    await go();
    assert.deepEqual(fs.readdirSync(at.win.programs), ['Größe x']);
    const twice = windowsExe(windowsExe(fs.readFileSync(TINY), app('One'), icon, 'One'), app('Two'), icon, 'Two');
    const names = Resource.VersionInfo.fromEntries(read(twice));
    assert.deepEqual([names.length, names[0].getStringValues(names[0].getAllLanguagesForStringValues()[0]).ProductName, Resource.IconGroupEntry.fromEntries(read(twice)).length], [1, 'Two', 1]);
    assert.ok(Data.IconFile);
  });
  test('Linux: a folder and a start entry that can’t be broken out of', async () => {
    const at = places();
    const r = await packApp({ system: 'linux', shell: shell(), app: app(), files: page, icon, places: at.linux });
    assert.equal(r.open, path.join(at.linux.programs, 'voice-notes', 'voice-notes'));
    assert.match(fs.readFileSync(path.join(at.linux.menu, 'one.kriya.app.voice-notes.desktop'), 'utf8'), /^Name=Voice notes$/m);
    assert.match(fs.readFileSync(path.join(at.linux.menu, 'one.kriya.app.voice-notes.desktop'), 'utf8'), /^StartupWMClass=voice-notes$/m, 'as its window says it (try/linux.mjs)');
    assert.match(desktopEntry(app(), '/a/$(x)`"%u', '/i.png'), /^Exec="\/a\/\\\\\$\(x\)\\\\`\\\\"%%u"$/m);
  });
  test('somebody else’s program of the same name is never replaced', async () => {
    const at = places();
    fs.mkdirSync(path.join(at.mac.programs, 'Voice notes.app'), { recursive: true });
    await assert.rejects(packApp({ system: 'darwin', shell: shell(), app: app(), files: page, icon, places: at.mac, run: async () => ({ ok: true, out: '' }) }), { code: 'name_taken' });
    assert.deepEqual(fs.readdirSync(path.join(at.mac.programs, 'Voice notes.app')), []);
  });
});

test('the sample "Voice notes" passes the same checks as every app', () => {
  const dir = path.join(import.meta.dirname, '..', 'native-shell', 'sample');
  const app = readAppFile(JSON.parse(fs.readFileSync(path.join(dir, 'native.json'), 'utf8')), { name: 'Voice notes', slug: 'voice-notes' });
  assert.ok('microphone' in app.permissions || (app.permissions as any).includes?.('microphone'));
  assert.deepEqual(readWebFiles(path.join(dir, 'web')).map((f) => f.rel).sort(), ['app.js', 'index.html', 'style.css']);
});
