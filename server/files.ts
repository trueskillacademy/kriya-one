import fs from 'node:fs';
import type http from 'node:http';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { config, paths } from './config.ts';
import { newId, store } from './store.ts';

// Files the UI may read (/files, attachments) and uploads (the panel's /api/upload, a device's /api/voice/upload).

// Where Kriya's own folders really are, when a link leads to them (macOS: /var is /private/var). Looked up once: a folder
// swapped for a link later on opens nothing. Not for the workers' folders below: they could put a link there themselves.
const realRoots = new Map<string, string>();
function realRoot(r: string): string {
  const abs = path.resolve(r);
  try {
    if (!realRoots.has(abs)) realRoots.set(abs, fs.realpathSync(abs));
  } catch {
    /* not there (yet) */
  }
  return realRoots.get(abs) ?? abs;
}

function fileRoots() {
  const own = [paths.home, paths.repoTools, ...config.fileRoots];
  const roots = [...own, ...own.map(realRoot)];
  for (const w of store.state.workers) roots.push(w.folder, ...w.extraDirs);
  return roots.map((r) => path.resolve(r));
}

// The server's own secrets, never a file the UI reads (red team 0.4.11): state/ (state.json holds every session's
// bearer token, file-links.key, the devices' tokens), Kriya One's .one/ (the password hash, the cookie key, the
// vault) and credentials folders. UPA_HOME is a file root, so /files (a canvas page's token included) read them.
const CRED_DIRS = new Set(['.ssh', '.gnupg', '.aws', '.docker', '.kube', '.password-store']);
export function secretFile(p: string): boolean {
  const dirs = [path.resolve(paths.state), path.join(path.resolve(paths.home), '.one')];
  for (const d of [...dirs]) {
    try {
      dirs.push(fs.realpathSync(d));
    } catch {
      /* not there (yet) */
    }
  }
  if (dirs.some((d) => p === d || p.startsWith(d + path.sep))) return true;
  return p.split(path.sep).some((part) => CRED_DIRS.has(part));
}

export function allowedFile(p: string) {
  const abs = path.resolve(p);
  let real = abs;
  try {
    real = fs.realpathSync(abs);
  } catch {
    /* missing: sendFile 404s */
  }
  if (secretFile(abs) || secretFile(real)) return null;
  return fileRoots().some((r) => real === r || real.startsWith(r + path.sep)) ? abs : null;
}

export class UploadError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * Store an upload as uploads/<id>, id = `u…-<sanitised name>`. `raw`: the URI-encoded x-filename header. `data`: the
 * bytes, or the request itself, streamed to the file (0.4.14: never the whole body in memory; over `limit` bytes is
 * refused from its Content-Length before it is read, or as soon as it gets there, and the partial file removed).
 */
export async function saveUpload(raw: string, data: Buffer | http.IncomingMessage, limit = 200 * 1024 * 1024) {
  let name = raw;
  try {
    name = decodeURIComponent(raw);
  } catch {
    /* not encoded */
  }
  name = path.basename(name).replace(/[^\w.() -]/g, '_') || 'file';
  await fs.promises.mkdir(paths.uploads, { recursive: true });
  const id = `${newId('u')}-${name}`;
  const file = path.join(paths.uploads, id);
  if (Buffer.isBuffer(data)) {
    if (data.length > limit) throw new UploadError('request too large', 413);
    await fs.promises.writeFile(file, data);
    return { id, path: file, name, size: data.length };
  }
  const said = Number(data.headers['content-length']);
  if (Number.isFinite(said) && said > limit) {
    data.resume();
    throw new UploadError('request too large', 413);
  }
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      cb(size > limit ? new UploadError('request too large', 413) : null, chunk);
    },
  });
  try {
    await pipeline(data, count, fs.createWriteStream(file, { flags: 'wx' }));
  } catch (e) {
    await fs.promises.rm(file, { force: true });
    if (e instanceof UploadError) throw e;
    throw new UploadError(`the upload stopped: ${(e as Error).message}`, 400);
  }
  return { id, path: file, name, size };
}

export type Attachment = { path: string; name: string };
export const MAX_ATTACHMENTS = 20;

/**
 * Attachments a client names: `{id}` (an upload's id: a plain name in uploads/) or `{path}` (a file the UI may read).
 * Unknown ones are left out and counted in `dropped`.
 */
export function resolveAttachments(list: unknown): { attachments: Attachment[]; dropped: number } {
  const attachments: Attachment[] = [];
  let dropped = 0;
  for (const a of Array.isArray(list) ? list : []) {
    let file: string | null = null;
    if (typeof a?.id === 'string' && /^[\w.() -]+$/.test(a.id) && !a.id.includes('..')) {
      const f = path.join(paths.uploads, a.id);
      if (fs.statSync(f, { throwIfNoEntry: false })?.isFile()) file = f;
    } else if (typeof a?.path === 'string' && a.path) {
      const f = allowedFile(a.path);
      if (f && fs.statSync(f, { throwIfNoEntry: false })?.isFile()) file = f;
    }
    if (!file || attachments.length >= MAX_ATTACHMENTS) {
      dropped++;
      continue;
    }
    if (attachments.some((x) => x.path === file)) continue;
    const name = typeof a.name === 'string' && a.name.trim() ? a.name.trim().slice(0, 200) : path.basename(file);
    attachments.push({ path: file, name });
  }
  return { attachments, dropped };
}

/** The inbox text of a message with attachments, as /api/chat queues it. */
export const withFiles = (text: string, attachments: Attachment[]) => text + (attachments.length ? `\n\nAttached files:\n${attachments.map((a) => `- ${a.path}`).join('\n')}` : '');
