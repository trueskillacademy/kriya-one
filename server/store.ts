import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { bus, type ChatMessage } from './bus.ts';
import { paths } from './config.ts';
import type { Review } from './review.ts';
import type { WatchdogState } from './watchdog.ts';

// All durable state: one JSON file (written atomically, debounced) plus the chat log as JSON lines.

export interface InboxItem {
  id: string;
  ts: string;
  // Who it's from: 'you', 'approval', 'canvas', 'worker:<name>', 'system'.
  from: string;
  text: string;
  // The client that queued it (inbox.ts origin), so only that one speaks the reply.
  origin?: string;
}

export interface SessionRecord {
  sessionId: string;
  token: string;
  configHash: string | null;
  // The turn in flight: the server resumes waiting for it after a restart.
  turn: { sentAt: number; transcriptOffset: number } | null;
  // Codex (codex.ts): the thread the next turn resumes; Antigravity (agy.ts): its conversation id. None before the
  // first turn and after a compaction.
  threadId?: string | null;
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
  via?: 'voice' | 'chat' | 'voice-chat';
  deskUsedAt?: string;
  // An outward action (guard.ts): what was approved, which outward_check compares with what the tool does.
  outward?: { action: string; target?: string; recipients?: string[] };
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
  // HS1b: network "full" and/or Docker beyond the machine's guard; approving the brief grants them.
  network?: 'full';
  docker?: boolean;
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
  result: { status: string; summary: string; verification: string; outputs: string[] } | null;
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
  // review: the panels' Review mode (the focused item full screen), shared by every panel of this agent.
  canvas: { items: CanvasItem[]; focus: string | null; review?: ReviewModeState };
  approvals: Approval[];
  workers: Worker[];
  // After a compaction: the summary and recent messages, sent ahead of the next prompt in the new conversation.
  carryOver: string | null;
  // The watchdog's settings, the master's watches and the log of checks (watchdog.ts).
  watchdog?: WatchdogState;
  // The last auto-compaction of the master's conversation (autocompact.ts).
  autoCompact?: { lastAt?: string };
  // The harness the master last ran on (item 46): a change starts a new conversation with the last messages.
  masterHarness?: string;
  // The model the user switched the assistant to (item 76, modelswitch.ts), and the setting (env) it overrides.
  modelSwitch?: { model: string; effort: string; envModel: string; envEffort: string; at: string } | null;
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

  load() {
    const exposed = secureStateFile();
    try {
      this.state = { ...empty(), ...JSON.parse(fs.readFileSync(paths.stateFile, 'utf8')) };
    } catch {
      this.state = empty();
    }
    // SEC1 (0.4.12): up to 0.4.11 state.json was group agent (0664), so every process of the agent user could read
    // every session's bearer token. In the container, the first start on such a file replaces them (the sessions
    // restart anyway: their config changed), so a token copied before the upgrade is worth nothing.
    if (exposed && process.env.KRIYA_ONE_CONTAINER === '1') {
      const n = Object.values(this.state.sessions).filter((r) => r && typeof r === 'object' && (r.token = crypto.randomBytes(24).toString('hex'))).length;
      if (n) {
        console.log(`kriya-one: state.json was readable by the agent user (0.4.11): ${n} session token(s) replaced`);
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
      this.flush();
    }, 150);
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    // 0600: the approvals and every session's bearer token are the server's alone (SEC1; the agent user, engines
    // included, gets neither: its own session's token comes in its environment).
    atomicWrite(paths.stateFile, JSON.stringify(this.state, null, 2), 0o600);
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
