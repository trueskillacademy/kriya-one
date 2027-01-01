import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import * as automations from './automations.ts';
import * as canvas from './canvas.ts';
import { paths } from './config.ts';
import * as engineUsage from './engineusage.ts';
import { hostPanelView } from './hostworkers.ts';
import { masterView } from './master.ts';
import type { Route } from './os.ts';
import { type Kept, keptOf, WINDOW_LIMITS, windowOf } from './oswindow.ts';
import { store } from './store.ts';
import { canonicalSlug, listTools } from './tools.ts';
import * as universe from './universe.ts';
import { UniverseError } from './universebridge.ts';
import type { RateLimits } from './usage.ts';
import { workersView } from './workers.ts';

// The OS view's desktop (web/universe/desk.js, widgets.js): what stands where, the view this Kriya opens in, and what the
// widgets show. Kept in .one/osdesk.json.
//
//   - Kriya opens in the OS view, for everybody, until somebody chooses Classic ("Switch to Classic", or Settings → Look).
//     Up to 0.5.10 Classic was the default and `view` said where Kriya was last: that was no choice, so it is not read.
//   - A widget shows only what Kriya has. No source: it isn't in the answer, and the page doesn't offer it.
//   - Approvals are decided by the panel's own call (POST /api/approvals/<id>), never here.

export type View = 'classic' | 'os';
export const SCENES = ['valley', 'blocks', 'paper', 'threads'] as const;
export const WIDGETS = ['clock', 'heat', 'workers', 'approvals', 'usage', 'gemini', 'codex', 'playing', 'autos'] as const;
export interface Widget {
  id: string;
  size: 'S' | 'M';
  /** Column from the right, row. */
  at?: [number, number];
  /** Put there by hand: the higher, the later. */
  moved?: number;
}
export interface Layout {
  scene: string;
  quiet: boolean;
  /** Icons moved by hand: px from the top left of the desktop. */
  icons: Record<string, [number, number]>;
  /** null: as it comes. */
  widgets: Widget[] | null;
  /** Kriya's window, and how one talks to it; null: as it comes. */
  form: string | null;
  talk: string | null;
  /** App → its window fills the area (true) or has its own size (false): only where the person chose otherwise than the app. */
  fill: Record<string, boolean>;
  /** App → the size and place its window was given, by hand or by Kriya. */
  wins: Record<string, Kept>;
}
const FORMS = ['left', 'right', 'float', 'mini'];
const TALKS = ['hands', 'hold', 'press'];
interface Saved {
  /** null: nobody chose, so it is the OS view. */
  chosen: View | null;
  layout: Layout;
}
type Io = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };

const FILE = 'osdesk.json';
const blank = (): Saved => ({ chosen: null, layout: { scene: 'valley', quiet: false, icons: {}, widgets: null, form: null, talk: null, fill: {}, wins: {} } });
let io: Io | null = null;
let f = blank();
const save = () => io?.write(FILE, f);

export function init(o: Io) {
  io = o;
  const was = io.read<Partial<Saved>>(FILE) ?? {};
  f = { chosen: isView(was.chosen) ? was.chosen : null, layout: cleanLayout(was.layout ?? {}, blank().layout) };
}

// ---------------------------------------------------------------- the view

/** The view Kriya opens in. */
export const view = (): View => f.chosen ?? 'os';
const isView = (v: unknown): v is View => v === 'classic' || v === 'os';
export function setView(v: unknown) {
  if (!isView(v)) throw new UniverseError(400, 'bad_request', 'view: classic or os');
  f.chosen = v;
  save();
  return { view: v };
}

// ---------------------------------------------------------------- what stands where

const num = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.max(0, Math.min(max, v))) : 0);
const pair = (v: unknown, max: number): [number, number] | null => (Array.isArray(v) && v.length === 2 ? [num(v[0], max), num(v[1], max)] : null);
/** What a page sent, over what is kept: anything that isn't a layout is left out. */
export function cleanLayout(p: any, was: Layout): Layout {
  const out: Layout = { ...was };
  if (SCENES.includes(p?.scene)) out.scene = p.scene;
  if (typeof p?.quiet === 'boolean') out.quiet = p.quiet;
  if (FORMS.includes(p?.form)) out.form = p.form;
  if (TALKS.includes(p?.talk)) out.talk = p.talk;
  if (p?.icons && typeof p.icons === 'object') {
    out.icons = Object.fromEntries(Object.entries(p.icons).filter(([k]) => /^[\w:.-]{1,80}$/.test(k)).map(([k, v]) => [k, pair(v, 20_000)] as const).filter((x): x is [string, [number, number]] => !!x[1]).slice(0, 300));
  }
  if (p?.fill && typeof p.fill === 'object' && !Array.isArray(p.fill)) {
    out.fill = Object.fromEntries(Object.entries(p.fill).filter((x): x is [string, boolean] => /^[\w:.-]{1,80}$/.test(x[0]) && typeof x[1] === 'boolean').slice(0, 300));
  }
  if (p?.wins && typeof p.wins === 'object' && !Array.isArray(p.wins)) {
    out.wins = Object.fromEntries(Object.entries(p.wins).filter(([k]) => /^[\w:.-]{1,80}$/.test(k)).map(([k, v]) => [k, keptOf(v, () => toolApps().some((t) => `tool:${t.slug}` === k && t.window?.frame === 'thin'))] as const).filter((x): x is [string, Kept] => !!x[1]).slice(0, 300));
  }
  if (p?.widgets === null) out.widgets = null;
  else if (Array.isArray(p?.widgets)) {
    const seen = new Set<string>();
    out.widgets = p.widgets.filter((w: any) => WIDGETS.includes(w?.id) && !seen.has(w.id) && !!seen.add(w.id)).map((w: any): Widget => {
      const at = pair(w.at, 100);
      return { id: w.id, size: w.size === 'S' ? 'S' : 'M', ...(at ? { at } : {}), ...(w.moved ? { moved: num(w.moved, 1e9) } : {}) };
    });
  }
  return out;
}

// ---------------------------------------------------------------- the tools

/** Every installed tool with an app of its own. */
export const toolApps = () => listTools().filter((t) => t.app && !t.error).map((t) => ({ slug: t.slug, name: t.name, about: t.description ?? '', window: windowOf(t.window, t.source === 'builtin') }));

/** MAIL1: what stands where, by the names the tools have now (an icon or window kept for "tool:gmail" is Mail's). */
const newNames = <T,>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.startsWith('tool:') ? `tool:${canonicalSlug(k.slice(5))}` : k, v]));

export const state = () => {
  f.layout = { ...f.layout, icons: newNames(f.layout.icons), fill: newNames(f.layout.fill), wins: newNames(f.layout.wins) };
  return { view: view(), layout: f.layout, tools: toolApps() };
};

/** Kriya sets the size of an app's window: the same record the person makes by dragging, so whoever was last is right. */
export function setWindow(a: { app: string; width?: number; height?: number; fill?: boolean; own?: boolean }) {
  if (!universe.isOn()) throw new UniverseError(404, 'off', 'The OS view is off.');
  const all = [...universe.sizedApps(), ...toolApps().map((t) => ({ id: `tool:${t.slug}`, name: t.name, window: t.window }))];
  const low = (s: string) => s.trim().toLowerCase();
  const app = all.find((x) => [x.id, x.id.replace(/^tool:/, ''), x.name].some((n) => low(n) === low(a.app)));
  if (!app) throw new UniverseError(400, 'no_app', `There is no app “${a.app}”. There are: ${all.map((x) => x.id.replace(/^tool:/, '')).join(', ')}.`);
  const says = app.window?.width ? `${app.window.width}x${app.window.height}` : '';
  const own = { width: app.window?.width ?? 900, height: app.window?.height ?? 620 };
  const was = f.layout.wins[app.id];
  const now = was?.width && was.of === says ? { width: was.width, height: was.height! } : own;
  const sized = a.width !== undefined || a.height !== undefined;
  if (sized || a.own || a.fill !== undefined) {
    const size = { width: a.width ?? now.width, height: a.height ?? now.height };
    if (sized && !windowOf(size)) throw new UniverseError(400, 'bad_size', `Whole numbers: width ${WINDOW_LIMITS.width.join(' to ')}, height ${WINDOW_LIMITS.height.join(' to ')}.`);
    const { [app.id]: _w, ...wins } = f.layout.wins;
    const { [app.id]: _f, ...fill } = f.layout.fill;
    const place = was?.cx !== undefined ? { cx: was.cx, cy: was.cy } : {};
    if (sized) wins[app.id] = { ...place, ...size, of: says };
    else if (a.fill !== undefined && was) wins[app.id] = was;
    const fills = a.fill ?? (sized ? false : undefined);
    if (fills !== undefined && fills !== (app.window?.fill === true)) fill[app.id] = fills;
    f.layout = { ...f.layout, wins, fill };
    save();
    universe.tellPage({ type: 'windows', wins, fill });
  }
  const kept = f.layout.wins[app.id];
  return { app: app.name, size: kept?.width && kept.of === says ? { width: kept.width, height: kept.height } : own, own_size: own, fills: f.layout.fill[app.id] ?? app.window?.fill === true };
}

// ---------------------------------------------------------------- what the widgets show

const short = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function workersNow() {
  const OVER = ['done', 'failed', 'blocked', 'stopped'];
  const one = (w: any, host: boolean) => ({
    id: String(w.id), name: short(w.name, 80), host,
    state: w.awaitingAnswer || w.waitingLabel || w.status === 'stalled' ? 'waiting' : w.status === 'working' || w.status === 'starting' ? 'working' : OVER.includes(w.status) ? (w.status === 'done' ? 'done' : 'stopped') : 'ready',
    since: w.createdAt ?? null, at: String(w.finishedAt ?? w.createdAt ?? ''),
  });
  const all = [...workersView().map((w) => one(w, false)), ...hostPanelView().workers.map((w) => one(w, true))];
  const rank = { waiting: 0, working: 1, ready: 2, done: 3, stopped: 4 } as Record<string, number>;
  return { working: all.filter((w) => w.state === 'working').length, waiting: all.filter((w) => w.state === 'waiting').length, list: all.sort((a, b) => rank[a.state]! - rank[b.state]! || b.at.localeCompare(a.at)).slice(0, 4).map(({ at: _at, ...w }) => w) };
}

function approvalsNow() {
  // What Kriya's window shows too. One of an app of the OS view (`app`) is answered there (universe.ts), where all its words are;
  // a Companion one is asked in Companion's own window.
  const list = store.state.approvals.filter((a) => a.status === 'pending' && !a.companion);
  return { count: list.length, list: list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5).map((a) => ({ id: a.id, title: short(a.title, 200), details: short(a.details, 300), warned: !!a.warnings?.length || !!a.list?.length, ...(a.universe ? { app: true } : {}) })) };
}

const autosNow = () => ({
  list: automations.listAutomations().filter((a) => !a.paused && a.nextRunAt).sort((a, b) => a.nextRunAt!.localeCompare(b.nextRunAt!)).slice(0, 3).map((a) => ({ id: a.id, name: short(a.name, 80), at: a.nextRunAt })),
});

/** The music that is open on Kriya's canvas: its page plays it and tells its state (tools/music-player). */
function playingNow() {
  const item = store.state.canvas.items.filter((i) => !i.closed && i.kind === 'tool' && i.tool === 'music-player').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const s = (item?.state ?? null) as { tracks?: { title?: string; artist?: string }[]; index?: number; playing?: boolean } | null;
  const t = s?.tracks?.[s.index ?? 0];
  return item && t ? { item: item.id, title: short(t.title, 120), artist: short(t.artist, 120), playing: !!s!.playing, index: s!.index ?? 0, count: s!.tracks!.length } : null;
}

let usageAt = 0;
let usage: RateLimits | null = null;
/** What Claude Code says of the plan's limits; null: another engine, or a sign-in that has none. */
async function usageNow() {
  if (Date.now() - usageAt < 10_000) return usage;
  usageAt = Date.now();
  usage = await masterView().then((m) => m.rateLimits ?? null, () => null);
  return usage;
}

// The machine Kriya runs on, by its own sensors (Linux: the kernel's, and nvidia-smi for the graphics chip). A Mac and
// Windows tell them to nobody without extra rights: no widget there.
interface Heat {
  gpu: number[];
  cpu: number[];
}
const heat: Heat = { gpu: [], cpu: [] };
const HEAT_MS = 10_000;
let heatAt = 0;
let heating: Promise<void> | null = null;
let noSmi = false;
export function kernelHeat(dir = '/sys/class/thermal'): number | null {
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /^thermal_zone\d+$/.test(n));
  } catch {
    return null;
  }
  const got = names.map((n) => {
    try {
      return Number(fs.readFileSync(path.join(dir, n, 'temp'), 'utf8')) / 1000;
    } catch {
      return NaN;
    }
  }).filter((t) => t > 5 && t < 130);
  return got.length ? Math.round(Math.max(...got)) : null;
}
const gpuHeat = () => new Promise<number | null>((ok) => {
  if (noSmi) return ok(null);
  execFile('nvidia-smi', ['--query-gpu=temperature.gpu', '--format=csv,noheader,nounits'], { timeout: 4000 }, (e, out) => {
    if ((e as NodeJS.ErrnoException | null)?.code === 'ENOENT') noSmi = true;
    const t = e ? [] : out.split('\n').map((l) => l.trim()).filter(Boolean).map(Number).filter(Number.isFinite);
    ok(t.length ? Math.max(...t) : null);
  });
});
async function heatNow() {
  if (process.platform !== 'linux') return null;
  if (Date.now() - heatAt > HEAT_MS) {
    heatAt = Date.now();
    heating = gpuHeat().then((g) => {
      const c = kernelHeat();
      if (g !== null) heat.gpu = [...heat.gpu, g].slice(-30);
      if (c !== null) heat.cpu = [...heat.cpu, c].slice(-30);
    });
  }
  await heating;
  return heat.gpu.length || heat.cpu.length ? heat : null;
}

export async function widgets() {
  const [u, h] = await Promise.all([usageNow(), heatNow()]);
  const playing = playingNow();
  // `tools`: changes when a tool is installed, renamed, given another size or removed; the page then asks for its icons again.
  return { tools: toolApps().map((t) => `${t.slug}:${t.name}:${t.window ? Object.values(t.window).join('x') : ''}`).join('|'), clock: {}, workers: workersNow(), approvals: approvalsNow(), autos: autosNow(), gemini: engineUsage.view('agy'), codex: engineUsage.view('codex'), ...(u ? { usage: u } : {}), ...(h ? { heat: h } : {}), ...(playing ? { playing } : {}) };
}

/** Play, pause, next and previous: the state the music's page follows, as the canvas itself sets it. */
function music(b: any) {
  const now = playingNow();
  if (!now || now.item !== b?.item) throw new UniverseError(409, 'gone', 'The music is not open any more.');
  const by = b.by === 1 || b.by === -1 ? b.by : 0;
  if (!by && typeof b.playing !== 'boolean') throw new UniverseError(400, 'bad_request', 'playing: true or false, or by: 1 or -1');
  canvas.setState(now.item, by ? { index: (now.index + by + now.count) % now.count, playing: true } : { playing: b.playing }, 'ui');
  return { playing: playingNow() };
}

export const route: Route = async (req: http.IncomingMessage, res, url, _who, json, readJson) => {
  const call = `${req.method} ${url.pathname.slice('/api/os/desk'.length)}`;
  if (call === 'GET /state') return json(res, 200, state()), true;
  if (call === 'GET /widgets') return json(res, 200, await widgets()), true;
  if (call === 'POST /view') return json(res, 200, setView((await readJson(req, 4096))?.view)), true;
  if (call === 'POST /music') return json(res, 200, music(await readJson(req, 4096))), true;
  if (call === 'POST /layout') {
    f.layout = cleanLayout(await readJson(req, 64 * 1024), f.layout);
    save();
    return json(res, 200, { layout: f.layout }), true;
  }
  return false;
};
