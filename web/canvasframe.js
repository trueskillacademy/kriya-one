// The canvas in its own origin (server/canvasorigin.ts, docs/PROMPT-INJECTION.md "Canvas in its own origin"): canvas
// pages and tool apps load from the agent's canvas origin (this panel's port + the server's offset, e.g. 8810 → 8910,
// or the URL it names), cross-origin to this panel, so their scripts can't reach it. When that origin doesn't answer
// as this server (a proxy without its port), they load from this panel's own port in an opaque origin instead
// (sandbox without allow-same-origin): still cut off from the panel, without the microphone, camera or storage.
// What a page may load and call goes under a canvas token of its own, scoped to its item and short-lived: made here,
// registered with the server with the panel token (a page can't get one for another item), put in the frame's URL
// (/_c/<token>/canvas/…) and handed to the page's bridge by postMessage. Never the panel's cookie or token.
import { panelFetch } from '/ui/panelauth.js';

/** The frame's sandbox: no allow-same-origin (the opaque origin), no top navigation; popups stay sandboxed too. */
export const SANDBOX = 'allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock allow-presentation allow-orientation-lock';
/** On the canvas origin: that origin's own (it isn't this panel's), popups as normal tabs; still no top navigation. */
export const SANDBOX_CANVAS = `${SANDBOX} allow-same-origin allow-popups-to-escape-sandbox`;

let origin = ''; // the canvas origin once it answered, else '' (this panel's own port, opaque)
let probing = null;
let settings = null; // the newest canvas settings (a restarted server has a new id)
const waiting = [];

/**
 * The server's canvas settings ({offset, url, id}): find the canvas origin and check it is this server. Until it has
 * answered, every call (the panel's state, a reconnect, a frame loaded or reloaded) asks again: one slow or failed
 * check (the server restarting, a slow first connection over the tailnet) must not leave every frame opaque until the
 * page is reloaded, where VS Code can't run at all (fix/0411-vscode-blank).
 */
export function setCanvasConfig(cfg) {
  if (cfg?.id) settings = cfg;
  return reprobe();
}
let retry = null;
let backoff = 2000;
function reprobe() {
  if (origin) return Promise.resolve(origin);
  probing ??= probe(settings).then((at) => {
    probing = null;
    if (at && !origin) {
      origin = at;
      clearTimeout(retry);
      for (const f of waiting.splice(0)) f(at);
    } else if (!origin && (settings?.url || settings?.offset) && !retry) {
      // And by itself, a little later each time (at most every 30 s): a frame already on screen moves when it answers.
      retry = setTimeout(() => ((retry = null), reprobe()), backoff);
      backoff = Math.min(backoff * 2, 30_000);
    }
    return origin;
  });
  return probing;
}
async function probe(cfg) {
  if (!cfg?.id || (!cfg.url && !cfg.offset)) return '';
  const port = Number(location.port || (location.protocol === 'https:' ? 443 : 80)) + Number(cfg.offset);
  const at = cfg.url || `${location.protocol}//${location.hostname}:${port}`;
  try {
    const r = await fetch(`${at}/_upa/hello`, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if ((await r.json()).canvas === cfg.id) return at;
  } catch {}
  console.warn(`canvas origin ${at} does not answer: canvas pages load sandboxed on this port`);
  return '';
}
// The server puts its settings into the panel page, so the check runs before the panel's state arrives.
{
  const m = document.querySelector('meta[name="upa-canvas"]');
  try {
    if (m) setCanvasConfig(JSON.parse(m.getAttribute('content') || '{}'));
  } catch {}
}
// A tab back in view checks again at once (a laptop woken on another network, a tailnet back up): not only on a frame.
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && !origin && reprobe());

/** Call f(origin) when the canvas origin answers after a frame was already made without it. */
export const onCanvasOrigin = (f) => (origin ? undefined : waiting.push(f));
export const canvasOrigin = () => origin;

/** Content anyone could have written, from this server: canvas pages, tool apps, files. Not the panel's own /ui/. */
export const isolated = (url) => typeof url === 'string' && /^\/(canvas\/|tools\/[\w-]+\/app|files\b|public\/)/.test(url);
const tokenized = (url) => /^\/(canvas\/|tools\/[\w-]+\/app)/.test(url);

const tokens = new WeakMap(); // frame element → its token
const given = new WeakMap(); // frame element → every token its page may know, with its address: the first one, and later ones

// A closed frame (web/app/appmic.js: an app that may use the microphone): on the canvas origin's address, but in an origin of
// its own (no allow-same-origin), so no other app and no canvas page can read it or lead it elsewhere. A page that comes into
// it later, from anywhere, is not told its token.
const closed = new WeakMap(); // frame element → how many pages have loaded in it since loadFrame
const count = (e) => closed.set(e.currentTarget, closed.get(e.currentTarget) + 1);
/** From its next loadFrame on. What Kriya gives a closed frame it gives itself, so its page asks the browser for no device. */
export function closeFrame(el) {
  if (closed.has(el)) return;
  closed.set(el, 0);
  el.addEventListener('load', count, true); // before every other listener: greet, added earlier, must know already
  el.allow = el.allow.split(';').map((x) => x.trim()).filter((x) => !/^(microphone|camera|display-capture|geolocation)\b/.test(x)).join('; ');
}
export const isClosed = (el) => closed.has(el);
/** Is this the page that was put into the frame (or another of the same app)? */
export const frameHas = (el, token) => !!given.get(el)?.has(token);

// VS Code can't start on this panel's own port (an opaque origin): the server answers a page that says why
// (server/vscode.ts needsCanvasOrigin). Which check failed is known only here, so it goes in the frame's URL (VSC3):
// insecure: plain http on an address other than this computer (no secure context: the browser sends no Sec-Fetch
//           headers, so this page has no panel token, and VS Code needs a secure context anyway);
// token:    the canvas token was refused (403): this page's panel token is from before Kriya restarted;
// origin:   the canvas origin doesn't answer from this browser.
const VSCODE_APP = /^\/tools\/vscode\/app\b/;
const withWhy = (url, why) => (VSCODE_APP.test(url) ? `${url}${url.includes('?') ? '&' : '?'}kriya-why=${why}` : url);
const notHereWhy = (status) => (!window.isSecureContext ? 'insecure' : status === 403 ? 'token' : 'origin');
let onRefused = null;
/** f({ vscode }) when the server refused a canvas token (403): the panel token may be stale (boot.js renews it). */
export const onCanvasTokenRefused = (f) => (onRefused = f);

function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_');
}

/**
 * Point the frame `el` (not yet in the page) at `url`, sandboxed when isolated(url); a canvas page or tool app under a
 * new canvas token. The server holds the frame's first request until the token is registered.
 */
export function loadFrame(el, url) {
  if (!tokenized(url)) {
    if (isolated(url)) el.setAttribute('sandbox', SANDBOX);
    return (el.src = url);
  }
  // No canvas origin yet: ask again; when it answers, the canvas moves this page there (onCanvasOrigin, canvas.js).
  if (!origin) reprobe();
  const t = newToken();
  tokens.set(el, t);
  given.set(el, new Map([[t, url]]));
  if (closed.has(el)) closed.set(el, 0);
  panelFetch('/api/canvas-origin/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, token: t }) })
    .then((r) => r.ok || Promise.reject(Object.assign(new Error(`HTTP ${r.status}`), { status: r.status })))
    .catch((e) => {
      // No token (this panel has no panel token, or the server forgot it in a restart): the plain URL, which the
      // server serves on this port, opaque; VS Code's says why it can't start there. A 403: renew the panel token.
      console.warn('canvas token:', e.message);
      if (e.status === 403 && window.isSecureContext) onRefused?.({ vscode: VSCODE_APP.test(url) });
      if (!el.getAttribute('src')?.includes(t)) return;
      el.setAttribute('sandbox', SANDBOX);
      el.src = withWhy(url, notHereWhy(e.status));
    });
  el.setAttribute('sandbox', origin && !closed.has(el) ? SANDBOX_CANVAS : SANDBOX);
  return (el.src = `${origin}/_c/${t}${origin ? url : withWhy(url, notHereWhy(0))}`);
}

/** The frame's page loaded: hand its bridge the token (it uses the newest for its calls). */
export function greet(el) {
  const t = tokens.get(el);
  if (t && !(closed.get(el) > 1)) el.contentWindow?.postMessage({ upa: 'canvas-token', token: t }, '*');
}

/**
 * The page in `el` becomes `url` (a tool's page, now with its canvas item) without being loaded again: a new token for
 * it, then the item's id for its bridge.
 */
export async function rescope(el, url, itemId) {
  const t = newToken();
  const r = await panelFetch('/api/canvas-origin/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, token: t }) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  tokens.set(el, t);
  given.get(el)?.set(t, url);
  greet(el);
  el.contentWindow?.postMessage({ upa: 'adopt', itemId }, '*');
}

/**
 * An app's data changed (the `app.data` event), or its data and its state may have (why: 'again', after a lost connection
 * or a sleep): its page is told.
 */
export async function tellData(el, e = {}) {
  if (e.why === 'again') await renew(el);
  el?.contentWindow?.postMessage({ upa: 'data', page: e.page ?? null, why: e.why ?? 'changed' }, '*');
}
/** What the page may load with runs out while the device sleeps (server/canvasorigin.ts IDLE_MS): the same tokens are good again. */
async function renew(el) {
  await Promise.all([...(given.get(el) ?? [])].map(([token, url]) =>
    panelFetch('/api/canvas-origin/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, token }), signal: AbortSignal.timeout(5000) }).catch(() => {})));
}

/** f() when this page is back: on the screen again, awake again, or brought back from the browser's cache. Once for all of them. */
export function onAwake(f) {
  let t = null;
  const back = () => document.visibilityState === 'visible' && (clearTimeout(t), (t = setTimeout(f, 50)));
  document.addEventListener('visibilitychange', back);
  document.addEventListener('resume', back);
  addEventListener('pageshow', (e) => e.persisted && back());
}

/**
 * A page that can't follow changes asked to be loaded again ({upa:'reload', keep}): `next`, already in the page over or
 * under it, waits unseen until its own page is there and back where the old one was. → when it can be shown.
 */
export const putBack = (next, keep) => new Promise((ok) => {
  const end = setTimeout(done, 5000);
  const on = (e) => e.source === next.contentWindow && e.data?.upa === 'kept' && done();
  function done() {
    clearTimeout(end);
    removeEventListener('message', on);
    ok();
  }
  addEventListener('message', on);
  next.addEventListener('load', () => (greet(next), next.contentWindow?.postMessage({ upa: 'keep', keep }, '*')), { once: true });
});

/** Shown now, and its frame has the keyboard: the cursor goes back into its field (the browser drops it while unseen). */
export const refocus = (el, keep) => keep.focus && el.contentWindow?.postMessage({ upa: 'refocus', at: keep.focus }, '*');
