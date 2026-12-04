// The panel token (server/panelauth.ts, docs/PROMPT-INJECTION.md "Approvals only from the panel"). Canvas pages
// share this panel's origin, so a script there can reach into this page. What keeps an approval to the user:
// - the token never sits in the DOM or on window: it is read from <meta name="upa-panel"> and the meta removed when
//   this module first runs, before any canvas frame exists, and kept in this module's scope;
// - it goes out only through the fetch captured here at the same time (a canvas page replacing window.fetch later
//   doesn't see it);
// - a panel that finds itself framed by a page of its own origin (a canvas page loading "/") drops it;
// - trusted(e): a decision needs a real tap or key (isTrusted, read with the getter captured here), not a script's
//   button.click() or dispatchEvent from a canvas page.
const nativeFetch = window.fetch.bind(window);
const apply = Reflect.apply;
const isTrustedGet = (Object.getOwnPropertyDescriptor(new Event('x'), 'isTrusted') ?? Object.getOwnPropertyDescriptor(Event.prototype, 'isTrusted'))?.get;

function nestedInOwnOrigin() {
  try {
    for (let w = window; w !== window.top; ) {
      w = w.parent;
      try {
        if (w.location.origin === location.origin) return true;
      } catch {
        // another origin (the launchpad): fine
      }
    }
  } catch {
    return true;
  }
  return false;
}

/** This panel's canvas origin (the <meta name="upa-canvas"> the server put in: its offset or URL), or ''. */
function ownCanvasOrigin() {
  try {
    const c = JSON.parse(document.querySelector('meta[name="upa-canvas"]')?.getAttribute('content') || '{}');
    if (c.url) return new URL(c.url).origin;
    if (!c.offset) return '';
    const port = Number(location.port || (location.protocol === 'https:' ? 443 : 80)) + Number(c.offset);
    return `${location.protocol}//${location.hostname}:${port}`;
  } catch {
    return '';
  }
}

/**
 * Framed in a way a clickjacking page would frame it (red team 0.4.11, test/injection/panelframe-browser.test.ts)?
 * Cookies are per site, not per port, so any other origin of this host frames the panel signed in, and the server
 * gives a framed panel a token (that is how the launchpad shows it). The launchpad frames the panel directly under
 * its own top page; so a panel deeper than that (another assistant's canvas page inside its panel framing this one)
 * or framed by this panel's own canvas origin (a canvas page opened in a tab of its own) keeps no token.
 */
function framedByAPage() {
  if (window.top === window) return false;
  try {
    if (window.parent !== window.top) return true;
  } catch {
    return true;
  }
  const canvas = ownCanvasOrigin();
  const ancestors = [...(location.ancestorOrigins ?? [])];
  return !!canvas && ancestors.includes(canvas);
}

let token = '';
{
  const m = document.querySelector('meta[name="upa-panel"]');
  if (m) {
    // A panel in an opaque origin (a sandboxed canvas page framed or opened it: server/canvasorigin.ts) drops it too.
    token = nestedInOwnOrigin() || framedByAPage() || window.origin === 'null' ? '' : m.getAttribute('content') || '';
    m.remove();
  }
}

// A top-level page without a token but under a service worker: an older worker served it with its own fetch(), which
// the server doesn't count as a navigation (Kriya One before navigation preload). The new worker takes over at once
// (skipWaiting, clients.claim); load the page once more through it. At most once in 20 s.
if (!token && window.top === window && navigator.serviceWorker?.controller) {
  let recent = true;
  try {
    recent = Date.now() - Number(sessionStorage.getItem('kriya-sw-renew-at') || 0) < 20_000;
    if (!recent) sessionStorage.setItem('kriya-sw-renew-at', String(Date.now()));
  } catch {}
  if (!recent) {
    const sw = navigator.serviceWorker;
    const go = () => location.reload();
    sw.addEventListener('controllerchange', go, { once: true });
    sw.getRegistration().then((r) => r?.update()).catch(() => {});
    setTimeout(go, 3000);
  }
}

/** Does this panel hold a token (it may decide approvals)? */
export const hasToken = () => !!token;

/** fetch with the panel token (and the tab's x-upa-origin): for every request of the panel's own api(). */
export function panelFetch(path, init = {}) {
  const headers = { ...(init.headers ?? {}), ...(token ? { 'x-upa-panel': token } : {}) };
  return nativeFetch(path, { ...init, headers });
}

/**
 * Does the server still know this panel's token? false: it restarted since this page loaded (it keeps tokens in
 * memory only) or the page is a day old; a reload (a real navigation) gets a new one. null: no token, or no answer.
 */
export async function tokenKnown() {
  if (!token) return null;
  try {
    const r = await nativeFetch('/api/panel', { headers: { 'x-upa-panel': token }, credentials: 'same-origin', cache: 'no-store' });
    return r.ok ? (await r.json()).panel === true : null;
  } catch {
    return null;
  }
}

/** The token as a query parameter, for a WebSocket (it can't carry headers). */
export const panelQuery = () => (token ? `panel=${encodeURIComponent(token)}` : '');

/** Was this a real user action (a tap, click, key), not a script's synthetic event? */
export function trusted(e) {
  if (!e || !isTrustedGet) return false;
  try {
    return apply(isTrustedGet, e, []) === true;
  } catch {
    return false; // not an Event at all: a look-alike object
  }
}
