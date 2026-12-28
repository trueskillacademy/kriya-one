import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { renderIndex, renderLogin, renderOne, renderUniverse, renderWelcome, webManifest } from '../server/brand.ts';
import { config } from '../server/config.ts';

// Kriya One as an installable web app: its pages link the manifest and register the service worker, the manifest
// meets what Chrome/Edge/Safari need to install it, and the multi-assistant panel (inside a launchpad) does neither.

const REPO = path.resolve(import.meta.dirname, '..');
const asMode = <T>(mode: 'one' | 'multi', f: () => T): T => {
  const was = config.mode;
  (config as { mode: 'one' | 'multi' }).mode = mode;
  try {
    return f();
  } finally {
    (config as { mode: 'one' | 'multi' }).mode = was;
  }
};

test('Kriya One pages link the manifest and pwa.js; the launchpad panel does not', () => {
  for (const page of [() => renderIndex(), () => renderLogin(), () => renderOne()]) {
    const one = asMode('one', page);
    assert.match(one, /<link rel="manifest" href="\/manifest\.webmanifest">/);
    assert.match(one, /<script src="\/ui\/pwa\.js" defer><\/script>/);
    const multi = asMode('multi', page);
    assert.doesNotMatch(multi, /manifest|pwa\.js|\{\{pwa\}\}/);
  }
});

test('the manifest is installable: name, standalone, start_url in scope, 192 and 512 PNG icons', () => {
  const m = webManifest();
  assert.ok(m.name && m.short_name);
  if (m.name === 'Kriya One') assert.equal(m.short_name, 'Kriya One');
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, '/');
  assert.equal(m.scope, '/');
  const sizes = m.icons.filter((i) => i.type === 'image/png').map((i) => i.sizes);
  assert.ok(sizes.includes('192x192') && sizes.includes('512x512'));
});

test('the service worker caches only the Help and otherwise only answers top-level page loads', () => {
  const sw = fs.readFileSync(path.join(REPO, 'web', 'sw.js'), 'utf8');
  // The one cache is the Help's (web/help/, kept for offline reading): every use of it goes through store().
  assert.doesNotMatch(sw.replace(/\/\/.*$/gm, '').replace("typeof caches === 'undefined' ? null : caches", ''), /\bcaches\b/);
  assert.match(sw, /const HELP_CACHE = 'kriya-help-v\d+'/);
  assert.match(sw, /r\.mode !== 'navigate'/);
});

// The service worker never fetches a page itself: the page comes from the browser's own navigation (navigation
// preload), the only request the server gives the panel token to (server/panelauth.ts mayIssue: Sec-Fetch-Mode
// navigate). Run in a stand-in of the worker's global scope.
type Handler = (e: unknown) => void;
function loadWorker(opts: { preload: boolean; enabled?: boolean }) {
  const handlers: Record<string, Handler> = {};
  let fetched = 0;
  const self = {
    addEventListener: (k: string, f: Handler) => (handlers[k] = f),
    skipWaiting: () => {},
    clients: { claim: async () => {} },
    location: { origin: 'http://localhost:8810' },
    registration: { navigationPreload: opts.preload ? { enable: async () => {}, getState: async () => ({ enabled: opts.enabled ?? true }) } : undefined },
  };
  const code = fs.readFileSync(path.join(REPO, 'web', 'sw.js'), 'utf8');
  new Function('self', 'fetch', 'Response', code)(self, () => (fetched++, Promise.resolve(new Response('from the worker'))), Response);
  const navigate = (preloadResponse: unknown, init: Partial<{ mode: string; destination: string; method: string; url: string }> = {}) => {
    let answer: Promise<Response> | null = null;
    handlers.fetch!({ request: { mode: 'navigate', destination: 'document', method: 'GET', url: 'http://localhost:8810/setup', ...init }, preloadResponse, respondWith: (p: Promise<Response>) => (answer = Promise.resolve(p)) });
    return answer as Promise<Response> | null;
  };
  return { handlers, navigate, fetched: () => fetched };
}

test('what a page sends goes past the worker, where the browser can; elsewhere the worker installs as before', async () => {
  const w = loadWorker({ preload: true });
  const routes: unknown[] = [];
  const waits: unknown[] = [];
  w.handlers.install!({ addRoutes: async (r: unknown) => void routes.push(r), waitUntil: (p: unknown) => waits.push(p) });
  await Promise.all(waits);
  assert.deepEqual(routes, [{ condition: { requestMethod: 'POST' }, source: 'network' }]);
  w.handlers.install!({ waitUntil: () => assert.fail('nothing to wait for') });
});

test('the service worker serves pages only from navigation preload, never from its own fetch()', async () => {
  const sw = fs.readFileSync(path.join(REPO, 'web', 'sw.js'), 'utf8');
  // fetch() only for the Help's own files (isHelp, never a navigation): the test below counts it.
  assert.equal((sw.replace(/\/\/.*$/gm, '').match(/\bfetch\(/g) ?? []).length, 1, 'one fetch(), the help files\'');
  assert.match(sw, /navigationPreload\?\.enable\(\)|navigationPreload\.enable\(\)|preload\(\)\?\.enable\(\)/);
  const w = loadWorker({ preload: true });
  // The browser's navigation answered: that response, as it is (the panel with its token).
  const page = new Response('<meta name="upa-panel" content="x">', { status: 200 });
  assert.equal(await w.navigate(Promise.resolve(page)), page);
  // The server is down (the preload failed): the offline page.
  const off = await w.navigate(Promise.reject(new TypeError('Failed to fetch')))!;
  assert.equal(off.status, 503);
  assert.match(await off.text(), /Kriya One is not reachable/);
  // No preload for this load (it started before activate turned it on): back to the browser, the same address.
  const again = await w.navigate(Promise.resolve(undefined))!;
  assert.equal(again.status, 303);
  assert.equal(again.headers.get('location'), 'http://localhost:8810/setup');
  // Preload off for good: the offline page's "Try again", not a redirect loop.
  assert.equal((await loadWorker({ preload: true, enabled: false }).navigate(Promise.resolve(undefined))!).status, 503);
  // Not a page load (the API, a script, a POST): left alone.
  assert.equal(w.navigate(undefined, { mode: 'cors', destination: '' }), null);
  assert.equal(w.navigate(undefined, { method: 'POST' }), null);
  assert.equal(w.fetched(), 0);
  // A browser without navigation preload: the worker doesn't answer page loads at all.
  assert.equal(loadWorker({ preload: false }).navigate(undefined), null);
  // /help is a page like the others: from the navigation, never fetched by the worker; offline, its kept copy.
  const hp = new Response('<title>Help</title>', { status: 200 });
  assert.equal(await w.navigate(Promise.resolve(hp), { url: 'http://localhost:8810/help' }), hp);
  assert.equal(w.fetched(), 0, 'not even /help');
  assert.equal(loadWorker({ preload: false }).navigate(undefined, { url: 'http://localhost:8810/help' }), null);
  // The help's own files (a script, the guide, a screenshot): fetched, kept.
  const js = await w.navigate(undefined, { mode: 'cors', destination: 'script', url: 'http://localhost:8810/ui/help/help.js' })!;
  assert.equal(await js.text(), 'from the worker');
  assert.equal(w.fetched(), 1);
  assert.equal(w.navigate(undefined, { mode: 'cors', destination: 'script', url: 'http://localhost:8810/ui/app.js' }), null, 'the panel\'s own code: left alone');
});

test('installed on the desktop, the title bar joins the header; standalone elsewhere', () => {
  const m = webManifest() as { display: string; display_override?: string[] };
  assert.equal(m.display, 'standalone');
  assert.deepEqual(m.display_override, ['window-controls-overlay', 'standalone']);
  const css = fs.readFileSync(path.join(REPO, 'web', 'onechrome.css'), 'utf8');
  assert.match(css, /@media \(display-mode: window-controls-overlay\)/);
  assert.match(css, /env\(titlebar-area-width/);
  assert.match(css, /-webkit-app-region: drag/);
  assert.match(css, /-webkit-app-region: no-drag/);
  // Kept up to date from getTitlebarAreaRect on geometrychange (web/onechrome.js), env() the fallback.
  assert.match(css, /html\[data-wco="on"\] header\.top/);
  assert.match(css, /var\(--tb-w, env\(titlebar-area-width/);
  const js = fs.readFileSync(path.join(REPO, 'web', 'onechrome.js'), 'utf8');
  assert.match(js, /'geometrychange'/);
  // NAT-UI2 (def9387) removed the browser-PWA "click ⌃ in the title bar" tip on purpose: it must not come back.
  assert.doesNotMatch(js, /Tip: click ⌃ in the title bar/);
  assert.match(js, /export const titlebarTipWanted = \(\) => false;/);
});

test('the settings page title names Kriya One once', () => {
  const one = asMode('one', () => renderOne());
  const title = one.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
  assert.equal((title.match(/Kriya One/g) ?? []).length, 1, title);
  assert.doesNotMatch(title, /Kriya One · Kriya$/);
});

test('the OS view and the question after setup link the same manifest and worker, from the one place Classic uses', () => {
  for (const page of [() => renderUniverse('OS view', ''), () => renderWelcome('OS view')]) {
    const one = asMode('one', page);
    assert.equal((one.match(/<link rel="manifest" href="\/manifest\.webmanifest">/g) ?? []).length, 1);
    assert.equal((one.match(/<script src="\/ui\/pwa\.js" defer><\/script>/g) ?? []).length, 1);
    assert.doesNotMatch(one, /onechrome\.css|\{\{pwa\}\}/, 'without the styles of Classic’s header');
    assert.doesNotMatch(asMode('multi', page), /manifest|pwa\.js|\{\{pwa\}\}/);
  }
  assert.equal(webManifest().id, '/', 'one app: the id it always had');
});
