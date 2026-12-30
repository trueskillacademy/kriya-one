import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// An app of "Add New App" on the person's own desktop (APPDESK1): the manifest, the icons, what is added when a web app is
// published, and that an app never gets an address outside its own. No browser here (appdesk-browser.test.ts).

const HOME = tmpDir('appdesk-');
const { fakeNewApp } = await import('./osnewapp-fake.ts');
const f = await fakeNewApp({ home: HOME });
const D = await import('../server/appdesk.ts');
const { readPng, writePng } = await import('../server/osnewappicon.ts');
after(() => f.close());

const picture = (size: number, rgba: number[], hole = 0) => {
  const data = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) data.set(x < hole && y < hole ? [0, 0, 0, 0] : rgba, (y * size + x) * 4);
  return { size, data };
};
const png = `data:image/png;base64,${writePng(picture(64, [200, 40, 60, 255])).toString('base64')}`;
const icon = { glyph: 'check', colour: 'sea', png };
async function made(kind: string, name: string) {
  const r = await f.call('create', { kind, want: 'An offline list for me alone that stays in the browser, no sign-in.', name, icon });
  assert.equal(r.status, 200, JSON.stringify(r));
  let a = await f.until(r.app.id, 'building', 'asking');
  if (a.state === 'asking') {
    f.publish.acceptAppWizard({ app_id: path.basename(f.publish.getApp(a.id)?.folder ?? a.id), title: name } as any);
    a = await f.until(r.app.id, 'building');
  }
  f.job.good();
  f.job.end('done');
  return f.until(r.app.id, 'ready');
}

describe('the manifest of an app’s own window', () => {
  const m = D.windowManifest({ slug: 'packing-list', name: 'Packing list', at: 'abc123', colour: '#C8283C' });
  test('its own id, start and scope, all three inside its own address', () => {
    assert.equal(m.id, '/window/packing-list/');
    assert.equal(m.start_url, m.id);
    assert.equal(m.scope, m.id);
    assert.equal(m.display, 'standalone');
    assert.equal(m.name, 'Packing list');
  });
  test('192 and 512 as they are, and one that may be cut to a shape; each inside the same address', () => {
    assert.deepEqual(m.icons.map((i) => [i.sizes, i.purpose]), [['192x192', 'any'], ['512x512', 'any'], ['512x512', 'maskable']]);
    for (const i of m.icons) assert.ok(i.src.startsWith('/window/packing-list/icon-') && i.type === 'image/png', i.src);
  });
  test('a long name is shortened under the icon only; a name is never code', () => {
    const l = D.windowManifest({ slug: 'a-b', name: 'A very long name for an app', at: 'x', colour: '#000000' });
    assert.equal(l.name, 'A very long name for an app');
    assert.ok([...l.short_name].length <= 12, l.short_name);
    const page = D.windowPage({ slug: 'a-b', name: '"><script>alert(1)</script>', at: 'x', colour: '#000000' }, 'T'.repeat(32));
    assert.ok(!page.includes('<script>alert'), page);
  });
});

describe('the icon that may be cut to a shape', () => {
  test('fills its corners with the icon’s own colour, the picture small enough to stay whole', () => {
    const p = D.maskable(picture(512, [200, 40, 60, 255], 90));
    assert.equal(p.size, 512);
    for (const i of [0, 511, 511 * 512, 512 * 512 - 1]) assert.deepEqual([...p.data.subarray(i * 4, i * 4 + 4)], [200, 40, 60, 255]);
    for (let i = 3; i < p.data.length; i += 4) if (p.data[i] !== 255) assert.fail('see-through');
  });
  test('a picture with nothing in it does not break it', () => assert.equal(D.maskable(picture(64, [0, 0, 0, 0])).size, 512));
});

describe('added when a web app is published', () => {
  const entries = (o: Record<string, string>) => Object.entries(o).map(([webPath, t]) => ({ webPath, absPath: `/x${webPath}`, data: Buffer.from(t) }));
  const app = { name: 'Sign-up', png: writePng(picture(256, [10, 90, 200, 255])), at: 'v1' };
  const of = (l: { webPath: string; data?: Buffer }[], p: string) => l.find((e) => e.webPath === p)?.data;
  test('a page without one gets a manifest, three icons and the link', () => {
    const l = D.withWebManifest(entries({ '/index.html': '<!doctype html><html><head><title>x</title></head><body>hi</body></html>' }), app);
    const m = JSON.parse(of(l, '/app.webmanifest')!.toString());
    assert.deepEqual([m.id, m.start_url, m.scope, m.display, m.name], ['/', '/', '/', 'standalone', 'Sign-up']);
    for (const i of m.icons) {
      const file = of(l, i.src.split('?')[0]);
      assert.equal(readPng(file!).size, Number(i.sizes.split('x')[0]), i.src);
    }
    assert.match(of(l, '/index.html')!.toString(), /<head>\n<link rel="manifest" href="\/app\.webmanifest">/);
  });
  test('a page without a <head> gets the link too, after its first lines', () => {
    const l = D.withWebManifest(entries({ '/index.html': '<!doctype html><h1>x</h1>' }), app);
    assert.equal(of(l, '/index.html')!.toString(), '<!doctype html>\n<link rel="manifest" href="/app.webmanifest"><h1>x</h1>');
  });
  test('its own manifest is kept, byte for byte', () => {
    const before = entries({ '/index.html': '<head><link href=own.webmanifest rel="manifest"></head>', '/own.webmanifest': '{"name":"Mine"}' });
    assert.deepEqual(D.withWebManifest(before, app), before);
  });
  test('its own that the page forgot to name is named, not replaced', () => {
    const l = D.withWebManifest(entries({ '/index.html': '<head></head>', '/site.webmanifest': '{"name":"Mine"}' }), app);
    assert.equal(of(l, '/app.webmanifest'), undefined);
    assert.match(of(l, '/index.html')!.toString(), /href="\/site\.webmanifest"/);
  });
  test('one that is only named in a comment, or is not there, does not count', () => {
    for (const head of ['<!-- <link rel="manifest" href="own.webmanifest"> -->', '<link rel="manifest" href="gone.webmanifest">']) {
      const l = D.withWebManifest(entries({ '/index.html': `<head>${head}</head>` }), app);
      const html = of(l, '/index.html')!.toString().replace(/<!--.*?-->/g, '');
      assert.deepEqual([...html.matchAll(/rel="manifest" href="([^"]+)"/g)].map((x) => x[1]), ['/app.webmanifest']);
    }
  });
  test('manifest.json is not published; if the page names it as its web manifest, only what a browser reads goes online', () => {
    const own = { name: 'Mine', start_url: './', icons: [], publish: { projectId: 'secret-project' }, secrets: ['X'] };
    const l = D.withWebManifest(entries({ '/index.html': '<head><link rel="manifest" href="manifest.json"></head>' }), app, own);
    assert.deepEqual(JSON.parse(of(l, '/manifest.json')!.toString()), { name: 'Mine', start_url: './', icons: [] });
    assert.equal(of(l, '/app.webmanifest'), undefined);
  });
  test('what is added is part of what the user approves: another icon is another checksum, and each added file is in it', async () => {
    await made('web', 'Signup');
    const folder = f.publish.getApp('signup')!.folder;
    const scan = () => f.publish.scanDeployFolder(folder);
    const one = scan();
    const added = one.files.filter((e: any) => /^\/app[.-]/.test(e.webPath) || e.webPath === '/index.html');
    assert.ok(added.length >= 5, 'the manifest, three icons, the page: ' + added.map((e: any) => e.webPath));
    assert.equal(scan().fingerprint, one.fingerprint, 'the same again');
    const own = f.publish.deployHooks.files;
    try {
      const change = (webPath: string) => (at: string, l: any[]) => own!(at, l).map((e) => (e.webPath === webPath ? { ...e, data: Buffer.concat([e.data!, Buffer.from(' ')]) } : e));
      for (const e of added) {
        f.publish.deployHooks.files = change(e.webPath);
        assert.notEqual(scan().fingerprint, one.fingerprint, `${e.webPath} changed after the approval`);
      }
      f.publish.deployHooks.files = undefined;
      assert.notEqual(scan().fingerprint, one.fingerprint, 'nothing added');
    } finally {
      f.publish.deployHooks.files = own;
    }
  });
});

describe('with real apps', () => {
  let web: any;
  let desk: any;
  before(async () => {
    desk = await made('desk', 'Packing list');
    web = await made('web', 'Workshop');
  });
  test('the page hears where each can be put: a Kriya app at its window, a web app only once it is online', async () => {
    assert.deepEqual(desk.put, { at: '/window/packing-list/' });
    assert.deepEqual(web.put, { at: null });
    const app = f.publish.getApp('workshop')!;
    const live = (o: object) => fs.writeFileSync(path.join(app.folder, 'app.json'), JSON.stringify({ ...app, ...o, updatedAt: '2999-01-01T00:00:00.000Z' }));
    live({ liveUrl: 'https://workshop.example.test', deployTarget: 'firebase' });
    assert.deepEqual((await f.app(web.id)).put, { at: 'https://workshop.example.test/' });
    live({ liveUrl: 'http://127.0.0.1:18996', deployTarget: 'emulator' });
    assert.deepEqual((await f.app(web.id)).put, { at: null }, 'a trial on this computer is not online');
    live({});
  });
  test('publishing scans the folder and finds the manifest in it, the same each time; the folder itself is untouched', () => {
    const folder = f.publish.getApp('workshop')!.folder;
    const before = fs.readdirSync(folder).sort();
    const a = f.publish.scanDeployFolder(folder);
    assert.ok(a.files.some((e) => e.webPath === '/app.webmanifest'));
    assert.equal(a.fileCount, a.files.length);
    assert.equal(a.totalBytes, a.files.reduce((n, e) => n + e.data!.length, 0));
    assert.equal(f.publish.scanDeployFolder(folder).fingerprint, a.fingerprint);
    assert.deepEqual(fs.readdirSync(folder).sort(), before);
  });
  test('another icon is another version, so the approval is for what goes online', async () => {
    const folder = f.publish.getApp('workshop')!.folder;
    const was = f.publish.scanDeployFolder(folder).fingerprint;
    await f.call('icon/pick', { id: web.id, icon: { ...icon, png: `data:image/png;base64,${writePng(picture(64, [1, 200, 3, 255])).toString('base64')}` } });
    assert.notEqual(f.publish.scanDeployFolder(folder).fingerprint, was);
  });
  test('a folder that is not from Add New App is published as it is', () => {
    const folder = path.join(HOME, 'workspaces', 'other');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'index.html'), '<h1>x</h1>');
    assert.deepEqual(f.publish.scanDeployFolder(folder).files.map((e) => e.webPath), ['/index.html']);
  });
  test('a window only for a finished Kriya app made here', () => {
    assert.equal(D.windowApp('packing-list')?.name, 'Packing list');
    for (const s of ['workshop', 'other', 'vscode', '../x', '']) assert.equal(D.windowApp(s), null, s);
  });
});
