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
/** Call f(origin) when the canvas origin answers after a frame was already made without it. */
export const onCanvasOrigin = (f) => (origin ? undefined : waiting.push(f));
export const canvasOrigin = () => origin;

/** Content anyone could have written, from this server: canvas pages, tool apps, files. Not the panel's own /ui/. */
export const isolated = (url) => typeof url === 'string' && /^\/(canvas\/|tools\/[\w-]+\/app|files\b|public\/)/.test(url);
const tokenized = (url) => /^\/(canvas\/|tools\/[\w-]+\/app)/.test(url);

const tokens = new WeakMap(); // frame element → its token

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
  panelFetch('/api/canvas-origin/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, token: t }) })
    .then((r) => r.ok || Promise.reject(new Error(`HTTP ${r.status}`)))
    .catch((e) => {
      // No token (this panel has no panel token): the plain URL, which the server serves on this port, opaque.
      console.warn('canvas token:', e.message);
      if (!el.getAttribute('src')?.includes(t)) return;
      el.setAttribute('sandbox', SANDBOX);
      el.src = url;
    });
  el.setAttribute('sandbox', origin ? SANDBOX_CANVAS : SANDBOX);
  return (el.src = `${origin}/_c/${t}${url}`);
}

/** The frame's page loaded: hand its bridge the token (it uses the newest for its calls). */
export function greet(el) {
  const t = tokens.get(el);
  if (t) el.contentWindow?.postMessage({ upa: 'canvas-token', token: t }, '*');
}
