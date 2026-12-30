import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { marked } from 'marked';
import { bus, type CanvasShown } from './bus.ts';
import { config, paths } from './config.ts';
import { PORT_BLOCK, PORT_BLOCKS, PORT_FIRST } from './sessionports.ts';
import { enqueue, turnOrigin } from './inbox.ts';
import { newId, now, store, type Approval, type CanvasItem, type CanvasVersion, type HostWorkerSpec } from './store.ts';
import { afterNewVersion } from './canvasprune.ts';
import { classifyCanvasLifecycle, isCanvasLifecycle, resolveItemLifecycle, type CanvasLifecycle } from './canvaslifecycle.ts';
import { voiceAllowed } from './companionrules.ts';
import { supersededIds } from './approvalsupersede.ts';
import { cleanPins, cleanViewport, formatReview, renderReview, type Review, type ReviewMode } from './review.ts';
import { canonicalSlug, getTool, readSecrets } from './tools.ts';
import { checkFrame } from './framecheck.ts';
import { outsideOrigins } from './csp.ts';
import { appLogFile, appLogTail, checkApp, ensureApp, type AppCheck } from './apps.ts';
import { redactor } from './workertranscript.ts';

// The right pane: items (pages the master wrote, tool apps, URLs), each with versions, a shared JSON state and
// at most one pending approval.

export class CanvasError extends Error {}

export function itemUrl(item: CanvasItem, n = item.current): string {
  // VS Code (server/vscode.ts) opens the folder in its state: a new folder is a new URL, so the panel reloads it there.
  if (item.kind === 'tool' && item.tool === 'vscode' && typeof item.state?.folder === 'string') return `/tools/vscode/app/?folder=${encodeURIComponent(item.state.folder)}&item=${item.id}`;
  if (item.kind === 'tool') return `/tools/${canonicalSlug(item.tool!)}/app/?item=${item.id}`;
  const v = item.versions.find((x) => x.n === n) ?? item.versions.at(-1)!;
  if (item.kind === 'url') return v.url!;
  return `/canvas/${item.id}/v${v.n}/${v.backend ? '' : encodeURI(v.entry ?? 'index.html')}`;
}

export function itemView(item: CanvasItem) {
  const approval = item.approvalId ? store.state.approvals.find((a) => a.id === item.approvalId) ?? null : null;
  const lc = resolveItemLifecycle(item);
  return {
    id: item.id,
    title: item.title,
    kind: item.kind,
    tool: item.tool ? canonicalSlug(item.tool) : null,
    current: item.current,
    versions: item.versions.map((v) => ({ n: v.n, createdAt: v.createdAt, note: v.note ?? null, url: itemUrl(item, v.n), frameBlocked: v.frameBlocked ?? null, review: reviewView(v.reviews?.at(-1)) })),
    url: itemUrl(item),
    approval,
    updatedAt: item.updatedAt,
    lifecycle: lc.lifecycle,
    lifecycleSource: lc.lifecycleSource,
    lifecycleReason: lc.lifecycleReason,
  };
}

/** The last review of a version, for the panel's "show last review pins" (no element dumps). */
function reviewView(r: Review | undefined) {
  if (!r) return null;
  return { id: r.id, ts: r.ts, version: r.version, viewport: r.viewport, image: r.image, pins: r.pins.map((p) => ({ n: p.n, note: p.note, x: p.x, y: p.y, nx: p.nx, ny: p.ny, box: p.box ?? null, el: p.el?.path ?? null, elRect: p.el?.rect ?? null })) };
}

/** Review mode as the panels get it: on or off, and a counter that goes up with every change. */
export function reviewModeView() {
  const r = store.state.canvas.review;
  return { on: !!r?.on, seq: r?.seq ?? 0, by: r?.by ?? null, at: r?.at ?? null };
}

export function canvasView() {
  return { items: store.state.canvas.items.filter((i) => !i.closed).map(itemView), focus: store.state.canvas.focus, review: reviewModeView() };
}

/**
 * opened: the assistant just brought this item to the front (the OS view shows a tool in its own window then). shown: it just
 * showed or updated this page (the OS view brings its Whiteboard to the front with it).
 */
export function publishCanvas(opened?: string, shown?: CanvasShown) {
  const v = canvasView();
  bus.publish({ type: 'canvas', items: v.items, focus: v.focus, review: v.review, ...(opened ? { opened } : {}), ...(shown ? { shown } : {}) });
}

export function getItem(id: string): CanvasItem {
  const item = store.state.canvas.items.find((i) => i.id === id);
  if (!item) throw new CanvasError(`no canvas item ${id}`);
  return item;
}

const MD_TEMPLATE = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:light dark;--fg:#1d1d1f;--bg:#fff;--mute:#6b6b70;--line:#e3e3e8;--code:#f4f4f6}
@media (prefers-color-scheme:dark){:root{--fg:#ececf0;--bg:#16161a;--mute:#9a9aa3;--line:#2c2c33;--code:#202027}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:760px;margin:0 auto;padding:32px 24px 64px}
h1,h2,h3{line-height:1.25}h1{font-size:1.8em}a{color:#3b6cff}
code{background:var(--code);padding:.1em .35em;border-radius:4px;font-size:.92em}
pre{background:var(--code);padding:12px 14px;border-radius:8px;overflow:auto}pre code{background:none;padding:0}
table{border-collapse:collapse;width:100%}td,th{border:1px solid var(--line);padding:6px 10px;text-align:left}
blockquote{margin:0;padding-left:14px;border-left:3px solid var(--line);color:var(--mute)}img{max-width:100%}
</style></head><body><main>${body}</main></body></html>`;

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Render Markdown to the same light/dark HTML document for both `markdown` and `.md`/`.markdown` `file` inputs. */
export function renderMarkdownPage(title: string, md: string): string {
  return MD_TEMPLATE(title, marked.parse(md, { async: false }) as string);
}

const MARKDOWN_FILE = /\.(md|markdown)$/i;

export interface ShowArgs {
  title: string;
  item_id?: string;
  html?: string;
  markdown?: string;
  file?: string;
  folder?: string;
  url?: string;
  note?: string;
  focus?: boolean;
  outside_origins?: string[];
  lifecycle?: CanvasLifecycle;
  /** The server's own step, not something to look at: nobody is told. */
  quiet?: boolean;
}

/** Show a page on the canvas: a new item, or a new version of `item_id`. */
export function showPage(a: ShowArgs) {
  const sources = [a.html, a.markdown, a.file, a.folder, a.url].filter((x) => x !== undefined && x !== '');
  if (sources.length !== 1) throw new CanvasError('give exactly one of html, markdown, file, folder or url');
  if (a.lifecycle !== undefined && !isCanvasLifecycle(a.lifecycle)) {
    throw new CanvasError('lifecycle must be temporary, permanent or undecided');
  }
  const existing = a.item_id ? getItem(a.item_id) : null;
  if (existing && existing.kind === 'tool') throw new CanvasError(`${existing.id} is a tool item; use canvas_set_state`);
  const id = existing?.id ?? newId('c');
  const n = (existing?.versions.at(-1)?.n ?? 0) + 1;
  const dir = path.join(paths.canvas, id, `v${n}`);
  const v: CanvasVersion = { n, createdAt: now(), note: a.note };
  let outside: string[];
  try {
    outside = outsideOrigins(a.outside_origins);
  } catch (e) {
    throw new CanvasError((e as Error).message);
  }
  if (outside.length) v.outside = outside;

  let hasAppJson = false;
  if (a.url) {
    const local = localUrlProblem(a.url);
    if (local) throw new CanvasError(local);
    v.url = a.url;
  } else {
    fs.mkdirSync(dir, { recursive: true });
    v.dir = dir;
    if (a.html !== undefined) {
      fs.writeFileSync(path.join(dir, 'index.html'), a.html);
      v.entry = 'index.html';
    } else if (a.markdown !== undefined) {
      fs.writeFileSync(path.join(dir, 'index.md'), a.markdown);
      fs.writeFileSync(path.join(dir, 'index.html'), renderMarkdownPage(a.title, a.markdown));
      v.entry = 'index.html';
    } else if (a.file) {
      const src = path.resolve(a.file);
      if (!fs.existsSync(src) || !fs.statSync(src).isFile()) throw new CanvasError(`no such file: ${src}`);
      const base = path.basename(src);
      const dest = path.join(dir, base);
      fs.copyFileSync(src, dest);
      // CV-MD1: browsers download text/markdown (leaving the canvas iframe blank); render .md/.markdown through the same pipeline as `markdown`.
      if (MARKDOWN_FILE.test(base)) {
        fs.writeFileSync(path.join(dir, 'index.html'), renderMarkdownPage(a.title || base, fs.readFileSync(dest, 'utf8')));
        v.entry = 'index.html';
      } else {
        v.entry = base;
      }
      shareTree(dir);
      v.source = src;
    } else if (a.folder) {
      const src = path.resolve(a.folder);
      if (!fs.existsSync(path.join(src, 'index.html')) && !fs.existsSync(path.join(src, 'start.mjs')) && !fs.existsSync(path.join(src, 'start.sh')))
        throw new CanvasError(`${src} needs an index.html (or a start.mjs / start.sh that serves on $PORT)`);
      fs.cpSync(src, dir, { recursive: true, filter: (p) => !/(^|[/\\])(node_modules|\.git)([/\\]|$)/.test(path.relative(src, p)) });
      // SB1: files the assistant wrote for itself only (0600: the CRM's blank v2–v5) are readable by the app, which
      // runs as the session user, and by the server: the copy is the group's (agent) to read and write.
      shareTree(dir);
      v.backend = fs.existsSync(path.join(dir, 'start.mjs')) || fs.existsSync(path.join(dir, 'start.sh'));
      hasAppJson = fs.existsSync(path.join(src, 'app.json'));
      v.source = src;
      v.entry = 'index.html';
    }
  }

  const ts = now();
  const autoLc = () =>
    classifyCanvasLifecycle({
      kind: a.url ? 'url' : 'page',
      title: a.title || existing?.title,
      backend: !!v.backend,
      hasAppJson,
      isFile: !!a.file,
      source: v.source,
      url: v.url,
      note: a.note,
    });
  const item = store.update((s) => {
    if (existing) {
      existing.versions.push(v);
      existing.current = n;
      existing.title = a.title || existing.title;
      existing.updatedAt = ts;
      existing.closed = false;
      // CV2: user's explicit lifecycle choice is sticky across future versions and auto-heuristics.
      if (existing.lifecycleSource !== 'user') {
        if (a.lifecycle) {
          existing.lifecycle = a.lifecycle;
          existing.lifecycleSource = 'assistant';
          existing.lifecycleReason = 'Marked by Kriya';
        } else if (!existing.lifecycle || existing.lifecycleSource === 'auto') {
          const cls = autoLc();
          existing.lifecycle = cls.lifecycle;
          existing.lifecycleSource = 'auto';
          existing.lifecycleReason = cls.reason;
        }
      }
      if (a.focus !== false) s.canvas.focus = existing.id;
      return existing;
    }
    const lc = a.lifecycle
      ? { lifecycle: a.lifecycle, lifecycleSource: 'assistant' as const, lifecycleReason: 'Marked by Kriya' }
      : (() => {
          const cls = autoLc();
          return { lifecycle: cls.lifecycle, lifecycleSource: 'auto' as const, lifecycleReason: cls.reason };
        })();
    const item: CanvasItem = {
      id,
      title: a.title,
      kind: a.url ? 'url' : 'page',
      ...(v.backend || (v.dir && fs.existsSync(path.join(v.dir, 'app.json'))) ? { live: true } : {}), // an app
      versions: [v],
      current: n,
      state: {},
      approvalId: null,
      createdAt: ts,
      updatedAt: ts,
      closed: false,
      ...lc,
    };
    s.canvas.items.push(item);
    if (a.focus !== false) s.canvas.focus = id;
    return item;
  });
  afterNewVersion(item); // the oldest versions beyond "Canvas versions to keep" go (canvasprune.ts)
  publishCanvas(undefined, a.quiet ? undefined : { id: item.id, n, front: a.focus !== false });
  if (v.url) void noteFrameBlock(item, v);
  // In review mode a focused item is what the user now reviews full screen.
  const reviewing = store.state.canvas.review?.on && store.state.canvas.focus === item.id;
  const lc = resolveItemLifecycle(item);
  return { item_id: item.id, version: n, url: itemUrl(item), lifecycle: lc.lifecycle, lifecycle_source: lc.lifecycleSource, ...(reviewing ? { review_mode: true } : {}) };
}

/** The group (agent: the server and the session user) may read and write the copy; what its owner may run, too. */
export function shareTree(root: string) {
  const walk = (p: string) => {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    try {
      if (st.isDirectory()) fs.chmodSync(p, (st.mode & 0o7777) | 0o2770);
      else fs.chmodSync(p, (st.mode & 0o7777) | 0o660 | (st.mode & 0o100 ? 0o010 : 0));
    } catch {
      /* not ours to change: left as it is */
    }
    if (st.isDirectory()) for (const e of fs.readdirSync(p)) walk(path.join(p, e));
  };
  walk(root);
}

const LOCAL_HOSTS = new Set(['localhost', '0.0.0.0', '[::1]', '[::]', '::1', 'ip6-localhost']);

/**
 * SB1: canvas_show with a URL of this container's own server (http://localhost:8000, 127.0.0.1, 0.0.0.0, its host
 * name): the user's browser can't reach it (a blank canvas). Kriya serves such an app itself: a folder with start.sh.
 * The refusal says how; null for any other URL (https sites, the panel's own paths).
 */
export function localUrlProblem(url: string, env: NodeJS.ProcessEnv = process.env): string | null {
  // Natively (S9) a local URL needs the user's approval unless it is a Kriya session's own port; plain dev runs allow.
  const mode = env.KRIYA_CANVAS_LOCAL_URLS ?? (env.KRIYA_RUNTIME === 'native' ? 'approve' : 'allow');
  if (mode !== 'refuse' && mode !== 'approve') return null;
  let host = '';
  let u: URL;
  try {
    u = new URL(/^[a-z][\w+.-]*:\/\//i.test(url) ? url : `http://${url}`);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (url.startsWith('/')) return null;
    host = u.hostname.toLowerCase();
  } catch {
    return null;
  }
  const own = [os.hostname().toLowerCase(), ...Object.values(os.networkInterfaces()).flat().map((i) => i?.address?.toLowerCase() ?? '')].filter(Boolean);
  if (!(LOCAL_HOSTS.has(host) || host.endsWith('.localhost') || /^127\./.test(host) || /^\[?::ffff:127\./.test(host) || own.includes(host.replace(/^\[|\]$/g, '')))) return null;
  if (mode === 'approve') return nativeLocalUrlProblem(url, u, env);
  return (
    `canvas_show refused ${url}: that is a server the user's browser may not reach (the canvas would be blank). ` +
    'Show it the Kriya way: a folder with index.html and a start.sh that starts your server on $PORT (for example `exec python3 server.py`, listening on 127.0.0.1:$PORT), ' +
    'then canvas_show({title, folder: "/that/folder"}). Kriya starts it, serves it on the canvas through its proxy and checks it answers; keep its data in $APP_DATA or /shared/<app>/. ' +
    'In the page, fetch with relative paths (fetch(\'api/items\')). Details: the canvas-app skill.'
  );
}

// ---- S9: native local URLs (the user's own machine: printers, routers' admin pages, other dev servers) ----

const SESSION_PORTS = { first: PORT_FIRST, last: PORT_FIRST + PORT_BLOCK * PORT_BLOCKS - 1 };
const localOriginsFile = () => path.join(paths.home, '.one', 'canvas-local-origins.json');

/** `http://localhost:631` style origin of a local URL (scheme + host + port, the default port spelled out). */
export function localOrigin(u: URL): string {
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  return `${u.protocol}//${u.hostname.toLowerCase()}:${port}`;
}

/** The local origins the user approved for the canvas (panel only: POST /api/one/canvas/local-origins), + the env's. */
export function approvedLocalOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const out = new Set((env.KRIYA_CANVAS_LOCAL_ORIGINS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
  try {
    const f = localOriginsFile();
    const st = fs.lstatSync(f);
    if (st.isFile() && (typeof process.getuid !== 'function' || st.uid === process.getuid())) {
      const list = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (Array.isArray(list)) for (const o of list) if (typeof o === 'string') out.add(o.toLowerCase());
    }
  } catch {}
  return [...out];
}

/** The user's approval of a local origin for the canvas (the panel's switch; never an agent verb). */
export function setLocalOriginApproved(origin: unknown, on: boolean): string[] {
  let u: URL;
  try {
    u = new URL(String(origin ?? ''));
  } catch {
    throw new CanvasError('not a URL');
  }
  const o = localOrigin(u);
  if (Number(o.split(':').pop()) === config.port) throw new CanvasError('the panel itself is never shown in the canvas');
  const set = new Set(approvedLocalOrigins({}));
  if (on) set.add(o);
  else set.delete(o);
  const list = [...set].sort();
  fs.mkdirSync(path.dirname(localOriginsFile()), { recursive: true, mode: 0o700 });
  const tmp = `${localOriginsFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, localOriginsFile());
  return list;
}

function nativeLocalUrlProblem(url: string, u: URL, env: NodeJS.ProcessEnv): string | null {
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const panelPort = Number(env.UPA_PORT ?? config.port);
  if (port === panelPort) return `canvas_show refused ${url}: that is Kriya's own panel, which is never shown inside the canvas.`;
  // A Kriya session's own ports (JAIL4, sessionports.ts): a worker's dev server shows without asking.
  if (port >= SESSION_PORTS.first && port <= SESSION_PORTS.last) return null;
  const origin = localOrigin(u);
  if (approvedLocalOrigins(env).includes(origin)) return null;
  return (
    `canvas_show needs the user's approval for ${origin}: it is a local service on the user's own machine (not one of Kriya's), and a canvas page may not frame it unasked. ` +
    `Ask the user to approve it in Settings → Security → Local pages for the canvas (or serve your app the Kriya way: a folder with index.html and start.mjs on $PORT, then canvas_show({title, folder})).`
  );
}

// ---- canvas apps (a version with start.sh): its data folder, start, check, error page ----

/** The item's own data folder ($APP_DATA): kept across versions, writable by the app. */
export function appDataDir(id: string): string {
  const d = path.join(paths.home, 'app-data', id);
  if (!fs.existsSync(d)) {
    fs.mkdirSync(d, { recursive: true });
    try {
      fs.chmodSync(path.dirname(d), 0o2775);
      fs.chmodSync(d, 0o2775);
    } catch {
      /* best effort */
    }
  }
  return d;
}

export const appKey = (id: string, n: number) => `canvas-${id}-v${n}`;

/** Start (once) the backend of item `id` version `n` and return its port. */
export function startCanvasApp(id: string, n: number): Promise<number> {
  const v = versionDir(id, n);
  if (!v?.backend) throw new CanvasError(`${id} v${n} has no start.mjs or start.sh`);
  const data = appDataDir(id);
  const entry = fs.existsSync(path.join(v.dir, 'start.mjs')) ? path.join(v.dir, 'start.mjs') : path.join(v.dir, 'start.sh');
  return ensureApp(appKey(id, n), entry, { UPA_ITEM: id, UPA_BASE: `/canvas/${id}/v${n}/`, APP_DATA: data }, {}, { rw: [v.dir, data] });
}

export interface CanvasAppStatus extends AppCheck {
  app_data: string;
  log_file: string;
}

/** Start and ask the app as the canvas will (apps.ts checkApp): ok, or why and its log. */
export async function checkCanvasApp(id: string, n: number): Promise<CanvasAppStatus> {
  const r = await checkApp(appKey(id, n), () => startCanvasApp(id, n));
  return { ...r, app_data: appDataDir(id), log_file: appLogFile(appKey(id, n)) };
}

/** canvas_show for the agent: as showPage, and an app (start.sh) is started and checked before the answer. */
export async function showPageChecked(a: ShowArgs) {
  const r = showPage(a);
  const item = getItem(r.item_id);
  const v = item.versions.find((x) => x.n === r.version)!;
  if (!v.backend) return r;
  const app = await checkCanvasApp(item.id, v.n);
  if (app.ok) return { ...r, app };
  return {
    ...r,
    app,
    warning:
      `The app is NOT working yet, so the canvas shows its error and log instead of the page: ${app.error}. ` +
      'Read the log above, fix the cause in your folder, then canvas_show again with item_id (a new version). Don\'t tell the user it is done until canvas_show (or canvas_check) says ok.',
  };
}

/** The page the canvas shows for an app that isn't working: what happened, scrubbed log tail, and writable-path hint (light and dark). */
export function appErrorPage(title: string, status: number, error: string, log: string): string {
  const tail = log ? log.trimEnd().split('\n').slice(-25).join('\n') : '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}: not running</title>
<style>:root{color-scheme:light dark;--fg:#1d1d1f;--bg:#fff;--mute:#6b6b70;--line:#e3e3e8;--code:#f4f4f6;--bad:#b42318;--hint-bg:#f7f8fb}
@media (prefers-color-scheme:dark){:root{--fg:#ececf0;--bg:#16161a;--mute:#9a9aa3;--line:#2c2c33;--code:#202027;--bad:#ff8a80;--hint-bg:#1e1e26}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}main{max-width:900px;margin:0 auto;padding:28px 22px}
h1{font-size:1.25em;margin:0 0 6px;color:var(--bad)}p{margin:6px 0;color:var(--mute)}
pre{background:var(--code);border:1px solid var(--line);border-radius:8px;padding:12px 14px;overflow:auto;white-space:pre-wrap;word-break:break-word;font:12.5px/1.45 ui-monospace,Menlo,monospace;color:var(--fg)}
.hint{margin:14px 0;padding:10px 14px;background:var(--hint-bg);border:1px solid var(--line);border-radius:8px;color:var(--fg);font-size:13.5px}
.hint code{background:var(--code);padding:.1em .35em;border-radius:4px;font-size:.92em}</style>
</head><body><main><h1>${escapeHtml(title)} isn't running (${status})</h1><p>${escapeHtml(error)}</p>
<p>The app's last log lines${tail ? '' : ' (empty)'}:</p><pre>${escapeHtml(tail || '(no output)')}</pre>
<div class="hint"><strong>Writable paths for folder apps:</strong> write persistent data to <code>$APP_DATA</code> (kept across versions) or <code>/shared/&lt;app&gt;/</code>, and temporary files to <code>/tmp</code> — not the read-only version folder.</div>
<p>The assistant sees the same with canvas_check; ask it to fix the app.</p></main></body></html>`;
}

/** The error page of item `id` v`n` for this failure, with its secret-scrubbed log tail since start. */
export function canvasAppErrorPage(id: string, n: number, status: number, error: string, log?: string) {
  const item = store.state.canvas.items.find((i) => i.id === id);
  const redact = redactor([...Object.values(readSecrets()), ...Object.values(store.state.sessions).map((r) => r.token)]);
  const rawLog = log ?? appLogTail(appKey(id, n), 25);
  return appErrorPage(item?.title ?? id, status, redact(error), redact(rawLog));
}

/**
 * SB1: a root-absolute path a canvas app's page asked for (fetch('/api/items'), the CRM's v1), outside its own
 * /canvas/<id>/v<n>/: the same path of its current version's app, when that version has one. null otherwise.
 */
export function appRoute(id: string, p: string): string | null {
  if (!p.startsWith('/') || p.startsWith('/_c/') || p.startsWith('/canvas/') || p.startsWith('/_upa/')) return null;
  const item = store.state.canvas.items.find((i) => i.id === id);
  const v = item?.versions.find((x) => x.n === item.current);
  if (!item || !v?.backend || !v.dir) return null;
  return `/canvas/${id}/v${v.n}${p}`;
}

/** A URL the site won't let be framed: kept on the version, so the panels show the fallback card (framecheck.ts). */
export async function noteFrameBlock(item: CanvasItem, v: CanvasVersion, check = checkFrame) {
  const reason = await check(v.url!);
  if (!reason) return null;
  store.update(() => (v.frameBlocked = reason));
  publishCanvas();
  return reason;
}

/** Open a tool's app on the canvas with an initial state (or update an existing tool item). */
export function openTool(a: { tool: string; title?: string; item_id?: string; state?: Record<string, unknown>; focus?: boolean; /** Bring it to the front also when it is the focused item already: its window in the OS view may be closed. */ front?: boolean; lifecycle?: CanvasLifecycle }) {
  if (a.lifecycle !== undefined && !isCanvasLifecycle(a.lifecycle)) {
    throw new CanvasError('lifecycle must be temporary, permanent or undecided');
  }
  const tool = getTool(a.tool);
  if (!tool) throw new CanvasError(`no tool "${a.tool}" (see list_tools)`);
  if (!tool.app) throw new CanvasError(`tool "${a.tool}" has no app`);
  const ts = now();
  const before = { focus: store.state.canvas.focus, open: store.state.canvas.items.some((i) => i.id === a.item_id && !i.closed) };
  const existing = a.item_id ? getItem(a.item_id) : null;
  const autoLc = () => classifyCanvasLifecycle({ kind: 'tool', tool: tool.slug, title: a.title ?? existing?.title ?? tool.name });
  const item = store.update((s) => {
    if (existing) {
      if (existing.kind !== 'tool') throw new CanvasError(`${existing.id} is not a tool item`);
      // A tool item has one live version: a new state updates it in place (the tool keeps its own history, if any).
      if (a.state) existing.state = a.state;
      if (a.title) existing.title = a.title;
      existing.updatedAt = ts;
      existing.closed = false;
      if (existing.lifecycleSource !== 'user') {
        if (a.lifecycle) {
          existing.lifecycle = a.lifecycle;
          existing.lifecycleSource = 'assistant';
          existing.lifecycleReason = 'Marked by Kriya';
        } else if (!existing.lifecycle) {
          const cls = autoLc();
          existing.lifecycle = cls.lifecycle;
          existing.lifecycleSource = 'auto';
          existing.lifecycleReason = cls.reason;
        }
      }
      if (a.focus !== false) s.canvas.focus = existing.id;
      return existing;
    }
    const lc = a.lifecycle
      ? { lifecycle: a.lifecycle, lifecycleSource: 'assistant' as const, lifecycleReason: 'Marked by Kriya' }
      : (() => {
          const cls = autoLc();
          return { lifecycle: cls.lifecycle, lifecycleSource: 'auto' as const, lifecycleReason: cls.reason };
        })();
    const item: CanvasItem = {
      id: newId('c'),
      title: a.title ?? tool.name,
      kind: 'tool',
      tool: tool.slug,
      versions: [{ n: 1, createdAt: ts }],
      current: 1,
      state: a.state ?? {},
      approvalId: null,
      createdAt: ts,
      updatedAt: ts,
      closed: false,
      ...lc,
    };
    s.canvas.items.push(item);
    if (a.focus !== false) s.canvas.focus = item.id;
    return item;
  });
  publishCanvas(a.focus !== false && (a.front || !(before.focus === item.id && before.open)) ? item.id : undefined);
  bus.publish({ type: 'canvas.state', itemId: item.id, state: item.state, from: 'agent' });
  const lc = resolveItemLifecycle(item);
  return { item_id: item.id, version: item.current, url: itemUrl(item), lifecycle: lc.lifecycle, lifecycle_source: lc.lifecycleSource };
}

/**
 * The item of a tool's open app: the newest one. An app opened from the OS view's dock has none until somebody asks:
 * then it gets one here, without coming to the front, and the open window takes it as it is (web/universe/panels/tool.js).
 */
export function toolItem(slug: string, state?: Record<string, unknown>): { item: CanvasItem; made: boolean } {
  const now = canonicalSlug(slug);
  const item = store.state.canvas.items.findLast((i) => !i.closed && i.kind === 'tool' && !!i.tool && canonicalSlug(i.tool) === now);
  if (item) return { item, made: false };
  return { item: getItem(openTool({ tool: slug, focus: false, ...(state ? { state } : {}) }).item_id), made: true };
}

export function setState(id: string, patch: Record<string, unknown>, from: 'agent' | 'ui', replace = false, picked = false) {
  const item = getItem(id);
  store.update(() => {
    item.state = replace ? patch : { ...item.state, ...patch };
    item.updatedAt = now();
  });
  bus.publish({ type: 'canvas.state', itemId: id, state: item.state, from, ...(picked ? { picked: true as const } : {}) });
  return item.state;
}

export function closeItem(id: string) {
  const item = getItem(id);
  store.update((s) => {
    item.closed = true;
    item.closedAt = now();
    if (s.canvas.focus === id) s.canvas.focus = s.canvas.items.filter((i) => !i.closed).at(-1)?.id ?? null;
  });
  publishCanvas();
}

const CLOSED_MAX = 20;
/** Can a closed item still be shown: an app only while its tool is there. (A deleted item is not in the state at all.) */
const canReopen = (item: CanvasItem) => item.kind !== 'tool' || !!getTool(item.tool ?? '')?.app;

/**
 * CV3: "Recently closed": the last closed items, the latest first. Up to 20 pages and 20 apps: the OS view's Whiteboard
 * shows only those without a window of their own, and the panel cuts what it shows to 20.
 */
export function closedView() {
  const at = (i: CanvasItem) => i.closedAt ?? i.updatedAt;
  const all = store.state.canvas.items.filter((i) => i.closed && canReopen(i)).reverse().sort((a, b) => at(b).localeCompare(at(a)));
  const left = { page: CLOSED_MAX, tool: CLOSED_MAX };
  return all.filter((i) => left[i.kind === 'tool' ? 'tool' : 'page']-- > 0).map((i) => ({
    id: i.id, title: i.title, kind: i.kind, tool: i.tool ?? null, current: i.current, versions: i.versions.length, closedAt: at(i), lifecycle: resolveItemLifecycle(i).lifecycle,
  }));
}

/** CV3: a closed item back on the canvas, in front, at the version it had. */
export function reopenItem(id: string) {
  const item = getItem(id);
  if (!canReopen(item)) throw new CanvasError(`the app of “${item.title}” is not installed any more`);
  store.update((s) => {
    item.closed = false;
    s.canvas.focus = id;
  });
  publishCanvas();
}

/** CV2: set a canvas item's lifecycle from the user (sticky over future canvas_show updates and auto-heuristics). */
export function setLifecycle(id: string, lifecycle: CanvasLifecycle) {
  if (!isCanvasLifecycle(lifecycle)) throw new CanvasError('lifecycle must be temporary, permanent or undecided');
  const item = getItem(id);
  store.update(() => {
    item.lifecycle = lifecycle;
    item.lifecycleSource = 'user';
    item.lifecycleReason = 'Set by you';
    item.updatedAt = now();
  });
  publishCanvas();
  return itemView(item);
}

/** CV2: non-destructively close every open temporary canvas tab (never deletes files or stored versions). only: of these. */
export function closeTemporaryItems(only: string[] | null = null): { closed: string[]; count: number } {
  const closed: string[] = [];
  store.update((s) => {
    for (const item of s.canvas.items) {
      if (item.closed || (only && !only.includes(item.id))) continue;
      if (resolveItemLifecycle(item).lifecycle !== 'temporary') continue;
      item.closed = true;
      item.closedAt = now();
      closed.push(item.id);
    }
    if (s.canvas.focus && closed.includes(s.canvas.focus)) {
      s.canvas.focus = s.canvas.items.filter((i) => !i.closed).at(-1)?.id ?? null;
    }
  });
  if (closed.length) publishCanvas();
  return { closed, count: closed.length };
}

export function focusItem(id: string | null) {
  if (id) getItem(id);
  store.update((s) => (s.canvas.focus = id));
  publishCanvas();
}

/**
 * Review mode in every panel of this agent: the focused item fills the screen. With itemId, that item is focused first
 * (the panels then review it). Turning it on needs something open on the canvas.
 */
export function setReviewMode(on: boolean, itemId: string | null | undefined, by: 'agent' | 'user') {
  const item = itemId ? getItem(itemId) : null;
  if (item?.closed) throw new CanvasError(`${item.id} is closed; show it again with canvas_show first`);
  const open = store.state.canvas.items.filter((i) => !i.closed);
  if (on && !open.length) throw new CanvasError('nothing on the canvas to review');
  store.update((s) => {
    if (item) s.canvas.focus = item.id;
    else if (on && !open.some((i) => i.id === s.canvas.focus)) s.canvas.focus = open.at(-1)!.id;
    s.canvas.review = { on, seq: (s.canvas.review?.seq ?? 0) + 1, by, at: now() };
  });
  publishCanvas();
  const focused = open.find((i) => i.id === store.state.canvas.focus) ?? null;
  return { review_mode: on, item_id: focused?.id ?? null, title: focused?.title ?? null, version: focused?.current ?? null };
}

export function setVersion(id: string, n: number) {
  const item = getItem(id);
  if (!item.versions.some((v) => v.n === n)) throw new CanvasError(`${id} has no version ${n}`);
  store.update(() => (item.current = n));
  publishCanvas();
}

/** The folder to serve /canvas/<id>/v<n>/ from (pages only). */
export function versionDir(id: string, n: number) {
  const item = store.state.canvas.items.find((i) => i.id === id);
  const v = item?.versions.find((x) => x.n === n);
  return v?.dir ? { dir: v.dir, backend: !!v.backend, outside: v.outside ?? [], source: v.source ?? null } : null;
}

// ---- approvals ----

/** The most items one list approval shows (vocab_suggest's words). */
export const MAX_LIST = 200;

export function requestApproval(a: { title: string; details?: string; item_id?: string; hostWorker?: HostWorkerSpec; desk?: string; outward?: Approval['outward']; warnings?: string[]; list?: Approval['list']; companion?: boolean; universe?: boolean }) {
  const item = a.item_id ? getItem(a.item_id) : null;
  const approval: Approval = {
    id: newId('a'),
    title: a.title,
    details: a.details ?? '',
    itemId: item?.id ?? null,
    version: item?.current ?? null,
    status: 'pending',
    comment: null,
    createdAt: now(),
    decidedAt: null,
    ...(a.hostWorker ? { hostWorker: a.hostWorker } : {}),
    ...(a.desk ? { desk: a.desk } : {}),
    ...(a.outward ? { outward: a.outward } : {}),
    ...(a.companion ? { companion: true } : {}),
    ...(a.universe ? { universe: true } : {}),
    ...(a.warnings?.length ? { warnings: a.warnings } : {}),
    ...(a.list?.length ? { list: a.list.slice(0, MAX_LIST) } : {}),
  };
  // A new request for the same item supersedes the old one.
  const replaced = item ? store.state.approvals.filter((old) => old.itemId === item.id && old.status === 'pending').map((old) => old.id) : [];
  store.update((s) => {
    s.approvals.push(approval);
    if (item) {
      item.approvalId = approval.id;
      s.canvas.focus = item.id;
    }
  });
  // So does one for the same outward action without an item (item 96, approvalsupersede.ts).
  cancelApprovals([...replaced, ...supersededIds(store.state.approvals)]);
  const msg = store.postChat('event', a.title, { kind: 'approval', approval, ...turnOrigin() });
  store.update(() => (approval.chatId = msg.id));
  bus.publish({ type: 'approval', approval });
  publishCanvas();
  return { approval_id: approval.id, status: approval.status, ...(approval.warnings ? { warnings: approval.warnings } : {}) };
}

/** Cancel these pending approvals: the state, their chat cards, and an approval event each (the panel drops them). */
export function cancelApprovals(ids: string[]): string[] {
  const gone = store.state.approvals.filter((x) => ids.includes(x.id) && x.status === 'pending');
  if (!gone.length) return [];
  store.update(() => gone.forEach((x) => ((x.status = 'cancelled'), (x.decidedAt = now()))));
  for (const x of gone) {
    if (x.chatId) store.updateChat(x.chatId, { meta: { kind: 'approval', approval: x } });
    bus.publish({ type: 'approval', approval: x });
  }
  return gone.map((x) => x.id);
}

/** At boot: cancel the item-less requests a later one superseded before item 96 did that by itself. */
export function cancelStaleApprovals(): string[] {
  return cancelApprovals(supersededIds(store.state.approvals));
}

export function getApproval(id: string): Approval {
  const a = store.state.approvals.find((x) => x.id === id);
  if (!a) throw new CanvasError(`no approval ${id}`);
  return a;
}

/** The unticked items of a list approval, checked: whole numbers on the list, not every one of them. */
function checkUnticked(a: Approval, raw: unknown): number[] {
  if (raw === undefined || raw === null || (Array.isArray(raw) && !raw.length)) return [];
  if (!a.list?.length) throw new CanvasError(`approval ${a.id} has no list to untick`);
  if (!Array.isArray(raw)) throw new CanvasError('unticked is a list of item numbers');
  const out = [...new Set(raw)].map((n) => {
    if (!Number.isInteger(n) || (n as number) < 0 || (n as number) >= a.list!.length) throw new CanvasError(`no item ${String(n)} on approval ${a.id}`);
    return n as number;
  });
  if (out.length >= a.list.length) throw new CanvasError('every item is unticked: reject it instead');
  return out.sort((x, y) => x - y);
}

/** companion.ts: told when a question of the Companion worker's is decided (the assistant isn't). */
export const companionHook: { decided: ((a: Approval) => void) | null } = { decided: null };
/** universe.ts: the same for a question of an app of the OS view. */
export const universeHook: { decided: ((a: Approval) => void) | null } = { decided: null };

export function decide(id: string, decision: 'approve' | 'changes', comment: string | null, spoken = false, via?: Approval['via'], unticked?: unknown) {
  const a = getApproval(id);
  if (a.status !== 'pending') throw new CanvasError(`approval ${id} is already ${a.status}`);
  // A question of Companion's is approved by voice only in its own window (companion.ts answer: the exact words, said after
  // the question appeared) and only for sending; the main panel's looser words and the assistant can't.
  if (a.companion && decision === 'approve' && (spoken || via) && (via !== 'companion' || !voiceAllowed(a))) throw new CanvasError('this one needs a click on its card');
  if (a.universe && decision === 'approve' && (spoken || via) && (via !== 'universe' || !voiceAllowed(a))) throw new CanvasError('this one needs a click on its card');
  const left = decision === 'approve' ? checkUnticked(a, unticked) : [];
  store.update(() => {
    a.status = decision === 'approve' ? 'approved' : 'changes';
    a.comment = comment?.trim() || null;
    a.decidedAt = now();
    if (via) a.via = via;
    if (left.length) a.unticked = left;
  });
  if (a.chatId) store.updateChat(a.chatId, { meta: { kind: 'approval', approval: a } });
  bus.publish({ type: 'approval', approval: a });
  publishCanvas();
  if (a.universe && universeHook.decided) return universeHook.decided(a), a;
  if (a.companion && companionHook.decided) return companionHook.decided(a), a;
  const item = a.itemId ? store.state.canvas.items.find((i) => i.id === a.itemId) : null;
  const what = item ? ` for canvas item ${item.id} "${item.title}" v${a.version}` : '';
  // The agent decided it itself (decideByVoiceInChat): it knows; nothing to tell it.
  if (via !== 'voice-chat') enqueue(spoken ? 'approval (spoken)' : 'approval', `Approval ${a.id} "${a.title}"${what}: ${decision === 'approve' ? `APPROVED${a.list?.length ? ` ${a.list.length - left.length} of ${a.list.length}${left.length ? ` (left out: ${left.map((i) => a.list![i]!.label).join(', ')})` : ''}` : ''}` : 'CHANGES REQUESTED'}${a.comment ? `\nComment: ${a.comment}` : ''}`);
  return a;
}

// ---- approvals decided by voice in the chat ----
// The user says "approve the kriya desktop installation" to the assistant (the panel's mic, the phone): the agent
// marks that approval decided for them. Only from the user's newest chat message, when it was spoken and recent, with
// their own words quoted, and naming the approval's title unless it is the only one pending.

const SPOKEN_FRESH_MS = 15 * 60_000;
const STOP = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'on', 'in', 'it', 'this', 'that', 'please', 'and', 'my', 'me', 'run', 'approve', 'approved', 'yes', 'go', 'ahead', 'ok', 'okay', 'request', 'changes', 'change']);
const words = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
/** How much of `said` names `title`: the share of its meaningful words found in the title ("install" ~ "installation"). */
export function titleScore(said: string, title: string): number {
  const ref = words(said).filter((w) => !STOP.has(w));
  if (!ref.length) return 0;
  const t = words(title);
  const hit = (w: string) => t.some((x) => x === w || (w.length >= 4 && x.length >= 4 && x.slice(0, 5) === w.slice(0, 5)));
  return ref.filter(hit).length / ref.length;
}

export function decideByVoiceInChat(a: { approval_id: string; decision: 'approve' | 'changes'; comment?: string; quote: string }, at = Date.now()) {
  const ap = getApproval(a.approval_id);
  if (ap.status !== 'pending') throw new CanvasError(`approval ${ap.id} is already ${ap.status}`);
  const last = store.chatMessages(50).filter((m) => m.role === 'user').at(-1);
  if (!last || last.meta?.voice !== true || at - Date.parse(last.ts) > SPOKEN_FRESH_MS)
    throw new CanvasError("the user's newest chat message isn't a recent spoken one: they decide this on the approval card");
  const norm = (s: string) => words(s).join(' ');
  const quote = norm(a.quote ?? '');
  if (!quote || !` ${norm(last.text)} `.includes(` ${quote} `)) throw new CanvasError(`the user didn't say "${a.quote}" in their newest message: quote their words exactly`);
  const pending = store.state.approvals.filter((x) => x.status === 'pending');
  if (pending.length > 1 && titleScore(quote, ap.title) < 0.6)
    throw new CanvasError(`several approvals are pending and "${a.quote}" doesn't name the title "${ap.title}": ask the user which one`);
  const d = decide(ap.id, a.decision, a.comment ?? null, true, 'voice-chat');
  const what = a.decision === 'approve' ? 'Approved by voice in chat' : 'Changes requested by voice in chat';
  store.postChat('event', `${what}: ${ap.title} (“${last.text.trim()}”)`, { kind: 'approval-voice', approvalId: ap.id });
  return { approval_id: d.id, status: d.status, comment: d.comment };
}

/** A message from inside a canvas page (UPA.send). Images arrive as data URLs and are saved to uploads/. */
export function sendFromCanvas(id: string, text: string, data?: unknown, image?: string, spoken = false) {
  const item = getItem(id);
  let extra = '';
  if (data !== undefined) extra += `\nData: ${JSON.stringify(data).slice(0, 4000)}`;
  if (image) {
    const m = image.match(/^data:image\/(png|jpeg|webp);base64,(.+)$/);
    if (m) {
      fs.mkdirSync(paths.uploads, { recursive: true });
      const file = path.join(paths.uploads, `${newId('canvas-')}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`);
      fs.writeFileSync(file, Buffer.from(m[2], 'base64'));
      extra += `\nImage: ${file}`;
    }
  }
  store.postChat('user', text, { kind: 'canvas', itemId: id, title: item.title, ...(spoken ? { voice: true } : {}) });
  enqueue(`canvas ${item.id} "${item.title}" v${item.current}${spoken ? ' (spoken)' : ''}`, text + extra);
}

// ---- Point & say reviews ----

export interface ReviewRequest {
  version?: number;
  pins?: unknown;
  viewport?: unknown;
  // The page's own DOM (same-origin items, from the canvas bridge) and the path it was taken at.
  snapshot?: { html?: string; path?: string } | null;
  elements?: boolean;
}

/** Where the server can load the item from, and whether a snapshot path may stand in for it. */
function reviewUrl(item: CanvasItem, n: number, snapPath: string | undefined, origin: string) {
  const own = itemUrl(item, n);
  if (item.kind === 'url') return { url: new URL(own, origin).href, sameOrigin: own.startsWith('/') };
  // A page can move within its own folder (page2.html); never outside the item.
  const prefix = item.kind === 'tool' ? `/tools/${item.tool}/app/` : `/canvas/${item.id}/v${n}/`;
  // The page's path under its canvas token (/_c/<token>/…, canvasorigin.ts) is the same page.
  const sp = typeof snapPath === 'string' ? snapPath.replace(/^\/_c\/[\w-]{32}(?=\/)/, '') : undefined;
  const p = sp && sp.startsWith(prefix) && !sp.includes('..') ? sp : own;
  return { url: new URL(p, origin).href, sameOrigin: true };
}

/**
 * A review from the panel: render the screenshot, keep the review on the version, post one chat message (with the
 * image) and one inbox item for the master.
 */
export async function submitReview(id: string, b: ReviewRequest, server: { origin: string; cookie: { name: string; value: string } | null }) {
  const item = getItem(id);
  const n = Number.isInteger(b.version) && item.versions.some((v) => v.n === b.version) ? (b.version as number) : item.current;
  const version = item.versions.find((v) => v.n === n)!;
  const viewport = cleanViewport(b.viewport);
  const pins = cleanPins(b.pins, viewport);
  if (!pins.length) throw new CanvasError('a review needs at least one pin');
  const snapshot = typeof b.snapshot?.html === 'string' && b.snapshot.html.length > 20 ? b.snapshot.html : null;
  const { url, sameOrigin } = reviewUrl(item, n, b.snapshot?.path, server.origin);
  const mode: ReviewMode = snapshot ? 'snapshot' : 'url';
  const review: Review = { id: newId('r'), ts: now(), version: n, pins, viewport, mode, elements: b.elements === true, image: null, imageError: null };
  try {
    const png = await renderReview({ url, snapshot, viewport, pins, cookie: sameOrigin ? server.cookie : null });
    fs.mkdirSync(paths.uploads, { recursive: true });
    review.image = path.join(paths.uploads, `review-${item.id}-v${n}-${review.id}.png`);
    fs.writeFileSync(review.image, png);
  } catch (e) {
    review.mode = 'none';
    review.imageError = `the screenshot failed: ${String((e as Error).message ?? e).split('\n')[0].slice(0, 200)}`;
  }
  store.update(() => {
    version.reviews = [...(version.reviews ?? []), review].slice(-5);
  });
  const msg = formatReview(item, review);
  const spoken = pins.some((p) => p.spoken);
  const chat = store.postChat('user', msg.chat, {
    kind: 'canvas',
    review: true,
    itemId: item.id,
    title: `${item.title} v${n} · review`,
    ...(review.image ? { attachments: [{ path: review.image, name: path.basename(review.image) }] } : {}),
    ...(spoken ? { voice: true } : {}),
  });
  enqueue(msg.from, msg.text);
  publishCanvas();
  return { ok: true, review: reviewView(review), image: review.image, imageError: review.imageError, chatId: chat.id };
}
