import fs from 'node:fs';
import path from 'node:path';
import { HostError } from './registry.ts';

// A small tar (POSIX ustar + PAX long names) for copying a host job's folder to a joined machine and back (hostlink.ts).
// Only folders and regular files travel: symlinks, hard links and devices are skipped both ways, so a folder can't point
// outside itself. Unpacking refuses absolute paths, `..`, and writing through a symlink already in the destination.

const BLOCK = 512;
const ZERO = Buffer.alloc(BLOCK);

export type Entry = { rel: string; dir: boolean; size: number; mode: number; mtime: number; abs: string };
export type Limits = { maxBytes: number; maxFiles?: number };

/** Folders and regular files under `dir` (not following symlinks), parents first. Throws 413 past the limits. */
export function walk(dir: string, limits: Limits): { entries: Entry[]; bytes: number; skipped: number } {
  const entries: Entry[] = [];
  let bytes = 0;
  let skipped = 0;
  const maxFiles = limits.maxFiles ?? 100_000;
  const visit = (abs: string, rel: string) => {
    for (const d of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const a = path.join(abs, d.name);
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (!d.isDirectory() && !d.isFile()) {
        skipped++;
        continue;
      }
      const st = fs.lstatSync(a);
      if (entries.length >= maxFiles) throw new HostError(`more than ${maxFiles} files in ${dir}`, 413);
      if (d.isDirectory()) {
        entries.push({ rel: r, dir: true, size: 0, mode: st.mode & 0o777, mtime: st.mtimeMs, abs: a });
        visit(a, r);
      } else {
        bytes += st.size;
        if (bytes > limits.maxBytes) throw new HostError(`${dir} is larger than ${Math.round(limits.maxBytes / 2 ** 20)} MB`, 413);
        entries.push({ rel: r, dir: false, size: st.size, mode: st.mode & 0o777, mtime: st.mtimeMs, abs: a });
      }
    }
  };
  visit(dir, '');
  return { entries, bytes, skipped };
}

function octal(buf: Buffer, off: number, len: number, n: number) {
  buf.write(n.toString(8).padStart(len - 1, '0') + '\0', off, len, 'ascii');
}

function header(name: string, type: string, size: number, mode: number, mtime: number) {
  const h = Buffer.alloc(BLOCK);
  h.write(name, 0, 100, 'utf8');
  octal(h, 100, 8, mode);
  octal(h, 108, 8, 0);
  octal(h, 116, 8, 0);
  octal(h, 124, 12, size);
  octal(h, 136, 12, Math.floor(mtime / 1000));
  h.write('        ', 148, 8, 'ascii');
  h.write(type, 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return h;
}

const pad = (n: number) => (n % BLOCK ? Buffer.alloc(BLOCK - (n % BLOCK)) : Buffer.alloc(0));

/** A PAX record "<len> path=<p>\n", where len counts itself. */
function paxRecord(key: string, value: string) {
  const body = ` ${key}=${value}\n`;
  const n = Buffer.byteLength(body);
  let len = n + 1;
  while (len !== n + String(len).length) len = n + String(len).length;
  return `${len}${body}`;
}

/** The tar of `entries` as a stream of buffers (for Readable.from). */
export async function* pack(entries: Entry[]): AsyncGenerator<Buffer> {
  for (const e of entries) {
    const name = e.dir ? `${e.rel}/` : e.rel;
    if (Buffer.byteLength(name) > 99) {
      const pax = Buffer.from(paxRecord('path', name));
      yield header('././@PaxHeader', 'x', pax.length, 0o644, e.mtime);
      yield Buffer.concat([pax, pad(pax.length)]);
    }
    const short = Buffer.from(name).subarray(0, 99).toString('utf8');
    if (e.dir) {
      yield header(short, '5', 0, e.mode || 0o755, e.mtime);
      continue;
    }
    yield header(short, '0', e.size, e.mode || 0o644, e.mtime);
    let sent = 0;
    // The size in the header is what was walked: a file that grew is cut, one that shrank is padded.
    const fd = fs.openSync(e.abs, 'r');
    try {
      const chunk = Buffer.alloc(256 * 1024);
      while (sent < e.size) {
        const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, e.size - sent), null);
        if (n <= 0) break;
        sent += n;
        yield Buffer.from(chunk.subarray(0, n));
      }
    } finally {
      fs.closeSync(fd);
    }
    if (sent < e.size) yield Buffer.alloc(e.size - sent);
    yield pad(e.size);
  }
  yield ZERO;
  yield ZERO;
}

/** A path from an archive, made safe: relative, no `..`, no NUL; null when it must be refused. */
export function safeRel(raw: string): string | null {
  if (raw.includes('\0')) return null;
  const p = raw.replace(/\\/g, '/').replace(/^\.\/+/, '');
  if (!p || p.startsWith('/') || /^[a-z]:/i.test(p)) return null;
  const parts = p.split('/').filter((s) => s && s !== '.');
  if (!parts.length || parts.some((s) => s === '..')) return null;
  return parts.join('/');
}

/** Every folder from `dest` down to `abs`'s parent exists as a real folder (made if missing), never a symlink. */
function mkdirsNoLinks(dest: string, rel: string) {
  let cur = dest;
  for (const part of rel.split('/')) {
    cur = path.join(cur, part);
    let st: fs.Stats | null = null;
    try {
      st = fs.lstatSync(cur);
    } catch {}
    // Group-writable (as the umask allows): in the shared folder the master, another uid of the same group, works in
    // what was copied back (R17).
    if (!st) fs.mkdirSync(cur, { mode: 0o775 });
    else if (!st.isDirectory()) throw new Error(`${rel}: ${path.relative(dest, cur)} is not a folder`);
  }
}

/**
 * `unchanged`: files already there with the same bytes, not written (R17). `skipped`: one line per entry not written,
 * "<rel> (<why>)", a file that couldn't be written included (its folder not writable by this uid, …).
 */
export type UnpackResult = { files: number; dirs: number; bytes: number; unchanged: number; skipped: string[] };

/** A folder this process can't create files in, said plainly: who owns it and its mode (R17). */
function notWritable(dest: string, dir: string, e: NodeJS.ErrnoException) {
  const rel = path.relative(dest, dir).split(path.sep).join('/');
  let who = '';
  try {
    const st = fs.statSync(dir);
    who = `, owned by uid ${st.uid} mode ${(st.mode & 0o7777).toString(8).padStart(4, '0')}; Kriya writes as uid ${process.getuid?.() ?? '?'}`;
  } catch {}
  return `${e.code ?? 'error'}: ${rel ? `${rel}/` : 'the folder'} is not writable${who}`;
}

const NO_WRITE = new Set(['EACCES', 'EPERM', 'EROFS']);
/** The most of a changed file kept in memory to write it in place when its folder can't take a temp file (R17). */
const IN_PLACE_MAX = 64 * 2 ** 20;

/**
 * R17: make the folders of a job folder writable for the copy-back, when the job is prepared and before the copy-back.
 * A folder this uid owns gets u+rwx,g+rwx; the others (the master's: another uid, the same group in the agent's
 * container) go to `asOwner` (a chmod g+rwx as the session user), which says whether it worked. `fixed`/`left`: the
 * folders (relative) opened up / still not writable. Symlinks are not followed. (`uid`: this process's; tests pass another.)
 */
export function openUp(dir: string, asOwner?: (dirs: string[]) => boolean, uid = process.getuid?.()): { fixed: string[]; left: string[] } {
  const fixed: string[] = [];
  const theirs: string[] = [];
  const rel = (d: string) => path.relative(dir, d).split(path.sep).join('/');
  const visit = (d: string) => {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(d);
    } catch {
      return;
    }
    if (!st.isDirectory()) return;
    let ok = true;
    try {
      fs.accessSync(d, fs.constants.W_OK | fs.constants.X_OK);
    } catch {
      ok = false;
    }
    if (!ok && st.uid === uid) {
      try {
        fs.chmodSync(d, (st.mode & 0o7777) | 0o770);
        ok = true;
        if (d !== dir) fixed.push(rel(d));
      } catch {}
    }
    if (!ok) theirs.push(d);
    let names: fs.Dirent[] = [];
    try {
      names = fs.readdirSync(d, { withFileTypes: true });
    } catch {}
    for (const n of names) if (n.isDirectory()) visit(path.join(d, n.name));
  };
  visit(dir);
  if (theirs.length && asOwner?.(theirs)) {
    for (const d of theirs.splice(0)) {
      try {
        fs.accessSync(d, fs.constants.W_OK | fs.constants.X_OK);
        if (d !== dir) fixed.push(rel(d));
      } catch {
        theirs.push(d);
      }
    }
  }
  return { fixed, left: theirs.map((d) => rel(d) || '.') };
}

/** The bytes of `f` at `pos` equal `b` (an unreadable file: not equal). */
function sameAt(fd: number | null, pos: number, b: Buffer) {
  if (fd === null) return false;
  const have = Buffer.alloc(b.length);
  let n = 0;
  while (n < b.length) {
    const r = fs.readSync(fd, have, n, b.length - n, pos + n);
    if (r <= 0) return false;
    n += r;
  }
  return have.equals(b);
}

/**
 * Unpack a tar stream into `dest` (made if missing). Files replace what is there (never through a symlink: a symlink in
 * the way is an error for that entry), nothing is deleted. Throws 413 past the limits, 400 on a broken archive.
 */
export async function unpack(src: AsyncIterable<Buffer | Uint8Array | string>, dest: string, limits: Limits): Promise<UnpackResult> {
  fs.mkdirSync(dest, { recursive: true });
  const out: UnpackResult = { files: 0, dirs: 0, bytes: 0, unchanged: 0, skipped: [] };
  const maxFiles = limits.maxFiles ?? 100_000;
  let buf = Buffer.alloc(0);
  const it = src[Symbol.asyncIterator]();
  let ended = false;
  async function need(n: number) {
    while (buf.length < n && !ended) {
      const r = await it.next();
      if (r.done) ended = true;
      else buf = buf.length ? Buffer.concat([buf, Buffer.from(r.value as Buffer)]) : Buffer.from(r.value as Buffer);
    }
    return buf.length >= n;
  }
  function take(n: number) {
    const b = buf.subarray(0, n);
    buf = buf.subarray(n);
    return b;
  }
  /** Stream `size` bytes (plus padding) to `sink` (null: skip them). */
  async function body(size: number, sink: ((b: Buffer) => void) | null) {
    let left = size;
    while (left > 0) {
      if (!(await need(1))) throw new HostError('the archive ends in the middle of a file', 400);
      const b = take(Math.min(left, buf.length));
      sink?.(Buffer.from(b));
      left -= b.length;
    }
    const p = size % BLOCK ? BLOCK - (size % BLOCK) : 0;
    if (p && !(await need(p))) throw new HostError('the archive ends in the middle of a file', 400);
    take(p);
  }
  const str = (h: Buffer, off: number, len: number) => {
    const s = h.subarray(off, off + len);
    const z = s.indexOf(0);
    return (z < 0 ? s : s.subarray(0, z)).toString('utf8');
  };
  const num = (h: Buffer, off: number, len: number) => {
    // Base-256 for big numbers (GNU): the high bit of the first byte.
    if (h[off]! & 0x80) {
      let n = 0;
      for (let i = off + 1; i < off + len; i++) n = n * 256 + h[i]!;
      return n;
    }
    return parseInt(str(h, off, len).trim() || '0', 8) || 0;
  };
  let longName: string | null = null;
  while (true) {
    if (!(await need(BLOCK))) break; // no end blocks: accept what came
    const h = take(BLOCK);
    if (h.equals(ZERO)) break;
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i]!;
    if (sum !== num(h, 148, 8)) throw new HostError('not a tar archive (bad header checksum)', 400);
    const type = String.fromCharCode(h[156]! || 48);
    const size = num(h, 124, 12);
    const mode = num(h, 100, 8);
    const mtime = num(h, 136, 12);
    const prefix = str(h, 345, 155);
    let name = longName ?? (prefix ? `${prefix}/${str(h, 0, 100)}` : str(h, 0, 100));
    longName = null;
    if (type === 'x' || type === 'L') {
      if (size > 1024 * 1024) throw new HostError('a tar extended header is too large', 400);
      const parts: Buffer[] = [];
      await body(size, (b) => parts.push(b));
      const text = Buffer.concat(parts).toString('utf8');
      if (type === 'L') longName = text.replace(/\0.*$/s, '');
      else {
        for (const m of text.matchAll(/(\d+) ([^=]+)=([^\n]*)\n/g)) if (m[2] === 'path') longName = m[3]!;
      }
      continue;
    }
    if (type === 'g') {
      await body(size, null);
      continue;
    }
    const rel = safeRel(name);
    if (!rel) {
      out.skipped.push(`${name} (unsafe path)`);
      await body(type === '0' || type === '7' ? size : 0, null);
      continue;
    }
    if (type === '5') {
      try {
        mkdirsNoLinks(dest, rel);
        out.dirs++;
      } catch (e) {
        out.skipped.push(`${rel}/ (${(e as Error).message})`);
      }
      await body(0, null);
      continue;
    }
    if (type !== '0' && type !== '7') {
      out.skipped.push(`${rel} (${type === '2' ? 'symlink' : type === '1' ? 'hard link' : `type ${type}`})`);
      await body(type === '1' || type === '2' ? 0 : size, null);
      continue;
    }
    if (out.files + 1 > maxFiles) throw new HostError(`more than ${maxFiles} files`, 413);
    if (out.bytes + size > limits.maxBytes) throw new HostError(`the files are larger than ${Math.round(limits.maxBytes / 2 ** 20)} MB`, 413);
    const parent = path.posix.dirname(rel);
    const target = path.join(dest, rel);
    let fd: number | null = null;
    let tmp = '';
    let st: fs.Stats | null = null;
    try {
      if (parent !== '.') mkdirsNoLinks(dest, parent);
      try {
        st = fs.lstatSync(target);
      } catch {}
      if (st && !st.isFile()) throw new Error(st.isSymbolicLink() ? 'a symlink is in the way' : 'a folder is in the way');
    } catch (e) {
      out.skipped.push(`${rel} (${(e as Error).message})`);
      await body(size, null);
      continue;
    }
    // R17: a file the master already has (same size and mtime, to the second the archive keeps) is not written again,
    // so a folder the master made (another uid: no temp file can go there) doesn't fail for files that didn't change.
    if (st && st.size === size && Math.floor(st.mtimeMs / 1000) === mtime) {
      out.unchanged++;
      await body(size, null);
      continue;
    }
    try {
      tmp = path.join(path.dirname(target), `.${path.basename(target)}.kriya-${process.pid}-${Date.now()}.tmp`);
      fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, (mode & 0o777) | 0o600);
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (!NO_WRITE.has(err.code ?? '')) {
        out.skipped.push(`${rel} (${err.message})`);
        await body(size, null);
        continue;
      }
      // No temp file in this folder. The same bytes (another mtime): unchanged. Else written in place when the file
      // itself is writable (kept in memory up to IN_PLACE_MAX); else said, per file, with the folder's owner and mode.
      let rfd: number | null = null;
      try {
        if (st && st.size === size) rfd = fs.openSync(target, 'r');
      } catch {}
      let same = rfd !== null;
      let pos = 0;
      const keep: Buffer[] | null = size <= IN_PLACE_MAX ? [] : null;
      try {
        await body(size, (b) => {
          if (same) same = sameAt(rfd, pos, b);
          pos += b.length;
          keep?.push(b);
        });
      } finally {
        if (rfd !== null) fs.closeSync(rfd);
      }
      if (same) {
        out.unchanged++;
        continue;
      }
      let why = notWritable(dest, path.dirname(target), err);
      if (st && keep) {
        try {
          fs.writeFileSync(target, Buffer.concat(keep));
          try {
            fs.utimesSync(target, mtime, mtime);
          } catch {}
          out.files++;
          out.bytes += size;
          continue;
        } catch (e2) {
          why += `; the file itself: ${(e2 as NodeJS.ErrnoException).code ?? (e2 as Error).message}`;
        }
      } else if (!st) why += '; a new file';
      else why += `; larger than ${IN_PLACE_MAX / 2 ** 20} MB to write in place`;
      out.skipped.push(`${rel} (${why})`);
      continue;
    }
    const f = fd;
    try {
      await body(size, (b) => fs.writeSync(f, b));
    } finally {
      fs.closeSync(f);
    }
    fs.renameSync(tmp, target);
    try {
      fs.utimesSync(target, mtime, mtime);
    } catch {}
    out.files++;
    out.bytes += size;
  }
  return out;
}
