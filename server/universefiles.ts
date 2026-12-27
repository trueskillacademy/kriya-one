import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { config, paths } from './config.ts';
import { allowedFile } from './files.ts';
import { onScreen } from './livedata.ts';
import { lookOnly } from './osfiles.ts';
import { store } from './store.ts';
import { tellPage } from './universe.ts';

// The files of the OS view's apps: read, write, create, and the first copy of each file. The desk calls `route`
// after it has checked sign-in, the panel's token and the app; `resolve` turns what a worker or the person called a
// file into one Kriya may open. Registered as `universe.fileHooks = { route, resolve }`.
//
// - Only files `allowedFile` allows, and only the endings the app says it opens (app.json `opens`).
// - Written is only what this server has read or made for that app since it started; the app reads again after a restart.
// - Nothing is written in a folder linked as Look only (osfiles.ts); `read` says `lookOnly` for such a file.
// - A write names the version it came from; when the file is another one by now, nothing is written.
// - The file as it was before the first change is kept in UPA_HOME/universe/first/.

export const LIMIT = 100 * 1024 * 1024;
const own = () => path.join(paths.home, 'universe');
const madeDir = () => path.join(own(), 'files');
const firstDir = () => path.join(own(), 'first');

class FileError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const stampOf = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 32);
const granted = new Map<string, Set<string>>(); // app → real paths
const grant = (app: string, real: string) => (granted.get(app) ?? granted.set(app, new Set()).get(app)!).add(real);
const endingOf = (name: string) => path.extname(name).slice(1).toLowerCase();

/** The endings an app opens, from its app.json. */
export function opensOf(app: string): string[] {
  if (!/^[a-z][a-z0-9]{1,15}$/.test(app)) return [];
  try {
    const { opens } = JSON.parse(fs.readFileSync(path.join(paths.web, 'universe', 'apps', app, 'app.json'), 'utf8'));
    return Array.isArray(opens) ? opens.filter((x) => typeof x === 'string').map((x) => x.toLowerCase()) : [];
  } catch {
    return [];
  }
}
function allOpens(): Set<string> {
  let ids: string[] = [];
  try {
    ids = fs.readdirSync(path.join(paths.web, 'universe', 'apps'));
  } catch {
    /* no apps */
  }
  return new Set(ids.flatMap(opensOf));
}

/** The real path of an ordinary file this app may open, or an error in plain words. */
function fileFor(app: string, asked: string): string {
  if (!asked || asked.includes('\0') || !path.isAbsolute(asked)) throw new FileError(400, 'bad_request', 'Say which file.');
  const abs = allowedFile(asked);
  if (!abs) throw new FileError(403, 'not_allowed', 'Kriya may not open this file.');
  let real: string;
  try {
    real = fs.realpathSync(abs);
  } catch {
    throw new FileError(404, 'no_file', 'There is no such file.');
  }
  if (!opensOf(app).includes(endingOf(real))) throw new FileError(415, 'kind', 'This app does not open this kind of file.');
  if (!fs.statSync(real).isFile()) throw new FileError(404, 'no_file', 'This is not a file.');
  return real;
}

const firstOf = (real: string) => path.join(firstDir(), `${crypto.createHash('sha256').update(real).digest('hex').slice(0, 40)}.${endingOf(real)}`);

async function body(req: http.IncomingMessage): Promise<Buffer> {
  const tooLarge = () => new FileError(413, 'too_large', 'This file is too large.');
  if (Number(req.headers['content-length']) > LIMIT) {
    req.resume();
    throw tooLarge();
  }
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += (part as Buffer).length;
    if (size > LIMIT) throw tooLarge();
    parts.push(part as Buffer);
  }
  return Buffer.concat(parts);
}

/** What an app sends has to be of the kind the name says: a slip in an app must not turn a workbook into something else. */
function checkKind(name: string, data: Buffer) {
  if (!data.length) throw new FileError(400, 'bad_request', 'There is nothing to write.');
  const starts = { xlsx: 'PK\x03\x04', docx: 'PK\x03\x04', pptx: 'PK\x03\x04', pdf: '%PDF-' }[endingOf(name)];
  if (starts && data.subarray(0, starts.length).toString('latin1') !== starts) throw new FileError(400, 'kind', 'These bytes are not of the kind the file name says. Nothing was written.');
}

async function readWhole(real: string): Promise<Buffer> {
  if ((await fs.promises.stat(real)).size > LIMIT) throw new FileError(413, 'too_large', 'This file is too large.');
  return fs.promises.readFile(real);
}

// One write to a file at a time, so that two pages cannot both pass the check of the version.
const busy = new Map<string, Promise<unknown>>();
async function alone<T>(key: string, f: () => Promise<T>): Promise<T> {
  const run = (busy.get(key) ?? Promise.resolve()).catch(() => {}).then(f);
  busy.set(key, run);
  try {
    return await run;
  } finally {
    if (busy.get(key) === run) busy.delete(key);
  }
}

async function write(real: string, stamp: string, data: Buffer) {
  checkKind(real, data);
  const only = lookOnly(real);
  if (only) throw new FileError(403, 'look_only', `“${only}” is linked as Look only, so nothing was saved there. Save a copy instead.`);
  return alone(real, async () => {
    const check = async () => {
      const now = await readWhole(real).catch((e) => {
        if (e?.code === 'ENOENT') throw new FileError(409, 'changed', 'The file is not there any more.');
        throw e;
      });
      if (stampOf(now) !== stamp) throw new FileError(409, 'changed', 'The file was changed by another program.');
      return now;
    };
    const now = await check();
    await fs.promises.mkdir(firstDir(), { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(firstOf(real), now, { flag: 'wx', mode: 0o600 }).catch((e) => {
      if (e?.code !== 'EEXIST') throw e;
    });
    // Written beside it and moved into place: the file is the old or the new one, never half of one.
    const { mode } = await fs.promises.stat(real);
    const part = path.join(path.dirname(real), `.${path.basename(real)}.${crypto.randomBytes(6).toString('hex')}.part`);
    try {
      const h = await fs.promises.open(part, 'wx', mode & 0o777);
      try {
        await h.writeFile(data);
        await h.sync();
      } finally {
        await h.close();
      }
      await check();
      await fs.promises.rename(part, real);
    } catch (e) {
      await fs.promises.rm(part, { force: true });
      throw e;
    }
    return stampOf(data);
  });
}

async function create(app: string, asked: string, data: Buffer) {
  const name = path.basename(asked.replaceAll('\\', '/')).replace(/[^\p{L}\p{M}\p{N}_.,() -]/gu, '_').replace(/^\.+/, '').slice(-120) || 'file';
  if (![...opensOf(app), 'pdf'].includes(endingOf(name))) throw new FileError(415, 'kind', 'This app does not make this kind of file.');
  checkKind(name, data);
  await fs.promises.mkdir(madeDir(), { recursive: true });
  const { name: stem, ext } = path.parse(name);
  for (let n = 1; n < 10_000; n++) {
    const file = path.join(madeDir(), n === 1 ? name : `${stem} ${n}${ext}`);
    try {
      await fs.promises.writeFile(file, data, { flag: 'wx' });
    } catch (e: any) {
      if (e?.code === 'EEXIST') continue;
      throw e;
    }
    const real = fs.realpathSync(file);
    if (endingOf(name) !== 'pdf') grant(app, real), follow(app, real);
    return { path: real, name: path.basename(real), stamp: stampOf(data) };
  }
  throw new FileError(409, 'exists', 'There are too many files with this name.');
}

/** The open file: when another program changes it, its app hears of it (and loads it again when nothing in it is unsaved). */
function follow(app: string, real: string) {
  onScreen(`${app} ${real}`, path.dirname(real), path.basename(real), () => {
    readWhole(real).then((now) => tellPage({ type: 'file', app, path: real, stamp: stampOf(now) }), () => {}); // gone: said when it is saved
  });
}

export async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL, app: string): Promise<void> {
  const q = (k: string) => url.searchParams.get(k) ?? '';
  const answer = (meta: object, bytes?: Buffer) => {
    res.writeHead(200, {
      'content-type': bytes ? 'application/octet-stream' : 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-disposition': 'attachment',
      'x-universe-meta': encodeURIComponent(JSON.stringify(meta)),
    });
    res.end(bytes ?? '{}');
  };
  try {
    if (req.method !== 'POST') throw new FileError(405, 'bad_request', 'Only POST.');
    const what = url.pathname.split('/').at(-1);
    if (what === 'read' || what === 'first') {
      req.resume();
      const real = fileFor(app, q('path'));
      const now = await readWhole(real);
      const kept = fs.existsSync(firstOf(real));
      if (what === 'read') grant(app, real), follow(app, real);
      else if (!granted.get(app)?.has(real)) throw new FileError(403, 'not_open', 'This file is not open here.');
      return answer({ path: real, name: path.basename(real), stamp: stampOf(now), first: kept, ...(lookOnly(real) ? { lookOnly: true } : {}) }, what === 'first' && kept ? await readWhole(firstOf(real)) : now);
    }
    if (what === 'write') {
      const real = fileFor(app, q('path'));
      if (!granted.get(app)?.has(real)) throw new FileError(403, 'not_open', 'This file is not open here.');
      return answer({ path: real, stamp: await write(real, q('stamp'), await body(req)) });
    }
    if (what === 'create') return answer(await create(app, q('name'), await body(req)));
    throw new FileError(404, 'bad_request', 'There is no such call.');
  } catch (e: any) {
    if (!req.complete) req.resume();
    const known = e instanceof FileError;
    const noSpace = e?.code === 'ENOSPC';
    const denied = e?.code === 'EACCES' || e?.code === 'EPERM' || e?.code === 'EROFS';
    if (!known && !noSpace && !denied) console.error('universe files:', e?.message);
    if (res.headersSent) return void res.destroy();
    res.writeHead(known ? e.status : 500, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error: known ? e.message : noSpace ? 'The disk is full.' : denied ? 'Kriya may not write here.' : 'That did not work.', code: known ? e.code : noSpace ? 'full' : denied ? 'not_allowed' : 'failed' }));
  }
}

/**
 * A full path, or only a name: then the newest file of that name among those the apps made, the person's uploads and
 * the folders shared with Kriya (three folders deep). null when there is none Kriya may open.
 */
export async function resolve(name: string): Promise<{ path: string; name: string } | null> {
  const asked = String(name ?? '').trim();
  if (!asked || asked.includes('\0')) return null;
  const endings = allOpens();
  const good = (p: string) => {
    try {
      const abs = allowedFile(p);
      const real = abs && fs.realpathSync(abs);
      return real && endings.has(endingOf(real)) && fs.statSync(real).isFile() ? real : null;
    } catch {
      return null;
    }
  };
  if (path.isAbsolute(asked)) {
    const real = good(asked);
    return real ? { path: real, name: path.basename(real) } : null;
  }
  const want = path.basename(asked.replaceAll('\\', '/')).toLowerCase();
  const fits = (n: string) => n === want || (!endingOf(want) && endings.has(endingOf(n)) && n.slice(0, -endingOf(n).length - 1) === want);
  const hits: { real: string; at: number }[] = [];
  let looked = 0;
  const walk = async (dir: string, deep: number, uploads: boolean): Promise<void> => {
    let list: fs.Dirent[];
    try {
      list = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of list) {
      if (++looked > 20_000) return;
      if (d.name.startsWith('.') || d.name === 'node_modules') continue;
      const p = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (deep > 0) await walk(p, deep - 1, uploads);
        continue;
      }
      if (!fits((uploads ? d.name.replace(/^u[^-]*-/, '') : d.name).toLowerCase())) continue;
      const real = good(p);
      if (real) hits.push({ real, at: fs.statSync(real).mtimeMs });
    }
  };
  await walk(madeDir(), 0, false);
  await walk(paths.uploads, 0, true);
  for (const dir of new Set([...config.fileRoots, ...store.state.workers.flatMap((w) => [w.folder, ...w.extraDirs])].map((r) => path.resolve(r)))) await walk(dir, 3, false);
  const best = hits.sort((a, b) => b.at - a.at)[0];
  return best ? { path: best.real, name: path.basename(best.real) } : null;
}
