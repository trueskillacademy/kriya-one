import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { windowOf, type AppWindow } from './oswindow.ts';

// The OS view: the names people see, the apps (web/universe/apps/<id>/app.json) and the sentences that need no model.
// No state here (universe.ts holds it).

/** The visible name, in this one place: the pages, the menus and the desktop app get it from the server. */
export const NAME = 'OS view';

export interface Small {
  say: string[];
  label: string;
  do: Record<string, unknown>[];
}
export interface App {
  id: string;
  name: string;
  icon: string;
  order: number;
  status: 'ready' | 'test' | 'coming';
  /** panel: drawn by the desk's own page (Files, Whiteboard, AI Workforce, Settings, a tool's app): no guide, no do. */
  kind: 'app' | 'panel';
  module: string;
  about: string;
  opens: string[];
  /** View only for the person: Kriya changes the file. */
  readonly: boolean;
  /** Not in the dock and no icon of its own: the panel `tool`, whose tab is the tool. */
  hidden: boolean;
  /** The size its window opens at; null: a medium one. */
  window: AppWindow | null;
  small: Small[];
}

const ID = /^[a-z][a-z0-9]{1,15}$/;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** One app.json, checked; null when it can't be used (said once in the log). */
export function parseApp(id: string, j: any): App | null {
  if (!ID.test(id) || j?.id !== id || !text(j.name, 40) || !['ready', 'test', 'coming'].includes(j.status)) return null;
  const module = typeof j.module === 'string' ? j.module : '';
  const kind = j.kind === 'panel' ? 'panel' : 'app';
  if (j.status !== 'coming' && kind === 'app' && !/^(\.\.\/[a-z][a-z0-9]*\/)?[\w-]+\.js$/.test(module)) return null;
  const small = (Array.isArray(j.small) ? j.small : [])
    .filter((s: any) => Array.isArray(s?.say) && Array.isArray(s?.do) && s.do.length)
    .slice(0, 40)
    .map((s: any): Small => ({ say: s.say.map(plain).filter(Boolean), label: text(s.label, 60) || text(s.say[0], 60), do: s.do }));
  return { id, name: text(j.name, 40), icon: text(j.icon, 40), order: Number.isFinite(j.order) ? j.order : 100, status: j.status, kind, module, about: text(j.about, 200), opens: (Array.isArray(j.opens) ? j.opens : []).map((x: unknown) => text(x, 10).toLowerCase()).filter(Boolean), readonly: j.readonly === true, hidden: j.hidden === true, window: windowOf(j.window), small };
}

export function loadApps(dir = path.join(paths.web, 'universe', 'apps')): App[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: App[] = [];
  for (const id of names) {
    const f = path.join(dir, id, 'app.json');
    if (!fs.existsSync(f)) continue;
    let app: App | null = null;
    try {
      app = parseApp(id, JSON.parse(fs.readFileSync(f, 'utf8')));
    } catch {
      /* below */
    }
    if (app) out.push(app);
    else console.error(`universe: ${f} can't be used: left out`);
  }
  return out.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

/** What the desk offers: only what works. Test apps only when asked for (the tests do); an app that is not there yet never. */
export function shown(apps: App[], test = process.env.KRIYA_UNIVERSE_TEST === '1'): App[] {
  return apps.filter((a) => a.status === 'ready' || (a.status === 'test' && test));
}

// ---------------------------------------------------------------- sentences that need no model

export const plain = (s: unknown) => (typeof s === 'string' ? s.toLowerCase().normalize('NFKD').replace(/[’'`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() : '');
const core = (s: unknown) => plain(s).replace(/^(?:(?:kriya|please|now) )+/, '').replace(/(?: (?:please|now|kriya))+$/, '');

export type Meaning =
  | { do: 'stop' | 'undo' | 'redo' | 'go-on' }
  | { do: 'open'; app: string; tab?: string }
  | { do: 'close'; app: string | null }
  | { do: 'next'; by: 1 | -1 }
  | { do: 'app'; app: string; label: string; commands: Record<string, unknown>[] }
  | null;

/** A whole sentence that means one plain thing; null: it goes to a model. front: the app on the screen. */
export function smallThing(said: unknown, apps: App[], front: string | null): Meaning {
  const t = core(said);
  if (!t) return null;
  if (/^stop(?: (?:it|now|stop|everything|all))*$/.test(t)) return { do: 'stop' };
  if (/^undo(?: (?:it|that|this|everything|all|all of (?:it|this|that)))?$/.test(t)) return { do: 'undo' };
  if (/^(?:redo(?: (?:it|that|this))?|put (?:it|that|this|everything) back)$/.test(t)) return { do: 'redo' };
  if (/^(?:go on|carry on|continue)$/.test(t)) return { do: 'go-on' };
  if (/^(?:go to )?(?:the )?next app$/.test(t)) return { do: 'next', by: 1 };
  if (/^(?:go to )?(?:the )?(?:previous|last) app$/.test(t)) return { do: 'next', by: -1 };
  const usable = apps.filter((a) => a.status !== 'coming' && !a.hidden);
  const before: Record<string, string> = { canvas: 'whiteboard', workers: 'workforce', workforce: 'workforce', slides: 'presentation' };
  const named = (w: string) => usable.find((a) => plain(a.name) === w || a.id === w || a.id === before[w])?.id ?? null;
  // One board or one worker, by name: the page looks it up. The names before (canvas, workers) are understood too.
  const has = (id: string) => usable.some((a) => a.id === id);
  const worker = t.match(/^(?:open|show me|show|go to|switch to) (?:the )?(?:worker (?:for|of|called|named|in) (?:the )?(.+)|(.+) worker)$/);
  if (worker && has('workforce')) {
    const w = (worker[1] ?? worker[2])!;
    return { do: 'open', app: 'workforce', tab: named(w) ?? w };
  }
  const page = t.match(/^(?:open|show me|show|go to|switch to) (?:the )?(.+?) (?:on|in) (?:the )?(?:canvas|whiteboard)$/);
  if (page && has('whiteboard')) return { do: 'open', app: 'whiteboard', tab: page[1]! };
  const open = t.match(/^(?:open|show me|show|go to|switch to) (?:the )?(.+?)(?: app)?$/);
  if (open && named(open[1]!)) return { do: 'open', app: named(open[1]!)! };
  if (/^close (?:this|this app|the app|it)$/.test(t)) return { do: 'close', app: null };
  const close = t.match(/^close (?:the )?(.+?)(?: app)?$/);
  if (close && named(close[1]!)) return { do: 'close', app: named(close[1]!) };
  const a = usable.find((x) => x.id === front);
  const s = a?.small.find((x) => x.say.includes(t));
  return s ? { do: 'app', app: a!.id, label: s.label, commands: s.do } : null;
}
