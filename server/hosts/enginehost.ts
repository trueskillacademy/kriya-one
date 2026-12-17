import { AgyParser, agyEffortArg, promptLine, renderEvents as agyRender, turnOutcome as agyOutcome } from '../agyproto.ts';
import { followTurn, renderEvents as codexRender, turnOutcome as codexOutcome, type EventParser, type TurnRecord, type TurnSource } from '../codexproto.ts';
import { agyFiles } from './agyhost.ts';
import { PROTOCOL } from '../instructions.ts';
import { agentsMd, OpencodeParser, opencodeConfig, renderEvents as opencodeRender, turnOutcome as opencodeOutcome, type Endpoint } from './opencodehost.ts';
import { GORTEX_TOOLS } from '../onecodetools.ts';
import { codexFiles, RULES as CODEX_RULES, type CodexHostWorker, type HostTurn } from './codexhost.ts';
import * as pi from '../piproto.ts';
import * as qwen from '../qwenproto.ts';
import { piToolsArg, shellRulesLine, type Resolved } from '../toolset.ts';

// Codex and Antigravity host workers on a machine joined with Kriya Host (Kriya One 0.4.7, N10). The same turns as on
// the launchpad's own host (codexhost.ts, agyhost.ts): the same files (codexFiles / agyFiles, its MCP server being
// Kriya's address as that machine reaches it), the same prompt, the same reading of the events (codexproto.ts
// followTurn, turnOutcome). Only where it runs differs: the machine's kriya-host (host/engine.go) writes the files into
// the job's state folder, links its own sign-in in, and runs one turn in its job supervisor (`engine`); this follows it
// over the connection (`enginestate`: turn.jsonl from an offset, turn.exit, turn.err) and stops it with `jobkill`.
// hostworkers.ts drives it like the other host workers: the pump, the MCP verbs, the relays, the folder copies.

export type Engine = 'codex' | 'agy' | 'opencode' | 'pi' | 'qwen';

/** A worker on an engine; EN1: on a model endpoint (Codex, OpenCode) instead of the engine's own account. */
export type EngineWorker = CodexHostWorker & { endpoint?: Endpoint; toolset?: Resolved | null };

/** Codex on a model endpoint (EN1): config.toml's provider "kriya", its key from KRIYA_ENGINE_KEY (env only). */
export function codexEndpointToml(e: Endpoint): string {
  const q = (v: string) => JSON.stringify(v);
  // The Responses API (POST /v1/responses) always: Codex 0.166 refuses `wire_api = "chat"` ("no longer supported";
  // found by en1-engines). An endpoint that answers only Chat Completions can't run Codex: use OpenCode there.
  const wire = 'responses';
  return ['', `model_provider = "kriya"`, '', '[model_providers.kriya]', `name = "Kriya model endpoint"`, `base_url = ${q(e.url.replace(/\/+$/, ''))}`, `env_key = "KRIYA_ENGINE_KEY"`, `wire_api = ${q(wire)}`, ''].join('\n');
}

/** The files an engine turn writes on the machine (relative to the job's state folder there). */
/** gortex on the machine for a worker: its path (an older Kriya Host, the user's own gortex) or Kriya Host's proxy command. */
export type GortexMcp = string | { command: string; args: string[]; env?: Record<string, string> } | null;
const gortexCmd = (g: GortexMcp) => (!g ? null : typeof g === 'string' ? { command: g, args: ['mcp', '--tools', GORTEX_TOOLS], env: {} as Record<string, string> } : { command: g.command, args: g.args, env: g.env ?? {} });

export function engineFiles(engine: Engine, w: EngineWorker, reportUrl: string, gortex: GortexMcp = null): { name: string; content: string }[] {
  const gx = gortexCmd(gortex);
  if (engine === 'agy') return agyFiles(w, reportUrl).map((f) => ({ name: `agy/.gemini/${f.name}`, content: f.content }));
  if (engine === 'opencode') {
    if (!w.endpoint) throw new Error('OpenCode runs on a model endpoint: the worker has none');
    const open = w.allow.includes('delete-outside-folder');
    const cfg = opencodeConfig({ endpoint: w.endpoint, upaUrl: reportUrl, open, gortex: gx ? (typeof gortex === 'string' ? { bin: gortex, tools: GORTEX_TOOLS } : { command: [gx.command, ...gx.args], environment: gx.env }) : null });
    const tsLine = shellRulesLine(w.toolset);
    const baseRules = CODEX_RULES.replace('a Codex session', 'an OpenCode session');
    return [
      { name: 'opencode/opencode.json', content: JSON.stringify(cfg, null, 2) },
      { name: 'opencode/AGENTS.md', content: agentsMd(tsLine ? `${baseRules}\n\n${tsLine}` : baseRules, PROTOCOL) },
    ];
  }
  // Pi and Qwen Code (EN1, piproto.ts / qwenproto.ts): the same config as in Kriya One, with upa at Kriya's address as
  // the machine reaches it (its token from $HW_TOKEN) and gortex there as the code-graph MCP server.
  if (engine === 'pi' || engine === 'qwen') {
    const e = w.endpoint;
    if (!e) throw new Error(`${NAME[engine]} runs on a model endpoint: the worker has none`);
    const tools: Record<string, Record<string, unknown>> = gx ? { 'code-graph': { command: gx.command, args: gx.args, ...(Object.keys(gx.env).length ? { env: gx.env } : {}) } } : {};
    const upa = { url: reportUrl, tokenEnv: 'HW_TOKEN' };
    const tsLine = shellRulesLine(w.toolset);
    const baseRules = CODEX_RULES.replace('a Codex session', `a ${NAME[engine]} session`);
    const rules = agentsMd(tsLine ? `${baseRules}\n\n${tsLine}` : baseRules, PROTOCOL);
    if (engine === 'qwen') return [{ name: 'qwen/settings.json', content: JSON.stringify(qwen.qwenSettings({ upa, tools, toolset: w.toolset ?? null }), null, 2) }, { name: 'qwen/QWEN.md', content: rules }];
    const base = e.api === 'anthropic' ? e.url.replace(/\/v1\/?$/, '') : e.url;
    const f = pi.piFiles({ baseUrl: base, api: e.api, modelId: e.model, context: e.context, vision: e.vision === true, upa, tools, toolset: w.toolset ?? null });
    return [...Object.entries(f).map(([n, c]) => ({ name: `pi/${n}`, content: JSON.stringify(c, null, 2) })), { name: 'pi/AGENTS.md', content: rules }];
  }
  // Codex: a model endpoint puts the model_providers entry first (top-level keys before the tables).
  return codexFiles({ ...w, extraDirs: [], ...(w.endpoint ? { model: w.endpoint.model } : {}) }, reportUrl).map((f) => {
    if (f.name === 'config.toml' && w.endpoint) {
      const [head, ...rest] = f.content.split('\n\n');
      return { name: `codex/${f.name}`, content: `${head}${codexEndpointToml(w.endpoint)}\n${rest.join('\n\n')}` };
    }
    return { name: `codex/${f.name}`, content: f.content };
  });
}

export interface JoinedEngineIO {
  id: string; // the machine
  label: string; // its name, for messages
  folder: string; // the job folder there
  reportUrl: string; // Kriya's /hw/mcp as the machine reaches it
  gortex?: GortexMcp; // gortex on the machine (its path, or Kriya Host's proxy command), or none
  call: <T = any>(op: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<T>;
  stopped: () => boolean;
  save: (fn: () => void) => void;
  // The turn's usage, for the worker's view (status.json on the launchpad's host).
  status: (s: Record<string, unknown>) => void;
  timeoutMs: number;
  pollMs?: number;
  /** WT3: keeps the turn's events here, as they come from the machine (enginesteps.ts turnRecorder). */
  record?: (sentAt: number, prompt: string | null) => TurnRecord;
}

const NAME: Record<Engine, string> = { codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode', pi: 'Pi', qwen: 'Qwen Code' };

/** The sign-in hint for an engine that stopped being signed in on that machine. */
export const notSignedInOn = (e: Engine, label: string) =>
  e === 'codex' ? `Codex is not signed in on ${label}: its owner runs \`codex login\` there, then message_host_worker continues it` : `Antigravity is not signed in on ${label}: its owner runs \`agy\` there and signs in, then message_host_worker continues it`;

type State = { exists: boolean; running: boolean; size: number; offset: number; chunk: string; exit: string | null; stderr: string };

/** One turn on the machine; `prompt === null` follows the turn in flight again after a restart of Kriya. */
export async function runJoinedEngineTurn(engine: Engine, w: EngineWorker, prompt: string | null, io: JoinedEngineIO): Promise<HostTurn> {
  let sent = false;
  let running = true;
  try {
    let sentAt: number;
    if (prompt === null && w.turn) {
      sentAt = w.turn.sentAt;
      sent = true;
    } else {
      if (prompt === null) return { ok: false, sent, text: '', reason: 'error', error: 'no turn to resume' };
      const files = engineFiles(engine, w, io.reportUrl, io.gortex ?? null);
      const open = w.allow.includes('delete-outside-folder');
      sentAt = Date.now();
      io.save(() => (w.turn = { sentAt }));
      try {
        await io.call(
          'engine',
          {
            job: w.id,
            engine,
            folder: io.folder,
            prompt: engine === 'agy' ? promptLine(prompt) : prompt,
            threadId: w.threadId ?? '',
            // Codex reads its model and effort from config.toml; agy takes them as flags.
            ...(engine === 'agy' ? { model: w.model || '', effort: agyEffortArg(w.model, w.effort) ?? '', sandbox: !open } : {}),
            token: w.token,
            // EN1: the model endpoint (its key goes in the turn's env there, never in a file).
            ...(w.endpoint && engine !== 'agy' ? { endpoint: { url: w.endpoint.url, api: w.endpoint.api, model: w.endpoint.model, key: w.endpoint.key ?? '' } } : {}),
            // NAT-SHELL1: Pi's `--tools` allow-list on the joined machine (older kriya-host falls back to settings.json defaultTools + mcp.json toolExposure).
            ...(engine === 'pi' && w.toolset && piToolsArg(w.toolset) ? { tools: piToolsArg(w.toolset) } : {}),
            files,
          },
          60_000,
        );
      } catch (e) {
        // Not installed or not signed in there, the folder refused, the machine offline: never reached the engine.
        // The machine's own words ("<id>: why"), said as on that machine.
        const said = (e as Error).message;
        const why = said.startsWith(`${io.id}: `) ? said.slice(io.id.length + 2) : said;
        return { ok: false, sent: false, text: '', reason: 'error', error: why.includes(NAME[engine]) ? `${io.label}: ${why}` : `${NAME[engine]} on ${io.label}: ${why}` };
      }
      sent = true;
    }
    const source: TurnSource = async (offset) => {
      const st = await io.call<State>('enginestate', { job: w.id, offset }).catch(() => null);
      if (!st) return null;
      running = st.running;
      return { chunk: Buffer.from(st.chunk ?? '', 'base64'), offset: st.offset ?? 0, exit: st.exit ?? null, stderr: st.stderr ?? '' };
    };
    const f = await followTurn<EventParser & { threadId: string | null; usage: { input_tokens: number; output_tokens: number } | null }>({
      dir: '',
      source,
      // Offline (the last look failed): unknown, so still alive; it is over only when the machine says so.
      alive: async () => running,
      cancelled: io.stopped,
      deadline: sentAt + io.timeoutMs,
      kill: () => io.call('jobkill', { job: w.id }).catch(() => null),
      pollMs: io.pollMs ?? 1500,
      record: io.record?.(sentAt, prompt),
      ...(engine === 'agy' ? { parser: new AgyParser() } : engine === 'opencode' ? { parser: new OpencodeParser() } : engine === 'pi' ? { parser: new pi.PiParser() } : engine === 'qwen' ? { parser: new qwen.QwenParser() } : {}),
    });
    if (f.parser.threadId && f.parser.threadId !== w.threadId) io.save(() => (w.threadId = f.parser.threadId));
    const usage = f.parser.usage;
    const model = w.endpoint?.model || w.model || `${NAME[engine]} default`;
    const mcp = (f.parser as { mcpCalls?: Record<string, number> }).mcpCalls;
    io.status({ harness: engine, session_id: w.threadId ?? undefined, model: { id: model, display_name: model }, ...(usage ? { usage } : {}), ...(mcp && Object.keys(mcp).length ? { mcp_calls: mcp } : {}) });
    if (io.stopped()) return { ok: false, sent, text: '', reason: 'stopped' };
    const o = engine === 'pi' ? pi.turnOutcome(f as unknown as Parameters<typeof pi.turnOutcome>[0]) : engine === 'qwen' ? qwen.turnOutcome(f as unknown as Parameters<typeof qwen.turnOutcome>[0]) : engine === 'agy' ? agyOutcome(f as unknown as Parameters<typeof agyOutcome>[0], notSignedInOn(engine, io.label)) : engine === 'opencode' ? opencodeOutcome(f as unknown as Parameters<typeof opencodeOutcome>[0], `OpenCode on ${io.label}`) : codexOutcome(f as unknown as Parameters<typeof codexOutcome>[0], notSignedInOn(engine, io.label));
    const reason: HostTurn['reason'] = o.ok ? 'done' : o.kind === 'exited' || o.kind === 'timeout' ? o.kind : o.kind === 'cancelled' ? 'stopped' : 'error';
    return { ok: o.ok, sent: sent && o.reached, text: o.text, reason, ...(o.error ? { error: o.error } : {}) };
  } catch (e) {
    return { ok: false, sent, text: '', reason: 'error', error: (e as Error).message };
  }
}

/** The last turn's events as lines (get_host_worker screen), read from the machine. */
export async function joinedEngineScreen(engine: Engine, job: string, call: JoinedEngineIO['call'], lines = 60) {
  const st = await call<State>('enginestate', { job, tail: 256 * 1024 }).catch((e: Error) => ({ chunk: '', stderr: `(${e.message})` }) as Partial<State>);
  const text = Buffer.from(st.chunk ?? '', 'base64').toString('utf8');
  // A tail starts mid-line: the first (partial) line is dropped unless it is the file's start.
  const all = text.split('\n');
  const events = ((st.offset ?? 0) > 0 ? all.slice(1) : all).filter(Boolean);
  const err = String(st.stderr ?? '').trim();
  const render = engine === 'agy' ? agyRender : engine === 'opencode' ? opencodeRender : engine === 'pi' ? pi.renderEvents : engine === 'qwen' ? qwen.renderEvents : codexRender;
  return [render(events), err && `[stderr]\n${err.split('\n').slice(-20).join('\n')}`].filter(Boolean).join('\n').split('\n').slice(-lines).join('\n');
}
