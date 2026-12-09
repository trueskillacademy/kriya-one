import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite, now } from './store.ts';
import type { Pack } from './coachworker.ts';

// Meeting Coach (MC1): context packs, Settings → Meeting Coach → Context packs. A pack is a name, the techniques the
// therapist is practising (one per line) and documents (PDF, Markdown or text) to ground the nudges on. Kept on the
// instance in <coach dir>/packs/<id>/: pack.json, each document as uploaded and its text (a PDF's extracted with
// pdftotext, poppler-utils, in the image). The coach's worker gets the text (coachworker.ts coachBrief).

export class PackError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const DOC_MAX_BYTES = Number(process.env.KRIYA_COACH_DOC_MAX ?? 10 * 1024 * 1024);
export const DOC_TEXT_MAX = 400_000; // characters of text kept per document
export const DOCS_PER_PACK = 20;
export const PACKS_MAX = 50;
export const TECHNIQUES_MAX = 40;
const TYPES: Record<string, 'pdf' | 'md' | 'txt'> = { '.pdf': 'pdf', '.md': 'md', '.markdown': 'md', '.txt': 'txt' };

export interface PackDoc {
  id: string;
  name: string;
  type: 'pdf' | 'md' | 'txt';
  size: number;
  chars: number;
  addedAt: string;
}
export interface PackFile {
  id: string;
  name: string;
  techniques: string[];
  docs: PackDoc[];
  createdAt: string;
  updatedAt: string;
}

let root = '';
/** The packs' folder (<coach dir>/packs). */
export const setRoot = (dir: string) => void (root = dir);
const need = () => {
  if (!root) throw new Error('coachpacks: setRoot() first');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  return root;
};
const ID = /^p[a-f0-9]{8}$/;
const DOC_ID = /^d[a-f0-9]{8}$/;
const dirOf = (id: string) => {
  if (!ID.test(id)) throw new PackError('no such context pack', 404);
  return path.join(need(), id);
};

function read(id: string): PackFile {
  try {
    return JSON.parse(fs.readFileSync(path.join(dirOf(id), 'pack.json'), 'utf8')) as PackFile;
  } catch (e) {
    if (e instanceof PackError) throw e;
    throw new PackError('no such context pack', 404);
  }
}
const write = (p: PackFile) => atomicWrite(path.join(dirOf(p.id), 'pack.json'), JSON.stringify(p, null, 2), 0o600);

export const exists = (id: string) => ID.test(id) && fs.existsSync(path.join(need(), id, 'pack.json'));

export function list(): PackFile[] {
  const out: PackFile[] = [];
  for (const id of fs.readdirSync(need()).filter((x) => ID.test(x)).sort()) {
    try {
      out.push(read(id));
    } catch {}
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

const byName = (a: PackFile, b: PackFile) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/**
 * GET /api/coach/packs (the paired Mac's list, 0.4.17-dev.3): only ids, names and counts, sorted by name. Never the
 * techniques' text, the documents' names or their contents.
 */
export function summaries() {
  return list().sort(byName).map((p) => ({ id: p.id, name: p.name, techniques: p.techniques.length, documents: p.docs.length, updatedAt: p.updatedAt }));
}

/**
 * session.start's packId: the pack's id, or else its name (trimmed, any case) when exactly one pack has it (the Mac's
 * box is free text, and the founder typed the name). Throws PackError 404 naming the packs there are, or 409 when the
 * name is not unique.
 */
export function resolve(ref: string): string {
  const typed = ref.trim();
  if (exists(typed)) return typed;
  const all = list().sort(byName);
  const key = typed.toLowerCase();
  const same = all.filter((p) => p.name.trim().toLowerCase() === key);
  const shown = JSON.stringify(typed.slice(0, 80));
  if (same.length === 1) return same[0]!.id;
  if (same.length > 1) throw new PackError(`${same.length} context packs are named ${shown}: use the id of the one you mean (${same.map((p) => p.id).join(', ')}; Settings → Meeting Coach → Context packs shows each id)`, 409);
  if (!all.length) throw new PackError(`no such context pack ${shown}: there are no context packs yet (make one in Settings → Meeting Coach → Context packs)`, 404);
  const names = all.slice(0, 20).map((p) => JSON.stringify(p.name)).join(', ') + (all.length > 20 ? `, and ${all.length - 20} more` : '');
  throw new PackError(`no such context pack ${shown}. The context packs here: ${names} (Settings → Meeting Coach → Context packs)`, 404);
}

function clean(b: { name?: unknown; techniques?: unknown }, old?: PackFile) {
  const name = b.name === undefined && old ? old.name : String(b.name ?? '').trim().slice(0, 80);
  if (!name) throw new PackError('give the context pack a name');
  let techniques = old?.techniques ?? [];
  if (b.techniques !== undefined) {
    const raw = Array.isArray(b.techniques) ? b.techniques.map(String) : String(b.techniques).split(/\r?\n/);
    techniques = [...new Set(raw.map((t) => t.replace(/^[-*•]\s*/, '').trim().slice(0, 120)).filter(Boolean))];
    if (techniques.length > TECHNIQUES_MAX) throw new PackError(`at most ${TECHNIQUES_MAX} techniques in a pack`);
  }
  return { name, techniques };
}

export function create(b: { name?: unknown; techniques?: unknown }): PackFile {
  if (list().length >= PACKS_MAX) throw new PackError(`at most ${PACKS_MAX} context packs`);
  const c = clean(b);
  const p: PackFile = { id: 'p' + crypto.randomBytes(4).toString('hex'), ...c, docs: [], createdAt: now(), updatedAt: now() };
  fs.mkdirSync(dirOf(p.id), { recursive: true, mode: 0o700 });
  write(p);
  return p;
}

export function update(id: string, b: { name?: unknown; techniques?: unknown }): PackFile {
  const p = read(id);
  Object.assign(p, clean(b, p), { updatedAt: now() });
  write(p);
  return p;
}

export function remove(id: string) {
  read(id);
  fs.rmSync(dirOf(id), { recursive: true, force: true });
  return { ok: true };
}

function pdfText(file: string): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile('pdftotext', ['-q', '-enc', 'UTF-8', '-layout', file, '-'], { maxBuffer: 32 * 1024 * 1024, timeout: 60_000 }, (err, out) => {
      if (err) return reject(new PackError((err as NodeJS.ErrnoException).code === 'ENOENT' ? 'PDF text can’t be read here (pdftotext is missing)' : 'the PDF’s text could not be read (is it a scan?)'));
      resolve(out);
    }),
  );
}

/** A document added to a pack: its bytes kept, its text extracted. */
export async function addDoc(id: string, filename: string, data: Buffer): Promise<PackDoc> {
  const p = read(id);
  const name = path.basename(String(filename || 'document')).replace(/[^\w .()+-]/g, '_').slice(0, 120) || 'document';
  const type = TYPES[path.extname(name).toLowerCase()];
  if (!type) throw new PackError('a document is a PDF, Markdown (.md) or text (.txt) file');
  if (data.length > DOC_MAX_BYTES) throw new PackError(`a document is ${Math.round(DOC_MAX_BYTES / 1024 / 1024)} MB at most`, 413);
  if (!data.length) throw new PackError('the document is empty');
  if (p.docs.length >= DOCS_PER_PACK) throw new PackError(`at most ${DOCS_PER_PACK} documents in a pack`);
  const doc: PackDoc = { id: 'd' + crypto.randomBytes(4).toString('hex'), name, type, size: data.length, chars: 0, addedAt: now() };
  const dir = dirOf(id);
  const orig = path.join(dir, `${doc.id}.${type}`);
  fs.writeFileSync(orig, data, { mode: 0o600 });
  let text: string;
  try {
    if (type === 'pdf') {
      if (data.subarray(0, 5).toString('latin1') !== '%PDF-') throw new PackError('that is not a PDF file');
      text = await pdfText(orig);
    } else {
      text = data.toString('utf8');
      if (text.includes('\u0000')) throw new PackError('that is not a text file');
    }
  } catch (e) {
    fs.rmSync(orig, { force: true });
    throw e;
  }
  text = text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, DOC_TEXT_MAX);
  if (!text) {
    fs.rmSync(orig, { force: true });
    throw new PackError(type === 'pdf' ? 'no text in that PDF (a scan needs OCR first)' : 'the document has no text');
  }
  doc.chars = text.length;
  fs.writeFileSync(path.join(dir, `${doc.id}.txt.extracted`), text, { mode: 0o600 });
  const fresh = read(id);
  fresh.docs.push(doc);
  fresh.updatedAt = now();
  write(fresh);
  return doc;
}

export function removeDoc(id: string, docId: string) {
  const p = read(id);
  if (!DOC_ID.test(docId) || !p.docs.some((d) => d.id === docId)) throw new PackError('no such document', 404);
  for (const f of fs.readdirSync(dirOf(id))) if (f.startsWith(docId + '.')) fs.rmSync(path.join(dirOf(id), f), { force: true });
  p.docs = p.docs.filter((d) => d.id !== docId);
  p.updatedAt = now();
  write(p);
  return p;
}

/** A pack as the coach's worker gets it: the techniques and each document's text. */
export function packFor(id: string): Pack {
  const p = read(id);
  const docs = p.docs.map((d) => {
    let text = '';
    try {
      text = fs.readFileSync(path.join(dirOf(id), `${d.id}.txt.extracted`), 'utf8');
    } catch {}
    return { name: d.name, text };
  });
  return { name: p.name, techniques: p.techniques, docs: docs.filter((d) => d.text) };
}
