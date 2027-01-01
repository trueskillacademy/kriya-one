import type { UsageLimit } from './usage.ts';
import { oneHostLink, type OneMachine } from './onehostlink.ts';

// How much of Codex's and Antigravity's limits is used: the last reading of each, for the OS view's "Codex usage" and
// "Gemini usage" (osdesk.ts) and the registry's quota lines (engineregistry.ts, which starts it and reads for this computer).
//
//   - Read after a turn on the engine ended (ran), when its last reading is an hour old, when a limit became new since, and
//     once after the start. Each engine on its own. A reading asks the CLI for its limits only: no model turn.
//   - Where: this computer when the engine is signed in here; else a joined machine where it is (Kriya Host's `engineusage`):
//     the one a worker ran on last, else the one read before, else the first that answers.
//   - A reading that fails changes nothing: the last numbers stay, with their time. Signed out everywhere: they go.
// Kept in .one/engineusage.json: percentages, times and the machine's name, nothing of an account.

export type UsageEngine = 'codex' | 'agy';
export const USAGE_ENGINES: readonly UsageEngine[] = ['codex', 'agy'];
export const isUsageEngine = (e: unknown): e is UsageEngine => USAGE_ENGINES.includes(e as UsageEngine);

export const EVERY_MS = 60 * 60_000;
/** After a reading that failed, and the least time between two readings after turns. */
const RETRY_MS = 10 * 60_000;
const GAP_MS = 60_000;
/** A turn's use is counted a moment after it ended. */
const SETTLE_MS = 4000;
const TICK_MS = 60_000;
const LATE_MS = EVERY_MS + 15 * 60_000;

type Machine = { id: string; label: string };
export type Reading = { limits: UsageLimit[]; at: number; machine?: Machine };
type Kept = { last?: Reading; /** The machine a worker on it ran on last. */ ran?: string };
type Deps = {
  read: <T>(name: string) => T | null;
  write: (name: string, data: unknown) => void;
  /** Is it signed in on this computer (null: not known)? */
  signedIn: (e: UsageEngine) => boolean | null;
  /** Ask it on this computer: what it says goes to got(). */
  ask: (e: UsageEngine) => Promise<unknown>;
  changed?: (e: UsageEngine) => void;
  now?: () => number;
};

const FILE = 'engineusage.json';
let deps: Deps | null = null;
let on = false;
let kept: Partial<Record<UsageEngine, Kept>> = {};
let timer: NodeJS.Timeout | null = null;
const asked: Partial<Record<UsageEngine, number>> = {};
const fresh = new Set<UsageEngine>(); // read since the start
const reading: Partial<Record<UsageEngine, Promise<void>>> = {};
const soon: Partial<Record<UsageEngine, NodeJS.Timeout>> = {};
/** Machines whose Kriya Host doesn't know the call, with its version: asked again once that changed. */
const old = new Set<string>();
const now = () => (deps?.now ?? Date.now)();

/** What a machine or the kept file says, as limits: anything else is left out. */
export function cleanLimits(v: unknown): UsageLimit[] {
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : null);
  return (Array.isArray(v) ? v : []).filter((l) => typeof l?.usedPct === 'number' && Number.isFinite(l.usedPct)).slice(0, 4)
    .map((l) => ({ minutes: n(l.minutes), usedPct: Math.min(100, Math.max(0, l.usedPct)), resetsAt: n(l.resetsAt) }));
}

export function init(d: Deps) {
  deps = d;
  kept = {};
  fresh.clear();
  old.clear();
  for (const e of USAGE_ENGINES) {
    delete asked[e];
    const k = d.read<Record<string, Kept>>(FILE)?.[e];
    const limits = cleanLimits(k?.last?.limits);
    const m = k?.last?.machine;
    kept[e] = {
      ...(limits.length && typeof k!.last!.at === 'number' ? { last: { limits, at: k!.last!.at, ...(m?.id ? { machine: { id: String(m.id), label: String(m.label) } } : {}) } } : {}),
      ...(typeof k?.ran === 'string' ? { ran: k.ran } : {}),
    };
  }
}
function keep(e: UsageEngine, k: Kept) {
  kept[e] = k;
  deps?.write(FILE, kept);
  deps?.changed?.(e);
}

/** An engine said its limits, whoever asked it; none: it was asked, and the last ones stay. */
export function got(e: UsageEngine, limits: UsageLimit[], machine?: Machine) {
  if (!deps) return;
  if (!machine) asked[e] = now();
  if (!limits.length) return;
  fresh.add(e);
  keep(e, { ...kept[e], last: { limits, at: now(), ...(machine ? { machine } : {}) } });
}
function forget(e: UsageEngine) {
  if (kept[e]?.last) keep(e, kept[e]!.ran ? { ran: kept[e]!.ran } : {});
}
/** The last reading on this computer. */
export const here = (e: UsageEngine): Reading | null => (kept[e]?.last && !kept[e]!.last!.machine ? kept[e]!.last! : null);

/** Is it time to read it again? */
export function due(e: UsageEngine): boolean {
  const last = kept[e]?.last;
  if (now() - (asked[e] ?? -Infinity) < RETRY_MS) return false;
  return !last || !fresh.has(e) || now() - last.at >= EVERY_MS || last.limits.some((l) => l.resetsAt && l.resetsAt * 1000 > last.at && l.resetsAt * 1000 <= now());
}

type Caps = { engines?: { id: string; found?: boolean; signedIn?: boolean | null }[] };
const joined = (): OneMachine[] => oneHostLink()?.machines().filter((m) => !m.revokedAt) ?? [];
const signedInOn = (m: OneMachine, e: UsageEngine) => (m.caps as Caps | null)?.engines?.find((x) => x.id === e && x.found)?.signedIn;
const oldKey = (m: OneMachine) => `${m.id} ${m.info?.version ?? ''}`;

/** The machines that can be asked, the best first. */
function machines(e: UsageEngine): OneMachine[] {
  const k = kept[e];
  const rank = (m: OneMachine) => (m.id === k?.ran ? 0 : m.id === k?.last?.machine?.id ? 1 : 2);
  return joined().filter((m) => oneHostLink()!.online(m.id) && signedInOn(m, e) === true && !old.has(oldKey(m))).sort((a, b) => rank(a) - rank(b));
}

async function readNow(e: UsageEngine) {
  const local = deps!.signedIn(e);
  const from = kept[e]?.last?.machine;
  if (local) {
    asked[e] = now();
    return void (await deps!.ask(e));
  }
  if (local === null && kept[e]?.last && !from) return; // not known for the moment: what this computer said stays
  if (local === false && !from) forget(e);
  const was = from && oneHostLink() ? joined().find((m) => m.id === from.id) : undefined;
  if (from && oneHostLink() && (!was || (oneHostLink()!.online(was.id) && signedInOn(was, e) === false))) forget(e);
  for (const m of machines(e)) {
    asked[e] = now();
    try {
      const limits = cleanLimits((await oneHostLink()!.call(m.id, 'engineusage', { engine: e }, 45_000))?.limits);
      if (limits.length) return got(e, limits, { id: m.id, label: m.label });
    } catch (x) {
      if (/unknown call/.test((x as Error).message)) {
        old.add(oldKey(m));
        continue;
      }
    }
    if (m.id === kept[e]?.last?.machine?.id) return; // its numbers stay, rather than another account's
  }
}

/** Read it now (one reading at a time). Never throws. */
export function read(e: UsageEngine): Promise<void> {
  if (!deps) return Promise.resolve();
  return (reading[e] ??= readNow(e).catch((x) => console.log(`kriya-one: ${e} usage not read: ${(x as Error).message.split('\n')[0]}`)).finally(() => void delete reading[e]));
}

/** Once a minute: what is due. */
export const tick = () => Promise.all(USAGE_ENGINES.filter(due).map(read));

/** A turn on the engine ended, here or on a joined machine: its numbers changed. */
export function ran(e: string, machine?: string) {
  if (!on || !deps || !isUsageEngine(e)) return;
  if (machine !== kept[e]?.ran) {
    const { ran: _, ...k } = kept[e] ?? {};
    keep(e, machine ? { ...k, ran: machine } : k);
  }
  if (machine && deps.signedIn(e)) return; // this computer's numbers are shown, and it was not this one
  if (soon[e]) return;
  const last = kept[e]?.last?.at ?? 0;
  soon[e] = setTimeout(() => {
    delete soon[e];
    void Promise.resolve(reading[e]).then(() => read(e));
  }, Math.max(SETTLE_MS, last + GAP_MS - now()));
  soon[e]!.unref?.();
}

/** The registry starts it, after its first check. */
export function start() {
  on = true;
  void tick();
  timer ??= setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
}
export function stop() {
  on = false;
  if (timer) clearInterval(timer);
  timer = null;
  for (const e of USAGE_ENGINES) clearTimeout(soon[e]), delete soon[e];
}

/** What a widget shows: the limits, when they were read and where (`late`: the hourly reading didn't come), or why there are none. */
export function view(e: UsageEngine): { limits: UsageLimit[]; at?: number; machine?: string; late?: boolean; why?: string } {
  const last = kept[e]?.last;
  const all = joined();
  if (last) {
    const name = last.machine && (all.find((m) => m.id === last.machine!.id)?.label ?? last.machine.label);
    return { limits: last.limits, at: last.at, ...(name ? { machine: name } : {}), ...(now() - last.at > LATE_MS ? { late: true } : {}) };
  }
  const there = all.filter((m) => signedInOn(m, e) === true);
  const stale = there.find((m) => old.has(oldKey(m)));
  const why = deps?.signedIn(e) === false && !there.length ? 'Not signed in.' : stale && !deps?.signedIn(e) && there.every((m) => old.has(oldKey(m))) ? `Update Kriya Host on ${stale.label} to see it.` : 'No numbers yet.';
  return { limits: [], why };
}
