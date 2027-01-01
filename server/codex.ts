import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STEPS_FILE, turnRecorder } from './enginesteps.ts';
import type { SessionView } from './bus.ts';
import { CodexParser, configToml, EXIT_NO_CODEX, EXIT_SIGNED_OUT, followTurn, NOT_SIGNED_IN, turnOutcome, turnScript } from './codexproto.ts';
import { bridgeArgs, cleanHome, codexLock, itemOk, lockReady, type CodexLock } from './codexlock.ts';
import { consoleMetaLine, consoleScreen } from './engineconsole.ts';
import { apiUrl, config, paths, readSecretsFile } from './config.ts';
import { userSecrets } from './safeenv.ts';
import type { SessionSpec, StatusFile, TurnResult } from './session.ts';
import * as engineUsage from './engineusage.ts';
import { engineGuard, engineToolServers } from './engineguard.ts';
import { getSessionHost } from './sessionhost.ts';
import { harnessEnv, runtime } from './ossengines.ts';
import { lockConfigDir } from './engineconf.ts';
import { placeSignInFile, syncFileBack } from './nolinks.ts';
import { portEnv } from './sessionports.ts';
import { atomicWrite, store, type SessionRecord } from './store.ts';
import { hasSession, killSession, newSession } from './tmux.ts';
import { slim } from './toolset.ts';
import type { TranscriptEvent } from './transcript.ts';

// A worker on OpenAI's Codex CLI (harness.ts, docs/HARNESSES.md). No TUI: each turn is one `codex exec --json` (then
// `exec resume <thread>`) in tmux, as the session user, reading the prompt file and writing its JSONL events to
// turn.jsonl, which this follows; turn.exit marks the end. Its CODEX_HOME is in the state folder: config.toml (model,
// the upa MCP server with the token from $UPA_TOKEN, the worker's tools) and AGENTS.md (the worker rules).
// EN1: on an open-source engine (`engine`, ossengines.ts) that config.toml has a model provider of its own (the
// engine's endpoint, Responses API, the key in KRIYA_ENGINE_KEY) and the ChatGPT sign-in is neither checked nor linked.

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** Is this agent signed in to Codex? null when the server can't tell (the folder is the session user's). */
export function codexSignedIn(dir = config.codexAuthDir): boolean | null {
  try {
    return fs.statSync(path.join(dir, 'auth.json')).size > 0;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? false : null;
  }
}

export class CodexSession {
  readonly harness = 'codex' as const;
  readonly name: string;
  readonly tmuxName: string;
  readonly dir: string;
  /** EN1: the open-source engine it runs on (empty: Codex on the ChatGPT sign-in). */
  readonly engine: string;
  private busy = false;
  private cancelled = false;

  constructor(name: string, engine = '') {
    this.name = name;
    this.engine = engine;
    this.tmuxName = `upa-${name}`;
    this.dir = paths.session(name);
    fs.mkdirSync(this.dir, { recursive: true });
  }

  get home() {
    return path.join(this.dir, 'codex');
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
    return st?.harness === 'codex' ? st : null;
  }

  async view(): Promise<SessionView> {
    const st = this.status();
    const live = this.busy || (await hasSession(this.tmuxName));
    return { name: this.name, status: live ? 'working' : 'idle', activity: null, waitingFor: null, model: st?.model?.display_name ?? null, contextPct: null, costUsd: null, rateLimits: null };
  }

  /** NAT-AGY4 · The Agent console: every turn Kriya kept, verbose (engineconsole.ts); its last `lines` lines. */
  async screen(lines = 400) {
    const m = this.status()?.model?.id;
    return consoleScreen(this.dir, { harness: 'codex', model: m && m !== 'Codex default' ? m : null, live: this.busy, lines });
  }

  private writeConfig(spec: SessionSpec, lock: CodexLock | null) {
    // JAIL2: sticky, so codex (agent) can't replace the server's config.toml (`codex mcp add` renames a new one over it).
    lockConfigDir(this.home);
    const r = this.engine ? runtime(this.engine) : null;
    const toml = configToml({ model: r?.modelId || spec.model || undefined, effort: spec.effort, sandbox: spec.noTools ? 'read-only' : 'danger-full-access', upaUrl: `${apiUrl()}/mcp`, tokenEnv: 'UPA_TOKEN', tools: engineToolServers('codex', spec.app !== undefined ? {} : spec.mcpServers), ...(lock ? { locked: lock.use, app: spec.app !== undefined, folders: [spec.cwd, fs.existsSync(spec.cwd) ? fs.realpathSync(spec.cwd) : spec.cwd] } : {}), ...(r ? { provider: { name: r.name, baseUrl: r.openaiUrl, envKey: 'KRIYA_ENGINE_KEY', context: r.context } } : {}) });
    // 0640 like Claude's mcp.json: a tool's http headers may carry this session's token.
    atomicWrite(path.join(this.home, 'config.toml'), toml, 0o640);
    atomicWrite(path.join(this.home, 'AGENTS.md'), spec.appendSystemPrompt ?? '');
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
        const lock = this.engine && !spec.companion ? null : codexLock(spec);
        if (lock) {
          // An open-source engine on Codex's program was never tried: Companion refuses it before this too.
          const p = this.engine ? { ok: false, why: 'This engine can’t be used here.' } : lockReady(lock, config.codexBin);
          if (!p.ok) return { ok: false, sent, text: '', reason: 'error', error: p.why ?? 'Codex can’t be used here.' };
          fs.mkdirSync(spec.cwd, { recursive: true });
          fs.mkdirSync(this.home, { recursive: true });
          cleanHome(this.home);
        }
        this.writeConfig(spec, lock);
        const instead = lock?.use === 'companion' ? bridgeArgs(lock, { bin: config.codexBin, home: this.home, cwd: spec.cwd, threadId: rec.threadId ?? null }) : null;
        if (await hasSession(this.tmuxName)) await killSession(this.tmuxName);
        for (const n of ['turn.exit', 'turn.jsonl', 'turn.err']) fs.rmSync(file(n), { force: true });
        atomicWrite(file('prompt.txt'), prompt, 0o640);
        fs.mkdirSync(spec.cwd, { recursive: true });
        const sessionEnv: Record<string, string> = {
          // The same environment as a Claude worker (safeenv.ts), plus Codex's home.
          ...userSecrets(readSecretsFile()),
          UPA_STATE: this.dir,
          UPA_SESSION: this.name,
          ...portEnv(this.name), // JAIL4: its own localhost ports (sessionports.ts)
          UPA_LABEL: spec.label,
          UPA_API: apiUrl(),
          UPA_TOKEN: this.token,
          UPA_HOME: paths.home,
          CODEX_HOME: this.home,
          // SEC1: Codex runs commands in the user's shell: the command jail (and agent's login shell in the image).
          // An open-source engine: its endpoint's key (never in config.toml).
          ...(this.engine ? { KRIYA_ENGINE_KEY: harnessEnv(this.engine, this.dir).KRIYA_ENGINE_KEY! } : {}),
        };
        // W2 (S3/S4): the engine and its commands in the native guard (fail closed when it is unusable).
        const guard = engineGuard({ engine: 'codex', name: this.name, cwd: spec.cwd, addDirs: spec.addDirs, stateDir: this.dir, engineDirs: [this.home], bin: config.codexBin, shellToken: slim(spec.toolset), userTools: spec.userTools, howTos: spec.howTos });
        Object.assign(sessionEnv, guard.env);
        sentAt = Date.now();
        store.update(() => (rec.turn = { sentAt, transcriptOffset: 0 }));
        store.flush();
        sent = true;
        const host = getSessionHost();
        if (host.kind === 'direct') {
          const authSrc = path.join(config.codexAuthDir, 'auth.json');
          const authDst = path.join(this.home, 'auth.json');
          if (!this.engine) {
            let hasAuth = false;
            try {
              hasAuth = fs.statSync(authSrc).size > 0;
            } catch {}
            if (!hasAuth) {
              atomicWrite(file('turn.err'), `${NOT_SIGNED_IN}\n`);
              atomicWrite(file('turn.exit'), `${EXIT_SIGNED_OUT}\n`);
            } else {
              fs.mkdirSync(this.home, { recursive: true });
              // Linked (macOS, Linux); NAT-WIN4: copied on Windows, where the guarded Codex can't cross a link, and
              // synced back on exit.
              placeSignInFile(authSrc, authDst);
              await host.startDirect(this.tmuxName, {
                wrap: guard.wrapArgv,
                file: instead ? process.execPath : config.codexBin,
                args: instead ?? ['exec', '--json', '--skip-git-repo-check', ...(rec.threadId ? ['resume', rec.threadId] : []), '-'],
                cwd: spec.cwd,
                env: sessionEnv,
                stdinFile: file('prompt.txt'),
                stdoutFile: file('turn.jsonl'),
                stderrFile: file('turn.err'),
                exitFile: file('turn.exit'),
                missingExitCode: EXIT_NO_CODEX,
                missingMessage: `Codex CLI not found: ${config.codexBin}`,
                onExit: () => {
                  // A refreshed copy goes back; never after a sign-out meanwhile (nolinks.ts syncFileBack).
                  try {
                    syncFileBack(authDst, authSrc);
                  } catch {}
                },
              });
            }
          } else {
            await host.startDirect(this.tmuxName, {
              wrap: guard.wrapArgv,
              file: config.codexBin,
              args: ['exec', '--json', '--skip-git-repo-check', ...(rec.threadId ? ['resume', rec.threadId] : []), '-'],
              cwd: spec.cwd,
              env: sessionEnv,
              stdinFile: file('prompt.txt'),
              stdoutFile: file('turn.jsonl'),
              stderrFile: file('turn.err'),
              exitFile: file('turn.exit'),
              missingExitCode: EXIT_NO_CODEX,
              missingMessage: `Codex CLI not found: ${config.codexBin}`,
            });
          }
        } else {
          const cmd = turnScript({ bin: config.codexBin, dir: this.dir, cwd: spec.cwd, authDir: config.codexAuthDir, threadId: rec.threadId ?? null, install: !config.codexBin.includes('/'), ownProvider: !!this.engine, ...(instead ? { instead: [process.execPath, ...instead] } : {}) });
          await newSession(this.tmuxName, spec.cwd, sessionEnv, guard.wrapCmd(cmd), file('env'));
        }
      }

      // WT3: every turn's events kept, with when each was seen (How it was done, the Transcript).
      const record = turnRecorder(path.join(this.dir, STEPS_FILE), sentAt, prompt);
      // NAT-AGY4: the engine and model first in the turn, for the console (kept again on a resume: the recorder skips it).
      record.line(consoleMetaLine({ engine: 'codex', ...(this.engine ? { label: this.consoleLabel() } : {}), model: spec.model || '', effort: spec.effort || '' }));
      const locked = this.engine ? null : codexLock(spec);
      const parser = new CodexParser(locked?.use === 'none' ? (item) => itemOk(locked, item) : undefined);
      const f = await followTurn({
        dir: this.dir,
        record,
        parser,
        alive: () => hasSession(this.tmuxName),
        cancelled: () => this.cancelled || !!parser.breach,
        deadline: sentAt + (opts.timeoutMs ?? 60 * 60_000),
        kill: () => killSession(this.tmuxName),
        onEvent: (e) => opts.onEvent?.(e as TranscriptEvent),
      });
      const p = f.parser;
      if (p.threadId && p.threadId !== rec.threadId) store.update(() => (rec.threadId = p.threadId));
      this.writeStatus(spec, p);
      if (parser.breach) {
        await killSession(this.tmuxName);
        store.update(() => (rec.threadId = null)); // what it saw there is not carried on
        return { ok: false, sent, text: '', reason: 'error', error: 'Stopped: Codex did something Kriya does not allow here.' };
      }
      const o = turnOutcome(f);
      // A usage limit is a turn that ended (the worker waits for the reset); its text carries what limits.ts reads.
      const reason: TurnResult['reason'] = o.ok ? 'done' : o.kind === 'signed-out' || o.kind === 'cancelled' || o.kind === 'exited' || o.kind === 'timeout' ? o.kind : 'error';
      return { ok: o.ok, sent: sent && o.reached, text: o.text, reason, ...(o.error ? { error: o.error } : {}) };
    } catch (e) {
      return { ok: false, sent, text: '', reason: 'error', error: (e as Error).message };
    } finally {
      fs.rmSync(file('prompt.txt'), { force: true });
      store.update(() => (rec.turn = null));
      this.busy = false;
      if (sent && !this.engine) engineUsage.ran('codex');
    }
  }

  private writeStatus(spec: SessionSpec, p: CodexParser) {
    const prev = this.status();
    const usage = p.usage ? { input_tokens: (prev?.usage?.input_tokens ?? 0) + p.usage.input_tokens, output_tokens: (prev?.usage?.output_tokens ?? 0) + p.usage.output_tokens } : prev?.usage;
    const model = spec.model || 'Codex default';
    // No context window, cost or plan limits: Codex doesn't report them (unknown, not zero).
    atomicWrite(path.join(this.dir, 'status.json'), JSON.stringify({ harness: 'codex', session_id: this.record.threadId ?? undefined, model: { id: model, display_name: model }, ...(usage ? { usage } : {}) }));
  }

  /** An open-source engine's name for the console (EN1), else Codex's. */
  private consoleLabel(): string {
    try {
      return this.engine ? runtime(this.engine).label : 'Codex';
    } catch {
      return 'Codex';
    }
  }

  async interrupt() {
    this.cancelled = true;
    await killSession(this.tmuxName);
  }

  /** Compaction: the next turn starts a new thread. */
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
