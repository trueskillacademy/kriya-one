import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import * as agentDesktop from './agentdesktop.ts';
import { compactWorkerIfDue } from './autocompact.ts';
import { bus } from './bus.ts';
import * as canvas from './canvas.ts';
import { knownEngines } from './coach.ts';
import { deletion } from './companiondelete.ts';
import { baseName, INSTRUCTIONS, isCarryOn, isSpokenYes, isStop, parseReply, plainStep, voiceAllowed } from './companionrules.ts';
import { config, defaultClaudeModel, paths } from './config.ts';
import * as desktop from './desktopdriver.ts';
import * as engineRegistry from './engineregistry.ts';
import { NAMED, safeEngine, safeFor } from './enginesafety.ts';
import * as guard from './guard.ts';
import { newHarnessSession, type HarnessName, type HarnessSession } from './harness.ts';
import { workerInstructions } from './instructions.ts';
import { killBelow } from './killtree.ts';
import * as limits from './limits.ts';
import * as ws from './linkws.ts';
import { oneHostLink } from './onehostlink.ts';
import * as computer from './onecomputer.ts';
import * as oneServices from './oneservices.ts';
import type { SessionSpec } from './session.ts';
import { newId, now, store, type Approval, type Worker } from './store.ts';
import { paneInfo } from './tmux.ts';
import { installedOf, mcpServersFor } from './tools.ts';
import type { TranscriptEvent } from './transcript.ts';
import { forgetSession, knownRedactor, workerHooks, workersView } from './workers.ts';

// Companion (Beta): a small window that listens all the time, and the one standing worker behind it. The window is
// web/companion/ and desktop/companionwin.mjs; this file is the worker, its calls (HTTP) and its state (WebSocket).
//
//   - One worker per Kriya, a record of its own kind (Worker.companion): workers.ts never pumps, nudges or resumes it.
//     Every request is one turn of the same conversation. It has a trusted worker's tools, and the desktop tool.
//   - A sentence said while it works goes into the running turn where the engine takes one (Session.steer), else it waits.
//   - Stop ends the desktop step and the turn's whole process tree; nothing waits for the model. What was cut off waits
//     as "unfinished" until the user says carry on; so does work cut off by a restart, sleep, lock or close.
//   - Requests are also messages of the user in Kriya's chat (meta.companion): desktopdriver.ts lets the desktop go on
//     after a Stop only once the user wrote again. The assistant is not prompted by them.
//   - Approvals: request_approval, for this one worker, one open question at a time, in the assistant's own store with
//     the same checks (guard.ts). It can ask, never answer. By voice only sending (companionrules.ts, canvas.ts decide).
//   - On unless the user switched it off (Settings): its menu entries are there, and nothing starts before they open it and
//     it starts. Off also ends what the chat does in the user's apps, and keeps it off (agentdesktop.ts followCompanion).
//   - Every call is the signed-in panel's only.

export class CompanionError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type Phase = 'idle' | 'working' | 'asking' | 'paused' | 'stopped' | 'error' | 'notready';
type Via = 'voice' | 'typed';
type Why = 'stop' | 'error' | 'restart' | 'locked' | 'sleep' | 'closed';
type PausedBy = Exclude<Why, 'stop' | 'error'>;
interface Item {
  id: string;
  text: string;
  via: Via;
  at: string;
  kind: 'next' | 'unfinished';
  held: boolean;
  /** Why it is unfinished. */
  why?: Why;
  /** Said while it ran: part of it now. */
  adds?: string[];
  /** The answer to its question: what the worker is told instead of the text. */
  answer?: string;
  /** Just heard: it may be room talk, until its first step or its answer. */
  unsure?: boolean;
  chatId?: string;
}
interface Saved {
  on: boolean;
  /** auto false: the start screen waits for Start. */
  choice: { model: string; label: string; effort: string; auto?: boolean } | null;
  workerId: string | null;
  /** The request that runs: found here after a restart, it was cut off. */
  current: Item | null;
  waiting: Item[];
  /** What the open question belongs to. */
  asking: Item | null;
  seen: string[];
  /** Approvals of a delete command that were used: each is good for one run. */
  spent: string[];
  /** Told to the worker with its next request (a question that was cancelled, a recap). */
  notes: string[];
  pausedBy: PausedBy | null;
  stopped: boolean;
  lastRequest: { id: string; text: string; via: Via; at: string } | null;
  result: { text: string; file: string | null; at: string } | null;
  error: string | null;
}
interface Step {
  id: string;
  text: string;
  state: 'running' | 'done' | 'failed';
}
type Io = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
export interface Deps {
  engines: (waitMs: number) => Promise<engineRegistry.EngineRecord[]>;
  enginesNow: () => engineRegistry.EngineRecord[];
  session: (h: HarnessName, name: string, service: string) => HarnessSession;
  /** The computers joined to Kriya that Companion may be driving. */
  stopMachines: () => void;
}

const FILE = 'companion.json';
const TOOLS = ['desktop', 'web-browser', 'file-search'];
/**
 * The engines Companion offers (enginesafety.ts): only those where Kriya checks every shell command before it runs, so
 * that deleting needs the user's click (checkCommand): Claude Code and the local models, which run through it
 * (session.ts PreToolUse), and Antigravity in a locked session (agylock.ts), on a version that was tried.
 */
const NOT_OFFERED = 'This model is no longer offered. Choose another one.';
export const offers = (harness: string) => safeFor(harness, 'companion').ok;
/** Why Companion can't run on it, or null. */
const unsafe = (e: engineRegistry.EngineRecord): string | null => {
  const s = safeEngine(e, 'companion');
  return s.ok ? null : NAMED.includes(e.id) ? s.why! : NOT_OFFERED;
};
const TEXT_MAX = 4000;
const TURN_MS = 4 * 60 * 60_000;
/** How long after the last window went without a word its engine is put to sleep. */
const graceMs = () => Number(process.env.KRIYA_COMPANION_GRACE_MS) || 60_000;

let io: Io | null = null;
let deps: Deps = {
  engines: knownEngines,
  enginesNow: () => engineRegistry.list(),
  session: (h, name, service) => newHarnessSession(h, name, service),
  stopMachines: () => {
    const link = oneHostLink();
    for (const m of link?.machines() ?? []) if (!m.revokedAt && link!.online(m.id) && computer.isOn(m.id)) void computer.stop(link, m.id).catch(() => {});
  },
};
let f: Saved = blank();
let sess: HarnessSession | null = null;
let steps: Step[] = [];
/** Grows with every Stop, pause and close: a turn of an older one has nothing to say any more. */
let epoch = 0;
let pumping: Promise<void> | null = null;
/** The last program is being ended: the next one waits for it. */
let ending: Promise<unknown> = Promise.resolve();
let closing = false;
let fresh = false;
let sleepTimer: NodeJS.Timeout | null = null;
const conns = new Set<ws.WsConn>();
const BOOT = crypto.randomBytes(6).toString('hex');
let rev = 0;

function blank(): Saved {
  return { on: true, choice: null, workerId: null, current: null, waiting: [], asking: null, seen: [], spent: [], notes: [], pausedBy: null, stopped: false, lastRequest: null, result: null, error: null };
}
const save = () => io?.write(FILE, f);

export function init(o: Io, d: Partial<Deps> = {}) {
  io = o;
  deps = { ...deps, ...d };
  f = { ...blank(), ...(io.read<Saved>(FILE) ?? {}) };
  if (typeof f.on !== 'boolean') f.on = true; // never touched
  workerHooks.companionStop = stopFromList;
  canvas.companionHook.decided = decided;
  // An engine signed in or out: "notready" comes and goes.
  engineRegistry.onChange(() => conns.size && changed());
}

// ---------------------------------------------------------------- the worker's record

const worker = (): Worker | null => (f.workerId && store.state.workers.find((w) => w.id === f.workerId && w.companion && !w.untrusted)) || null;
/** Is this the one Companion worker? By the server's own record, never by a name or what a caller says. */
export const isCompanion = (workerId: string | null | undefined): boolean => !!workerId && worker()?.id === workerId;

function setStatus(status: Worker['status']) {
  const w = worker();
  if (!w || w.status === status) return;
  store.update(() => ((w.status = status), (w.finishedAt = status === 'stopped' ? now() : null)));
  publishWorkers();
}
const publishWorkers = () => bus.publish({ type: 'workers', workers: workersView() });

function session(): HarnessSession {
  const w = worker()!;
  return (sess ??= deps.session(w.harness ?? 'claude', `w-${w.id}`, w.llmService ?? ''));
}

function spec(): SessionSpec {
  const w = worker()!;
  const h = w.harness ?? 'claude';
  return {
    label: 'Companion',
    cwd: w.folder,
    model: w.model,
    effort: w.effort,
    mcpServers: mcpServersFor(session().token, w.tools, { workerFolder: w.folder }),
    allowTools: [],
    // The user's folders, as the assistant has them; not Kriya's own (its memory, its state).
    addDirs: [...new Set([...config.addDirs, ...config.fileRoots])].filter((d) => path.resolve(d) !== path.resolve(paths.home)),
    autoMemory: false,
    appendSystemPrompt: workerInstructions(h, INSTRUCTIONS, ''),
    companion: true,
  };
}

// ---------------------------------------------------------------- the models

export const engineWhy = (e: engineRegistry.EngineRecord | undefined): string | null =>
  !e ? 'This engine is not on this computer any more.'
    : !e.available ? e.why || `${e.label} is not installed here.`
      : e.signedIn === true || !NAMED.includes(e.id) ? unsafe(e)
        : e.id === 'local' ? 'No local model is set up (Settings → Models & services).'
          : `${e.label} is not signed in. Sign it in under Settings → AI engines.`;

/** Kriya's own lists (engineregistry.ts), the engines that are signed in. */
export const offered = (l: engineRegistry.EngineRecord[]) =>
  l.filter((e) => !engineWhy(e)).flatMap((e) => e.models.map((m) => ({ id: `${e.id}/${m.id}`, label: m.label, engine: e.id as string, engineLabel: e.label, efforts: e.efforts })));

async function options() {
  const [l, setup] = await Promise.all([deps.engines(3000), agentDesktop.desktopSetup(), desktop.listed()]);
  const no = desktop.whyNot();
  return {
    ...choices(l, f.choice),
    desktop: { ...setup, ready: !no && setup.state !== 'permission', why: setup.why ?? (no || null) },
    session: worker() ? { id: f.workerId!, phase: phase() } : null,
  };
}

/** The model and effort chosen in a start step (Companion's and the OS view's), checked against what is here. */
export function chosen(b: any, l: engineRegistry.EngineRecord[]) {
  const id = String(b?.model ?? '');
  const m = offered(l).find((x) => x.id === id);
  if (!m) {
    const e = l.find((x) => x.id === id.split('/')[0]);
    if (!l.length) throw new CompanionError(503, 'not_ready', 'Kriya has just started and is still checking which models are here. Try again in a moment.');
    if (e && e.available && e.signedIn === true && unsafe(e)) throw new CompanionError(409, 'model_gone', unsafe(e)!);
    if (e && NAMED.includes(e.id) && engineWhy(e)) throw new CompanionError(503, 'not_ready', engineWhy(e)!);
    throw new CompanionError(409, 'model_gone', NOT_OFFERED);
  }
  const effort = String(b?.effort ?? '');
  if (m.efforts.length ? !m.efforts.includes(effort) : effort) throw new CompanionError(400, 'bad_request', `Effort is one of ${m.efforts.join(', ') || 'none for this model'}.`);
  const harness = m.engine as HarnessName;
  const picked = id.slice(harness.length + 1);
  const model = picked || (harness === 'claude' ? defaultClaudeModel() : '');
  const service = harness === 'local' ? oneServices.anthropicLlms().find((s) => s.model === model || (s.models ?? []).includes(model))?.id ?? '' : '';
  return { id, label: m.label, effort, harness, model, service };
}

/** The models of the start step, and the last choice as it is now. */
export function choices(l: engineRegistry.EngineRecord[], c: Saved['choice']) {
  const models = offered(l);
  const there = c && models.find((m) => m.id === c.model);
  const why = !c || there ? null : !l.length ? 'Kriya is still checking which models are here.' : engineWhy(l.find((e) => e.id === c.model.split('/')[0])) ?? NOT_OFFERED;
  // The start screen names every engine; one that can't be used says why.
  const engines = l.filter((e) => NAMED.includes(e.id)).map((e) => {
    const no = engineWhy(e);
    return { id: e.id as string, label: e.label, ready: !no, ...(no ? { why: no } : {}), models: no ? [] : models.filter((m) => m.engine === e.id).map((m) => ({ id: m.id, label: m.label })), efforts: e.efforts };
  });
  return { models, engines, checking: !l.length, last: c ? { ...c, auto: c.auto !== false, ...(there ? { label: there.label } : {}), available: !!there, ...(why ? { why } : {}) } : null };
}

/** “Start by itself next time”, changed without starting. */
function auto(b: any) {
  if (typeof b?.auto !== 'boolean') throw new CompanionError(400, 'bad_request', 'auto is true or false.');
  if (f.choice) {
    f.choice = { ...f.choice, auto: b.auto };
    save();
  }
  return { ok: true };
}

async function start(b: any) {
  const { id, label, effort, harness, model, service } = chosen(b, await deps.engines(20_000));
  let w = worker();
  if (w && (w.harness ?? 'claude') !== harness) {
    // Another engine can't read this one's conversation: a new one, with what was said lately.
    if (halt('closed', true)) await ending;
    await session().reset();
    store.update(() => (w!.carryOver = null)); // what was said lately goes along instead
    f.notes = [...recap(), ...f.notes];
    fresh = true;
  }
  store.update((s) => {
    if (!w) {
      const id = newId('w');
      w = {
        id, name: 'Companion', companion: true, task: 'Works on this computer for you, from the Companion window.', approach: '', verification: '', folder: path.join(paths.workspaces, 'companion'), model, effort,
        tools: installedOf(TOOLS), extraDirs: [], status: 'idle', progress: [], result: null, pending: [], briefSent: true, nudges: 0, costUsd: 0, createdAt: now(), finishedAt: null,
      };
      s.workers.push(w);
      f.workerId = id;
    }
    Object.assign(w, { model, effort, tools: installedOf(TOOLS) });
    if (harness === 'claude') delete w.harness;
    else w.harness = harness;
    if (service) w.llmService = service;
    else delete w.llmService;
  });
  if (fresh || (sess && sess.harness !== harness)) {
    sess = null;
    forgetSession(w!.id);
  }
  fs.mkdirSync(w!.folder, { recursive: true });
  // Starts by itself next time, unless the user unticked that (a choice from before this existed: yes).
  const byItself = typeof b.auto === 'boolean' ? b.auto : f.choice?.auto !== false;
  f.choice = { model: id, label, effort, ...(byItself ? {} : { auto: false }) };
  closing = false;
  if (w!.status === 'stopped') setStatus('idle');
  publishWorkers();
  changed();
  return { sessionId: w!.id };
}

function recap(): string[] {
  const l = store.chatMessages(400).filter((m) => m.meta?.companion && !(m.meta.companion as any).notRequest).slice(-12);
  return l.length ? [`You take over from another model. The last things said, oldest first:\n${l.map((m) => `- ${m.role === 'user' ? 'The user' : 'Companion'}: ${m.text.slice(0, 500)}`).join('\n')}`] : [];
}

// ---------------------------------------------------------------- the state

const question = (): Approval | null => store.state.approvals.find((a) => a.companion && a.status === 'pending') ?? null;

function phase(): Phase {
  if (!worker()) return 'notready';
  const l = deps.enginesNow();
  if (!f.current && l.length && engineWhy(l.find((e) => e.id === (worker()!.harness ?? 'claude')))) return 'notready';
  if (question()) return 'asking';
  if (f.current) return 'working';
  if (f.error) return 'error';
  if (f.pausedBy && f.waiting.some((x) => x.held)) return 'paused';
  return f.stopped ? 'stopped' : 'idle';
}

export function state() {
  const w = worker();
  const p = phase();
  const a = question();
  const l = deps.enginesNow();
  return {
    boot: BOOT,
    rev,
    phase: p,
    sessionId: w?.id ?? null,
    model: w ? f.choice?.model ?? null : null,
    modelLabel: w ? f.choice?.label ?? null : null,
    effort: w?.effort ?? null,
    steps: steps.slice(-6),
    lastRequest: f.lastRequest,
    waiting: f.waiting.filter((x) => x.held || !x.answer).map(({ id, text, kind, held }) => ({ id, text, kind, held })),
    result: f.result,
    ask: a ? { id: a.id, question: a.title, detail: a.details, action: a.outward?.action ?? '', target: a.outward?.target ?? null, recipients: a.outward?.recipients ?? [], voiceAllowed: voiceAllowed(a), warnings: a.warnings ?? [] } : null,
    error: p === 'error' ? f.error : p === 'notready' && w ? engineWhy(l.find((e) => e.id === (w.harness ?? 'claude'))) : null,
    pausedBy: p === 'paused' ? f.pausedBy : null,
    fresh,
  };
}

/** Saved, and told to every window. */
function changed() {
  if (!f.waiting.some((x) => x.held && x.why !== 'stop' && x.why !== 'error')) f.pausedBy = null;
  save();
  rev++;
  const text = JSON.stringify({ type: 'state', ...state() });
  for (const c of conns) c.send(text);
}

// ---------------------------------------------------------------- requests

const chat = (role: 'user' | 'event', text: string, meta: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => store.postChat(role, text, { companion: { ...meta }, ...(role === 'event' ? { kind: 'companion' } : {}), ...more });

function need(): Worker {
  const w = worker();
  if (!w) throw new CompanionError(409, 'not_started', 'Choose a model and press Start first.');
  // Saved before its engine was left out, or its version isn't one that was tried.
  const e = deps.enginesNow().find((x) => x.id === (w.harness ?? 'claude'));
  const no = e ? unsafe(e) : offers(w.harness ?? 'claude') ? null : NOT_OFFERED;
  if (no) throw new CompanionError(409, 'model_gone', no);
  return w;
}

async function say(b: any) {
  const text = String(b?.text ?? '').replace(/\s+/g, ' ').trim();
  const id = String(b?.id ?? '');
  const via: Via = b?.via === 'voice' ? 'voice' : 'typed';
  if (!text || text.length > TEXT_MAX || !/^[\w-]{1,64}$/.test(id)) throw new CompanionError(400, 'bad_request', `Give a text of at most ${TEXT_MAX} characters and a message id.`);
  need();
  if (f.seen.includes(id)) return { accepted: true, how: 'next', duplicate: true };
  f.seen = [...f.seen, id].slice(-300);
  if (isStop(text)) return void (await stop()), { accepted: true, how: 'stopped' };
  if (isCarryOn(text) && f.waiting.some((x) => x.held)) return carryOn(), { accepted: true, how: 'carried-on' };
  // In Kriya's chat, as the user's own words: also what lets the desktop go on after a Stop. Not marked as spoken there
  // (meta.voice): the assistant may take a spoken message as the answer to one of its own questions.
  const m = chat('user', text, { via, id });
  const item: Item = { id, text, via, at: m.ts, kind: 'next', held: false, unsure: true, chatId: m.id };
  closing = closing && !conns.size;
  const cur = f.current;
  if (cur && sess?.steer) {
    const e = epoch;
    cur.adds = [...(cur.adds ?? []), text];
    if (await sess.steer(`[${via === 'voice' ? 'said' : 'typed'} while you work] ${text}`)) {
      f.lastRequest = { id, text, via, at: item.at };
      changed();
      return { accepted: true, how: 'added' };
    }
    cur.adds = cur.adds.filter((x) => x !== text);
    // Stopped in between: said before the Stop, so it doesn't start after it.
    if (e !== epoch) item.held = true;
  }
  f.waiting.push(item);
  const how = f.current || item.held || f.waiting.some((x) => x !== item && !x.held) ? 'next' : 'started';
  pump(); // a request that starts now is told once, as working
  if (how === 'next') changed();
  return { accepted: true, how };
}

const cutOff = (x: Item) => x.kind === 'unfinished' && x.held && (x.why === 'stop' || x.why === 'error');
/** It is a request, not room talk: they moved on, and what a Stop or a failure cut off is dropped (the conversation still knows it). */
function meant(x: Item) {
  if (!x.unsure) return;
  x.unsure = false;
  f.waiting = f.waiting.filter((i) => !cutOff(i));
  f.stopped = false;
}

const CUT: Record<Why, string> = { stop: 'the user pressed Stop', error: 'it failed', restart: 'Kriya was restarted', locked: 'the screen was locked', sleep: 'the computer went to sleep', closed: 'the window was closed' };

function promptOf(x: Item): string {
  const adds = x.adds?.length ? `\nSaid while you worked on it:\n${x.adds.map((a) => `- ${a}`).join('\n')}` : '';
  const said = `[${x.via === 'voice' ? 'said' : 'typed'}] ${x.text}${adds}`;
  const head = x.kind === 'unfinished' ? `The user says: carry on. This request was cut off because ${CUT[x.why ?? 'stop']}. First check what was really done (files, windows), then do only the rest.\n\n` : '';
  return [...f.notes, `${head}${x.answer ?? said}`].join('\n\n');
}

/** Runs what waits, one after the other. One loop at a time. */
function pump() {
  pumping ??= (async () => {
    for (let x; (x = f.waiting.find((i) => !i.held)); ) await run(x);
  })()
    .catch((e) => console.error('companion:', e))
    .finally(() => {
      pumping = null;
      if (f.waiting.some((i) => !i.held) && worker()) return pump();
      if (closing) sleepSoon(0);
    });
}

async function run(x: Item) {
  const e = epoch;
  const w = need();
  f.waiting = f.waiting.filter((i) => i !== x);
  f.current = x;
  const shown = f.result;
  const trouble = f.error;
  if (!x.answer) f.lastRequest = { id: x.id, text: x.text, via: x.via, at: x.at };
  f.result = null;
  f.error = null;
  fresh = false;
  steps = [];
  setStatus('working');
  changed();
  await ending;
  if (e !== epoch) return;
  const s = session();
  const prompt = promptOf(x);
  const onEvent = (ev: TranscriptEvent) => e === epoch && step(w, ev);
  let r: Awaited<ReturnType<HarnessSession['runTurn']>>;
  try {
    const c = await compactWorkerIfDue(w, { status: () => s.status(), runTurn: (p) => s.runTurn(spec(), p, { timeoutMs: 30 * 60_000 }), reset: () => s.reset() }, INSTRUCTIONS, { keep: (carry) => store.update(() => (w.carryOver = carry)) });
    if (e !== epoch) return void (ending = ending.then(() => endProgram(s)));
    // The summary goes with the next request that arrives, also when one was stopped before it did.
    const carry = c?.carry ?? w.carryOver;
    r = await s.runTurn(spec(), carry ? `${carry}\n\n${prompt}` : prompt, { timeoutMs: TURN_MS, onEvent, onReached: () => carry && store.update(() => (w.carryOver = null)) });
    if (r.sent && r.ok && carry) store.update(() => (w.carryOver = null));
  } catch (err) {
    r = { ok: false, sent: false, text: '', reason: 'error', error: (err as Error).message };
  }
  if (e !== epoch) {
    // Stopped: whatever it said or started since then is gone too.
    ending = ending.then(() => endProgram(s));
    return;
  }
  store.update(() => (w.costUsd = s.status()?.cost?.total_cost_usd ?? w.costUsd));
  f.current = null;
  const limit = (w.harness ?? 'claude') === 'local' ? null : limits.limitHit(r.text || r.error || '', Date.now(), process.env.TZ || 'UTC');
  if (r.ok && !limit) {
    f.notes = [];
    if (!done(x, r.text)) {
      // Room talk: what was to read before it is there again, a failure with its "Carry on" too.
      f.result = shown;
      if (f.waiting.some((i) => cutOff(i) && i.why === 'error')) f.error = trouble;
    }
  } else {
    if (r.sent) f.notes = [];
    failed(x, limit ? (limits.busyOnly(r.text || r.error || '') ? 'The AI is busy right now. Say carry on in a few minutes.' : 'The plan’s limit is reached. Say carry on when it is free again.') : plainError(r));
  }
  steps = steps.map((t) => (t.state === 'running' ? { ...t, state: r.ok ? 'done' : 'failed' } : t));
  if (!f.waiting.some((i) => !i.held)) setStatus('idle');
  changed();
}

function plainError(r: { reason: string; error?: string; text: string }): string {
  if (r.reason === 'timeout') return 'It took too long and was ended.';
  if (r.reason === 'exited') return 'The engine ended by itself.';
  if (r.reason === 'api-error') return `The model’s service had an error (${String(r.error ?? '').slice(0, 160)}). Say carry on to try again.`;
  const asks = /^session not ready \(attention: (.*)\)$/s.exec(r.error ?? '')?.[1];
  if (asks) return knownRedactor()(`The engine asks something Kriya can’t answer: “${asks.slice(0, 200)}” Open it once in a terminal and answer there. Then say carry on.`);
  return knownRedactor()(String(r.error || r.text || 'It did not work.')).slice(0, 400);
}

/** False: it was no request. */
function done(x: Item, reply: string): boolean {
  const p = parseReply(reply);
  if (!p) {
    // Not meant for Kriya: marked in the chat, where it then counts for nothing (desktopdriver.ts).
    const m = x.chatId && !x.adds?.length ? store.chatMessages(400).find((c) => c.id === x.chatId) : null;
    if (m) store.updateChat(m.id, { meta: { ...m.meta, companion: { ...(m.meta!.companion as object), notRequest: true } } });
    return false;
  }
  meant(x);
  const text = knownRedactor()(p.text).slice(0, 4000);
  f.result = { text, file: p.path ? baseName(p.path) : null, at: now() };
  chat('event', text, { requestId: x.id, ...(p.path ? { file: baseName(p.path), path: p.path } : {}) });
  return true;
}

function failed(x: Item, why: string) {
  f.error = why;
  const cut: Item = { ...x, kind: 'unfinished', held: true, why: 'error' };
  // It failed before anyone could tell whether it was a request: earlier work stays first, and a talking room doesn't pile up.
  if (x.unsure && f.waiting.some(cutOff)) f.waiting = [...f.waiting.filter((i) => !(cutOff(i) && i.unsure && i !== f.waiting.find(cutOff))), cut];
  else f.waiting.unshift(cut);
  chat('event', why, { requestId: x.id }, { error: true });
}

function step(w: Worker, ev: TranscriptEvent) {
  if (ev.kind === 'tool') {
    bus.publish({ type: 'activity', who: `worker:${w.name}`, text: ev.summary, tool: ev.name });
    const text = plainStep(ev);
    if (!text) return;
    if (f.current) meant(f.current);
    steps = [...steps, { id: ev.id, text: knownRedactor()(text), state: 'running' as const }].slice(-40);
  } else if (ev.kind === 'tool_result') {
    if (!steps.some((t) => t.id === ev.id)) return;
    steps = steps.map((t) => (t.id === ev.id ? { ...t, state: ev.ok ? 'done' : 'failed' } : t));
  } else return;
  changed();
}

// ---------------------------------------------------------------- stop, pause, carry on

/** The engine's program and every command it started, now. */
export async function endProgram(s: HarnessSession) {
  try {
    await killBelow((await paneInfo(s.tmuxName))?.pid);
  } catch {
    /* it has no pane */
  }
  await s.kill().catch(() => {});
}

/** Ends what runs and holds what waits. The question goes too, unless it can still be answered later. True: something was cut off. */
function halt(why: Why, cancelQuestion: boolean): boolean {
  const cur = f.current;
  const q = cancelQuestion ? question() : null;
  const asked = q ? f.asking : null;
  if (cur) {
    epoch++;
    const s = session();
    ending = ending.then(() => endProgram(s));
  }
  f.current = null;
  if (q) {
    canvas.cancelApprovals([q.id]);
    f.asking = null;
    f.notes.push(`(Your question “${q.title}” was cancelled, not approved: don’t do it. If it is still needed, ask again.)`);
  }
  const cut = [cur, asked].filter((x, i, l): x is Item => !!x && l.findIndex((y) => y?.id === x.id) === i);
  // The answer to a question still counts when it is taken up again: the worker is told both.
  f.waiting = [...cut.map((x) => ({ ...x, kind: 'unfinished' as const, held: true, why })), ...f.waiting.map((x) => ({ ...x, held: true, why: x.why ?? why }))];
  if (cur) steps = steps.map((t) => (t.state === 'running' ? { ...t, state: 'failed' } : t));
  if (why !== 'stop' && why !== 'error' && f.waiting.length) f.pausedBy = why;
  if (cur) setStatus('idle');
  return cut.length > 0;
}

/** The step on this computer, and on a joined one: ending the engine alone would let that one run to its end. */
function stopScreens() {
  desktop.stop();
  deps.stopMachines();
}

/** Stop: the desktop's step first, then the turn. Never waits for the model. */
export async function stop() {
  const drove = desktop.stop().wasDriving;
  if (f.current) deps.stopMachines();
  const cut = halt('stop', true);
  if (cut) {
    f.stopped = true;
    f.result = null;
  }
  changed();
  await ending;
  return { stopped: cut || drove };
}

/** Stop in the Workers list: the same, and its program is not kept ready. */
async function stopFromList() {
  await stop();
  if (sess) await endProgram(sess);
  setStatus('stopped');
}

function carryOn() {
  if (!f.waiting.some((x) => x.held)) return { carriedOn: false };
  need();
  chat('user', 'Carry on', { carryOn: true });
  f.waiting = f.waiting.map((x) => ({ ...x, held: false }));
  f.pausedBy = null;
  f.stopped = false;
  f.error = null;
  changed();
  pump();
  return { carriedOn: true };
}

function remove(b: any) {
  const x = f.waiting.find((i) => i.id === b?.id && (i.held || !i.answer));
  if (!x) throw new CompanionError(404, 'not_found', 'That request is not waiting any more.');
  f.waiting = f.waiting.filter((i) => i !== x);
  if (!f.waiting.some((i) => cutOff(i) && i.why === 'error')) f.error = null;
  changed();
  return { removed: true };
}

async function pause(b: any) {
  if (!['locked', 'sleep', 'closed'].includes(b?.reason)) throw new CompanionError(400, 'bad_request', 'reason is locked, sleep or closed.');
  if (f.current) stopScreens();
  if (f.current || f.waiting.some((x) => !x.held)) halt(b.reason, false);
  changed();
  await ending;
  return {};
}

async function close(b: any) {
  if (b?.work !== 'stop' && b?.work !== 'finish') throw new CompanionError(400, 'bad_request', 'work is stop or finish.');
  if (b.work === 'stop') {
    if (f.current) stopScreens();
    halt('closed', true);
  } else if (question()) {
    // Nobody is there to answer: that request waits, the others go on.
    const others = f.waiting;
    const running = f.current;
    f.waiting = [];
    f.current = null;
    halt('closed', true);
    f.waiting.push(...others);
    f.current = running;
  }
  closing = true;
  changed();
  await ending;
  if (!f.current) sleepSoon(0);
  return {};
}

/** The engine's program ends once nothing runs and no window is open; the conversation stays. */
function sleepSoon(ms: number) {
  if (sleepTimer) clearTimeout(sleepTimer);
  sleepTimer = setTimeout(() => {
    sleepTimer = null;
    if (f.current || pumping || (conns.size && !closing)) return;
    const s = sess;
    if (s) ending = ending.then(() => endProgram(s));
  }, ms);
  sleepTimer.unref();
}

// ---------------------------------------------------------------- approvals

/** request_approval from the Companion worker (verbs.ts): the assistant's own store, card and checks, one at a time. */
export function requestApproval(a: { title: string; details?: string; item_id?: string; action?: string; target?: string; recipients?: string[] }, caller: { session: string; workerId: string | null }) {
  if (!isCompanion(caller.workerId)) throw new CompanionError(403, 'refused', 'request_approval isn’t available to a worker');
  if (!f.current) throw new CompanionError(409, 'refused', 'No request is running: nothing to ask for.');
  if (a.item_id) throw new CompanionError(400, 'bad_request', 'Companion asks for one action, not for a canvas item.');
  const action = String(a.action ?? '').trim();
  const target = String(a.target ?? '').trim();
  if (!/^[a-z][\w-]*(\.[\w-]+)+$/i.test(action) || !target) throw new CompanionError(400, 'bad_request', 'Give the one action (like "mail.send") and its target.');
  const open = question();
  if (open) throw new CompanionError(409, 'refused', `A question is open already (“${open.title}”). End your turn: its answer comes as your next message.`);
  f.asking = { ...f.current, answer: undefined };
  const r = canvas.requestApproval({ title: a.title, details: a.details, companion: true, ...guard.approvalExtras(caller.session, { action, target, recipients: a.recipients }) });
  changed();
  return { ...r, note: 'The user sees the question now. End your turn; the answer comes as your next message.' };
}

const APPROVAL_MS = 10 * 60_000;
const COMMAND_MAX = 2000;

/**
 * companion_command_check, from the hook before each shell command of this one session: deleting outside its own folder
 * is asked here, with the whole command, and runs once, exactly as shown, after the user's click.
 */
export function checkCommand(a: { command: string; cwd: string }, caller: { session: string; workerId: string | null }) {
  if (!isCompanion(caller.workerId)) throw new CompanionError(403, 'refused', 'only for Companion’s own session');
  const w = worker()!;
  const d = deletion(a.command, { cwd: a.cwd || w.folder, own: w.folder });
  if (!d || d.own) return { ok: true };
  const target = `${a.command}\n(in ${a.cwd || w.folder})`;
  const ok = store.state.approvals.find(
    (x) => x.companion && x.status === 'approved' && !x.via && x.outward?.action === 'files.delete' && !f.spent.includes(x.id) && Date.now() - Date.parse(x.decidedAt ?? '') < APPROVAL_MS &&
      // The command as it was shown, or the one path its own question named.
      (x.outward.target === target || (d.targets?.length === 1 && x.outward.target === d.targets[0])),
  );
  if (ok) {
    f.spent = [...f.spent, ok.id].slice(-100);
    save();
    return { ok: true };
  }
  if (a.command.length > COMMAND_MAX) throw new CompanionError(403, 'refused', 'Not run: it deletes, and it is too long for the user to check. Delete with a short, plain command of its own.');
  const n = d.targets?.length ?? 0;
  const title = !n ? 'Run a command that deletes?' : n === 1 ? `Delete ${baseName(d.targets![0]!)}?` : `Delete ${n} files or folders?`;
  requestApproval({ title, details: `${n ? `${d.targets!.join('\n')}\n` : ''}Command: ${target}`, action: 'files.delete', target }, caller);
  throw new CompanionError(403, 'refused', `Not run: deleting needs the user's click. They see the question now (“${title}”). End your turn. If they approve, run exactly the same command again, once.`);
}

function answer(b: any) {
  const a = question();
  if (!a || a.id !== b?.id) throw new CompanionError(409, 'stale', 'That question is not the one showing any more. Nothing was decided.');
  if (typeof b.yes !== 'boolean' || (b.via !== 'click' && b.via !== 'voice')) throw new CompanionError(400, 'bad_request', 'Give yes (true or false) and via (click or voice).');
  const spoken = b.via === 'voice';
  if (b.yes && spoken) {
    if (!voiceAllowed(a)) throw new CompanionError(403, 'click_needed', 'This one needs a click.');
    if (!isSpokenYes(b.said)) throw new CompanionError(400, 'not_a_yes', 'Say “approve” or “yes, send it”, or click.');
  }
  canvas.decide(a.id, b.yes ? 'approve' : 'changes', null, spoken, spoken ? 'companion' : undefined);
  return { done: true };
}

/** canvas.ts decide(): a question of Companion's was answered, in its window or in the main panel. */
function decided(a: Approval) {
  const x = f.asking;
  f.asking = null;
  if (!x || !worker()) return changed();
  const said = a.status === 'approved' ? `The user APPROVED “${a.title}”. Do exactly that now, with approval_id "${a.id}".` : `The user said NO to “${a.title}”.${a.comment ? ` They said: ${a.comment}` : ''} Don’t do it. Finish without it.`;
  f.waiting.unshift({ ...x, kind: 'next', held: false, answer: `[answer] ${said}\n(It belongs to the request: ${x.text})` });
  f.stopped = false;
  changed();
  pump();
}

// ---------------------------------------------------------------- after a restart, on and off

/** After store.load(): what ran when Kriya ended waits for "carry on", and nothing starts by itself. */
export function restore() {
  const w = worker();
  if (!w) return;
  const s = session();
  store.update(() => (s.record.turn = null));
  // The engine's program outlives the server in tmux: it must not go on unseen.
  ending = ending.then(() => endProgram(s));
  const q = question();
  if (q) halt('restart', true); // cancelled, not approved; what it belongs to waits
  if (f.current || f.waiting.length) {
    const cur = f.current;
    f.waiting = [...(cur ? [{ ...cur, kind: 'unfinished' as const, why: 'restart' as const }] : []), ...f.waiting].map((x) => ({ ...x, held: true, why: x.why ?? 'restart' }));
    f.current = null;
    f.pausedBy = 'restart';
    f.stopped = false;
  }
  if (w.status !== 'stopped') setStatus('idle');
  changed();
}

export const isOn = () => f.on;
export async function setOn(on: unknown) {
  if (typeof on !== 'boolean') throw new CompanionError(400, 'bad_request', 'on: true or false');
  if (on !== f.on) {
    f.on = on;
    agentDesktop.followCompanion(on);
    if (!on) {
      if (f.current) stopScreens();
      else desktop.stop(); // a step the chat asked for
      halt('closed', true);
      for (const c of [...conns]) c.close(4403, 'Companion is off');
    }
    changed();
    bus.publish({ type: 'companion', on });
    if (!on) {
      await ending;
      if (sess) await endProgram(sess);
    }
  }
  return { on: f.on };
}

// ---------------------------------------------------------------- HTTP and the socket

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
type ReadJson = (req: http.IncomingMessage, limit?: number) => Promise<any>;
/** owner: signed in; panel: the request carries the panel page's own token (panelauth.ts). */
export interface Who {
  owner: boolean;
  panel: boolean;
}
const refusal = (who: Who): CompanionError | null =>
  !who.owner ? new CompanionError(401, 'signed_out', 'Sign in to Kriya first.')
    : !who.panel ? new CompanionError(403, 'refused', 'Only Kriya’s own window may use Companion.')
      : !f.on ? new CompanionError(404, 'off', 'Companion (Beta) is off. Turn it on in Settings.')
        : null;

const CALLS: Record<string, (b: any) => unknown> = { start, auto, say, answer, stop, 'carry-on': carryOn, remove, pause, close };

export async function publicRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL, json: Json, readJson: ReadJson, who: Who): Promise<boolean> {
  const p = url.pathname;
  if (!p.startsWith('/api/companion/')) return false;
  res.setHeader('cache-control', 'no-store');
  try {
    const no = refusal(who);
    if (no) throw no;
    const name = p.slice('/api/companion/'.length);
    if (name === 'ws') throw new CompanionError(426, 'bad_request', 'a WebSocket upgrade is required');
    if (name === 'options' && req.method === 'GET') return json(res, 200, await options()), true;
    const call = Object.hasOwn(CALLS, name) ? CALLS[name]! : null;
    if (!call || req.method !== 'POST') throw new CompanionError(404, 'not_found', 'not found');
    const r = await call(await readJson(req, 64 * 1024));
    return json(res, 200, { ...(r as object), state: state() }), true;
  } catch (e) {
    const c = e as CompanionError;
    const status = typeof c.status === 'number' ? c.status : 500;
    if (status === 500) console.error(`companion ${p}:`, e);
    return json(res, status, { error: c.message, code: c.code ?? (status === 400 ? 'bad_request' : 'error') }), true;
  }
}

/** GET /api/companion/ws: the state to the window, whole, after every change. */
export function upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, who: Who): boolean {
  if (new URL(req.url ?? '/', 'http://local').pathname !== '/api/companion/ws') return false;
  const no = refusal(who);
  if (no) return ws.refuse(socket, no.status, no.message), true;
  const c = ws.accept(req, socket, head, { maxText: 4096, maxBinary: 1024 });
  if (!c) return true;
  conns.add(c);
  closing = false;
  const keep = setInterval(() => c.ping(), 25_000);
  keep.unref();
  c.on('close', () => {
    clearInterval(keep);
    conns.delete(c);
    if (!conns.size) sleepSoon(closing ? 0 : graceMs());
  });
  c.on('text', (t: string) => /"type"\s*:\s*"ping"/.test(t) && c.send('{"type":"pong"}'));
  c.send(JSON.stringify({ type: 'state', ...state() }));
  return true;
}

/** Tests only. */
export const _test = {
  saved: () => f,
  idle: async () => {
    while (pumping) await pumping;
    await ending;
  },
  /** As if the server had ended: nothing in memory is left. */
  crash: () => {
    epoch++;
    pumping = null;
    sess = null;
    steps = [];
    closing = false;
    for (const c of [...conns]) c.close(1001, 'restart');
  },
};
