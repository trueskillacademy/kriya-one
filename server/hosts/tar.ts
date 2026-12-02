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
    if (!st) fs.mkdirSync(cur, { mode: 0o755 });
    else if (!st.isDirectory()) throw new Error(`${rel}: ${path.relative(dest, cur)} is not a folder`);
  }
}

export type UnpackResult = { files: number; dirs: number; bytes: number; skipped: string[] };

/**
 * Unpack a tar stream into `dest` (made if missing). Files replace what is there (never through a symlink: a symlink in
 * the way is an error for that entry), nothing is deleted. Throws 413 past the limits, 400 on a broken archive.
 */
export async function unpack(src: AsyncIterable<Buffer | Uint8Array | string>, dest: string, limits: Limits): Promise<UnpackResult> {
  fs.mkdirSync(dest, { recursive: true });
  const out: UnpackResult = { files: 0, dirs: 0, bytes: 0, skipped: [] };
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
    try {
      if (parent !== '.') mkdirsNoLinks(dest, parent);
      let st: fs.Stats | null = null;
      try {
        st = fs.lstatSync(target);
      } catch {}
      if (st && !st.isFile()) throw new Error(st.isSymbolicLink() ? 'a symlink is in the way' : 'a folder is in the way');
      tmp = path.join(path.dirname(target), `.${path.basename(target)}.kriya-${process.pid}-${Date.now()}.tmp`);
      fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, (mode & 0o777) | 0o600);
    } catch (e) {
      out.skipped.push(`${rel} (${(e as Error).message})`);
      await body(size, null);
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
