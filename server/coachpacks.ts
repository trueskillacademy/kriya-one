import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite, now } from './store.ts';
import type { Pack } from './coachworker.ts';

// Meeting Coach: context packs. MC2 (0.4.17-dev.4): a pack is ONE Markdown document with a name (the TEMPLATE below:
// meeting type, my role and company, who I'm meeting, goals, talking points and techniques, things to avoid,
// background), plus optional attached documents. The assistant writes it with the user in the chat and saves it on
// their "freeze" (the coach_pack_* verbs, coachverbs.ts; the meeting-coach-pack skill); Settings → Meeting Coach →
// Context packs only lists, shows and deletes them. A save of an existing pack is a new version (the older Markdown
// is kept in versions/). Packs made with the 0.4.17-dev.3 Settings form (a name, techniques, documents) are rendered
// into the Markdown form once (migrateAll). Kept on the instance in <coach dir>/packs/<id>/: pack.json (with the
// Markdown), versions/v<N>.md, each document as given and its text (a PDF's extracted with pdftotext). The coach's
// worker gets the Markdown and the documents' text (coachworker.ts coachBrief). The Mac's list (summaries) keeps its
// 0.4.17-dev.3 shape: the technique count is the bullets under "Talking points and techniques".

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
export const MARKDOWN_MAX = 30_000; // characters of a pack's Markdown
export const VERSIONS_KEPT = 20;
const DOC_TEXT_CAP_INPUT = DOC_TEXT_MAX;

/** The context pack's Markdown template (the meeting-coach-pack skill has it word for word; the test checks). */
export const TEMPLATE = `# <Pack name, e.g. "Acme renewal pitch">

**Meeting type:** <sales pitch, client meeting, interview, negotiation, therapy session, team meeting, …>

## My role and company
<who I am in this meeting, my company or practice, what we offer>

## Who I'm meeting
<who they are, their role and organisation, what they care about; names as tags such as [Person A] are fine>

## Goals for this meeting
- <the outcome I want>

## Talking points and techniques
- <a point to make, a question to ask, or a technique to use (e.g. SPIN questions, anchoring, reflective listening)>

## Things to avoid
- <topics, phrasings or commitments to stay away from>

## Background
<anything else worth knowing; attached documents are listed here>
`;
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
  /** MC2: the pack itself. Missing only in a pack from before 0.4.17-dev.4 (migrateAll renders it). */
  markdown?: string;
  /** 1 for a new pack; +1 for each save. */
  version?: number;
  /** Derived from the Markdown (the bullets under "Talking points and techniques"): the Mac's count. */
  techniques: string[];
  docs: PackDoc[];
  createdAt: string;
  updatedAt: string;
}

let root = '';
/** The packs' folder (<coach dir>/packs). */
export const setRoot = (dir: string) => void (root = dir);
/** The packs' folder, made if needed (coachverbs.ts keeps its pending deletes there). */
export const rootDir = () => need();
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
  let p: PackFile;
  try {
    p = JSON.parse(fs.readFileSync(path.join(dirOf(id), 'pack.json'), 'utf8')) as PackFile;
  } catch (e) {
    if (e instanceof PackError) throw e;
    throw new PackError('no such context pack', 404);
  }
  if (!Array.isArray(p.techniques)) p.techniques = [];
  if (!Array.isArray(p.docs)) p.docs = [];
  if (typeof p.markdown !== 'string' || !p.markdown.trim()) p.markdown = renderLegacy(p);
  if (!Number.isInteger(p.version) || p.version! < 1) p.version = 1;
  return p;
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

// ---------------------------------------------------------------- the Markdown form

const HEAD = (s: string) => s.trim().toLowerCase().replace(/[’']/g, "'");
/** The `## ` sections of a pack's Markdown: [heading, body] in order (the part before the first is heading ''). */
function sections(md: string): [string, string][] {
  const out: [string, string][] = [['', '']];
  for (const line of md.replace(/\r\n/g, '\n').split('\n')) {
    const m = line.match(/^##\s+(.+?)\s*#*\s*$/);
    if (m) out.push([m[1]!, '']);
    else out[out.length - 1]![1] += line + '\n';
  }
  return out;
}
const isTechniques = (h: string) => /talking points|techniques/i.test(h);
const bullets = (body: string) => body.split('\n').map((l) => l.match(/^\s*(?:[-*•+]|\d+[.)])\s+(.+)$/)?.[1]?.trim() ?? '').filter((l) => l && !/^<.*>$/.test(l));

/** What the Markdown says: its meeting type (the "**Meeting type:**" line) and the talking points / techniques. */
export function parseMarkdown(md: string): { meetingType: string | null; techniques: string[] } {
  const t = md.match(/^\s*(?:\*\*|__)?Meeting type:?(?:\*\*|__)?:?\s*(.+)$/im)?.[1]?.trim().replace(/^[*_]+|[*_]+$/g, '').trim() ?? '';
  const techniques = [...new Set(sections(md).filter(([h]) => isTechniques(h)).flatMap(([, b]) => bullets(b)).map((x) => x.slice(0, 200)))].slice(0, 200);
  return { meetingType: t && !/^<.*>$/.test(t) ? t.slice(0, 80) : null, techniques };
}

/** A pack from before MC2 (the Settings form: a name, techniques, documents) in the Markdown form. */
function renderLegacy(p: Pick<PackFile, 'name' | 'techniques' | 'docs'>): string {
  const parts = [`# ${p.name}`, ''];
  if (p.techniques.length) parts.push('## Talking points and techniques', ...p.techniques.map((t) => `- ${t}`), '');
  if (p.docs.length) parts.push('## Background', ...p.docs.map((d) => `- ${d.name} (attached)`), '');
  return parts.join('\n');
}

/** The "Talking points and techniques" section set to these bullets (the 0.4.17-dev.3 Settings route's techniques). */
function withTechniques(md: string, techniques: string[]): string {
  const list = techniques.map((t) => `- ${t}`).join('\n') + '\n\n';
  const secs = sections(md);
  const i = secs.findIndex(([h]) => isTechniques(h));
  if (i < 0) secs.push(['Talking points and techniques', list]);
  else secs[i]![1] = '\n' + list;
  return secs.map(([h, b], k) => (k === 0 ? b : `## ${h}\n${b.startsWith('\n') ? b.slice(1) : b}`)).join('').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** Packs from before 0.4.17-dev.4 get their Markdown written once (coach.ts init). Their updatedAt stays. */
export function migrateAll(): number {
  let n = 0;
  for (const id of fs.readdirSync(need()).filter((x) => ID.test(x))) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dirOf(id), 'pack.json'), 'utf8')) as PackFile;
      if (typeof raw.markdown === 'string' && raw.markdown.trim() && Number.isInteger(raw.version)) continue;
      write(read(id));
      n++;
    } catch {}
  }
  return n;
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

/** The 0.4.17-dev.3 Settings route (kept for scripts; Settings no longer edits): a name and techniques, in the Markdown form. */
export function create(b: { name?: unknown; techniques?: unknown }): PackFile {
  if (list().length >= PACKS_MAX) throw new PackError(`at most ${PACKS_MAX} context packs`);
  const c = clean(b);
  const p: PackFile = { id: 'p' + crypto.randomBytes(4).toString('hex'), ...c, docs: [], createdAt: now(), updatedAt: now(), version: 1 };
  p.markdown = renderLegacy(p);
  fs.mkdirSync(dirOf(p.id), { recursive: true, mode: 0o700 });
  write(p);
  return p;
}

/** The 0.4.17-dev.3 Settings route: a new name and/or techniques (the techniques section of the Markdown). */
export function update(id: string, b: { name?: unknown; techniques?: unknown }): PackFile {
  const p = read(id);
  const c = clean(b, p);
  let md = p.markdown!;
  if (b.techniques !== undefined) md = withTechniques(md, c.techniques);
  if (c.name !== p.name) md = md.replace(/^# .*$/m, `# ${c.name}`);
  return commit(p, c.name, md);
}

/** A pack's Markdown changed: the old one kept as versions/v<N>.md (the last VERSIONS_KEPT), the version counted up. */
function commit(p: PackFile, name: string, markdown: string): PackFile {
  const vdir = path.join(dirOf(p.id), 'versions');
  if (p.markdown && (p.markdown !== markdown || p.name !== name)) {
    fs.mkdirSync(vdir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(vdir, `v${p.version ?? 1}.md`), p.markdown, { mode: 0o600 });
    const old = fs.readdirSync(vdir).filter((f) => /^v\d+\.md$/.test(f)).sort((a, b) => Number(a.slice(1, -3)) - Number(b.slice(1, -3)));
    for (const f of old.slice(0, Math.max(0, old.length - VERSIONS_KEPT))) fs.rmSync(path.join(vdir, f), { force: true });
  }
  Object.assign(p, { name, markdown, techniques: parseMarkdown(markdown).techniques, version: (p.version ?? 1) + 1, updatedAt: now() });
  write(p);
  return p;
}

const versionsOf = (id: string) => {
  try {
    return fs.readdirSync(path.join(dirOf(id), 'versions')).filter((f) => /^v\d+\.md$/.test(f)).length;
  } catch {
    return 0;
  }
};

/** A document given as text (the coach_pack_save verb): its name (.md unless .md/.txt), its text kept. */
function addTextDoc(id: string, filename: string, text: string): PackDoc {
  let name = path.basename(String(filename || 'document')).replace(/[^\w .()+-]/g, '_').trim().slice(0, 120) || 'document';
  if (!/\.(md|markdown|txt)$/i.test(name)) name += '.md';
  const type = TYPES[path.extname(name).toLowerCase()]!;
  const clean = String(text ?? '').replace(/\u0000/g, '').replace(/\r\n/g, '\n').trim();
  if (!clean) throw new PackError(`the document “${name}” has no text`);
  if (clean.length > DOC_TEXT_CAP_INPUT) throw new PackError(`the document “${name}” is ${DOC_TEXT_CAP_INPUT.toLocaleString('en')} characters at most`);
  const doc: PackDoc = { id: 'd' + crypto.randomBytes(4).toString('hex'), name, type, size: Buffer.byteLength(clean), chars: clean.length, addedAt: now() };
  fs.writeFileSync(path.join(dirOf(id), `${doc.id}.${type}`), clean, { mode: 0o600 });
  fs.writeFileSync(path.join(dirOf(id), `${doc.id}.txt.extracted`), clean, { mode: 0o600 });
  return doc;
}
const dropDocFiles = (id: string, docId: string) => {
  for (const f of fs.readdirSync(dirOf(id))) if (f.startsWith(docId + '.')) fs.rmSync(path.join(dirOf(id), f), { force: true });
};

export interface SaveInput {
  /** The pack to save a new version of; without it, the pack with this name (one only) or a new pack. */
  id?: string;
  name: string;
  markdown: string;
  /** Documents to attach, as text; one with the name of an attached document replaces it. */
  docs?: { name: string; text: string }[];
  /** Names (or ids) of attached documents to remove. */
  dropDocs?: string[];
}

/** MC2: save a pack (coach_pack_save): a new pack, or a new version of one (by id, or by its name when one pack has it). */
export function save(b: SaveInput) {
  const name = String(b.name ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80);
  if (!name) throw new PackError('give the context pack a name');
  const markdown = String(b.markdown ?? '').replace(/\r\n/g, '\n').replace(/\u0000/g, '');
  if (!markdown.trim()) throw new PackError('the pack is its Markdown: give the Markdown (the template has the sections)');
  if (markdown.length > MARKDOWN_MAX) throw new PackError(`a pack's Markdown is ${MARKDOWN_MAX.toLocaleString('en')} characters at most: put long material in a document`);
  const docsIn = b.docs ?? [];
  let p: PackFile | null = null;
  if (b.id) {
    if (!exists(b.id)) throw new PackError(`no such context pack ${JSON.stringify(String(b.id).slice(0, 40))}`, 404);
    p = read(b.id);
  } else {
    const same = list().filter((x) => x.name.trim().toLowerCase() === name.toLowerCase());
    if (same.length > 1) throw new PackError(`${same.length} context packs are named ${JSON.stringify(name)}: give the id of the one to save (${same.map((x) => x.id).join(', ')})`, 409);
    p = same[0] ?? null;
  }
  const created = !p;
  if (!p) {
    if (list().length >= PACKS_MAX) throw new PackError(`at most ${PACKS_MAX} context packs`);
    p = { id: 'p' + crypto.randomBytes(4).toString('hex'), name, markdown: '', version: 0, techniques: [], docs: [], createdAt: now(), updatedAt: now() };
    fs.mkdirSync(dirOf(p.id), { recursive: true, mode: 0o700 });
  }
  // Documents: drop, then add (one with the same name replaces it).
  const drop = new Set((b.dropDocs ?? []).map((x) => String(x).trim().toLowerCase()));
  const names = new Set(docsIn.map((d) => String(d.name ?? '').trim().toLowerCase()));
  const goes = p.docs.filter((d) => drop.has(d.id) || drop.has(d.name.toLowerCase()) || names.has(d.name.toLowerCase()) || names.has(d.name.toLowerCase().replace(/\.(md|markdown|txt)$/, '')));
  const unknown = [...drop].filter((x) => !p!.docs.some((d) => d.id === x || d.name.toLowerCase() === x));
  if (unknown.length) throw new PackError(`no attached document ${unknown.map((x) => JSON.stringify(x)).join(', ')} (attached: ${p.docs.map((d) => d.name).join(', ') || 'none'})`);
  if (p.docs.length - goes.length + docsIn.length > DOCS_PER_PACK) throw new PackError(`at most ${DOCS_PER_PACK} documents in a pack`);
  const added = docsIn.map((d) => addTextDoc(p!.id, d.name, d.text));
  for (const d of goes) dropDocFiles(p.id, d.id);
  p.docs = [...p.docs.filter((d) => !goes.includes(d)), ...added];
  if (created) p.markdown = '';
  const saved = commit(p, name, markdown);
  return { ok: true as const, id: saved.id, name: saved.name, version: saved.version!, created, updatedAt: saved.updatedAt, documents: saved.docs.length };
}

/** MC2: one pack, by id or name (coach_pack_get, and Settings' "View"): the Markdown and what is attached. */
export function get(ref: string) {
  const p = read(resolve(String(ref ?? '')));
  return { id: p.id, name: p.name, version: p.version!, meetingType: parseMarkdown(p.markdown!).meetingType, createdAt: p.createdAt, updatedAt: p.updatedAt, markdown: p.markdown!, documents: p.docs.map((d) => ({ id: d.id, name: d.name, type: d.type, chars: d.chars, addedAt: d.addedAt })), versions: versionsOf(p.id) };
}

/** The packs as Settings and coach_pack_list show them: no Markdown (one GET each), no document text. */
export function rows() {
  return list().sort(byName).map((p) => ({ id: p.id, name: p.name, meetingType: parseMarkdown(p.markdown!).meetingType, version: p.version!, techniques: p.techniques.length, documents: p.docs.length, docs: p.docs.map((d) => ({ id: d.id, name: d.name, type: d.type, size: d.size })), createdAt: p.createdAt, updatedAt: p.updatedAt }));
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
  dropDocFiles(id, docId);
  p.docs = p.docs.filter((d) => d.id !== docId);
  p.updatedAt = now();
  write(p);
  return p;
}

/** A pack as the coach's worker gets it: its Markdown and each document's text. */
export function packFor(id: string): Pack {
  const p = read(id);
  const docs = p.docs.map((d) => {
    let text = '';
    try {
      text = fs.readFileSync(path.join(dirOf(id), `${d.id}.txt.extracted`), 'utf8');
    } catch {}
    return { name: d.name, text };
  });
  return { name: p.name, markdown: p.markdown!, docs: docs.filter((d) => d.text) };
}
