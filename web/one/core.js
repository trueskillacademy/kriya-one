// Kriya One's setup and Settings page: its panel token and every call to the server. Every change carries the page's
// panel token (server/panelauth.ts), so a canvas page with the cookie can't make one. No DOM is built here.

export const nativeFetch = window.fetch.bind(window);
let token = '';
// The OS view mounts these cards inside its own page (web/universe/panels/settings.js), whose web/panelauth.js has
// already taken the meta: in the top window only, and only then, calls go through that module's panelFetch (its token
// stays in its own scope; this module never sees it). A framed page still gets no token. A page that has its meta (the
// Settings page itself) works exactly as before and never loads panelauth.js from here.
let lent = null;
{
  const m = document.querySelector('meta[name="upa-panel"]');
  if (m) {
    token = window.top === window ? m.getAttribute('content') || '' : '';
    m.remove();
  } else if (window.top === window && location.pathname !== '/setup') lent = import('../panelauth.js').catch(() => null);
}
let lentHas = false;
lent?.then((p) => (lentHas = !!p?.hasToken()));
const send = async (path, init) => {
  const p = lent && !token ? await lent : null;
  return p ? p.panelFetch(path, init) : nativeFetch(path, { ...init, headers: { ...(init.headers ?? {}), 'x-upa-panel': token } });
};
let pageBootId = '';
{
  const b = document.querySelector('meta[name="upa-boot"]');
  if (b) {
    pageBootId = b.getAttribute('content') || '';
    b.remove();
  }
}

// A top-level page without a token but under a service worker: an older worker served it with its own fetch(), which
// the server doesn't count as a navigation (Kriya One before navigation preload). The new worker takes over at once
// (skipWaiting, clients.claim); load the page once more through it. At most once in 20 s.
// Not in the OS view (`lent`): panelauth.js has the token there and does this itself; from here the page would load again
// 3 s after Settings opens, and the window would be gone.
if (!token && !lent && window.top === window && navigator.serviceWorker?.controller) {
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

/** The boot ID embedded in this page's HTML ('' when none). */
export const pageBoot = () => pageBootId;

/** If a server response carries a different x-upa-boot than this page, reload once for a fresh panel token. */
export function reloadIfRestarted(r) {
  const serverBoot = r?.headers?.get?.('x-upa-boot') || '';
  if (!serverBoot || !pageBootId || serverBoot === pageBootId) return false;
  return renewToken(true, false);
}

/** Whether an error looks like a transient connection / restart failure (safe to retry automatically). */
export function isTransientError(e) {
  if (!e) return false;
  if (e.transient === true) return true;
  if (e instanceof TypeError) return true;
  if (e.name === 'AbortError' || e.name === 'TimeoutError') return true;
  return typeof e.status === 'number' && (e.status >= 500 || e.status === 408 || e.status === 429);
}

/**
 * May this page change settings? Not without a token (R9): the assistant's web browser (plain http under a name that
 * isn't localhost gets no Sec-Fetch headers, so no token), a framed page. The page says so (web/one.js); the server
 * refuses with code 'panel-none' and says why.
 */
export const canChange = () => !!token || lentHas;

export async function api(path, body, method = body === undefined ? 'GET' : 'POST', raw = null) {
  const headers = {};
  if (raw) headers['content-type'] = raw.type || 'application/octet-stream';
  else if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await send(path, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)), credentials: 'same-origin' });
  const j = await r.json().catch(() => ({}));
  // NAT-FV1 F3: the first run (no password yet) answers every signed-in route 409 'pending' (server/one.ts), never
  // 401. Such a call fails here and the page stays where it is: no navigation, so no /setup ↔ /login cycle, by
  // construction (specs/authTheme.qnt NoRedirectLoop). The 401 branch below is only reached once a password exists.
  if (r.status === 409 && j.code === 'pending') throw new Error(j.error || 'Kriya One is not set up yet');
  if (r.status === 401) {
    let loop = false;
    try {
      const k = 'kriya-one-401-at';
      loop = location.pathname === '/setup' && Date.now() - Number(sessionStorage.getItem(k) || 0) < 5000;
      if (!loop && location.pathname === '/setup') sessionStorage.setItem(k, String(Date.now()));
    } catch {}
    if (!loop) location.href = '/login';
  }
  // The server no longer knows this page's token (it restarted, or the page is a day old): load the page again for a
  // new one, once, and say that this change was not saved; "restarted" only if the server's boot ID actually changed.
  if (r.status === 403 && j.code === 'panel-token') {
    const serverBoot = r.headers.get('x-upa-boot') || '';
    const restarted = !!(serverBoot && pageBootId && serverBoot !== pageBootId);
    if (renewToken(restarted, true)) await new Promise((res) => setTimeout(res, 5000));
  }
  if (!r.ok) {
    const transient = r.status >= 500 || r.status === 408 || r.status === 429;
    throw Object.assign(new Error(j.error || `failed (${r.status})`), { status: r.status, transient, said: !!j.error }); // said: Kriya's own words, so it is there
  }
  return j;
}

// The panel token lives in the server's memory only (server/panelauth.ts): a restart (an upgrade, a new engine, the
// firewall) forgets it while this page stays open (the installed app's window). The page then loads itself again,
// a real navigation that gets a new token, and says so when there is something to say: the server restarted, or a change
// was lost (a page a day old, looked at again, just loads). Never twice within 20 s.
const RENEW_AT = 'kriya-one-renew-at';
const RENEW_NOTE = 'kriya-one-renew-note';
function renewToken(restarted, lostChange = false) {
  const why = restarted ? 'Kriya One restarted since this page was opened, so the page loaded again.' : 'This page was open for a long time, so it loaded again.';
  const note = [restarted || lostChange ? why : '', lostChange ? 'Your last change was not saved: make it again.' : ''].filter(Boolean).join(' ');
  if (!token) return false; // a framed page has no token by design: nothing to renew
  try {
    if (Date.now() - Number(sessionStorage.getItem(RENEW_AT) || 0) < 20_000) return false;
    sessionStorage.setItem(RENEW_AT, String(Date.now()));
    if (note) sessionStorage.setItem(RENEW_NOTE, note);
    else sessionStorage.removeItem(RENEW_NOTE);
  } catch {
    return false;
  }
  location.reload();
  return true;
}
/** The note renewToken left for the page it then loaded again ('' when there is none or it is stale). Read once. */
export function takeRenewNote() {
  let note = '';
  try {
    const at = Number(sessionStorage.getItem(RENEW_AT) || 0);
    const raw = sessionStorage.getItem(RENEW_NOTE) || '';
    sessionStorage.removeItem(RENEW_NOTE);
    // Ignore stale notes older than 60 s (e.g. an interrupted earlier navigation).
    if (raw && (!at || Date.now() - at <= 60_000)) note = raw;
  } catch {}
  return note;
}
// Shown again (the app's window comes back to the front, the tab is picked): is the token still good? If not, load
// the page now, before a change is made, rather than at Save.
let lastCheck = 0;
async function checkToken() {
  if (!token || document.visibilityState !== 'visible' || Date.now() - lastCheck < 10_000) return;
  lastCheck = Date.now();
  try {
    // While pending the answer is 409 'pending': not ok, so nothing happens (and nativeFetch never navigates).
    const r = await nativeFetch('/api/one/panel', { headers: { 'x-upa-panel': token }, credentials: 'same-origin', cache: 'no-store' }); // pending-calls: allow (409 ignored)
    if (r.ok && (await r.json()).panel === false) {
      const serverBoot = r.headers.get('x-upa-boot') || '';
      const restarted = !!(serverBoot && pageBootId && serverBoot !== pageBootId);
      renewToken(restarted);
    }
  } catch {
    // the server is away: the next look asks again
  }
}
document.addEventListener('visibilitychange', checkToken);
addEventListener('focus', checkToken);
addEventListener('online', checkToken);

/** A fetch with the page's panel token, for the header's chips (web/onechrome.js, web/voicechip.js). */
export const panelCall = (path, init = {}) => send(path, init);
