import crypto from 'node:crypto';
import * as hostlink from './hostlink.ts';
import * as hostWorkers from './hostworkers.ts';
import { HostError } from './registry.ts';
import * as users from './users.ts';
import type { User } from './users.ts';

// HY1: what old workers left on a machine (host/leftovers.go does the looking and the moving; Settings → System → Disk).
// Kriya One adds which workers still run or can be continued, and keeps the owner to the list they were shown: `remove`
// takes that list's id and some of its lines, once, within half an hour. The paths and fingerprints that go to the
// machine are the ones it sent for that list, never anything from the request. Nothing here runs by itself.

const LIST_MS = 30 * 60_000;
/** Reading many large folders takes a while; the page waits. */
const CALL_MS = 30 * 60_000;

type Kind = 'folder' | 'state' | 'engine' | 'download';
export type LeftItem = { id: string; kind: Kind; path: string; name: string; bytes: number; files: number; lastUsed: string | null; why: string; /** Kept only because this worker can still be continued: ending it for good is the owner's choice. */ worker?: string };
export type TrashItem = { id: string; kind: Kind; path: string; name: string; bytes: number; at: string; until: string };
type Listed = { list: string; at: number; items: Map<string, { path: string; print: string }> };

type Deps = {
  call: (id: string, op: string, args: Record<string, unknown>, timeoutMs: number) => Promise<unknown>;
  workers: (id: string) => hostWorkers.LeftoverWorker[];
  now: () => number;
};
const deps: Deps = { call: (id, op, args, ms) => hostlink.call(id, op, args, ms), workers: (id) => hostWorkers.leftoverWorkers(id), now: () => Date.now() };
export function configure(d: Partial<Deps>) {
  Object.assign(deps, d);
}

const lists = new Map<string, Listed>();

const KINDS: Kind[] = ['folder', 'state', 'engine', 'download'];
const line = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const time = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? v : null);
const kindOf = (v: unknown) => KINDS.find((k) => k === v) ?? null;

function cleanItems(raw: unknown): (LeftItem & { print: string })[] {
  const out: (LeftItem & { print: string })[] = [];
  for (const x of Array.isArray(raw) ? raw.slice(0, 300) : []) {
    const kind = kindOf(x?.kind);
    // A path with a control character can't be shown as it is, so it can't be approved either.
    if (!kind || typeof x.path !== 'string' || !x.path || line(x.path, 4096) !== x.path || !/^[a-z]+-[0-9a-f]{16}$/.test(x.id)) continue;
    out.push({ id: x.id, kind, path: x.path, name: line(x.name, 80), bytes: num(x.bytes), files: num(x.files), lastUsed: time(x.lastUsed), why: line(x.why, 300), print: /^[0-9a-f]{32}$/.test(x.print) ? x.print : '' });
  }
  return out;
}
const cleanTrash = (raw: unknown): TrashItem[] =>
  (Array.isArray(raw) ? raw.slice(0, 300) : []).flatMap((x) => {
    const kind = kindOf(x?.kind);
    return kind && /^[0-9a-f]{24}$/.test(x.id) ? [{ id: x.id, kind, path: line(x.path, 4096), name: line(x.name, 80), bytes: num(x.bytes), at: time(x.at) ?? '', until: time(x.until) ?? '' }] : [];
  });
const cleanDisk = (d: any) => (d && num(d.total) ? { total: num(d.total), avail: num(d.avail) } : null);

function machine(id: string) {
  const m = hostlink.find(id);
  if (!m || m.revokedAt) throw new HostError(`no machine ${id}`, 404);
  return m;
}

async function ask(m: hostlink.Joined, args: Record<string, unknown>): Promise<any> {
  try {
    return await deps.call(m.id, 'leftovers', args, CALL_MS);
  } catch (e) {
    if (/unknown call/.test((e as Error).message)) throw new HostError(`${m.label} runs an older Kriya Host that can’t do this: update it in Settings → Machines`, 409);
    throw e;
  }
}

/** What is left over there, what is kept and why, and what is in the trash. Changes nothing. */
export async function list(id: string) {
  const m = machine(id);
  lists.delete(id);
  const workers = deps.workers(id);
  const r = await ask(m, { action: 'list', workers });
  const items = cleanItems(r?.items).filter((x) => x.print);
  const l: Listed = { list: crypto.randomBytes(12).toString('hex'), at: deps.now(), items: new Map(items.map((x) => [x.id, { path: x.path, print: x.print }])) };
  lists.set(id, l);
  const bare = ({ print: _, ...x }: LeftItem & { print: string }): LeftItem => x;
  const kept = cleanItems(r?.kept).map((x) => {
    const w = workers.find((w) => w.state === 'resumable' && (w.folder === x.path || x.path.split(/[\\/]/).pop() === w.job));
    return { ...bare(x), ...(w && /can still be continued/.test(x.why) ? { worker: w.job } : {}) };
  });
  return { list: l.list, machine: { id, label: m.label }, items: items.map(bare), kept, trash: cleanTrash(r?.trash), disk: cleanDisk(r?.disk) };
}

type Done = { id: string; path: string; ok: boolean; error: string | null };
function results(raw: any, paths: (id: string) => string): Done[] {
  return (Array.isArray(raw?.results) ? raw.results : []).map((x: any) => ({ id: line(x?.id, 60), path: paths(x?.id), ok: x?.ok === true, error: x?.ok === true ? null : line(x?.error, 300) || 'it stays' }));
}

const chosen = (v: unknown): string[] => {
  const ids = Array.isArray(v) ? v : [];
  if (!ids.length || ids.length > 300 || ids.some((x) => typeof x !== 'string') || new Set(ids).size !== ids.length) throw new HostError('choose what to move to the trash first');
  return ids as string[];
};

/** Move exactly the approved lines of that list to the machine's trash. The list is used up by it. */
export async function remove(actor: User | 'cli', id: string, b: { list?: unknown; items?: unknown } | null) {
  const m = machine(id);
  const l = lists.get(id);
  if (!l || b?.list !== l.list || deps.now() - l.at > LIST_MS) throw new HostError('this list is out of date: look again, then choose', 409);
  const ids = chosen(b?.items);
  if (ids.some((x) => !l.items.has(x))) throw new HostError('that is not in the list you were shown: look again', 409);
  lists.delete(id);
  const items = ids.map((x) => ({ id: x, ...l.items.get(x)! }));
  users.audit(actor, 'host.leftovers.approved', { machine: id, paths: items.map((x) => x.path) });
  // The workers as they are now, not as they were when the list was made.
  const r = await ask(m, { action: 'remove', workers: deps.workers(id), items });
  const done = results(r, (x) => l.items.get(x)?.path ?? '');
  users.audit(actor, 'host.leftovers.trashed', { machine: id, moved: done.filter((x) => x.ok).map((x) => x.path), stayed: done.filter((x) => !x.ok).map((x) => ({ path: x.path, why: x.error })) });
  return { results: done, trash: cleanTrash(r?.trash), disk: cleanDisk(r?.disk) };
}

/** Out of the trash: back to its place, or deleted for good now. */
export async function trash(actor: User | 'cli', id: string, action: 'restore' | 'purge', b: { items?: unknown } | null) {
  const m = machine(id);
  const ids = chosen(b?.items);
  if (ids.some((x) => !/^[0-9a-f]{24}$/.test(x))) throw new HostError('that is not in the trash');
  const r = await ask(m, { action, ids });
  const done = results(r, () => '');
  users.audit(actor, `host.leftovers.${action}`, { machine: id, items: done });
  return { results: done, trash: cleanTrash(r?.trash), disk: cleanDisk(r?.disk) };
}
