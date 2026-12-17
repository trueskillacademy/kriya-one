import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { configToml, followTurn, HOST_NOT_SIGNED_IN, renderEvents, turnOutcome, turnScript, type TurnRecord } from '../codexproto.ts';
import { PROTOCOL, workerInstructions } from '../instructions.ts';
import { cliPathShellSnippet } from '../kriyatool.ts';
import { progToolsPathShellSnippet } from '../progtools.ts';
import { shellRulesLine, type Resolved } from '../toolset.ts';
import { config } from './config.ts';
import { shQuote } from './machines.ts';

// Host workers on Codex CLI (docs/HARNESSES.md), on the launchpad's own host (a machine joined with Kriya Host runs
// them itself: enginehost.ts, host/engine.go): each turn is one
// `codex exec --json` (then `exec resume <thread>`) in the worker's tmux session, as the launchpad's user, with the
// host's own Codex login. CODEX_HOME is in the worker's state folder (0700): config.toml (the /hw/mcp server, the
// token from $HW_TOKEN), AGENTS.md. The token reaches the session in the 0600 env file it reads and removes, never on
// tmux's command line. hostworkers.ts drives it: the pump, the MCP verbs, stop, the relays are the same as Claude's.

export const RULES =
  'You are a host worker of the Unified Personal Assistant: a Codex session running directly on the host machine, ' +
  "started for one of the user's agents. Nobody watches this terminal, so never wait for a human. " +
  'Report with the upa MCP tools: progress for milestones, ask_master when blocked on a decision, and finish exactly once at the end.';

export type CodexHostWorker = {
  id: string;
  name: string;
  folder: string;
  extraDirs: string[];
  model: string;
  effort: string;
  allow: string[];
  token: string;
  turn: { sentAt: number; delivered?: number } | null;
  threadId?: string | null;
  // Codex's sandbox can't start where it runs (bubblewrap without unprivileged user namespaces): it runs without it
  // (danger-full-access), and says so (NO_SANDBOX_NOTE). Set at the spawn, only when needed.
  noSandbox?: boolean;
  toolset?: Resolved | null;
};

/** What the worker's progress and its finish report say when Codex runs without its sandbox. */
export const NO_SANDBOX_NOTE = "running without Codex's sandbox (it can't start on this machine)";

// A sandbox that can't start (as opposed to a Codex without the `sandbox` command: unknown). As host/engines.go.
const SANDBOX_FAIL = /bwrap|landlock|seccomp|namespace|uid map|RTM_NEWADDR|operation not permitted/i;
let sandboxSeen: { bin: string; at: number; result: Promise<{ ok: boolean | null; why: string }> } | null = null;

/**
 * Can Codex's own workspace-write sandbox start on the launchpad's host? `codex sandbox … -- true` (nothing else runs;
 * no model, no network), as Kriya Host checks a joined machine (host/engines.go codexSandbox). ok null: unknown (an
 * older Codex without the command, or another error): the sandbox is kept. Remembered for LP_CODEX_SANDBOX_TTL_MS
 * (10 min). Not Linux: ok (macOS's sandbox needs no namespaces).
 */
export function hostCodexSandbox(bin = config.hostCodexBin): Promise<{ ok: boolean | null; why: string }> {
  if (process.platform !== 'linux') return Promise.resolve({ ok: true, why: '' });
  const ttl = Number(process.env.LP_CODEX_SANDBOX_TTL_MS ?? 600_000);
  if (sandboxSeen && sandboxSeen.bin === bin && Date.now() - sandboxSeen.at < ttl) return sandboxSeen.result;
  const result = new Promise<{ ok: boolean | null; why: string }>((resolve) => {
    execFile(bin, ['sandbox', '-c', 'sandbox_mode="workspace-write"', '--', 'true'], { timeout: 20_000, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (!err) return resolve({ ok: true, why: '' });
      const out = `${stderr ?? ''}\n${stdout ?? ''}`.trim();
      if (!SANDBOX_FAIL.test(out)) return resolve({ ok: null, why: '' });
      const line = out.split('\n').find((l) => SANDBOX_FAIL.test(l)) ?? '';
      resolve({ ok: false, why: line.trim().replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 160) });
    });
  });
  sandboxSeen = { bin, at: Date.now(), result };
  return result;
}

export type HostTurn = { ok: boolean; sent: boolean; text: string; reason: 'done' | 'timeout' | 'stopped' | 'exited' | 'error'; error?: string };

export interface CodexHostIO {
  dir: string;
  tmuxName: string;
  tmux: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  ensureServer: () => Promise<void>;
  stopped: () => boolean;
  save: (fn: () => void) => void;
  timeoutMs: number;
  /** WT3: keeps the turn's events (enginesteps.ts turnRecorder): sentAt, and the prompt (null: a turn followed again). */
  record?: (sentAt: number, prompt: string | null) => TurnRecord;
}

/** Is the host signed in to Codex? (The file's presence; never read.) */
export function hostCodexSignedIn(dir = config.hostCodexAuthDir) {
  try {
    return fs.statSync(path.join(dir, 'auth.json')).size > 0;
  } catch {
    return false;
  }
}

/**
 * The files of the worker's CODEX_HOME (relative to it): config.toml (the upa server at `upaUrl`, the token from
 * $HW_TOKEN; its folder and extra folders writable; lifting delete-outside-folder lifts the sandbox, and so does a machine where it
 * can't start: noSandbox) and AGENTS.md.
 * Here, or sent to a machine joined with Kriya Host (enginehost.ts).
 */
export function codexFiles(w: Pick<CodexHostWorker, 'model' | 'effort' | 'allow' | 'extraDirs' | 'noSandbox'> & { toolset?: Resolved | null }, upaUrl: string) {
  const open = w.allow.includes('delete-outside-folder') || !!w.noSandbox;
  const toml = configToml({ model: w.model || undefined, effort: w.effort, sandbox: open ? 'danger-full-access' : 'workspace-write', writableRoots: w.extraDirs, upaUrl, tokenEnv: 'HW_TOKEN' });
  const tsLine = shellRulesLine(w.toolset);
  const rules = tsLine ? `${RULES}\n\n${tsLine}` : RULES;
  return [
    { name: 'config.toml', content: toml },
    { name: 'AGENTS.md', content: workerInstructions('codex', rules, PROTOCOL) },
  ];
}

function writeConfig(w: CodexHostWorker, dir: string) {
  const home = path.join(dir, 'codex');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  for (const f of codexFiles(w, `http://127.0.0.1:${config.port}/hw/mcp`)) fs.writeFileSync(path.join(home, f.name), f.content, { mode: 0o600 });
  return home;
}

function writeStatus(w: CodexHostWorker, dir: string, usage: { input_tokens: number; output_tokens: number } | null) {
  const f = path.join(dir, 'status.json');
  let prev: any = null;
  try {
    prev = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {}
  const total = usage ? { input_tokens: (prev?.usage?.input_tokens ?? 0) + usage.input_tokens, output_tokens: (prev?.usage?.output_tokens ?? 0) + usage.output_tokens } : prev?.usage;
  const model = w.model || 'Codex default';
  fs.writeFileSync(f, JSON.stringify({ harness: 'codex', session_id: w.threadId ?? undefined, model: { id: model, display_name: model }, ...(total ? { usage: total } : {}) }), { mode: 0o600 });
}

/** One turn; `prompt === null` re-attaches to the turn in flight after a launchpad restart. */
export async function runCodexTurn(w: CodexHostWorker, prompt: string | null, io: CodexHostIO): Promise<HostTurn> {
  const file = (n: string) => path.join(io.dir, n);
  const alive = async () => (await io.tmux(['has-session', '-t', `=${io.tmuxName}`])).code === 0;
  const kill = () => io.tmux(['kill-session', '-t', `=${io.tmuxName}`]);
  let sent = false;
  try {
    let sentAt: number;
    if (prompt === null && w.turn) {
      sentAt = w.turn.sentAt;
      sent = true;
    } else {
      if (prompt === null) return { ok: false, sent, text: '', reason: 'error', error: 'no turn to resume' };
      fs.mkdirSync(io.dir, { recursive: true, mode: 0o700 });
      const home = writeConfig(w, io.dir);
      if (await alive()) await kill();
      for (const n of ['turn.exit', 'turn.jsonl', 'turn.err']) fs.rmSync(file(n), { force: true });
      fs.writeFileSync(file('prompt.txt'), prompt, { mode: 0o600 });
      fs.mkdirSync(w.folder, { recursive: true });
      const env = { HW_TOKEN: w.token, KRIYA_MCP_URL: `http://127.0.0.1:${config.port}/hw/mcp`, HW_STATE: io.dir, HW_ID: w.id, CODEX_HOME: home };
      fs.writeFileSync(file('env'), Object.entries(env).map(([k, v]) => `export ${k}=${shQuote(v)}\n`).join('') + progToolsPathShellSnippet() + cliPathShellSnippet(), { mode: 0o600 });
      const script = turnScript({ bin: config.hostCodexBin, dir: io.dir, cwd: w.folder, authDir: config.hostCodexAuthDir, threadId: w.threadId ?? null, install: false });
      sentAt = Date.now();
      io.save(() => (w.turn = { sentAt }));
      sent = true;
      await io.ensureServer();
      const envFile = shQuote(file('env'));
      const r = await io.tmux(['new-session', '-d', '-s', io.tmuxName, '-x', '200', '-y', '50', '-c', w.folder, 'bash', '-lc', `. ${envFile}; rm -f ${envFile}; ${script}`]);
      if (r.code !== 0) return { ok: false, sent: false, text: '', reason: 'error', error: `could not start tmux session ${io.tmuxName}: ${r.stderr.trim()}` };
      await io.tmux(['set-option', '-t', `=${io.tmuxName}`, 'history-limit', '20000']);
    }
    const f = await followTurn({ dir: io.dir, alive, cancelled: io.stopped, deadline: sentAt + io.timeoutMs, kill, pollMs: 400, record: io.record?.(sentAt, prompt) });
    if (f.parser.threadId && f.parser.threadId !== w.threadId) io.save(() => (w.threadId = f.parser.threadId));
    writeStatus(w, io.dir, f.parser.usage);
    if (io.stopped()) return { ok: false, sent, text: '', reason: 'stopped' };
    const o = turnOutcome(f, HOST_NOT_SIGNED_IN);
    const reason: HostTurn['reason'] = o.ok ? 'done' : o.kind === 'exited' || o.kind === 'timeout' ? o.kind : o.kind === 'cancelled' ? 'stopped' : 'error';
    return { ok: o.ok, sent: sent && o.reached, text: o.text, reason, ...(o.error ? { error: o.error } : {}) };
  } catch (e) {
    return { ok: false, sent, text: '', reason: 'error', error: (e as Error).message };
  } finally {
    fs.rmSync(file('prompt.txt'), { force: true });
    fs.rmSync(file('env'), { force: true });
  }
}

/** The last turn's events as lines (get_host_worker screen). */
export function codexScreen(dir: string, lines = 60) {
  const read = (n: string) => {
    try {
      return fs.readFileSync(path.join(dir, n), 'utf8');
    } catch {
      return '';
    }
  };
  const err = read('turn.err').trim();
  return [renderEvents(read('turn.jsonl').split('\n').filter(Boolean)), err && `[stderr]\n${err.split('\n').slice(-20).join('\n')}`].filter(Boolean).join('\n').split('\n').slice(-lines).join('\n');
}
