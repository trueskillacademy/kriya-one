import fs from 'node:fs';
import type http from 'node:http';
import { SANDBOX, mint, PREFIX, scopeOf } from './canvasorigin.ts';
import { madeApp } from './osnewapp.ts';
import { readPng, resize, writePng, type Picture } from './osnewappicon.ts';
import { deployHooks, readJsonInside } from './publish.ts';
import type { DeployFileEntry } from './publishfirebase.ts';
import { frameAncestors, NOTICE_CSP } from './panelauth.ts';
import { getTool } from './tools.ts';

// An app of "Add New App" on the person's own desktop or home screen (APPDESK1). The browser puts it there, after the
// person's own click (web/universe/newapp/desktop.js); here is what the browser needs for it.
//
//   - Publishable web app: when it is published it gets a web app manifest and its icons, if it has none of its own. They
//     are added to what goes online (deployHooks), the app's folder stays as it is.
//   - Kriya desktop app: /window/<slug>/ is a page of Kriya's own around the app, for a window of its own. The app inside is
//     served as everywhere else: under a canvas token, in an opaque origin, with its own CSP. (That page could not be
//     installed itself: a sandboxed page has no origin, so no manifest is accepted from it.)
//     Its id and scope are narrower than Kriya's own ("/"), so the browser keeps both side by side.
//     The page, the manifest and the icons need the sign-in like the app does; no panel token is ever in this page.
//       GET  /window/<slug>/                 the page
//       GET  /window/<slug>/app.webmanifest  the manifest · icon-192.png, icon-512.png, icon-mask.png
//       POST /window/<slug>/renew {token}    the same token is good again (after a sleep, a restart), for this app only

const SLUG = /^[a-z][a-z0-9-]{0,63}$/;
const FILES = { 'icon-192.png': 192, 'icon-512.png': 512, 'icon-mask.png': 0 } as const;
export const windowAt = (slug: string) => `/window/${slug}/`;

export interface Shown {
  slug: string;
  name: string;
  /** Names the picture: another icon has another address, so the browser asks for it. */
  at: string;
  /** The icon's own colour, for the window's title bar. */
  colour: string;
}

// ---------------------------------------------------------------- the pictures

/** The colour at the middle of the icon's four edges, on average; a grey when there is nothing. */
function edge(p: Picture): [number, number, number] {
  const sum = [0, 0, 0];
  let n = 0;
  const [near, mid, far] = [Math.floor(p.size * 0.06), p.size >> 1, p.size - 1 - Math.floor(p.size * 0.06)];
  for (const [x, y] of [[near, mid], [far, mid], [mid, near], [mid, far]] as const) {
    const i = (y * p.size + x) * 4;
    if (p.data[i + 3]! < 200) continue;
    for (let c = 0; c < 3; c++) sum[c]! += p.data[i + c]!;
    n++;
  }
  return n ? (sum.map((v) => Math.round(v / n)) as [number, number, number]) : [142, 154, 179];
}
const hex = (c: number[]) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();

/** For systems that cut an icon to a circle or a drop: the picture inside the part that always stays, its colour around it. */
export function maskable(p: Picture): Picture {
  const size = 512;
  const inner = resize(p, 400);
  const from = (size - inner.size) / 2;
  const ground = edge(p);
  const data = Buffer.alloc(size * size * 4, Buffer.from([...ground, 255]));
  for (let y = 0; y < inner.size; y++)
    for (let x = 0; x < inner.size; x++) {
      const i = (y * inner.size + x) * 4;
      const o = ((y + from) * size + x + from) * 4;
      const a = inner.data[i + 3]! / 255;
      for (let c = 0; c < 3; c++) data[o + c] = Math.round(inner.data[i + c]! * a + ground[c]! * (1 - a));
    }
  return { size, data };
}

/** Made once per picture: a resize of a large one takes a moment, and the browser asks for all of them. */
const kept = new Map<string, { colour: string; png: Map<number, Buffer> }>();
function pictures(key: string, png: () => Buffer) {
  let k = kept.get(key);
  if (!k) {
    if (kept.size > 50) kept.clear();
    kept.set(key, (k = { colour: hex(edge(readPng(png()))), png: new Map() }));
  }
  const { colour, png: sizes } = k;
  return {
    colour,
    /** 0: the one that may be cut to a shape. */
    of(size: number) {
      let b = sizes.get(size);
      if (!b) {
        const p = readPng(png());
        sizes.set(size, (b = writePng(size ? resize(p, size) : maskable(p))));
      }
      return b;
    },
  };
}

// ---------------------------------------------------------------- the manifest

const short = (name: string) => ([...name].length > 12 ? [...name].slice(0, 12).join('').trim() : name);
const manifest = (at: string, name: string, colour: string, icon: (f: keyof typeof FILES) => string) => ({
  id: at,
  name,
  short_name: short(name),
  start_url: at,
  scope: at,
  display: 'standalone',
  background_color: '#F7F7F8',
  theme_color: colour,
  icons: [
    { src: icon('icon-192.png'), sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: icon('icon-512.png'), sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: icon('icon-mask.png'), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
});
export const windowManifest = (a: Shown) => manifest(windowAt(a.slug), a.name, a.colour, (f) => `${windowAt(a.slug)}${f}?v=${a.at}`);

// ---------------------------------------------------------------- published: added when there is none

/** What a browser reads in a manifest. Anything else in a manifest.json is Kriya's own and stays here. */
const MEMBERS = ['id', 'name', 'short_name', 'description', 'lang', 'dir', 'start_url', 'scope', 'display', 'display_override', 'orientation', 'theme_color', 'background_color', 'icons', 'screenshots', 'shortcuts', 'categories'];
const LINK = /<link\b[^>]*\brel\s*=\s*(?:"manifest"|'manifest'|manifest(?=[\s/>]))[^>]*>/gi;
const COMMENT = /<!--[\s\S]*?-->/g;
const linkTo = (p: string) => `<link rel="manifest" href="${p}">`;

/** Where the page's own link to a manifest leads: a path of this site, 'elsewhere', or null when it names none. */
function named(html: string): string | null {
  const l = html.replace(COMMENT, '').match(LINK)?.[0];
  if (!l) return null;
  const href = l.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  try {
    const u = new URL(href?.[1] ?? href?.[2] ?? href?.[3] ?? '', 'http://site.invalid/index.html');
    return u.host === 'site.invalid' ? decodeURIComponent(u.pathname) : 'elsewhere';
  } catch {
    return '';
  }
}
/** The page with this link and no other to a manifest (one inside a comment stays: it is none). */
function linked(html: string, p: string): string {
  const notes: string[] = [];
  const s = html.replace(COMMENT, (c) => `<!--${notes.push(c) - 1}-->`).replace(LINK, '');
  const put = (at: RegExp) => s.replace(at, (h) => `${h}\n${linkTo(p)}`);
  const out = /<head(\s[^>]*)?>/i.test(s) ? put(/<head(\s[^>]*)?>/i) : /^\s*<!doctype[^>]*>(\s*<html(\s[^>]*)?>)?/i.test(s) ? put(/^\s*<!doctype[^>]*>(\s*<html(\s[^>]*)?>)?/i) : `${linkTo(p)}${s}`;
  return out.replace(/<!--(\d+)-->/g, (_, n) => notes[Number(n)]!);
}

/** The files of a web app as they go online, with what a browser needs to put the app on a desktop. `own`: its manifest.json. */
export function withWebManifest(files: DeployFileEntry[], app: { name: string; png: Buffer; at: string }, own: unknown = null): DeployFileEntry[] {
  const page = files.find((e) => e.webPath === '/index.html');
  if (!page) return files;
  const html = page.data!.toString('utf8');
  const has = named(html);
  if (has === 'elsewhere' || (has && files.some((e) => e.webPath === has))) return files;
  const add = (webPath: string, data: Buffer) => ({ webPath, absPath: page.absPath, data });
  if (has === '/manifest.json' && own && typeof own === 'object' && !Array.isArray(own))
    return [...files, add('/manifest.json', Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(own).filter(([k]) => MEMBERS.includes(k))), null, 2)))];
  const forgot = files.find((e) => /^\/[^/]+\.webmanifest$/.test(e.webPath));
  const at = forgot?.webPath ?? '/app.webmanifest';
  const out = files.map((e) => (e === page ? { ...e, data: Buffer.from(linked(html, at)) } : e));
  if (forgot) return out;
  const pics = pictures(`web:${app.at}`, () => app.png);
  const m = manifest('/', app.name, pics.colour, (f) => `/app-${f}?v=${app.at}`);
  return [...out, add(at, Buffer.from(JSON.stringify(m, null, 2))), ...Object.entries(FILES).map(([f, size]) => add(`/app-${f}`, pics.of(size)))];
}
deployHooks.files = (folder, files) => {
  const a = madeApp({ folder });
  if (!a || a.kind !== 'web' || a.tool) return files;
  try {
    return withWebManifest(files, { name: a.name, png: fs.readFileSync(a.icon), at: a.at }, readJsonInside(folder, 'manifest.json'));
  } catch (e) {
    console.error(`appdesk: ${a.slug} is published without a manifest: ${(e as Error).message}`);
    return files;
  }
};

// ---------------------------------------------------------------- a window of its own

/** The finished Kriya app with this name, or null: nothing else has a window. */
export function windowApp(slug: string): (Shown & { file: (f: keyof typeof FILES) => Buffer }) | null {
  const a = SLUG.test(slug) ? madeApp({ slug }) : null;
  const t = a?.tool && a.ready ? getTool(slug) : null;
  if (!a || !t?.app || t.source !== 'user') return null;
  const pics = pictures(`${a.slug}:${a.at}`, () => fs.readFileSync(a.icon));
  return { slug: a.slug, name: a.name, at: a.at, colour: pics.colour, file: (f) => pics.of(FILES[f]) };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** `token`: null when the request came from another site; then the person opens the app with a click of their own. */
export function windowPage(a: Shown, token: string | null): string {
  const at = windowAt(a.slug);
  const name = esc(a.name);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${name}</title>
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="${a.colour}"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="${name}">
<link rel="manifest" href="${at}app.webmanifest" crossorigin="use-credentials">
<link rel="icon" type="image/png" href="${at}icon-192.png?v=${a.at}"><link rel="apple-touch-icon" href="${at}icon-192.png?v=${a.at}">
<link rel="stylesheet" href="/ui/appwindow.css"><script src="/ui/pwa.js" defer></script><script type="module" src="/ui/appwindow.js"></script></head>
<body data-slug="${a.slug}" data-name="${name}"${token ? ` data-token="${token}"` : ''}>${
    token ? `<iframe title="${name}" sandbox="${SANDBOX}" src="${PREFIX}${token}/tools/${a.slug}/app/"></iframe>` : `<main><h1>${name}</h1><p><a href="${at}">Open it</a></p></main>`
  }</body></html>`;
}
const GONE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Not here any more</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{color-scheme:light dark}body{display:grid;place-items:center;min-height:90vh;margin:0;font:16px/1.5 system-ui,sans-serif}main{max-width:26rem;padding:2rem}</style></head><body><main><h1>This app is not here any more</h1><p>It was deleted in Kriya. You can remove its icon from this computer or phone like any other app.</p></main></body></html>`;

/** The page's own rules: Kriya's script and style, the app's frame, nothing else; and nobody frames it. */
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** After the sign-in the person is back in the app's window: what the sign-in page's address carries. */
export const backQuery = (p: string) => {
  const s = p.match(/^\/window\/([^/]+)\/?$/)?.[1];
  return s && SLUG.test(s) ? `app=${s}` : '';
};
/** And where the sign-in leads, from the address of the page that sent the password. Only ever a window, never another address. */
export function backFrom(referer: unknown): string {
  try {
    const u = new URL(String(referer));
    const s = u.pathname === '/login' ? u.searchParams.get('app') : null;
    return s && SLUG.test(s) ? windowAt(s) : '/';
  } catch {
    return '/';
  }
}

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
/** /window/…, for a person who is signed in, on the panel's port only, never for a page under a canvas token (http.ts). */
export async function route<V>(req: http.IncomingMessage, res: http.ServerResponse, p: string, who: V, json: Json, readJson: (req: http.IncomingMessage, limit?: number) => Promise<any>): Promise<boolean> {
  if (!p.startsWith('/window/')) return false;
  const [, slug = '', file] = p.match(/^\/window\/([^/]*)(?:\/(.*))?$/) ?? [];
  const send = (status: number, type: string, body: string | Buffer, csp = CSP) => void res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': csp, 'cross-origin-resource-policy': 'same-origin' }).end(body);
  const a = windowApp(slug);
  const site = String(req.headers['sec-fetch-site'] ?? '');
  const read = req.method === 'GET' || req.method === 'HEAD';
  if (!a) return send(404, 'text/html; charset=utf-8', GONE, NOTICE_CSP + frameAncestors()), true;
  const url = `/tools/${a.slug}/app/`;
  if (file === undefined && read) return void res.writeHead(301, { location: windowAt(a.slug) }).end(), true;
  if (file === '' && read) {
    res.setHeader('cross-origin-opener-policy', 'noopener-allow-popups');
    // A token only for a page the person or Kriya opened, as for the app's own address (canvasorigin.redirectFor).
    const token = site === 'none' || site === 'same-origin' ? mint(scopeOf(url)!, who) : null;
    return send(200, 'text/html; charset=utf-8', windowPage(a, token)), true;
  }
  if (file === 'app.webmanifest' && read) return send(200, 'application/manifest+json', JSON.stringify(windowManifest(a), null, 2)), true;
  if (file && read && Object.hasOwn(FILES, file)) return send(200, 'image/png', a.file(file as keyof typeof FILES)), true;
  if (file === 'renew' && req.method === 'POST') {
    if (site !== 'same-origin') return json(res, 403, { error: 'only from the app’s own window' }), true;
    const b = await readJson(req, 1024).catch(() => null);
    return json(res, 200, { token: mint(scopeOf(url)!, who, Date.now(), b?.token) }), true;
  }
  return json(res, 404, { error: 'not found' }), true;
}
