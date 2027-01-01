import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { aboutView } from './about.ts';
import * as livedata from './livedata.ts';
import * as memlog from './memlog.ts';
import { AppError, ensureApp, isNavigation, proxy } from './apps.ts';
import { userToolJail } from './jail.ts';
import { brandRoute, renderCoach, renderCompanion, renderUniverse, renderLogin, renderKit, renderOne, sendIndex } from './brand.ts';
import * as appInstall from './appinstall.ts';
import * as help from './help.ts';
import * as one from './one.ts';
import * as oneHosts from './onehosts.ts';
import * as onePhones from './onephones.ts';
import * as panelAuth from './panelauth.ts';
import * as loginLimit from './loginlimit.ts';
import { loginLocation, loginNotice } from './relogin.ts';
import * as dictate from './dictate.ts';
import { bus } from './bus.ts';
import * as canvas from './canvas.ts';
import { isCanvasLifecycle } from './canvaslifecycle.ts';
import * as deletes from './deletes.ts';
import * as publish from './publish.ts';
import * as appDesk from './appdesk.ts';
import * as canvasOrigin from './canvasorigin.ts';
import { setSelfLoad } from './canvascheck.ts';
import { canvasCsp, REVIEW_CSP } from './csp.ts';
import { appRootStale, config, paths, REPO } from './config.ts';
import { localWork } from './localwork.ts';
import { refreshVocab, vocabTerms } from './vocab.ts';
import { deskConnected, deskResult, DeskError, touchDesk } from './desk.ts';
import { deviceForToken } from './devices.ts';
import * as coach from './coach.ts';
import * as companion from './companion.ts';
import * as sdk from './sdk.ts';
import * as sdkWorker from './sdkworker.ts';
import * as liveReview from './livereview.ts';
import * as os from './os.ts';
import * as osDesk from './osdesk.ts';
import * as universe from './universe.ts';
import { NAME as UNIVERSE_NAME } from './universeapps.ts';
import { allowedFile, saveUpload, UploadError, withFiles } from './files.ts';
import * as jobs from './jobs.ts';
import * as lag from './lag.ts';
import * as fileLinks from './filelinks.ts';
import * as audioRender from './audiorender.ts';
import * as automations from './automations.ts';
import * as board from './board.ts';
import * as browserHandoff from './browserhandoff.ts';
import * as unheard from './unheard.ts';
import * as activityLog from './activitylog.ts';
import * as hostWorkers from './hostworkers.ts';
import * as mailbox from './mailbox.ts';
import { DEFAULT_WINDOW_MS, enqueue, noteActivity, origin, panelActive, panelConnected } from './inbox.ts';
import { wentIn } from './sendnow.ts';
import { harnessView, interruptMaster, masterModel, masterSession, masterView, requestHousekeeping, requestModelSwitch, restartMaster } from './master.ts';
import { claudeModels, claudeModelsLive } from './claudemodels.ts';
import { modelChoices, ModelSwitchError } from './modelswitch.ts';
import { handleMcp } from './mcp.ts';
import { claimTake } from './takes.ts';
import { store } from './store.ts';
import { claimUpdates, clearUpdates, otherClaim, pendingUpdates, releaseClient, releaseUpdates } from './updates.ts';
import * as toolBroker from './toolbroker.ts';
import { canonicalSlug, getTool, listTools, mcpServersFor, toolSecrets, toolServices, toolSummary } from './tools.ts';
import { callerForToken, callVerb, VerbError } from './verbs.ts';
import { audioExt, fixText, transcribe, tts, uploadLimit, voiceStatus, VoiceError } from './voice.ts';
import * as voiceModels from './voicemodels.ts';
import * as voiceRuntime from './voiceruntime.ts';
import { voiceUpgrade } from './voicesession.ts';
import * as phoneLink from './phonelink.ts';
import { refuseUpgrade } from './ws.ts';
import * as watchdog from './watchdog.ts';
import * as workers from './workers.ts';
import * as githubAccount from './githubaccount.ts';
import { audit as guardAudit } from './guard.ts';
import { shotFile } from './workertimeline.ts';
import { anyWorkerTimeline, anyWorkerTranscript } from './hostworkertimeline.ts';
import { skillNames, validName as validSkillName } from './skills.ts';
import * as vscode from './vscode.ts';
import * as devTerm from './devterm.ts';
import { downloads } from './downloads.ts';
import * as shortcuts from './shortcuts.ts';
import { browserHealth } from './browserinstall.ts';

// One node:http server: the UI, its REST API and event stream, the canvas and tool apps, and the agent API.

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  // The speech models' runtime (web/vendor/voice): streaming compile needs it, else the console says so and it is slower.
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.zip': 'application/zip',
  '.apk': 'application/vnd.android.package-archive',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const DEVICE_UPLOAD_LIMIT = 25 * 1024 * 1024;

const BRIDGE_TAG = '<script src="/_upa/bridge.js"></script>';

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// The master's status for /healthz: the last one read, refreshed in the background when older than 5 s (the very
// first is waited for, at most 1 s).
let masterStatus: unknown = null;
let masterAt = 0;
let masterReading: Promise<unknown> | null = null;
async function cachedMaster() {
  if (!masterReading && Date.now() - masterAt > 5000) {
    masterReading = masterView()
      .then((v) => (masterStatus = v.status), () => (masterStatus = null))
      .finally(() => ((masterAt = Date.now()), (masterReading = null)));
  }
  if (!masterAt && masterReading) await Promise.race([masterReading, new Promise((r) => setTimeout(r, 1000))]);
  return masterStatus;
}

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage, limit = 2 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HttpError(413, 'request too large');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: http.IncomingMessage, limit?: number): Promise<any> {
  const raw = (await readBody(req, limit)).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
}

/** Resolve `rel` inside `root`, refusing anything that escapes it. */
function inside(root: string, rel: string): string | null {
  const p = path.resolve(root, '.' + path.posix.normalize('/' + rel));
  return p === root || p.startsWith(root + path.sep) ? p : null;
}

function injectBridge(html: string) {
  if (html.includes('/_upa/bridge.js')) return html;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${BRIDGE_TAG}`);
  return BRIDGE_TAG + html;
}

// Image files on the PANEL's origin (0.4.11 R22: canvas images show there, in web/imageview.html, so the clicker's
// scroll reaches them). Whatever the file holds (an SVG with a <script>, HTML named .png), it must never run a script
// with the panel's origin: only these types count as images, they are sent with nosniff and a sandbox with no scripts
// and no loads, and an SVG is never a document there (panelImage below: a navigation to one opens the image viewer).
const PANEL_IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml' };
export const PANEL_IMAGE_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
export const panelImageType = (file: string) => PANEL_IMAGE_TYPES[path.extname(file).toLowerCase()] ?? null;

/**
 * An image file asked for on the panel's own port: null when it may be sent (as an image: sendFile's panelImage), or
 * where to send the browser instead. An SVG is a document only on the canvas origin: on the panel's origin it is an
 * <img> (Sec-Fetch-Dest: image) or a download, and a navigation to it (typed, a new tab, another site's link, a frame)
 * goes to the image viewer, which shows it as an <img>.
 */
export function panelImageAway(req: http.IncomingMessage, url: URL, file: string): string | null {
  if (path.extname(file).toLowerCase() !== '.svg' || url.searchParams.has('download')) return null;
  if (String(req.headers['sec-fetch-dest'] ?? '') === 'image') return null;
  const own = url.pathname + url.search;
  return `/ui/imageview.html?src=${encodeURIComponent(own)}&name=${encodeURIComponent(path.basename(file))}`;
}

function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, opts: { bridge?: boolean; download?: boolean; cache?: string; token?: string; sandbox?: boolean; panelImage?: boolean } = {}) {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    throw new HttpError(404, 'not found');
  }
  if (st.isDirectory()) {
    // A folder named like an image (x.png/index.html) is no image: its page never goes out on the panel's origin
    // with the image route's headers (red team 0.4.11: it went out as text/html without any CSP).
    if (opts.panelImage) throw new HttpError(404, 'not found');
    const index = path.join(file, 'index.html');
    if (!fs.existsSync(index)) throw new HttpError(404, 'not found');
    return sendFile(req, res, index, opts);
  }
  const image = opts.panelImage ? panelImageType(file) : null;
  const type = image ?? TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  const headers: Record<string, string> = { 'content-type': type, 'cache-control': opts.cache ?? 'no-cache' };
  if (opts.download) headers['content-disposition'] = `attachment; filename="${path.basename(file).replace(/"/g, '')}"`;
  if (image) {
    // An image on the panel's origin: no script, no load, no sniffing it into a page (whatever the file holds).
    headers['content-security-policy'] = PANEL_IMAGE_CSP;
    headers['x-content-type-options'] = 'nosniff';
    opts = { ...opts, bridge: false, sandbox: false };
  }
  // A document anyone could have written (/files, /public) opens in an opaque origin too (canvasorigin.ts).
  if (opts.sandbox && /^(text\/html|image\/svg|application\/xml|text\/xml)/.test(type)) headers['content-security-policy'] = canvasOrigin.SANDBOX_CSP;
  if (opts.bridge && type.startsWith('text/html')) {
    const html = injectBridge(fs.readFileSync(file, 'utf8'));
    const body = opts.token ? canvasOrigin.rewriteHtml(html, opts.token) : html;
    res.writeHead(200, headers);
    res.end(body);
    return;
  }
  // Ranges, so video and audio can seek.
  const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && st.size > 0) {
    const start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${st.size}`, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1) });
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, 'content-length': String(st.size), 'accept-ranges': 'bytes' });
  if (req.method === 'HEAD') return void res.end();
  fs.createReadStream(file).pipe(res);
}

// ---- auth ----

const authCookie = () => crypto.createHmac('sha256', config.password).update('upa-auth').digest('hex');
const cookieReFor = (name: string) => new RegExp(`(?:^|;\\s*)${name.replace(/[^\w-]/g, '\\$&')}=([A-Za-z0-9._-]+)`);
const cookieRe = cookieReFor(config.cookieName);
// Kriya One before 0.4.8 named its cookie kriya_one_auth on every port: still accepted while its value is this server's.
const legacyRe = config.legacyCookieName ? cookieReFor(config.legacyCookieName) : null;
const isAuthValue = (c: string | undefined) => {
  const want = authCookie();
  return !!c && c.length === want.length && crypto.timingSafeEqual(Buffer.from(c), Buffer.from(want));
};

// Who is looking: one user, signed in with the panel's password ('password'). The other roles are kept in the type for
// the modules that check them (dictation, file links, browser hand-offs, the mailbox).
export type Viewer = { role: 'owner' | 'admin' | 'shared' | 'password'; uid?: string; name?: string };

export function viewer(req: http.IncomingMessage, now = Date.now()): Viewer | null {
  if (!config.password) return { role: 'password' };
  const c = req.headers.cookie?.match(cookieRe)?.[1];
  if (!c) return legacyRe && isAuthValue(req.headers.cookie?.match(legacyRe)?.[1]) ? { role: 'password' } : null;
  const want = authCookie();
  if (c.length === want.length && crypto.timingSafeEqual(Buffer.from(c), Buffer.from(want))) return { role: 'password' };
  void now;
  return null;
}

const authed = (req: http.IncomingMessage) => !!viewer(req);

/** How this server's own headless browser (Point & say screenshots) loads its pages: signed in, over loopback. */
function selfLoad() {
  const host = ['0.0.0.0', '::', '', '127.0.0.1', 'localhost'].includes(config.host) ? '127.0.0.1' : config.host.includes(':') ? `[${config.host}]` : config.host;
  return { origin: `http://${host}:${config.port}`, cookie: config.password ? { name: config.cookieName, value: authCookie() } : null };
}

/** The address a sign-in comes from: a proxy on this machine (tailscale serve) passes it in X-Forwarded-For. */
function clientIp(req: http.IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? '';
  const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',').pop()!.trim();
  return /^(127\.|::1$|::ffff:127\.)/.test(peer) && fwd ? fwd : peer;
}

function setAuthCookie(res: http.ServerResponse, secure = '', to = '/') {
  res.writeHead(303, { location: to, 'set-cookie': `${config.cookieName}=${authCookie()}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${secure}` });
  res.end();
}

/** What server/one.ts needs from here (it can't import this module: http.ts imports it). */
const oneCtx: one.Ctx = {
  json,
  readJson,
  readBody,
  authed: (req) => {
    const v = canvasOrigin.cookieAllowed(req) ? viewer(req) : null;
    return !!v && v.role !== 'shared';
  },
  cookie: (req) => `${config.cookieName}=${authCookie()}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${panelAuth.cookieSecure(req)}`,
  page: (req, res) => {
    const page = panelAuth.panelPage(req, renderOne());
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...page.headers });
    res.end(page.html);
  },
  ui: (req, res, p) => {
    const f = p === '/vendor/marked.js' ? path.join(REPO, 'node_modules', 'marked', 'lib', 'marked.esm.js') : inside(paths.web, p.slice(4));
    if (!f) throw new HttpError(404, 'not found');
    sendFile(req, res, f);
  },
};

// ---- file access ----

// ---- state for the UI ----

async function uiState() {
  // The host workers come from the launchpad: wait for them briefly, the poll sends them later otherwise.
  await Promise.race([hostWorkers.refreshHostPanel(), new Promise((r) => setTimeout(r, 1500))]);
  return {
    chat: store.chatMessages(),
    master: await masterView(),
    canvas: canvas.canvasView(),
    approvals: store.state.approvals.filter((a) => a.status === 'pending'),
    workers: workers.workersView(),
    hostWorkers: hostWorkers.hostPanelView(),
    tools: listTools().map(toolSummary),
    updates: pendingUpdates(),
    watchdog: watchdog.watchdogView(),
    downloads: downloads.snapshot(),
    mode: config.mode,
    config: { canvas: { offset: config.canvasPort ? config.canvasPort - config.port : 0, url: config.canvasUrl || null, id: canvasOrigin.BOOT }, home: paths.home, replyWindow: DEFAULT_WINDOW_MS / 1000, masterModel: masterModel(), modelChoices: modelChoices(), companion: one.isOne() && companion.isOn(), universe: one.isOne() && universe.isOn() ? { name: UNIVERSE_NAME, view: osDesk.view() } : null, ...harnessView(), httpsUrl: config.httpsUrl || null, tmux: `tmux -L ${config.tmuxSocket} attach -t ${masterSession.tmuxName}` },
  };
}

function memoryFiles() {
  const out: { path: string; size: number; mtime: string }[] = [];
  const add = (abs: string, rel: string) => {
    const st = fs.lstatSync(abs);
    if (st.isFile()) out.push({ path: rel, size: st.size, mtime: st.mtime.toISOString() });
  };
  for (const dir of ['memory', 'workflows']) {
    const abs = path.join(paths.master, dir);
    if (!fs.existsSync(abs)) continue;
    for (const f of fs.readdirSync(abs).sort()) if (f.endsWith('.md') && !(dir === 'workflows' && f === 'README.md')) add(path.join(abs, f), `${dir}/${f}`);
  }
  // Skills (skills.ts): SKILL.md first, then the other .md files in the folder.
  for (const n of skillNames()) {
    const abs = path.join(paths.skills, n);
    const files = fs.readdirSync(abs).filter((f) => f.endsWith('.md')).sort((a, b) => Number(b === 'SKILL.md') - Number(a === 'SKILL.md') || a.localeCompare(b));
    for (const f of files) add(path.join(abs, f), `skills/${n}/${f}`);
  }
  out.push({ path: 'CLAUDE.md', size: fs.statSync(path.join(paths.master, 'CLAUDE.md')).size, mtime: '' });
  return out;
}

function memoryPath(rel: string, write: boolean) {
  if (!write && rel === 'CLAUDE.md') return path.join(paths.master, 'CLAUDE.md');
  if (/^memory\/[\w.-]+\.md$/.test(rel)) return path.join(paths.master, rel);
  // An old install's workflows (not migrated yet): read only, they become skills on the next start.
  if (/^workflows\/[\w.-]+\.md$/.test(rel)) {
    if (write) throw new HttpError(400, 'workflows are skills now: skills/<name>/SKILL.md');
    return path.join(paths.master, rel);
  }
  const m = rel.match(/^skills\/([^/]+)\/([\w-][\w.-]*\.md)$/);
  if (m && validSkillName(m[1])) {
    const dir = path.join(paths.skills, m[1]!);
    const f = path.join(dir, m[2]!);
    // Never through a link a session planted (the server would read or write where it points).
    for (const x of [dir, f]) if (fs.existsSync(x) && fs.lstatSync(x).isSymbolicLink()) throw new HttpError(400, 'not a skill file');
    return f;
  }
  throw new HttpError(400, 'memory paths look like memory/<name>.md or skills/<name>/SKILL.md (or another .md in the skill folder)');
}

// ---- routes ----

/** The canvas origin's routes (canvasorigin.ts): the panel mints a token; a page pings it and keeps its storage. */
async function canvasOriginRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, url: URL, who: Viewer, scope: canvasOrigin.Scope | null) {
  if (p === '/api/canvas-origin/token' && method === 'POST') {
    // From the panel itself (its token): a page can't mint one for another item.
    if (!panelAuth.fromPanel(req)) throw new HttpError(403, 'canvas tokens are minted by the panel itself');
    const b = await readJson(req);
    const u = String(b.url ?? '');
    const s = canvasOrigin.scopeOf(u);
    if (!s || !u.startsWith('/')) throw new HttpError(400, 'url is a canvas page or tool app of this panel');
    const token = canvasOrigin.mint(s, who, Date.now(), b.token);
    return (json(res, 200, { token, base: `${canvasOrigin.PREFIX}${token}`, idle_s: canvasOrigin.IDLE_MS / 1000 }), true);
  }
  if (!scope || !p.startsWith('/_upa/')) return false;
  if (p === '/_upa/ping') return (json(res, 200, { ok: true }), true);
  // A page opened on its own follows its item: its state, and a nudge to reload the item on any canvas change.
  if (p === '/_upa/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    const send = (e: any) => {
      if (e?.type === 'canvas.state' && e.itemId === scope.item) res.write(`data: ${JSON.stringify({ type: e.type, itemId: e.itemId, state: e.state, from: e.from, picked: e.picked })}\n\n`);
      else if (e?.type === 'canvas' || e?.type === 'approval') res.write(`data: ${JSON.stringify({ type: e.type })}\n\n`);
      else if (e?.type === 'app.data' && (e.itemId ? e.itemId === scope.item : scope.kind === 'tool' && e.tool === canonicalSlug(scope.slug))) res.write(`data: ${JSON.stringify({ type: e.type, page: e.page })}\n\n`);
    };
    bus.on('event', send);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => (bus.off('event', send), clearInterval(ping)));
    return true;
  }
  if (p === '/_upa/storage' && method === 'GET') return (json(res, 200, canvasOrigin.readStorage(path.join(paths.state, 'canvas-storage'), scope, who.uid)), true);
  if (p === '/_upa/storage' && method === 'PUT') {
    if (!canvasOrigin.writeStorage(path.join(paths.state, 'canvas-storage'), scope, who.uid, await readJson(req, 600 * 1024))) throw new HttpError(413, 'localStorage is 512 KB at most');
    return (json(res, 200, { ok: true }), true);
  }
  return false;
}

async function route(req: http.IncomingMessage, res: http.ServerResponse, side: 'panel' | 'canvas' = 'panel') {
  let url = new URL(req.url ?? '/', 'http://local');
  // A canvas page's own requests (canvasorigin.ts): /_c/<token>/<path>, as the viewer who opened it, in its scope only.
  // Red team 0.4.11 (low): nothing the panel sends is sniffed into another type (pages, files, errors, redirects).
  if (side === 'panel') res.setHeader('x-content-type-options', 'nosniff');
  const entered = await canvasOrigin.enter<Viewer>(req, res, url, side);
  if (entered === 'done') return;
  if (entered && 'error' in entered) throw new HttpError(entered.error, entered.message);
  if (entered) url = new URL(entered.rest, 'http://local');
  const p = url.pathname;
  const method = req.method ?? 'GET';
  // The canvas origin's port serves only what a page loads under its token, the bridge and the brand; and says whose
  // it is, so the panel checks it reaches this server before it frames pages there.
  if (side === 'canvas' && !entered) {
    if (p === '/_upa/hello') return (res.setHeader('access-control-allow-origin', '*'), json(res, 200, { canvas: canvasOrigin.BOOT }));
    const dl = fileLinks.canvasRedirect(req, p, config.canvasPort - config.port);
    if (dl) return void res.writeHead(307, { location: dl, 'cache-control': 'no-store' }).end();
    if (!canvasOrigin.PUBLIC.test(p)) throw new HttpError(404, 'not found');
  }
  // Only the panel's own code runs in the panel page (panelauth.ts): not a canvas page's file injected into it.
  if (!entered && !panelAuth.scriptGate(req, p)) throw new HttpError(403, 'not a script for the panel');

  // Kriya One, apps of the Kriya SDK (sdk.ts): their own key, never the cookie; everything under /api/sdk ends there.
  if (side === 'panel' && !entered && one.isOne() && (await sdk.route(req, res, url, clientIp(req), json, readBody))) return;

  // Agents and tool servers: bearer token, no cookie.
  if (p === '/mcp' || p.startsWith('/api/agent/')) {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    // The worker of an SDK app: its app's own tools here, and nothing anywhere else (sdkworker.ts).
    const appWorker = p === '/mcp' && method === 'POST' ? (sdkWorker.forToken(token) ?? liveReview.forToken(token)) : null; // (and a Live review's: livereview.ts)
    if (appWorker) return sdkWorker.handleMcp(req, res, await readJson(req), appWorker);
    const caller = callerForToken(token);
    if (!caller) return json(res, 401, { error: 'unknown session token' });
    if (p === '/mcp') {
      if (method !== 'POST') return void res.writeHead(405, { allow: 'POST' }).end();
      return handleMcp(req, res, await readJson(req), caller);
    }
    const verb = p.slice('/api/agent/'.length);
    const args = method === 'GET' ? Object.fromEntries(url.searchParams) : await readJson(req);
    return json(res, 200, await callVerb(verb, args, caller, 'rest'));
  }

  // GH1 · the GitHub sign-in for git and gh in a jailed command (githubaccount.ts): asked by the command jail's broker
  // (jail/gitcred.go, outside the jail, with the session's token from the engine's environment) after it checked the
  // asking process is git's https transport or Kriya's gh wrapper. Not a verb: it is in no MCP tool list. A session
  // token only, on the panel's port; never the cookie; never an untrusted worker. Every answer is in the guard's audit
  // (never the token).
  if (p === '/api/jail/credential' && side === 'panel' && !entered) {
    if (method !== 'POST') return void res.writeHead(405, { allow: 'POST' }).end();
    const caller = callerForToken(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
    if (!caller) return json(res, 401, { error: 'unknown session token' });
    const b = await readJson(req, 4096);
    const purpose = b?.purpose === 'gh' ? 'gh' : 'git';
    const w = caller.workerId ? workers.workerForSession(caller.session) : null;
    try {
      const c = await githubAccount.credential(b ?? {}, { session: caller.session, role: caller.role, untrusted: !!w?.untrusted });
      guardAudit({ kind: 'jail', result: 'allowed', action: `github.credential.${purpose}`, target: c.login, session: caller.session, untrusted: [] });
      return json(res, 200, c);
    } catch (e) {
      const err = e as githubAccount.GithubError;
      guardAudit({ kind: 'jail', result: 'refused', action: `github.credential.${purpose}`, session: caller.session, reason: err.message, untrusted: [] });
      return json(res, err.status ?? 500, { error: err.message });
    }
  }

  // Kriya One: machines joined with Kriya Host (their key, a join code or a one-time ticket) and their host workers'
  // reports (each worker's own token), on the panel's port only, no cookie (server/onehosts.ts).
  if (side === 'panel' && !entered && (await oneHosts.publicRoute(req, res, url, json, readJson))) return;
  // Kriya One, Meeting Coach (coach.ts): a Mac pairs with a code (no cookie); its WebSocket is in attachUpgrades.
  if (side === 'panel' && !entered && one.isOne() && (await coach.publicRoute(req, res, url, json, readJson, { owner: canvasOrigin.cookieAllowed(req) && authed(req), panel: panelAuth.fromPanel(req) }))) return;

  // Kriya One, Companion (companion.ts): its window's calls, the signed-in panel's only; its WebSocket is in attachUpgrades.
  if (side === 'panel' && !entered && one.isOne() && (await companion.publicRoute(req, res, url, json, readJson, { owner: canvasOrigin.cookieAllowed(req) && authed(req), panel: panelAuth.fromPanel(req) }))) return;

  // Kriya One, the OS view (universe.ts): the same for its page.
  if (side === 'panel' && !entered && one.isOne() && (await universe.publicRoute(req, res, url, json, readJson, { owner: canvasOrigin.cookieAllowed(req) && authed(req), panel: panelAuth.fromPanel(req) }))) return;
  // The OS view's own calls (os.ts): what stands on its desktop, and the question at the end of setup.
  if (side === 'panel' && !entered && one.isOne() && (await os.route(req, res, url, json, readJson, { owner: canvasOrigin.cookieAllowed(req) && authed(req), panel: panelAuth.fromPanel(req) }))) return;

  // VS Code's built-in extension asking for its commands (vscode.ts): this server's key, no cookie; loopback only.
  if (side === 'panel' && !entered && (await vscode.extRoute(req, res, url, json, readJson))) return;

  // Liveness for Docker's health check, answered from memory (0.4.14): the event-loop lag of the last 60 s, the jobs
  // process and the state file's last write. The master's status is the last one read (refreshed in the background
  // at most every 5 s: it costs tmux children, which /healthz no longer waits for). `ok` stays true while the lag is
  // high (Docker must not flap); `degraded` says so.
  if (p === '/healthz') {
    const l = lag.view();
    // NAT-BROWSER1: browser = which browser the web-browser tool uses (state, label, kind, name), never its path.
    // NAT-UPG2: build, app (folder id) and appStale tell the desktop shell whether this is the app it would start.
    return json(res, 200, { ok: true, runtime: config.runtime, agent: config.agentId || null, version: config.version, build: config.build, app: config.appId, appStale: appRootStale(), master: await cachedMaster(), lag: l, degraded: l.degraded, jobs: jobs.view(), stateWrite: store.writeStatus(), browser: browserHealth() });
  }

  // The android-device live view's phone video and input (phonelink.ts): its ticket, no cookie.
  if (await phoneLink.route(req, res, url)) return;
  // A device's attachment for its voice session (docs/voice-session.md): its token, or the panel cookie.
  if (p === '/api/voice/upload') {
    if (method !== 'POST') return void res.writeHead(405, { allow: 'POST' }).end();
    const token = req.headers.authorization?.match(/^Bearer\s+(\S+)/i)?.[1];
    if (token ? !deviceForToken(token) : !authed(req)) return json(res, 401, { error: token ? 'unknown or revoked device token' : 'a device token is required' });
    if (Number(req.headers['content-length'] ?? 0) > DEVICE_UPLOAD_LIMIT) throw new HttpError(413, 'file too large (25 MB at most)');
    const u = await saveUpload(String(req.headers['x-filename'] ?? 'file'), await readBody(req, DEVICE_UPLOAD_LIMIT));
    return json(res, 200, { id: u.id, path: u.path, name: u.name, size: u.size });
  }

  // Public files (for outside services that must fetch them by URL), no auth.
  if (p.startsWith('/public/')) {
    const f = inside(paths.public, decodeURIComponent(p.slice('/public/'.length)));
    if (!f) throw new HttpError(404, 'not found');
    // (Fetched by outside services too, without Sec-Fetch-*: an image is sent script-free, not redirected.)
    return sendFile(req, res, f, { sandbox: true, panelImage: side === 'panel' });
  }

  if (await brandRoute(req, res, url)) return;
  // The canvas bridge: static, and loaded by pages in their own origin, without the cookie (canvasorigin.ts).
  if (p === '/_upa/bridge.js') return sendFile(req, res, path.join(paths.web, 'bridge.js'));
  // The self-hosted fonts (web/fonts/, red team 0.4.11 M5: canvas pages load no outside fonts): static, no auth, and
  // for any origin (a sandboxed page is an opaque one; fonts need CORS).
  if (p.startsWith('/_upa/fonts/')) {
    const f = inside(path.join(paths.web, 'fonts'), decodeURIComponent(p.slice('/_upa/fonts/'.length)));
    if (!f || !/\.(css|woff2)$/.test(f)) throw new HttpError(404, 'not found');
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('x-content-type-options', 'nosniff');
    return sendFile(req, res, f, { cache: 'public, max-age=86400' });
  }
  // Kriya One's sign-in page links these too (server/brand.ts pwaHead): static, no auth (they redirected to /login).
  if (one.isOne() && (p === '/ui/pwa.js' || p === '/ui/onechrome.css')) return sendFile(req, res, path.join(paths.web, p.slice(4)));

  // Kriya One (KRIYA_MODE=one): its first-run setup and settings, and the gate to /setup until there is a password.
  // Only the panel's own port, never a canvas page (its token, or an opaque origin): cookies don't tell ports apart.
  if (side === 'panel' && !entered && (await one.route(req, res, url, oneCtx))) return;
  if (p === '/login') {
    if (method === 'POST') {
      // Red team 0.4.11 (low): password guessing slowed per address (server/loginlimit.ts).
      const ip = clientIp(req);
      const wait = loginLimit.blocked(ip);
      if (wait) return void res.writeHead(429, { 'content-type': 'text/plain; charset=utf-8', 'retry-after': String(Math.ceil(wait / 1000)) }).end('Too many wrong passwords from this address: try again later.\n');
      const pw = new URLSearchParams((await readBody(req)).toString()).get('password') ?? '';
      const ok = one.isOne() ? one.checkPassword(pw) : config.password && pw.length === config.password.length && crypto.timingSafeEqual(Buffer.from(pw), Buffer.from(config.password));
      const back = appDesk.backFrom(req.headers.referer); // the window of an app (appdesk.ts), else "/"
      if (!ok) return loginLimit.failed(ip), void res.writeHead(303, { location: `/login?failed=1${back === '/' ? '' : `&${appDesk.backQuery(back)}`}` }).end();
      loginLimit.succeeded(ip);
      return setAuthCookie(res, panelAuth.cookieSecure(req), back);
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': panelAuth.LOGIN_CSP + panelAuth.frameAncestors() });
    return void res.end(renderLogin(undefined, loginNotice(url)));
  }
  // The canvas token's viewer, or the cookie's (never on a request an opaque-origin page made: canvasorigin.ts).
  const who = entered ? entered.grant.viewer : side === 'panel' && canvasOrigin.cookieAllowed(req) ? viewer(req) : null;
  if (!who) {
    if (p.startsWith('/api/')) return json(res, 401, { error: 'sign in' });
    const login = loginLocation(req, config.cookieName);
    const back = side === 'panel' && method === 'GET' ? appDesk.backQuery(p) : '';
    return void res.writeHead(303, { location: back ? `${login}${login.includes('?') ? '&' : '?'}${back}` : login }).end();
  }
  // Secure dictation (dictate.ts): the owner's own panel only (its token; never a canvas page), before anything that logs.
  if (await dictate.route(req, res, url, !entered && (who.role === 'owner' || who.role === 'password') && panelAuth.fromPanel(req), json, readBody)) return;
  // The task board for the board canvas (board.ts).
  if (await board.panelRoute(req, res, url)) return;
  // The vocabulary for the in-browser voice's name correction (vocab.ts: Kriya One's own words). The panel only, never
  // a canvas page.
  if (p === '/api/vocab' && method === 'GET' && !entered) {
    await refreshVocab();
    return json(res, 200, { terms: vocabTerms(), source: localWork() ? 'one' : 'none' });
  }
  // Screen time for the break reminders (activitylog.ts): the panel's heartbeats, the view, the settings; the user's
  // own actions here count as activity too.
  if (await activityLog.panelRoute(req, res, p, who.uid)) return;
  if (activityLog.isUserAction(p, method)) void activityLog.note(who.uid).catch(() => {});
  // Kriya One's in-app help: the Help button's first-run highlight (per user) and /help as a page (help.ts, web/help/).
  if (one.isOne() && !entered && (await help.panelRoute(req, res, p, who.uid, json))) return;
  // Kriya One as an installed app: the chat's one-time "Install as app" dialog (per user) and installed apps reporting in.
  if (one.isOne() && !entered && (await appInstall.panelRoute(req, res, p, who.uid, one.setupDone(), json, (r) => readJson(r, 16 * 1024)))) return;
  // Automations: the clicker's "Run automation A/B/C" buttons and the list (automations.ts).
  if (await automations.panelRoute(req, res, p)) return;
  // Held replies and this tab's focus (item 78, unheard.ts).
  if (await unheard.panelRoute(req, res, url, method, json, readJson)) return;
  // Kriya One's developer terminal (devterm.ts): its state, the warning seen, the switch; the owner's panel only.
  if (await devTerm.panelRoute(req, res, p, { who, entered: !!entered || side !== 'panel', json, readJson })) return;
  // VS Code on the canvas: its status, the folder picker and Open (vscode.ts); the panel only, never a canvas page.
  if (side === 'panel' && !entered && (await vscode.panelRoute(req, res, url, json, readJson))) return;
  // Browser hand-offs: the list, and "Done, hand back" (browserhandoff.ts).
  if (await browserHandoff.panelRoute(req, res, p, method, url, json, readJson, who.name ?? who.role)) return;
  // The mail tool's app: the owner's mailboxes, no sending (mailbox.ts).
  if (await mailbox.panelRoute(req, res, p, who.role, readJson)) return;
  // Audio files being made (audiorender.ts): a tab claims a job, uploads its parts, the server encodes the file.
  if (side === 'panel' && !entered && (await audioRender.panelRoute(req, res, p, method, { json, readJson, readBody, fromPanel: panelAuth.fromPanel(req) }))) return;
  // Stable download links on the panel's origin, and their list and revocation (filelinks.ts).
  if (await fileLinks.panelRoute(req, res, p, method, who, !!entered, { json, send: sendFile, readJson })) return;

  // Voice in the browser: the model weights from this server's mirror (voicemodels.ts), the panel's own port only.
  if (side === 'panel' && !entered && (await voiceModels.route(req, res, p))) return;
  // …and the run-time code Kriya One doesn't ship (eSpeak NG for Kokoro, GPL-3.0: downloaded on first use, voiceruntime.ts).
  if (side === 'panel' && !entered && (await voiceRuntime.route(req, res, p))) return;

  // UI
  // Kriya's plain address opens in the OS view, unless Classic was chosen (osdesk.ts): web/viewgate.js goes there before
  // anything of Classic is drawn. In the page, not a redirect: only the page knows its own #….
  if (p === '/' || p === '/index.html') return sendIndex(res, req, canvasOrigin.meta({ offset: config.canvasPort ? config.canvasPort - config.port : 0, url: config.canvasUrl || null }) + (one.isOne() && side === 'panel' && !entered && who.role !== 'shared' && osDesk.view() === 'os' ? '\n<script src="/ui/viewgate.js"></script>' : ''));
  // The kit's gallery (web/kit/README.md): signed in only, like the panel.
  // NAT-MEETPACK1: the Meeting Coach's window (the tray's "Meeting Coach", Settings → Meeting Coach → Open): a panel page
  // (its panel token opens the coach WebSocket as "This computer", coach.ts), the owner's own panel only.
  if (p === '/coach' && one.isOne() && side === 'panel' && !entered && method === 'GET') {
    const page = panelAuth.panelPage(req, renderCoach());
    return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff', ...page.headers }).end(page.html);
  }
  // Companion's window (web/companion/, companion.ts), as the Meeting Coach's; not there while the setting is off.
  if (p === '/companion' && one.isOne() && side === 'panel' && !entered && method === 'GET') {
    const html = companion.isOn() ? renderCompanion() : null;
    if (!html) throw new HttpError(404, 'Companion is off. Turn it on in Settings.');
    const page = panelAuth.panelPage(req, html);
    return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff', ...page.headers }).end(page.html);
  }
  // Up to 0.5.10 setup ended with a question here: a setup page that was open over the update still comes.
  if (p === '/welcome' && one.isOne() && side === 'panel' && !entered && method === 'GET') return void res.writeHead(303, { location: '/', 'cache-control': 'no-store' }).end();
  // the OS view (web/universe/, universe.ts): the same.
  if (p === '/universe' && one.isOne() && side === 'panel' && !entered && method === 'GET') {
    const page = panelAuth.panelPage(req, renderUniverse(UNIVERSE_NAME, canvasOrigin.meta({ offset: config.canvasPort ? config.canvasPort - config.port : 0, url: config.canvasUrl || null })));
    return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff', ...page.headers }).end(page.html);
  }
  if (p === '/kit' && side === 'panel' && !entered) return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': panelAuth.PANEL_CSP + panelAuth.frameAncestors() }).end(renderKit());
  if (p.startsWith('/ui/')) {
    const f = inside(paths.web, p.slice(4));
    if (!f) throw new HttpError(404, 'not found');
    // The bundled pdf.js (web/pdfview/pdfjs-<version>/) never changes under its versioned path.
    // An app of the OS view runs in this page only: cut off from the panel, however it is opened (docs/PROMPT-INJECTION.md).
    if (p === '/ui/universe/live/stage.html') res.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; frame-src 'self'; base-uri 'none'" + panelAuth.frameAncestors());
    if (p === '/ui/universe/frame.html') res.setHeader('content-security-policy', canvasOrigin.UNIVERSE_CSP);
    return sendFile(req, res, f, p.startsWith('/ui/pdfview/pdfjs-') ? { cache: 'public, max-age=31536000, immutable' } : {});
  }
  if (p === '/vendor/marked.js') return sendFile(req, res, path.join(REPO, 'node_modules', 'marked', 'lib', 'marked.esm.js'));
  // The developer terminal's screen: xterm.js (MIT) from the VS Code (code-server) the image ships (devterm.ts).
  if (p.startsWith('/vendor/xterm/') && side === 'panel' && !entered) {
    const f = devTerm.xtermFile(p);
    if (!f) throw new HttpError(404, 'no terminal display in this installation');
    return sendFile(req, res, f);
  }
  // The canvas origin: the panel mints a page's token; the page keeps it alive and keeps its localStorage here.
  if (await canvasOriginRoute(req, res, p, method, url, who, entered ? entered.grant.scope : null)) return;

  // Canvas pages: /canvas/<id>/v<n>/<file>
  let m = p.match(/^\/canvas\/([\w-]+)\/v(\d+)(\/.*)?$/);
  if (m) {
    if (!m[3]) return void res.writeHead(301, { location: `${entered ? canvasOrigin.PREFIX + entered.token : ''}${p}/` }).end();
    // An image file of the item on the panel's port (R22: web/imageview.html shows it there): script-free, and an SVG
    // never a document here (panelImageAway). Pages and the rest go on as below.
    if (side === 'panel' && panelImageType(m[3]) && !canvas.versionDir(m[1], Number(m[2]))?.backend) {
      const v = canvas.versionDir(m[1], Number(m[2]));
      const f = v ? inside(v.dir, decodeURIComponent(m[3])) : null;
      if (!f) throw new HttpError(404, 'not found');
      const svgDoc = path.extname(f).toLowerCase() === '.svg' && req.headers['sec-fetch-dest'] !== 'image' && !url.searchParams.has('download');
      if (svgDoc && entered) throw new HttpError(403, 'an SVG opens in the panel’s image viewer');
      const away = svgDoc ? panelImageAway(req, url, f) : null;
      if (away) return void res.writeHead(303, { location: away, 'cache-control': 'no-store' }).end();
      return sendFile(req, res, f, { panelImage: true, sandbox: true, download: url.searchParams.has('download') });
    }
    const away = entered ? null : canvasOrigin.redirectFor(req, url, who);
    if (away) return void res.writeHead(303, { location: away, 'cache-control': 'no-store' }).end();
    const v = canvas.versionDir(m[1], Number(m[2]));
    // No remote loads but the version's own outside_origins; opaque on the panel's port (csp.ts).
    res.setHeader('content-security-policy', canvasCsp({}, side === 'panel', v?.outside));
    if (!v) throw new HttpError(404, 'no such canvas version');
    if (v.source) await liveReview.pass(`canvas-${m[1]}`, req, res); // waits while Freeze changes it over
    if (v.backend) {
      // SB1: an app that doesn't start shows why on the canvas (its log), not a blank page or raw JSON; its own HTML
      // pages get the bridge (root-relative URLs stay under its token); an error it answers a page with shows its log.
      const id = m[1];
      const n = Number(m[2]);
      let port: number;
      try {
        port = await canvas.startCanvasApp(id, n);
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        if (!isNavigation(req)) throw new HttpError(502, `${e.message}\n${e.log}`);
        return void res.writeHead(502, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(canvas.canvasAppErrorPage(id, n, 502, e.message, e.log));
      }
      const source = v.source ? path.basename(v.source) : null;
      livedata.served({ itemId: id }, [canvas.appDataDir(id), ...(source ? [path.join(config.sharedDir, source)] : [])], req, res);
      const token = entered?.token;
      return proxy(req, res, port, m[3] + url.search, false, {
        html: (h) => (token ? canvasOrigin.rewriteHtml(injectBridge(h), token) : injectBridge(h)),
        errorPage: (status, detail) => canvas.canvasAppErrorPage(id, n, status, `the app answered ${status}: ${detail.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)}`),
      });
    }
    const f = inside(v.dir, decodeURIComponent(m[3]));
    if (!f) throw new HttpError(404, 'not found');
    try {
      return sendFile(req, res, f, { bridge: true, token: entered?.token });
    } catch (e) {
      // SB1: a file the server can't read (the CRM's 0600 files) says so, not a blank page.
      if ((e as NodeJS.ErrnoException).code === 'EACCES') throw new HttpError(403, `the canvas can't read ${path.basename(f)} (file permissions): show the folder again with canvas_show; files need to be readable by the group`);
      throw e;
    }
  }

  // The window of its own of an app made with Add New App (appdesk.ts): never for a page under a canvas token.
  if (side === 'panel' && !entered && (await appDesk.route(req, res, p, who, json, readJson))) return;

  // Tool apps: /tools/<slug>/app/<file>
  m = p.match(/^\/tools\/([\w-]+)\/app(\/.*)?$/);
  if (m) {
    const copy = liveReview.at(m[1]);
    if (copy) {
      // The copy of an app in a Live review: the owner's alone, shut off from everything outside.
      if (who?.role !== 'owner' && who?.role !== 'password' && who?.role !== 'admin') throw new HttpError(403, 'a review copy is its owner’s');
      if (!m[2]) return void res.writeHead(301, { location: `${entered ? canvasOrigin.PREFIX + entered.token : ''}${p}/${url.search}` }).end();
      const away = entered ? null : canvasOrigin.redirectFor(req, url, who);
      if (away) return void res.writeHead(303, { location: away, 'cache-control': 'no-store' }).end();
      res.setHeader('content-security-policy', REVIEW_CSP);
      const t = entered?.token;
      return copy.review.serve(copy.which, req, res, m[2] + url.search, (h) => (t ? canvasOrigin.rewriteHtml(injectBridge(h), t) : injectBridge(h)), (root, rel, html) => {
        let f = inside(root, decodeURIComponent(rel.split('?')[0]!));
        if (f && fs.statSync(f, { throwIfNoEntry: false })?.isDirectory()) f = path.join(f, 'index.html');
        if (!f || !fs.existsSync(f)) throw new HttpError(404, 'not found');
        if (!/\.html?$/i.test(f)) return sendFile(req, res, f);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html(fs.readFileSync(f, 'utf8')));
      });
    }
    const tool = getTool(m[1]);
    if (!tool?.app) throw new HttpError(404, 'no such tool app');
    if (!m[2]) return void res.writeHead(301, { location: `${entered ? canvasOrigin.PREFIX + entered.token : ''}${p}/${url.search}` }).end();
    const away = entered ? null : canvasOrigin.redirectFor(req, url, who);
    if (away) return void res.writeHead(303, { location: away, 'cache-control': 'no-store' }).end();
    res.setHeader('content-security-policy', canvasCsp(tool.csp, side === 'panel')); // no remote images or fetches but its manifest's (csp.ts)
    // VS Code (code-server, vscode.ts): started on demand, its WebSockets through attachUpgrades.
    // On the panel's own port (the canvas origin didn't answer the panel) it can't start: a page that says so.
    if (tool.slug === vscode.SLUG && tool.source === 'builtin') return side === 'panel' ? vscode.needsCanvasOrigin(res, url.searchParams.get('kriya-why'), url.searchParams.get('os') === '1') : vscode.serve(req, res, m[2] + url.search, entered?.token);
    if (tool.source === 'user') await liveReview.pass(`tool-${tool.slug}`, req, res); // waits while Freeze changes it over
    if (tool.app.start) {
      const port = await ensureApp(`tool-${tool.slug}`, path.join(tool.dir, tool.app.start), { ...toolSecrets(tool), ...toolServices(tool), UPA_TOOL_DIR: tool.dir, UPA_BASE: `/tools/${tool.slug}/app/` }, {}, userToolJail(tool));
      // (Kriya's own tools say themselves what changed.)
      if (tool.source === 'user') livedata.served({ tool: tool.slug }, [path.join(tool.dir, 'state'), path.join(config.sharedDir, tool.slug)], req, res);
      // A tool somebody made gets the bridge in its pages, as a canvas app does: so it hears of changes, and Kriya reaches it.
      const token = entered?.token;
      return proxy(req, res, port, m[2] + url.search, false, tool.source === 'user' ? { html: (h) => (token ? canvasOrigin.rewriteHtml(injectBridge(h), token) : injectBridge(h)) } : {});
    }
    if (tool.source === 'user') livedata.served({ tool: tool.slug }, [path.join(tool.dir, 'state'), path.join(tool.dir, tool.app.static ?? 'app'), path.join(config.sharedDir, tool.slug)], req, res);
    const f = inside(path.join(tool.dir, tool.app.static ?? 'app'), decodeURIComponent(m[2]));
    if (!f) throw new HttpError(404, 'not found');
    return sendFile(req, res, f, { bridge: true, token: entered?.token });
  }

  if (p === '/files') {
    const f = allowedFile(url.searchParams.get('path') ?? '');
    if (!f) throw new HttpError(403, 'that file is outside the folders the UI may read');
    const img = side === 'panel' && panelImageType(f);
    const away = img && !entered ? panelImageAway(req, url, f) : null;
    if (away) return void res.writeHead(303, { location: away, 'cache-control': 'no-store' }).end();
    if (img && entered && path.extname(f).toLowerCase() === '.svg' && req.headers['sec-fetch-dest'] !== 'image' && !url.searchParams.has('download')) throw new HttpError(403, 'an SVG opens in the panel’s image viewer');
    return sendFile(req, res, f, { download: url.searchParams.has('download'), sandbox: true, panelImage: !!img });
  }

  // ---- REST for the UI ----
  if (p === '/api/state') return json(res, 200, { ...(await uiState()), viewer: { role: who.role, name: who.name ?? null }, devterm: { available: devTerm.view(who, !!entered || side !== 'panel').available } });
  // Does the server still know this panel's token (web/panelauth.js tokenKnown)? A restart forgets them all.
  if (p === '/api/panel' && method === 'GET') return json(res, 200, { panel: panelAuth.fromPanel(req) });
  // The pending approvals alone (a panel back in view refetches them: item 96, web/pendingapprovals.js).
  if (p === '/api/approvals' && method === 'GET') return json(res, 200, { approvals: store.state.approvals.filter((a) => a.status === 'pending') });
  if (p === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    bus.on('event', send);
    // UI5: what the assistant is doing now, first: later events come only when it changes, and what the page last heard
    // (before a restart) may be over. Not if a newer one was sent meanwhile.
    let told = false;
    const heard = (e: { type?: string }) => void (told ||= e.type === 'master');
    bus.on('event', heard);
    void masterView()
      .then((status) => !told && !res.writableEnded && send({ type: 'master', status, first: true }))
      .catch(() => {})
      .finally(() => bus.off('event', heard));
    const unwatch = hostWorkers.watchHostPanel();
    const tab = (url.searchParams.get('tab') ?? '').replace(/[^\w-]/g, '').slice(0, 64);
    // Its address (Tailscale serve's x-forwarded-for: the machine's tailnet address): a Kriya Host clicker on that same
    // machine sends its presses here (R20, inbox.ts clickerRoute).
    const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0]!.trim();
    const gone = tab ? panelConnected(tab, who.uid ?? null, Date.now(), ip) : null;
    // The UPA Desk shell's panel (window.UPADesk): desk actions come down this stream only (desk.ts).
    const offDesk = tab && url.searchParams.get('desk') === '1' ? deskConnected(tab, send) : null;
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => {
      bus.off('event', send);
      unwatch();
      // The tab's last stream: what it was reading aloud is free for another device.
      if (gone?.()) releaseClient(tab);
      offDesk?.();
      clearInterval(ping);
    });
    return;
  }
  // A panel tab came into view, went out of it or got the focus: where an awaited result goes when its tab is gone.
  if (p === '/api/panel/active' && method === 'POST') {
    const b = await readJson(req);
    const tab = String(req.headers['x-upa-origin'] ?? '').replace(/[^\w-]/g, '').slice(0, 64);
    if (tab) panelActive(tab, b.visible !== false, b.focused === true, Date.now(), Array.isArray(b.clickers) ? b.clickers.filter((m: unknown) => typeof m === 'string') : undefined);
    return json(res, 200, { ok: true });
  }
  if (p === '/api/chat' && method === 'POST') {
    const b = await readJson(req);
    const text = String(b.text ?? '').trim();
    const attachments: { path: string; name: string }[] = Array.isArray(b.attachments) ? b.attachments.filter((a: any) => a?.path && allowedFile(a.path)) : [];
    if (!text && !attachments.length) throw new HttpError(400, 'empty message');
    // Spoken only from the panel itself: a canvas page can't fake the user's voice (panelauth.ts).
    const voice = b.voice === true && panelAuth.fromPanel(req);
    // A spoken take is accepted once, by one agent (takes.ts).
    const claim = await claimTake(b.take);
    if (!claim.ok) return json(res, 409, { error: `this take was already delivered${claim.agent ? ` to ${claim.agent}` : ''}`, take: b.take, agent: claim.agent });
    // Without the panel's token it may be a canvas page: it counts as a message, not as the user lifting a Stop (desktopdriver.ts).
    const meta = { ...(attachments.length ? { attachments } : {}), ...(voice ? { voice: true } : {}), ...(panelAuth.fromPanel(req) ? {} : { fromPage: true }) };
    const msg = store.postChat('user', text, Object.keys(meta).length ? meta : undefined);
    // Spoken messages are tagged so the master answers with a line to read aloud.
    const item = enqueue(voice ? 'you (spoken)' : 'you', withFiles(text, attachments), { chat: msg.id, waits: !panelAuth.fromPanel(req) });
    return json(res, 200, { message: msg, joined: wentIn(item) });
  }
  // The desk panel's answer to a desk-action it was sent (desk.ts): {id, ok, result?, error?, file?: {name, base64}}.
  if (p === '/api/desk/result' && method === 'POST') {
    const tab = String(req.headers['x-upa-origin'] ?? '').replace(/[^\w-]/g, '').slice(0, 64);
    try {
      return json(res, 200, deskResult(await readJson(req, 40 * 1024 * 1024), tab));
    } catch (e) {
      if (e instanceof DeskError) return json(res, e.status, { error: e.message });
      throw e;
    }
  }
  if (p === '/api/upload' && method === 'POST') {
    // Streamed to the file (0.4.14): never the whole body in memory; over 200 MB is refused from its Content-Length.
    try {
      const u = await saveUpload(String(req.headers['x-filename'] ?? 'file'), req, 200 * 1024 * 1024);
      return json(res, 200, { id: u.id, path: u.path, name: u.name, url: `/files?path=${encodeURIComponent(u.path)}` });
    } catch (e) {
      if (e instanceof UploadError) {
        res.setHeader('connection', 'close');
        return json(res, e.status, { error: e.message });
      }
      throw e;
    }
  }
  // The watchdog (watchdog.ts): its settings, watches and log for the panel; POST {on, minutes} changes the settings.
  if (p === '/api/about' && method === 'GET') return json(res, 200, await aboutView());
  if (p === '/api/watchdog' && method === 'GET') return json(res, 200, watchdog.watchdogView());
  if (p === '/api/watchdog' && method === 'POST') {
    try {
      const b = await readJson(req);
      // "Check now": a digest right away if there's work in flight (whatever the schedule).
      if (b.check === true) return json(res, 200, { tick: await watchdog.check(Date.now(), { force: true }), ...watchdog.watchdogView() });
      return json(res, 200, watchdog.setWatchdogSettings(b));
    } catch (e) {
      if (e instanceof watchdog.WatchdogError) throw new HttpError(400, e.message);
      throw e;
    }
  }
  if (p === '/api/voice/status') return json(res, 200, await voiceStatus());
  if (p === '/api/voice/fix' && method === 'POST') {
    const b = await readJson(req, 64 * 1024);
    return json(res, 200, { text: await fixText(String(b.text ?? '').slice(0, 20_000)) });
  }
  if (p === '/api/voice/transcribe' && method === 'POST') {
    const type = String(req.headers['content-type'] ?? 'audio/wav');
    if (!audioExt(type)) throw new VoiceError(`Unsupported audio type ${type}: send audio/wav, audio/webm, audio/ogg or audio/mp4`, 415);
    if (Number(req.headers['content-length'] ?? 0) > uploadLimit(type)) throw new HttpError(413, 'recording too large');
    const audio = await readBody(req, uploadLimit(type));
    return json(res, 200, await transcribe(audio, type));
  }
  // Background updates (docs/voice-session.md): the panel lists, plays (with /api/voice/tts) and acks them.
  if (p === '/api/voice/updates' && method === 'GET') return json(res, 200, { updates: pendingUpdates(), reply_window: DEFAULT_WINDOW_MS / 1000 });
  if (p === '/api/voice/updates/ack' && method === 'POST') {
    const b = await readJson(req);
    if (b.played === true) noteActivity();
    const ids = b.all === true ? 'all' : Array.isArray(b.ids) ? b.ids.map(String) : [];
    return json(res, 200, { ok: true, cleared: clearUpdates(ids) });
  }
  // A focused panel claims updates before it reads them aloud by itself, so only one device plays them; release gives
  // back the ones a barge-in stopped.
  if (p === '/api/voice/updates/claim' && method === 'POST') {
    const b = await readJson(req);
    const ids = Array.isArray(b.ids) ? b.ids.map(String) : [];
    const client = String(b.client ?? req.headers['x-upa-origin'] ?? '').slice(0, 64);
    if (!client) throw new HttpError(400, 'client is required');
    if (b.release === true) return (releaseUpdates(ids, client), json(res, 200, { ok: true }));
    if (b.exclusive === true && otherClaim(client)) return json(res, 200, { ids: [], busy: true });
    return json(res, 200, { ids: claimUpdates(ids, client, Date.now(), undefined, b.exclusive === true) });
  }
  if (p === '/api/voice/tts' && method === 'POST') {
    const b = await readJson(req);
    const text = String(b.text ?? '').trim();
    if (!text) throw new HttpError(400, 'text is required');
    const part = Number.isInteger(b.part) && b.part >= 0 ? (b.part as number) : undefined;
    // The panel aborts a reply's downloads on stop, Repeat or a new reply: drop the request (queued or at Magpie) too.
    const gone = new AbortController();
    res.on('close', () => res.writableFinished || gone.abort());
    const ra = req.socket.remoteAddress ?? '';
    const loopback = !req.headers['x-forwarded-for'] && (ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1');
    const r = await tts(text.slice(0, 4000), typeof b.voice === 'string' ? b.voice : undefined, { part, format: b.format === 'opus' ? 'opus' : 'mp3', ...(typeof b.language === 'string' && b.language.trim() ? { language: b.language.trim() } : {}), signal: gone.signal, loopback });
    res.writeHead(200, {
      'content-type': r.type,
      'cache-control': 'no-store',
      'content-length': String(r.audio.length),
      // The panel reads how many parts the reply has from the first one, and fetches the rest while it plays.
      'x-tts-parts': String(r.parts),
      'x-tts-part': String(r.part),
      'server-timing': `tts;dur=${r.ttsMs}${r.encodeMs === null ? '' : `, opus;dur=${r.encodeMs}`}`,
    });
    return void res.end(r.audio);
  }
  if (p === '/api/master/interrupt' && method === 'POST') return (await interruptMaster(), json(res, 200, { ok: true }));
  if (p === '/api/master/restart' && method === 'POST') return (await restartMaster(), json(res, 200, { ok: true }));
  if (p === '/api/master/compact' && method === 'POST') return json(res, 200, await requestHousekeeping('compact'));
  if (p === '/api/master/clear' && method === 'POST') return json(res, 200, await requestHousekeeping('clear'));
  // The models the chip's menu offers: Claude Code asked again when its answer is over a minute old (claudemodels.ts).
  if (p === '/api/master/models' && method === 'GET') {
    await claudeModels();
    return json(res, 200, { models: modelChoices(), live: claudeModelsLive() });
  }
  // The model chip's menu (item 76): the same switch as the switch_model verb, queued until the turn ends.
  if (p === '/api/master/model' && method === 'POST') {
    const b = await readJson(req);
    try {
      return json(res, 200, requestModelSwitch(b ?? {}, 'ui'));
    } catch (e) {
      if (e instanceof ModelSwitchError) throw new HttpError(400, e.message);
      throw e;
    }
  }
  if (p === '/api/master/screen') return json(res, 200, { screen: await masterSession.screen() });

  m = p.match(/^\/api\/approvals\/([\w-]+)$/);
  if (m && method === 'POST') {
    // Only the panel itself decides (panelauth.ts): not a canvas page or tool app with the user's cookie.
    if (!panelAuth.fromPanel(req)) throw new HttpError(403, panelAuth.REFUSED);
    const b = await readJson(req);
    if (b.decision !== 'approve' && b.decision !== 'changes') throw new HttpError(400, 'decision is approve or changes');
    const via = b.voice === true ? (b.via === 'chat' ? 'chat' : 'voice') : undefined;
    return json(res, 200, canvas.decide(m[1], b.decision, b.comment ?? null, b.voice === true, via, b.unticked));
  }

  // Review mode, from a panel (the agent has the review_mode verb): every panel of this agent follows.
  // The keyboard shortcuts kept for every browser (shortcuts.ts): changed by the panel itself only.
  if (p === '/api/shortcuts') {
    if (method === 'GET') return json(res, 200, shortcuts.read());
    if (entered || !panelAuth.fromPanel(req)) throw new HttpError(403, 'the panel only');
    if (method === 'PUT') {
      try {
        return json(res, 200, shortcuts.write(await readJson(req)));
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }
    if (method === 'DELETE') return json(res, 200, shortcuts.remove());
    throw new HttpError(405, 'GET, PUT or DELETE');
  }
  if (p === '/api/review-mode' && method === 'POST') {
    const b = await readJson(req);
    if (typeof b.on !== 'boolean') throw new HttpError(400, 'on is true or false');
    return json(res, 200, canvas.setReviewMode(b.on, typeof b.item_id === 'string' ? b.item_id : null, 'user'));
  }

  // CV1: the panel's "Delete…" on a canvas item (the user's own click is the approval) and Recently deleted (deletes.ts).
  // The panel itself only (panelauth.ts), never a canvas page, and not a colleague the assistant is shared with.
  m = p.match(/^\/api\/canvas\/([\w-]+)\/delete$/);
  if (m || p === '/api/trash' || /^\/api\/trash\/[\w-]+\/restore$/.test(p)) {
    if (entered || !panelAuth.fromPanel(req) || who.role === 'shared') throw new HttpError(403, 'only the owner, in the panel itself');
    try {
      if (m && method === 'GET') return json(res, 200, deletes.canvasPlanView(m[1]));
      if (m && method === 'POST') return json(res, 200, deletes.deleteFromPanel(m[1], (await readJson(req)).delete_files === true));
      if (p === '/api/trash' && method === 'GET') return json(res, 200, { entries: deletes.trashList().map(({ dir: _d, ...e }) => e), days: deletes.TRASH_DAYS });
      const r = p.match(/^\/api\/trash\/([\w-]+)\/restore$/);
      if (r && method === 'POST') return json(res, 200, deletes.restore(r[1]));
    } catch (e) {
      if (e instanceof deletes.DeleteError) throw new HttpError(e.status, e.message);
      if (e instanceof canvas.CanvasError) throw new HttpError(404, e.message);
      throw e;
    }
    throw new HttpError(405, 'GET or POST');
  }

  // CV2: non-destructively close all temporary canvas tabs (panel only; never deletes files or stored versions).
  if (p === '/api/canvas/close-temporary') {
    if (method !== 'POST') throw new HttpError(405, 'POST');
    if (entered || !panelAuth.fromPanel(req)) throw new HttpError(403, panelAuth.REFUSED);
    const ids = (await readJson(req).catch(() => null))?.ids; // the OS view's Whiteboard: only what it shows
    return json(res, 200, { ok: true, ...canvas.closeTemporaryItems(Array.isArray(ids) ? ids.map(String) : null) });
  }

  // CV3: "Recently closed" and opening one again: the owner, in the panel itself, as Recently deleted.
  m = p.match(/^\/api\/canvas\/(?:closed|([\w-]+)\/reopen)$/);
  if (m) {
    if (entered || !panelAuth.fromPanel(req) || who.role === 'shared') throw new HttpError(403, 'only the owner, in the panel itself');
    if (method !== (m[1] ? 'POST' : 'GET')) throw new HttpError(405, m[1] ? 'POST' : 'GET');
    if (!m[1]) return json(res, 200, { items: canvas.closedView() });
    try {
      canvas.reopenItem(m[1]);
    } catch (e) {
      if (e instanceof canvas.CanvasError) throw new HttpError(404, e.message);
      throw e;
    }
    return json(res, 200, { ok: true });
  }

  // CV2: user sets a canvas item's lifecycle (temporary | permanent | undecided); sticky over future updates.
  m = p.match(/^\/api\/canvas\/([\w-]+)\/lifecycle$/);
  if (m) {
    if (method !== 'PATCH' && method !== 'POST') throw new HttpError(405, 'PATCH or POST');
    if (entered || !panelAuth.fromPanel(req)) throw new HttpError(403, panelAuth.REFUSED);
    const b = await readJson(req);
    if (!isCanvasLifecycle(b.lifecycle)) throw new HttpError(400, 'lifecycle must be temporary, permanent or undecided');
    try {
      const item = canvas.setLifecycle(m[1], b.lifecycle);
      return json(res, 200, { ok: true, item });
    } catch (e) {
      if (e instanceof canvas.CanvasError) throw new HttpError(404, e.message);
      throw e;
    }
  }

  m = p.match(/^\/api\/canvas\/([\w-]+)(?:\/(state|send|close|focus|version|review))?$/);
  if (m) {
    const [, id, action] = m;
    if (!action) {
      const item = canvas.getItem(id);
      return json(res, 200, { ...canvas.itemView(item), state: item.state });
    }
    if (method !== 'POST') throw new HttpError(405, 'POST');
    // Point & say: the page's DOM snapshot (canvases inlined as images) can be several MB.
    if (action === 'review') return json(res, 200, await canvas.submitReview(id, await readJson(req, 24 * 1024 * 1024), selfLoad()));
    const b = await readJson(req);
    if (action === 'state') return json(res, 200, { state: canvas.setState(id, b.state ?? {}, 'ui', !!b.replace, b.picked === true) });
    if (action === 'send') return (canvas.sendFromCanvas(id, String(b.text ?? ''), b.data, b.image, b.voice === true && panelAuth.fromPanel(req)), json(res, 200, { ok: true }));
    if (action === 'close') return (canvas.closeItem(id), json(res, 200, { ok: true }));
    if (action === 'focus') return (canvas.focusItem(id), json(res, 200, { ok: true }));
    if (action === 'version') return (canvas.setVersion(id, Number(b.n)), json(res, 200, { ok: true }));
  }

  // WT1: "How it was done" (⋯ → Workers → a worker), the panel's: the timeline, and a screenshot's copy in the worker's
  // folder (.screenshots/shot-*.png only, no links: workertimeline.ts shotFile) for its thumbnail.
  m = p.match(/^\/api\/workers\/([\w-]+)\/(timeline|shot\/[\w.-]+)$/);
  if (m && method === 'GET') {
    const [, id, what] = m as unknown as [string, string, string];
    // 0.4.15: a host worker's too (hostworkertimeline.ts: fetched from its machine through Kriya Host).
    if (what === 'timeline') return json(res, 200, await anyWorkerTimeline(id));
    const f = shotFile(workers.getWorker(id).folder, what.slice(5));
    if (!f) throw new HttpError(404, 'no such screenshot');
    res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=600', 'x-content-type-options': 'nosniff' });
    return void res.end(fs.readFileSync(f));
  }
  m = p.match(/^\/api\/workers\/([\w-]+)\/(screen|transcript|message|stop)$/);
  if (m) {
    const [, id, action] = m;
    if (action === 'screen') return json(res, 200, { screen: await workers.workerScreen(id) });
    // JAIL3 (d): the Workers view's Transcript, read-only (the user's panel; workers' tokens never reach /api/workers).
    if (action === 'transcript') {
      const q = url.searchParams;
      const num = (k: string) => (q.has(k) && Number.isFinite(Number(q.get(k))) ? Number(q.get(k)) : undefined);
      const only = q.get('only');
      return json(res, 200, await anyWorkerTranscript(id, { offset: num('offset'), limit: num('limit'), only: only === 'tools' || only === 'problems' ? only : 'all', full: q.get('full') === '1' }));
    }
    if (method !== 'POST') throw new HttpError(405, 'POST');
    if (action === 'message') return json(res, 200, workers.messageWorker(id, String((await readJson(req)).text ?? ''), 'user'));
    if (action === 'stop') return json(res, 200, await workers.stopWorker(id));
  }

  // Host workers (on the host, through the launchpad): this agent's own, like the workers above.
  if (p === '/api/host-workers' && method === 'GET') return (await hostWorkers.refreshHostPanel(), json(res, 200, hostWorkers.hostPanelView()));
  m = p.match(/^\/api\/host-workers\/([\w.-]{1,64})(?:\/(message|stop))?$/);
  if (m) {
    const [, id, action] = m;
    if (!hostWorkers.hostWorkersEnabled()) throw new HttpError(404, 'host workers are off for this agent');
    if (!action && method === 'GET') return json(res, 200, await hostWorkers.hostWorkerForPanel(id, url.searchParams.get('screen') === '1'));
    if (method !== 'POST') throw new HttpError(405, 'POST');
    if (action === 'message') {
      const text = String((await readJson(req)).text ?? '').trim();
      if (!text) throw new HttpError(400, 'text is required');
      const r = await hostWorkers.messageHostWorker(id, text, 'user');
      void hostWorkers.refreshHostPanel();
      return json(res, 200, r);
    }
    if (action === 'stop') return json(res, 200, await hostWorkers.stopHostWorkerFromPanel(id));
  }

  if (p === '/api/memory') return json(res, 200, { files: memoryFiles() });
  if (p === '/api/memory/file') {
    const rel = url.searchParams.get('path') ?? '';
    if (method === 'GET') {
      const f = memoryPath(rel, false);
      if (!fs.existsSync(f)) throw new HttpError(404, 'not found');
      return json(res, 200, { path: rel, text: fs.readFileSync(f, 'utf8') });
    }
    const f = memoryPath(rel, true);
    if (method === 'PUT') {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, String((await readJson(req)).text ?? ''));
      memlog.scan('you (panel)');
      return json(res, 200, { ok: true });
    }
    if (method === 'DELETE') return (fs.rmSync(f, { force: true }), memlog.scan('you (panel)'), json(res, 200, { ok: true }));
  }
  // The memory write log and its undo (memlog.ts, 0.4.12).
  if (p === '/api/memory/log' && method === 'GET') {
    memlog.scan('outside Kriya');
    // MEM2: read asynchronously, with who as a kind (assistant, worker, you, outside) for the panel's change log.
    return json(res, 200, { changes: (await memlog.logAsync({ limit: Number(url.searchParams.get('limit')) || 50, file: url.searchParams.get('file') ?? undefined })).map(({ before: _b, after: _a, ...e }) => e) });
  }
  // MEM2: one change, its text before and after (the panel's diff view).
  m = p.match(/^\/api\/memory\/log\/(ml-[0-9a-f]{4,32})$/);
  if (m && method === 'GET') {
    try {
      const c = await memlog.change(m[1]!);
      const { before: _b, after: _a, ...entry } = c.entry;
      return json(res, 200, { entry, before: c.before, after: c.after, cut: c.cut });
    } catch (e) {
      if (e instanceof memlog.MemLogError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }
  if (p === '/api/memory/undo' && method === 'POST') {
    try {
      const r = memlog.undo(String((await readJson(req)).id ?? ''), 'you (panel, undo)');
      return json(res, 200, { ok: true, undone: r.undone.id, entry: r.entry?.id ?? null });
    } catch (e) {
      if (e instanceof memlog.MemLogError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }

  // LRN1 (learnings.ts): Memory → Learnings and Settings → Assistant → Workers. The user's panel only (cookie): a
  // session's token never reaches these, and the store itself is under .one (hidden from every session).
  if (p === '/api/learnings' && method === 'GET') return json(res, 200, (await import('./learnings.ts')).panelView());
  if (p === '/api/learnings/settings' && method === 'POST') {
    const L = await import('./learnings.ts');
    try {
      const b = await readJson(req);
      return json(res, 200, { ok: true, settings: L.setSettings({ ...(b.inject !== undefined ? { inject: b.inject } : {}), ...(b.max !== undefined ? { max: b.max } : {}) }) });
    } catch (e) {
      if (e instanceof L.LearningError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }
  m = p.match(/^\/api\/learnings\/(lrn[0-9a-z]{4,40})$/);
  if (m) {
    const L = await import('./learnings.ts');
    try {
      if (method === 'DELETE') return json(res, 200, L.remove(m[1]!));
      if (method === 'POST') {
        const b = await readJson(req);
        return json(res, 200, { ok: true, learning: L.update(m[1]!, { ...(typeof b.pinned === 'boolean' ? { pinned: b.pinned } : {}), ...(typeof b.hidden === 'boolean' ? { hidden: b.hidden } : {}) }) });
      }
      throw new HttpError(405, 'POST or DELETE');
    } catch (e) {
      if (e instanceof L.LearningError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }

  if (p === '/api/tools') return json(res, 200, { tools: listTools().map(toolSummary) });

  // PUB1: per-app publish records, config, release refresh and one-click rollback (owner panel only; mutations require panel token).
  if (p.startsWith('/api/publish/apps')) {
    if (who.role === 'shared') throw new HttpError(403, 'only the owner can manage publishing');
    if (method !== 'GET' && !panelAuth.fromPanel(req)) throw new HttpError(403, panelAuth.REFUSED);
    const handled = await publish.panelRoute(req, res, p, method, { json, readJson });
    if (handled) return;
  }

  throw new HttpError(404, 'not found');
}

// SB1: a canvas app's page asking for /api/… at the root reaches its own app (canvasorigin.ts enter).
canvasOrigin.setAppRoute((item, p) => canvas.appRoute(item, p));
// SB1: canvas_check loads the server's own pages signed in (canvascheck.ts).
setSelfLoad(selfLoad);

/** The canvas origin's listener (config.canvasPort, canvasorigin.ts): pages and tool apps under their tokens only. */
export const createCanvasServer = () => createServer('canvas');

export function createServer(side: 'panel' | 'canvas' = 'panel') {
  // A 20 minute take uploaded as WAV (~38 MB) on a slow link takes more than Node's default 5 minutes per request.
  return http.createServer({ requestTimeout: 30 * 60_000 }, (req, res) => {
    // Panel tabs name themselves (x-upa-origin) so the replies to what they queue are spoken by them alone.
    const tab = String(req.headers['x-upa-origin'] ?? '').replace(/[^\w-]/g, '').slice(0, 64);
    if (tab && req.method === 'POST') touchDesk(tab);
    (tab && side === 'panel' ? origin.run(`panel:${tab}`, () => route(req, res, side)) : route(req, res, side)).catch((e) => {
      const status = e instanceof HttpError || e instanceof VerbError || e instanceof VoiceError || e instanceof hostWorkers.HostWorkerError ? e.status : e instanceof canvas.CanvasError || e instanceof workers.WorkerError ? 400 : 500;
      if (status === 500) console.error(`${req.method} ${req.url}:`, e);
      if (res.headersSent) return void res.end();
      json(res, status, { error: (e as Error).message });
    });
  });
}

/** The canvas origin's WebSockets: VS Code's (vscode.ts), under its canvas token. */
export function attachCanvasUpgrades(server: http.Server) {
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    try {
      if (vscode.upgrade(req, socket, head)) return;
      refuseUpgrade(socket, 404, 'no WebSocket here');
    } catch (e) {
      console.error(`upgrade ${req.url}:`, e);
      socket.destroy();
    }
  });
}

/**
 * NAT-TD1 · What the server starts for an engine's tool relay (toolbroker.ts): the session's own entry for a tool Kriya
 * ships, the same one the session was configured with (mcpServersFor: the master's tools, or the worker's list with
 * its folder). The session is the token's; the request names only the tool.
 */
export const toolBrokerResolve: toolBroker.BrokerResolve = (token, slug) => {
  const caller = callerForToken(token);
  if (!caller) return { status: 401, error: 'unknown session token' };
  const tool = getTool(slug);
  if (!tool || tool.source !== 'builtin') return { status: 404, error: `${slug} is not a tool Kriya ships` };
  const w = caller.workerId ? workers.workerForSession(caller.session) : null;
  if (caller.role !== 'master' && !w) return { status: 401, error: 'unknown session token' };
  const e = (w ? mcpServersFor(token!, w.tools, { workerFolder: w.folder }) : mcpServersFor(token!, 'all'))[tool.slug];
  if (!e || typeof e.command !== 'string' || !toolBroker.isKriyaToolEntry(e)) return { status: 403, error: `this session has no tool ${slug}` };
  // An untrusted worker's tools are read only (guard.ts untrustedSpec): the same flag here, since the relay carries none.
  const env = { ...((e.env as Record<string, string>) ?? {}), ...(w?.untrusted ? { UPA_UNTRUSTED: '1' } : {}) };
  return { command: e.command, args: (e.args as string[]) ?? [], env, cwd: tool.dir };
};

/** WebSocket upgrades: the voice session (GET /api/voice/session), and in Kriya One the phone link. */
export function attachUpgrades(server: http.Server) {
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    try {
      // VS Code framed on this port (the canvas origin didn't answer: canvasframe.js), under its canvas token.
      if (vscode.upgrade(req, socket, head)) return;
      if (oneHosts.upgrade(req, socket, head)) return; // Kriya One: a joined machine's connection (/host/connect)
      // Kriya One: the Meeting Coach (/api/coach/ws): a paired Mac (its token), or NAT-MEETPACK1 the coach window inside
      // Kriya (/coach): the signed-in panel's own cookie and panel token, no pairing.
      if (one.isOne() && coach.upgrade(req, socket, head, canvasOrigin.cookieAllowed(req) && authed(req) && panelAuth.fromPanel(req, new URL(req.url ?? '/', 'http://local')))) return;
      if (one.isOne() && companion.upgrade(req, socket, head, { owner: canvasOrigin.cookieAllowed(req) && authed(req), panel: panelAuth.fromPanel(req, new URL(req.url ?? '/', 'http://local')) })) return;
      if (one.isOne() && universe.upgrade(req, socket, head, { owner: canvasOrigin.cookieAllowed(req) && authed(req), panel: panelAuth.fromPanel(req, new URL(req.url ?? '/', 'http://local')) })) return;
      if (one.isOne() && sdk.upgrade(req, socket, head, clientIp(req))) return; // an app of the Kriya SDK: its key, in its first message
      if (voiceUpgrade(req, socket, head, authed(req) && panelAuth.fromPanel(req, new URL(req.url ?? '/', 'http://local')))) return;
      // Kriya One: the developer terminal (devterm.ts), the owner's own panel only (cookie, panel token, its Origin).
      if (devTerm.upgrade(req, socket, head, (r) => (canvasOrigin.cookieAllowed(r) ? viewer(r) : null))) return;
      // Kriya One: a phone bridge (or the app in agent mode) links here, as it does to the launchpad (onephones.ts).
      if (one.isOne() && onePhones.upgrade(req, socket, head)) return;
      // NAT-TD1: an engine in the guard reaching a Kriya tool's MCP server, which runs out here (toolbroker.ts).
      if (toolBroker.upgrade(req, socket, head, toolBrokerResolve)) return;
      refuseUpgrade(socket, 404, 'no WebSocket here');
    } catch (e) {
      console.error(`upgrade ${req.url}:`, e);
      socket.destroy();
    }
  });
}
