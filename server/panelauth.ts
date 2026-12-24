// Approvals only from the panel (batch 7 MUST-FIX, docs/PROMPT-INJECTION.md "Approvals only from the panel").
// Canvas pages and tool apps were served on the panel's own origin, so a script there (the assistant wrote it, maybe
// from injected content) sent the user's cookie with every request. Since item 56 they run on their own origin
// (canvasorigin.ts); these checks stay as the second line. The cookie alone must not decide an approval,
// mark a message as spoken (the agent decides by voice on a spoken one: decide_approval_by_voice), or open a cookie
// voice session (it answers approvals). Those need the panel token as well:
// - it is put into the panel page (<meta name="upa-panel">) only when the browser NAVIGATES to it: never for fetch()
//   (Sec-Fetch-Mode is not navigate), and never for a panel framed by a page of this origin (an iframe of / made by
//   a canvas page: Sec-Fetch-Dest iframe, Sec-Fetch-Site same-origin, no user activation). A reload in the launchpad
//   frame carries Sec-Fetch-User ?1 and gets one. Browsers set these headers themselves; page scripts can't.
// - the panel page is served with COOP noopener-allow-popups, so a window.open('/') from a canvas page gets no handle
//   on the new panel; web/panelauth.js reads and removes the meta at once, keeps the token in module scope, sends it
//   with a fetch captured before any canvas frame exists, and drops it when it finds itself inside its own origin.
// - one token per page load, random, kept in memory for 24 hours (the newest 500).
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';

const TTL_MS = 24 * 3600_000;
const MAX = 500;
const tokens = new Map<string, number>(); // token → expiry
/** Unique per-process ID so the panel UI knows whether the server truly restarted vs a stale/evicted token. */
export const BOOT_ID = crypto.randomBytes(8).toString('base64url');

const h = (req: http.IncomingMessage, k: string) => String(req.headers[k] ?? '').toLowerCase();

/** May this request for the panel page get a token? Only a real navigation to it that no page of this origin framed. */
export function mayIssue(req: http.IncomingMessage): boolean {
  if (h(req, 'sec-fetch-mode') !== 'navigate') return false;
  const dest = h(req, 'sec-fetch-dest');
  if (dest === 'document') return true;
  if (dest !== 'iframe') return false;
  return h(req, 'sec-fetch-site') !== 'same-origin' || h(req, 'sec-fetch-user') === '?1';
}

export function issue(now = Date.now()): string {
  for (const [t, exp] of tokens) if (exp < now) tokens.delete(t);
  while (tokens.size >= MAX) tokens.delete(tokens.keys().next().value!);
  const t = crypto.randomBytes(24).toString('base64url');
  tokens.set(t, now + TTL_MS);
  return t;
}

export function valid(t: unknown, now = Date.now()): boolean {
  if (typeof t !== 'string' || !/^[\w-]{32}$/.test(t)) return false;
  const exp = tokens.get(t);
  return !!exp && exp >= now;
}

/** Did this request come from the panel itself (the x-upa-panel header, or ?panel= for a WebSocket)? */
export function fromPanel(req: http.IncomingMessage, url?: URL): boolean {
  return valid(req.headers['x-upa-panel']) || (!!url && valid(url.searchParams.get('panel')));
}

/** The panel page with its token (when the request may have one), and the headers that keep it to the panel. */
export function panelPage(req: http.IncomingMessage, html: string): { html: string; headers: Record<string, string> } {
  const metas = [
    mayIssue(req) ? `<meta name="upa-panel" content="${issue()}">` : '',
    `<meta name="upa-boot" content="${BOOT_ID}">`,
  ].filter(Boolean).join('\n');
  return {
    html: html.replace(/<head>/i, `<head>\n${metas}`),
    headers: { 'cache-control': 'no-store', 'cross-origin-opener-policy': 'noopener-allow-popups', 'content-security-policy': PANEL_CSP + frameAncestors() },
  };
}

/**
 * Who may frame the panel page (red team 0.4.11): UPA_FRAME_ANCESTORS, e.g. "'self' https://launchpad.example:18800"
 * (the launchpad's origins). Sources other than 'self', 'none' and plain origins are left out.
 * Unset: Kriya One without a launchpad (KRIYA_MODE=one, no UPA_LAUNCHPAD_URL: the Kriya apps load it top level)
 * gets 'self' (M6: no page on another port of the host frames it at all); the multi-agent panel gets none (the
 * launchpad frames it from an origin this server doesn't know), and web/panelauth.js then drops the token of a panel
 * framed deeper than one level or by its own canvas origin.
 */
export function frameAncestors(env: NodeJS.ProcessEnv = process.env): string {
  const list = String(env.UPA_FRAME_ANCESTORS ?? '').split(/\s+/).filter((s) => s === "'self'" || s === "'none'" || /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(s));
  if (list.length) return `; frame-ancestors ${list.join(' ')}`;
  return env.KRIYA_MODE === 'one' && !env.UPA_LAUNCHPAD_URL ? "; frame-ancestors 'self'" : '';
}

// web/kit/bootguard.js goes INTO the page (renderIndex, renderOne): a guard loaded as a file of its own is lost with
// the very request failure it is there for (a network change aborts every request in flight, its own included).
// It is the one inline script the panel allows, by its hash.
const BOOTGUARD = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'kit', 'bootguard.js'), 'utf8').trim();
if (/<\/script/i.test(BOOTGUARD)) throw new Error('web/kit/bootguard.js must not contain </script');
export const BOOTGUARD_SCRIPT = `<script>${BOOTGUARD}</script>`;
export const BOOTGUARD_HASH = `sha256-${crypto.createHash('sha256').update(BOOTGUARD).digest('base64')}`;

// The panel page runs only this server's scripts: a canvas page can't run code in it to use its token (no inline
// script but the boot guard above, no handler, eval, blob: or data: script), and scriptGate keeps a canvas page's
// own files out of it.
export const PANEL_CSP = `script-src 'self' '${BOOTGUARD_HASH}'; object-src 'none'; base-uri 'self'; img-src 'self' data: blob:`;

/**
 * The CSP of a static page of web/ with inline scripts of its own (the sign-in page): its scripts by their hashes,
 * read from the template (no placeholder is ever inside a script there), so nothing injected into the page runs.
 */
export function staticPageCsp(file: string): string {
  const html = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', file), 'utf8');
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => {
    if (m[1].includes('{{')) throw new Error(`web/${file}: a placeholder inside an inline script`);
    return `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`;
  });
  return `script-src 'self' ${hashes.join(' ')}; object-src 'none'; base-uri 'self'; form-action 'self'; img-src 'self' data: blob:`;
}
export const LOGIN_CSP = staticPageCsp('login.html');

/** A rendered page's CSP (red team 0.4.11 low: the help page): this server's scripts, and its inline ones by hash. */
export function pageCsp(html: string): string {
  const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${crypto.createHash('sha256').update(m[1]!).digest('base64')}'`);
  return `script-src 'self'${hashes.map((h) => ' ' + h).join('')}; object-src 'none'; base-uri 'self'; form-action 'self'; img-src 'self' data: blob:` + frameAncestors();
}

/** A static notice with no script at all (the VS Code page): its own inline style only. */
export const NOTICE_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

/** "; Secure" for a cookie set over https (TLS here, or a proxy in front that says X-Forwarded-Proto: https). */
export const cookieSecure = (req: { socket?: unknown; headers: Record<string, string | string[] | undefined> }) =>
  (req.socket as { encrypted?: boolean } | undefined)?.encrypted || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';

const SCRIPT_DEST = new Set(['script', 'worker', 'sharedworker', 'serviceworker', 'audioworklet', 'paintworklet']);
const PANEL_CODE = /^\/(ui|vendor)\//;
/**
 * May this request load as a script? Only the panel's own code (/ui/, /vendor/) loads into the panel page. Anything
 * else of this origin (a canvas page's or tool app's file, /files) loads as a script only for a page that isn't the
 * panel: its Referer is that page. Missing Referer (no-referrer) or the panel's own: refused. Not a script: allowed.
 */
export function scriptGate(req: http.IncomingMessage, p: string): boolean {
  // /sw.js: Kriya One's service worker, registered from the panel page itself (web/pwa.js); it was refused from "/".
  if (!SCRIPT_DEST.has(h(req, 'sec-fetch-dest')) || PANEL_CODE.test(p) || p === '/sw.js') return true;
  const ref = String(req.headers.referer ?? '');
  if (!ref) return false;
  try {
    const r = new URL(ref);
    return !(r.pathname === '/' || r.pathname === '/index.html');
  } catch {
    return false;
  }
}

/**
 * A settings change from a page that never had a token (R9): the settings page opened by the assistant's web browser
 * (a Chromium in the container at http://host.docker.internal:…: Chromium sends Sec-Fetch-* only to https, localhost
 * and 127.0.0.1, so mayIssue never issues one there), a page framed by another, or plain http from another device.
 * Refused on purpose (a token there would let that browser decide approvals too); said plainly, with the way the
 * assistant changes a setting (settings_change, which asks the owner).
 */
export const SETTINGS_REFUSED = 'Settings can only be changed by you, in your own browser. This page has no settings key: it was opened by the assistant\'s web browser, inside another page, or over plain http from another device (use HTTPS there: Settings → Devices → Open Kriya from other devices). The assistant changes a setting with settings_change, which asks for your approval.';

/** Did this request carry a panel token at all (valid or not)? */
export const hasPanelHeader = (req: http.IncomingMessage) => String(req.headers['x-upa-panel'] ?? '') !== '';

export const REFUSED = 'approval decisions are taken only from the panel itself (tap Approve on the card, or decide by voice): a page on the canvas cannot decide one';

/** Tests. */
export function _reset() {
  tokens.clear();
}
