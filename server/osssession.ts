import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STEPS_FILE, turnRecorder } from './enginesteps.ts';
import type { SessionView } from './bus.ts';
import { followTurn, type Followed } from './codexproto.ts';
import { apiUrl, config, paths, readSecretsFile } from './config.ts';
import { harnessEnv, runtime } from './ossengines.ts';
import * as pi from './piproto.ts';
import * as qwen from './qwenproto.ts';
import { lockConfigDir } from './engineconf.ts';
import { killTree } from './killtree.ts';
import { userSecrets } from './safeenv.ts';
import type { SessionSpec, StatusFile, TurnResult } from './session.ts';
import { engineGuard, engineToolServers } from './engineguard.ts';
import { getSessionHost } from './sessionhost.ts';
import { portEnv } from './sessionports.ts';
import { atomicWrite, store, type SessionRecord } from './store.ts';
import { hasSession, killSession, newSession } from './tmux.ts';
import { slim } from './toolset.ts';
import type { TranscriptEvent } from './transcript.ts';

// A worker on Pi or Qwen Code (EN1, harness.ts, docs/HARNESSES.md), always on an open-source engine (ossengines.ts):
// as OpenCode's (opencode.ts), no TUI: each turn is one headless run in tmux, as the session user, writing its JSON
// events to turn.jsonl, which this follows; turn.exit marks the end. Its config (the endpoint, upa with the token from
// $UPA_TOKEN, the worker's tools — gortex's code-graph among them — and its rules) and all its state are in the state
// folder (Pi: --agent-dir <state>/pi; Qwen Code: QWEN_HOME=<state>/qwen): the user's own config is never read.

export type HeadlessHarness = 'pi' | 'qwen';
type Parser = pi.PiParser | qwen.QwenParser;

type Adapter = {
  label: string;
  bin: () => string;
  /** Writes the harness's files in the state folder; the argv of the turn and its env. */
  prepare: (dir: string, spec: SessionSpec | null, engine: string, threadId: string | null) => { args: string[]; env: Record<string, string>; model: string };
  script: (o: { bin: string; dir: string; cwd: string; args: string[] }) => string;
  parser: () => Parser;
  render: (lines: string[]) => string;
  outcome: (f: Followed<any>) => { ok: boolean; reached: boolean; text: string; kind: string; error?: string };
};

const upaOf = (spec: SessionSpec | null) => (spec ? { url: `${apiUrl()}/mcp`, tokenEnv: 'UPA_TOKEN' } : null);

export const ADAPTERS: Record<HeadlessHarness, Adapter> = {
  pi: {
    label: 'Pi',
    bin: () => config.piBin,
    prepare: (dir, spec, engine, threadId) => {
      const r = runtime(engine);
      const env = harnessEnv(engine, dir);
      const agentDir = env.PI_CODING_AGENT_DIR!;
      // JAIL2: sticky, so Pi (agent) can't replace the server's mcp.json and settings.json.
      lockConfigDir(agentDir);
      const files = pi.piFiles({ baseUrl: r.api === 'anthropic' ? r.anthropicUrl : r.openaiUrl, api: r.api, modelId: r.modelId, modelName: r.name, context: r.context, temperature: r.engine.temperature ?? null, upa: upaOf(spec), tools: engineToolServers('oss', spec?.mcpServers), toolset: spec?.toolset ?? null, vision: r.vision });
      // 0640 like Claude's mcp.json: a tool's environment may name this session's token (as ${UPA_TOKEN}, not the value).
      for (const [n, c] of Object.entries(files)) atomicWrite(path.join(agentDir, n), JSON.stringify(c, null, 2) + '\n', 0o640);
      const rules = spec?.appendSystemPrompt ? path.join(agentDir, 'KRIYA-RULES.md') : null;
      if (rules) atomicWrite(rules, spec!.appendSystemPrompt!);
      return { args: pi.runArgs({ agentDir, modelId: r.modelId, sessionId: threadId, reasoning: r.engine.reasoning ?? null, rules, toolset: spec?.toolset ?? null }), env, model: r.modelId };
    },
    script: pi.turnScript,
    parser: () => new pi.PiParser(),
    render: pi.renderEvents,
    outcome: pi.turnOutcome,
  },
  qwen: {
    label: 'Qwen Code',
    bin: () => config.qwenBin,
    prepare: (dir, spec, engine, threadId) => {
      const r = runtime(engine);
      const env = harnessEnv(engine, dir);
      const home = env.QWEN_HOME!;
      // JAIL2: sticky, so Qwen Code (agent) can't replace the server's settings.json (its mcpServers).
      lockConfigDir(home);
      atomicWrite(path.join(home, 'settings.json'), JSON.stringify(qwen.qwenSettings({ upa: upaOf(spec), tools: engineToolServers('oss', spec?.mcpServers), temperature: r.engine.temperature ?? null, toolset: spec?.toolset ?? null }), null, 2) + '\n', 0o640);
      // Its global context file: the worker's rules (none for a Test).
      atomicWrite(path.join(home, 'QWEN.md'), spec?.appendSystemPrompt ?? '');
      return { args: qwen.runArgs({ baseUrl: r.api === 'anthropic' ? r.anthropicUrl : r.openaiUrl, api: r.api, modelId: r.modelId, sessionId: threadId }), env, model: r.modelId };
    },
    script: qwen.turnScript,
    parser: () => new qwen.QwenParser(),
    render: qwen.renderEvents,
    outcome: qwen.turnOutcome,
  },
};

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export class HeadlessSession {
  readonly harness: HeadlessHarness;
  readonly name: string;
  readonly tmuxName: string;
  readonly dir: string;
  /** The open-source engine it runs on. */
  readonly engine: string;
  private busy = false;
  private cancelled = false;
  private a: Adapter;

  constructor(harness: HeadlessHarness, name: string, engine: string) {
    this.harness = harness;
    this.a = ADAPTERS[harness];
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
    const text = fs.existsSync(f) ? this.a.render(fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)) : '';
    const errFile = path.join(this.dir, 'turn.err');
    const err = fs.existsSync(errFile) ? fs.readFileSync(errFile, 'utf8').split('\n').filter((l) => l.trim() && !/^Warning: Node\.js/.test(l)).join('\n') : '';
    return [text, err && `[stderr]\n${err.split('\n').slice(-20).join('\n')}`].filter(Boolean).join('\n').split('\n').slice(-lines).join('\n');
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
        const w = this.a.prepare(this.dir, spec, this.engine, rec.threadId ?? null);
        model = w.model;
        if (await hasSession(this.tmuxName)) await killSession(this.tmuxName);
        for (const n of ['turn.exit', 'turn.jsonl', 'turn.err']) fs.rmSync(file(n), { force: true });
        atomicWrite(file('prompt.txt'), prompt, 0o640);
        fs.mkdirSync(spec.cwd, { recursive: true });
        const sessionEnv: Record<string, string> = {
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
          ...(this.harness === 'qwen' ? { OPENAI_API_KEY: w.env[pi.KEY_ENV] || 'none' } : {}),
        };
        // W2 (S3/S4): the engine and its commands in the native guard (fail closed when it is unusable).
        const guard = engineGuard({ engine: 'oss', name: this.name, cwd: spec.cwd, addDirs: spec.addDirs, stateDir: this.dir, engineDirs: [], bin: this.a.bin(), shellToken: slim(spec.toolset), userTools: spec.userTools, howTos: spec.howTos });
        Object.assign(sessionEnv, guard.env);
        sentAt = Date.now();
        store.update(() => (rec.turn = { sentAt, transcriptOffset: 0 }));
        store.flush();
        sent = true;
        const host = getSessionHost();
        if (host.kind === 'direct') {
          let sawQwenResult = false;
          let lingerTimer: NodeJS.Timeout | null = null;
          await host.startDirect(this.tmuxName, {
            wrap: guard.wrapArgv,
            file: this.a.bin(),
            args: w.args,
            cwd: spec.cwd,
            env: sessionEnv,
            stdinFile: file('prompt.txt'),
            stdoutFile: file('turn.jsonl'),
            stderrFile: file('turn.err'),
            exitFile: file('turn.exit'),
            missingExitCode: this.harness === 'pi' ? pi.EXIT_NO_PI : qwen.EXIT_NO_QWEN,
            missingMessage: `${this.a.label} is not installed here: Settings → Assistant → Engines → Open source → Download ${this.a.label}`,
            onStdoutLine: this.harness === 'qwen'
              ? (line, proc) => {
                  if (sawQwenResult || !line.includes('"type":"result"')) return;
                  sawQwenResult = true;
                  const delayMs = Math.max(0, Number(process.env.KRIYA_QWEN_LINGER_S ?? 5) * 1000);
                  lingerTimer = setTimeout(() => {
                    killTree(proc.pid, 'SIGTERM');
                  }, delayMs);
                  lingerTimer.unref?.();
                }
              : undefined,
            onExit: (code) => {
              if (lingerTimer) clearTimeout(lingerTimer);
              if (this.harness === 'qwen' && sawQwenResult && code !== 0) return 0;
              return code;
            },
          });
        } else {
          const cmd = this.a.script({ bin: this.a.bin(), dir: this.dir, cwd: spec.cwd, args: w.args });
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
        parser: this.a.parser(),
      });
      const p = f.parser;
      if (p.threadId && p.threadId !== rec.threadId) store.update(() => (rec.threadId = p.threadId));
      this.writeStatus(model, p);
      const o = this.a.outcome(f);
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

  private writeStatus(model: string, p: Parser) {
    const prev = this.status() as (StatusFile & { mcp_calls?: Record<string, number> }) | null;
    const usage = p.usage ? { input_tokens: (prev?.usage?.input_tokens ?? 0) + p.usage.input_tokens, output_tokens: (prev?.usage?.output_tokens ?? 0) + p.usage.output_tokens } : prev?.usage;
    const mcp: Record<string, number> = { ...(prev?.mcp_calls ?? {}) };
    for (const [k, v] of Object.entries(p.mcpCalls)) mcp[k] = (mcp[k] ?? 0) + v;
    atomicWrite(path.join(this.dir, 'status.json'), JSON.stringify({ harness: this.harness, session_id: this.record.threadId ?? undefined, model: { id: model, display_name: `${this.a.label} · ${model}` }, ...(usage ? { usage } : {}), ...(Object.keys(mcp).length ? { mcp_calls: mcp } : {}) }));
  }

  async interrupt() {
    this.cancelled = true;
    await killSession(this.tmuxName);
  }

  /** Compaction: the next turn starts a new session of the harness. */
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
