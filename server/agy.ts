import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STEPS_FILE, turnRecorder } from './enginesteps.ts';
import { AGY_AUTH_ENV, agyHomeEnv, agyContextPct, agyContextTokens, agyContextWindow, agyEffortArg, AgyParser, agyRunEffort, EXIT_NO_AGY, mcpConfig, promptLine, ruleFiles, sessionHome, turnOutcome, turnScript } from './agyproto.ts';
import { consoleMetaLine, consoleScreen } from './engineconsole.ts';
import type { SessionView } from './bus.ts';
import { followTurn } from './codexproto.ts';
import { apiUrl, config, paths, readSecretsFile } from './config.ts';
import { lockAgyHome } from './engineconf.ts';
import { resolveBin } from './engineinstall.ts';
import { userSecrets } from './safeenv.ts';
import type { SessionSpec, StatusFile, TurnResult } from './session.ts';
import { engineGuard } from './engineguard.ts';
import { getSessionHost } from './sessionhost.ts';
import { portEnv } from './sessionports.ts';
import { atomicWrite, store, type SessionRecord } from './store.ts';
import { hasSession, killSession, newSession } from './tmux.ts';
import type { TranscriptEvent } from './transcript.ts';

// A session on Google's Antigravity CLI (harness.ts, docs/HARNESSES.md), a worker's or the whole agent's. No TUI: each
// turn is one `agy --input-format stream-json --output-format stream-json --print=` in tmux, as the session user,
// reading the prompt (prompt.jsonl) and writing its NDJSON events to turn.jsonl, which this follows; turn.exit marks
// the end; the next turn passes `--conversation <id>`. agy runs with HOME = <state folder>/agy, whose
// .gemini/config/mcp_config.json (the upa server with this session's token, the worker's tools) and .gemini/GEMINI.md
// (the worker rules) are this session's; the rest of that HOME links to the real one (agyproto.ts turnScript).

/** The upa MCP server as a stdio command for agy (JAIL2): this server's Node and the bridge in this checkout/image. */
export const upaBridge = (url: string) => ({ command: process.execPath, args: [paths.mcpStdio, url] });

/**
 * The real home's entries as symlinks in a session HOME (all but `skip`), and the real ~/.gemini's in its .gemini (all
 * but its config and rule files): the sign-in, conversations and settings agy reads (the tmux path: turnScript).
 */
export function linkAgyHome(realHome: string, home: string) {
  const linkEntries = (from: string, to: string, skip: Set<string>) => {
    if (!fs.existsSync(from)) return;
    fs.mkdirSync(to, { recursive: true });
    for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
      if (skip.has(ent.name)) continue;
      const dst = path.join(to, ent.name);
      if (fs.existsSync(dst)) continue;
      const src = path.join(from, ent.name);
      try {
        fs.symlinkSync(src, dst, process.platform === 'win32' && ent.isDirectory() ? 'junction' : undefined);
      } catch {
        /* best effort */
      }
    }
  };
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(realHome, '.gemini', 'antigravity-cli'), { recursive: true });
  linkEntries(realHome, home, new Set(['.gemini']));
  linkEntries(path.join(realHome, '.gemini'), path.join(home, '.gemini'), new Set(['config', 'GEMINI.md', 'AGENTS.md']));
}

/** agy's own env in a session or a probe: Kriya's auth env, the session HOME (USERPROFILE on Windows). */
export const agyRunEnv = (home: string): Record<string, string> => ({ ...AGY_AUTH_ENV, ...agyHomeEnv(home) });

/** What a probe runs (or, refused, why it can't run as a session would). */
/** NAT-PRB2: `cwd` is where the probe starts: the cwd its guard plan grants (macOS Seatbelt keeps the spawn's cwd). */
export type ProbeLaunch = { file: string; args: string[]; env: Record<string, string>; guarded: boolean; refused?: string; cwd?: string };

/**
 * NAT-AGY2 · How Kriya asks agy about its sign-in (`agy models`, `agy -p /usage`): exactly as a session runs it, so the
 * answer is what the master and the workers will see. The same HOME layout (a probe HOME in the state folder whose
 * entries link the real one), the same env (AGY_AUTH_ENV: agy's file store) and the same native guard (the engine
 * plan of an agy session: on macOS a Seatbelt profile with no Keychain).
 * NAT-AGY6 (C7): a guard that can't start (S4) is no answer about the sign-in, and agy run unguarded could read a
 * sign-in no session can: the probe is then refused (`refused`: why), never run outside the guard, and Settings says it
 * can't check rather than "signed in".
 */
export function agyProbe(bin: string, args: string[], realHome = config.agyHome, guardOf: typeof engineGuard = engineGuard): ProbeLaunch {
  const dir = paths.session('.agy-probe');
  // As a session: state + HOME under state/sessions/, the cwd a work folder outside state/ (the guard refuses a cwd there).
  const cwd = paths.probeCwd('agy');
  fs.mkdirSync(cwd, { recursive: true });
  const home = sessionHome(dir);
  fs.mkdirSync(dir, { recursive: true });
  linkAgyHome(realHome, home);
  const env: Record<string, string> = agyRunEnv(home);
  try {
    const guard = guardOf({ engine: 'agy', name: 'agy-probe', cwd, addDirs: [], stateDir: dir, engineDirs: [home], bin });
    const argv = guard.wrapArgv([bin, ...args]);
    return { file: argv[0]!, args: argv.slice(1), env: { ...guard.env, ...env }, guarded: guard.engineWrapped, cwd };
  } catch (e) {
    const why = (e as Error).message.split('\n')[0]!;
    console.log(`agy probe: the native guard is not usable (${why}): not asking agy outside it`);
    return { file: bin, args, env, guarded: false, refused: why };
  }
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export class AgySession {
  readonly harness = 'agy' as const;
  readonly name: string;
  readonly tmuxName: string;
  readonly dir: string;
  private busy = false;
  private cancelled = false;

  constructor(name: string) {
    this.name = name;
    this.tmuxName = `upa-${name}`;
    this.dir = paths.session(name);
    fs.mkdirSync(this.dir, { recursive: true });
  }

  get home() {
    return sessionHome(this.dir);
  }

  get record(): SessionRecord {
    let r = store.state.sessions[this.name];
    if (!r) r = store.update((s) => (s.sessions[this.name] = { sessionId: crypto.randomUUID(), token: crypto.randomBytes(24).toString('hex'), configHash: null, turn: null, threadId: null }));
    return r;
  }

  get token() {
    return this.record.token;
  }

  get isBusy() {
    return this.busy;
  }

  /** NAT-SW6: status.json is shared by every engine of the session folder: only this engine's own counts. */
  status(): StatusFile | null {
    const st = readJson<StatusFile & { harness?: string }>(path.join(this.dir, 'status.json'));
    return st?.harness === 'agy' ? st : null;
  }

  async view(): Promise<SessionView> {
    const st = this.status();
    const live = this.busy || (await hasSession(this.tmuxName));
    // NAT-AGY1: the context % of the last turn's last model call (writeStatus), as Claude Code's statusline gives it.
    const pct = st?.context_window?.used_percentage;
    return { name: this.name, status: live ? 'working' : 'idle', activity: null, waitingFor: null, model: st?.model?.display_name ?? null, contextPct: typeof pct === 'number' && Number.isFinite(pct) ? pct : null, costUsd: null, rateLimits: null };
  }

  /**
   * NAT-AGY4 · The Agent console (there is no TUI to capture): every turn Kriya kept, verbose (engineconsole.ts), the
   * running one as it streams; its last `lines` lines.
   */
  async screen(lines = 400) {
    const m = this.status()?.model?.id;
    return consoleScreen(this.dir, { harness: 'agy', model: m && m !== 'Antigravity default' ? m : null, live: this.busy, lines });
  }

  private writeConfig(spec: SessionSpec) {
    const g = path.join(this.home, '.gemini');
    // JAIL2: the session HOME, its .gemini and .gemini/config the server's and sticky (agy, as agent, adds its own
    // files and links there but can't replace mcp_config.json: `agy mcp add` would), made again after an upgrade.
    if (lockAgyHome(this.dir)) console.log(`agy ${this.name}: its session home from before 0.4.14 was moved aside (JAIL2)`);
    // No token in it (JAIL2): upa is the stdio bridge, which takes UPA_TOKEN from agy's environment. 0640 all the same
    // (a tool's http headers may carry a secret).
    atomicWrite(path.join(g, 'config', 'mcp_config.json'), mcpConfig({ upaUrl: `${apiUrl()}/mcp`, token: this.token, bridge: upaBridge(`${apiUrl()}/mcp`), tools: spec.mcpServers }), 0o640);
    // The instructions: GEMINI.md, and rules/ files when they are longer than agy reads from one file.
    fs.rmSync(path.join(g, 'config', 'rules'), { recursive: true, force: true });
    for (const r of ruleFiles(spec.appendSystemPrompt ?? '')) atomicWrite(path.join(g, r.file), r.content);
  }

  async runTurn(spec: SessionSpec, prompt: string | null, opts: { onEvent?: (e: TranscriptEvent) => void; timeoutMs?: number } = {}): Promise<TurnResult> {
    if (this.busy) return { ok: false, sent: false, text: '', reason: 'error', error: 'session busy' };
    this.busy = true;
    this.cancelled = false;
    const rec = this.record;
    const file = (n: string) => path.join(this.dir, n);
    let sent = false;
    try {
      let sentAt: number;
      if (prompt === null && rec.turn) {
        sentAt = rec.turn.sentAt;
        sent = true;
      } else {
        if (prompt === null) return { ok: false, sent, text: '', reason: 'error', error: 'no turn to resume' };
        this.writeConfig(spec);
        if (await hasSession(this.tmuxName)) await killSession(this.tmuxName);
        for (const n of ['turn.exit', 'turn.jsonl', 'turn.err']) fs.rmSync(file(n), { force: true });
        atomicWrite(file('prompt.jsonl'), promptLine(prompt), 0o640);
        fs.mkdirSync(spec.cwd, { recursive: true });
        const agyBin = !config.agyBin.includes('/') && !config.agyBin.includes('\\') ? (resolveBin('agy') ?? config.agyBin) : config.agyBin;
        const sessionEnv: Record<string, string> = {
          // NAT-AGY2: agy's sign-in in its file store (the guard has no Keychain), as the Settings probe reads it.
          ...AGY_AUTH_ENV,
          // The same environment as a Claude worker (safeenv.ts); HOME is the session's own only for agy itself.
          ...userSecrets(readSecretsFile()),
          UPA_STATE: this.dir,
          UPA_SESSION: this.name,
          ...portEnv(this.name), // JAIL4: its own localhost ports (sessionports.ts)
          UPA_LABEL: spec.label,
          UPA_API: apiUrl(),
          UPA_TOKEN: this.token,
          UPA_HOME: paths.home,
          // SEC1: the engine's commands go through its shell, the command jail.
        };
        // W2 (S3/S4): the engine and its commands in the native guard (fail closed when it is unusable).
        const guard = engineGuard({ engine: 'agy', name: this.name, cwd: spec.cwd, addDirs: spec.addDirs, stateDir: this.dir, engineDirs: [this.home], bin: agyBin });
        Object.assign(sessionEnv, guard.env);
        sentAt = Date.now();
        store.update(() => (rec.turn = { sentAt, transcriptOffset: 0 }));
        store.flush();
        sent = true;
        const host = getSessionHost();
        if (host.kind === 'direct') {
          linkAgyHome(config.agyHome, this.home);
          const eff = agyEffortArg(spec.model || undefined, spec.effort);
          const args = [
            '--output-format', 'stream-json',
            '--input-format', 'stream-json',
            '--dangerously-skip-permissions',
            ...(spec.model ? ['--model', spec.model] : []),
            ...(eff ? ['--effort', eff] : []),
            ...(rec.threadId ? ['--conversation', rec.threadId] : []),
            '--print=',
          ];
          await host.startDirect(this.tmuxName, {
            wrap: guard.wrapArgv,
            file: agyBin,
            args,
            cwd: spec.cwd,
            env: { ...sessionEnv, ...agyRunEnv(this.home) },
            stdinFile: file('prompt.jsonl'),
            stdoutFile: file('turn.jsonl'),
            stderrFile: file('turn.err'),
            exitFile: file('turn.exit'),
            missingExitCode: EXIT_NO_AGY,
            missingMessage: `Antigravity CLI not found: ${agyBin}`,
          });
        } else {
          const cmd = turnScript({ bin: agyBin, dir: this.dir, cwd: spec.cwd, realHome: config.agyHome, conversationId: rec.threadId ?? null, model: spec.model || undefined, effort: spec.effort, install: !agyBin.includes('/') });
          await newSession(this.tmuxName, spec.cwd, sessionEnv, guard.wrapCmd(cmd), file('env'));
        }
      }

      // WT3: every turn's events kept, with when each was seen (How it was done, the Transcript).
      const record = turnRecorder(path.join(this.dir, STEPS_FILE), sentAt, prompt);
      // NAT-AGY4: the engine and model first in the turn, for the console (kept again on a resume: the recorder skips it).
      record.line(consoleMetaLine({ engine: 'agy', model: spec.model || '', effort: agyRunEffort(spec.model, spec.effort) }));
      const f = await followTurn({
        dir: this.dir,
        record,
        alive: () => hasSession(this.tmuxName),
        cancelled: () => this.cancelled,
        deadline: sentAt + (opts.timeoutMs ?? 60 * 60_000),
        kill: () => killSession(this.tmuxName),
        onEvent: (e) => opts.onEvent?.(e as TranscriptEvent),
        parser: new AgyParser(),
      });
      const p = f.parser;
      if (p.threadId && p.threadId !== rec.threadId) store.update(() => (rec.threadId = p.threadId));
      this.writeStatus(spec, p);
      const o = turnOutcome(f);
      // A usage limit is a turn that ended (the worker waits for the reset); its text carries what limits.ts reads.
      const reason: TurnResult['reason'] = o.ok ? 'done' : o.kind === 'signed-out' || o.kind === 'cancelled' || o.kind === 'exited' || o.kind === 'timeout' ? o.kind : 'error';
      return { ok: o.ok, sent: sent && o.reached, text: o.text, reason, ...(o.error ? { error: o.error } : {}) };
    } catch (e) {
      return { ok: false, sent, text: '', reason: 'error', error: (e as Error).message };
    } finally {
      fs.rmSync(file('prompt.jsonl'), { force: true });
      store.update(() => (rec.turn = null));
      this.busy = false;
    }
  }

  private writeStatus(spec: SessionSpec, p: AgyParser) {
    const prev = this.status();
    const usage = p.usage ? { input_tokens: (prev?.usage?.input_tokens ?? 0) + p.usage.input_tokens, output_tokens: (prev?.usage?.output_tokens ?? 0) + p.usage.output_tokens } : prev?.usage;
    const model = spec.model || 'Antigravity default';
    // NAT-AGY1: the context used, from the turn's last model call against the model's window (agyproto.ts); a turn
    // with no call (failed before the model) keeps the last one. No cost or plan quota: print mode doesn't say them.
    const pct = agyContextPct(p.lastCall, spec.model);
    const context_window = pct !== null && p.lastCall ? { used_percentage: pct, used_tokens: agyContextTokens(p.lastCall), context_window_size: agyContextWindow(spec.model) } : prev?.context_window;
    atomicWrite(path.join(this.dir, 'status.json'), JSON.stringify({ harness: 'agy', session_id: this.record.threadId ?? undefined, model: { id: model, display_name: model }, ...(usage ? { usage } : {}), ...(context_window ? { context_window } : {}) }));
  }

  async interrupt() {
    this.cancelled = true;
    await killSession(this.tmuxName);
  }

  /** Compaction: the next turn starts a new conversation. */
  async reset() {
    await this.kill();
    const rec = this.record;
    store.update(() => {
      rec.threadId = null;
      rec.configHash = null;
      rec.turn = null;
    });
    fs.rmSync(path.join(this.dir, 'status.json'), { force: true });
  }

  async kill() {
    this.cancelled = true;
    await killSession(this.tmuxName);
  }
}
