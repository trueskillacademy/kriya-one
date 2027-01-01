import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import { CHROME, needsChromium } from './fixtures.ts';
import { freePort, tmpDir } from './harness.ts';

// A Kriya desktop app in a window of its own, with the real server and really installed in Chromium beside Kriya itself
// (server/appdesk.ts, APPDESK1): both stay two apps, the app works in its window and hears of changes, and nothing of it can be
// read without the sign-in or by a page that is not Kriya's. APPDESK_SHOTS=<folder> keeps pictures.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-appdesk-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://localhost:${PORT}`;
const PASSWORD = 'a password for the test';
const SHOTS = process.env.APPDESK_SHOTS;
const SOCKET = `upa-test-appdesk-${PORT}`;
const AT = '/window/packing-list/';

let server: ChildProcess;
let out = '';
let ctx: BrowserContext;
let page: Page;
let cdp: CDPSession;
let cookie = '';
const nav = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };

async function start() {
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(UPA|KRIYA)_/.test(k)));
  Object.assign(env, { HOME: ROOT, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_NATIVE_GUARD: 'off', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET });
  out = '';
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((ok, no) => {
    server.stdout!.on('data', (d) => (out += d).includes('upa: http') && ok());
    server.once('exit', (c) => no(new Error(`server exited ${c}: ${out}`)));
  });
}
const stop = () => new Promise<void>((ok) => (server.once('exit', () => ok()), server.kill()));
/** Not fetch(): that sets Sec-Fetch-* itself, and they are what is tried here. */
const get = (p: string, headers: Record<string, string> = {}, o: { method?: string; body?: string; port?: number } = {}) => new Promise<{ status: number; ok: boolean; headers: { get(k: string): string | null }; text(): Promise<string>; json(): Promise<any> }>((ok, no) => {
  const q = http.request({ host: '127.0.0.1', port: o.port ?? PORT, path: p, method: o.method ?? 'GET', headers: { host: `localhost:${o.port ?? PORT}`, ...headers } }, (r) => {
    let b = '';
    r.setEncoding('latin1').on('data', (d) => (b += d)).on('end', () => ok({ status: r.statusCode!, ok: r.statusCode! < 300, headers: { get: (k) => [r.headers[k]].flat()[0] ?? null }, text: async () => b, json: async () => JSON.parse(b) }));
  });
  q.on('error', no).end(o.body);
});
async function post(p: string, body: unknown) {
  const html = await (await get('/setup', { ...nav, cookie })).text();
  const r = await get(p, { cookie, 'x-upa-panel': html.match(/name="upa-panel" content="([\w-]+)"/)?.[1] ?? '', 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify(body) });
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  assert.ok(r.ok, `${p}: ${r.status} ${await r.text()}`);
}

before(async () => {
  if (needsChromium) return;
  const { writePng } = await import('../server/osnewappicon.ts');
  const data = Buffer.alloc(256 * 256 * 4, Buffer.from([22, 120, 79, 255]));
  const put = (f: string, t: string | Buffer) => (fs.mkdirSync(path.dirname(path.join(HOME, f)), { recursive: true }), fs.writeFileSync(path.join(HOME, f), t));
  put('.one/newapp-icons/na1.png', writePng({ size: 256, data }));
  put('.one/osnewapps.json', JSON.stringify([{ id: 'na1', kind: 'desk', name: 'Packing list', want: 'x', slug: 'packing-list', glyph: 'check', colour: 'leaf', state: 'ready', why: null, workerId: null, itemId: null, accepted: true, tool: true, more: null, without: false, open: null, iconAt: 'aa11', createdAt: '2026-12-30T00:00:00.000Z' }]));
  put('tools/packing-list/manifest.json', JSON.stringify({ slug: 'packing-list', name: 'Packing list', description: 'x', app: { static: 'app' }, secrets: [], workers: false }));
  put('tools/packing-list/app/index.html', `<!doctype html><title>Packing list</title><style>:root{color-scheme:light dark}body{font:18px system-ui;padding:24px}</style><h1>Packing list</h1><label><input type="checkbox"> Tape</label><p id="n">0</p>
<script>let n=0;UPA.onData(()=>{document.querySelector('#n').textContent=++n});window.probe=async()=>{const t=async(f)=>{try{return await f()}catch(e){return e.name}};return{origin:self.origin,parent:await t(()=>parent.document.title),cookie:await t(()=>document.cookie),state:await t(async()=>(await fetch('/api/state')).status),page:await t(async()=>(await fetch('${BASE}${AT}')).status),renew:await t(async()=>(await fetch('${BASE}${AT}renew',{method:'POST',body:'{}',credentials:'include'})).status),web:await t(async()=>(await fetch('https://example.com/')).status)}}</script>`);
  put('tools/other/manifest.json', JSON.stringify({ slug: 'other', name: 'Other', description: 'x', app: { static: 'app' }, secrets: [], workers: false }));
  put('tools/other/app/index.html', '<h1>other</h1>');
  put('state/state.json', JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: 'x'.repeat(32), configHash: null, turn: null } } }));
  await start();
  await post('/api/one/setup/password', { code: out.match(/setup code: ([\w-]+)/)?.[1], password: PASSWORD });
  await post('/api/one/setup/finish', {});
  const { chromium } = await import('playwright-core');
  // Its own home: what is installed puts an icon on the desktop and in the list of apps of whoever runs this test.
  const own = { ...Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && !/^XDG_(DATA|CONFIG|DESKTOP)/.test(k))), HOME: ROOT } as Record<string, string>;
  ctx = await chromium.launchPersistentContext(path.join(ROOT, 'profile'), { executablePath: CHROME, env: own, headless: false, args: ['--headless=new', '--bypass-app-banner-engagement-checks'], viewport: { width: 1280, height: 860 } });
  page = ctx.pages()[0]!;
  page.setDefaultTimeout(10_000);
  cdp = await ctx.newCDPSession(page);
});
after(async () => {
  await ctx?.close().catch(() => {});
  if (server && server.exitCode === null) await stop();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});
const skip = needsChromium;
const errorsNow = async () => (await cdp.send('Page.getInstallabilityErrors')).installabilityErrors.map((e) => e.errorId);
const inside = (p: Page) => p.frameLocator('iframe');

test('without the sign-in: no page, no manifest, no icon, no token; also not from a page of another origin', { skip }, async () => {
  for (const f of ['', 'app.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-mask.png']) {
    const r = await get(AT + f, nav);
    assert.equal(r.status, 303, f);
    assert.match(r.headers.get('location')!, /^\/login/);
    assert.doesNotMatch(await r.text(), /Packing|PNG/);
    // A sandboxed or foreign page whose request did carry the cookie.
    assert.equal((await get(AT + f, { cookie, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', origin: 'null' })).status, 303, f);
    assert.equal((await get(AT + f, { cookie, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors', origin: `http://localhost:${PORT + 1}` })).status, 303, f);
  }
  assert.equal((await get(`${AT}renew`, {}, { method: 'POST' })).status, 303);
  assert.equal((await get(AT, { cookie }, { port: PORT + 1 })).status, 404, 'not on the canvas origin');
});
test('signed in: only apps made here have a window; the page is locked down and holds no key of the panel', { skip }, async () => {
  const r = await get(AT, { ...nav, cookie });
  const html = await r.text();
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy')!, /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.doesNotMatch(html, /upa-panel|allow-same-origin|allow-top-navigation/);
  assert.equal((await get('/window/other/', { ...nav, cookie })).status, 404);
  assert.equal((await get('/window/..%2f/', { ...nav, cookie })).status, 404);
  // Opened by another site: a link to press, and no token in it.
  const from = await (await get(AT, { ...nav, 'sec-fetch-site': 'cross-site', cookie })).text();
  assert.doesNotMatch(from, /data-token|<iframe/);
  // Renewing is for the window itself; the token it gives is for this app alone.
  const renew = (site: string) => get(`${AT}renew`, { cookie, 'content-type': 'application/json', 'sec-fetch-site': site }, { method: 'POST', body: '{}' });
  assert.equal((await renew('none')).status, 403);
  const { token } = await (await renew('same-origin')).json();
  assert.equal((await get(`/_c/${token}/tools/packing-list/app/`)).status, 200);
  for (const p of ['/tools/other/app/', AT, `${AT}renew`, '/api/state']) assert.equal((await get(`/_c/${token}${p}`)).status, 403, p);
});
test('the sign-in leads back to the app’s window, and to no other address', { skip }, async () => {
  await page.goto(BASE + AT);
  assert.match(page.url(), /\/login\?app=packing-list$/);
  await page.fill('input[type=password]', 'wrong');
  await page.press('input[type=password]', 'Enter');
  await page.waitForURL(/failed=1&app=packing-list/);
  await page.fill('input[type=password]', PASSWORD);
  await page.press('input[type=password]', 'Enter');
  await page.waitForURL(BASE + AT);
  await inside(page).getByRole('heading', { name: 'Packing list' }).waitFor();
  const login = (referer: string) => get('/login', { referer, 'content-type': 'application/x-www-form-urlencoded' }, { method: 'POST', body: `password=${encodeURIComponent(PASSWORD)}` });
  for (const a of ['//evil.example', 'https://evil.example', '../setup', 'a/b']) assert.equal((await login(`${BASE}/login?app=${encodeURIComponent(a)}`)).headers.get('location'), '/', a);
});
test('really installed beside Kriya: no installability error, two apps, each in its own window', { skip }, async () => {
  await page.goto(`${BASE}/universe`);
  assert.deepEqual(await errorsNow(), []);
  const install = async (id: string) => {
    await cdp.send('PWA.install' as any, { manifestId: id });
    await cdp.send('PWA.changeAppUserSettings' as any, { manifestId: id, displayMode: 'standalone' });
  };
  await install(`${BASE}/`);
  await page.goto(BASE + AT);
  assert.deepEqual(await errorsNow(), []);
  const m = (await cdp.send('Page.getAppManifest')) as any;
  assert.deepEqual(m.errors, []);
  assert.deepEqual([JSON.parse(m.data).name, m.manifest.id, m.manifest.scope], ['Packing list', BASE + AT, BASE + AT]);
  await install(BASE + AT);
  for (const [id, at] of [['/', '/'], [AT, AT]]) {
    const opens = ctx.waitForEvent('page');
    await cdp.send('PWA.launch' as any, { manifestId: BASE + id });
    const w = await opens;
    await w.waitForFunction(() => matchMedia('(display-mode: standalone)').matches);
    assert.ok(new URL(w.url()).pathname.startsWith(at!), w.url());
    if (id === AT) {
      await inside(w).getByRole('heading', { name: 'Packing list' }).waitFor();
      await w.waitForFunction((k) => localStorage.getItem(k) === '1', `kriya-app-put:${AT}`); // Kriya does not offer it again
    }
    await w.close();
  }
});
test('the app in its window is as cut off as in Kriya, and hears that its data changed', { skip }, async () => {
  await page.goto(BASE + AT);
  await inside(page).getByRole('heading', { name: 'Packing list' }).waitFor();
  const frame = page.frames().find((x) => x.url().includes('/tools/packing-list/app/'))!;
  const p = await frame.evaluate(() => (window as any).probe());
  assert.equal(p.origin, 'null');
  assert.equal(p.parent, 'SecurityError');
  assert.equal(p.cookie, 'SecurityError');
  assert.equal(p.state, 403);
  assert.equal(p.page, 403); // asked under its own token, which is not good for it
  assert.equal(p.renew, 'TypeError'); // with the cookie: the browser refuses that itself
  assert.equal(p.web, 'TypeError', 'nothing outside this server');
  const before = Number(await inside(page).locator('#n').textContent());
  const token = await page.evaluate(() => document.body.dataset.token);
  assert.equal(await page.evaluate(() => document.querySelector('meta[name="upa-panel"]')), null);
  // A restart of Kriya forgets the token: the window gets it back by itself, and the app loads its data again.
  await stop();
  await start();
  await page.waitForFunction(async (t) => (await fetch(`/_c/${t}/_upa/ping`)).ok, token, { timeout: 15_000, polling: 500 });
  await page.frameLocator('iframe').locator('#n').filter({ hasNotText: new RegExp(`^${before}$`) }).waitFor({ timeout: 15_000 });
});
test('in the OS view: the entry in the icon’s menu opens the offer', { skip }, async () => {
  for (const [theme, phone] of [['light', false], ['dark', false], ['light', true], ['dark', true]] as const) {
    await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1280, height: 860 });
    await page.goto(`${BASE}/universe`);
    await page.evaluate((t) => ((window as any).TSKit?.setMode(t), localStorage.removeItem('kriya-app-put:/window/packing-list/')), theme);
    const icon = page.locator('.d-ico[data-id="newapp:na1"]'); // not the tool's own, which stands there until the apps are known
    await icon.click({ button: 'right' });
    const entry = page.getByText('Put a shortcut on this computer', { exact: true });
    await entry.waitFor();
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `menu-${phone ? 'phone' : 'desktop'}-${theme}.png`) });
    await entry.click();
    await page.getByRole('heading', { name: 'Put a shortcut to Packing list on this computer' }).waitFor();
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `os-offer-${phone ? 'phone' : 'desktop'}-${theme}.png`) });
    assert.equal(await page.getByRole('button', { name: 'Put it there' }).count(), 1, 'this Chromium can be asked');
  }
});
test('a web app that is not online: its Publish panel opens on the whiteboard', { skip }, async () => {
  const folder = path.join(HOME, 'workspaces', 'workshop');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'index.html'), '<!doctype html><h1>Workshop</h1>');
  const t = '2026-12-30T00:00:00.000Z';
  fs.writeFileSync(path.join(folder, 'app.json'), JSON.stringify({ schema: 1, id: 'workshop', title: 'Workshop', stack: 'static-hosting', tier: 'T1', publishable: true, provider: 'firebase-gcp', createdAt: t, updatedAt: t }));
  const { sessions } = JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8')); // of this test's own server
  const shown = await get('/api/agent/canvas_show', { authorization: `Bearer ${sessions.master.token}`, 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ title: 'Workshop', folder, focus: false, lifecycle: 'permanent' }) });
  assert.ok(shown.ok, await shown.text());
  const { item_id } = await shown.json();
  await stop();
  const list = path.join(HOME, '.one', 'osnewapps.json');
  const [first] = JSON.parse(fs.readFileSync(list, 'utf8'));
  fs.copyFileSync(path.join(HOME, '.one/newapp-icons/na1.png'), path.join(HOME, '.one/newapp-icons/na2.png'));
  fs.writeFileSync(list, JSON.stringify([first, { ...first, id: 'na2', kind: 'web', tool: false, name: 'Workshop', slug: 'workshop', itemId: item_id }]));
  await start();
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`${BASE}/universe`);
  await page.locator('.d-ico[data-id="newapp:na2"]').click({ button: 'right' });
  await page.getByText('Put a shortcut on this computer', { exact: true }).click();
  await page.getByText('has to be online first').waitFor();
  await page.getByRole('button', { name: 'Open the Publish panel' }).click();
  await page.locator('[data-app-publish-panel="workshop"]').waitFor();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'publish-panel-dark.png') });
});
test('the app is deleted: its window says so', { skip }, async () => {
  fs.rmSync(path.join(HOME, 'tools', 'packing-list'), { recursive: true });
  await stop();
  await start();
  await page.goto(BASE + AT);
  await page.getByRole('heading', { name: 'This app is not here any more' }).waitFor();
});
