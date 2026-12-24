// NAT-MODELSAVE1: changing a model anywhere in Settings (voice on this computer, voice in the browser, a service's
// model) goes through here. A chosen model that isn't here yet is fetched in the background; until it is ready the
// model in use before stays in use; the state (downloading with MB, ready, failed with Try again) is one item of the
// download tracker (downloads.ts), so every page shows it, a reloaded one too; and the change is kept on disk
// (.one/model-changes.json), so a restart picks the download up and still knows which model to use meanwhile.
import { downloads, type DownloadItem } from './downloads.ts';

/** A model as the user knows it (label) and as its owner needs it (id, plus what goes with it: its voice, …). */
export type Model = { id: string; label: string; data?: Record<string, string> };
export type Rec = { want: Model; using: Model | null; state: 'downloading' | 'failed' };
export type Ops = {
  /** Is the wanted model usable now? */
  ready: () => boolean;
  /** Get it. `alive` turns false when another choice replaced this one: stop then. */
  fetch: (onBytes: (done: number, total: number | null, step?: string) => void, alive: () => boolean) => Promise<void>;
  /** It is in use from now on (or the change is off). */
  applied?: () => void;
};
type Store = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };

const FILE = 'model-changes.json';
let store: Store | null = null;
let recs: Record<string, Rec> = {};
const ops = new Map<string, Ops>();
const run = new Map<string, symbol>();
const itemId = (key: string) => `model:${key}`;
const save = () => store?.write(FILE, recs);

export function init(s: Store) {
  store = s;
  const model = (m: unknown): m is Model => !!m && typeof (m as Model).id === 'string' && typeof (m as Model).label === 'string';
  recs = Object.fromEntries(Object.entries(s.read<Record<string, Rec>>(FILE) ?? {}).filter(([, r]) => model(r?.want) && (r.using === null || model(r.using))));
}

/** The change under way for a slot, if any. */
export const pending = (key: string): Rec | null => recs[key] ?? null;
export const keys = () => Object.keys(recs);
/** Their items (what a save answers with): only those not ready yet. */
export const changes = (prefix = ''): DownloadItem[] => keys().filter((k) => k.startsWith(prefix)).flatMap((k) => downloads.get(itemId(k)) ?? []);

/** Forget a change: the slot isn't used any more, or the choice went back to the model in use. */
export function cancel(key: string) {
  run.delete(key);
  ops.delete(key);
  if (!recs[key]) return;
  delete recs[key];
  save();
  downloads.dismiss(itemId(key));
}

/**
 * A slot's model was saved. `prev`: the model in use until now, or null when it can't be used (not here either).
 * Ready already: nothing to wait for. Else it is fetched, and `prev` (or what an unfinished change still uses) stays.
 */
export function settle(key: string, want: Model, prev: Model | null, o: Ops): void {
  if (o.ready()) return cancel(key);
  const cur = recs[key];
  ops.set(key, o);
  if (cur?.want.id === want.id) {
    cur.want = want;
    save();
    if (run.has(key)) return;
  } else {
    recs[key] = { want, using: cur ? cur.using : prev && prev.id !== want.id ? prev : null, state: 'downloading' };
  }
  void go(key);
}

/** After a restart: carry on with the changes the file has, for the slots whose owner still wants that model. */
export function resume(key: string, wantId: string | null, o: Ops) {
  const r = recs[key];
  if (!r) return;
  if (r.want.id !== wantId) return cancel(key);
  settle(key, r.want, null, o);
}

/** "Try again". False: there is nothing to try. */
export function retry(key: string): boolean {
  if (!recs[key] || !ops.has(key)) return false;
  if (!run.has(key)) void go(key);
  return true;
}

async function go(key: string) {
  const r = recs[key]!;
  const o = ops.get(key)!;
  const me = Symbol(key);
  run.set(key, me);
  const alive = () => run.get(key) === me;
  r.state = 'downloading';
  save();
  const id = itemId(key);
  downloads.start(id, { kind: 'voice-model', name: r.want.label, step: 'Starting…', retryTarget: `/api/one/model-changes/${key}/retry`, change: { key, using: r.using?.label ?? null } });
  try {
    await o.fetch((done, total, step) => void (alive() && downloads.progress(id, done, total, step)), alive);
    if (!alive()) return;
    delete recs[key];
    run.delete(key);
    ops.delete(key);
    save();
    o.applied?.();
    downloads.done(id);
    console.log(`model change: ${key}: ${r.want.label} is ready and in use`);
  } catch (e) {
    if (!alive()) return;
    run.delete(key);
    r.state = 'failed';
    save();
    console.error(`model change: ${key}: ${r.want.label}: ${(e as Error).message}${r.using ? `; ${r.using.label} stays in use` : ''}`);
    downloads.fail(id, e);
  }
}

/** Tests only. */
export const _reset = () => {
  for (const k of keys()) downloads.dismiss(itemId(k));
  store = null;
  recs = {};
  run.clear();
  ops.clear();
};
