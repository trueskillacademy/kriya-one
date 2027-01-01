import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// "Put a shortcut on this computer" as a person sees it (web/universe/newapp/desktop.js): the tick box, the offer, asking the
// browser, the steps, not online yet, Kriya's desktop program, a phone, the shortcut file. The browser's own window can't be
// pressed here, so navigator.install is played; appdesk-install-browser.test.ts installs for real. APPDESK_SHOTS=<folder> keeps pictures.

const SHOTS = process.env.APPDESK_SHOTS;
const UA = {
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
  android: 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36',
  electron: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Kriya/0.5 Chrome/159.0.0.0 Electron/42.0.0 Safari/537.36',
};
type Install = 'none' | 'yes' | 'AbortError' | 'DataError';

describe('An app on the person’s own desktop: what is offered', { skip: needsChromium, concurrency: 4 }, () => {
  let f: Awaited<ReturnType<typeof fakeNewApp>>;
  let b: Browser;
  const ids: Record<string, string> = {};
  const errors: string[] = [];
  const build = async (p: Page | null, kind: string, name: string) => {
    const png = await (p ?? (await any())).evaluate(async () => (await import('/ui/universe/newapp/glyphs.js' as any)).appIconPng('check', 'leaf'));
    const r = await f.call('create', { kind, want: 'An offline list for me alone that stays in the browser, no sign-in.', name, icon: { glyph: 'check', colour: 'leaf', png } });
    return finish(r.app.id);
  };
  const finish = async (id: string) => {
    await f.until(id, 'building');
    f.job.good();
    f.job.end('done');
    await f.until(id, 'ready');
    return id;
  };
  let first: Page | null = null;
  const any = async () => (first ??= await desk());
  const desk = async (o: { ua?: keyof typeof UA; install?: Install; phone?: boolean; theme?: string } = {}) => {
    const c = await b.newContext({ viewport: o.phone ? { width: 390, height: 844 } : { width: 1280, height: 860 }, userAgent: UA[o.ua ?? 'linux'], reducedMotion: 'reduce', acceptDownloads: true });
    const p = await c.newPage();
    p.setDefaultTimeout(8000);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.addInitScript((how) => {
      (window as any).asked = [];
      Object.defineProperty(navigator, 'install', { configurable: true, value: how === 'none' ? undefined : async (...a: string[]) => {
        (window as any).asked.push([a, navigator.userActivation.isActive]);
        if (how !== 'yes') throw new DOMException('no', how);
      } });
    }, o.install ?? 'none');
    await p.goto(`${f.url}/?theme=${o.theme ?? 'light'}`);
    await p.waitForFunction('window.deskReady');
    return p;
  };
  const put = (p: Page, id: string) => p.evaluate(async (i) => (await import('/ui/universe/newapp/newapp.js' as any)).putOnDesktop((window as any).desk, i), id);
  const shot = async (p: Page, name: string) => void (SHOTS && (await p.screenshot({ path: path.join(SHOTS, `${name}.png`) })));
  const text = (p: Page) => p.locator('dialog').innerText();
  const item = (p: Page, name: string, kept = true) => p.evaluate(async ([n, k]) => (await import('/ui/universe/newapp/desktop.js' as any)).putItem({ put: k, name: n, tool: true }, () => {}).map((i: any) => i.label), [name, kept] as const);

  before(async () => {
    f = await fakeNewApp({ home: tmpDir('appdesk-page-') });
    b = await launchChromium();
    ids.desk = await build(null, 'desk', 'Packing list');
    ids.web = await build(null, 'web', 'Workshop');
  });
  after(async () => {
    await b?.close();
    f?.close();
    assert.deepEqual(errors, []);
  });

  test('a browser that can be asked: one button, asked straight from the click, for the app’s own address; then not offered again', async () => {
    const p = await desk({ ua: 'mac', install: 'yes' });
    await put(p, ids.desk!);
    await p.getByRole('heading', { name: 'Put a shortcut to Packing list on this computer' }).waitFor();
    const t = await text(p);
    assert.match(t, /On a Mac it goes to Applications, not onto the desktop itself/);
    assert.match(t, /works only while Kriya runs/);
    assert.match(t, /the computer you are looking at now/);
    assert.equal(await p.locator('.ai-pic').getAttribute('aria-label'), 'Where Packing list will be');
    await shot(p, 'offer-light');
    await p.keyboard.press('Enter'); // the button has the keyboard
    await p.waitForFunction(() => !document.querySelector('dialog')); // every one: a replaced step may still be there
    const at = `${f.url}/window/packing-list/`;
    assert.deepEqual(await p.evaluate('window.asked'), [[[at, at], true]]);
    assert.match(await p.locator('#toast').innerText(), /Packing list is on this computer now\./);
    await put(p, ids.desk!);
    assert.match(await text(p), /already, as far as this browser knows/);
    await shot(p, 'already-light');
    await p.getByRole('button', { name: 'Put it there again' }).click();
    await p.getByRole('button', { name: 'Put it there', exact: true }).waitFor();
    await p.context().close();
  });
  test('the person says no in the browser: said plainly, the button works again', async () => {
    const p = await desk({ ua: 'windows', install: 'AbortError', theme: 'dark' });
    await put(p, ids.desk!);
    await shot(p, 'offer-dark');
    await p.getByRole('button', { name: 'Put it there' }).click();
    await p.getByText('It was not put there. You can try again.').waitFor();
    assert.equal(await p.getByRole('button', { name: 'Put it there' }).isDisabled(), false);
    assert.equal(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('kriya-app-put')).length), 0);
    await p.context().close();
  });
  test('the browser can’t: the steps take its place', async () => {
    const p = await desk({ ua: 'windows', install: 'DataError' });
    await put(p, ids.desk!);
    await p.getByRole('button', { name: 'Put it there' }).click();
    await p.getByText('Your browser did not offer it. These steps do the same.').waitFor();
    assert.ok((await p.locator('.ai-steps li').count()) >= 2);
    await p.context().close();
  });
  for (const [ua, theme, steps] of [['mac', 'light', /Install page as app/], ['safari', 'dark', /Add to Dock/], ['firefox', 'light', /Google Chrome or Microsoft Edge/]] as const)
    test(`steps for a browser that can’t be asked: ${ua}`, async () => {
      const p = await desk({ ua, theme });
      await put(p, ids.desk!);
      assert.match(await text(p), steps);
      assert.equal(await p.getByRole('button', { name: 'Put it there' }).count(), 0);
      await shot(p, `steps-${ua}-${theme}`);
      await p.context().route('**/window/**', (r) => r.fulfill({ contentType: 'text/html', body: 'the app’s own window' }));
      const page = p.context().waitForEvent('page');
      await p.getByRole('button', { name: 'Open its page' }).click();
      await (await page).waitForURL((u) => u.pathname === '/window/packing-list/' && u.search === '?put', { waitUntil: 'commit', timeout: 5000 });
      await p.context().close();
    });
  for (const [ua, file, says] of [['mac', 'Packing list.webloc', /<string>(.*)<\/string>/], ['windows', 'Packing list.html', /content="0;url=(.*)"/], ['linux', 'Packing list.desktop', /\nExec=xdg-open (.*)\n/]] as const)
    test(`the shortcut file: ${file}, with the address and no more`, async () => {
      const p = await desk({ ua });
      await put(p, ids.desk!);
      const d = p.waitForEvent('download');
      await p.getByRole('button', { name: 'Download shortcut' }).click();
      const got = await d;
      assert.equal(got.suggestedFilename(), file);
      assert.equal(fs.readFileSync(await got.path(), 'utf8').match(says)?.[1], `${f.url}/window/packing-list/`);
      await p.context().close();
    });
  test('names and addresses of a shortcut are cleaned; no line, tag or command gets in, and never a key', async () => {
    const p = await desk();
    const of = (os: string, name: string, url: string) => p.evaluate(async (a) => (await import('/ui/universe/newapp/desktop.js' as any)).shortcut(a[0], { name: a[1], url: a[2] }), [os, name, url]);
    const bad = 'x\nExec=rm -rf ~\u202E/../<b>&"%';
    const d = await of('linux', bad, 'https://a.example/window/x/?key=secret#token');
    assert.deepEqual(d.text.split('\n').filter((l: string) => /^Exec/.test(l)), ['Exec=xdg-open https://a.example/window/x/']);
    assert.equal(await of('linux', 'a', 'https://a.example/$(reboot)'), null, 'an address that would need quoting');
    assert.doesNotMatch((await of('windows', '<script>"', 'https://a.example/"><script>')).text, /<script/);
    assert.doesNotMatch(d.text, /secret|token/);
    assert.doesNotMatch(d.file, /[<>:"/\\|?*\u202E\n]/);
    assert.match((await of('mac', 'a', 'https://a.example/?a&b')).text, /<string>https:\/\/a\.example\/<\/string>/);
    assert.equal((await of('windows', 'CON', 'https://a.example/')).file, 'CON app.html');
    for (const u of ['javascript:alert(1)', 'file:///etc/passwd', 'https://user:pw@a.example/', 'no address']) assert.equal(await of('windows', 'a', u), null, u);
    for (const os of ['android', 'ios', 'chromeos']) assert.equal(await of(os, 'a', 'https://a.example/'), null);
    await p.context().close();
  });
  const program = (answer: object | null) => async (p: Page) => {
    await p.addInitScript((a) => void ((window as any).kriyaDesktop = { isElectron: true, ...(a ? { putShortcut: async (x: any) => ((window as any).asked.push(x), a) } : {}) }), answer);
    await p.reload();
    await p.waitForFunction('window.deskReady');
  };
  test('Kriya’s own desktop program: the tick box, the entry, and it puts the shortcut there itself', async () => {
    for (const theme of ['light', 'dark']) {
      const p = await desk({ ua: 'electron', theme });
      await program({ ok: true })(p);
      assert.deepEqual(await item(p, 'Packing list'), ['Put a shortcut on this computer']);
      await put(p, ids.desk!);
      assert.match(await text(p), /the computer you are looking at now/);
      assert.match(await text(p), /only while Kriya runs/);
      await shot(p, `program-${theme}`);
      await p.keyboard.press('Enter');
      await p.waitForFunction(() => !document.querySelector('dialog'));
      assert.deepEqual(await p.evaluate('window.asked'), [{ name: 'Packing list', url: `${f.url}/window/packing-list/` }]);
      assert.match(await p.locator('#toast').innerText(), /A shortcut to Packing list is on this computer’s desktop now\./);
      await put(p, ids.desk!);
      assert.match(await text(p), /already, as far as Kriya knows/);
      await p.keyboard.press('Escape');
      await form(p);
      await p.getByRole('checkbox', { name: /Also put a shortcut on my computer/ }).waitFor();
      await p.context().close();
    }
  });
  test('the desktop program says no or can’t: said plainly, not counted as there', async () => {
    for (const [answer, says] of [[{ ok: false, cancelled: true }, 'It was not put there. You can try again.'], [{ ok: false, error: 'No desktop here.' }, 'No desktop here.']] as const) {
      const p = await desk({ ua: 'electron' });
      await program(answer)(p);
      await put(p, ids.desk!);
      await p.getByRole('button', { name: 'Put it there' }).click();
      await p.getByText(says).waitFor();
      assert.equal(await p.getByRole('button', { name: 'Put it there' }).isDisabled(), false);
      assert.equal(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('kriya-app-put')).length), 0);
      await p.context().close();
    }
  });
  test('an older desktop program: the shortcut file, through its Save window', async () => {
    const p = await desk({ ua: 'electron', install: 'yes' });
    await program(null)(p);
    await put(p, ids.desk!);
    await shot(p, 'program-older-light');
    const d = p.waitForEvent('download');
    await p.getByRole('button', { name: 'Save the shortcut' }).click();
    assert.equal((await d).suggestedFilename(), 'Packing list.webloc');
    assert.deepEqual(await p.evaluate('window.asked'), [], 'the page is not installed there');
    await p.context().close();
  });
  test('a phone where nothing would work is offered nothing; a computer without https still gets the file', async () => {
    const p = await desk({ ua: 'android', phone: true });
    const of = (own: boolean) => p.evaluate(async (o) => (await import('/ui/universe/newapp/desktop.js' as any)).cannot(o), own);
    assert.deepEqual([await of(true), await of(false)], [false, false]);
    await p.evaluate(() => Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false }));
    assert.deepEqual([await of(true), await of(false)], [true, false], 'a web app has its own https address');
    await form(p);
    assert.equal(await p.locator('[data-put]').count(), 0);
    await p.context().close();
    const c = await desk({ ua: 'windows' });
    await c.evaluate(() => Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false }));
    assert.deepEqual(await item(c, 'x'), ['Put a shortcut on this computer']);
    await c.context().close();
  });
  test('a phone: "home screen", its steps, no shortcut file', async () => {
    for (const theme of ['light', 'dark']) {
      const p = await desk({ ua: 'android', phone: true, theme });
      assert.deepEqual(await item(p, 'Packing list'), ['Put on your home screen']);
      await put(p, ids.desk!);
      await p.getByRole('heading', { name: 'Put Packing list on your home screen' }).waitFor();
      assert.match(await text(p), /Install app|Add to Home screen/);
      assert.equal(await p.getByRole('button', { name: 'Download shortcut' }).count(), 0);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('dialog')!.scrollWidth <= document.querySelector('dialog')!.clientWidth), 'nothing sticks out');
      await shot(p, `steps-phone-${theme}`);
      await p.context().close();
    }
    assert.deepEqual(await item(await any(), 'x', false), [], 'an app of the third kind has no such entry');
  });
  const form = async (p: Page, kind = /Kriya desktop app/) => {
    const v = p.viewportSize()!;
    await p.mouse.click(v.width - 60, v.height - 120, { button: 'right' });
    await p.getByRole('button', { name: 'Add New App' }).click();
    await p.getByRole('button', { name: kind }).click();
  };
  test('the tick box: off at first, kept with the draft', async () => {
    for (const [phone, theme] of [[false, 'light'], [false, 'dark'], [true, 'light'], [true, 'dark']] as const) {
      const p = await desk({ ua: phone ? 'android' : 'mac', phone, theme });
      await form(p);
      const box = p.getByRole('checkbox', { name: phone ? /Also put it on my home screen/ : /Also put a shortcut on my computer/ });
      assert.equal(await box.isChecked(), false);
      await box.focus();
      await p.keyboard.press('Space');
      await box.scrollIntoViewIfNeeded();
      await shot(p, `tick-${phone ? 'phone' : 'desktop'}-${theme}`);
      await p.getByRole('button', { name: 'Back' }).click();
      await p.getByRole('button', { name: /Kriya desktop app/ }).click();
      assert.equal(await box.isChecked(), true);
      await p.context().close();
    }
  });
});

// One worker at a time is played, so what builds an app runs one after the other.
describe('An app on the person’s own desktop: at the end of a build', { skip: needsChromium }, () => {
  let f: Awaited<ReturnType<typeof fakeNewApp>>;
  let b: Browser;
  before(async () => {
    f = await fakeNewApp({ home: tmpDir('appdesk-end-') });
    await import('../server/appdesk.ts'); // http.ts does, in Kriya: from here on publishing adds the manifest
    b = await launchChromium();
  });
  after(async () => {
    await b?.close();
    f?.close();
  });
  const desk = async () => {
    const p = await b.newPage({ viewport: { width: 1280, height: 860 }, userAgent: UA.mac, reducedMotion: 'reduce' });
    p.setDefaultTimeout(8000);
    await p.goto(f.url);
    await p.waitForFunction('window.deskReady');
    return p;
  };
  const make = async (p: Page, kind: RegExp, name: string, ticked: boolean) => {
    await p.mouse.click(1200, 700, { button: 'right' });
    await p.getByRole('button', { name: 'Add New App' }).click();
    await p.getByRole('button', { name: kind }).click();
    await p.getByLabel('What should it do?').fill('An offline list for me alone that stays in the browser, no sign-in.');
    await p.getByLabel('Name', { exact: true }).fill(name);
    if (ticked) await p.locator('[data-put]').check();
    await p.getByRole('button', { name: 'Build it' }).click();
    await p.locator('.ico[data-state="building"]', { hasText: name }).waitFor();
    f.job.good();
    f.job.end('done');
    await p.locator('.ico[data-state="ready"]', { hasText: name }).waitFor();
  };
  const opened = (p: Page) => p.evaluate(() => (window as any).calls.filter((c: any) => c[0] === 'openApp').map((c: any) => c[2].tab));

  test('ticked: the offer is there at the end, the browser is not asked before the click', async () => {
    const p = await desk();
    await make(p, /Kriya desktop app/, 'Ticked', true);
    await p.getByRole('heading', { name: 'Put a shortcut to Ticked on this computer' }).waitFor();
    await p.close();
  });
  test('not ticked: the app opens as always, with a word and a button for it', async () => {
    const p = await desk();
    await make(p, /Kriya desktop app/, 'Plain', false);
    assert.deepEqual(await opened(p), ['plain']);
    assert.match(await p.locator('#toast').innerText(), /Plain is ready\. It can also have an icon on this computer\./);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'toast-light.png') });
    await p.getByRole('button', { name: 'Put it there' }).click();
    await p.getByRole('heading', { name: 'Put a shortcut to Plain on this computer' }).waitFor();
    await p.close();
  });
  test('a web app: first the way to its Publish panel; once online the offer; what was published can be installed', async () => {
    const p = await desk();
    await make(p, /Publishable web app/, 'Workshop', true);
    await p.getByText('When it is online, Kriya offers to put it on this computer.').waitFor();
    const id = (await f.call('list')).apps.find((a: any) => a.name === 'Workshop').id;
    const put = () => p.evaluate(async (i) => (await import('/ui/universe/newapp/newapp.js' as any)).putOnDesktop((window as any).desk, i), id);
    await put();
    await p.getByText('has to be online first').waitFor();
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'not-online-light.png') });
    await p.evaluate(() => ((window as any).desk.showPublish = (i: string) => ((window as any).panel = i)));
    await p.getByRole('button', { name: 'Open the Publish panel' }).click();
    const item = (await f.app(id)).open.tab;
    await p.waitForFunction((i) => (window as any).panel === i, item);

    // Published to a small server on this computer, with exactly the files that would be uploaded.
    const app = f.publish.getApp('workshop')!;
    const files = f.publish.scanDeployFolder(app.folder).files;
    const types: Record<string, string> = { '.html': 'text/html', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
    const site = http.createServer((q, r) => {
      const at = q.url!.split('?')[0]!;
      const e = files.find((x) => x.webPath === (at === '/' ? '/index.html' : at));
      e ? r.writeHead(200, { 'content-type': types[path.extname(e.webPath)] ?? 'text/plain' }).end(e.data) : r.writeHead(404).end();
    });
    await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok));
    try {
      const url = `http://localhost:${(site.address() as AddressInfo).port}`;
      fs.writeFileSync(path.join(app.folder, 'app.json'), JSON.stringify({ ...app, liveUrl: url, deployTarget: 'firebase', updatedAt: '2999-01-01T00:00:00.000Z' }));
      await p.evaluate(() => (window as any).desk.newAppNews()); // what the server's 'publish' event does
      await p.getByText('Workshop is online. It can also have an icon on this computer.').waitFor();
      await p.getByRole('button', { name: 'Put it there' }).click();
      await p.getByText('It opens the app at its own web address.').waitFor();
      const w = await b.newPage();
      await w.goto(url);
      const c = await w.context().newCDPSession(w);
      const { installabilityErrors } = await c.send('Page.getInstallabilityErrors');
      assert.deepEqual(installabilityErrors.filter((e) => e.errorId !== 'in-incognito'), []);
      const m = JSON.parse((await c.send('Page.getAppManifest')).data!);
      assert.deepEqual([m.name, m.id, m.scope], ['Workshop', '/', '/']);
    } finally {
      site.closeAllConnections();
      site.close();
    }
    await p.close();
  });
});
