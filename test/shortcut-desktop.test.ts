// SHORTCUT1: a shortcut to an app made in Kriya, written by Kriya's desktop program (desktop/shortcut.mjs) with a fake
// Electron: what is accepted, what is asked, what is in the file, and that nothing is ever written over.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

const S: any = await import('../desktop/shortcut.mjs' as any);
const page: any = await import('../web/universe/newapp/desktop.js' as any);

const LOCAL = { mode: 'local', port: 8810, canvasPort: 8910, base: 'http://127.0.0.1:8810/' };
const REMOTE = { mode: 'remote', url: 'https://kriya.example:18814', origin: 'https://kriya.example:18814', canvasOrigin: 'https://kriya.example:18914' };
const AT = 'http://127.0.0.1:8810/window/packing-list/';
const NAMES: [string, string][] = [
  ['Packing list', 'Packing list'],
  ['Anna\'s "best" list', 'Anna\'s best list'],
  ['a/b\\c:d*e?f<g>h|i', 'a b c d e f g h i'],
  ['../../etc/passwd', 'etc passwd'],
  ['x\nExec=rm -rf ~', 'xExec=rm -rf ~'],
  ['आज की सूची', 'आज की सूची'],
  ['買い物リスト', '買い物リスト'],
  ['قائمة \u202Etxt.exe', 'قائمة txt.exe'],
  ['🎒 Bag', '🎒 Bag'],
  ['CON', 'CON app'],
  ['com¹.txt', 'com¹.txt app'],
  ['...', 'App app'],
  ['end. ', 'end'],
  ['$(reboot) `id` %U', '$(reboot) `id` %U'],
  ['🎒'.repeat(300), '🎒'.repeat(60)],
];

describe('SHORTCUT1: the name and the address', () => {
  test('odd names become good file names, the same in the page and in the desktop program', () => {
    for (const [name, want] of NAMES) {
      assert.equal(S.fileName(name), want, name);
      assert.equal(page.shortcut('mac', { name, url: AT }).file, `${want}.webloc`, name);
      assert.ok(Buffer.byteLength(`${want} (19).desktop`) <= 255, 'not too long for a disk');
    }
  });
  test('only an app’s own window of the Kriya that is shown', () => {
    assert.deepEqual(S.checked({ name: 'A', url: AT }, LOCAL), { name: 'A', slug: 'packing-list', url: AT });
    assert.equal(S.checked({ name: 'A', url: 'https://kriya.example:18814/window/x/' }, REMOTE).slug, 'x');
    const no = ['https://evil.example/window/x/', 'http://127.0.0.1:8811/window/x/', 'http://127.0.0.1:8910/window/x/', 'http://127.0.0.1:8810/', 'http://127.0.0.1:8810/setup', 'http://127.0.0.1:8810/window/x', 'http://127.0.0.1:8810/window/x/y', 'http://127.0.0.1:8810/window/X/', 'http://127.0.0.1:8810/window/x%20y/',
      'http://127.0.0.1:8810/window/../setup/', `${AT}?key=1`, `${AT}#a`, 'http://me:pw@127.0.0.1:8810/window/x/', 'javascript:alert(1)', 'file:///etc/passwd', 'http://127.0.0.1:8810.evil.example/window/x/', '', `http://127.0.0.1:8810/window/${'x'.repeat(600)}/`];
    for (const url of no) assert.equal(S.checked({ name: 'A', url }, LOCAL), null, url);
    assert.equal(S.checked({ name: 'A', url: AT }, REMOTE), null, 'another Kriya');
    assert.equal(S.checked({ name: 'A', url: AT }, { mode: 'picker' }), null);
    for (const asked of [null, {}, { name: 'A' }, { name: ' ', url: AT }, { name: 'x'.repeat(2001), url: AT }, { name: ['A'], url: AT }, { name: 'A', url: { toString: () => AT } }]) assert.equal(S.checked(asked, LOCAL), null);
  });
});

describe('SHORTCUT1: the file', () => {
  test('Linux: one command with the address, whatever the name; the system’s own check accepts it', (t) => {
    const dir = tmpDir('shortcut-');
    for (const [name] of NAMES) {
      const a = S.checked({ name, url: AT }, LOCAL);
      const f = S.shortcutFile('linux', { ...a, icon: '/home/a b/icon.png' });
      assert.deepEqual(f.text.split('\n').filter((l: string) => /^(Exec|Icon|Type)/.test(l)), ['Type=Application', `Exec=xdg-open ${AT}`, 'Icon=/home/a b/icon.png']);
      fs.writeFileSync(path.join(dir, 'a.desktop'), f.text);
      const r = spawnSync('desktop-file-validate', [path.join(dir, 'a.desktop')], { encoding: 'utf8' });
      if (!r.error) assert.equal(r.status, 0, `${name}: ${r.stdout}`);
    }
  });
  test('Mac: a property list with the address', () => {
    const f = S.shortcutFile('darwin', { name: 'A', url: AT });
    assert.equal(f.ext, '.webloc');
    assert.equal(f.text, page.shortcut('mac', { name: 'A', url: AT }).text);
    const r = spawnSync('python3', ['-c', 'import plistlib,sys;print(plistlib.loads(sys.stdin.buffer.read())["URL"])'], { input: f.text, encoding: 'utf8' });
    if (!r.error) assert.equal(r.stdout.trim(), AT);
  });
  test('Windows: the address and the icon; a folder with other letters is left out', () => {
    assert.equal(S.shortcutFile('win32', { name: 'A', url: AT, icon: 'C:\\Users\\a b\\i.ico' }).text, `[InternetShortcut]\r\nURL=${AT}\r\nIconFile=C:\\Users\\a b\\i.ico\r\nIconIndex=0\r\n`);
    assert.equal(S.shortcutFile('win32', { name: 'A', url: AT, icon: 'C:\\Users\\Jürgen\\i.ico' }).text, `[InternetShortcut]\r\nURL=${AT}\r\n`);
    const i = S.ico(Buffer.from('PNG'));
    assert.deepEqual([i.readUInt16LE(2), i.readUInt16LE(4), i.readUInt32LE(14), i.readUInt32LE(18), i.subarray(22).toString()], [1, 1, 3, 22, 'PNG']);
  });
  test('nothing is written over, not even through a link; the same one again is enough', () => {
    const dir = tmpDir('shortcut-');
    const f = S.shortcutFile('linux', { name: 'A', url: AT });
    fs.writeFileSync(path.join(dir, 'A.desktop'), 'mine');
    fs.writeFileSync(path.join(dir, 'secret'), 'secret');
    fs.symlinkSync(path.join(dir, 'secret'), path.join(dir, 'A (2).desktop'));
    assert.equal(S.place(dir, 'A', f), path.join(dir, 'A (3).desktop'));
    assert.equal(S.place(dir, 'A', f), path.join(dir, 'A (3).desktop'));
    assert.equal(fs.readFileSync(path.join(dir, 'A.desktop'), 'utf8'), 'mine');
    assert.equal(fs.readFileSync(path.join(dir, 'secret'), 'utf8'), 'secret');
    assert.equal(fs.statSync(path.join(dir, 'A (3).desktop')).mode & 0o111, 0o111);
    assert.throws(() => S.place(path.join(dir, 'none'), 'A', f), { code: 'ENOENT' });
  });
});

describe('SHORTCUT1: asking', () => {
  const setup = (o: { platform?: string; answer?: number; status?: number; allowed?: boolean; empty?: boolean; desktop?: string; gate?: Promise<void> } = {}) => {
    const dir = tmpDir('shortcut-');
    const desktop = o.desktop ?? path.join(dir, 'Desktop');
    if (!o.desktop) fs.mkdirSync(desktop);
    const s = { dir, desktop, asked: [] as any[], fetched: [] as string[], ran: [] as string[][], files: () => fs.readdirSync(desktop), put: null as any };
    const pic = { isEmpty: () => !!o.empty, resize: () => pic, toPNG: () => Buffer.from('PNG') };
    const call = S.installShortcut(
      { app: { name: 'Kriya One', getPath: (k: string) => (k === 'desktop' ? desktop : path.join(dir, 'data')) }, ipcMain: { handle() {} }, nativeImage: { createFromBuffer: () => pic }, dialog: { showMessageBox: async (_w: any, m: any) => (s.asked.push(m), await o.gate, { response: o.answer ?? 0 }) } },
      { target: () => LOCAL, allowed: () => o.allowed ?? true, owner: () => null, log() {}, platform: o.platform ?? 'linux', run: async (c: string, a: string[]) => { s.ran.push([c, ...a]); throw new Error('no gio here'); } },
    );
    const session = { fetch: async (u: string) => (s.fetched.push(u), new Response('PNG', { status: o.status ?? 200, headers: { 'content-type': 'image/png' } })) };
    s.put = (asked: any) => call({ sender: { session } }, asked);
    return s;
  };
  for (const [platform, file] of [['linux', 'Packing list.desktop'], ['darwin', 'Packing list.webloc'], ['win32', 'Packing list.url']] as const)
    test(`${platform}: yes puts one file there; a system that can’t mark it as trusted does not matter`, async () => {
      const s = setup({ platform });
      assert.deepEqual(await s.put({ name: 'Packing list', url: AT, text: 'x', path: '/etc/x', icon: 'file:///etc/passwd' }), { ok: true });
      assert.deepEqual(s.files(), [file]);
      assert.match(s.asked[0].message, /Packing list/);
      assert.ok(s.asked[0].detail.includes(AT), 'the person sees the address');
      assert.deepEqual(s.fetched, [`${AT}icon-512.png`]);
      assert.equal(s.ran.length, platform === 'linux' ? 2 : 0);
    });
  test('no, a refused address, another page, no such app: nothing is written', async () => {
    let s = setup({ answer: 1 });
    assert.deepEqual(await s.put({ name: 'A', url: AT }), { ok: false, cancelled: true });
    assert.deepEqual(s.files(), []);
    for (const [o, url, asks] of [[{}, 'https://evil.example/window/x/', 0], [{ allowed: false }, AT, 0], [{ status: 404 }, AT, 1], [{ empty: true }, AT, 1]] as const) {
      s = setup(o);
      const r = await s.put({ name: 'A', url });
      assert.ok(!r.ok && r.error, JSON.stringify(r));
      assert.deepEqual([s.files(), s.asked.length, s.fetched.length], [[], 0, asks]);
      assert.ok(!fs.existsSync(path.join(s.dir, 'data')));
    }
  });
  test('one question at a time; no desktop folder is said plainly', async () => {
    let free = () => {};
    const s = setup({ gate: new Promise<void>((ok) => (free = ok)) });
    const first = s.put({ name: 'A', url: AT });
    assert.match((await s.put({ name: 'B', url: AT })).error, /already asking/);
    free();
    assert.ok((await first).ok);
    assert.match((await setup({ desktop: '/nowhere/Desktop' }).put({ name: 'A', url: AT })).error, /no desktop folder/);
  });
});
