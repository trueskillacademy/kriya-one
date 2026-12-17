import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { AGY_AUTH_ENV, AgyParser, HOST_NOT_SIGNED_IN, mcpConfig, parseAgyModels, promptLine, renderEvents, ruleFiles, sessionHome, turnOutcome, turnScript } from '../agyproto.ts';
import { followTurn } from '../codexproto.ts';
import { PROTOCOL, workerInstructions } from '../instructions.ts';
import { cliPathShellSnippet } from '../kriyatool.ts';
import { progToolsPathShellSnippet } from '../progtools.ts';
import { shellRulesLine, type Resolved } from '../toolset.ts';
import type { CodexHostIO, CodexHostWorker, HostTurn } from './codexhost.ts';
import { config } from './config.ts';
import { shQuote } from './machines.ts';

// Host workers on Google's Antigravity CLI (docs/HARNESSES.md), on the launchpad's own host (like Codex; a machine
// joined with Kriya Host runs them itself: enginehost.ts): each
// turn is one `agy … --output-format stream-json --print=` in the worker's tmux session, as the launchpad's user, with
// the host's own agy sign-in. agy runs with HOME = <state folder>/agy (0700): its .gemini/config/mcp_config.json (the
// /hw/mcp server with the worker's token, 0600) and .gemini/GEMINI.md (the rules); every other entry links to the
// host user's real home (agyproto.ts). By default in agy's terminal sandbox with the extra folders in its workspace;
// lifting delete-outside-folder lifts the sandbox. hostworkers.ts drives it like a Codex host worker.

export const RULES =
  'You are a host worker of the Unified Personal Assistant: an Antigravity CLI session running directly on the host machine, ' +
  "started for one of the user's agents. Nobody watches this terminal, so never wait for a human. " +
  'Report with the upa MCP tools: progress for milestones, ask_master when blocked on a decision, and finish exactly once at the end.';

// agy keeps its sign-in in the OS keyring or a file of its own: Kriya can't (and won't) look, so it asks agy itself:
// `agy models` lists the models when signed in and fails otherwise. The answer is kept for a minute.
const PROBE_MS = 60_000;
let probe: { at: number; signedIn: boolean; models: string[] } | null = null;
let probing: Promise<void> | null = null;

/** Ask the host's agy whether it is signed in (and which models it offers); resolves once it answered. */
export function probeHostAgy(env: Record<string, string> = {}): Promise<void> {
  if (probing) return probing;
  probing = new Promise<void>((resolve) => {
    execFile(config.hostAgyBin, ['models'], { timeout: 30_000, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env, HOME: config.hostAgyHome, ...AGY_AUTH_ENV } }, (err, stdout) => {
      // 1.5.16 prints `id<TAB>Display name`: the panels show the names (--model takes either).
      const models = parseAgyModels(String(stdout ?? '')).map((m) => m.label);
      // Only agy's own "please sign in" (exit 1) says no; agy missing or hanging says nothing.
      const code = (err as { code?: unknown } | null)?.code;
      probe = !err ? { at: Date.now(), signedIn: true, models: models.slice(0, 50) } : code === 1 ? { at: Date.now(), signedIn: false, models: [] } : null;
      probing = null;
      resolve();
    });
  });
  return probing;
}

/** Forget the last answer (a sign-in or sign-out just happened). */
export const forgetHostAgy = () => void (probe = null);

/** Is the host signed in to agy? null while nobody asked it lately (a background probe starts). */
export function hostAgySignedIn(): boolean | null {
  if (!probe || Date.now() - probe.at > PROBE_MS) {
    void probeHostAgy();
    return probe ? probe.signedIn : null;
  }
  return probe.signedIn;
}

export const hostAgyModels = () => probe?.models ?? [];

/**
 * The files of the session's ~/.gemini (relative to it): config/mcp_config.json (the upa server at `upaUrl` with the
 * worker's token) and the rule files. Here, or sent to a machine joined with Kriya Host (enginehost.ts).
 */
export function agyFiles(w: Pick<CodexHostWorker, 'token'> & { toolset?: Resolved | null }, upaUrl: string) {
  const tsLine = shellRulesLine(w.toolset);
  const rules = tsLine ? `${RULES}\n\n${tsLine}` : RULES;
  return [{ name: 'config/mcp_config.json', content: mcpConfig({ upaUrl, token: w.token }) }, ...ruleFiles(workerInstructions('agy', rules, PROTOCOL)).map((r) => ({ name: r.file, content: r.content }))];
}

function writeConfig(w: CodexHostWorker, dir: string) {
  const g = path.join(sessionHome(dir), '.gemini');
  fs.mkdirSync(path.join(g, 'config'), { recursive: true, mode: 0o700 });
  fs.chmodSync(sessionHome(dir), 0o700);
  fs.rmSync(path.join(g, 'config', 'rules'), { recursive: true, force: true });
  for (const f of agyFiles(w, `http://127.0.0.1:${config.port}/hw/mcp`)) {
    fs.mkdirSync(path.dirname(path.join(g, f.name)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(g, f.name), f.content, { mode: 0o600 });
  }
}

function writeStatus(w: CodexHostWorker, dir: string, usage: { input_tokens: number; output_tokens: number } | null) {
  const f = path.join(dir, 'status.json');
  let prev: any = null;
  try {
    prev = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {}
  const total = usage ? { input_tokens: (prev?.usage?.input_tokens ?? 0) + usage.input_tokens, output_tokens: (prev?.usage?.output_tokens ?? 0) + usage.output_tokens } : prev?.usage;
  const model = w.model || 'Antigravity default';
  fs.writeFileSync(f, JSON.stringify({ harness: 'agy', session_id: w.threadId ?? undefined, model: { id: model, display_name: model }, ...(total ? { usage: total } : {}) }), { mode: 0o600 });
}

/** One turn; `prompt === null` re-attaches to the turn in flight after a launchpad restart. */
export async function runAgyTurn(w: CodexHostWorker, prompt: string | null, io: CodexHostIO): Promise<HostTurn> {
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
      writeConfig(w, io.dir);
      if (await alive()) await kill();
      for (const n of ['turn.exit', 'turn.jsonl', 'turn.err']) fs.rmSync(file(n), { force: true });
      fs.writeFileSync(file('prompt.jsonl'), promptLine(prompt), { mode: 0o600 });
      fs.mkdirSync(w.folder, { recursive: true });
      const env = { HW_TOKEN: w.token, KRIYA_MCP_URL: `http://127.0.0.1:${config.port}/hw/mcp`, HW_STATE: io.dir, HW_ID: w.id };
      fs.writeFileSync(file('env'), Object.entries(env).map(([k, v]) => `export ${k}=${shQuote(v)}\n`).join('') + progToolsPathShellSnippet() + cliPathShellSnippet(), { mode: 0o600 });
      // Its folder (the workspace) and extra folders; lifting delete-outside-folder lifts agy's terminal sandbox.
      const open = w.allow.includes('delete-outside-folder');
      const script = turnScript({ bin: config.hostAgyBin, dir: io.dir, cwd: w.folder, realHome: config.hostAgyHome, conversationId: w.threadId ?? null, model: w.model || undefined, effort: w.effort, install: false, sandbox: !open, addDirs: w.extraDirs });
      sentAt = Date.now();
      io.save(() => (w.turn = { sentAt }));
      sent = true;
      await io.ensureServer();
      const envFile = shQuote(file('env'));
      const r = await io.tmux(['new-session', '-d', '-s', io.tmuxName, '-x', '200', '-y', '50', '-c', w.folder, 'bash', '-lc', `. ${envFile}; rm -f ${envFile}; ${script}`]);
      if (r.code !== 0) return { ok: false, sent: false, text: '', reason: 'error', error: `could not start tmux session ${io.tmuxName}: ${r.stderr.trim()}` };
      await io.tmux(['set-option', '-t', `=${io.tmuxName}`, 'history-limit', '20000']);
    }
    const f = await followTurn({ dir: io.dir, alive, cancelled: io.stopped, deadline: sentAt + io.timeoutMs, kill, pollMs: 400, parser: new AgyParser(), record: io.record?.(sentAt, prompt) });
    if (f.parser.threadId && f.parser.threadId !== w.threadId) io.save(() => (w.threadId = f.parser.threadId));
    writeStatus(w, io.dir, f.parser.usage);
    if (io.stopped()) return { ok: false, sent, text: '', reason: 'stopped' };
    const o = turnOutcome(f, HOST_NOT_SIGNED_IN);
    if (o.kind === 'signed-out') forgetHostAgy();
    const reason: HostTurn['reason'] = o.ok ? 'done' : o.kind === 'exited' || o.kind === 'timeout' ? o.kind : o.kind === 'cancelled' ? 'stopped' : 'error';
    return { ok: o.ok, sent: sent && o.reached, text: o.text, reason, ...(o.error ? { error: o.error } : {}) };
  } catch (e) {
    return { ok: false, sent, text: '', reason: 'error', error: (e as Error).message };
  } finally {
    fs.rmSync(file('prompt.jsonl'), { force: true });
    fs.rmSync(file('env'), { force: true });
  }
}

/** The last turn's events as lines (get_host_worker screen). */
export function agyScreen(dir: string, lines = 60) {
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
