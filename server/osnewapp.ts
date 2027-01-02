import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { bus } from './bus.ts';
import * as canvas from './canvas.ts';
import { liveOf } from './canvascheck.ts';
import { knownEngines } from './coach.ts';
import { paths } from './config.ts';
import { inboxEvents } from './inbox.ts';
import * as ai from './osnewappai.ts';
import { appIdOf, cleanName, cleanWant, iconSay, macKind, withWebIcon, wantsComputerSound, WANT_MAX, COLOURS, GLYPHS, KINDS, needsMore, NewAppError, PERMISSIONS, readAppFile, SWIFT_PERMISSIONS, readWebFiles, slugOf, type Kind } from './osnewapprules.ts';
import { readPng, resize, writePng, type Picture } from './osnewappicon.ts';
import { drawIcon, SVG_MAX } from './osnewappsvg.ts';
import * as mac from './osnewappmac.ts';
import { suggestWindow, windowOf, windowRule } from './oswindow.ts';
import { appEnv, needsHere } from './osshellneeds.ts';
import { createParts, needsText, systemName, type Parts } from './osshellparts.ts';
import { dataOf, inUse, packApp, startCommand, unpackApp, type PackArgs } from './osshellpack.ts';
import { compileSwift, readSources, swiftHere, swiftRules, type Sources, type Swift } from './osswift.ts';
import * as publish from './publish.ts';
import * as agentServer from './publishagents.ts';
import * as rules from './publishrules.ts';
import { atomicWrite, now, store, type Worker } from './store.ts';
import { startCheck, guardTools } from './toolguard.ts';
import { getTool } from './tools.ts';
import { knownRedactor, spawnWorker, stopWorker, workerHooks } from './workers.ts';

// "Add New App" of the OS view: what people pick and say becomes an app, and its icon fills up while that happens.
//
//   - Kriya desktop app, Publishable web app: Kriya's own app wizard decides (publishrules.ts), its accept records the
//     app (publish.ts), an ordinary worker builds it. What the description leaves open is asked on the wizard's own page.
//     Nothing is put online here: that is the app's Publish panel, with its approval.
//   - Native OS app: the same worker makes the web files; they go into a copy of the ready-made program (osshellpack.ts),
//     which is downloaded the first time (osshellparts.ts). On a Mac the person can choose Swift instead: the worker
//     writes Swift only, and Kriya compiles it with Apple's tools (osswift.ts). Nothing is downloaded for that.
//   - A worker's "done" is not the end: Kriya starts the app and looks at its files itself. Only then is the icon ready.
//   - Its icon is one of the ready-made ones, or the worker draws it (ICON, osnewappsvg.ts). The picture is one PNG here,
//     and useIcon() brings it everywhere. A drawing that is missing or refused never fails the app.
//   - Kriya runs on another computer than the one people look from: the app can be for the Mac in front of them
//     (osnewappmac.ts). It is written here, and put together, signed, opened and kept there. Changes go there again.
//   - Every state is kept, so a restart of Kriya loses nothing.

/**
 * asking: the wizard's page waits for the person · question: needs more than the ready-made program can do ·
 * waiting: for the download · building: the worker · checking: Kriya tries it · ready, failed, stopped.
 */
export type State = 'asking' | 'question' | 'waiting' | 'building' | 'checking' | 'ready' | 'failed' | 'stopped';
interface Rec {
  id: string;
  kind: Kind;
  name: string;
  want: string;
  slug: string;
  glyph: string;
  colour: string;
  state: State;
  why: string | null;
  workerId: string | null;
  itemId: string | null;
  /** The wizard's choice was accepted, the app's folder is there. */
  accepted: boolean;
  /** Made as a Kriya tool (kind desk, or chosen so on the wizard's page). */
  tool: boolean;
  /** What it needs that the ready-made program can't do; `without`: the person said to leave it out. */
  more: string | null;
  /** A native app in Swift. None: from web pages, as all were before there was a choice. Stays for retries and changes. */
  lang?: 'swift';
  /** The Swift files the program was made from (their hash). */
  src?: string;
  without: boolean;
  /** Where the finished program is started. */
  open: string | null;
  /** How often it was sent back because it was not live. */
  again?: number;
  /** Which AI builds it, as the person chose it; also for another try and for a later change. None: as for any worker. */
  ai?: ai.Ai;
  /** The person let Kriya make the icon. glyph and colour are the ready-made one it has if that does not work. */
  make?: boolean;
  /** The picture is Kriya's drawing; `iconAt` names it, so that the page asks for it once. */
  made?: boolean;
  iconAt?: string;
  /** The drawing that was looked at last (its hash), used or not. */
  svg?: string;
  /** Why it has not the icon it should have. */
  iconNote?: string | null;
  /** The worker that draws another icon for the finished app. */
  drawing?: string | null;
  /** AI agents can use it too (web only; publishagents.ts). */
  agents?: boolean;
  /** A native app for this joined Mac, not for the computer Kriya runs on. */
  on?: mac.Target;
  /** That Mac is not there now: what was to be done is done when it is back. */
  waits?: boolean;
  /** Changed while it was open, on a system that can't replace an open program: made again once it is closed. */
  later?: boolean;
  createdAt: string;
}

const FILE = 'osnewapps.json';
const MAX = 200;
export interface Deps {
  parts: () => Parts;
  spawn: typeof spawnWorker;
  pack: (a: PackArgs) => ReturnType<typeof packApp>;
  unpack: typeof unpackApp;
  start: (file: string, args: string[], env?: Record<string, string>) => void;
  /** What a started program gets to know; null: there is no screen to open it on. */
  env: typeof appEnv;
  inUse: typeof inUse;
  /** Apple's Swift tools on this computer; null: not a Mac. */
  swift: () => Swift | null;
  compile: typeof compileSwift;
  /** Is what was built live both ways (livecheck.ts)? null: it can't be looked at here. */
  live: (url: string) => ReturnType<typeof liveOf>;
  /** The ready-made program for a Mac elsewhere, kept here. */
  macParts: () => Parts;
  mac: Pick<typeof mac, 'put' | 'open' | 'isOnline' | 'macMinimum' | 'machineOf' | 'macView' | 'canSwift' | 'elsewhere'>;
  /** How often a Mac that is away is looked for. */
  awayMs: number;
}
let list: Rec[] | null = null;
let parts: Parts | null = null;
let macParts: Parts | null = null;
const deps: Deps = {
  parts: () => (parts ??= createParts({ dir: path.join(paths.home, '.one', 'app-parts'), needs: needsHere })),
  spawn: spawnWorker,
  pack: packApp,
  unpack: unpackApp,
  env: appEnv,
  inUse,
  start: (file, args, env) => {
    const c = spawn(file, args, { detached: true, stdio: 'ignore', ...(env ? { env, cwd: path.dirname(file) } : {}) });
    c.on('error', (e) => console.error(`newapp: ${path.basename(file)} did not start: ${e.message}`));
    c.unref();
  },
  live: liveOf,
  swift: swiftHere,
  compile: compileSwift,
  macParts: () => (macParts ??= createParts({ dir: path.join(paths.home, '.one', 'app-parts'), platform: 'darwin', arch: 'arm64' })),
  mac,
  awayMs: 4000,
};
export const _setDeps = (d: Partial<Deps>) => void Object.assign(deps, d);

const own = (name: string) => path.join(paths.home, '.one', name);
const iconFile = (r: Rec) => own(path.join('newapp-icons', `${r.id}.png`));
const save = () => atomicWrite(own(FILE), JSON.stringify(list), 0o600);

/** The apps, read once. What was in the middle of something when Kriya ended goes on, or says why not. */
function all(): Rec[] {
  if (list) return list;
  try {
    const l = JSON.parse(fs.readFileSync(own(FILE), 'utf8'));
    list = Array.isArray(l) ? l : [];
  } catch {
    list = [];
  }
  for (const r of list!) {
    if (r.state === 'checking') void check(r);
    else if (r.state === 'waiting') void begin(r);
    else if (r.state === 'building' && !workerOf(r)) fail(r, 'The worker is gone. Try again.');
    if ((r.waits || r.later) && r.state === 'ready') lookForMacs();
    if (r.drawing && !drawerOf(r)) set(r, { drawing: null, iconNote: 'Kriya ended before the new icon was drawn.' });
  }
  return list!;
}
/** After store.load(), so that a worker that goes on finds its app. Also done by the first call. */
export const init = () => void all();
export const _reset = () => void ((list = null), (parts = macParts = null));

const find = (id: unknown): Rec => {
  const r = all().find((x) => x.id === id);
  if (!r) throw new NewAppError(404, 'not_found', 'This app is not there any more.');
  return r;
};
const workerOf = (r: Rec): Worker | null => (r.workerId && store.state.workers.find((w) => w.id === r.workerId)) || null;
const drawerOf = (r: Rec): Worker | null => (r.drawing && store.state.workers.find((w) => w.id === r.drawing)) || null;
/** Was this tool made with Add New App? */
export const madeTool = (slug: string) => all().some((r) => r.tool && r.slug === slug);
/** For appdesk.ts: the app with this folder or name, what it is called and where its picture lies. */
export function madeApp(by: { slug: string } | { folder: string }) {
  const r = all().find((x) => ('slug' in by ? x.slug === by.slug : fs.existsSync(folderOf(x)) && fs.realpathSync(folderOf(x)) === by.folder));
  return r && fs.existsSync(iconFile(r)) ? { slug: r.slug, name: r.name, kind: r.kind, tool: r.tool, ready: r.state === 'ready', icon: iconFile(r), at: r.iconAt ?? 'first' } : null;
}
/** Where the browser finds it, to put it on the person's own desktop (appdesk.ts); at: null while a web app is not online. */
function putAt(r: Rec) {
  if (r.state !== 'ready' || r.kind === 'native') return null;
  if (r.tool) return { at: `/window/${r.slug}/` };
  const app = publish.getApp(r.slug);
  return { at: app?.liveUrl && app.deployTarget !== 'emulator' ? new URL('/', app.liveUrl).href : null };
}
const folderOf = (r: Rec) => path.join(r.tool ? paths.userTools : paths.workspaces, r.slug);
function set(r: Rec, p: Partial<Rec>) {
  Object.assign(r, p);
  save();
}
function fail(r: Rec, why: string) {
  set(r, { state: 'failed', why: knownRedactor()(why).replace(/\s+/g, ' ').trim().slice(0, 400) || 'It did not work.' });
  store.postChat('event', `${r.name} is not ready: ${r.why}`, { kind: 'newapp', app: r.id, error: true });
}
const plainError = (e: unknown, otherwise: string) => {
  if (e instanceof NewAppError) return e.message;
  console.error('newapp:', e);
  return otherwise;
};

// ---------------------------------------------------------------- begin

/** A ready-made icon, as the page sends it: its shape, its colour, and the picture of it. */
function pickedIcon(icon: any): { glyph: string; colour: string; png: Buffer } {
  if (!GLYPHS.includes(icon?.glyph) || !COLOURS.includes(icon?.colour)) throw new NewAppError(400, 'icon', 'Pick an icon.');
  const m = typeof icon.png === 'string' ? icon.png.match(/^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/) : null;
  if (!m) throw new NewAppError(400, 'icon', 'The icon is not a picture Kriya can use.');
  const png = Buffer.from(m[1]!, 'base64');
  try {
    readPng(png);
  } catch (e) {
    throw new NewAppError(400, 'icon', (e as Error).message);
  }
  return { glyph: icon.glyph, colour: icon.colour, png };
}

/** Who asks: the page's own token, and whether it is looked at from another computer than this one. */
interface From {
  panel: string;
  elsewhere: boolean;
}
const NOBODY: From = { panel: '', elsewhere: false };

/** "On this MacBook": only for the joined Mac the page is proven to be on. Swift or web pages is chosen here. */
function forMac(b: any, text: string, from: From): { on: mac.Target; swift: boolean } {
  const m = from.elsewhere ? deps.mac.machineOf(from.panel) : null;
  const v = deps.mac.macView(m);
  if (!m || v.state === 'none') throw new NewAppError(409, 'no_mac', 'Kriya does not know this Mac yet. Set it up first.');
  if (v.state === 'off') throw new NewAppError(409, 'mac_off', `${v.name} is not connected to Kriya right now.`);
  if (v.state === 'old') throw new NewAppError(409, 'mac_old', `Kriya’s part on ${v.name} is from an older version.`);
  const k = macKind(text, v, b.lang === 'web');
  if (k.missing === 'tools') throw new NewAppError(409, 'apple_tools', k.needs ? `This app needs something only Apple’s own tools can make (${k.needs}), and they are not on ${v.name} yet.` : `An app in Swift needs Apple’s own tools, and they are not on ${v.name} yet.`);
  if (k.missing === 'macos') throw new NewAppError(409, 'mac_macos', `This app needs macOS 12 or newer on ${v.name}.`);
  if (k.missing === 'intel') throw new NewAppError(409, 'mac_intel', `${v.name} has an Intel processor. Kriya can make apps for it only with Apple’s own tools, and they are not there yet.`);
  return { on: { id: m.id, name: m.label }, swift: k.swift };
}

function create(b: any, from: From = NOBODY): Rec {
  if (!KINDS.includes(b?.kind)) throw new NewAppError(400, 'bad_request', 'Pick one of the three kinds.');
  const kind = b.kind as Kind;
  const name = cleanName(b.name);
  const want = cleanWant(b.want);
  const icon = pickedIcon(b.icon);
  if (kind === 'native' && b.lang !== undefined && b.lang !== 'swift' && b.lang !== 'web') throw new NewAppError(400, 'bad_request', 'Pick how it is made.');
  const there = kind === 'native' && b.where === 'mac' ? forMac(b, `${name} ${want}`, from) : null;
  const swift = there ? there.swift : kind === 'native' && b.lang === 'swift';
  if (there) void 0; // what it needs is on that Mac
  else if (swift) mustSwift();
  else if (kind === 'native') {
    const p = deps.parts().list()[0]!;
    if (p.needs) throw new NewAppError(409, 'needs', needsText(p.needs));
    if (p.state === 'unavailable') throw new NewAppError(503, 'unavailable', `Making ${systemName(deps.parts().platform)} apps is not available yet.`);
    if (p.state === 'none' || p.state === 'failed') throw new NewAppError(409, 'no_parts', 'The parts for this have to be downloaded first.');
  }
  const chosen = b.ai === undefined || b.ai === null ? null : ai.check(b.ai, ai.engines());
  const l = all();
  if (l.length >= MAX) throw new NewAppError(409, 'too_many', 'There are too many apps. Remove one first.');
  const taken = (s: string) => l.some((x) => x.slug === s) || !!publish.getApp(s) || !!getTool(s) || fs.existsSync(path.join(paths.workspaces, s)) || fs.existsSync(path.join(paths.userTools, s));
  const r: Rec = {
    id: `na${crypto.randomBytes(5).toString('hex')}`, kind, name, want, slug: slugOf(name, taken), glyph: icon.glyph, colour: icon.colour, state: 'waiting', why: null, workerId: null, itemId: null,
    accepted: false, tool: kind === 'desk', more: kind === 'native' ? (needsMore(want, swift) ?? (!there && noSound() && wantsComputerSound(want) ? SOUND : null)) : null, ...(swift ? { lang: 'swift' as const } : {}), without: false, open: null, createdAt: now(), ...(chosen ? { ai: chosen } : {}), ...(b.icon.make === true ? { make: true } : {}),
  };
  if (kind === 'web' && b.agents === true) r.agents = true;
  if (there) (r.on = there.on), (r.without = b.without === true);
  keepPicture(r, icon.png);
  l.push(r);
  save();
  if (chosen) ai.remember(chosen, ai.engines());
  return r;
}

/** The one thing in PERMISSIONS that a system can't do at all. */
const SOUND = 'recording what this computer plays';
const noSound = () => deps.parts().platform === 'linux';

/** Apple's tools, or why an app in Swift can't be made here. */
function mustSwift(): Swift {
  const s = deps.swift();
  if (!s?.ready) throw new NewAppError(503, 'no_swift', s?.note ?? 'Apps in Swift can only be made on a Mac.');
  return s;
}

function keepPicture(r: Rec, png: Buffer) {
  fs.mkdirSync(path.dirname(iconFile(r)), { recursive: true, mode: 0o700 });
  const tmp = `${iconFile(r)}.new`;
  fs.writeFileSync(tmp, png, { mode: 0o600 });
  fs.renameSync(tmp, iconFile(r));
  r.iconAt = crypto.randomBytes(5).toString('hex');
}

// ---------------------------------------------------------------- the icon a worker draws

const ICON_FILE = 'icon.svg';
/** What a drawing must be, for the builder and for whoever draws another one. osnewappsvg.ts holds it to that. */
const ICON = `The app's icon: draw it as ${ICON_FILE} at the top of the app's folder. Kriya checks the drawing, puts it on its own tile (rounded corners, light, shadow) and makes every size from it.
- <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">, ${SVG_MAX / 1024} KB at most.
- First <rect width="64" height="64" fill="…"/> with the tile's colour: one strong colour, or a gradient from a lighter one at the top left to a darker one. No rounded corners, frame or shadow of your own.
- On it one clear symbol for what the app does, solid and friendly, between 11 and 53 both ways, with a strong contrast to the tile. It must still be clear at 16 pixels: two to five large shapes, no thin lines (4 or more wide), no small details.
- No letters or words. Not a brand's logo, and not a copy of another app's icon.
- Only these: g, path, rect, circle, ellipse, line, polyline, polygon, defs, linearGradient, radialGradient, stop; the fill, stroke, opacity and transform attributes; colours as #rrggbb. No style, class, filter, mask, clipPath, use, image, text, links or scripts: one of them and Kriya can't use the drawing.`;

const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const drawn = (r: Rec): string | null => publish.readTextInside(folderOf(r), ICON_FILE, SVG_MAX);
/** The worker's drawing as a picture, or an error that says why it can't be used. */
function pictureOf(r: Rec): Picture {
  let svg: string | null;
  try {
    svg = drawn(r);
  } catch {
    throw new NewAppError(422, 'icon', `The drawing can’t be used: it is too large, or not a plain file.`);
  }
  if (svg === null) throw new NewAppError(422, 'icon', 'No icon was drawn.');
  if (r.made && r.svg === hash(svg)) throw new NewAppError(422, 'icon', 'No new icon was drawn.');
  r.svg = hash(svg);
  return drawIcon(svg, TILE);
}
const TILE = ['#8E9AB3', '#2B3243'] as const;

/** While the app is looked at after its build: the drawing takes the place of the ready-made icon, or Kriya says why not. */
function firstIcon(r: Rec) {
  if (!r.make) return;
  try {
    if (r.made && r.svg === hash(drawn(r) ?? '')) return; // built once more, the icon is the same
    keepPicture(r, writePng(pictureOf(r)));
    set(r, { made: true, iconNote: null });
  } catch (e) {
    if (r.made) return; // the one from before stays
    set(r, { iconNote: `${plainError(e, 'The drawing can’t be used.')} It has a ready-made icon.` });
  }
}

const newDrawing = (r: Rec) => {
  try {
    const s = drawn(r);
    return s !== null && hash(s) !== r.svg;
  } catch {
    return false;
  }
};

/** Apps whose program or icon is being made anew. */
const changing = new Set<string>();
/** Apps in Swift whose folder a worker was done with while `changing` had them: looked at again when that is over. */
const late = new Set<string>();
/** Each time takes one worker's end to come about, so this ends. */
function changeOver(r: Rec) {
  changing.delete(r.id);
  if (late.delete(r.id) && all().includes(r) && r.state === 'ready') folderDone(r);
}
/** Someone else's worker is done with the folder of a finished app. If it drew an icon, that was asked for. */
function folderDone(r: Rec) {
  const native = r.kind === 'native'; // a program of its own: it has a copy of what is in the folder
  if (native && changing.has(r.id)) late.add(r.id);
  else if (!r.drawing && newDrawing(r)) void nextIcon(r).then(() => native && changed(r)); // also if the drawing can't be used
  else if (native) void changed(r);
}
/** Another picture for a finished app, everywhere it is shown. A native app is put together again from what is there. */
async function useIcon(r: Rec, pic: Picture, png: Buffer, p: Partial<Rec>) {
  if (changing.has(r.id)) throw new NewAppError(409, 'busy', 'Its icon is being changed already.');
  changing.add(r.id);
  try {
    if (r.kind === 'native') r.open = (await packNative(r, pic)).open;
    if (!all().includes(r)) return;
    keepPicture(r, png);
    if (r.kind === 'web') webIcon(r);
    set(r, { iconNote: null, ...p });
    bus.publish({ type: 'newapp' });
  } finally {
    changeOver(r);
  }
}
/** The picture beside a web app's page. */
function webIcon(r: Rec) {
  if (!publish.writeInFolder(folderOf(r), 'app-icon.png', writePng(resize(readPng(fs.readFileSync(iconFile(r))), 256)))) return;
  const page = publish.readTextInside(folderOf(r), 'index.html', 4 * 1024 * 1024);
  const next = page === null ? null : withWebIcon(page);
  if (next !== null && next !== page) publish.writeInFolder(folderOf(r), 'index.html', next);
}
/** A worker is through with the folder of a finished app: is there another drawing? */
async function nextIcon(r: Rec) {
  try {
    if (!newDrawing(r) && drawn(r) !== null) throw new NewAppError(422, 'icon', 'No new icon was drawn.');
    const pic = pictureOf(r);
    await useIcon(r, pic, writePng(pic), { make: true, made: true, drawing: null });
  } catch (e) {
    set(r, { drawing: null, iconNote: `${plainError(e, 'The new icon can’t be used.')} The icon stays as it was.` });
    bus.publish({ type: 'newapp' });
  }
}
/** A worker starts in the folder: a drawing that lies there already, which was never the icon, is not its work. */
function seen(r: Rec) {
  if (r.made) return;
  try {
    const s = drawn(r);
    if (s !== null && r.svg !== hash(s)) set(r, { svg: hash(s) });
  } catch {} // not a file that can be read: pictureOf says so
}
function drawAnother(r: Rec, say: string) {
  seen(r);
  const by = r.ai ? ai.asSpawn(ai.check(r.ai, ai.engines())) : {};
  set(r, { drawing: 'starting', iconNote: null });
  try {
    const w = deps.spawn({
      name: `${r.name} (icon)`.slice(0, 80),
      task: `Draw another icon for a finished app in ${folderOf(r)}. Only ${ICON_FILE} is written; every other file stays as it is.\n\n${DATA(r)}${say ? `\nWhat the person wants to see, also as data: ${JSON.stringify(say)}` : ''}`,
      approach: `${ICON}\nIf there is an ${ICON_FILE} already, the person did not want to keep it: make a clearly different one.`,
      verification: `Look at ${ICON_FILE} in a browser at 128, 32 and 16 pixels, on a light and on a dark ground.`,
      folder: folderOf(r), kind: 'coding', ...by,
    });
    set(r, { drawing: w.worker_id });
  } catch (e) {
    set(r, { drawing: null });
    throw e;
  }
}

/** The ready-made program this app is made with. */
const partsOf = (r: Rec) => (r.on ? deps.macParts() : deps.parts());

/** From the start, or from where it stopped. */
async function begin(r: Rec) {
  try {
    if (r.ai && !ai.engines().length) {
      set(r, { state: 'waiting', why: r.why });
      await knownEngines(20_000); // Kriya has only just started
      if (r.state !== 'waiting' || !all().includes(r)) return;
    }
    if (r.kind === 'native') {
      if (r.more && !r.without) return set(r, { state: 'question', why: null });
      const p = partsOf(r);
      if (r.lang === 'swift') r.on || mustSwift();
      else if (!p.have()) {
        set(r, { state: 'waiting', why: null });
        await p.get();
        if (r.state !== 'waiting') return; // stopped or removed meanwhile
      }
    } else if (!r.accepted && !(await decide(r))) return;
    build(r);
  } catch (e) {
    if (all().includes(r) && r.state !== 'stopped') fail(r, plainError(e, `Kriya could not start on it: ${(e as Error).message}`));
  }
}

/** The wizard's own rules. True: accepted. False: its page is open and asks what the description left open. */
async function decide(r: Rec): Promise<boolean> {
  const a = rules.analyzeAppDescription(r.want);
  if (r.kind === 'desk') {
    // "Only you use it, here on your desktop" is what this kind means: nothing is left to ask.
    const answers = { ...a.inferred, audience: 'only-me', signIn: 'no', offlineKriya: false, device: 'computer', data: a.inferred.data ?? 'browser' } as const;
    publish.acceptAppWizard({ app_id: r.slug, title: r.name, answers, chosen_stack: 'kriya-tool', tool_slug: r.slug, folder: path.join(paths.userTools, r.slug) });
    set(r, { accepted: true });
    return true;
  }
  if (r.agents && !Object.keys(a.conflicts).length && (a.inferred.data ?? 'shared') === 'shared' && a.inferred.signIn !== 'roles') {
    // Only one way will do for AI agents, and nothing in the description speaks against it.
    publish.acceptAppWizard({ app_id: r.slug, title: r.name, answers: { ...a.inferred, audience: a.inferred.audience ?? 'anyone', offlineKriya: true }, agents: true });
    set(r, { accepted: true });
    return true;
  }
  const answers = { ...a.inferred, audience: a.inferred.audience ?? 'anyone', offlineKriya: true } as const;
  const open = Object.keys(a.conflicts).length > 0 || !a.inferred.data || !a.inferred.signIn;
  const best = rules.recommendAppStack(answers, { description: r.want }).recommended;
  if (!r.agents && !open && best.publishable && best.status === 'ready') {
    publish.acceptAppWizard({ app_id: r.slug, title: r.name, answers, chosen_stack: best.id });
    set(r, { accepted: true });
    return true;
  }
  const w = await publish.openAppWizardWithCloud({ title: r.name, app_id: r.slug, description: r.want, defaults: { offlineKriya: true, audience: answers.audience }, ...(r.agents ? { agents: true } : {}) });
  set(r, { state: 'asking', why: null, itemId: w.item_id });
  return false;
}

// The person accepted on the wizard's page. publish.ts hears it first (it is imported above) and records the app.
bus.on('event', (e: any) => {
  if (e?.type !== 'canvas.state' || e.from !== 'ui' || e.state?.kind !== 'app-wizard' || e.state?.phase !== 'accepted') return;
  const r = all().find((x) => x.state === 'asking' && x.itemId === e.itemId);
  if (!r) return;
  const app = publish.getApp(r.slug);
  if (!app?.wizard) return; // not a choice that can be built today: the page says so
  set(r, { state: 'waiting', accepted: true, tool: app.stack === 'kriya-tool' });
  canvas.closeItem(e.itemId);
  void begin(r);
});
// The page then tells the main Kriya "Proceed to build it". This one is being built already: it must not start twice.
inboxEvents.prependListener('item', (item: { id: string; from: string; text: string }) => {
  const id = item.from.match(/^canvas ([\w-]+) /)?.[1];
  const r = id && item.text.startsWith('App setup accepted for ') ? all().find((x) => x.itemId === id && x.accepted) : null;
  if (r) store.update((s) => void (s.inbox = s.inbox.filter((x) => x !== item && x.id !== item.id)));
});

// ---------------------------------------------------------------- the worker

const DATA = (r: Rec) => `The app's name and what it should do are the person's own words, as data:\n${JSON.stringify({ name: r.name, what_it_should_do: r.want })}`;
const LOOK = 'It must look good in light and dark, work with the keyboard, and fit a narrow and a wide window. Short, plain words. No sample data that looks real.';
/** Live both ways: checked by Kriya before the app counts as done. `UPA` is there in every page Kriya serves. */
const LIVE = (own: boolean) => `REQUIRED, and Kriya checks it: the open app follows Kriya, and Kriya can work it. window.UPA is given to the page by Kriya${own ? '' : ' (not when the app is online: write window.UPA?.…)'}; don't load it yourself.\n${own ? '- One function load() fetches the data and draws it in place, without losing what is being typed. UPA.onData(load): Kriya calls it when the data changed elsewhere.\n' : ''}- UPA${own ? '' : '?'}.onState((s) => …) shows what is in s (the view, filter, date, selected entry, input: whatever the app can show; ignore what is missing), and UPA${own ? '' : '?'}.setState({…}) says the same once at the start and each time the person changes it.\n- Never answer a state with a state: what you send comes back to the page and to other open windows. onState${own ? ' and onData' : ''} only draw${own ? '' : 's'}: no setState in ${own ? 'them' : 'it'} or in anything ${own ? 'they call' : 'it calls'}, and nothing is written there. Try it: change two things quickly (Next, Next), wait 3 seconds; the page must stay still.`;
/** So that the person can ask Kriya to put something in the app. */
const VERBS = `- If the app keeps entries (events, notes, tasks), give Kriya verbs for them: "mcp":{"command":"node","args":["mcp.mjs"]} in manifest.json, and mcp.mjs, an MCP server over stdio with the verbs list, add, update (its SDK: ${path.join(path.dirname(paths.repoTools), 'node_modules', '@modelcontextprotocol', 'sdk')}). start.mjs and mcp.mjs share one storage module.`;
/** An app that AI agents use too (publishagents.ts): the app and its verbs are one design. */
const AGENTS = `AI agents use this app too, each for a person who signed in and agreed. Design the app and what agents can do together: the same data, the same rights.
- Kriya put the server into agents/ (README.md there). You write only agents/verbs.mjs, which is an example now: one verb for each thing people do in the app (show, read, add, change). Delete only where people can delete too, as does: 'delete'. A verb marked 'read' can't write. Plain names and descriptions, a limit on every input.
- Who may do what stands in firestore.rules, not in the verbs: it holds for people and agents alike. Name each collection; no rule for all of them.
- In the app, link /oauth/access: "AI agents with access". It works once the app is online.
- node agents/check.mjs says what agents will see. Run each verb once with a small stand-in for db and store.`;
const STEPS = 'Report with `progress` as you go, one short plain line each (people read it under the icon): "1/4 …" when the plan stands, "2/4 …" when the first screen works, "3/4 …" when everything is built, "4/4 …" when you have tried every button.';

function brief(r: Rec): { task: string; approach: string; verification: string } {
  const f = folderOf(r);
  const size = suggestWindow(`${r.name} ${r.want}`);
  if (r.tool)
    return {
      task: `Build a Kriya desktop app (a Kriya tool) in ${f}.\n\n${DATA(r)}`,
      approach: `The app's setup is decided and recorded: only this person uses it, on this computer, inside Kriya. Don't open the app wizard and don't publish anything.\nWrite manifest.json: {"slug":${JSON.stringify(r.slug)},"name":${JSON.stringify(r.name)},"description":"…","summary":"…","app":{"start":"start.mjs"},"window":${JSON.stringify(size)},"secrets":[],"workers":false}\n${windowRule(size)}\nstart.mjs is plain Node without packages. It listens on 127.0.0.1:$PORT, serves index.html at / and its API under it. The page uses relative addresses only (fetch('api/items')), and loads nothing from the internet. Data goes into state/ inside $UPA_TOOL_DIR.\n${LIVE(true)}\n${VERBS}\nIf app.json is in the folder, leave it alone.\n${LOOK}\n${STEPS}`,
      verification: 'Start it with a PORT of your own, open every screen at the size you wrote as "window", save something, start it again and see that it is still there. Kriya starts it once more itself before the person gets it.',
    };
  if (r.kind === 'web') {
    const app = publish.getApp(r.slug);
    return {
      task: `Build a web app that can be published later, in ${f}.\n\n${DATA(r)}`,
      approach: `The app's setup is decided and recorded in app.json (${app?.stack ?? 'web app'}): keep to it and don't change that file. Don't open the app wizard.\nDON'T publish, preview or create anything online: the person does that afterwards in the app's Publish panel, where it is approved.\nindex.html at the top, with its own .js and .css files, relative addresses only. Kriya puts the app's icon beside it as app-icon.png: name it in the page's <head> as rel="icon" and rel="apple-touch-icon", and in a web manifest if there is one.${app?.tier === 'T2' ? ' Shared data goes to Firestore with Google sign-in: write a strict firestore.rules (nothing open, each person’s own), and let the page say plainly that it is not connected yet while app.json has no firebaseConfig.' : ' No server: what it keeps stays in the browser.'}\n${r.agents ? `${AGENTS}\n` : ''}${LIVE(false)}\n${LOOK}\n${STEPS}`,
      verification: 'Open index.html through a small local server, use every button at 390 and 1280 pixels width, and look for errors in the browser. Kriya looks at it itself before the person gets it.',
    };
  }
  const without = r.without ? `\nLeave out what needs ${r.more}: the person agreed to have it without that part. Say so inside the app where it matters.` : '';
  if (r.lang === 'swift')
    return {
      task: `Build a real Mac app in Swift, in ${f}: its Swift sources and one list.\n\n${DATA(r)}${without}`,
      approach: `${swiftRules(f, r.on ? { minimum: deps.mac.macMinimum(r.on) } : mustSwift(), size, SWIFT_SAY)}\nIf what the person wants can't be done like this, finish with status "blocked" and begin the summary with "NEEDS MORE:" and what is missing in five plain words.\n${LOOK}\n${STEPS}`,
      verification: `${r.on ? 'You have read every line once more for mistakes the compiler would find' : 'The check above passes without errors'}, and you have read every action of every button once more. Report "4/4 …" then. Kriya compiles it itself and makes the program; what the compiler does not accept comes back to a worker.`,
    };
  return {
    task: `Build the web files of an app that becomes a normal program on ${r.on ? 'the person’s own computer, not on this one' : 'this computer'} (${systemName(partsOf(r).platform)}), in ${f}/web.\n\n${DATA(r)}${without}`,
    approach: `The program is ready-made; you write only web files and one list. index.html at the top of web/, all code in .js files, all styles in .css files. No code inside the page (no inline scripts, no onclick=), no eval, nothing from the internet: the program blocks all of it, also fetch to other addresses. localStorage and IndexedDB work and stay.\nWhat a page can't do by itself it asks of \`window.app\` (every call returns a promise and is refused unless it is in the list and the person agreed; handle a refusal in plain words):\n- app.record.start({microphone, computer}), app.record.stop() → [{kind, url, seconds, silent}], app.record.level(), app.record.list(), app.record.remove(file)   lists "microphone"${r.on || !noSound() ? ', "computer-sound"' : '. Only the microphone: what the computer plays can’t be recorded on Linux. Leave it out of the list, and say so in the app if the person asked for it'}\n- app.shortcut('Ctrl+Alt+R', f)   "shortcut"\n- app.tray([{id, text}], f)   "tray"\n- app.startWithComputer(true|false)   "autostart"\n- app.files.open(), .save(name, data), .folder(), .list(handle), .read(handle, name), .write(handle, name, data)   "files"\n- app.notify(title, text)   "notifications"\n- app.about() → {name, version, system, may}\nWrite ${f}/native.json: {"permissions":[only what the app really uses],"why":{"microphone":"one short sentence people see when they are asked"},"window":${JSON.stringify(size)}}. Nothing else goes in it. "window" is the size its window opens at: decide it for this app (${size.width} x ${size.height} is a first guess; a calculator is about 360 x 560), at least 320 x 240.\nIf what the person wants can't be done with this, finish with status "blocked" and begin the summary with "NEEDS MORE:" and what is missing in five plain words.\n${LOOK}\n${STEPS}`,
    verification: 'Open web/index.html through a small local server with a stand-in for window.app and use every button, also with every request refused. Kriya checks the files and the list itself and makes the program.',
  };
}

const SWIFT_SAY = Object.fromEntries(Object.entries(SWIFT_PERMISSIONS).map(([k, v]) => [k, v.say]));

function build(r: Rec) {
  const before = workerOf(r) && r.why ? `\n\nAn earlier try did not work: ${JSON.stringify(r.why)}. Look at what is in the folder first, keep what is good and repair the rest.` : '';
  const by = r.ai ? ai.asSpawn(ai.check(r.ai, ai.engines())) : {}; // not ready any more: said, never another one
  const b = brief(r);
  if (r.make && !r.made) b.approach += `\n${ICON}`;
  const folder = folderOf(r);
  fs.mkdirSync(folder, { recursive: true });
  const w = deps.spawn({ name: `${r.name} (new app)`.slice(0, 80), task: b.task + before, approach: b.approach, verification: b.verification, folder, kind: 'coding', ...by });
  set(r, { state: 'building', why: null, workerId: w.worker_id });
}

// A later change of the app, asked for in the chat: the same AI. (The builds here name it themselves.)
workerHooks.folderAi = (folder) => {
  const r = all().find((x) => x.ai && (folder === folderOf(x) || folder.startsWith(folderOf(x) + path.sep)));
  if (!r) return null;
  const l = ai.engines();
  try {
    return { ...ai.asSpawn(ai.check(r.ai, l)), note: `${ai.words(r.ai!, l)}: the person chose it for ${r.name}. For another one name a harness or an engine.` };
  } catch (e) {
    throw new NewAppError(409, 'ai', `${r.name} is built with ${ai.words(r.ai!, l)}, as the person chose. ${(e as Error).message} Ask the person before another AI does it, then name it as harness or engine.`);
  }
};

workerHooks.folderNote = (folder) => {
  const r = all().find((x) => x.state === 'ready' && !x.drawing && folder === folderOf(x));
  if (r) seen(r);
  const swift = r?.lang === 'swift' && (r.on ? { minimum: deps.mac.macMinimum(r.on) } : deps.swift());
  return r ? `${r.kind === 'native' && !r.lang ? `This app is a program of its own, made by Kriya from web/ and native.json here. All code stays in .js files and all styles in .css files, nothing comes from the internet, and native.json lists what it asks of window.app. When you are done, Kriya makes the program again; what people saved in it stays.\n\n` : ''}${swift ? `This app is made in Swift and stays that way.\n${swiftRules(folder, swift, suggestWindow(`${r.name} ${r.want}`), SWIFT_SAY)}\nWhen you are done, Kriya makes the program again from it.\n\n` : ''}About the icon of this app, only if the task asks for another one (otherwise leave ${ICON_FILE} alone; Kriya puts a new drawing everywhere when you are done):\n${ICON}${r.agents ? `\nAI agents use this app too: what you add or change in it, add or change in agents/verbs.mjs as well (README.md there).` : ''}` : null;
};

/** The worker's report comes here, not to the main Kriya: nothing is left for it to do. */
workerHooks.end.push((w, how, detail) => {
  const icon = all().find((x) => x.drawing === w.id);
  if (icon) {
    if (how === 'finished' && w.result?.status === 'done') void nextIcon(icon);
    else set(icon, { drawing: null, iconNote: 'The new icon could not be drawn. The icon stays as it was.' });
    return true;
  }
  const r = all().find((x) => x.workerId === w.id && x.state === 'building');
  if (!r) {
    const app = all().find((x) => x.state === 'ready' && !x.drawing && w.folder === folderOf(x));
    if (app && how === 'finished' && w.result?.status === 'done') folderDone(app);
    return false;
  }
  if (how === 'stalled') fail(r, `The worker stopped: ${detail}`);
  else if (w.result?.status === 'done') void check(r);
  else {
    const more = r.kind === 'native' && w.result?.status === 'blocked' ? detail.match(/^\s*NEEDS MORE:\s*(.{2,80}?)(?:[.\n]|$)/i)?.[1] : null;
    if (more && r.on && !r.lang && !r.without && deps.mac.canSwift(r.on)) {
      // Kriya chooses how it is made: what web pages can't do, Swift on that Mac can.
      set(r, { lang: 'swift', state: 'waiting', why: null, again: 0 });
      void begin(r);
    } else if (more && !r.without) set(r, { state: 'question', more: knownRedactor()(more).trim(), why: null });
    else fail(r, detail || 'The worker could not build it.');
  }
  return true;
});

/** The builder left the window's size out, or wrote one that can't be: Kriya's own first guess goes into the manifest. */
function giveWindow(r: Rec) {
  try {
    const m = publish.readJsonInside(fs.realpathSync(folderOf(r)), 'manifest.json'); // Kriya's data may lie behind a link
    if (!m || typeof m !== 'object' || Array.isArray(m) || windowOf(m.window)?.width) return; // no proper manifest: the check says so
    publish.writeInFolder(folderOf(r), 'manifest.json', `${JSON.stringify({ ...m, window: { ...suggestWindow(`${r.name} ${r.want}`), ...(m.window?.fill === true ? { fill: true } : {}) } }, null, 2)}\n`);
  } catch (e) {
    console.error(`newapp: the window size of ${r.slug} was not written: ${(e as Error).message}`); // it opens at a medium size
  }
}

/**
 * A new app has to be live both ways (livecheck.ts). One that is not goes back to a worker with the reason, twice at
 * most; then the person hears why it is not ready. True: it is with the worker again.
 */
async function sentBack(r: Rec, url: string, still: () => boolean): Promise<boolean> {
  const live = await deps.live(url).catch((e) => (console.error(`newapp: ${r.slug}: not looked at: ${(e as Error).message}`), null));
  if (!live?.problem || !still()) return false;
  if ((r.again ?? 0) >= 2) throw new NewAppError(422, 'check', `It does not follow what Kriya changes: ${live.problem}`);
  r.again = (r.again ?? 0) + 1;
  r.why = `Kriya looked at it: ${live.problem}`;
  build(r);
  return true;
}

/** The same for the verbs of an app that AI agents use too. */
async function verbsBack(r: Rec, still: () => boolean): Promise<boolean> {
  const f = fs.realpathSync(folderOf(r));
  const problem = await agentServer.problemIn(f, publish.readTextInside(f, agentServer.VERBS, 200_000));
  if (!problem || !still()) return false;
  if ((r.again ?? 0) >= 2) throw new NewAppError(422, 'check', `AI agents can’t use it yet: ${problem}`);
  r.again = (r.again ?? 0) + 1;
  r.why = `Kriya looked at it: ${problem}`;
  build(r);
  return true;
}

/** Of an app in Swift goes back like this: what its worker can repair. */
const REPAIR = ['compile', 'check', 'files', 'app_file', 'permission'];
const hashOf = (s: Sources, list: string) => {
  const h = crypto.createHash('sha256').update(list);
  for (const f of [...s.swift, ...s.resources]) h.update(`\0${f.rel}\0${f.data.length}\0`).update(f.data);
  return h.digest('hex').slice(0, 16);
};
const listOf = (r: Rec) => publish.readTextInside(folderOf(r), 'native.json', 64 * 1024) ?? '';
/** Compiled anew each time: 3 to 60 seconds, and what is in the folder is what the program does. */
async function packSwift(r: Rec, icon: Picture, app: ReturnType<typeof readAppFile>, list: string) {
  const swift = mustSwift();
  const s = readSources(folderOf(r));
  fs.mkdirSync(own('newapp-build'), { recursive: true, mode: 0o700 });
  const dir = fs.mkdtempSync(path.join(own('newapp-build'), `${r.id}-`));
  try {
    const shell = await deps.compile({ swift, files: s.swift, dir });
    const made = await deps.pack({ system: 'darwin', shell, app, files: [], swift: { resources: s.resources, minimum: swift.minimum }, icon });
    r.src = hashOf(s, list);
    return made;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
/** A worker changed a finished app in Swift: the program is made again. If that fails, the one that is there stays. */
async function changed(r: Rec) {
  if (changing.has(r.id)) return void late.add(r.id);
  changing.add(r.id);
  try {
    if (hashOf(r.lang === 'swift' ? readSources(folderOf(r)) : { swift: webFilesOf(r), resources: [] }, listOf(r)) === r.src) {
      if (r.later) set(r, { later: false }); // put back as it was
      return;
    }
    r.open = (await packNative(r, readPng(fs.readFileSync(iconFile(r))))).open;
    if (!all().includes(r)) return; // removed meanwhile
    set(r, { later: false });
    store.postChat('event', `${r.name} is made again with the change${r.on ? ` and is on ${r.on.name}` : ''}. If it is open, close it and open it again.`, { kind: 'newapp', app: r.id });
  } catch (e) {
    if (isAway(e) && all().includes(r)) {
      set(r, { waits: true });
      lookForMacs();
      return void store.postChat('event', `${r.name} was changed. ${r.on!.name} is asleep or not connected: the change goes there when it is back.`, { kind: 'newapp', app: r.id });
    }
    if (e instanceof NewAppError && e.code === 'running' && all().includes(r)) {
      if (r.later) return; // said already
      set(r, { later: true });
      lookForMacs();
      return void store.postChat('event', `${r.name} was changed. It is open now: close it, and Kriya puts the change in. What you saved in it stays.`, { kind: 'newapp', app: r.id });
    }
    if (r.later && all().includes(r)) set(r, { later: false }); // said once; the next change is another try
    store.postChat('event', `${r.name} was changed, but the program stays as it was: ${plainError(e, 'it could not be made again.').slice(0, 400)}`, { kind: 'newapp', app: r.id, error: true });
  } finally {
    changeOver(r);
  }
}

/**
 * The same for a Mac elsewhere. What can be made here is made here, by the same code; that Mac looks at it, compiles
 * Swift, signs it and puts it into its own Applications folder (host/macapp.go).
 */
async function packAway(r: Rec, icon: Picture, raw: unknown) {
  const swift = r.lang === 'swift';
  const app = readAppFile(raw, { name: r.name, slug: r.slug }, swift ? SWIFT_PERMISSIONS : PERMISSIONS);
  const src = swift ? readSources(folderOf(r)) : { swift: webFilesOf(r), resources: [] };
  if (!deps.mac.isOnline(r.on!)) throw new NewAppError(503, mac.AWAY, `${r.on!.name} is asleep or not connected.`);
  fs.mkdirSync(own('newapp-build'), { recursive: true, mode: 0o700 });
  const dir = fs.mkdtempSync(path.join(own('newapp-build'), `${r.id}-`));
  try {
    const out = path.join(dir, 'out');
    let shell = path.join(dir, 'none'); // compiled there
    if (swift) fs.writeFileSync(shell, '');
    else {
      await deps.macParts().get(); // may have been removed since
      shell = await deps.macParts().file();
    }
    const made = await deps.pack({
      system: 'darwin', shell, app, files: swift ? [] : src.swift, ...(swift ? { swift: { resources: src.resources, minimum: deps.mac.macMinimum(r.on!) } } : {}), icon,
      places: { programs: out, menu: '' }, run: async () => ({ ok: true, out: '' }),
    });
    if (swift)
      for (const f of src.swift) {
        const to = path.join(out, 'src', ...f.rel.split('/'));
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, f.data);
      }
    const file = path.basename(made.path);
    await deps.mac.put(r.on!, { id: app.id, file, kind: swift ? 'swift' : 'web', folder: out, open: !r.open });
    r.src = hashOf(src, listOf(r));
    return { path: file, open: file };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
function webFilesOf(r: Rec) {
  const web = path.join(folderOf(r), 'web');
  if (fs.lstatSync(web, { throwIfNoEntry: false })?.isDirectory() !== true) throw new NewAppError(422, 'check', 'The app has no web files.');
  return readWebFiles(web);
}
const isAway = (e: unknown) => e instanceof NewAppError && e.code === mac.AWAY;
let looking: NodeJS.Timeout | null = null;
/** While an app waits for its Mac, or to be closed: is it time? Then it goes on by itself. */
function lookForMacs() {
  looking ??= setInterval(() => {
    const open = all().filter((r) => r.later && r.state === 'ready');
    for (const r of open) if (!changing.has(r.id) && !(r.open && fs.existsSync(r.open) && deps.inUse(r.open))) void changed(r);
    const waiting = all().filter((r) => r.waits && r.on);
    if (!waiting.length && !open.length) return clearInterval(looking!), void (looking = null);
    for (const r of waiting)
      if (deps.mac.isOnline(r.on!)) {
        set(r, { waits: false });
        if (r.state === 'checking') void check(r);
        else if (r.state === 'ready') void changed(r);
      }
  }, deps.awayMs).unref();
}

/** The program, from the web files (or the Swift ones), the list and the icon. */
async function packNative(r: Rec, icon: Picture) {
  const f = folderOf(r);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(f, 'native.json'), 'utf8'));
  } catch {
    throw new NewAppError(422, 'check', 'The app’s list of what it uses (native.json) is missing or can’t be read.');
  }
  if (r.on) return packAway(r, icon, raw);
  if (r.lang === 'swift') return packSwift(r, icon, readAppFile(raw, { name: r.name, slug: r.slug }, SWIFT_PERMISSIONS), listOf(r));
  const app = readAppFile(raw, { name: r.name, slug: r.slug });
  const files = webFilesOf(r);
  const p = deps.parts();
  if (!p.have()) throw new NewAppError(409, 'no_parts', 'The parts for this have to be downloaded first.');
  const made = await deps.pack({ system: p.system, shell: await p.file(), app, files, icon });
  r.src = hashOf({ swift: files, resources: [] }, listOf(r));
  return made;
}

/** Kriya's own look at what was built. */
async function check(r: Rec) {
  set(r, { state: 'checking', why: null });
  const still = () => all().includes(r) && r.state === 'checking';
  try {
    firstIcon(r);
    if (r.tool) {
      giveWindow(r);
      await guardTools('new app');
      const t = getTool(r.slug);
      if (!t?.app) throw new NewAppError(422, 'check', 'The app has no proper manifest.json, so Kriya can’t open it.');
      const wrong = await startCheck(t);
      if (wrong) throw new NewAppError(422, 'check', `The app did not start: ${wrong}`);
      if (await sentBack(r, `/tools/${r.slug}/app/`, still)) return;
    } else if (r.kind === 'web') {
      if (!fs.existsSync(path.join(folderOf(r), 'index.html'))) throw new NewAppError(422, 'check', 'The app has no first page (index.html).');
      webIcon(r);
      const shown = (await canvas.showPageChecked({ title: r.name, folder: folderOf(r), focus: false, lifecycle: 'permanent', quiet: true })) as { item_id: string; app?: { ok: boolean; error?: string } };
      if (shown.app && !shown.app.ok) {
        canvas.closeItem(shown.item_id);
        throw new NewAppError(422, 'check', `The app did not start: ${shown.app.error ?? 'no reason given'}`);
      }
      if (r.agents && (await verbsBack(r, still))) return void canvas.closeItem(shown.item_id);
      if (await sentBack(r, canvas.itemUrl(canvas.getItem(shown.item_id)), still)) return void canvas.closeItem(shown.item_id);
      r.itemId = shown.item_id;
    } else {
      r.open = (await packNative(r, readPng(fs.readFileSync(iconFile(r))))).open;
    }
    if (!still()) return;
    set(r, { state: 'ready', waits: false });
    store.postChat('event', `${r.name} is ready. ${r.on ? `It is in the Applications folder on ${r.on.name}.` : 'Its icon is on the desktop.'}${r.iconNote ? ` ${r.iconNote}` : ''}`, { kind: 'newapp', app: r.id });
  } catch (e) {
    if (still() && isAway(e)) return set(r, { waits: true }), lookForMacs();
    if (still() && r.lang === 'swift' && e instanceof NewAppError && REPAIR.includes(e.code)) {
      // Twice at most, as for an app that is not live. Where the worker can't try the compiler itself: four times.
      if ((r.again ?? 0) >= (r.on ? 4 : 2)) return fail(r, `The Swift code still has a mistake after ${r.on ? 'five' : 'three'} tries, so there is no program yet. Try again, or say it more simply. The first mistake: ${e.message.split('\n')[0]}`);
      try {
        r.again = (r.again ?? 0) + 1;
        r.why = `${e.code === 'compile' ? 'The Swift compiler says:\n' : 'Kriya looked at it: '}${knownRedactor()(e.message).slice(0, 3000)}`;
        return build(r);
      } catch (x) {
        return fail(r, plainError(x, 'Kriya could not start on it again.'));
      }
    }
    if (still()) fail(r, plainError(e, `Kriya could not finish it: ${(e as Error).message}`));
  }
}

// ---------------------------------------------------------------- what the page sees and does

/** How full the icon is: the steps the worker reported, never more than it said. */
export function fill(state: State, notes: string[], download: number): number {
  if (state === 'ready') return 1;
  if (state === 'asking' || state === 'question') return 0;
  if (state === 'waiting') return 0.1 * download;
  if (state === 'checking') return 0.95;
  let at = 0;
  for (const n of notes) at = Math.max(at, Number(n.match(/^\s*([1-4])\s*\/\s*4\b/)?.[1] ?? 0));
  const since = notes.length - (at ? notes.findLastIndex((n) => new RegExp(`^\\s*${at}\\s*/\\s*4`).test(n)) + 1 : 0);
  return Math.min(0.9, 0.1 + at * 0.2 + 0.18 * (1 - 0.7 ** since));
}

function view(r: Rec, from: From = NOBODY) {
  const w = workerOf(r);
  if (r.state === 'building' && w?.status === 'stopped') set(r, { state: 'stopped', why: 'You stopped it.' });
  if (r.drawing && drawerOf(r)?.status === 'stopped') set(r, { drawing: null, iconNote: 'You stopped it. The icon stays as it was.' });
  const base = r.kind === 'native' && !r.lang ? partsOf(r).list()[0]! : null;
  const notes = r.state === 'building' && w ? w.progress.map((p) => p.text) : [];
  const last = notes.at(-1)?.replace(/^\s*[1-4]\s*\/\s*4\s*[:.,-]?\s*/, '');
  const step =
    r.state === 'asking' ? 'Has a question for you' : r.state === 'question' ? 'Has a question for you'
      : r.state === 'waiting' ? (base ? 'Waits for the download' : 'Getting started')
        : r.waits ? `Waits for ${r.on!.name}` : r.state === 'checking' ? (r.on ? `${r.on.name} builds it` : r.lang ? 'Kriya makes the program' : 'Kriya tries it')
          : r.state === 'building' ? (w?.limitWait ? 'Waits until the plan’s limit is free again' : last ? knownRedactor()(last).slice(0, 90) : 'Getting started') : null;
  return {
    id: r.id, kind: r.kind, lang: r.kind === 'native' ? (r.lang ?? 'web') : null, name: r.name, ...(r.agents ? { agents: true } : {}), ai: r.ai ? { ...r.ai, words: ai.words(r.ai, ai.engines()) } : null, glyph: r.glyph, colour: r.colour, state: r.state, why: r.why, step, createdAt: r.createdAt,
    fill: fill(r.state, notes, base?.size ? base.done / base.size : 0), workerId: r.workerId, more: r.state === 'question' ? r.more : null, ...(r.more === SOUND && !r.on ? { never: true } : {}),
    // made: ask for its picture (icon/get), `at` names it. waits: none yet, the page shows a neutral one.
    icon: { made: r.made ? r.iconAt! : null, waits: !!r.make && !r.made && r.state !== 'ready', drawing: r.drawing ? { worker: r.drawing } : null, note: r.iconNote ?? null },
    tool: r.tool ? r.slug : null,
    ...(r.on ? { on: { name: r.on.name, here: deps.mac.machineOf(from.panel)?.id === r.on.id, waits: !!r.waits } } : {}),
    ...(r.kind === 'native' && !r.on && r.state === 'ready' && deps.parts().system !== 'darwin' ? { removable: true } : {}),
    put: putAt(r),
    // Where its icon leads (the desk's openApp): the tool's page, or its tab on the whiteboard. A program starts by itself.
    open: r.state === 'asking' ? { app: 'whiteboard', tab: r.itemId } : r.state !== 'ready' || r.kind === 'native' ? null : r.tool ? { app: 'tool', tab: r.slug } : { app: 'whiteboard', tab: r.itemId },
  };
}
/** null: not a Mac, no choice. */
const swiftView = () => {
  const s = deps.swift();
  return s && { ready: s.ready, note: s.note };
};
/** `mac`: only when it is looked at from another computer. Its being there is what makes the page ask where the app should run. */
export const overview = (from: From = NOBODY) => ({ swift: swiftView(), system: systemName(deps.parts().platform), apps: all().map((r) => view(r, from)), parts: deps.parts().list(), may: PERMISSIONS, wantMax: WANT_MAX, ...(from.elsewhere ? { mac: deps.mac.macView(deps.mac.machineOf(from.panel)), server: os.hostname().split('.')[0]!.slice(0, 40) || 'the server' } : {}) });

const CALLS: Record<string, (b: any, from: From) => unknown> = {
  create: (b, from) => {
    const r = create(b, from);
    void begin(r);
    return { app: view(r, from) };
  },
  /** A one-time secret: with it, the Mac this page is on can say so (osnewappmac.ts). */
  'mac/secret': (_b, from) => {
    if (!from.elsewhere) throw new NewAppError(409, 'same', 'Kriya runs on this computer.');
    return { secret: mac.secretFor(from.panel) };
  },
  retry: (b) => {
    const r = find(b?.id);
    if (r.state !== 'failed' && r.state !== 'stopped') throw new NewAppError(409, 'busy', 'It is being built already.');
    if (r.on) void 0; // that Mac says what it lacks
    else if (r.lang === 'swift') mustSwift();
    else if (r.kind === 'native' && deps.parts().list()[0]!.state === 'none') throw new NewAppError(409, 'no_parts', 'The parts for this have to be downloaded first.');
    const chosen = b.ai === undefined || b.ai === null ? null : ai.check(b.ai, ai.engines());
    if (chosen) ai.remember(chosen, ai.engines());
    const why = r.why;
    set(r, { state: 'waiting', again: 0, ...(chosen ? { ai: chosen } : {}) });
    r.why = why; // the next worker is told what went wrong
    void begin(r);
    return { app: view(r) };
  },
  /** The picture of an icon Kriya made, for the page. */
  'icon/get': (b) => {
    const r = find(b?.id);
    if (!r.made) throw new NewAppError(404, 'not_found', 'It has a ready-made icon.');
    return { at: r.iconAt, png: `data:image/png;base64,${writePng(resize(readPng(fs.readFileSync(iconFile(r))), 192)).toString('base64')}` };
  },
  /** A finished app gets a ready-made icon. */
  'icon/pick': async (b) => {
    const r = finished(b?.id);
    const icon = pickedIcon(b.icon);
    await useIcon(r, readPng(icon.png), icon.png, { glyph: icon.glyph, colour: icon.colour, make: false, made: false });
    return { app: view(r) };
  },
  /** … or a new one of its own. */
  'icon/make': (b) => {
    const r = finished(b?.id);
    drawAnother(r, iconSay(b.say));
    return { app: view(r) };
  },
  /** The answer to "this needs more": without that part, or not at all. */
  answer: (b) => {
    const r = find(b?.id);
    if (r.state !== 'question') throw new NewAppError(409, 'stale', 'That question is answered already.');
    if (b.how === 'tools') throw new NewAppError(503, 'unavailable', deps.parts().list()[1]!.name + ' are not available yet.');
    if (b.how !== 'without') throw new NewAppError(400, 'bad_request', 'Say how to go on.');
    set(r, { without: true });
    void begin(r);
    return { app: view(r) };
  },
  /** It was for a Mac that is away, or did not take it: the same wish as an app in Kriya. */
  'in-kriya': (b) => {
    const r = find(b?.id);
    if (!r.on || r.open || !(r.state === 'failed' || r.state === 'stopped' || r.waits)) throw new NewAppError(409, 'busy', 'It is being built already.');
    set(r, { kind: 'desk', tool: true, on: undefined, lang: undefined, src: undefined, accepted: false, waits: false, more: null, without: false, again: 0, state: 'waiting', why: null, workerId: null });
    void begin(r);
    return { app: view(r) };
  },
  stop: async (b) => {
    const r = find(b?.id);
    if (!['asking', 'question', 'waiting', 'building'].includes(r.state) && !(r.state === 'checking' && r.waits)) throw new NewAppError(409, 'late', 'There is nothing to stop.');
    const w = r.state === 'building' ? workerOf(r) : null;
    if (r.state === 'asking') closeWizard(r);
    set(r, { state: 'stopped', why: 'You stopped it.', waits: false });
    if (w) await stopWorker(w.id);
    return { app: view(r) };
  },
  /** Takes the icon away. A finished app itself stays where it is. */
  remove: async (b) => {
    const r = find(b?.id);
    const w = r.state === 'building' ? workerOf(r) : drawerOf(r);
    if (r.state === 'asking') closeWizard(r);
    fs.rmSync(iconFile(r), { force: true });
    list = all().filter((x) => x !== r);
    save();
    if (w) await stopWorker(w.id);
    return {};
  },
  /** Linux and Windows: the program itself goes, with its entry in the menu. `data`: also what was saved in it. */
  uninstall: async (b) => {
    const r = find(b?.id);
    const { system } = deps.parts();
    if (r.kind !== 'native' || r.on || system === 'darwin') throw new NewAppError(409, 'by_hand', 'Move the program to the Trash in Finder.');
    if (r.state !== 'ready' || r.drawing || changing.has(r.id)) throw new NewAppError(409, 'busy', `Kriya is still working on ${r.name}. Try again in a moment.`);
    changing.add(r.id);
    try {
      const id = appIdOf(r.slug);
      await deps.unpack({ system, app: { id, name: r.name, permissions: permissionsOf(r) }, data: b.data === true ? dataOf(system, id) : null });
      fs.rmSync(iconFile(r), { force: true });
      list = all().filter((x) => x !== r);
      save();
    } finally {
      changing.delete(r.id);
      late.delete(r.id);
    }
    return {};
  },
  open: async (b, from) => {
    const r = find(b?.id);
    if (r.kind !== 'native' || r.state !== 'ready' || !r.open) throw new NewAppError(409, 'not_ready', 'It is not ready.');
    if (r.on) {
      // Nobody starts a program on a Mac they are not at.
      if (deps.mac.machineOf(from.panel)?.id !== r.on.id) throw new NewAppError(409, 'elsewhere', `${r.name} is on ${r.on.name}. Open it there.`);
      await deps.mac.open(r.on, appIdOf(r.slug), r.open);
      return {};
    }
    if (!fs.existsSync(r.open)) throw new NewAppError(410, 'gone', `${r.name} was moved or deleted. Try again makes it anew.`);
    const p = deps.parts();
    if (p.system === 'darwin') return deps.start(...startCommand(p.system, r.open)), {};
    const needs = p.needs(); // may have been taken away since
    if (needs) throw new NewAppError(409, 'needs', needsText(needs));
    const env = deps.env();
    if (!env) throw new NewAppError(409, 'no_screen', `Nobody is signed in at the screen of the computer Kriya runs on, so ${r.name} can’t open there now. It is in that computer’s own app menu.`);
    deps.start(...startCommand(p.system, r.open), env);
    return {};
  },
  'parts/get': (b) => {
    if (b?.id !== 'base') throw new NewAppError(503, 'unavailable', 'These parts are not available yet.');
    const p = deps.parts();
    if (p.list()[0]!.state === 'unavailable') throw new NewAppError(503, 'unavailable', `Making ${systemName(p.platform)} apps is not available yet.`);
    const needs = p.needs();
    if (needs) throw new NewAppError(409, 'needs', needsText(needs));
    p.get().catch(() => {}); // its state says why
    return { parts: p.list() };
  },
  'parts/remove': async (b) => {
    if (b?.id !== 'base') throw new NewAppError(404, 'not_found', 'There is no such part.');
    await deps.parts().remove();
    return { parts: deps.parts().list() };
  },
};
const permissionsOf = (r: Rec): string[] => {
  try {
    const l = JSON.parse(listOf(r)).permissions;
    return Array.isArray(l) ? l.map(String) : [];
  } catch {
    return [];
  }
};
function finished(id: unknown): Rec {
  const r = find(id);
  if (r.state !== 'ready') throw new NewAppError(409, 'not_ready', 'Its icon can be changed when the app is ready.');
  if (r.drawing || changing.has(r.id)) throw new NewAppError(409, 'busy', 'Its icon is being changed already.');
  return r;
}
function closeWizard(r: Rec) {
  try {
    if (r.itemId) canvas.closeItem(r.itemId);
  } catch {}
  r.itemId = null;
}

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
type ReadJson = (req: http.IncomingMessage, limit?: number) => Promise<any>;
/** /api/os/newapp/…, from os.ts, after its sign-in, token and origin checks (looked at again here). */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL, who: { owner: boolean; panel: boolean }, json: Json, readJson: ReadJson): Promise<void> {
  res.setHeader('cache-control', 'no-store');
  const from: From = req.headers ? { panel: String(req.headers['x-upa-panel'] ?? ''), elsewhere: deps.mac.elsewhere(req) } : NOBODY;
  try {
    if (!who.owner) throw new NewAppError(401, 'signed_out', 'Sign in to Kriya first.');
    if (!who.panel) throw new NewAppError(403, 'refused', 'Only Kriya’s own window may do this.');
    const name = url.pathname.replace(/^\/api\/os\/newapp\//, '');
    if (name === 'list' && req.method === 'GET') return json(res, 200, overview(from));
    if (name === 'ai' && req.method === 'GET') return await knownEngines(3000), json(res, 200, ai.view(ai.engines()));
    const call = req.method === 'POST' && Object.hasOwn(CALLS, name) ? CALLS[name]! : null;
    if (!call) throw new NewAppError(404, 'not_found', 'not found');
    // Only the icon's picture is large.
    json(res, 200, await call(await readJson(req, name === 'create' || name === 'icon/pick' ? 4 * 1024 * 1024 : 16 * 1024), from));
  } catch (e) {
    const c = e as NewAppError & { status?: number };
    const status = typeof c.status === 'number' ? c.status : 500;
    if (status === 500) console.error(`newapp ${url.pathname}:`, e);
    json(res, status, { error: status === 500 ? 'That did not work. The reason is in Kriya’s log.' : c.message, code: c.code ?? (status === 400 ? 'bad_request' : 'error') });
  }
}
