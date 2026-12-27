import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { bus } from './bus.ts';

// Live data: an open app shows what changed in its data, whoever changed it (Kriya, a worker, another window or device).
// An app keeps its data in files (a tool's state/, a canvas app's $APP_DATA, its folder in the shared one), so that is
// where a change is seen: not in the ways it may have come. The folders are watched from the first time its page is served;
// a change goes out as `app.data` over the panel's own live stream, and web/bridge.js in the page does the rest.

export interface Owner {
  tool?: string;
  itemId?: string;
}
interface Watched {
  owner: Owner;
  dirs: Map<string, fs.FSWatcher>;
  roots: string[];
  reads: number;
  writes: Map<string, number>;
  /** When its pages' last read and write ended. */
  readAt: number;
  wrote: { page: string; at: number } | null;
  timer: NodeJS.Timeout | null;
  /** Since when it waits for a pause: something that never pauses is told in between. */
  since: number;
  dirty: { page: string | null } | null;
  /** Changes seen while a page read, one after the other: a page and an app that keep each other going. */
  echoes: number[];
  used: number;
}

export const TIMES = { quiet: 90, longest: 500, after: 250, gapMax: 10_000 };
const MAX = 40;
const MAX_DIRS = 60;
/** What a program writes for itself while it only reads (SQLite's shared memory, locks) or on the way to the real file. */
const NOISE = /(?:-shm|-journal|\.lock|\.tmp|\.swp|~)$|^\.git$|^node_modules$|\.log$/i;
const all = new Map<string, Watched>();
const keyOf = (o: Owner) => (o.tool ? `tool ${o.tool}` : `item ${o.itemId}`);

function watchDirs(w: Watched) {
  const add = (dir: string, depth: number) => {
    if (w.dirs.size >= MAX_DIRS) return;
    let kids: fs.Dirent[];
    try {
      kids = fs.readdirSync(dir, { withFileTypes: true });
      if (!w.dirs.has(dir)) {
        const f = fs.watch(dir, { persistent: false }, (_what, name) => changed(w, dir, name === null ? null : String(name)));
        const gone = () => (f.close(), w.dirs.delete(dir));
        f.on('error', gone);
        w.dirs.set(dir, f);
      }
    } catch {
      return; // not there (yet), or no more watches to be had: the page still catches up when it is looked at
    }
    if (depth > 0) for (const k of kids) if (k.isDirectory() && !NOISE.test(k.name)) add(path.join(dir, k.name), depth - 1);
  };
  for (const r of w.roots) add(r, 2);
}

function changed(w: Watched, dir: string, name: string | null) {
  if (name && NOISE.test(name)) return;
  if (name && !w.dirs.has(path.join(dir, name))) {
    try {
      if (fs.statSync(path.join(dir, name)).isDirectory()) watchDirs(w);
    } catch {
      /* gone again */
    }
  }
  const now = Date.now();
  // Whose write is it? A page's own, while its request runs and just after it.
  const page = [...w.writes.keys()][0] ?? (w.wrote && now - w.wrote.at < TIMES.after ? w.wrote.page : null);
  // An app that writes whenever it is read (a "last opened") would go round in circles with a page that reads on every change.
  const echo = page === null && (w.reads > 0 || now - w.readAt < TIMES.after);
  // Kriya's changes in a row look the same for a moment, so only many of them in a short time are slowed down.
  if (echo && !w.timer) w.echoes = [...w.echoes.filter((t) => now - t < 20_000), now];
  const gap = echo && w.echoes.length > 12 ? Math.min(TIMES.gapMax, TIMES.quiet * 2 ** (w.echoes.length - 10)) : TIMES.quiet;
  w.dirty = { page: w.dirty && w.dirty.page !== page ? null : page };
  if (w.timer && (echo || now - w.since > TIMES.longest)) return;
  if (w.timer) clearTimeout(w.timer);
  else w.since = now;
  w.timer = setTimeout(() => {
    w.timer = null;
    const d = w.dirty;
    w.dirty = null;
    bus.publish({ type: 'app.data', ...w.owner, ...(d?.page ? { page: d.page } : {}) });
  }, gap);
  w.timer.unref?.();
}

const PAGE = /^[\w-]{8,40}$/;
/** An app's page asks its server for something: its data folders are watched from now on, and what it writes is its own. */
export function served(owner: Owner, roots: string[], req: http.IncomingMessage, res: http.ServerResponse) {
  const page = PAGE.test(String(req.headers['x-upa-page'] ?? '')) ? String(req.headers['x-upa-page']) : null;
  delete req.headers['x-upa-page']; // between the page and Kriya
  const key = keyOf(owner);
  let w = all.get(key);
  if (!w) {
    while (all.size >= MAX) close([...all.entries()].sort((a, b) => a[1].used - b[1].used)[0]![0]);
    all.set(key, (w = { owner, roots, dirs: new Map(), reads: 0, writes: new Map(), readAt: 0, wrote: null, timer: null, since: 0, dirty: null, echoes: [], used: 0 }));
  }
  w.used = Date.now();
  if (roots.some((r) => !w.dirs.has(r))) watchDirs(w); // a folder the app makes at its first start
  const it = w;
  const reads = req.method === 'GET' || req.method === 'HEAD';
  const who = page ?? 'a page';
  if (reads) it.reads++;
  else it.writes.set(who, (it.writes.get(who) ?? 0) + 1);
  res.once('close', () => {
    if (reads) return void (it.reads--, (it.readAt = Date.now()));
    const n = it.writes.get(who)! - 1;
    if (n) it.writes.set(who, n);
    else it.writes.delete(who);
    it.wrote = { page: who, at: Date.now() };
    if (roots.some((r) => !it.dirs.has(r))) watchDirs(it);
  });
}
/** Its data is somewhere the server knows of better than a file (Gmail's mailbox): it says so itself. */
export const dataChanged = (owner: Owner, page?: unknown) => void bus.publish({ type: 'app.data', ...owner, ...(PAGE.test(String(page ?? '')) ? { page: String(page) } : {}) });

// ---- a folder or a file on the screen (the OS view's Files and its three office apps): the newest few of each kind
const spots = new Map<string, { w: fs.FSWatcher; timer: NodeJS.Timeout | null; since: number }>();
/** `f` soon after something in `dir` changed (only its file `name`, when there is one). Again for the same `key`: the old one ends. */
export function onScreen(key: string, dir: string, name: string | null, f: () => void) {
  endSpot(key);
  try {
    const w = fs.watch(dir, { persistent: false }, (_what, n) => {
      const it = spots.get(key);
      if (it?.w !== w || (n !== null && (name ? String(n) !== name : /\.part$/.test(String(n))))) return;
      if (it.timer && Date.now() - it.since > TIMES.longest) return;
      if (it.timer) clearTimeout(it.timer);
      else it.since = Date.now();
      it.timer = setTimeout(() => ((it.timer = null), f()), TIMES.quiet);
      it.timer.unref?.();
    });
    w.on('error', () => spots.get(key)?.w === w && endSpot(key));
    spots.set(key, { w, timer: null, since: 0 });
    for (const k of spots.keys()) if (spots.size > 24) endSpot(k);
  } catch {
    /* no watch to be had here: it shows at the next look */
  }
}
function endSpot(key: string) {
  const it = spots.get(key);
  if (!it) return;
  if (it.timer) clearTimeout(it.timer);
  it.w.close();
  spots.delete(key);
}

function close(key: string) {
  const w = all.get(key);
  if (!w) return;
  if (w.timer) clearTimeout(w.timer);
  for (const f of w.dirs.values()) f.close();
  all.delete(key);
}
export const _reset = () => ([...all.keys()].forEach(close), [...spots.keys()].forEach(endSpot));
