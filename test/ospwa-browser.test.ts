import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { launchChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { kriyaOne } from './universe-one.ts';

// OSPWA1: Kriya installed from the OS view is the same app as from Classic, in a window without the browser's bar. Chromium
// itself says whether the page can be installed (DevTools protocol), the worker leaves its files alone, opening the app lands
// in the view the person uses, inside the app's addresses, and the top line keeps clear of what the system draws there.
/** The whole browser (chromium-<n>), where only the headless shell is what tests run in. */
function fullChromium(): string | null {
  const dir = path.join(process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), '.cache', 'ms-playwright'));
  const found = fs.existsSync(dir) ? fs.readdirSync(dir).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse().flatMap((d) => ['chrome-linux-arm64/chrome', 'chrome-linux64/chrome', 'chrome-linux/chrome'].map((f) => path.join(dir, d, f))) : [];
  return found.find((f) => fs.existsSync(f)) ?? null;
}

describe('The OS view as an installed app', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  const inScope: string[] = [];
  before(async () => {
    k = await kriyaOne({ on: true, testApps: false });
    p = await k.ctx.newPage();
    p.on('pageerror', (e) => k.errors.push(e.message));
    p.on('console', (m) => /content security policy|manifest/i.test(m.text()) && k.errors.push(m.text()));
    p.on('framenavigated', (f) => f === p.mainFrame() && inScope.push(f.url()));
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('#kriya textarea');
  });
  after(async () => void (await k?.close()));
  const view = (v: string) => p.evaluate(async (x) => (await (await import('/ui/panelauth.js' as any)).panelFetch('/api/os/desk/view', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ view: x }) })).status, v);

  test('Chromium finds nothing that is in the way of installing it; the same app as Classic', async () => {
    await p.evaluate(() => navigator.serviceWorker.ready);
    const ids: string[] = [];
    for (const at of ['/universe', '/setup']) {
      const x = await k.ctx.newPage(); // the OS view stays with p: only its head is looked at
      await x.goto(k.base + at);
      const cdp = await k.ctx.newCDPSession(x);
      const m = await cdp.send('Page.getAppManifest');
      assert.equal(m.url, `${k.base}/manifest.webmanifest`, at);
      assert.deepEqual(m.errors, [], at);
      assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors.filter((e) => e.errorId !== 'in-incognito'), [], at);
      ids.push(JSON.stringify(await cdp.send('Page.getAppId')));
      await x.close();
    }
    assert.equal(ids[0], ids[1]);
    if (await p.locator('#gone').isVisible()) await p.click('#gone-here');
  });

  test('the worker is there, and the files are the new ones after an update', async () => {
    await p.reload();
    assert.ok(await p.evaluate(() => !!navigator.serviceWorker.controller));
    const kept = await p.evaluate(async () => (await Promise.all((await caches.keys()).map(async (c) => (await (await caches.open(c)).keys()).map((r) => new URL(r.url).pathname)))).flat());
    assert.deepEqual(kept.filter((x) => /universe/.test(x)), [], 'the worker keeps nothing of it');
    const how = await p.evaluate(async () => (await Promise.all(['/ui/universe/universe.js', '/ui/universe/universe.css', '/ui/voice.js'].map((u) => fetch(u)))).map((r) => r.headers.get('cache-control')));
    for (const h of how) assert.match(h ?? '', /no-cache|no-store|must-revalidate/);
  });

  test('a change made just before the page is loaded again is kept, with the worker there too', async () => {
    const win = '#win-settings';
    const open = async () => {
      await p.locator('#dock [data-id="settings"]').click();
      await p.waitForSelector(`${win}:not(.off)`);
      return (await p.locator(win).boundingBox())!.width;
    };
    await p.setViewportSize({ width: 1440, height: 900 });
    for (let i = 0; i < 8; i++) {
      await p.reload();
      await p.waitForSelector('#kriya textarea');
      const was = await open();
      // Straight to the button: Settings takes the keyboard when its page is there.
      await p.getByRole('button', { name: 'Size of Settings' }).evaluate((b, key) => b.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })), i % 2 ? 'ArrowRight' : 'ArrowLeft');
      const now = await (await p.waitForFunction(([x, w]) => { const n = document.querySelector(x as string)!.getBoundingClientRect().width; return n !== w && n; }, [win, was], { polling: 5 })).jsonValue() as number;
      await p.reload(); // before the page's own short wait is over: its last save goes out while it closes
      await p.waitForSelector('#kriya textarea');
      assert.equal(await open(), now, `time ${i + 1}`);
    }
  });

  test('its plain address opens the view in use, after signing in and after a switch too, and never leaves the app', async () => {
    assert.equal(await view('os'), 200);
    inScope.length = 0;
    await k.ctx.clearCookies();
    await p.goto(`${k.base}/`);
    await p.waitForURL(/\/login/);
    await p.fill('input[type=password]', 'universe-test-password');
    await p.press('input[type=password]', 'Enter');
    await p.waitForURL(`${k.base}/universe`);
    if (await p.locator('#gone').isVisible()) await p.click('#gone-here');
    await p.waitForSelector('#kriya textarea');
    await p.click('#back');
    await p.waitForURL((u) => u.pathname === '/');
    await p.locator('#btn-universe').waitFor();
    await p.waitForTimeout(500);
    assert.equal(new URL(p.url()).pathname, '/', 'Classic stays Classic');
    await p.click('#btn-universe');
    await p.waitForURL(`${k.base}/universe`);
    await p.waitForSelector('#kriya textarea');
    for (const u of inScope) assert.equal(new URL(u).origin, k.base, u);
  });

  test('the colour above the page is the top line’s, light and dark, also by the person’s own choice', async () => {
    for (const phone of [false, true]) {
      await p.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      await p.waitForTimeout(200);
      for (const [sys, picked] of [['light', 'system'], ['dark', 'system'], ['light', 'dark'], ['dark', 'light']] as const) {
        await p.emulateMedia({ colorScheme: sys });
        const [meta, line] = await p.evaluate((m) => {
          (window as any).TSTheme?.setMode?.(m);
          const on = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].find((x) => !x.media || matchMedia(x.media).matches)!.content;
          const lum = (c: string) => { const d = document.createElement('i'); d.style.color = c; document.body.append(d); const v = getComputedStyle(d).color.match(/[\d.]+/g)!.map(Number); d.remove(); return (v[0]! * 299 + v[1]! * 587 + v[2]! * 114) / 1000; };
          return [lum(on), lum(getComputedStyle(document.querySelector('.strip')!).color)];
        }, picked);
        // The words of the top line are dark on a light bar and light on a dark one: the system's bar goes with them.
        assert.ok(Math.abs(meta! - line!) > 110, `${phone ? 'phone' : 'desktop'} ${sys}/${picked}: bar ${meta}, words ${line}`);
      }
    }
    await p.evaluate(() => (window as any).TSTheme?.setMode?.('system'));
    await p.emulateMedia({ colorScheme: 'light' });
    await p.setViewportSize({ width: 1440, height: 900 });
  });

  test('with the title bar’s room taken over: the top line is clear of the window’s buttons, on the left and on the right', async () => {
    await p.waitForFunction(() => !document.documentElement.hasAttribute('data-phone')); // the test before was a phone
    for (const [x, w] of [[0, 1300], [80, 1360]]) {
      await p.evaluate(([x, w]) => {
        const o = Object.assign(new EventTarget(), { visible: true, getTitlebarAreaRect: () => new DOMRect(x, 0, w, 38) });
        Object.defineProperty(navigator, 'windowControlsOverlay', { value: o, configurable: true });
      }, [x, w]);
      await p.evaluate(async () => (await import('/ui/onechrome.js' as any)).watchTitlebar());
      const r = await p.evaluate(() => {
        const s = document.querySelector('.strip')!;
        const kids = [...s.children].map((c) => c.getBoundingClientRect()).filter((b) => b.width);
        return { left: Math.min(...kids.map((b) => b.left)), right: Math.max(...kids.map((b) => b.right)), high: s.getBoundingClientRect().height, drag: getComputedStyle(s).getPropertyValue('-webkit-app-region') || getComputedStyle(s).getPropertyValue('app-region'), btn: getComputedStyle(document.querySelector('#back')!).getPropertyValue('-webkit-app-region') || getComputedStyle(document.querySelector('#back')!).getPropertyValue('app-region') };
      });
      assert.ok(r.left >= x!, JSON.stringify(r));
      assert.ok(r.right <= x! + w!, JSON.stringify(r));
      assert.equal(r.high, 38);
      assert.equal(r.drag, 'drag');
      assert.equal(r.btn, 'no-drag');
    }
    await p.reload();
    await p.waitForSelector('#kriya textarea');
    assert.equal(await p.locator('.strip').evaluate((s) => s.getBoundingClientRect().height), 34, 'as before in a browser tab');
    assert.deepEqual(k.errors, []);
  });

  test('a phone with a camera in its edge: nothing lies under it, upright and on its side', async () => {
    const cdp = await k.ctx.newCDPSession(p);
    const set = (insets: object) => (cdp as any).send('Emulation.setSafeAreaInsetsOverride', { insets });
    try {
      const none = { left: 0, right: 0, top: 0, bottom: 0 };
      for (const [w, h, at] of [[390, 844, { ...none, top: 47, bottom: 34 }], [844, 390, { ...none, left: 47, right: 47 }], [932, 430, { ...none, left: 59, right: 59 }]] as [number, number, typeof none][]) {
        await p.setViewportSize({ width: w, height: h });
        await set(at);
        await p.waitForTimeout(200);
        const under = await p.evaluate(({ at, w, h }) => [...document.querySelectorAll('button, textarea')].filter((b) => (b as any).checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !b.closest('[inert], .d-icons')).map((b) => [b, b.getBoundingClientRect()] as const)
          .filter(([, r]) => r.width && r.right > 0 && r.left < w && r.bottom > 0 && r.top < h)
          .filter(([, r]) => r.left < at.left || r.right > w - at.right || r.top < at.top || r.bottom > h - at.bottom)
          .map(([b, r]) => `${b.getAttribute('aria-label') || b.className || b.textContent} ${Math.round(r.left)},${Math.round(r.top)}–${Math.round(r.right)},${Math.round(r.bottom)}`), { at, w, h });
        assert.deepEqual(under, [], `${w}×${h}`);
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      }
    } finally {
      await set({});
      await p.setViewportSize({ width: 1280, height: 720 });
    }
  });

  test('really installed: its own window, standalone, in the OS view; it reports in; no second “Install as app”', async (t) => {
    const dir = tmpDir('kriya-ospwa-');
    const full = fullChromium();
    if (!full) return t.skip('needs the whole Chromium: the headless shell has no app windows');
    const app: BrowserContext = await chromium.launchPersistentContext(path.join(dir, 'profile'), { executablePath: full, headless: true, ignoreDefaultArgs: ['--headless'], args: ['--headless=new'], viewport: null });
    try {
      await app.addCookies(await k.ctx.cookies());
      const tab = app.pages()[0]!;
      await tab.goto(`${k.base}/setup`);
      const cdp = await app.browser()!.newBrowserCDPSession();
      const send = (m: string, o: object) => (cdp as any).send(m, o);
      const manifestId = `${k.base}/`; // as Classic's
      await send('PWA.install', { manifestId, installUrlOrBundleUrl: `${k.base}/universe` });
      await send('PWA.changeAppUserSettings', { manifestId, displayMode: 'standalone' }); // what the browser's own “Install” does
      assert.equal(await view('os'), 200);
      const opened = app.waitForEvent('page', { timeout: 15_000 });
      await send('PWA.launch', { manifestId });
      const w = await opened;
      await w.waitForURL(`${k.base}/universe`);
      assert.equal(await w.evaluate(() => ['standalone', 'window-controls-overlay'].some((m) => matchMedia(`(display-mode: ${m})`).matches)), true, 'without the browser’s bar');
      const told = k.ctx.request; // the server is asked what it heard
      let j: any;
      for (const end = Date.now() + 6000; Date.now() < end; await w.waitForTimeout(100)) if ((j = await (await told.get(`${k.base}/api/app-install`)).json()).here || j.installed) break;
      assert.ok(j.here || j.installed, JSON.stringify(j));
      assert.equal(await w.evaluate(async () => (await import('/ui/appinstall.js' as any)).installMenuItem()), null);
    } finally {
      await app.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
