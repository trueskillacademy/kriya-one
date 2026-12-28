// Kriya One's service worker (registered by web/pwa.js). No cache (but the Help, below): the panel, its API, voice and the event stream all
// go straight to the server. Only a top-level page load that fails (the container is stopped, the machine is away)
// gets a small page that says so, instead of the browser's error, so the installed app explains itself.
// A page always comes from the browser's own navigation (navigation preload), never from a fetch() of this worker:
// the server gives the panel its token (server/panelauth.ts) only for a real navigation (Sec-Fetch-Mode navigate,
// Sec-Fetch-Dest document). A browser without navigation preload loads its pages itself (no offline page there).
// One exception: the Help (/help and the files it loads: web/help/, its stylesheets, marked) is kept in a cache as it is
// loaded, network first, so it still opens when the server can't be reached; the offline page links it then. /help
// itself comes from the navigation like any page; the worker fetch()es only the help's own files (never a panel page).
const VERSION = 6; // a byte change makes the browser install this worker again (skipWaiting, clients.claim)
const HELP_CACHE = 'kriya-help-v1';
const isHelp = (u) => u.origin === self.location.origin && (u.pathname === '/help' || u.pathname.startsWith('/ui/help/') || u.pathname === '/vendor/marked.js' || u.pathname === '/ui/kit/theme.js' || u.pathname === '/ui/pwa.js' || u.pathname === '/ui/onechrome.css' || u.pathname.startsWith('/brand/'));
const preload = () => self.registration.navigationPreload;
const store = () => (typeof caches === 'undefined' ? null : caches);
self.addEventListener('install', (e) => {
  self.skipWaiting();
  // What a page sends never waits for this worker to start: the last save of a page that is closing is on time.
  if (e.addRoutes) e.waitUntil(Promise.resolve(e.addRoutes({ condition: { requestMethod: 'POST' }, source: 'network' })).catch(() => {}));
});
self.addEventListener('activate', (e) => e.waitUntil(Promise.all([preload()?.enable().catch(() => {}), self.clients.claim(), store()?.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('kriya-help-') && k !== HELP_CACHE).map((k) => store().delete(k))))])));

const OFFLINE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kriya One is not reachable</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#0D1C54;color:#fff}
main{max-width:28rem;padding:2rem}button{font:inherit;padding:.6rem 1.2rem;border-radius:.5rem;border:0;cursor:pointer}</style></head>
<body><main><h1>Kriya One is not reachable</h1><p>It may be stopped on its computer. Start it again (open the Kriya One app, or <code>sh ~/Kriya/app/current/deploy/one/kriya-native.sh start</code>), then try again.</p>
<button onclick="location.reload()">Try again</button>HELP_LINK</main></body></html>`;
const offline = async () => {
  const help = await store()?.match('/help', { ignoreVary: true }).catch(() => null);
  const link = help ? '<p><a href="/help" style="color:#fff">Read the help</a> (saved on this device)</p>' : '';
  return new Response(OFFLINE.replace('HELP_LINK', link), { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'x-kriya-sw': String(VERSION) } });
};

/** The help: the network's answer (kept for later), else the kept one, else (a page) the offline page. */
async function help(r, res) {
  try {
    const got = await res;
    if (!got) throw new Error('no response');
    // Only the real thing: not a sign-in page a redirect ended on.
    if (got.ok && !got.redirected) {
      // The whole body first: a download cut short (the server stops) never replaces the copy kept before.
      const copy = got.clone();
      // Kept by its path alone (no query, no Vary): one copy per file.
      const headers = new Headers(copy.headers);
      headers.delete('vary');
      copy.arrayBuffer().then((body) => store()?.open(HELP_CACHE).then((c) => c.put(new URL(r.url).pathname, new Response(body, { status: copy.status, headers })))).catch(() => {});
    }
    return got;
  } catch {
    const kept = await store()?.match(new URL(r.url).pathname, { ignoreSearch: true, ignoreVary: true }).catch(() => null);
    return kept ?? (r.mode === 'navigate' ? offline() : Response.error());
  }
}

// No preload response for this load (it started before activate turned preload on): send the browser to the same
// address again, a navigation of its own that now carries the preload. Preload still off: the offline page's
// "Try again" (no redirect loop).
async function again(r) {
  const on = await preload().getState().then((s) => s.enabled, () => false);
  return on ? Response.redirect(r.url, 303) : offline();
}

self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method === 'GET' && isHelp(new URL(r.url))) {
    if (r.mode === 'navigate') {
      if (!preload()) return; // no navigation preload in this browser: it loads the page itself
      return e.respondWith(help(r, Promise.resolve(e.preloadResponse).then((res) => res ?? again(r))));
    }
    return e.respondWith(help(r, fetch(r)));
  }
  if (r.mode !== 'navigate' || r.destination !== 'document' || r.method !== 'GET') return;
  if (!preload()) return; // no navigation preload in this browser: it loads the page itself
  e.respondWith(Promise.resolve(e.preloadResponse).then((res) => res ?? again(r), offline));
});
