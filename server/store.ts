import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { bus, type ChatMessage } from './bus.ts';
import { paths } from './config.ts';
import { isNative } from './runtime.ts';
import type { Review } from './review.ts';
import type { CanvasLifecycle, CanvasLifecycleSource } from './canvaslifecycle.ts';
import type { WatchdogState } from './watchdog.ts';

// All durable state: one JSON file (written atomically, debounced) plus the chat log as JSON lines.
//
// 0.4.14 (responsiveness): the state file is written asynchronously (a temp file, then a rename), compact, and a
// failed write never takes the server down: the state stays in memory, the write is retried with back-off and
// /healthz says `stateWrite: "failing"` (0.4.13 threw from a timer and the server exited). A canvas item's state over
// SIDE_MIN is kept in its own file, state/canvas-state/<item>.json, written only when that state changes, and
// state.json holds `{"$stateRef": "<item>.json"}` in its place: a change to one item no longer rewrites every
// item's history (0.4.13: 69 MB pretty-printed per change, 242–325 ms of main thread each).

export interface InboxItem {
  id: string;
  ts: string;
  // Who it's from: 'you', 'approval', 'canvas', 'worker:<name>', 'system'.
  from: string;
  text: string;
  // The client that queued it (inbox.ts origin), so only that one speaks the reply.
  origin?: string;
  // The chat message it is, which shows whether it was taken in (sendnow.ts).
  chat?: string;
  // From the user's side but not surely their own words (a page, a file, a forwarded message): never into a running turn.
  waits?: true;
}

export interface SessionRecord {
  sessionId: string;
  token: string;
  configHash: string | null;
  // The turn in flight: the server resumes waiting for it after a restart.
  // head: how its prompt begins (screen.ts promptHead), to see after a restart whether it ever arrived.
  // owed: messages handed to it while it runs (sendnow.ts) that it has not read yet.
  turn: { sentAt: number; transcriptOffset: number; head?: string; owed?: { id: string; text: string }[] } | null;
  // Codex (codex.ts): the thread the next turn resumes; Antigravity (agy.ts): its conversation id. None before the
  // first turn and after a compaction.
  threadId?: string | null;
  // The Kriya server process its tools are linked through (buildrestart.ts linksEnded); null: no such links.
  server?: string | null;
  // NAT-UPG5: the build (config.build) that started the running session; another build restarts it between turns.
  build?: string | null;
}

export interface CanvasVersion {
  n: number;
  createdAt: string;
  // page: folder under canvas/<id>/v<n>/ with `entry`; url: an external URL.
  dir?: string;
  entry?: string;
  url?: string;
  backend?: boolean;
  // Origins an outside library of the page loads from (canvas_show outside_origins; csp.ts): scripts, styles, fonts.
  outside?: string[];
  note?: string;
  // url: why the site refuses to be framed (server/framecheck.ts), when it does; the panel shows a fallback card.
  frameBlocked?: string;
  // Point & say reviews of this version (the last few), so their pins can be shown again on a later version.
  reviews?: Review[];
  // CV1: the file or folder it was published from (canvas_show file / folder), for canvas_delete's "and its files".
  source?: string;
}

export interface CanvasItem {
  id: string;
  title: string;
  kind: 'page' | 'tool' | 'url';
  tool?: string;
  versions: CanvasVersion[];
  current: number;
  state: Record<string, unknown>;
  approvalId: string | null;
  createdAt: string;
  updatedAt: string;
  closed: boolean;
  /** CV3: when it was closed last (one closed before this was kept has none). */
  closedAt?: string;
  // CV2: automatic canvas lifecycle tagging (temporary | permanent | undecided); optional for backward compatibility.
  lifecycle?: CanvasLifecycle;
  lifecycleSource?: CanvasLifecycleSource;
  lifecycleReason?: string;
  /** An app made since apps have to be live (livecheck.ts). */
  live?: boolean;
}

export interface Approval {
  id: string;
  title: string;
  details: string;
  itemId: string | null;
  // The canvas version the approval was asked for, so tools can check the approved thing is the one they act on.
  version: number | null;
  status: 'pending' | 'approved' | 'changes' | 'cancelled';
  comment: string | null;
  createdAt: string;
  decidedAt: string | null;
  // The approval card in the chat, updated when the decision comes in.
  chatId?: string;
  // An approval asked for by spawn_host_worker: the exact brief the launchpad will run on the host once approved.
  hostWorker?: HostWorkerSpec | null;
  // An approval asked for by the desk verb: the one desk action (power.restart / power.shutdown) it allows, once.
  desk?: string;
  // How it was decided, when by voice: 'voice' (a take on the item or the clicker), 'chat' (a spoken message to the
  // assistant the panel recognised), 'voice-chat' (the agent, from the user's spoken chat message).
  via?: 'voice' | 'chat' | 'voice-chat' | 'companion' | 'universe';
  deskUsedAt?: string;
  // An outward action (guard.ts): what was approved, which outward_check compares with what the tool does.
  outward?: { action: string; target?: string; recipients?: string[] };
  // Asked by the Companion worker (companion.ts): the decision goes to it, and voice may only approve sending.
  companion?: boolean;
  // Asked for an app of the OS view (universe.ts): by the same rules, answered in its window.
  universe?: boolean;
  // Warning lines on the card (guard.ts): asked soon after an untrusted read, a new recipient.
  warnings?: string[];
  // A list approved in one go (vocab_suggest's words): the card shows each with a tick box; the user may untick some.
  list?: { label: string; detail?: string }[];
  // The indexes of the list the user unticked when approving (left out).
  unticked?: number[];
}

export interface HostWorkerSpec {
  name: string;
  task: string;
  approach: string;
  verification: string;
  // Host paths.
  folder: string;
  extra_dirs: string[];
  model: string;
  effort: string;
  // Guard rails the user lifts with this approval: sudo, restart-controlpanel, delete-outside-folder.
  allow: string[];
  // The machine it runs on, as registered in the launchpad (master, or another machine's id); absent = master. Fixed by the approval.
  target?: string;
  // What it runs on (harness.ts); absent = claude.
  harness?: 'claude' | 'codex' | 'agy' | 'local';
  // EN1: an engine (harness × model endpoint) by its id: resolved when it starts (the host subsystem).
  engine?: string;
  // A task job on a machine joined with Kriya Host: this fixed script (PowerShell on Windows, sh elsewhere), no AI
  // session, with a timeout in seconds. The user approves the script itself.
  kind?: 'task';
  script?: string;
  timeout_s?: number;
  // HS1: folders on the joined machine beyond its guard settings (path, rw or ro); approving the brief grants them.
  machine_folders?: { path: string; access: 'rw' | 'ro' }[];
  // (network / docker: an older approval's; ignored since 9 Dec 2026.)
  network?: string;
  docker?: boolean;
  // NAT-SHELL1 (0.5.4/0.5.5): the tools the worker's model gets ("full" | "shell-web" | legacy "shell" | list of generic tool names).
  toolset?: 'full' | 'shell-web' | 'shell' | string[];
  // NAT-SHELL2 (0.5.5): opt-in soft shell-first steering via system instruction (Codex, Antigravity, OpenCode).
  shellSoft?: boolean;
}

export type WorkerStatus = 'starting' | 'working' | 'idle' | 'done' | 'failed' | 'blocked' | 'stalled' | 'stopped';

export interface Worker {
  id: string;
  name: string;
  task: string;
  approach: string;
  verification: string;
  folder: string;
  model: string;
  effort: string;
  tools: string[];
  extraDirs: string[];
  status: WorkerStatus;
  progress: { ts: string; text: string }[];
  // learnings (LRN1): what it reported for later workers, as it sent them (the store keeps the guarded copies).
  result: { status: string; summary: string; verification: string; outputs: string[]; learnings?: { text: string; tags: string[] }[] } | null;
  // NOTIF1: it called finish and the report is not in the inbox yet (it goes out when the turn ends); saved, so a server
  // that ends meanwhile sends it when it starts again.
  report?: { at: string; learned: string } | null;
  // Messages waiting to be pasted into the worker's session (answers from the master, follow-ups).
  pending: string[];
  briefSent: boolean;
  nudges: number;
  costUsd: number;
  createdAt: string;
  finishedAt: string | null;
  // When it last called ask_master (the watchdog flags a question left unanswered).
  askedAt?: string;
  // When its session was last auto-compacted (autocompact.ts).
  autoCompactedAt?: string | null;
  // What it was given last and is not known to have reached its session yet: put back when it doesn't (COMPACT-STUCK1).
  inflight?: { brief: boolean; messages: string[] } | null;
  // Its summary turn before a compaction runs (a server restart finishes the compaction, not the work).
  compacting?: boolean;
  // Compacted: brief + summary, ahead of the next prompt until one reached the fresh session.
  carryOver?: string | null;
  // Waiting for the Claude plan's reset (limits.ts): its turn hit the usage limit, or new turns are held at 95%.
  limitWait?: { until: number; kind: 'limit' | 'hold' } | null;
  // What it runs on (harness.ts); absent = claude.
  harness?: 'claude' | 'codex' | 'agy' | 'local' | 'opencode' | 'pi' | 'qwen';
  // Local: the llm service it runs on (the agent's own, item 46); absent = the default llm service.
  llmService?: string;
  // EN1: the open-source engine it runs on (ossengines.ts: `opencode·inkling-2-mini`); absent: none.
  engine?: string;
  // It handles untrusted content (guard.ts): it may only read and report.
  untrusted?: boolean;
  // WORKERTOOL1: which of its tools nobody named by hand (the defaults for its task, or an automation's): a broken one
  // is left out, not a reason to stop. Which were left out, and why; and whether an automation started it (its run says so).
  optionalTools?: string[];
  toolsLeftOut?: string[];
  automation?: boolean;
  // LRN1 (0.4.15): the kind of task (given, or guessed from the brief), and the learnings put into its brief.
  kind?: 'coding' | 'research' | 'images' | 'mechanical';
  learnings?: { id: string; text: string; workerName: string; model: string; harness: string; date: string; seen: number }[];
  // MC1: a Meeting Coach session's worker (coach.ts drives it, one turn per transcript push; never pumped here).
  coach?: boolean;
  // The one standing Companion worker (companion.ts drives it; never pumped, nudged or resumed here).
  companion?: boolean;
  // The OS view (universe.ts drives them, the same way): 'kriya', who divides a request, or the app an app worker belongs to.
  universe?: string;
  // NAT-SHELL1 (0.5.4/0.5.5, toolset.ts): the toolset requested/effective ("shell-web" | legacy "shell" or custom list; absent = full),
  // whether its model saw images at spawn, and the plain-language "Tools the model got" line for its card.
  toolset?: 'full' | 'shell-web' | 'shell' | string[];
  vision?: boolean;
  toolsShown?: string;
  toolsetNote?: string;
  // NAT-SHELL2 (0.5.5): opt-in soft shell-first steering via system instruction (Codex, Antigravity, OpenCode).
  shellSoft?: boolean;
}

export interface ReviewModeState {
  on: boolean;
  seq: number; // bumped on every change, so a panel can tell a newer setting from the one it cached
  by: 'agent' | 'user';
  at: string;
}

export interface State {
  sessions: Record<string, SessionRecord>;
  inbox: InboxItem[];
  // NOTIF1: what the assistant took out of the inbox for the prompt it is on; back in the inbox if that never went in.
  inTurn?: InboxItem[];
  // review: the panels' Review mode (the focused item full screen), shared by every panel of this agent.
  canvas: { items: CanvasItem[]; focus: string | null; review?: ReviewModeState };
  approvals: Approval[];
  workers: Worker[];
  // After a compaction: the summary and recent messages, sent ahead of the next prompt in the new conversation.
  carryOver: string | null;
  // The watchdog's settings, the master's watches and the log of checks (watchdog.ts).
  watchdog?: WatchdogState;
  /** The user's tools that were made since apps have to be live (livecheck.ts), by slug. */
  liveTools?: string[];
  // The last auto-compaction of the master's conversation (autocompact.ts).
  autoCompact?: { lastAt?: string };
  // The harness the master last ran on (item 46): a change starts a new conversation with the last messages.
  masterHarness?: string;
  // The model the user switched the assistant to (item 76, modelswitch.ts), and the setting (env) it overrides.
  modelSwitch?: { model: string; effort: string; envModel: string; envEffort: string; at: string; v?: 2 } | null;
  // The last switches (modelswitch.ts): time on each model, for usage_today.
  modelLog?: { at: string; from: string; to: string; effort: string; mode: string }[];
}

const empty = (): State => ({ sessions: {}, inbox: [], canvas: { items: [], focus: null }, approvals: [], workers: [], carryOver: null });

export const now = () => new Date().toISOString();

/** HH:MM of a time in the server's time zone (TZ), for what the master and the user read. */
export const hhmm = (t: number | string | Date) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** Short, sortable-enough ids: a prefix and 6 random base36 chars. */
export const newId = (prefix: string) => `${prefix}${crypto.randomBytes(4).readUInt32BE().toString(36).padStart(6, '0').slice(-6)}`;

/** A canvas item's state bigger than this (serialized) lives in its own file. */
export const SIDE_MIN = 64 * 1024;
const sideDir = () => path.join(path.dirname(paths.stateFile), 'canvas-state');
const isItem = (o: any) => !!o && typeof o === 'object' && typeof o.id === 'string' && Array.isArray(o.versions) && typeof o.kind === 'string';

export function atomicWrite(file: string, data: string, mode?: number) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}

/**
 * SEC1: state.json 0600, and state/sessions sticky (the agent user, which may create files there, can't move a
 * session's folder aside to put its own conf/ — hooks — in its place). Returns whether the file was open to others
 * before (an install from 0.4.11).
 */
function secureStateFile(): boolean {
  let exposed = false;
  try {
    const st = fs.lstatSync(paths.stateFile);
    if (st.isFile() && st.uid === process.getuid?.() && (st.mode & 0o077) !== 0) {
      fs.chmodSync(paths.stateFile, 0o600);
      exposed = true;
    }
  } catch {
    /* no state yet */
  }
  const sessions = paths.sessions;
  try {
    fs.mkdirSync(sessions, { recursive: true });
    const st = fs.lstatSync(sessions);
    if (st.isDirectory() && st.uid === process.getuid?.() && (st.mode & 0o7777) !== 0o1775) fs.chmodSync(sessions, 0o1775);
  } catch {
    /* not ours: said by the entrypoint's own fix */
  }
  return exposed;
}

class Store {
  state: State = empty();
  private chat: ChatMessage[] = [];
  private timer: NodeJS.Timeout | null = null;
  /** Big canvas states already in their own file (by object: a new state is a new object, canvas.ts). */
  private side = new WeakMap<object, string>();
  /** Small canvas states, by object: their size is known, they are not measured again. */
  private small = new WeakSet<object>();
  private writing: Promise<void> | null = null;
  private dirty = false;
  private gen = 0;
  private committed = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private retryMs = 1000;
  private writeErr: { at: string; message: string; failures: number } | null = null;
  private lastOk: string | null = null;
  private flushes = 0;

  load() {
    const exposed = secureStateFile();
    try {
      this.state = { ...empty(), ...JSON.parse(fs.readFileSync(paths.stateFile, 'utf8')) };
    } catch {
      this.state = empty();
    }
    // Big canvas states kept in their own files (boot only: sync, like the state file itself).
    for (const item of this.state.canvas?.items ?? []) {
      const ref = (item?.state as { $stateRef?: unknown } | undefined)?.$stateRef;
      if (typeof ref !== 'string' || ref.includes('/') || ref.includes('..')) continue;
      try {
        item.state = JSON.parse(fs.readFileSync(path.join(sideDir(), ref), 'utf8'));
        this.side.set(item.state, ref);
      } catch (e) {
        console.error(`upa: canvas item ${item.id}: its state file ${ref} can't be read (${(e as Error).message}); it starts empty`);
        item.state = {};
      }
    }
    // SEC1 (0.4.12) & L7: up to 0.4.11 state.json was group-readable (0664), so other processes could read
    // every session's bearer token. In both container and native modes, the first start on an exposed file replaces them
    // (the sessions restart anyway: their config changed), so any previously copied token is invalidated.
    if (exposed && isNative()) {
      const n = Object.values(this.state.sessions).filter((r) => r && typeof r === 'object' && (r.token = crypto.randomBytes(24).toString('hex'))).length;
      if (n) {
        console.log(`kriya-one: state.json was readable by others: ${n} session token(s) replaced`);
        this.flush();
      }
    }
    try {
      const lines = fs.readFileSync(paths.chatFile, 'utf8').split('\n').filter(Boolean);
      // Later lines with the same id are updates of an earlier message.
      const byId = new Map<string, ChatMessage>();
      for (const l of lines.slice(-3000)) {
        try {
          const m = JSON.parse(l) as ChatMessage;
          byId.set(m.id, m);
        } catch {
          /* torn line */
        }
      }
      this.chat = [...byId.values()];
    } catch {
      this.chat = [];
    }
  }

  /** Mutate state and schedule a save. */
  update<T>(fn: (s: State) => T): T {
    const r = fn(this.state);
    this.scheduleSave();
    return r;
  }

  private scheduleSave() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flushAsync();
    }, 150);
  }

  /**
   * The state as JSON, with each big canvas state swapped for a reference to its own file; the side files that are
   * new or changed come back to be written first.
   */
  private serialize(): { json: string; sides: { name: string; text: string }[]; refs: Set<string> } {
    const sides: { name: string; text: string }[] = [];
    const refs = new Set<string>();
    const side = this.side;
    const small = this.small;
    const json = JSON.stringify(this.state, function (this: any, key, value) {
      if (key !== 'state' || !isItem(this) || !value || typeof value !== 'object' || small.has(value)) return value;
      let name = side.get(value);
      if (!name) {
        const text = JSON.stringify(value);
        if (text.length <= SIDE_MIN) {
          small.add(value);
          return value;
        }
        name = `${String(this.id).replace(/[^\w-]/g, '_')}.json`;
        sides.push({ name, text });
        side.set(value, name);
      }
      refs.add(name);
      return { $stateRef: name };
    });
    return { json, sides, refs };
  }

  private failed(e: unknown) {
    const failures = (this.writeErr?.failures ?? 0) + 1;
    this.writeErr = { at: now(), message: (e as Error)?.message ?? String(e), failures };
    console.error(`upa: saving the state failed (${this.writeErr.message}); it is kept in memory and retried in ${this.retryMs / 1000} s`);
    if (!this.retryTimer) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        void this.flushAsync();
      }, this.retryMs);
      this.retryTimer.unref?.();
    }
    this.retryMs = Math.min(this.retryMs * 2, 60_000);
  }

  private ok() {
    this.writeErr = null;
    this.retryMs = 1000;
    this.lastOk = now();
  }

  /** The side files no item refers to any more (now and then, after a write). */
  private async sweepSides(refs: Set<string>) {
    if (++this.flushes % 20 !== 1) return;
    const names = await fs.promises.readdir(sideDir()).catch(() => [] as string[]);
    for (const n of names) if (n.endsWith('.json') && !refs.has(n)) await fs.promises.rm(path.join(sideDir(), n), { force: true }).catch(() => {});
  }

  /** Save now, asynchronously (the debounced save); a write already running is followed by one more. */
  flushAsync(): Promise<void> {
    if (this.writing) {
      this.dirty = true;
      return this.writing;
    }
    this.writing = (async () => {
      do {
        this.dirty = false;
        const gen = ++this.gen;
        try {
          const { json, sides, refs } = this.serialize();
          if (sides.length) await fs.promises.mkdir(sideDir(), { recursive: true, mode: 0o700 });
          for (const f of sides) {
            const tmp = path.join(sideDir(), `.${f.name}.${process.pid}.${gen}.tmp`);
            await fs.promises.writeFile(tmp, f.text, { mode: 0o600 });
            await fs.promises.rename(tmp, path.join(sideDir(), f.name));
          }
          // 0600: the approvals and every session's bearer token are the server's alone (SEC1; the agent user,
          // engines included, gets neither: its own session's token comes in its environment).
          await fs.promises.mkdir(path.dirname(paths.stateFile), { recursive: true });
          const tmp = `${paths.stateFile}.${process.pid}.${gen}.tmp`;
          await fs.promises.writeFile(tmp, json, { mode: 0o600 });
          // A sync flush() since this one started wrote newer state: this older one is dropped.
          if (this.committed > gen) await fs.promises.rm(tmp, { force: true });
          else {
            await fs.promises.rename(tmp, paths.stateFile);
            this.committed = gen;
          }
          this.ok();
          void this.sweepSides(refs);
        } catch (e) {
          // The big states that were not written must be written by the next try.
          this.side = new WeakMap();
          this.failed(e);
          return;
        }
      } while (this.dirty);
    })().finally(() => (this.writing = null));
    return this.writing;
  }

  /**
   * Save now, synchronously (shutdown, and before a session starts on a new token). Never throws: a failure keeps the
   * state in memory and retries in the background.
   */
  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const gen = ++this.gen;
    try {
      const { json, sides } = this.serialize();
      if (sides.length) fs.mkdirSync(sideDir(), { recursive: true, mode: 0o700 });
      for (const f of sides) atomicWrite(path.join(sideDir(), f.name), f.text, 0o600);
      atomicWrite(paths.stateFile, json, 0o600);
      this.committed = gen;
      this.ok();
    } catch (e) {
      this.side = new WeakMap();
      this.failed(e);
    }
  }

  /** /healthz: whether the state file is being saved ("ok") or not ("failing", the state is in memory only). */
  writeStatus(): 'ok' | 'failing' {
    return this.writeErr ? 'failing' : 'ok';
  }

  /** Settings: the last failure, when saving fails. */
  writeError() {
    return this.writeErr ? { ...this.writeErr, lastOk: this.lastOk } : null;
  }

  chatMessages(limit = 400) {
    return this.chat.slice(-limit);
  }

  postChat(role: ChatMessage['role'], text: string, meta?: Record<string, unknown>): ChatMessage {
    const m: ChatMessage = { id: newId('m'), ts: now(), role, text, ...(meta && Object.keys(meta).length ? { meta } : {}) };
    this.chat.push(m);
    if (this.chat.length > 4000) this.chat.splice(0, this.chat.length - 3000);
    fs.mkdirSync(path.dirname(paths.chatFile), { recursive: true });
    fs.appendFileSync(paths.chatFile, JSON.stringify(m) + '\n');
    bus.publish({ type: 'chat', message: m });
    return m;
  }

  /** Replace the whole chat log (clear / compact): the file is rewritten with just these messages. */
  resetChat(messages: ChatMessage[]) {
    this.chat = [...messages];
    atomicWrite(paths.chatFile, messages.map((m) => JSON.stringify(m) + '\n').join(''));
    bus.publish({ type: 'chat.reset', messages: this.chat });
  }

  /** A new message object (not yet in the log), e.g. a marker placed ahead of kept messages. */
  makeChat(role: ChatMessage['role'], text: string, meta?: Record<string, unknown>): ChatMessage {
    return { id: newId('m'), ts: now(), role, text, ...(meta && Object.keys(meta).length ? { meta } : {}) };
  }

  /** Change an existing chat message (e.g. an approval card after the decision). */
  updateChat(id: string, patch: Partial<Pick<ChatMessage, 'text' | 'meta'>>) {
    const m = this.chat.find((x) => x.id === id);
    if (!m) return;
    Object.assign(m, patch);
    fs.appendFileSync(paths.chatFile, JSON.stringify(m) + '\n');
    bus.publish({ type: 'chat.update', message: m });
  }
}

export const store = new Store();
