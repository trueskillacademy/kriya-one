// Kriya One Lab control sidecar · the real Electron window over CDP (only the Lab opens it: desktop/flavor.mjs), with
// playwright-core from the Lab app's own node_modules. When no Lab window runs (a backend-only Lab), the panel is
// opened in a headless Chromium with the Lab's cookie instead, and the result says so (`via`).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cdpEndpoint } from './lifecycle.mjs';

let pw = null;
function playwright(appRoot) {
  if (pw) return pw;
  const roots = [appRoot, process.env.REAL_ENV_REPO, process.cwd()].filter(Boolean);
  for (const r of roots) {
    try {
      pw = createRequire(path.join(r, 'package.json'))('playwright-core');
      return pw;
    } catch {
      /* next */
    }
  }
  throw new Error('playwright-core not found (the Lab app ships it in its node_modules)');
}

function chromiumPath() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const base = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    const dirs = fs.readdirSync(base).filter((d) => /^chromium(_headless_shell)?-\d+$/.test(d)).sort().reverse();
    for (const d of dirs)
      for (const rel of ['chrome-linux/chrome', 'chrome-linux/headless_shell', 'chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-win/chrome.exe']) {
        const p = path.join(base, d, rel);
        if (fs.existsSync(p)) return p;
      }
  } catch {
    /* none */
  }
  return undefined;
}

/** The page of the Lab window that shows Kriya (not the splash), or null. */
async function electronPage(appRoot) {
  const ep = cdpEndpoint();
  if (!ep) return null;
  try {
    const r = await fetch(`${ep.http}/json/version`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
  } catch {
    return null;
  }
  const browser = await playwright(appRoot).chromium.connectOverCDP(ep.http);
  const pages = browser.contexts().flatMap((c) => c.pages());
  const page = pages.find((p) => p.url().startsWith('http://127.0.0.1')) ?? pages[0] ?? null;
  return page ? { page, browser, via: 'electron-cdp', close: async () => {} } : null;
}

async function panelPage(appRoot, base, cookie) {
  const browser = await playwright(appRoot).chromium.launch({ headless: true, executablePath: chromiumPath() });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const [name, value] = cookie.split('=');
  await ctx.addCookies([{ name, value, url: base }]);
  const page = await ctx.newPage();
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  return { page, browser, via: 'headless-chromium-panel', close: () => browser.close() };
}

/** { kind:'png', data(base64), via, url, domHash } of the Lab window (or the panel when no window runs). */
export async function screenshot({ appRoot, base, cookie }) {
  const h = (await electronPage(appRoot)) ?? (await panelPage(appRoot, base, cookie));
  try {
    // the Lab window on the sign-in or first-run page, though the Lab is set up and signed in (the sidecar did it over
    // the API): give the window the same sign-in, as a person who typed the password has, and show the panel
    if (h.via === 'electron-cdp' && cookie && /\/(login|setup)\b/.test(h.page.url())) {
      const [name, ...rest] = cookie.split('=');
      await h.page.context().addCookies([{ name, value: rest.join('='), url: base }]);
      await h.page.goto(base + '/', { waitUntil: 'domcontentloaded' }).catch(() => {});
      await h.page.waitForTimeout(3000);
    }
    const buf = await h.page.screenshot({ type: 'png' });
    const dom = await h.page.evaluate(() => document.body?.innerText?.length ?? 0).catch(() => 0);
    const html = await h.page.content().catch(() => '');
    return { kind: 'png', data: buf.toString('base64'), via: h.via, url: h.page.url(), domTextLength: dom, domHash: crypto.createHash('sha256').update(html.replace(/\d+/g, '0')).digest('hex').slice(0, 12) };
  } finally {
    await h.close();
  }
}

/** Clicks `selector` in the Lab window (Electron only: a UI journey must be the real app). */
export async function click({ appRoot, selector, confirm = false }) {
  const h = await electronPage(appRoot);
  if (!h) throw new Error('no Lab window with CDP (launch the Lab app first)');
  if (confirm) h.page.once('dialog', (d) => d.accept());
  await h.page.click(selector, { timeout: 30_000 });
  return { clicked: selector, via: h.via, url: h.page.url() };
}

/** Is the Lab window up with CDP? { up, url, title }. */
export async function windowInfo(appRoot) {
  const h = await electronPage(appRoot).catch(() => null);
  if (!h) return { up: false, endpoint: cdpEndpoint() };
  return { up: true, url: h.page.url(), title: await h.page.title().catch(() => ''), endpoint: cdpEndpoint() };
}
