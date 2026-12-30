import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STEPS_FILE, turnRecorder } from './enginesteps.ts';
import type { SessionView } from './bus.ts';
import { followTurn } from './codexproto.ts';
import { apiUrl, config, paths, readSecretsFile } from './config.ts';
import { harnessEnv, runtime } from './ossengines.ts';
import { EXIT_NO_OPENCODE, opencodeConfig, OpenCodeParser, renderEvents, runArgs, turnOutcome, turnScript } from './opencodeproto.ts';
import { lockConfigDir } from './engineconf.ts';
import { userSecrets } from './safeenv.ts';
import type { SessionSpec, StatusFile, TurnResult } from './session.ts';
import { engineGuard, engineToolServers } from './engineguard.ts';
import { getSessionHost } from './sessionhost.ts';
import { portEnv } from './sessionports.ts';
import { atomicWrite, store, type SessionRecord } from './store.ts';
import { hasSession, killSession, newSession } from './tmux.ts';
import { slim } from './toolset.ts';
import type { TranscriptEvent } from './transcript.ts';

// A worker on OpenCode (EN1, harness.ts, docs/HARNESSES.md), always on an open-source engine (ossengines.ts): its model
// endpoint, model and settings. No TUI: each turn is one `opencode run --format json` (then `--session <id>`) in tmux,
// as the session user, writing its JSON events to turn.jsonl, which this follows; turn.exit marks the end. Its config
// (opencode.json: the endpoint, the upa MCP server with the token from $UPA_TOKEN, the worker's tools — gortex's
// code-graph among them — and AGENTS.md as its instructions) and all its state (XDG folders) are in the state folder:
// the user's own OpenCode, if any, is never read.

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export class OpenCodeSession {
  readonly harness = 'opencode' as const;
  readonly name: string;
  readonly tmuxName: string;
  readonly dir: string;
  /** The open-source engine it runs on. */
  readonly engine: string;
  private busy = false;
  private cancelled = false;

  constructor(name: string, engine: string) {
    this.name = name;
    this.engine = engine;
    this.tmuxName = `upa-${name}`;
    this.dir = paths.session(name);
    fs.mkdirSync(this.dir, { recursive: true });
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

  status(): StatusFile | null {
    return readJson<StatusFile>(path.join(this.dir, 'status.json'));
  }

  async view(): Promise<SessionView> {
    const st = this.status();
    const live = this.busy || (await hasSession(this.tmuxName));
    return { name: this.name, status: live ? 'working' : 'idle', activity: null, waitingFor: null, model: st?.model?.display_name ?? null, contextPct: null, costUsd: null, rateLimits: null };
  }

  /** The last turn's events as lines (there is no TUI to capture). */
  async screen(lines = 400) {
    const f = path.join(this.dir, 'turn.jsonl');
    const text = fs.existsSync(f) ? renderEvents(fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)) : '';
    const err = fs.existsSync(path.join(this.dir, 'turn.err')) ? fs.readFileSync(path.join(this.dir, 'turn.err'), 'utf8').trim() : '';
    return [text, err && `[stderr]\n${err.split('\n').slice(-20).join('\n')}`].filter(Boolean).join('\n').split('\n').slice(-lines).join('\n');
  }

  private writeConfig(spec: SessionSpec) {
    const r = runtime(this.engine);
    const env = harnessEnv(this.engine, this.dir);
    const rules = path.join(this.dir, 'opencode', 'AGENTS.md');
    for (const k of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) fs.mkdirSync(env[k]!, { recursive: true });
    // JAIL2: sticky, so OpenCode (agent) can't replace the server's opencode.json.
    lockConfigDir(path.dirname(env.OPENCODE_CONFIG!));
    atomicWrite(rules, spec.appendSystemPrompt ?? '');
    const c = opencodeConfig({ baseUrl: r.api === 'anthropic' ? `${r.anthropicUrl}/v1` : r.openaiUrl, api: r.api, modelId: r.modelId, modelName: r.name, context: r.context, temperature: r.engine.temperature ?? null, instructions: rules, upaUrl: `${apiUrl()}/mcp`, tools: engineToolServers('opencode', spec.mcpServers) });
    // 0640 like Claude's mcp.json: a tool's environment may carry this session's token.
    atomicWrite(env.OPENCODE_CONFIG!, JSON.stringify(c, null, 2) + '\n', 0o640);
    return { env, reasoning: r.engine.reasoning ?? null, model: r.modelId, key: r.key };
  }

  async runTurn(spec: SessionSpec, prompt: string | null, opts: { onEvent?: (e: TranscriptEvent) => void; timeoutMs?: number } = {}): Promise<TurnResult> {
    if (this.busy) return { ok: false, sent: false, text: '', reason: 'error', error: 'session busy' };
    this.busy = true;
    this.cancelled = false;
    const rec = this.record;
    const file = (n: string) => path.join(this.dir, n);
    let sent = false;
    let model = spec.model;
    try {
      let sentAt: number;
      if (prompt === null && rec.turn) {
        sentAt = rec.turn.sentAt;
        sent = true;
      } else {
        if (prompt === null) return { ok: false, sent, text: '', reason: 'error', error: 'no turn to resume' };
        const w = this.writeConfig(spec);
        model = w.model;
        if (await hasSession(this.tmuxName)) await killSession(this.tmuxName);
        for (const n of ['turn.exit', 'turn.jsonl', 'turn.err']) fs.rmSync(file(n), { force: true });
        atomicWrite(file('prompt.txt'), prompt, 0o640);
        fs.mkdirSync(spec.cwd, { recursive: true });
        const sessionEnv: Record<string, string> = {
          // The same environment as a Claude worker (safeenv.ts), plus OpenCode's own folders and the endpoint's key.
          ...userSecrets(readSecretsFile()),
          UPA_STATE: this.dir,
          UPA_SESSION: this.name,
          ...portEnv(this.name), // JAIL4: its own localhost ports (sessionports.ts)
          UPA_LABEL: spec.label,
          UPA_API: apiUrl(),
          UPA_TOKEN: this.token,
          UPA_HOME: paths.home,
          // SEC1: the engine's commands go through its shell, the command jail.
          ...w.env,
        };
        // W2 (S3/S4): the engine and its commands in the native guard (fail closed when it is unusable).
        const guard = engineGuard({ engine: 'opencode', name: this.name, cwd: spec.cwd, addDirs: spec.addDirs, stateDir: this.dir, engineDirs: [], bin: config.opencodeBin, shellToken: slim(spec.toolset), userTools: spec.userTools, howTos: spec.howTos });
        Object.assign(sessionEnv, guard.env);
        sentAt = Date.now();
        store.update(() => (rec.turn = { sentAt, transcriptOffset: 0 }));
        store.flush();
        sent = true;
        const host = getSessionHost();
        if (host.kind === 'direct') {
          await host.startDirect(this.tmuxName, {
            wrap: guard.wrapArgv,
            file: config.opencodeBin,
            args: [...runArgs({ modelId: w.model, sessionId: rec.threadId ?? null, reasoning: w.reasoning }), '--', prompt],
            cwd: spec.cwd,
            env: sessionEnv,
            stdoutFile: file('turn.jsonl'),
            stderrFile: file('turn.err'),
            exitFile: file('turn.exit'),
            missingExitCode: EXIT_NO_OPENCODE,
            missingMessage: 'OpenCode is not installed here: Settings → Assistant → Engines → Open source → Download OpenCode',
          });
        } else {
          const cmd = turnScript({ bin: config.opencodeBin, dir: this.dir, cwd: spec.cwd, modelId: w.model, sessionId: rec.threadId ?? null, reasoning: w.reasoning });
          await newSession(this.tmuxName, spec.cwd, sessionEnv, guard.wrapCmd(cmd), file('env'));
        }
      }

      // WT3: every turn's events kept, with when each was seen (How it was done, the Transcript).
      const record = turnRecorder(path.join(this.dir, STEPS_FILE), sentAt, prompt);
      const f = await followTurn({
        dir: this.dir,
        record,
        alive: () => hasSession(this.tmuxName),
        cancelled: () => this.cancelled,
        deadline: sentAt + (opts.timeoutMs ?? 60 * 60_000),
        kill: () => killSession(this.tmuxName),
        onEvent: (e) => opts.onEvent?.(e as TranscriptEvent),
        parser: new OpenCodeParser(),
      });
      const p = f.parser;
      if (p.threadId && p.threadId !== rec.threadId) store.update(() => (rec.threadId = p.threadId));
      this.writeStatus(model, p);
      const o = turnOutcome(f);
      const reason: TurnResult['reason'] = o.ok ? 'done' : o.kind === 'cancelled' || o.kind === 'exited' || o.kind === 'timeout' ? o.kind : 'error';
      return { ok: o.ok, sent: sent && o.reached, text: o.text, reason, ...(o.error ? { error: o.error } : {}) };
    } catch (e) {
      return { ok: false, sent, text: '', reason: 'error', error: (e as Error).message };
    } finally {
      fs.rmSync(file('prompt.txt'), { force: true });
      store.update(() => (rec.turn = null));
      this.busy = false;
    }
  }

  private writeStatus(model: string, p: OpenCodeParser) {
    const prev = this.status() as (StatusFile & { mcp_calls?: Record<string, number> }) | null;
    const usage = p.usage ? { input_tokens: (prev?.usage?.input_tokens ?? 0) + p.usage.input_tokens, output_tokens: (prev?.usage?.output_tokens ?? 0) + p.usage.output_tokens } : prev?.usage;
    const mcp: Record<string, number> = { ...(prev?.mcp_calls ?? {}) };
    for (const [k, v] of Object.entries(p.mcpCalls)) mcp[k] = (mcp[k] ?? 0) + v;
    // No context window, cost or plan limits: unknown, not zero.
    atomicWrite(path.join(this.dir, 'status.json'), JSON.stringify({ harness: 'opencode', session_id: this.record.threadId ?? undefined, model: { id: model, display_name: `OpenCode · ${model}` }, ...(usage ? { usage } : {}), ...(Object.keys(mcp).length ? { mcp_calls: mcp } : {}) }));
  }

  async interrupt() {
    this.cancelled = true;
    await killSession(this.tmuxName);
  }

  /** Compaction: the next turn starts a new OpenCode session. */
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
