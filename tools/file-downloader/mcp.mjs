// File Downloader MCP server: offer local files on the canvas so the user can save them to the device the control
// panel is open on (laptop or phone). The app downloads through upa's /files?path=…&download (Content-Disposition:
// attachment); zips are built here, either on request (make_zip) or when the app asks through its state.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

// The MCP SDK and zod: UPA_NODE_MODULES (set in the upa image), else the node_modules of the repo this copy ships in.
const SDK = process.env.UPA_NODE_MODULES || new URL('../../node_modules', import.meta.url).pathname;
const { McpServer } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/server/mcp.js`);
const { StdioServerTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/server/stdio.js`);
const { z } = await import(`${SDK}/zod/index.js`).catch(() => import(`${SDK}/zod/lib/index.mjs`));

const SLUG = 'file-downloader';
const TOOL_DIR = process.env.UPA_TOOL_DIR || import.meta.dirname;
// The same default as the upa server (server/config.ts).
const HOME = path.resolve(process.env.UPA_HOME || path.join(os.homedir(), 'UnifiedAssistant'));
// Runtime data under UPA_HOME (not in the tool folder, which is read-only in the upa image).
const STATE_DIR = process.env.FD_STATE_DIR || path.join(HOME, 'tool-data', 'file-downloader');
const DB_FILE = path.join(STATE_DIR, 'offers.json');
const ZIPS = path.join(STATE_DIR, 'zips');
const THUMBS = path.join(STATE_DIR, 'thumbs');
const STAGED = path.join(STATE_DIR, 'staged');
const ITEM_POLL_MS = Number(process.env.FD_POLL_MS || 1500);
const MAX_FOLDER_FILES = 500;
const ZIP_KEEP_DAYS = 7;
const run = promisify(execFile);
const log = (...a) => console.error(new Date().toISOString().slice(11, 19), `[${SLUG}]`, ...a);

// ---------------------------------------------------------------- upa

class HttpError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const inUpa = () => !!(process.env.UPA_API && process.env.UPA_TOKEN);

async function upa(verb, args) {
  if (!inUpa()) throw new HttpError('not running inside upa (UPA_API/UPA_TOKEN missing)', 0);
  const r = await fetch(`${process.env.UPA_API}/api/agent/${verb}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.UPA_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(15_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(j.error || `upa ${verb}: HTTP ${r.status}`, r.status);
  return j;
}

// Until the master reloads the toolbox the tool isn't registered: show the app folder as a page instead.
async function openApp(title, state, itemId) {
  try {
    return await upa('canvas_open_tool', { tool: SLUG, title, item_id: itemId, state });
  } catch (e) {
    if (itemId && /not a tool item|unknown item|no such item|not found/i.test(e.message)) return openApp(title, state, undefined);
    if (!/no tool/.test(e.message)) throw e;
    const r = await upa('canvas_show', { title, folder: path.join(TOOL_DIR, 'app'), item_id: itemId, note: 'tool not loaded yet: app shown as a page' });
    await upa('canvas_set_state', { item_id: r.item_id, state, replace: true });
    return { ...r, fallback: 'page' };
  }
}

// ---------------------------------------------------------------- path rules

// Secrets live in upa's state folder; names that look like credentials are refused anywhere.
const SECRETS_DIR = path.join(HOME, 'state');
const BAD_NAMES = [
  /\.env$/i, /^\.env(\..*)?$/i, /secret/i, /token/i, /passw(or)?d/i, /api[-_.]?keys?\b/i, /private[-_.]?key/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|gpg|asc)$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^(credentials?|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.htpasswd|authorized_keys|known_hosts)(\..*)?$/i,
];
const BAD_DIRS = new Set(['.ssh', '.gnupg', '.aws', '.docker', '.kube', '.password-store']);

function refusal(p) {
  const under = (dir) => p === dir || p.startsWith(dir + path.sep);
  if (under(SECRETS_DIR)) return `${SECRETS_DIR} holds upa's secrets`;
  for (const part of p.split(path.sep).filter(Boolean)) {
    if (BAD_DIRS.has(part)) return `"${part}" is a credentials folder`;
    if (BAD_NAMES.some((re) => re.test(part))) return `"${part}" looks like a secret or key`;
  }
  return null;
}

/** An absolute, existing, allowed regular file (checked on the path as given and on its real target). */
function checkFile(p) {
  if (!p || typeof p !== 'string') throw new Error('empty path');
  const abs = path.resolve(p);
  const why = refusal(abs);
  if (why) throw new Error(`refused ${abs}: ${why}`);
  let real;
  try {
    real = fs.realpathSync(abs);
  } catch {
    throw new Error(`no such file: ${abs}`);
  }
  const why2 = refusal(real);
  if (why2) throw new Error(`refused ${abs} (→ ${real}): ${why2}`);
  const st = fs.statSync(real);
  if (!st.isFile()) throw new Error(`not a file: ${abs}${st.isDirectory() ? ' (a folder: pass it as folder, or zip it)' : ''}`);
  return { abs, real, st };
}

// upa's /files only serves files under its home, the repo's tools and UPA_FILE_ROOTS; stage anything else here.
const FILE_ROOTS = [HOME, ...(process.env.UPA_FILE_ROOTS ?? '').split(':').filter(Boolean)].map((r) => path.resolve(r));
const servable = (real) => FILE_ROOTS.some((r) => real === r || real.startsWith(r + path.sep));

function stage(real, st) {
  if (servable(real)) return null;
  const dir = path.join(STAGED, crypto.createHash('sha1').update(`${real}:${st.mtimeMs}:${st.size}`).digest('hex').slice(0, 12));
  const dest = path.join(dir, path.basename(real));
  if (fs.existsSync(dest)) return dest;
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.linkSync(real, dest);
  } catch {
    fs.copyFileSync(real, dest);
  }
  return dest;
}

// ---------------------------------------------------------------- file info

const KINDS = {
  audio: ['m4a', 'mp3', 'wav', 'ogg', 'oga', 'opus', 'flac', 'aac', 'aif', 'aiff', 'wma'],
  video: ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'heic', 'tif', 'tiff'],
  doc: ['pdf', 'md', 'txt', 'doc', 'docx', 'odt', 'rtf', 'csv', 'tsv', 'xls', 'xlsx', 'ppt', 'pptx', 'json', 'html', 'srt', 'vtt'],
  archive: ['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'zst'],
};
// What a browser can show inline cheaply.
const PREVIEW = { audio: ['m4a', 'mp3', 'wav', 'ogg', 'oga', 'opus', 'flac', 'aac'], video: ['mp4', 'm4v', 'webm', 'mov'], image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp'] };
const extOf = (p) => path.extname(p).slice(1).toLowerCase();
const kindOf = (ext) => Object.keys(KINDS).find((k) => KINDS[k].includes(ext)) ?? 'other';
const titleOf = (p) => path.basename(p).replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const idOf = (p) => crypto.createHash('sha1').update(p).digest('hex').slice(0, 10);

async function probe(file) {
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file], { timeout: 15_000 });
    const j = JSON.parse(stdout);
    const v = (j.streams ?? []).find((s) => s.codec_type === 'video' && s.width);
    const d = Number(j.format?.duration);
    return { duration_s: Number.isFinite(d) && d > 0 ? +d.toFixed(2) : null, width: v?.width ?? null, height: v?.height ?? null, has_video: !!v };
  } catch {
    return {};
  }
}

async function poster(file, st, duration) {
  const out = path.join(THUMBS, `${crypto.createHash('sha1').update(`${file}:${st.mtimeMs}`).digest('hex').slice(0, 16)}.jpg`);
  if (fs.existsSync(out)) return out;
  fs.mkdirSync(THUMBS, { recursive: true });
  const at = duration ? Math.min(1, duration / 3) : 0;
  try {
    await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', out], { timeout: 20_000 });
    return fs.existsSync(out) ? out : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- stable links (upa's /dl/, server/filelinks.ts)

const LINK_RENEW_MS = 86400_000; // renew a link with less than a day left while its list is open
let linksMissing = false; // an older upa without file links: don't ask again on every file

/** A stable, signed download link for one file on the panel's origin ({id, url, expires}), or null. */
async function linkFor(p) {
  if (!inUpa() || linksMissing) return null;
  try {
    const l = await upa('file_link_create', { path: p });
    return { id: l.id, url: l.url, expires: l.expires };
  } catch (e) {
    if (e.status === 404 && /unknown verb/.test(e.message)) linksMissing = true;
    else log('link', path.basename(p), e.message);
    return null;
  }
}

/** Revoke the links of these files (every link upa has to each file) and drop them from every list. */
async function revokeLinks(files) {
  let revoked = 0;
  const paths = new Set(files.map((f) => f.serve_path));
  for (const p of paths) revoked += (await upa('file_link_revoke', { path: p })).revoked ?? 0;
  const touched = new Set();
  for (const [itemId, o] of Object.entries(db.items)) {
    for (const f of o.files) if (paths.has(f.serve_path) && (f.link || !f.link_revoked)) ((f.link = null), (f.link_revoked = true), touched.add(itemId));
  }
  return { revoked, touched };
}

/** Links near their end (or missing) on an open list get a fresh one; a link the user revoked stays revoked. */
async function renewLinks(it) {
  if (linksMissing) return false;
  let changed = false;
  for (const f of it.files) {
    if (f.link_revoked || (f.link && Date.parse(f.link.expires) - Date.now() > LINK_RENEW_MS)) continue;
    if (!f.link && it.linkTried && Date.now() - it.linkTried < 3600_000) continue;
    const l = await linkFor(f.serve_path);
    if (l) ((f.link = l), (changed = true));
  }
  if (it.files.some((f) => !f.link && !f.link_revoked)) it.linkTried = Date.now();
  return changed;
}

/** Everything the app shows for one file. */
async function describe(spec) {
  const { abs, real, st } = checkFile(spec.path);
  const ext = extOf(abs);
  const kind = kindOf(ext);
  const staged = stage(real, st);
  const e = {
    id: idOf(abs), path: abs, serve_path: staged ?? abs, staged: !!staged, name: path.basename(abs),
    title: spec.title?.trim() || titleOf(abs), note: spec.note ?? null, kind, ext, size: st.size, mtime: st.mtime.toISOString(),
    preview: Object.keys(PREVIEW).find((k) => k === kind && PREVIEW[k].includes(ext)) ?? null,
    duration_s: null, width: null, height: null, poster: null,
  };
  if (kind === 'audio' || kind === 'video' || (kind === 'image' && ext !== 'svg')) {
    const p = await probe(real);
    if (kind !== 'image') e.duration_s = p.duration_s ?? null;
    e.width = p.width ?? null;
    e.height = p.height ?? null;
    if (kind === 'video' && p.has_video) e.poster = await poster(real, st, p.duration_s);
  }
  if (spec.zip) e.zip = spec.zip;
  e.link = await linkFor(e.serve_path);
  return e;
}

/** Describe each spec; collect refusals and missing files instead of failing the whole call. */
async function describeAll(specs) {
  const files = [], refused = [];
  for (const s of specs) {
    try {
      files.push(await describe(s));
    } catch (e) {
      refused.push({ path: s.path, error: e.message });
    }
  }
  return { files, refused };
}

// A small glob: * and ? stay inside a folder, ** crosses folders, {a,b} alternates.
function globRe(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') {
      re += pattern[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += pattern[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') re += '(?:';
    else if (c === '}') re += ')';
    else if (c === ',' && re.lastIndexOf('(?:') > re.lastIndexOf(')')) re += '|';
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

function listFolder(folder, pattern = '*') {
  const root = path.resolve(folder);
  const why = refusal(root);
  if (why) throw new Error(`refused ${root}: ${why}`);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`no such folder: ${root}`);
  const re = globRe(pattern);
  const deep = pattern.includes('/') || pattern.includes('**');
  const out = [];
  const walk = (dir, rel) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      if (d.name.startsWith('.') || out.length >= MAX_FOLDER_FILES) continue;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (deep) walk(path.join(dir, d.name), r);
      } else if ((d.isFile() || d.isSymbolicLink()) && re.test(r)) out.push(path.join(dir, d.name));
    }
  };
  walk(root, '');
  return out;
}

// ---------------------------------------------------------------- zips

const STORE_EXTS = [...KINDS.audio, ...KINDS.video, ...KINDS.archive, 'jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'heic', 'pdf', 'docx', 'xlsx', 'pptx'];
const slugOf = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'files';
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');

/** Zip the files (flat, duplicate names numbered) into STATE_DIR/zips; already-compressed media is stored as is. */
async function buildZip(paths, name) {
  if (!paths.length) throw new Error('nothing to zip');
  const checked = paths.map((p) => checkFile(p));
  fs.mkdirSync(ZIPS, { recursive: true });
  let base = path.basename(String(name || `files-${stamp()}`)).replace(/\.zip$/i, '').replace(/[^\w.() -]+/g, '_').trim() || `files-${stamp()}`;
  let out = path.join(ZIPS, `${base}.zip`);
  for (let n = 2; fs.existsSync(out); n++) out = path.join(ZIPS, `${base}-${n}.zip`);
  const tmp = fs.mkdtempSync(path.join(ZIPS, '.build-'));
  try {
    const names = [], seen = new Set();
    for (const { real } of checked) {
      let nm = path.basename(real);
      for (let n = 2; seen.has(nm.toLowerCase()); n++) nm = path.basename(real).replace(/(\.[^.]+)?$/, `-${n}$1`);
      seen.add(nm.toLowerCase());
      fs.symlinkSync(real, path.join(tmp, nm)); // zip follows symlinks and stores the content
      names.push(nm);
    }
    const part = `${out}.part`;
    await run('zip', ['-q', '-X', '-n', STORE_EXTS.map((e) => `.${e}`).join(':'), part, '--', ...names], { cwd: tmp, timeout: 30 * 60_000, maxBuffer: 16 << 20 });
    await run('unzip', ['-tq', part], { timeout: 10 * 60_000 });
    fs.renameSync(part, out);
    return { path: out, count: names.length, entries: names, sources: checked.map((c) => c.abs) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function pruneZips() {
  const cutoff = Date.now() - ZIP_KEEP_DAYS * 86400_000;
  for (const dir of [ZIPS, STAGED]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      try {
        if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { recursive: true, force: true });
      } catch {
        /* gone */
      }
    }
  }
}

// ---------------------------------------------------------------- offers (persisted)

function loadDb() {
  try {
    return { items: JSON.parse(fs.readFileSync(DB_FILE, 'utf8')).items ?? {} };
  } catch {
    return { items: {} };
  }
}
let db = loadDb();
function saveDb() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const tmp = `${DB_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

const lastItem = () => Object.entries(db.items).sort((a, b) => b[1].updated.localeCompare(a[1].updated))[0]?.[0] ?? null;
function offerOf(id) {
  const it = id || lastItem();
  if (!it) throw new Error('no download list open; call offer_downloads first or pass item_id');
  if (!db.items[it]) throw new Error(`unknown item ${it} (see list_offers)`);
  return it;
}

/** Merge new entries into a list: a file already there is replaced in place, new ones go at the end (zips first). */
function mergeFiles(list, add) {
  const out = [...list];
  for (const f of add) {
    const i = out.findIndex((x) => x.id === f.id);
    if (i >= 0) out[i] = f;
    else if (f.zip) out.unshift(f);
    else out.push(f);
  }
  return out;
}

const viewState = (o) => ({ title: o.title, note: o.note ?? null, files: o.files, updated: o.updated });

async function pushFiles(itemId) {
  const o = db.items[itemId];
  o.updated = new Date().toISOString();
  saveDb();
  if (inUpa()) await upa('canvas_set_state', { item_id: itemId, state: viewState(o) });
}

async function zipInto(itemId, paths, name) {
  const o = db.items[itemId];
  const z = await buildZip(paths, name || `${slugOf(o.title)}-${stamp()}`);
  const [entry] = (await describeAll([{ path: z.path, title: `${o.title} · ${z.count} file${z.count === 1 ? '' : 's'}`, zip: { count: z.count, entries: z.entries } }])).files;
  if (!entry) throw new Error('zip was built but could not be offered');
  o.files = mergeFiles(o.files, [entry]);
  return { zip: z, entry };
}

// ---------------------------------------------------------------- canvas app requests (Download as .zip)

async function pollItems() {
  if (!inUpa()) return;
  for (const [itemId, it] of Object.entries(db.items)) {
    if (Date.now() - Date.parse(it.updated) > 7 * 86400_000) {
      delete db.items[itemId];
      saveDb();
      continue;
    }
    let st;
    try {
      const r = await upa('canvas_get_state', { item_id: itemId });
      if (r.closed) continue;
      st = r.state ?? {};
    } catch (e) {
      if (e.status === 400 || e.status === 404) {
        delete db.items[itemId];
        saveDb();
      }
      continue;
    }
    if (await renewLinks(it).catch(() => false)) {
      saveDb();
      await upa('canvas_set_state', { item_id: itemId, state: viewState(it) }).catch(() => {});
    }
    const req = st.request;
    if (!req?.id || req.id === it.handled) continue;
    it.handled = req.id;
    saveDb();
    await upa('canvas_set_state', { item_id: itemId, state: { request_ack: { id: req.id, state: 'building' } } }).catch(() => {});
    try {
      // Only files already on the list: the page can't make the tool read anything else.
      const byId = new Map(it.files.map((f) => [f.id, f]));
      if (req.kind === 'revoke') {
        const picked = (Array.isArray(req.ids) ? req.ids : []).map((id) => byId.get(id)).filter(Boolean);
        if (!picked.length) throw new Error('no such file on this list');
        const { revoked, touched } = await revokeLinks(picked);
        it.updated = new Date().toISOString();
        saveDb();
        for (const other of touched) if (other !== itemId) await upa('canvas_set_state', { item_id: other, state: viewState(db.items[other]) }).catch(() => {});
        await upa('canvas_set_state', { item_id: itemId, state: { ...viewState(it), request_ack: { id: req.id, state: 'done', revoked } } });
        log(`revoked ${revoked} link(s) on ${itemId}`);
        continue;
      }
      if (req.kind !== 'zip') throw new Error(`unknown request ${req.kind}`);
      const picked = (req.ids?.length ? req.ids : it.files.filter((f) => !f.zip).map((f) => f.id)).map((id) => byId.get(id)).filter(Boolean);
      const { entry } = await zipInto(itemId, picked.map((f) => f.path), req.name);
      it.updated = new Date().toISOString();
      saveDb();
      await upa('canvas_set_state', { item_id: itemId, state: { ...viewState(it), request_ack: { id: req.id, state: 'done', file_id: entry.id } } });
      log(`zip for ${itemId}: ${entry.path}`);
    } catch (e) {
      await upa('canvas_set_state', { item_id: itemId, state: { request_ack: { id: req.id, state: 'error', error: e.message } } }).catch(() => {});
    }
  }
}
let polling = false;
setInterval(() => {
  if (polling) return;
  polling = true;
  pollItems().catch((e) => log('items', e.message)).finally(() => (polling = false));
}, ITEM_POLL_MS).unref?.();

// ---------------------------------------------------------------- MCP tools

const ok = (v) => ({ content: [{ type: 'text', text: JSON.stringify(v, null, 2) }] });
const fail = (e) => ({ content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
const brief = (f) => ({ id: f.id, path: f.path, name: f.name, kind: f.kind, size: f.size, duration_s: f.duration_s, ...(f.link ? { link: f.link.url, link_expires: f.link.expires } : {}), ...(f.staged ? { staged: f.serve_path } : {}), ...(f.zip ? { zip_count: f.zip.count } : {}) });
const fileSpec = z.object({ path: z.string().describe('Absolute path of a local file'), title: z.string().optional(), note: z.string().optional() });

const server = new McpServer({ name: SLUG, version: '1.0.0' });

server.registerTool(
  'offer_downloads',
  {
    description: 'Open (or replace the list of) a download page on the canvas so the user can save local files to the device they are on (laptop or phone): per-file Download, Copy link, inline audio/video/image preview, Download selected, Download all as .zip. Give files, or a folder with an optional glob (e.g. "*.m4a", "**/*.mp4"). Secrets (upa state/, *.env, *secret*, *token*, keys) are refused. Returns item_id.',
    inputSchema: {
      title: z.string().optional().describe('Heading and tab title (default "Downloads")'),
      note: z.string().optional().describe('One line under the heading'),
      files: z.array(fileSpec).optional(),
      folder: z.string().optional().describe('List the files in this folder instead (non-recursive unless the pattern has / or **)'),
      pattern: z.string().optional().describe('Glob for folder, default "*"'),
      item_id: z.string().optional().describe('Reuse an existing download item'),
    },
  },
  async (a) => {
    try {
      if (!a.files?.length && !a.folder) throw new Error('give files or folder');
      const specs = [...(a.files ?? [])];
      if (a.folder) specs.push(...listFolder(a.folder, a.pattern || '*').map((p) => ({ path: p })));
      if (!specs.length) throw new Error(`no files in ${a.folder} match ${a.pattern || '*'}`);
      const { files, refused } = await describeAll(specs);
      if (!files.length) throw new Error(`nothing to offer: ${refused.map((r) => r.error).join('; ')}`);
      const title = a.title?.trim() || 'Downloads';
      const now = new Date().toISOString();
      const reuse = a.item_id && db.items[a.item_id] ? a.item_id : undefined;
      const offer = { title, note: a.note ?? null, files: mergeFiles([], files), created: reuse ? db.items[reuse].created : now, updated: now, handled: reuse ? db.items[reuse].handled : null };
      const o = await openApp(title, { ...viewState(offer), request: null, request_ack: null }, reuse ?? a.item_id);
      if (o.item_id !== reuse) delete db.items[reuse];
      db.items[o.item_id] = offer;
      saveDb();
      return ok({ ...o, title, files: offer.files.map(brief), refused });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'add_files',
  {
    description: 'Append files to an open download list (a file already on it is refreshed in place).',
    inputSchema: { item_id: z.string().optional().describe('Default: the last list opened'), files: z.array(fileSpec).min(1) },
  },
  async (a) => {
    try {
      const id = offerOf(a.item_id);
      const { files, refused } = await describeAll(a.files);
      if (!files.length) throw new Error(`nothing added: ${refused.map((r) => r.error).join('; ')}`);
      db.items[id].files = mergeFiles(db.items[id].files, files);
      await pushFiles(id);
      return ok({ item_id: id, added: files.map(brief), refused, total: db.items[id].files.length });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'make_zip',
  {
    description: "Zip files into the tool's data folder ($UPA_HOME/tool-data/file-downloader/zips/, verified with unzip -t) and put the zip at the top of the download list as one file. paths default to every non-zip file on the list; with no list open, a new one is opened for the zip.",
    inputSchema: {
      item_id: z.string().optional().describe('Default: the last list opened'),
      paths: z.array(z.string()).optional().describe('Absolute paths; default all files on the list'),
      name: z.string().optional().describe('Zip file name (default <title>-<date>.zip)'),
    },
  },
  async (a) => {
    try {
      let id = a.item_id || lastItem();
      if (id && !db.items[id]) throw new Error(`unknown item ${id} (see list_offers)`);
      if (!id) {
        if (!a.paths?.length) throw new Error('no download list open: pass paths');
        const now = new Date().toISOString();
        const o = await openApp('Downloads', { title: 'Downloads', files: [], request: null, request_ack: null });
        id = o.item_id;
        db.items[id] = { title: 'Downloads', note: null, files: [], created: now, updated: now, handled: null };
      }
      const paths = a.paths?.length ? a.paths : db.items[id].files.filter((f) => !f.zip).map((f) => f.path);
      const { zip, entry } = await zipInto(id, paths, a.name);
      await pushFiles(id);
      return ok({ item_id: id, zip: zip.path, size: entry.size, count: zip.count, entries: zip.entries });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'revoke_links',
  {
    description: 'Revoke the stable download links of files on a download list (every link upa has to each file, on every list). paths default to every file on the list. Offering a file again (add_files / offer_downloads) gives it a fresh link.',
    inputSchema: {
      item_id: z.string().optional().describe('Default: the last list opened'),
      paths: z.array(z.string()).optional().describe('Absolute paths of files on the list; default all'),
    },
  },
  async (a) => {
    try {
      const id = offerOf(a.item_id);
      const o = db.items[id];
      const want = a.paths?.length ? new Set(a.paths.map((p) => path.resolve(p))) : null;
      const picked = o.files.filter((f) => !want || want.has(f.path) || want.has(f.serve_path));
      if (!picked.length) throw new Error('none of those files is on the list');
      const { revoked, touched } = await revokeLinks(picked);
      touched.add(id);
      for (const t of touched) await pushFiles(t);
      return ok({ item_id: id, revoked, files: picked.map((f) => f.path) });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'list_offers',
  { description: 'Download lists opened through this tool (newest first) with their files.', inputSchema: {} },
  async () => ok(Object.entries(db.items).sort((x, y) => y[1].updated.localeCompare(x[1].updated)).map(([item_id, o]) => ({ item_id, title: o.title, updated: o.updated, files: o.files.map(brief) }))),
);

pruneZips();
await server.connect(new StdioServerTransport());
