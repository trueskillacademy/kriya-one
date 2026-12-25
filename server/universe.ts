import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { compactWorkerIfDue } from './autocompact.ts';
import { bus } from './bus.ts';
import * as canvas from './canvas.ts';
import { knownEngines } from './coach.ts';
import { choices, chosen, CompanionError, endProgram, engineWhy, offers } from './companion.ts';
import { isNoRequest, isSpokenYes, voiceAllowed } from './companionrules.ts';
import { paths } from './config.ts';
import * as engineRegistry from './engineregistry.ts';
import * as guard from './guard.ts';
import { newHarnessSession, type HarnessName, type HarnessSession } from './harness.ts';
import { workerInstructions } from './instructions.ts';
import * as limits from './limits.ts';
import * as ws from './linkws.ts';
import type { SessionSpec } from './session.ts';
import { newId, now, store, type Approval, type Worker } from './store.ts';
import { loadApps, NAME, onlyApp, shown, smallThing, type App } from './universeapps.ts';
import { createBridge, UniverseError, type Method } from './universebridge.ts';
import { appRules, KRIYA, kriyaPrompt, NOT_MINE, partPrompt, type Seen } from './universerules.ts';
import { forgetSession, knownRedactor, workerHooks, workersView } from './workers.ts';

// Kriya Universe (Beta): a full-screen desk of small web apps that Kriya works in (web/universe/, desktop/universewin.mjs).
// This file is Kriya's side of it: the workers, the requests, Stop and Undo, the calls (HTTP) and the socket.
//
//   - Two types of worker records of their own (Worker.universe): 'kriya' divides a request (app_work), and each app has
//     one app worker (open, look, do), started when its app is opened or first needed, ended with it. workers.ts never
//     pumps, nudges, messages or resumes them. None has a built-in tool: all they can do goes through this file.
//   - The apps live in the open page. A call goes there and back over the page's socket (universebridge.ts).
//   - One request at a time is one job: its parts (one per app) and its steps. Undo takes back all steps of the last job,
//     in every app; what the person did afterwards stays (the app sees to that).
//   - Stop: the calls are refused from that moment, the open step is rolled back, then the engines' programs are ended.
//     Nothing waits for a model. A step whose answer comes later is taken back.
//   - Small things (open, next app, undo, an app's own short sentences) never reach a model.
//   - Off until the person turns it on (Settings); every call is the signed-in panel's only.

type Via = 'voice' | 'typed';
type PartState = 'waiting' | 'starting' | 'working' | 'done' | 'stopped' | 'failed';
interface Part {
  app: string;
  task: string;
  s: PartState;
  /** What its line says. */
  t: string;
  said: string;
}
interface Step {
  app: string;
  inst: string;
  id: string;
  label: string;
}
interface Job {
  id: string;
  said: string;
  via: Via;
  name: string;
  state: 'running' | 'done' | 'stopped' | 'failed' | 'undone';
  parts: Part[];
  steps: Step[];
  /** The app its worker got straight, without Kriya dividing it. */
  direct: string | null;
  title: string;
  /** The app the screen goes to: the first of the parts handed out last. */
  lead: string | null;
  /** Milliseconds from the request to the first change on the screen, and to the end. */
  at: number;
  first: number | null;
  total: number | null;
  chatId?: string;
}
interface Saved {
  on: boolean;
  choice: { model: string; label: string; effort: string } | null;
  seen: string[];
  /** The request that ran when Kriya ended: it can be asked for again. */
  running: { said: string; via: Via } | null;
}
interface Hand {
  s: HarnessSession;
  state: 'starting' | 'ready' | 'working';
  /** Its conversation has the app's guide. */
  guided: boolean;
  ready: Promise<unknown>;
}
type Io = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
export interface Deps {
  engines: (waitMs: number) => Promise<engineRegistry.EngineRecord[]>;
  enginesNow: () => engineRegistry.EngineRecord[];
  session: (h: HarnessName, name: string, service: string) => HarnessSession;
  apps: () => App[];
}
/** The file part (server/universefiles.ts) puts itself here. */
export const fileHooks: { route: ((req: http.IncomingMessage, res: http.ServerResponse, url: URL, app: string) => Promise<void>) | null; resolve: ((name: string) => Promise<{ path: string; name: string } | null>) | null } = { route: null, resolve: null };

const FILE = 'universe.json';
const TEXT_MAX = 4000;
const TURN_MS = 60 * 60_000;
/** app_work waits for the app workers: under a session's own limit for one call (verbs.ts TOOL_CALL_MS). */
export const WORK_MS = 19 * 60_000;
export const ASK_MS = 9 * 60_000;
const graceMs = () => Number(process.env.KRIYA_UNIVERSE_GRACE_MS) || 60_000;
/** The page went without a word while work runs: how long it may take to come back (a reload). */
const goneMs = () => Number(process.env.KRIYA_UNIVERSE_GONE_MS) || 8_000;

let io: Io | null = null;
let deps: Deps = { engines: knownEngines, enginesNow: () => engineRegistry.list(), session: (h, name, service) => newHarnessSession(h, name, service), apps: loadApps };
let f: Saved = blank();
let apps: App[] = [];
const hands = new Map<string, Hand>();
let ending: Promise<unknown> = Promise.resolve();
let started = false; // a model was chosen since the last page opened, or before
let job: Job | null = null; // the one on show: running, or the last one
let queue: { id: string; said: string; via: Via }[] = [];
let jobs: Job[] = []; // what Undo can take back, the newest last
let undone: Job[] = [];
/** What was on show when the last request came: there again if that was only room talk. */
let before: { job: Job | null; undone: Job[]; note: typeof note } | null = null;
let epoch = 0;
let note: { icon: string; title: string; sub?: string; error?: boolean } | null = null;
let asking: { approval: string; decide: (yes: boolean) => void } | null = null;
let askChain: Promise<unknown> = Promise.resolve();
let rev = 0;
const BOOT = crypto.randomBytes(6).toString('hex');
let sleepTimer: NodeJS.Timeout | null = null;
let goneTimer: NodeJS.Timeout | null = null;

/** What the page says of itself. */
let view: { front: string | null; open: string[]; files: Record<string, string>; redo: string[]; inst: Record<string, string> } = { front: null, open: [], files: {}, redo: [], inst: {} };
let selection: Seen['selection'] = null;
/** What the person did in an app since its worker last heard from it. */
const since = new Map<string, Set<string>>();

function blank(): Saved {
  return { on: false, choice: null, seen: [], running: null };
}
const save = () => io?.write(FILE, f);
const appOf = (id: string) => apps.find((a) => a.id === id) ?? null;
const nameOf = (id: string) => appOf(id)?.name ?? id;
const list = (ids: string[]) => ids.map(nameOf).join(', ').replace(/, (?=[^,]*$)/, ' and ');
const seen = (): Seen => ({ apps, open: view.open, files: view.files, front: view.front, selection });
const live = () => job?.state === 'running';

const bridge = createBridge({
  onEvent(app, type, data: any) {
    if (!appOf(app)) return;
    if (type === 'selection') {
      const label = typeof data?.label === 'string' ? data.label.slice(0, 80) : '';
      if (!label && selection?.app !== app) return;
      selection = label ? { app, label, ...(typeof data.text === 'string' && data.text ? { text: data.text.slice(0, 200) } : {}) } : null;
      return changed();
    }
    if (type === 'personChanged' && typeof data?.where === 'string') {
      const s = since.get(app) ?? new Set();
      s.add(data.where.slice(0, 80));
      if (s.size > 10) s.delete(s.values().next().value!);
      since.set(app, s);
    }
  },
  onView(v) {
    const strings = (o: unknown) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k, x]) => appOf(k) && typeof x === 'string').map(([k, x]) => [k, String(x).slice(0, 200)]));
    const open = (Array.isArray(v.open) ? v.open : []).filter((x: unknown) => typeof x === 'string' && appOf(x as string)) as string[];
    const before = view.open;
    view = { front: open.includes(v.front) ? v.front : null, open, files: strings(v.files), redo: (Array.isArray(v.redo) ? v.redo : []).filter((x: any) => open.includes(x)), inst: strings(v.inst) };
    if (selection && !open.includes(selection.app)) selection = null;
    if (!started) return;
    // An app that was opened: its worker gets ready. One that was closed: its worker goes, once its part is done.
    for (const id of open) if (!before.includes(id) && appOf(id)?.kind === 'app') hire(id);
    for (const id of before) if (!open.includes(id) && !busyWith(id)) fire(id);
    changed();
  },
  onPage(there) {
    if (there) {
      if (sleepTimer) clearTimeout(sleepTimer);
      if (goneTimer) clearTimeout(goneTimer);
      sleepTimer = goneTimer = null;
      return;
    }
    if (live()) (goneTimer = setTimeout(() => !bridge.open && live() && halt('The desk was closed'), goneMs())).unref();
    (sleepTimer = setTimeout(() => {
      if (!bridge.open) for (const k of [...hands.keys()]) fire(k);
    }, graceMs())).unref();
  },
});

export function init(o: Io, d: Partial<Deps> = {}) {
  io = o;
  deps = { ...deps, ...d };
  f = { ...blank(), ...(io.read<Saved>(FILE) ?? {}) };
  apps = shown(deps.apps());
  workerHooks.universeStop = async () => void (await stop());
  canvas.universeHook.decided = decided;
  engineRegistry.onChange(() => bridge.open && changed());
}

// ---------------------------------------------------------------- the workers

const worker = (key: string): Worker | null => store.state.workers.find((w) => w.universe === key && !w.untrusted) ?? null;
/** Which desk worker this is, by the server's own record: 'kriya', an app's id, or null. */
export const deskWorker = (workerId: string | null | undefined): string | null => (workerId && store.state.workers.find((w) => w.id === workerId && !w.untrusted)?.universe) || null;
const publishWorkers = () => bus.publish({ type: 'workers', workers: workersView() });

function setStatus(key: string, status: Worker['status']) {
  const w = worker(key);
  if (!w || w.status === status) return;
  store.update(() => ((w.status = status), (w.finishedAt = status === 'stopped' ? now() : null)));
  publishWorkers();
}

function record(key: string): Worker {
  const c = f.choice!;
  const { harness, model, service, effort } = chosen(c, deps.enginesNow());
  let w = worker(key);
  const other = w && (w.harness ?? 'claude') !== harness;
  store.update((s) => {
    if (!w) {
      const id = newId('w');
      w = {
        id, universe: key, name: key === 'kriya' ? NAME : `${nameOf(key)} · ${NAME}`, task: key === 'kriya' ? 'Divides what you ask for among the apps.' : `Works in the app ${nameOf(key)}.`, approach: '', verification: '', folder: path.join(paths.workspaces, 'universe', key), model, effort,
        tools: [], extraDirs: [], status: 'idle', progress: [], result: null, pending: [], briefSent: true, nudges: 0, costUsd: 0, createdAt: now(), finishedAt: null,
      };
      s.workers.push(w);
    }
    Object.assign(w, { model, effort });
    if (harness === 'claude') delete w.harness;
    else w.harness = harness;
    if (service) w.llmService = service;
    else delete w.llmService;
  });
  if (other) forgetSession(w!.id);
  return w!;
}

const CALLS_OF = { kriya: ['app_work', 'app_show'], app: ['open', 'look', 'do'] };
function spec(key: string): SessionSpec {
  const w = worker(key)!;
  const rules = key === 'kriya' ? KRIYA : appRules(appOf(key) ?? { name: key, about: '' });
  return {
    label: w.name, cwd: w.folder, model: w.model, effort: w.effort, mcpServers: {}, allowTools: [], addDirs: [],
    noTools: true,
    builtinAllow: (key === 'kriya' ? CALLS_OF.kriya : CALLS_OF.app).map((n) => `mcp__upa__${n}`),
    deny: ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'Skill', 'TodoWrite'],
    autoMemory: false, companion: true, quick: true,
    appendSystemPrompt: workerInstructions(w.harness ?? 'claude', rules, ''),
  };
}

/** The worker is there and gets ready; at once if it is already. */
function hire(key: string): Hand {
  const had = hands.get(key);
  if (had) return had;
  const w = record(key);
  fs.mkdirSync(w.folder, { recursive: true });
  const s = deps.session((w.harness ?? 'claude') as HarnessName, `w-${w.id}`, w.llmService ?? '');
  const h: Hand = { s, state: 'starting', guided: false, ready: Promise.resolve() };
  hands.set(key, h);
  // A conversation of its own: an earlier one was about another file, and would be read (and paid for) again.
  h.ready = ending.then(() => s.reset()).then(() => warm(key, h));
  if (w.status === 'stopped') setStatus(key, 'idle');
  return h;
}
async function warm(key: string, h: Hand) {
  if (hands.get(key) !== h) return;
  try {
    await h.s.warm?.(spec(key));
  } catch (e) {
    console.error(`universe: ${key} did not get ready:`, (e as Error).message); // its first turn says why
  }
  if (hands.get(key) !== h) return;
  if (h.state === 'starting') h.state = 'ready';
  changed();
}
function fire(key: string) {
  const h = hands.get(key);
  if (!h) return;
  hands.delete(key);
  since.delete(key);
  ending = ending.then(() => endProgram(h.s));
  setStatus(key, 'stopped');
}
const busyWith = (app: string) => live() && job!.parts.some((p) => p.app === app && (p.s === 'starting' || p.s === 'working'));

async function turn(key: string, prompt: (h: Hand) => string | Promise<string>, e: number): Promise<string> {
  const h = hire(key);
  await h.ready;
  if (e !== epoch) throw stopped();
  h.state = 'working';
  setStatus(key, 'working');
  changed();
  const w = worker(key)!;
  const rules = key === 'kriya' ? KRIYA : appRules(appOf(key)!);
  const c = await compactWorkerIfDue(w, { status: () => h.s.status(), runTurn: (p) => h.s.runTurn(spec(key), p, { timeoutMs: 10 * 60_000 }), reset: () => h.s.reset() }, rules);
  if (e !== epoch) throw stopped();
  if (c) h.guided = false;
  const text = await prompt(h);
  if (e !== epoch) throw stopped();
  const r = await h.s.runTurn(spec(key), c ? `${c.carry}\n\n${text}` : text, { timeoutMs: TURN_MS });
  store.update(() => (w.costUsd = h.s.status()?.cost?.total_cost_usd ?? w.costUsd));
  if (e !== epoch) throw stopped();
  h.state = 'ready';
  setStatus(key, 'idle');
  const limit = (w.harness ?? 'claude') === 'local' ? null : limits.limitHit(r.text || r.error || '', Date.now(), process.env.TZ || 'UTC');
  if (limit) throw new UniverseError(429, 'limit', 'The plan’s limit is reached. Go on when it is free again.');
  if (!r.ok) throw new UniverseError(500, 'engine', r.reason === 'timeout' ? 'It took too long and was ended.' : r.reason === 'exited' ? 'The engine ended by itself.' : knownRedactor()(String(r.error || 'The engine did not answer.')).slice(0, 300));
  return knownRedactor()(r.text).trim();
}
const stopped = () => new UniverseError(409, 'stopped', 'The person pressed Stop. End your turn.');

// ---------------------------------------------------------------- a request

const chat = (role: 'user' | 'event', text: string, meta: Record<string, unknown> = {}) => store.postChat(role, text, { universe: { ...meta }, ...(role === 'event' ? { kind: 'universe' } : {}) });

async function say(b: any) {
  const said = String(b?.text ?? '').replace(/\s+/g, ' ').trim();
  const id = String(b?.id ?? '');
  const via: Via = b?.via === 'voice' ? 'voice' : 'typed';
  if (!said || said.length > TEXT_MAX || !/^[\w-]{1,64}$/.test(id)) throw new UniverseError(400, 'bad_request', `Give a text of at most ${TEXT_MAX} characters and a message id.`);
  if (f.seen.includes(id)) return { how: 'duplicate' };
  f.seen = [...f.seen, id].slice(-300);
  const m = smallThing(said, apps, view.front);
  if (m) {
    if (m.do === 'stop') return { how: 'small', ...(await stop()) };
    if (m.do === 'undo') return { how: 'small', ...(await undo()) };
    if (m.do === 'redo') return { how: 'small', ...(await redo()) };
    if (m.do === 'go-on' && canGoOn()) return goOn();
    if (m.do === 'open' || m.do === 'close' || m.do === 'next') return { how: 'small', act: m };
    if (m.do === 'app') return { how: 'small', ...(await small(said, m)) };
  }
  need();
  if (live()) {
    if (queue.length >= 5) throw new UniverseError(409, 'full', 'Five requests are waiting already.');
    queue.push({ id, said, via });
    changed();
    return { how: 'next' };
  }
  begin(said, via, id);
  return { how: 'started' };
}
function need() {
  if (!f.choice || !started) throw new UniverseError(409, 'not_started', 'Choose a model and press Start first.');
}

function begin(said: string, via: Via, id = newId('u')) {
  before = { job, undone, note };
  const m = chat('user', said, { via, id });
  job = { chatId: m.id, id, said, via, name: said.length > 40 ? `${said.slice(0, 38).trimEnd()}…` : said, state: 'running', parts: [], steps: [], direct: null, title: '', lead: null, at: Date.now(), first: null, total: null };
  undone = [];
  void run(job, '');
}

async function run(j: Job, again: string) {
  const e = epoch;
  note = null;
  j.state = 'running';
  f.running = { said: j.said, via: j.via };
  try {
    let reply: string | null = null;
    const one = j.parts.length && !j.direct ? null : j.direct ?? onlyApp(j.said, apps, view.open);
    if (one) {
      j.direct = j.lead = one;
      reply = await part(j, one, { task: j.said, direct: true, again }, e);
      if (reply.includes(NOT_MINE)) {
        j.direct = null;
        j.parts = j.parts.filter((p) => p.app !== one);
        reply = null;
      }
    }
    if (reply === null) {
      j.title = 'Dividing the work';
      changed();
      reply = await turn('kriya', () => [again, kriyaPrompt(j.said, seen())].filter(Boolean).join('\n'), e);
    }
    if (e !== epoch) return;
    finish(j, 'done', reply || 'Done.');
  } catch (err) {
    if (e !== epoch) return;
    const c = err as Error;
    if (!(err instanceof UniverseError || err instanceof CompanionError)) console.error('universe:', err);
    // One part failed on its own path: the others of this request are ended with it.
    if (j.parts.some((p) => p.s === 'working' || p.s === 'starting')) endWork(j);
    finish(j, 'failed', c.message);
  }
}

/** Room talk, or heard and failed before anyone could tell: the failed request stays on show, with its "Go on". */
function putBack(j: Job, state: 'done' | 'failed', text: string): boolean {
  const b = before;
  if (!b || j.steps.length) return false;
  const talk = state === 'done' && isNoRequest(text);
  if (!talk && !(state === 'failed' && j.via === 'voice' && b.job?.state === 'failed')) return false;
  ({ job, undone, note } = b);
  if (!talk) job!.title = text;
  const m = talk ? store.chatMessages(400).find((c) => c.id === j.chatId) : null;
  if (m) store.updateChat(m.id, { meta: { ...m.meta, universe: { ...(m.meta!.universe as object), notRequest: true } } });
  return true;
}
function finish(j: Job, state: 'done' | 'failed', text: string) {
  j.state = state;
  j.total = Date.now() - j.at;
  j.title = (isNoRequest(text) ? 'Done.' : text).slice(0, 1200);
  f.running = null;
  if (j.steps.length && !jobs.includes(j)) jobs = [...jobs, j].slice(-20);
  const back = putBack(j, state, text);
  before = null;
  if (!back || state === 'failed') chat('event', j.title, { requestId: j.id, ...(state === 'failed' ? { error: true } : {}) });
  console.log(`universe: ${j.parts.length} app(s), ${j.steps.length} step(s), first change ${j.first === null ? '-' : `${(j.first / 1000).toFixed(1)} s`}, ${state} ${(j.total / 1000).toFixed(1)} s`);
  settleApps();
  changed();
  const n = queue.shift();
  if (n) begin(n.said, n.via, n.id);
}
/** Apps that were closed while their worker was busy: it goes now. */
function settleApps() {
  for (const k of [...hands.keys()]) if (k !== 'kriya' && !view.open.includes(k) && !busyWith(k)) fire(k);
}

/** One app worker's part, from getting its app to its last words. */
async function part(j: Job, app: string, a: { task: string; facts?: string; file?: string; direct?: boolean; again?: string }, e: number): Promise<string> {
  let p = j.parts.find((x) => x.app === app);
  if (!p) j.parts.push((p = { app, task: a.task, s: 'waiting', t: 'Waiting', said: '' }));
  Object.assign(p, { task: a.task, s: hands.get(app)?.state === 'ready' ? 'working' : 'starting', t: hands.get(app)?.state === 'ready' ? 'Starting' : 'Its worker is starting' });
  j.title = working(j);
  changed();
  try {
    // Both at once: the app in the page, and its worker.
    const opened = openApp(app, a.file);
    opened.catch(() => {});
    const said = await turn(app, async (h) => {
      const o = await opened;
      const answer = { ...(h.guided ? {} : { guide: o.guide }), rev: o.rev, from_the_file: { summary: o.summary } };
      h.guided = true;
      since.delete(app);
      p!.s = 'working';
      p!.t = 'Reading';
      changed();
      return partPrompt({ said: j.said, task: a.task, facts: a.facts, direct: !!a.direct, opened: answer, seen: seen(), again: a.again });
    }, e);
    Object.assign(p, { s: 'done', t: said.includes(NOT_MINE) ? 'Handed on' : 'Done', said });
    return said;
  } catch (err) {
    if (e === epoch) {
      Object.assign(p, { s: 'failed', t: (err as Error).message });
      // Its engine may still go on: it is ended, and gets ready again.
      renew(app);
    }
    throw err;
  } finally {
    if (e === epoch) (j.title = working(j)), changed();
  }
}
const working = (j: Job) => {
  const n = j.parts.filter((p) => p.s === 'working' || p.s === 'starting');
  return n.length > 1 ? `${n.length} workers at once` : n.length ? `Working in ${nameOf(n[0]!.app)}` : j.parts.length ? 'Putting it together' : 'Dividing the work';
};

async function openApp(app: string, file?: string) {
  let what: { path: string; name: string } | null = null;
  if (file) {
    if (!fileHooks.resolve) throw new UniverseError(501, 'no_files', 'Opening files is not there yet.');
    what = await fileHooks.resolve(String(file).slice(0, 1000));
    if (!what) throw new UniverseError(404, 'no_file', `There is no file “${String(file).slice(0, 100)}” that Kriya may open.`);
  }
  await bridge.call(app, 'need');
  return bridge.call(app, 'open', what);
}

// ---------------------------------------------------------------- the calls of the workers (verbs.ts)

/** app_work: Kriya hands out parts; they run at the same time; the answer has every result. */
export async function appWork(a: { name: string; facts?: string; parts: { app: string; task: string; file?: string }[] }, workerId: string | null) {
  if (deskWorker(workerId) !== 'kriya') throw new UniverseError(403, 'refused', `Only Kriya in ${NAME} hands out work to its apps.`);
  const j = job;
  if (!j || !live()) throw stopped();
  const e = epoch;
  const ids = a.parts.map((p) => p.app);
  for (const id of ids) {
    const x = appOf(id);
    if (!x || x.status === 'coming' || x.kind !== 'app') throw new UniverseError(400, 'no_app', `There is no app “${id}” to work in. There are: ${apps.filter((y) => y.kind === 'app' && y.status !== 'coming').map((y) => y.id).join(', ')}.`);
    if (busyWith(id)) throw new UniverseError(409, 'busy', `${x.name}'s worker is still at its last part.`);
  }
  if (new Set(ids).size !== ids.length) throw new UniverseError(400, 'bad_request', 'One part per app in one call: join them.');
  j.name = a.name.replace(/\s+/g, ' ').trim().slice(0, 60) || j.name;
  j.lead = ids[0] ?? null;
  const got = await Promise.allSettled(a.parts.map((p) => part(j, p.app, { task: p.task, facts: a.facts, file: p.file }, e)));
  if (e !== epoch) throw stopped();
  return { results: got.map((r, i) => ({ app: ids[i], ok: r.status === 'fulfilled', ...(r.status === 'fulfilled' ? { from_the_worker: r.value } : { error: (r.reason as Error).message }) })) };
}

export function appShow(a: { app: string; tab?: string }, workerId: string | null) {
  if (deskWorker(workerId) !== 'kriya') throw new UniverseError(403, 'refused', `Only Kriya in ${NAME} may do that.`);
  if (!live()) throw stopped();
  const x = appOf(a.app);
  if (!x || x.status === 'coming') throw new UniverseError(400, 'no_app', `There is no app “${a.app}”.`);
  bridge.tell({ type: 'show', app: x.id, ...(a.tab ? { tab: a.tab } : {}) });
  return { ok: true };
}

/** open, look, do: an app worker's own app, and only while its part runs. */
export async function appCall(method: 'open' | 'look' | 'do', a: any, workerId: string | null): Promise<any> {
  const app = deskWorker(workerId);
  if (!app || app === 'kriya') throw new UniverseError(403, 'refused', `Only the app workers of ${NAME} may use this.`);
  const j = job;
  const p = live() ? j!.parts.find((x) => x.app === app && x.s === 'working') : null;
  if (!p) return refusal(stopped());
  const e = epoch;
  const more = () => {
    const s = [...(since.get(app) ?? [])];
    since.delete(app);
    return s.length ? { since: `The person changed: ${s.join(', ')}` } : {};
  };
  try {
    if (method === 'open') {
      const o = await openApp(app, a.file);
      const h = hands.get(app)!;
      const guide = h.guided ? {} : { guide: o.guide };
      h.guided = true;
      return { ...guide, rev: o.rev, from_the_file: { summary: o.summary }, ...more() };
    }
    if (method === 'look') {
      const o = await bridge.call(app, 'look', { what: a.what ?? '', ...(a.max ? { max: a.max } : {}) });
      return { rev: o.rev, from_the_file: { text: o.text }, ...(o.more ? { more: o.more } : {}), ...more() };
    }
    p.t = String(a.label).replace(/\s+/g, ' ').trim().slice(0, 60) || 'Working';
    changed();
    let o = await bridge.call(app, 'do', { rev: a.rev, label: p.t, commands: a.commands });
    if (o.ask) {
      if (!(await askPerson(app, o.ask, workerId!))) return refusal(new UniverseError(403, 'needs_yes', 'Not done: the person did not say yes.'));
      if (e !== epoch) return refusal(stopped());
      o = await bridge.call(app, 'do', { rev: a.rev, label: p.t, commands: a.commands, approved: { action: o.ask.action, target: o.ask.target } });
      if (o.ask) return refusal(new UniverseError(409, 'needs_yes', 'Not done: what it would do is not what the person said yes to.'));
    }
    if (o.stopped) return refusal(stopped());
    if (o.conflict) return { error: 'Nothing was changed: the person changed the same spot.', code: 'conflict', from_the_file: { conflict: o.conflict }, rev: o.rev };
    if (o.stepId) {
      j!.steps.push({ app, inst: view.inst[app] ?? '', id: o.stepId, label: p.t });
      j!.first ??= Date.now() - j!.at;
      changed();
    }
    return { rev: o.rev, ...(o.ids ? { ids: o.ids } : {}), ...(o.check ? { from_the_file: { check: o.check } } : {}), ...more() };
  } catch (err) {
    if (err instanceof UniverseError) return refusal(err);
    throw err;
  }
}
const refusal = (e: UniverseError) => ({ error: e.message, code: e.code });

// ---------------------------------------------------------------- questions: sending by click or voice, the rest by click

const question = (): Approval | null => (asking && store.state.approvals.find((a) => a.id === asking!.approval && a.status === 'pending')) || null;

/** One question at a time, in Kriya's own store of approvals; it waits for the person. */
function askPerson(app: string, k: { action: string; target: string; title: string; details: string; recipients: string[] }, workerId: string): Promise<boolean> {
  const e = epoch;
  const one = askChain.then(() => {
    if (e !== epoch) return false;
    if (!/^[a-z][\w-]*(\.[\w-]+)+$/i.test(k.action) || !k.target) throw new UniverseError(400, 'bad_command', 'The app asked without saying what for.');
    return new Promise<boolean>((ok) => {
      const { approval_id } = canvas.requestApproval({ title: k.title || `${nameOf(app)}: ${k.action}?`, details: k.details, universe: true, ...guard.approvalExtras(`w-${workerId}`, k) });
      const t = setTimeout(() => (canvas.cancelApprovals([approval_id]), decide(false)), ASK_MS);
      const decide = (yes: boolean) => {
        clearTimeout(t);
        asking = null;
        ok(yes);
        changed();
      };
      asking = { approval: approval_id, decide };
      changed();
    });
  });
  askChain = one.catch(() => {});
  return one;
}
function decided(a: Approval) {
  if (asking?.approval === a.id) asking.decide(a.status === 'approved');
}
function dropQuestion() {
  if (!asking) return;
  canvas.cancelApprovals([asking.approval]);
  asking.decide(false);
}
function answer(b: any) {
  const a = question();
  if (!a || a.id !== b?.id) throw new UniverseError(409, 'stale', 'That question is not the one showing any more. Nothing was decided.');
  if (typeof b.yes !== 'boolean' || (b.via !== 'click' && b.via !== 'voice')) throw new UniverseError(400, 'bad_request', 'Give yes (true or false) and via (click or voice).');
  const spoken = b.via === 'voice';
  if (b.yes && spoken) {
    if (!voiceAllowed(a)) throw new UniverseError(403, 'click_needed', 'This one needs a click.');
    if (!isSpokenYes(b.said)) throw new UniverseError(400, 'not_a_yes', 'Say “approve” or “yes, send it”, or click.');
  }
  canvas.decide(a.id, b.yes ? 'approve' : 'changes', null, spoken, spoken ? 'universe' : undefined);
  return { done: true };
}

// ---------------------------------------------------------------- stop, go on, undo

/** The engine's program and what it runs, now; then the worker gets ready again, with its conversation. */
function renew(key: string) {
  const h = hands.get(key);
  if (!h) return;
  h.state = 'starting';
  setStatus(key, 'idle');
  h.ready = endProgram(h.s).then(() => warm(key, h));
}

/** From here on nothing of the running request counts any more. Resolves once the open steps are rolled back. */
async function endWork(j: Job) {
  epoch++;
  const on = j.parts.filter((p) => p.s === 'working' || p.s === 'starting');
  dropQuestion();
  for (const p of on) bridge.drop(p.app);
  for (const p of on) Object.assign(p, { s: 'stopped', t: 'Stopped' });
  for (const p of j.parts) if (p.s === 'waiting') p.t = 'Not started';
  for (const k of ['kriya', ...on.map((p) => p.app)]) if (hands.get(k)?.state === 'working' || on.some((p) => p.app === k)) renew(k);
  if (bridge.open) await Promise.all(on.map((p) => bridge.call(p.app, 'stop').catch(() => {})));
}
async function halt(why: string) {
  const j = job!;
  const t0 = Date.now();
  j.state = 'stopped';
  j.total = t0 - j.at;
  j.title = why;
  f.running = null;
  queue = [];
  if (j.steps.length && !jobs.includes(j)) jobs = [...jobs, j].slice(-20);
  const done = endWork(j);
  chat('event', `${why}: ${j.name}`, { requestId: j.id });
  changed();
  await done;
  settleApps();
  changed();
}
export async function stop() {
  if (!live()) return { stopped: false };
  await halt('Stopped');
  return { stopped: true };
}

const canGoOn = () => !!job && (job.state === 'stopped' || job.state === 'failed');
function goOn() {
  need();
  if (!canGoOn()) throw new UniverseError(409, 'nothing', 'There is nothing to go on with.');
  const j = job!;
  chat('user', 'Go on', { goOn: true });
  before = null;
  jobs = jobs.filter((x) => x !== j); // it is one request again, with one Undo
  const did = j.steps.length ? `Finished steps, still there: ${j.steps.map((s) => `${nameOf(s.app)}: ${s.label}`).join('; ')}.` : 'No step was finished.';
  const parts = j.parts.length ? ` Parts: ${j.parts.map((p) => `${p.app} ${p.s === 'done' ? `done (${p.said})` : 'not done'}`).join('; ')}.` : '';
  j.at = Date.now();
  j.first = null;
  void run(j, `[The person says: go on. The request below was cut off. ${did}${parts} Look at what is there first, then do only the rest.]`);
  return { how: 'started' };
}

let turning: Promise<unknown> = Promise.resolve();
const inTurn = <T>(f2: () => Promise<T>): Promise<T> => {
  const r = turning.then(f2);
  turning = r.catch(() => {});
  return r;
};

/** The last request's steps, the newest first, in every app. What the person changed afterwards stays. */
export const undo = () =>
  inTurn(async () => {
    if (live()) await halt('Stopped');
    const j = jobs.at(-1);
    if (!j) {
      note = { icon: 'circle-help', title: 'Nothing to undo', sub: 'Kriya has not changed anything yet.' };
      return changed(), { undone: false };
    }
    let left = 0;
    const lost = new Set<string>();
    const did = new Set<string>();
    const kept = new Set<string>(); // another file is open there by now: what was done in the one before stays
    for (const s of [...j.steps].reverse()) {
      if (view.inst[s.app] !== s.inst) {
        lost.add(s.app); // the app was closed or loaded again: its history went with it
        continue;
      }
      try {
        const r = await bridge.call(s.app, 'undo', s.id);
        left += r.left;
        (r.undone || r.left ? did : kept).add(s.app);
      } catch {
        lost.add(s.app);
      }
    }
    jobs = jobs.filter((x) => x !== j);
    const where = [...new Set(j.steps.map((s) => s.app))].filter((a) => did.has(a) && !lost.has(a));
    if (where.length) undone.push(j);
    if (job === j) j.state = 'undone';
    const gone = lost.size ? `${list([...lost])} was closed or loaded again since, so its part could not be taken back.` : '';
    const still = kept.size ? `Some of the work in ${list([...kept])} is still there: another file was opened, or the first copy brought back, since.` : '';
    note = {
      icon: 'rotate-ccw', title: where.length ? `Undone: ${j.name}` : 'This can’t be undone any more',
      sub: [left ? `I left ${left === 1 ? '1 thing' : `${left} things`}, as you changed ${left === 1 ? 'it' : 'them'}.` : where.length ? `Taken back in ${list(where)}. What you typed yourself is still there.` : '', gone, still].filter(Boolean).join(' '),
    };
    chat('event', note.title, { requestId: j.id });
    changed();
    return { undone: where.length > 0, left };
  });

const canRedo = (j: Job | undefined) => !!j && !live() && j.steps.every((s) => view.inst[s.app] === s.inst && view.redo.includes(s.app));
export const redo = () =>
  inTurn(async () => {
    const j = undone.at(-1);
    if (!canRedo(j)) return { redone: false };
    let left = 0;
    for (const s of j!.steps) left += await bridge.call(s.app, 'redo', s.id).then((r) => r.left + (r.done ? 0 : 1), () => 1);
    undone = undone.filter((x) => x !== j);
    jobs.push(j!);
    if (job === j) j!.state = 'done';
    note = { icon: 'check', title: `Put back: ${j!.name}`, ...(left ? { sub: `${left === 1 ? '1 thing' : `${left} things`} could not be put back, as you changed ${left === 1 ? 'it' : 'them'}.` } : {}) };
    changed();
    return { redone: true, left };
  });

/** An app's own short sentence: straight to the app, also while bigger work runs. One Undo of its own. */
async function small(said: string, m: { app: string; label: string; commands: Record<string, unknown>[] }) {
  const t0 = Date.now();
  let o: any;
  try {
    o = await bridge.call(m.app, 'do', { rev: null, label: m.label, commands: m.commands });
  } catch (e) {
    if (!live()) (note = { icon: 'circle-help', title: (e as Error).message }), changed();
    return { done: false, title: (e as Error).message };
  }
  if (o.ask || o.conflict || o.stopped) return { done: false, title: 'That did not work.' };
  if (o.stepId) {
    const j: Job = { id: newId('u'), said, via: 'typed', name: m.label.toLowerCase(), state: 'done', parts: [], steps: [{ app: m.app, inst: view.inst[m.app] ?? '', id: o.stepId, label: m.label }], direct: m.app, title: m.label, lead: m.app, at: t0, first: Date.now() - t0, total: Date.now() - t0 };
    // While bigger work runs, that one is still the newest for Undo.
    jobs = [...jobs, j].slice(-20);
    undone = [];
  }
  const title = o.check ? String(o.check).slice(0, 120) : `Done: ${m.label}`;
  if (!live()) note = { icon: 'check', title };
  changed();
  return { done: true, title, ms: Date.now() - t0 };
}

function remove(b: any) {
  queue = queue.filter((x) => x.id !== b?.id);
  changed();
  return {};
}

// ---------------------------------------------------------------- the state

export function state() {
  const l = deps.enginesNow();
  const w = f.choice ? l.find((e) => e.id === f.choice!.model.split('/')[0]) : undefined;
  const why = started && l.length && (!w || engineWhy(w) || !offers(w.id)) ? engineWhy(w) ?? 'This model is no longer offered. Choose another one.' : null;
  const a = question();
  const j = job;
  const last = jobs.at(-1);
  const phase = !started ? 'notready' : a ? 'asking' : live() ? 'working' : why ? 'notready' : note ? 'note' : f.running ? 'cut' : j ? j.state : 'idle';
  return {
    boot: BOOT, rev, name: NAME, phase, started,
    modelLabel: f.choice?.label ?? null, effort: f.choice?.effort ?? null,
    heard: j?.said ?? null,
    job: j && { id: j.id, name: j.name, state: j.state, title: j.title, parts: j.parts.map(({ app, s, t }) => ({ app, s, t })), lead: j.lead, steps: j.steps.length, sent: j.steps.map((s) => ({ app: s.app, label: s.label })).slice(-40), first: j.first, total: j.total, goOn: canGoOn() },
    workers: Object.fromEntries([...hands].map(([k, h]) => [k, h.state])),
    waiting: queue.map(({ id, said }) => ({ id, text: said })),
    note: live() ? null : note,
    ask: a ? { id: a.id, question: a.title, detail: a.details, action: a.outward?.action ?? '', target: a.outward?.target ?? null, recipients: a.outward?.recipients ?? [], voiceAllowed: voiceAllowed(a), warnings: a.warnings ?? [] } : null,
    cut: f.running && !live() ? f.running.said : null,
    error: why,
    selection: selection && { app: selection.app, label: selection.label },
    undo: last ? last.name : null,
    redo: canRedo(undone.at(-1)) ? undone.at(-1)!.name : null,
  };
}
function changed() {
  save();
  rev++;
  bridge.tell({ type: 'state', ...state() });
}

const publicApps = () => apps.map(({ id, name, icon, status, kind, module, about, opens }) => ({ id, name, icon, status, kind, module, about, opens }));
async function options() {
  return { name: NAME, apps: publicApps(), ...choices(await deps.engines(3000), f.choice), started };
}
async function start(b: any) {
  const c = chosen(b, await deps.engines(20_000));
  const same = started && f.choice?.model === c.id && f.choice.effort === c.effort;
  if (!same) {
    if (live()) await halt('Stopped');
    for (const k of [...hands.keys()]) fire(k);
  }
  f.choice = { model: c.id, label: c.label, effort: c.effort };
  started = true;
  hire('kriya');
  for (const id of view.open) if (appOf(id)?.kind === 'app') hire(id);
  publishWorkers();
  changed();
  return {};
}
/** "Go on" or "Leave it" for a request that a restart of Kriya cut off. */
function cut(b: any) {
  const r = f.running;
  if (!r || live()) return {};
  f.running = null;
  if (b?.again) need(), begin(r.said, r.via);
  else changed();
  return {};
}
/** The page goes away on purpose (a browser's page: its apps go with it). */
async function leave() {
  if (live()) await halt('The desk was closed');
  return {};
}

export const isOn = () => f.on;
export async function setOn(on: unknown) {
  if (typeof on !== 'boolean') throw new UniverseError(400, 'bad_request', 'on: true or false');
  if (on !== f.on) {
    if (!on) {
      if (live()) await halt('Stopped');
      for (const k of [...hands.keys()]) fire(k);
      started = false;
      for (const c of [...conns]) c.close(4403, `${NAME} is off`);
    }
    f.on = on;
    changed();
    bus.publish({ type: 'universe', on, name: NAME });
    if (!on) await ending;
  }
  return { on: f.on };
}
/** After store.load(): nothing goes on unseen, and nothing starts by itself. */
export function restore() {
  for (const w of store.state.workers.filter((x) => x.universe)) {
    const s = deps.session((w.harness ?? 'claude') as HarnessName, `w-${w.id}`, w.llmService ?? '');
    store.update(() => ((s.record.turn = null), (w.status = 'stopped'), (w.finishedAt ??= now())));
    ending = ending.then(() => endProgram(s));
  }
  canvas.cancelApprovals(store.state.approvals.filter((a) => a.universe && a.status === 'pending').map((a) => a.id));
}

// ---------------------------------------------------------------- HTTP and the socket

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
type ReadJson = (req: http.IncomingMessage, limit?: number) => Promise<any>;
export interface Who {
  owner: boolean;
  panel: boolean;
}
const conns = new Set<ws.WsConn>();
const refused = (who: Who): UniverseError | null =>
  !who.owner ? new UniverseError(401, 'signed_out', 'Sign in to Kriya first.')
    : !who.panel ? new UniverseError(403, 'refused', `Only Kriya’s own window may use ${NAME}.`)
      : !f.on ? new UniverseError(404, 'off', `${NAME} (Beta) is off. Turn it on in Settings.`)
        : null;
const CALLS: Record<string, (b: any) => unknown> = { start, say, answer, stop, undo, redo, 'go-on': goOn, cut, remove, leave };

export async function publicRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL, json: Json, readJson: ReadJson, who: Who): Promise<boolean> {
  const p = url.pathname;
  if (!p.startsWith('/api/universe/')) return false;
  res.setHeader('cache-control', 'no-store');
  try {
    const no = refused(who);
    if (no) throw no;
    const name = p.slice('/api/universe/'.length);
    if (name === 'ws') throw new UniverseError(426, 'bad_request', 'a WebSocket upgrade is required');
    if (name === 'options' && req.method === 'GET') return json(res, 200, await options()), true;
    if (name.startsWith('files/') && req.method === 'POST') {
      const app = appOf(url.searchParams.get('app') ?? '');
      if (!app || app.status === 'coming' || app.kind !== 'app') throw new UniverseError(403, 'no_app', 'No such app.');
      if (!fileHooks.route) throw new UniverseError(501, 'no_files', 'Files are not there yet.');
      return await fileHooks.route(req, res, url, app.id), true;
    }
    const call = Object.hasOwn(CALLS, name) ? CALLS[name]! : null;
    if (!call || req.method !== 'POST') throw new UniverseError(404, 'not_found', 'not found');
    const r = await call(await readJson(req, 64 * 1024));
    return json(res, 200, { ...(r as object), state: state() }), true;
  } catch (e) {
    const c = e as UniverseError;
    const status = typeof c.status === 'number' ? c.status : 500;
    if (status === 500) console.error(`universe ${p}:`, e);
    if (res.headersSent) return res.end(), true;
    return json(res, status, { error: c.message, code: c.code ?? (status === 400 ? 'bad_request' : 'error') }), true;
  }
}

/** GET /api/universe/ws?page=<id>: the desk's page. Calls to the apps and the state go out, answers and events come in. */
export function upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, who: Who): boolean {
  const u = new URL(req.url ?? '/', 'http://local');
  if (u.pathname !== '/api/universe/ws') return false;
  const no = refused(who);
  if (no) return ws.refuse(socket, no.status, no.message), true;
  const page = u.searchParams.get('page') ?? '';
  if (!/^[\w-]{8,64}$/.test(page)) return ws.refuse(socket, 400, 'which page?'), true;
  const c = ws.accept(req, socket, head, { maxText: 256 * 1024, maxBinary: 1024 });
  if (!c) return true;
  conns.add(c);
  if (page !== bridge.page) (view = { front: null, open: [], files: {}, redo: [], inst: {} }), (selection = null);
  const keep = setInterval(() => c.ping(), 25_000);
  keep.unref();
  c.on('close', () => {
    clearInterval(keep);
    conns.delete(c);
    bridge.detach(c);
  });
  c.on('text', (t: string) => (/^\{"type":"ping"/.test(t) ? c.send('{"type":"pong"}') : bridge.message(c, t)));
  bridge.attach(c, page);
  c.send(JSON.stringify({ type: 'state', ...state() }));
  return true;
}

/** Tests only. */
export const _test = {
  bridge, hands: () => hands, job: () => job, jobs: () => jobs, saved: () => f,
  idle: async () => {
    await turning;
    await Promise.all([...hands.values()].map((h) => h.ready));
    await ending;
  },
  crash: () => {
    epoch++;
    hands.clear();
    job = null;
    jobs = [];
    undone = [];
    queue = [];
    note = null;
    before = null;
    asking = null;
    started = false;
    since.clear();
    selection = null;
    view = { front: null, open: [], files: {}, redo: [], inst: {} };
    for (const c of [...conns]) c.close(1001, 'restart');
  },
};
export type { Method };
