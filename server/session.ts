import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { SessionView } from './bus.ts';
import { apiUrl, config, paths, readSecretsFile } from './config.ts';
import { graceMs as apiErrorGraceMs, isApiErrorText } from './apiretry.ts';
import { winHookWord, withPowerShell } from './claudecode.ts';
import { seedClaudeOnboarding } from './claudeseed.ts';
import { explainClaudeExit, isPlanText, noteClaudeProblem, planText } from './claudeplan.ts';
import { claudeDenyRules } from './jail.ts';
import { engineGuard, engineToolServers } from './engineguard.ts';
import { nativeGuardStatus } from './nativeguard.ts';
import { findOnPath, isNative } from './runtime.ts';
import { userSecrets } from './safeenv.ts';
import { LOGIN_EXPIRED_TEXT, NOT_SIGNED_IN, readScreen, promptHead, promptLostMs, promptOnScreen, PROMPT_TRIES, promptStillPending, ScreenAge, unstick, type ScreenRead } from './screen.ts';
import { getSessionHost } from './sessionhost.ts';
import { portEnv } from './sessionports.ts';
import { atomicWrite, store, type SessionRecord } from './store.ts';
import { linksEnded, SERVER_ID } from './buildrestart.ts';
import { TOOL_MCP_PATH } from './toolbroker.ts';
import { capturePane, hasSession, killSession, newSession, paneInfo, pasteAndSubmit, recoverStaleCwd, sendKeys, STALE_CWD_RE } from './tmux.ts';
import { Tail, TranscriptParser, type TranscriptEvent } from './transcript.ts';
import { CLAUDE_SLIM_ENV, claudeEssentialAllow, claudeToolNames, claudeToolsArg, slim, type Resolved } from './toolset.ts';
import { rateLimits } from './usage.ts';
import { claudeTranscriptPath } from './claudetranscript.ts';

// One interactive Claude Code session in tmux (`upa-master`, `upa-w-<id>`). The conversation id is fixed on the
// first start (--session-id) and resumed after that (--resume), so it survives restarts of Claude and the server.

export interface SessionSpec {
  label: string;
  cwd: string;
  model: string;
  effort: string;
  // Extra MCP servers (tools) besides `upa`.
  mcpServers: Record<string, Record<string, unknown>>;
  allowTools: string[];
  addDirs: string[];
  // WORKERTOOL1: the tools the user added that this worker was given: the guard opens their folders (engineguard.ts).
  userTools?: string[];
  // GUARD-RELAX1 (b): a normal worker: it may read Kriya's how-tos and the skills (workerreads.ts).
  howTos?: boolean;
  appendSystemPrompt?: string;
  // An untrusted worker (guard.ts): the built-in tools it may use instead of the usual set, and more it may not.
  builtinAllow?: string[];
  deny?: string[];
  // The meeting app's coach (coachworker.ts): no built-in tool at all (`--tools ""`) and no skills. Codex: read-only.
  noTools?: boolean;
  // The master of Kriya One (delegateguard.ts): a PostToolUse hook on every tool asks whether a "stay free" reminder is due.
  nudgeHook?: boolean;
  // DT3 (0.4.15): false for workers: Claude Code's auto-memory off (autoMemoryEnabled + CLAUDE_CODE_DISABLE_AUTO_MEMORY).
  // A worker's notes would land in its state folder, which the deny rules refuse anyway (kept, defence in depth);
  // what it learned goes to the master in its finish report (learnings, LRN1) instead.
  autoMemory?: boolean;
  // NAT-SHELL1 (0.5.4, toolset.ts): the worker's toolset, worked out for its harness and model. Not full (slim): only
  // those built-in tools (`--tools`), Kriya's MCP alone with its essentials (no other servers, no skills plugin), the
  // slim env (CLAUDE_SLIM_ENV), and guarded commands keep the session's UPA_TOKEN for `kriya-tool` / `kriya`
  // (engineguard.ts shellToken). Pi and Qwen Code read it in their config (osssession.ts). Absent: full, as before.
  toolset?: Resolved | null;
  // Companion's own session (companion.ts): every shell command is checked first (deleting needs the user's click), and
  // a turn stopped while it starts sends nothing any more. Absent for every other session: nothing changes there.
  companion?: boolean;
  // MEMCAP1: Claude Code's own skills off for this session (the master). Only together with Workflow denied: without them
  // its tool definition carries its whole guide (24k characters instead of 6k, seen in 2.1.358).
  noBundledSkills?: boolean;
  // The OS view (universe.ts): a turn is followed from the moment it is sent, not after a fixed wait.
  quick?: boolean;
  // The worker of an app of the Kriya SDK (sdkworker.ts), with noTools: which tools the app has (a digest: another list
  // starts the program again). None of the user's own Claude Code settings, CLAUDE.md files, skills or saved secrets.
  app?: string;
  // The worker of a Live review (livereview.ts), with `app`: it reads and edits files, nothing else, and only below its cwd.
  files?: boolean;
}

/** The built-in tools of a session with `files`. */
export const FILE_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep'];

export interface StatusFile {
  session_id?: string;
  transcript_path?: string;
  model?: { id?: string; display_name?: string };
  cost?: { total_cost_usd?: number };
  context_window?: { used_percentage?: number; used_tokens?: number; context_window_size?: number };
  rate_limits?: unknown;
  // Other harnesses (harness.ts): which one, and its token counts.
  harness?: string;
  usage?: { input_tokens: number; output_tokens: number };
}

export interface StopFile {
  session_id?: string;
  transcript_path?: string;
  last_assistant_message?: string;
}

export interface TurnResult {
  ok: boolean;
  // Whether the prompt reached Claude (a failure before that can be retried with the same prompt).
  sent: boolean;
  text: string;
  // api-error: the turn ended on an API error (apiretry.ts); `error` is the error line.
  // plan (NAT-PLAN1): the Claude plan doesn't include Claude Code or the model; `error` says so plainly.
  reason: 'done' | 'timeout' | 'cancelled' | 'exited' | 'signed-out' | 'api-error' | 'plan' | 'error';
  error?: string;
}

/** The turn's error when its prompt never arrived, however often it was pasted. */
export const PROMPT_LOST = 'Claude Code did not take the message in';

/** What a caller of runTurn hears. onReached: the prompt is in the session for sure (it shows there, or Claude Code works on it). */
export interface TurnOpts {
  onEvent?: (e: TranscriptEvent) => void;
  onReached?: () => void;
  /** Messages handed over with an id (steer) were read by the model, in this turn. */
  onRead?: (ids: string[]) => void;
  /** These came too late for the turn: it ended with `reply`, and they run now as a turn of their own, which runTurn follows too. */
  onNext?: (ids: string[], reply: string) => void;
  timeoutMs?: number;
}

/** How long after a start a pane without Claude counts as still starting, not exited. */
const STARTING_MS = 10_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// A transcript line of the conversation itself (a session that starts writes others).
const TALK_LINE = /"type":\s*"(?:user|assistant)"/;
// UI5: someone pressed Esc in the session's terminal: Claude Code writes this as a message, and fires no Stop hook.
const INTERRUPTED_MS = 3000;
function interruptLine(line: string): boolean {
  if (!line.includes('[Request interrupted by user')) return false;
  try {
    const { type, isSidechain, message } = JSON.parse(line);
    const c = message?.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.find((x: any) => x?.type === 'text')?.text : '';
    return type === 'user' && !isSidechain && String(text ?? '').startsWith('[Request interrupted by user');
  } catch {
    return false;
  }
}

function shQuote(s: string) {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Shell-quote a single hook argument so paths with spaces (e.g. /Applications/Kriya One.app) work on POSIX and Windows (X10). */
export function quoteHookArg(arg: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    return `"${arg.replace(/"/g, '\\"')}"`;
  }
  return `"${arg.replace(/(["\\$`])/g, '\\$1')}"`;
}

/** Build a cross-OS, properly quoted Node hook command string (X10, X12). */
export function formatHookCommand(
  nodeBin: string,
  scriptPath: string,
  extraArgs: string[] = [],
  platform: NodeJS.Platform = process.platform,
): string {
  const word = (a: string) => (platform === 'win32' ? winHookWord(a) : quoteHookArg(a, platform));
  const parts = [word(nodeBin), word(scriptPath)];
  for (const a of extraArgs) {
    parts.push(/^[A-Za-z0-9._-]+$/.test(a) ? a : word(a));
  }
  return parts.join(' ');
}

/** Detect Git Bash on Windows for Claude Code's CLAUDE_CODE_SHELL / CLAUDE_CODE_GIT_BASH_PATH (X12). */
export function detectWindowsBash(
  env: NodeJS.ProcessEnv = process.env,
  exists: (p: string) => boolean = fs.existsSync,
): string | null {
  const cands: string[] = [];
  if (env.CLAUDE_CODE_GIT_BASH_PATH?.trim()) cands.push(env.CLAUDE_CODE_GIT_BASH_PATH.trim());
  if (env.CLAUDE_CODE_SHELL?.trim() && /bash(\.exe)?$/i.test(env.CLAUDE_CODE_SHELL.trim())) {
    cands.push(env.CLAUDE_CODE_SHELL.trim());
  }
  const pf = env.ProgramFiles || 'C:\\Program Files';
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = env.LOCALAPPDATA || '';
  cands.push(
    path.win32.join(pf, 'Git', 'bin', 'bash.exe'),
    path.win32.join(pf, 'Git', 'usr', 'bin', 'bash.exe'),
    path.win32.join(pf86, 'Git', 'bin', 'bash.exe'),
    path.win32.join(pf86, 'Git', 'usr', 'bin', 'bash.exe'),
  );
  if (local) {
    cands.push(
      path.win32.join(local, 'Programs', 'Git', 'bin', 'bash.exe'),
      path.win32.join(local, 'Programs', 'Git', 'usr', 'bin', 'bash.exe'),
    );
  }
  for (const c of cands) {
    if (c && exists(c)) return c;
  }
  return findOnPath('bash.exe', env.PATH || env.Path, 'win32', exists);
}

/**
 * Whether a file exists, by stat(). Not fs.existsSync: that is access(2), which checks with the real uid and no
 * capabilities, so the server (user upa, CAP_DAC_READ_SEARCH only) is told "no" for a transcript in a session's
 * own 0700 Claude Code home (a local session's claude-local/), and the session would restart without --resume.
 */
export function fileExists(file: string): boolean {
  try {
    fs.statSync(file);
    return true;
  } catch {
    return false;
  }
}

function readJson<T>(file: string): { data: T; mtimeMs: number } | null {
  try {
    return { data: JSON.parse(fs.readFileSync(file, 'utf8')) as T, mtimeMs: fs.statSync(file).mtimeMs };
  } catch {
    return null;
  }
}

/** Where Claude Code keeps the transcript for a session started in `cwd` (under CLAUDE_CONFIG_DIR, default ~/.claude). */
// NAT-SESSRP1: Claude Code names the folder after its cwd as getcwd() gives it: the REAL path. With a data folder
// reached through a symlink (macOS /tmp → /private/tmp, a Kriya folder moved to another disk) path.resolve missed the
// transcript, so Kriya started Claude with --session-id instead of --resume ("Session ID … is already in use").
export function transcriptPath(cwd: string, sessionId: string, configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')) {
  return claudeTranscriptPath(configDir, cwd, sessionId); // NAT-SESSRP1: the realpath of cwd, as Claude Code names it
}

const execFileP = promisify(execFile);
const CLAUDE_CMD_RE = /claude|node/i;
const SEMVER_BIN_RE = /^\d+\.\d+\.\d+$/;
const CLAUDE_PROC_RE = /claude/i;

/**
 * Walk descendants of `rootPid` in `ps -eo pid=,ppid=,comm=,args=` output and return true if any
 * descendant's `comm` or `args` matches Claude Code (including macOS/Linux native binaries such as
 * `~/.local/share/claude/versions/2.1.345`, `claude`, or `node` running claude).
 */
export function hasClaudeDescendant(psOutput: string, rootPid: number): boolean {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return false;
  const children = new Map<number, Array<{ pid: number; comm: string; text: string }>>();
  for (const line of psOutput.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)(?:\s+(.*))?$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const comm = m[3]!;
    const text = m[4] ? `${comm} ${m[4]}` : comm;
    let list = children.get(ppid);
    if (!list) {
      list = [];
      children.set(ppid, list);
    }
    list.push({ pid, comm, text });
  }
  const queue = [...(children.get(rootPid) ?? [])];
  const seen = new Set<number>([rootPid]);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (seen.has(cur.pid)) continue;
    seen.add(cur.pid);
    const base = cur.comm.split('/').pop() ?? cur.comm;
    if (CLAUDE_PROC_RE.test(cur.text) || SEMVER_BIN_RE.test(base)) return true;
    const next = children.get(cur.pid);
    if (next) queue.push(...next);
  }
  return false;
}

/** Is a `claude` process in the foreground of the pane (directly or as a descendant of the bash -lc / guard wrapper)? */
/**
 * NAT-NOTMUX1: why Claude Code exited at start, for the chat: the last lines it printed (e.g. "Input must be provided
 * … when using --print", or that it has no terminal), else nothing.
 */
export function exitedWhy(pane: string): string {
  const lines = pane.split('\n').map((l) => l.trim()).filter((l) => l && !/^\[claude exited; upa restarts it/.test(l));
  const tail = lines.slice(-3).join(' ').replace(/\s+/g, ' ').trim();
  return tail ? `: Claude Code said: ${tail.length > 300 ? `…${tail.slice(-300)}` : tail}` : '';
}

async function claudeRunning(tmuxName: string): Promise<boolean> {
  const host = getSessionHost();
  const info = await paneInfo(tmuxName);
  if (!info) return false;
  // DirectSessionHost spawns the engine directly (no shell wrapper); live paneInfo means it is running.
  if (host.kind === 'direct') return true;
  if (CLAUDE_CMD_RE.test(info.command) || SEMVER_BIN_RE.test(info.command.trim())) return true;
  if (process.platform === 'linux') {
    try {
      const children = fs.readFileSync(`/proc/${info.pid}/task/${info.pid}/children`, 'utf8').trim();
      if (!children) return false;
      for (const pid of children.split(/\s+/).filter(Boolean)) {
        const comm = fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
        if (CLAUDE_CMD_RE.test(comm) || SEMVER_BIN_RE.test(comm)) return true;
      }
    } catch {
      /* /proc unavailable or process gone — fall through to ps */
    }
  }
  if (process.platform !== 'win32') {
    try {
      const { stdout } = await execFileP('ps', ['-eo', 'pid=,ppid=,comm=,args='], { timeout: 3000, maxBuffer: 4 * 1024 * 1024 });
      if (hasClaudeDescendant(stdout, info.pid)) return true;
    } catch {
      /* ps unavailable or timed out */
    }
  }
  return false;
}

const DENY = ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'];
// Skill: the skills Claude Code loads from Kriya's plugin folder (skills.ts), kriya:<name>.
const BUILTIN_ALLOW = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash', 'WebFetch', 'WebSearch', 'TodoWrite', 'NotebookEdit', 'Task', 'Agent', 'Skill', 'mcp__upa__*'];

/** Kriya's skills as a Claude Code plugin (skills.ts syncPlugin), when the folder is there: --plugin-dir for every session. */
export function skillsPluginDir(): string | null {
  return fileExists(path.join(paths.skillsPlugin, '.claude-plugin', 'plugin.json')) ? paths.skillsPlugin : null;
}

/** DT3: the environment that turns Claude Code's auto-memory off (with the autoMemoryEnabled: false setting). */
export const AUTO_MEMORY_OFF = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } as const;

/** A Claude session's settings (its hooks) and MCP config: a folder of the server's own inside the session's folder. */
export const claudeConfDir = (dir: string) => path.join(dir, 'conf');

/**
 * SEC1 (0.4.12): conf/ is upa's, 0750 (group agent reads, can't add, change, replace or move anything: moving a
 * folder needs write on it), its files 0640. Until 0.4.11 both sat in the session's folder, which agent may write
 * (its hooks put their files there), settings.json 0664: the engine could add a hook that ran outside the jail.
 * The MCP config names ${UPA_TOKEN} (Claude Code expands it from its environment) instead of holding the token.
 */
export function writeClaudeConf(dir: string, mcpServers: Record<string, unknown>, settings: unknown): { mcpJson: string; settingsJson: string } {
  const mcp = { mcpServers: { upa: { type: 'http', url: `${apiUrl()}/mcp`, headers: { Authorization: 'Bearer ${UPA_TOKEN}' } }, ...mcpServers } };
  const conf = claudeConfDir(dir);
  // The session's folder sticky: agent (its hooks) still adds its own files there, but can't rename the server's
  // conf/ aside (a rename in the same folder needs no write on the folder moved) and put its own in its place.
  fs.mkdirSync(dir, { recursive: true });
  if (fs.statSync(dir).uid === process.getuid?.()) fs.chmodSync(dir, 0o1775);
  fs.mkdirSync(conf, { recursive: true, mode: 0o750 });
  fs.chmodSync(conf, 0o750);
  const mcpJson = JSON.stringify(mcp, null, 2);
  const settingsJson = JSON.stringify(settings, null, 2);
  atomicWrite(path.join(conf, 'mcp.json'), mcpJson, 0o640);
  atomicWrite(path.join(conf, 'settings.json'), settingsJson, 0o640);
  for (const f of ['mcp.json', 'settings.json']) fs.rmSync(path.join(dir, f), { force: true });
  return { mcpJson, settingsJson };
}

/**
 * NAT-CLAUDE1: only untrusted worker sessions pass `--setting-sources user`.
 * `master/` is Kriya's own protected folder (and `claudeDenyRules` already guards `master/.claude/settings*.json`);
 * passing `--setting-sources user` to `master` makes Claude Code ignore `master/CLAUDE.md` (no `SAY:` spoken replies,
 * no Kriya identity, no memory/canvas/worker rules).
 */
export function sessionJailed(name: string, native = isNative(), guardAvailable = nativeGuardStatus().available): boolean {
  return name !== 'master' && native && guardAvailable;
}

/** Claude Code still asks about a folder after Kriya noted it as trusted. */
export const askedForFolder = (folder: string) => `Claude Code asks if it may use the folder ${folder}, and Kriya could not settle that. Open a terminal in that folder, run claude once and choose to trust it. Then ask again.`;

/** The claude command line of a session (its settings and MCP config in `dir`). */
export function claudeArgs(spec: SessionSpec, o: { dir: string; sessionId: string; resume: boolean; pluginDir: string | null; jailed?: boolean; name?: string }): string[] {
  const restrictSources = Boolean(o.jailed) && o.name !== 'master';
  // NAT-SHELL1: `--tools Bash[,Read]` (Read only as the image viewer, for a model that sees images); no skills plugin.
  const tools = spec.noTools ? '' : spec.files ? FILE_TOOLS.join(',') : spec.toolset ? claudeToolsArg(spec.toolset, process.platform === 'win32') : null;
  const pluginDir = tools !== null ? null : o.pluginDir;
  return [
    config.claudeBin,
    '--model', spec.model,
    '--effort', spec.effort,
    '--permission-mode', 'dontAsk',
    ...(tools !== null ? ['--tools', tools] : []),
    '--settings', path.join(claudeConfDir(o.dir), 'settings.json'),
    '--mcp-config', path.join(claudeConfDir(o.dir), 'mcp.json'),
    '--strict-mcp-config',
    // SEC1 / NAT-CLAUDE1: on untrusted workers, a work folder's own .claude/settings*.json (a cloned repo's hooks) is
    // not loaded; Kriya's settings come from --settings. Never set on master so master/CLAUDE.md always loads.
    ...(spec.app ? ['--setting-sources', ''] : restrictSources ? ['--setting-sources', 'user'] : []),
    '--name', spec.label,
    ...spec.addDirs.flatMap((d) => ['--add-dir', d]),
    // Skills: kriya:<name>, whatever CLAUDE_CONFIG_DIR and cwd the session has (the local harness has its own).
    ...(pluginDir ? ['--plugin-dir', pluginDir] : []),
    ...(spec.appendSystemPrompt ? ['--append-system-prompt', spec.appendSystemPrompt] : []),
    ...(o.resume ? ['--resume', o.sessionId] : ['--session-id', o.sessionId]),
  ];
}

/** An SDK app's worker, besides: no @file in a message, and not where it runs (seen in Claude Code 2.1.358; test/sdk-realclaude.test.ts). */
const APP_ENV = { CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1', CLAUDE_CODE_DISABLE_ENVIRONMENT_INFO: '1' };

/** NAT-SHELL1: the environment a Claude Code session adds for its toolset (the slim env when not full). */
export const claudeToolsetEnv = (spec: SessionSpec): Record<string, string> => (spec.app ? { ...CLAUDE_SLIM_ENV, ...APP_ENV } : slim(spec.toolset) ? { ...CLAUDE_SLIM_ENV } : {});

/** Characters Claude Code's skill list may take: enough for every description, whatever the model's context (by itself 1% of it). */
const SKILL_LIST_CHARS = '40000';
/** What a session's kind adds to Claude Code's environment (its toolset; the master's skill list). */
export const claudeEnvOf = (spec: SessionSpec): Record<string, string> => ({ ...claudeToolsetEnv(spec), ...(spec.noBundledSkills ? { SLASH_COMMAND_TOOL_CHAR_BUDGET: SKILL_LIST_CHARS } : {}) });

/** The permission rules' allow list: the usual set, or (NAT-SHELL1, not full) only the toolset's tools and the essentials. */
export function claudeAllow(spec: SessionSpec, platform: NodeJS.Platform = process.platform): string[] {
  const shells = platform === 'win32' ? withPowerShell : (t: string[]) => t;
  if (slim(spec.toolset)) return [...shells(claudeToolNames(spec.toolset!)), ...claudeEssentialAllow()];
  return [...shells(spec.builtinAllow ?? BUILTIN_ALLOW), ...Object.keys(spec.mcpServers).map((s) => `mcp__${s}__*`), ...spec.allowTools];
}

/** What the session may not use: on Windows a session without Bash has no PowerShell either. */
export const claudeDeny = (spec: Pick<SessionSpec, 'deny'>, platform: NodeJS.Platform = process.platform): string[] => [...DENY, ...(platform === 'win32' ? withPowerShell(spec.deny ?? []) : (spec.deny ?? []))];

/** The MCP servers besides upa a session's mcp.json gets: none for a slim toolset (`--strict-mcp-config` keeps it so). */
export const claudeMcpServers = (spec: SessionSpec) => (slim(spec.toolset) ? {} : engineToolServers('claude', spec.mcpServers));

/** Claude Code: harness #1 (harness.ts, docs/HARNESSES.md), and the master's. */
export class Session {
  readonly harness: 'claude' | 'local' = 'claude';
  readonly name: string;
  readonly tmuxName: string;
  readonly dir: string;
  private busy = false;
  private cancelled = false;
  private companion = false; // its turn is Companion's
  // When ensure() last started Claude: until it is up, the pane shows only the shell (read as "exited").
  private startedAt = 0;
  private age = new ScreenAge();
  // Since when every look has shown an idle prompt (ms); null while it works.
  private idleAt: number | null = null;
  // NAT-UPG1: the tmux server was ended once already because this session's pane started in a deleted folder.
  private staleCwdRetried = false;
  // Companion (steer): the turn takes messages now, those Claude Code has not taken in yet, and since when a message
  // that came too late for the turn runs as one of its own (that turn's Stop counts, not the one before).
  private open = false;
  private owed: { id: string; text: string }[] = [];
  private stopAfter = 0;
  private pasting: Promise<unknown> = Promise.resolve();
  /** The last turn's messages with an id that it never read: its program was ended, so they can be sent again. */
  unread: string[] = [];

  constructor(name: string) {
    this.name = name;
    this.tmuxName = `upa-${name}`;
    this.dir = paths.session(name);
    fs.mkdirSync(this.dir, { recursive: true });
  }

  get record(): SessionRecord {
    let r = store.state.sessions[this.name];
    if (!r) {
      r = store.update((s) => (s.sessions[this.name] = { sessionId: crypto.randomUUID(), token: crypto.randomBytes(24).toString('hex'), configHash: null, turn: null }));
    }
    return r;
  }

  get token() {
    return this.record.token;
  }

  get isBusy() {
    return this.busy;
  }

  /** NAT-SW6: Claude Code's statusline writes no harness; a status.json another engine wrote (Codex, Antigravity) isn't this one's. */
  status(): StatusFile | null {
    const st = readJson<StatusFile & { harness?: string }>(path.join(this.dir, 'status.json'))?.data ?? null;
    return st?.harness && st.harness !== 'claude' && st.harness !== 'local' ? null : st;
  }

  /** JAIL3 (d): where this session's Claude Code transcript is (its own Claude Code home for a local one). */
  transcriptFile(cwd: string): string {
    return transcriptPath(cwd, this.record.sessionId, this.configDir);
  }

  // Hooks for a variant on another model (local.ts): its env, its Claude Code home, a step before claude starts.
  protected harnessEnv(_spec: SessionSpec): Record<string, string> {
    return {};
  }
  protected get configDir(): string | undefined {
    return undefined;
  }
  protected startPrefix(): string {
    return '';
  }

  private stopFile() {
    return readJson<StopFile>(path.join(this.dir, 'stop.json'));
  }

  async read(): Promise<ScreenRead & { exists: boolean; text?: string; unchangedMs?: number }> {
    if (!(await hasSession(this.tmuxName))) return (this.idleAt = null), { exists: false, status: 'exited', waitingFor: null, activity: null };
    const [text, running] = await Promise.all([capturePane(this.tmuxName, 120), claudeRunning(this.tmuxName)]);
    // stop.json is removed when a prompt is sent: present means the Stop hook fired since.
    const stopFired = fs.existsSync(path.join(this.dir, 'stop.json'));
    const unchangedMs = this.age.unchangedFor(text);
    const r = unstick(readScreen(text, running), unchangedMs, stopFired, config.staleBusyMs);
    this.idleAt = r.status === 'idle' ? (this.idleAt ?? Date.now()) : null;
    return { exists: true, ...r, text, unchangedMs };
  }

  /** Since when its screen shows an idle prompt (ms), null when it doesn't (watchdog.ts). */
  async promptIdleSince(): Promise<number | null> {
    await this.read();
    return this.idleAt;
  }

  async view(): Promise<SessionView> {
    const r = await this.read();
    const st = this.status();
    return {
      name: this.name,
      status: !r.exists ? 'stopped' : r.signedOut ? 'attention' : this.busy && r.status === 'idle' ? 'working' : r.status,
      activity: r.activity,
      waitingFor: r.waitingFor,
      model: st?.model?.display_name ?? null,
      contextPct: st?.context_window?.used_percentage ?? null,
      costUsd: st?.cost?.total_cost_usd ?? null,
      rateLimits: rateLimits(st),
    };
  }

  /** The terminal as text (for the UI's Terminal view). */
  screen(lines = 400) {
    return capturePane(this.tmuxName, lines);
  }

  private writeConfig(spec: SessionSpec, extra: Record<string, string>) {
    const nodeBin = process.execPath;
    const settings = {
      permissions: {
        allow: claudeAllow(spec),
        deny: [...claudeDeny(spec), ...(isNative() ? claudeDenyRules(undefined, undefined, { worker: spec.autoMemory === false }) : [])],
        defaultMode: 'dontAsk',
        additionalDirectories: spec.addDirs,
      },
      ...(spec.autoMemory === false ? { autoMemoryEnabled: false } : {}),
      ...(spec.noBundledSkills ? { disableBundledSkills: true } : {}),
      statusLine: { type: 'command', command: formatHookCommand(nodeBin, paths.hookMjs, ['statusline']), padding: 0 },
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: formatHookCommand(nodeBin, paths.hookMjs, ['stop']), timeout: 5 }] }],
        // The prompt-injection guard (guard.ts toolEvent): a Read of /shared/Inbox, a write to memory/, skills/ or workflows/.
        PostToolUse: [
          { matcher: 'Read|Write|Edit|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: formatHookCommand(nodeBin, paths.guardHook), timeout: 5 }] },
          ...(spec.nudgeHook ? [{ matcher: '*', hooks: [{ type: 'command', command: formatHookCommand(nodeBin, paths.guardHook, ['nudge']), timeout: 5 }] }] : []),
        ],
        PreToolUse: [
          { matcher: 'WebFetch', hooks: [{ type: 'command', command: formatHookCommand(nodeBin, paths.guardHook), timeout: 5 }] },
          ...(spec.companion ? [{ matcher: process.platform === 'win32' ? 'Bash|PowerShell' : 'Bash', hooks: [{ type: 'command', command: formatHookCommand(nodeBin, paths.guardHook, ['companion']), timeout: 15 }] }] : []),
        ],
      },
    };
    const { mcpJson, settingsJson } = writeClaudeConf(this.dir, claudeMcpServers(spec), settings);
    return crypto
      .createHash('sha256')
      .update(mcpJson)
      .update(settingsJson)
      // The token is in the session's environment, not the file: a new one (the upgrade's) restarts the session.
      .update(crypto.createHash('sha256').update(this.token).digest('hex'))
      .update(JSON.stringify([spec.model, spec.effort, spec.cwd, spec.addDirs, spec.appendSystemPrompt ?? '', extra, skillsPluginDir(), spec.toolset ?? null, ...(spec.app ? [spec.app] : [])]))
      .digest('hex')
      .slice(0, 16);
  }

  /** Start the session, or restart it (continuing the conversation) when Claude exited or the config changed. */
  async ensure(spec: SessionSpec): Promise<{ restarted: boolean }> {
    const extra = this.harnessEnv(spec);
    const hash = this.writeConfig(spec, extra);
    const exists = await hasSession(this.tmuxName);
    const running = exists && (await claudeRunning(this.tmuxName));
    if (running && this.record.configHash === hash) return { restarted: false };
    if (exists) await killSession(this.tmuxName);

    const rec = this.record;
    const resume = fileExists(transcriptPath(spec.cwd, rec.sessionId, this.configDir));
    fs.rmSync(path.join(this.dir, 'stop.json'), { force: true });
    fs.mkdirSync(spec.cwd, { recursive: true });
    const args = claudeArgs(spec, {
      dir: this.dir,
      sessionId: rec.sessionId,
      resume,
      pluginDir: skillsPluginDir(),
      name: this.name,
      jailed: sessionJailed(this.name),
    });
    // L13: pre-seed Claude Code first-run onboarding & trusted folders natively (non-destructive, never touches credentials).
    if (isNative()) {
      try {
        seedClaudeOnboarding([spec.cwd, ...spec.addDirs], {
          configDir: this.configDir,
          theme: this.configDir ? 'dark' : undefined,
        });
      } catch {
        /* best effort */
      }
    }
    // D13 + W2 (S2/S4): natively every start goes through the engine guard — fail closed when the OS guard is unusable
    // (NativeGuardUnavailableError, unless KRIYA_NATIVE_GUARD=unguarded), the Claude Code process itself in its own
    // 'engine' sandbox, and every Bash command in a stricter nested 'shell' sandbox (CLAUDE_CODE_SHELL).
    const guard = engineGuard({
      engine: 'claude',
      name: this.name,
      cwd: spec.cwd,
      addDirs: spec.addDirs,
      stateDir: this.dir,
      engineDirs: this.configDir ? [this.configDir] : [],
      bin: args[0],
      shellToken: slim(spec.toolset),
      alone: spec.files,
      userTools: spec.userTools,
      howTos: spec.howTos,
    });
    let nativeEnv: Record<string, string> = guard.env;
    // X12: on Windows, supply Git Bash for Claude Code's shell when no guard shell already overrides CLAUDE_CODE_SHELL.
    if (process.platform === 'win32' && !nativeEnv.CLAUDE_CODE_SHELL) {
      const gitBash = detectWindowsBash();
      if (gitBash) {
        nativeEnv = { ...nativeEnv, CLAUDE_CODE_GIT_BASH_PATH: gitBash, CLAUDE_CODE_SHELL: gitBash };
      }
    }
    const sessionEnv: Record<string, string> = {
      // The user's launchpad secrets (e.g. GH_TOKEN); never a platform secret or a Claude credential (safeenv.ts).
      ...(spec.app ? {} : userSecrets(readSecretsFile())),
      UPA_STATE: this.dir,
      UPA_SESSION: this.name,
      ...portEnv(this.name), // JAIL4: its own localhost ports (sessionports.ts)
      UPA_LABEL: spec.label,
      UPA_API: apiUrl(),
      UPA_TOKEN: this.token,
      UPA_HOME: paths.home,
      // A server started from inside Claude Code must not make the agents think they're nested.
      CLAUDECODE: '',
      COLORTERM: 'truecolor',
      // Inline renderer: output scrolls into tmux history, so the Terminal view can show it.
      CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '1',
      // 0.4.14: an MCP tool call ends at the latest after this (the server's own verb deadlines come first).
      MCP_TOOL_TIMEOUT: '1200000', // verbs.ts TOOL_CALL_MS
      ...nativeEnv,
      ...(spec.autoMemory === false ? AUTO_MEMORY_OFF : {}),
      ...claudeEnvOf(spec),
      ...extra,
    };
    const host = getSessionHost();
    if (host.kind === 'direct') {
      const argv = guard.wrapArgv(args);
      // NAT-NOTMUX1: Claude Code's interactive UI needs a terminal (on a pipe it falls into --print and exits).
      await host.startDirect(this.tmuxName, {
        file: argv[0]!,
        args: argv.slice(1),
        cwd: spec.cwd,
        env: sessionEnv,
        tty: true,
      });
    } else {
      const cmd = `${this.startPrefix()}${guard.wrapArgv(args).map(shQuote).join(' ')}; echo; echo '[claude exited; upa restarts it before the next turn]'; exec bash -l`;
      await newSession(this.tmuxName, spec.cwd, sessionEnv, cmd, path.join(this.dir, 'env'));
    }
    const linked = JSON.stringify(claudeMcpServers(spec)).includes(TOOL_MCP_PATH);
    store.update(() => {
      rec.server = linked ? SERVER_ID : null;
      rec.configHash = hash;
      rec.build = config.build; // NAT-UPG5
    });
    this.startedAt = Date.now();
    return { restarted: true };
  }

  /**
   * NAT-UPG1: Claude exited at start because its pane began in a folder that is gone (a tmux server whose own cwd an
   * upgrade deleted): end that server once, so the next ensure() starts the session on a fresh one.
   */
  private async startedInDeletedCwd(): Promise<boolean> {
    if (this.staleCwdRetried) return false;
    if (!STALE_CWD_RE.test(await capturePane(this.tmuxName, 200))) return false;
    this.staleCwdRetried = true;
    console.warn(`upa: ${this.name}: the session started in a deleted folder; starting it again on a fresh tmux server`);
    return recoverStaleCwd();
  }

  /** Wait for an idle input box, accepting the folder trust prompt on the way. A question about an added folder is the caller's. */
  async waitReady(timeoutMs = 90_000): Promise<ScreenRead & { exists: boolean }> {
    const until = Date.now() + timeoutMs;
    let asked = 0;
    let r = await this.read();
    while (Date.now() < until && !this.cancelled) {
      if (r.addDirPrompt) return r; // Escape would end Claude Code
      if (r.trustPrompt) {
        // The master chose this folder. The default option may be "No, exit", so move to the "Yes" line first.
        const selected = (await capturePane(this.tmuxName, 40)).split('\n').findLast((l) => /^\s*❯\s*\S/.test(l)) ?? '';
        if (/\byes\b/i.test(selected)) {
          await sendKeys(this.tmuxName, 'Enter');
          await sleep(1500);
        } else {
          await sendKeys(this.tmuxName, 'Down');
          await sleep(300);
        }
      } else if ((r.status === 'exited' || !r.exists) && Date.now() - this.startedAt < STARTING_MS) {
        // Just started (e.g. the fresh session after a compaction): Claude isn't in the pane yet.
        await sleep(300);
      } else if (r.status === 'idle' || r.status === 'exited' || !r.exists) {
        return r;
      } else if (r.status === 'attention') {
        // Something unexpected is asking (e.g. a resume picker). Escape usually backs out to the input box.
        if (this.companion && ++asked > 8) return r; // someone waits in front of its window: told soon
        await sendKeys(this.tmuxName, 'Escape');
        await sleep(1000);
      } else {
        await sleep(750);
      }
      r = await this.read();
    }
    return r;
  }

  /**
   * One turn: paste the prompt, follow the transcript, finish when the Stop hook fires.
   * `resume` re-attaches to a turn that was in flight when the server restarted.
   */
  async runTurn(
    spec: SessionSpec,
    prompt: string | null,
    opts: TurnOpts = {},
  ): Promise<TurnResult> {
    if (this.busy) return { ok: false, sent: false, text: '', reason: 'error', error: 'session busy' };
    this.busy = true;
    this.cancelled = false;
    this.companion = spec.companion === true;
    this.owed = prompt === null ? [...(this.record.turn?.owed ?? [])] : [];
    this.unread = [];
    this.stopAfter = 0;
    const rec = this.record;
    let sent = false;
    let head = '';
    try {
      let sentAt: number;
      let tail: Tail;
      if (prompt === null && rec.turn) {
        sentAt = rec.turn.sentAt;
        head = rec.turn.head ?? '';
        sent = true;
        tail = new Tail(transcriptPath(spec.cwd, rec.sessionId, this.configDir), rec.turn.transcriptOffset);
      } else {
        if (prompt === null) return { ok: false, sent, text: '', reason: 'error', error: 'no turn to resume' };
        // Kriya restarted since: the session's tools ended with it. Started again, the conversation goes on.
        if (linksEnded(this.record)) await killSession(this.tmuxName);
        await this.ensure(spec);
        let screen = await this.waitReady();
        if (screen.status === 'exited' && (await this.startedInDeletedCwd())) {
          await this.ensure(spec);
          screen = await this.waitReady();
        }
        // It asks about a folder ensure() has noted as trusted: the note was lost (another Claude Code saved its own copy
        // of that file). Prepared once more; still asked, the request says so, and the next one starts afresh.
        if (screen.addDirPrompt && !this.cancelled) {
          await killSession(this.tmuxName);
          await this.ensure(spec);
          screen = await this.waitReady();
          if (screen.addDirPrompt) {
            await killSession(this.tmuxName);
            return { ok: false, sent, text: '', reason: 'error', error: askedForFolder(screen.addDirPrompt) };
          }
        }
        if (screen.status === 'exited') {
          // NAT-PLAN1: never a bare "exited": what Claude Code said as it quit (a plan without Claude Code / the model).
          const why = explainClaudeExit(await capturePane(this.tmuxName, 200).catch(() => ''));
          if (why.kind === 'plan') {
            noteClaudeProblem(why.text);
            return { ok: false, sent, text: '', reason: 'plan', error: why.text };
          }
          return { ok: false, sent, text: '', reason: 'error', error: `session not ready (exited): ${why.text}` };
        }
        if (screen.status !== 'idle') return { ok: false, sent, text: '', reason: 'error', error: `session not ready (${screen.status}${screen.waitingFor ? `: ${screen.waitingFor}` : ''})` };
        // Without a login Claude answers "Not logged in" and the turn never ends: say so instead of sending.
        if (screen.signedOut) return { ok: false, sent, text: '', reason: 'signed-out', error: NOT_SIGNED_IN };
        // Stopped while it started: the prompt must not go in any more. Companion only: the assistant and the workers keep
        // an unsent message and would send it again after the user stopped it.
        if (spec.companion && this.cancelled) return { ok: false, sent, text: '', reason: 'cancelled' };
        const file = transcriptPath(spec.cwd, rec.sessionId, this.configDir);
        const offset = fileExists(file) ? fs.statSync(file).size : 0;
        tail = new Tail(file, offset);
        fs.rmSync(path.join(this.dir, 'stop.json'), { force: true });
        sentAt = Date.now();
        head = promptHead(prompt);
        store.update(() => (rec.turn = { sentAt, transcriptOffset: offset, head }));
        store.flush();
        sent = true;
        this.idleAt = null;
        await pasteAndSubmit(this.tmuxName, prompt);
        // Stopped while the prompt was on its way in: that Escape came too early for it.
        if (this.cancelled) await sendKeys(this.tmuxName, 'Escape').catch(() => {});
        this.open = !this.cancelled;
        const enterAgain = async () => {
          await sleep(1500);
          if (this.busy && !this.cancelled && promptStillPending(await capturePane(this.tmuxName, 60))) await sendKeys(this.tmuxName, 'Enter');
        };
        if (spec.quick) void enterAgain().catch(() => {});
        else await enterAgain();
      }

      let parser = new TranscriptParser();
      const deadline = sentAt + (opts.timeoutMs ?? 60 * 60_000);
      let lastCheck = 0;
      let reason: TurnResult['reason'] = 'done';
      let expired = false;
      let stop: StopFile | null = null;
      let stopAt = 0;
      // Item 93: an API error on an idle screen, no Stop hook: the turn is over once it has stayed there a moment.
      let apiSince = 0;
      let apiError = '';
      let idleSince = 0;
      // COMPACT-STUCK1: whether the prompt arrived. One that shows nowhere on an idle screen is pasted again.
      let reached = false;
      const reach = () => {
        if (reached) return;
        reached = true;
        opts.onReached?.();
      };
      let pastedAt = Date.now();
      let pastes = 0;
      // UI5: a turn that is over without its Stop hook: when the transcript last grew, and whether it was interrupted.
      let lastLine = Date.now();
      let interrupted = false;
      this.open = !this.cancelled;
      const feed = (line: string) => {
        const { read, own } = this.taken(line);
        if (own.length && opts.onNext) {
          // The turn before it ended: its Stop was seen, or is there to be read.
          const s = this.stopFile();
          if (!stop && s && s.mtimeMs >= sentAt - 500) (stop = s.data), (stopAt = s.mtimeMs);
          if (stop) {
            const before = stopAt <= this.stopAfter;
            const reply = ((before ? stop.last_assistant_message : null) ?? parser.lastText ?? '').trim();
            if (s && s.mtimeMs <= this.stopAfter) fs.rmSync(path.join(this.dir, 'stop.json'), { force: true }); // a later one is this message's own, answered already
            stop = null;
            parser = new TranscriptParser();
            store.update(() => rec.turn && Object.assign(rec.turn, { sentAt: this.stopAfter, transcriptOffset: tail.next, head: promptHead(own[0]!.text) }));
            store.flush();
            opts.onNext(own.map((m) => m.id), reply);
          }
        }
        const ids = [...read, ...own].map((m) => m.id).filter(Boolean);
        if (ids.length) opts.onRead?.(ids);
      };
      while (true) {
        // A resumed conversation may continue in a new transcript file; the status line knows which.
        const live = this.status()?.transcript_path;
        if (live && live !== tail.file && !fileExists(tail.file!)) tail = new Tail(live, 0);
        for (const line of await tail.read()) {
          feed(line);
          lastLine = Date.now();
          if (TALK_LINE.test(line)) {
            reach();
            interrupted = interruptLine(line);
          }
          for (const e of parser.feed(line)) opts.onEvent?.(e);
        }
        const s = this.stopFile();
        if (s && s.mtimeMs >= sentAt - 500) {
          reach();
          stop = s.data;
          stopAt = s.mtimeMs;
          // A message still owed, or taken as a turn of its own: Claude Code goes on by itself, so this isn't the end.
          if (!this.owed.length && stopAt >= this.stopAfter) break;
          fs.rmSync(path.join(this.dir, 'stop.json'), { force: true });
        } else if (stop && !this.owed.length && stopAt >= this.stopAfter) break; // it was read before that Stop, and its line came after
        if (this.cancelled) {
          reason = 'cancelled';
          break;
        }
        if (Date.now() - lastCheck > (apiSince || !reached ? 1000 : 5000)) {
          lastCheck = Date.now();
          const now = await this.read();
          apiSince = now.apiError ? apiSince || Date.now() : 0;
          apiError = now.apiError ?? '';
          if (apiSince && Date.now() - apiSince >= apiErrorGraceMs()) {
            reason = 'api-error';
            break;
          }
          // It said it goes on, and doesn't: over, with what it said last.
          idleSince = stop && now.status === 'idle' ? idleSince || Date.now() : 0;
          if (idleSince && Date.now() - idleSince >= 8000) break;
          if (now.status === 'exited') {
            reason = 'exited';
            break;
          }
          if (now.signedOut || now.loginExpired) {
            reason = 'signed-out';
            expired = !!now.loginExpired;
            break;
          }
          if (now.status === 'working') reach();
          // An idle prompt, and nothing new on the screen or in the transcript: over, with what it said last.
          if (reached && now.status === 'idle' && !now.apiError) {
            const quiet = Math.min(now.unchangedMs ?? 0, Date.now() - lastLine);
            if (interrupted && quiet >= INTERRUPTED_MS) {
              reason = 'cancelled';
              break;
            }
            if (quiet >= config.staleBusyMs) {
              console.warn(`upa: ${this.name}: the turn ended without its Stop hook (an idle prompt for ${Math.round(quiet / 1000)} s)`);
              break;
            }
          }
          if (!reached && now.status === 'idle' && Math.min(now.unchangedMs ?? 0, Date.now() - pastedAt) >= promptLostMs()) {
            const where = promptOnScreen(now.text ?? '', head);
            if (where === 'sent') reach();
            else if (prompt !== null && pastes < PROMPT_TRIES) {
              pastes++;
              console.warn(`upa: ${this.name}: the prompt did not arrive (${where === 'input' ? 'still in the input box' : 'an empty prompt'}); sending it again (${pastes} of ${PROMPT_TRIES})`);
              if (where === 'input') await sendKeys(this.tmuxName, 'Enter');
              else await pasteAndSubmit(this.tmuxName, prompt);
              pastedAt = Date.now();
            } else {
              // Never taken in: not sent, so the caller keeps the message. The session starts afresh for the next try.
              await killSession(this.tmuxName);
              return { ok: false, sent: false, text: '', reason: 'error', error: PROMPT_LOST };
            }
          }
        }
        if (Date.now() > deadline) {
          reason = 'timeout';
          await this.stopKey();
          break;
        }
        await sleep(spec.quick ? 120 : 400);
      }
      this.open = false;
      // Let the transcript and status line catch up.
      await sleep(spec.quick ? 150 : 600);
      await this.settleOwed();
      for (const line of await tail.read()) {
        const { read, own } = this.taken(line);
        const ids = [...read, ...own].map((m) => m.id).filter(Boolean);
        if (ids.length) opts.onRead?.(ids);
        for (const e of parser.feed(line)) opts.onEvent?.(e);
      }
      if (stop?.session_id && stop.session_id !== rec.sessionId) store.update(() => (rec.sessionId = stop!.session_id!));
      const text = (stop?.last_assistant_message ?? parser.lastText ?? '').trim();
      // A Claude Code that does fire the Stop hook on an API error: the same case.
      if (reason === 'done' && isApiErrorText(text)) [reason, apiError] = ['api-error', text];
      // NAT-PLAN1: the model (or Claude Code) refused for the plan: said plainly, kept for Settings.
      if ((reason === 'api-error' && isPlanText(apiError)) || (reason === 'done' && text.length < 600 && isPlanText(text))) {
        const error = planText((reason === 'api-error' ? apiError : text).replace(/\s+/g, ' ').slice(0, 300));
        noteClaudeProblem(error);
        return { ok: false, sent, text: '', reason: 'plan', error };
      }
      if (reason === 'api-error') return { ok: false, sent, text: apiError, reason, error: apiError };
      if (reason === 'done') noteClaudeProblem(null);
      return { ok: reason === 'done', sent, text, reason, ...(reason === 'signed-out' ? { error: expired ? `${LOGIN_EXPIRED_TEXT}: ${NOT_SIGNED_IN.replace(/^Not signed in to Claude: /, '')}` : NOT_SIGNED_IN } : {}) };
    } catch (e) {
      return { ok: false, sent, text: '', reason: 'error', error: (e as Error).message };
    } finally {
      this.open = false;
      await this.settleOwed();
      this.unread = this.owed.map((m) => m.id).filter(Boolean);
      store.update(() => (rec.turn = null));
      this.busy = false;
    }
  }

  /**
   * Hand a message to the turn that is running: Claude Code gives it to the model between two steps, or, when the turn
   * ends first, runs it as a turn of its own (runTurn waits for that one too). False: no turn takes it now.
   */
  async steer(text: string, id = ''): Promise<boolean> {
    // The user's own message (it has an id) keeps its lines; a word from Companion or from Kriya itself is one line, as before.
    const t = (id ? text.replace(/\r\n?/g, '\n') : text.replace(/\s+/g, ' ')).trim();
    if (!this.takes || !t) return false;
    this.owed = [...this.owed, { id, text: t }];
    this.saveOwed();
    // One after the other: two pastes at once would mix in the input box.
    const mine = this.pasting.then(async () => {
      if (!this.takes) return false;
      await pasteAndSubmit(this.tmuxName, t);
      return true;
    });
    this.pasting = mine.catch(() => {});
    return mine;
  }

  /** Between the moment the prompt is in and the end of the turn. */
  get takes() {
    return this.open && !this.cancelled;
  }

  owes(id: string) {
    return this.owed.some((m) => m.id === id);
  }

  private saveOwed() {
    store.update(() => this.record.turn && (this.record.turn.owed = this.owed));
  }

  /**
   * The turn is over (stopped, failed, or idle) and messages handed to it were not read. They sit in the program's own
   * queue or in its input box, and it could still run them: it is ended, and the conversation goes on in a new one.
   */
  private async settleOwed() {
    if (!this.owed.some((m) => m.id) || !(await hasSession(this.tmuxName))) return;
    await this.pasting;
    await killSession(this.tmuxName);
  }

  /**
   * A transcript line that shows messages handed over by steer() were taken in. read: between two steps of the turn; own:
   * as a prompt of their own. By the text, or by the id in the line above it (sendnow.ts): an engine may write a text its own way.
   */
  private taken(line: string): { read: { id: string; text: string }[]; own: { id: string; text: string }[] } {
    const none = { read: [], own: [] };
    if (!this.owed.length) return none;
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      return none;
    }
    const textOf = (c: any) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x: any) => (x?.type === 'text' ? x.text : '')).join('\n') : '');
    const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
    const inTurn = ev.type === 'attachment' && ev.attachment?.type === 'queued_command' ? flat(textOf(ev.attachment.prompt)) : '';
    let said = inTurn || (ev.type === 'user' && !ev.isSidechain ? flat(textOf(ev.message?.content)) : '');
    // Stop was pressed while the message was on its way in: the program took it for a new prompt. It still counts as not read,
    // so that settleOwed() ends the program and it doesn't run after Stop.
    if (!said || (!inTurn && this.cancelled)) return none;
    const hit = this.owed.filter((m) => {
      const t = flat(m.text);
      if (!m.id) return said === t;
      if (said.includes(t)) return (said = said.replace(t, () => ' ')), true; // the same words twice are two messages
      return said.includes(`#${m.id},`);
    });
    if (!hit.length) return none;
    this.owed = this.owed.filter((m) => !hit.includes(m));
    this.saveOwed();
    if (inTurn) return { read: hit, own: [] };
    this.stopAfter = Date.parse(ev.timestamp) || Date.now();
    return { read: [], own: hit };
  }

  /** The OS view: the program is up and waits for its first message, so that a turn starts without that wait. */
  async warm(spec: SessionSpec): Promise<void> {
    for (let i = 0; this.busy && i < 40; i++) await sleep(50); // a turn that was ended is still putting its things away
    if (this.busy) return;
    this.cancelled = false;
    if (linksEnded(this.record)) await killSession(this.tmuxName);
    await this.ensure(spec);
    await this.waitReady(30_000);
  }

  /** Stop the turn in progress (Esc in the TUI). */
  async interrupt() {
    this.cancelled = true;
    await this.stopKey();
  }

  /**
   * Esc. But Claude Code answers Esc by running what waits in its queue at once, as a new prompt: with a message of the
   * user's in there that was not read, the program is ended instead (settleOwed() would come a moment too late).
   */
  private async stopKey() {
    await (this.owed.some((m) => m.id) ? killSession(this.tmuxName) : sendKeys(this.tmuxName, 'Escape')).catch(() => {});
  }

  /** End the session and start the next one on a new, empty conversation. */
  async reset() {
    await this.kill();
    const rec = this.record;
    store.update(() => {
      rec.sessionId = crypto.randomUUID();
      rec.configHash = null;
      rec.turn = null;
    });
    fs.rmSync(path.join(this.dir, 'status.json'), { force: true });
    fs.rmSync(path.join(this.dir, 'stop.json'), { force: true });
  }

  async kill() {
    this.cancelled = true;
    await killSession(this.tmuxName);
  }
}
