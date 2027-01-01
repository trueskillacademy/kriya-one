// Canvas pages and tool apps in their own origin (batch 8, item 56; docs/PROMPT-INJECTION.md "Canvas in its own
// origin"). Since batch 7 a page can't approve anything by itself (panelauth.ts), but on the panel's origin its script
// could still reach into the panel (window.parent.document) and restyle it to mislead a real tap. Now every document
// the assistant or a tool controls runs in an OPAQUE origin:
// - the panel frames /canvas/* and /tools/<slug>/app/* with sandbox="allow-scripts …" and no allow-same-origin, and
//   the server sends the same sandbox as a CSP directive with those pages (and with HTML/SVG from /files and /public),
//   so they stay sandboxed opened in a tab of their own, in a popup, or in a frame the panel didn't make;
// - an opaque origin is cross-origin to everything: no window.parent.document, no document.cookie, and the browser
//   sends no cookie with its requests (Sec-Fetch-Site cross-site, Origin null). The server also refuses the session
//   cookie on such requests (cookieAllowed), in case a browser did send it;
// - what such a page may load and call comes from its own token, in the path: /_c/<token>/<the usual path>. The panel
//   mints one per item (POST /api/canvas-origin/token, with the panel token), loads the frame there and hands the
//   token to the page's bridge by postMessage. A navigation to /canvas/… or /tools/…/app/ with the cookie (Open in a
//   new tab, the server's own Point & say screenshot) is redirected to a fresh one. A token is scoped to one item or
//   tool app (its files, its state and messages, /files to read, the few panel routes its tool needs) and expires
//   IDLE_MS after its last use (the bridge pings while the page is open), MAX_MS at the latest;
// - responses under /_c/ carry Access-Control-Allow-Origin: * (the page's origin is "null"), never credentials.
//
// Nothing changes for the network: no new port or host name, so the launchpad's frame, tailscale serve, Caddy, Kriya
// Desktop and the Android app work as before.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { getTool } from './tools.ts';

export const PREFIX = '/_c/';
export const IDLE_MS = 30 * 60_000;
export const MAX_MS = 24 * 3600_000;
const MAX_TOKENS = 2000;

/** The sandbox of a canvas document: scripts, forms, popups (sandboxed too), dialogs and downloads; never same-origin. */
export const SANDBOX = 'allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock allow-presentation allow-orientation-lock';
export const SANDBOX_CSP = `sandbox ${SANDBOX}`;
/** An app of the OS view: the same, and it loads and calls nothing outside this server. */
export const UNIVERSE_CSP = `${SANDBOX_CSP}; default-src 'self' blob: data:; script-src 'self' blob: 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; form-action 'none'; base-uri 'none'`;

export type Scope = { kind: 'canvas'; item: string } | { kind: 'tool'; slug: string; item: string | null } | { kind: 'universe'; app: string; item: null };
export type Grant<V> = { scope: Scope; viewer: V; created: number; used: number };

// The panel routes a tool's app may call besides its own (they check the viewer themselves).
const TOOL_ROUTES: Record<string, RegExp[]> = {
  mail: [/^\/api\/mail\/\w+$/],
  gmail: [/^\/api\/mail\/\w+$/], // its earlier name (MAIL1)
  'web-browser': [/^\/api\/browser-handoffs\/bh[a-z0-9]{6}(\/done)?$/],
};
// Static and public files any page may load: the bridge, the panel's kit and icons, the brand.
const STATIC = /^\/(_upa\/bridge\.js|_upa\/fonts\/|ui\/|vendor\/|brand\/|product\/|favicon)/;

const tokens = new Map<string, Grant<unknown>>();

/** This server's run, as the canvas origin's /_upa/hello says it (the panel compares it with its own state's). */
export const BOOT = crypto.randomBytes(9).toString('base64url');
/** The panel page's <meta name="upa-canvas">: where the canvas origin is, so the panel checks it while it starts. */
export const meta = (c: { offset: number; url: string | null }) => `<meta name="upa-canvas" content="${JSON.stringify({ ...c, id: BOOT }).replace(/"/g, '&quot;')}">`;
/** What the canvas origin's port serves without a token: the bridge and the brand. */
export const PUBLIC = /^\/(_upa\/bridge\.js|brand\/|product\/|favicon)/;

const h = (req: http.IncomingMessage, k: string) => String(req.headers[k] ?? '').toLowerCase();

/** The scope a canvas URL (as the panel shows it) belongs to, or null when it isn't a canvas page or tool app. */
export function scopeOf(u: string): Scope | null {
  let url: URL;
  try {
    url = new URL(u, 'http://local');
  } catch {
    return null;
  }
  const c = url.pathname.match(/^\/canvas\/([\w-]+)\//);
  if (c) return { kind: 'canvas', item: c[1] };
  // An app of the OS view (web/universe/frame.html): files under /ui/ and nothing else; the desk's page does the rest.
  if (url.pathname === '/ui/universe/frame.html') {
    const app = url.searchParams.get('app') ?? '';
    return /^[a-z][a-z0-9]{1,15}$/.test(app) ? { kind: 'universe', app, item: null } : null;
  }
  const t = url.pathname.match(/^\/tools\/([\w-]+)\/app(\/|$)/);
  if (t) {
    const item = url.searchParams.get('item');
    return { kind: 'tool', slug: t[1], item: item && /^[\w-]+$/.test(item) ? item : null };
  }
  return null;
}

/**
 * A new token for the scope; `chosen`: the panel's own (it puts it in the frame's URL at once), if well-formed and new.
 * Or one it chose before for the same scope and viewer: an open page's, which goes on being good, also when it had run
 * out while the device slept (web/canvasframe.js renew).
 */
export function mint<V>(scope: Scope, viewer: V, now = Date.now(), chosen?: unknown): string {
  sweep(now);
  const had = typeof chosen === 'string' ? tokens.get(chosen) : undefined;
  if (had && JSON.stringify([had.scope, had.viewer]) === JSON.stringify([scope, viewer])) return (had.used = now), chosen as string;
  while (tokens.size >= MAX_TOKENS) tokens.delete(tokens.keys().next().value!);
  const t = typeof chosen === 'string' && TOKEN_RE.test(chosen) && !tokens.has(chosen) ? chosen : crypto.randomBytes(24).toString('base64url');
  tokens.set(t, { scope, viewer, created: now, used: now });
  return t;
}
const TOKEN_RE = /^[\w-]{32}$/;

/** The grant of a token, waiting up to `ms` for the panel to register it (its frame's request may come first). */
export async function await_<V>(t: string, ms = 3000): Promise<Grant<V> | null> {
  for (const end = Date.now() + ms; ; ) {
    const g = lookup<V>(t);
    if (g || Date.now() >= end) return g;
    await new Promise((r) => setTimeout(r, 40));
  }
}

function sweep(now: number) {
  for (const [t, g] of tokens) if (dead(g, now)) tokens.delete(t);
}
const dead = (g: Grant<unknown>, now: number) => now - g.used > IDLE_MS || now - g.created > MAX_MS;

/** The live grant of a token (its use slides the idle expiry), or null. */
export function lookup<V>(t: string, now = Date.now()): Grant<V> | null {
  const g = tokens.get(t);
  if (!g) return null;
  if (dead(g, now)) return (tokens.delete(t), null);
  g.used = now;
  return g as Grant<V>;
}

/** May a page holding this scope make this request? Only its own item or app, and what a page of it needs. */
export function allows(scope: Scope, p: string, method: string): boolean {
  const read = method === 'GET' || method === 'HEAD';
  if (scope.kind === 'universe') return read && /^\/(ui|brand)\//.test(p);
  if (STATIC.test(p) || p === '/_upa/ping' || p === '/_upa/storage' || p === '/_upa/events') return true;
  if (p === '/files') return read && !(scope.kind === 'tool' && scope.slug.startsWith('lr-')); // a review copy (livereview.ts) has its own files only
  const item = scope.item;
  if (item) {
    if (p === `/api/canvas/${item}`) return read;
    if (p === `/api/canvas/${item}/state` || p === `/api/canvas/${item}/send`) return method === 'POST';
  }
  if (scope.kind === 'canvas') return p.startsWith(`/canvas/${scope.item}/`);
  if (p === `/tools/${scope.slug}/app` || p.startsWith(`/tools/${scope.slug}/app/`)) return true;
  if (scope.slug === 'mail' && getTool('mail')?.source === 'user') return false; // their own tool of that name: not the mailbox
  return (TOOL_ROUTES[scope.slug] ?? []).some((r) => r.test(p));
}

let appRoute: ((item: string, p: string) => string | null) | null = null;
/** Where a canvas app's root-absolute request goes (canvas.ts appRoute; set by http.ts, canvas.ts isn't imported here). */
export const setAppRoute = (f: typeof appRoute) => void (appRoute = f);

export type Entered<V> = { token: string; grant: Grant<V>; rest: string } | { error: number; message: string } | null;

/**
 * A request under /_c/<token>/: its grant and the path it asks for, or why not. Not under /_c/: null. Answers the
 * CORS preflight itself (the page's origin is "null").
 */
export async function enter<V>(req: http.IncomingMessage, res: http.ServerResponse, url: URL, side: 'panel' | 'canvas' = 'panel'): Promise<Entered<V> | 'done'> {
  const m = url.pathname.match(/^\/_c\/([\w-]{32})(\/.*)$/);
  if (!m) return url.pathname.startsWith(PREFIX) ? { error: 404, message: 'not found' } : null;
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-expose-headers', '*');
  // A process of their own (Chrome; elsewhere it does nothing): a page that hangs doesn't stop the window it is in, which has
  // to stay movable and closable. On every page here, since the browser decides it with the first one of an origin.
  if (side === 'canvas') res.setHeader('origin-agent-cluster', '?1');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-methods': 'GET, HEAD, POST, PUT, PATCH, DELETE',
      'access-control-allow-headers': String(req.headers['access-control-request-headers'] ?? 'content-type').slice(0, 500),
      'access-control-max-age': '600',
    });
    res.end();
    return 'done';
  }
  const grant = await await_<V>(m[1]);
  if (!grant) return { error: 401, message: 'this page’s canvas token expired: reload it from the panel' };
  // On the panel's port, the panel itself never loads code from under /_c/ (panelauth.scriptGate's rule for it).
  if (side === 'panel' && h(req, 'sec-fetch-site') === 'same-origin' && /script|worker/.test(h(req, 'sec-fetch-dest'))) return { error: 403, message: 'not a script for the panel' };
  const rest = m[2] + url.search;
  try {
    decodeURI(m[2]);
  } catch {
    return { error: 400, message: 'bad path' };
  }
  if (!allows(grant.scope, m[2], req.method ?? 'GET')) {
    // SB1: a canvas app's page calling its server at the root (fetch('/api/items')): that app's same path, not Kriya's.
    const alt = grant.scope.kind === 'canvas' && grant.scope.item ? appRoute?.(grant.scope.item, m[2]) : null;
    if (alt) return { token: m[1], grant, rest: alt + url.search };
    return { error: 403, message: 'outside this page’s canvas scope' };
  }
  return { token: m[1], grant, rest };
}

/**
 * May the session cookie stand for the user on this request? Browsers send it from the canvas origin too (cookies are
 * per host, not per port), so: not on a request from another origin of this site or from elsewhere (Sec-Fetch-Site
 * same-site / cross-site) unless it is a plain navigation (a link, the launchpad's frame), never on one an
 * opaque-origin page made (Origin "null"). The panel's own requests (same-origin) and clients without Fetch Metadata
 * keep it.
 */
export function cookieAllowed(req: http.IncomingMessage): boolean {
  if (h(req, 'origin') === 'null') return false;
  const site = h(req, 'sec-fetch-site');
  if (site !== 'same-site' && site !== 'cross-site') return true;
  return h(req, 'sec-fetch-mode') === 'navigate' && (req.method === 'GET' || req.method === 'HEAD');
}

/**
 * A navigation with the cookie to a canvas page or tool app (Open in a new tab, a bookmark, the server's own
 * screenshot browser): where to send it instead, under a fresh token. Only a navigation the user or the panel made
 * (Sec-Fetch-Site none or same-origin); null otherwise (then the page is served as before, for clients without
 * Fetch Metadata).
 */
export function redirectFor<V>(req: http.IncomingMessage, url: URL, viewer: V): string | null {
  if (h(req, 'sec-fetch-mode') !== 'navigate' || !['none', 'same-origin'].includes(h(req, 'sec-fetch-site'))) return null;
  if (req.method !== 'GET' && req.method !== 'HEAD') return null;
  const scope = scopeOf(url.pathname + url.search);
  return scope ? `${PREFIX}${mint(scope, viewer)}${url.pathname}${url.search}` : null;
}

/** Rewrite root-relative URLs in a page's own HTML attributes onto its token, so /files?… and the like still load. */
export function rewriteHtml(html: string, token: string): string {
  return html.replace(/(\s(?:src|href|action|poster|data)\s*=\s*["'])\/(?!_c\/|\/)/gi, `$1${PREFIX}${token}/`);
}

// ---- the page's localStorage (an opaque origin has none): kept here per scope and viewer, read by the bridge ----

const STORAGE_MAX = 512 * 1024;
const scopeKey = (s: Scope) => (s.kind === 'canvas' ? `canvas-${s.item}` : s.kind === 'universe' ? `universe-${s.app}` : `tool-${s.slug}`);
const storageFile = (dir: string, s: Scope, uid: string | undefined) => path.join(dir, `${scopeKey(s)}.${(uid ?? 'owner').replace(/[^\w-]/g, '_').slice(0, 40)}.json`);

export function readStorage(dir: string, s: Scope, uid?: string): Record<string, string> {
  try {
    const j = JSON.parse(fs.readFileSync(storageFile(dir, s, uid), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

export function writeStorage(dir: string, s: Scope, uid: string | undefined, body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) out[String(k).slice(0, 200)] = String(v);
  const text = JSON.stringify(out);
  if (text.length > STORAGE_MAX) return false;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(storageFile(dir, s, uid), text);
  return true;
}

/** Tests. */
export function _reset() {
  tokens.clear();
}
