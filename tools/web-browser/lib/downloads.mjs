// Downloads: Chromium saves every download (Browser.setDownloadBehavior allowAndName, so under its GUID) into the
// broker's transfer folder (<run>/transfer/incoming, lib/browserd.mjs: the only place it may write downloads; with the
// browser isolated it is kriya-browser's, group agent); on completion it is moved to <DOWNLOAD_DIR>/<session>/<original name> (" (2)" when taken)
// and logged to state/downloads.jsonl. Each process that drives the browser (the master's and the workers' MCP
// servers, the canvas backend) holds a browser connection and handles the events; the first to claim a finished file
// (an atomic rename) moves it. Chromium resets the behaviour when a connection that set it closes, so it is set again
// before every verb (a reset in between only means the file lands in ~/Downloads first: it is moved all the same).
import fs from 'node:fs';
import path from 'node:path';
import { STATE, TOOL_DIR, browserCdp, sessionOf, where } from './browser.mjs';
import { privateContexts } from './private.mjs';

function manifestEnv(name) {
  try { return JSON.parse(fs.readFileSync(path.join(TOOL_DIR, 'manifest.json'), 'utf8')).env?.[name] || null; } catch { return null; }
}
const nativeShared = process.env.KRIYA_RUNTIME === 'native' ? (process.env.UPA_SHARED || process.env.KRIYA_SHARED_ROOT || '') : '';
const conf = process.env.DOWNLOAD_DIR || (nativeShared ? path.join(nativeShared, 'Downloads') : manifestEnv('DOWNLOAD_DIR'));
// "state/…" means the tool's data folder (STATE), which is outside the read-only tool folder in the agent image.
export const DOWNLOAD_DIR = !conf ? path.join(STATE, 'downloads') : /^state(\/|$)/.test(conf) ? path.join(STATE, conf.slice(6)) : path.resolve(TOOL_DIR, conf);
const INCOMING = path.join(where().run, 'transfer', 'incoming');
const LOG = path.join(STATE, 'downloads.jsonl');

export const size = (n) => (n == null ? '?' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const safeName = (s) => String(s || 'download').replace(/[/\\\0]/g, '_').replace(/^\.+/, '_').slice(0, 180) || 'download';

/** The log of finished downloads (newest last), optionally for one session. */
export function logged(session) {
  let rows = [];
  try { rows = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch {}
  return session ? rows.filter((r) => r.session === session) : rows;
}

/** Move a finished file into the session's folder under its own name, deduped "name (2).ext". */
function place(src, session, name) {
  const claim = `${src}.claimed-${process.pid}`;
  try { fs.renameSync(src, claim); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } // another process took it
  const dir = path.join(DOWNLOAD_DIR, session);
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 1000; i++) {
    const dest = path.join(dir, i === 1 ? name : `${stem} (${i})${ext}`);
    try {
      // Chromium's own file (another user when isolated): a copy, so the result is ours, not kriya-browser's.
      if (fs.statSync(claim).uid !== process.getuid()) throw Object.assign(new Error('not ours'), { code: 'EPERM' });
      fs.linkSync(claim, dest);
    } catch (e) {
      if (e.code === 'EEXIST') continue;
      if (e.code !== 'EXDEV' && e.code !== 'EPERM') throw e;
      try { fs.copyFileSync(claim, dest, fs.constants.COPYFILE_EXCL); } catch (e2) { if (e2.code === 'EEXIST') continue; throw e2; }
    }
    fs.rmSync(claim, { force: true });
    return dest;
  }
  throw new Error('no free file name');
}

export class Downloads {
  constructor() {
    this.live = new Map(); // guid -> {guid, session, name, url, state, received, total, path, at}
    this.acting = new Set(); // sessions with an action running here (for downloads from iframes)
    this.conn = null;
    this.onChange = null;
  }

  /** Connect (once per browser connection) and (re)assert the download behaviour. */
  async ensure() {
    const b = await browserCdp();
    if (this.conn !== b) {
      this.conn = b;
      b.on('Browser.downloadWillBegin', (p) => this.begin(p));
      b.on('Browser.downloadProgress', (p) => this.progress(p).catch(() => {}));
    }
    try { fs.mkdirSync(INCOMING, { recursive: true }); } catch {} // the broker makes it (kriya-browser's when isolated)
    await b.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: INCOMING, eventsEnabled: true }, 5000);
    // Private sessions' contexts (lib/private.mjs) have their own behaviour; their files land in the session folder too.
    for (const browserContextId of privateContexts()) await b.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: INCOMING, eventsEnabled: true, browserContextId }, 5000).catch(() => {});
  }

  begin(p) {
    // the main frame's id is the tab's target id; a download from an iframe goes to the session acting here
    const session = sessionOf(p.frameId) ?? (this.acting.size === 1 ? [...this.acting][0] : 'main');
    this.live.set(p.guid, { guid: p.guid, session, name: safeName(p.suggestedFilename), url: p.url, state: 'inProgress', received: 0, total: 0, path: null, at: Date.now() });
    this.onChange?.(session);
  }

  async progress(p) {
    const d = this.live.get(p.guid);
    if (!d) return;
    d.received = p.receivedBytes;
    d.total = p.totalBytes;
    if (p.state === 'canceled') d.state = 'canceled';
    if (p.state === 'completed' && d.state === 'inProgress') {
      d.state = 'completed';
      const dest = place(p.filePath || path.join(INCOMING, p.guid), d.session, d.name);
      if (dest) {
        d.path = dest;
        d.size = fs.statSync(dest).size;
        fs.appendFileSync(LOG, `${JSON.stringify({ guid: d.guid, session: d.session, name: path.basename(dest), size: d.size, path: dest, url: d.url.slice(0, 300), at: Date.now() })}\n`);
      }
    }
    this.onChange?.(d.session);
  }

  /** The final record of a download (from this process or whichever one moved it). */
  final(guid) {
    const d = this.live.get(guid);
    if (d?.path) return { name: path.basename(d.path), size: d.size, path: d.path };
    return logged().find((r) => r.guid === guid) ?? null;
  }

  /** After an action: the downloads it started in `session` (waits up to `ms` for them to finish). One short line. */
  async report(session, since, ms = 15000) {
    const mine = () => [...this.live.values()].filter((d) => d.session === session && d.at >= since);
    if (!mine().length) return '';
    const end = Date.now() + ms;
    while (Date.now() < end && mine().some((d) => d.state === 'inProgress' || (d.state === 'completed' && !this.final(d.guid)))) await new Promise((r) => setTimeout(r, 150));
    return mine().map((d) => {
      const f = this.final(d.guid);
      if (f) return `downloaded ${f.name} (${size(f.size)}) → ${f.path}`;
      if (d.state === 'canceled') return `download of ${d.name} was canceled`;
      return `downloading ${d.name} (${size(d.received)} so far; see browser_downloads)`;
    }).join('; ');
  }

  /** Short rows for browser_downloads: in progress here, then the last finished ones of the session. */
  list(session, n = 5) {
    const going = [...this.live.values()].filter((d) => d.session === session && d.state === 'inProgress').map((d) => `… ${d.name} (${size(d.received)}${d.total ? ` of ${size(d.total)}` : ''})`);
    const done = logged(session).slice(-n).reverse().map((r) => `${r.name} (${size(r.size)}) → ${r.path}`);
    return [...going, ...done];
  }
}
