import type { CodexEvent, Followed } from './codexproto.ts';
import { ESSENTIALS, piToolNames, piToolsArg, slim, type Resolved } from './toolset.ts';

// Pi's side of the harness layer (EN1, docs/HARNESSES.md): the files a worker's Pi gets, the argv of one turn and the
// reading of its JSON events. Pi (earendil-works/pi, MIT; npm @earendil-works/pi-coding-agent) is not in the Kriya One
// image: Settings → Assistant → Engines → Open source → Download installs it from npm (sha512-checked by npm) at the
// version pinned here. Kriya runs it only headless, one `pi --mode json` per turn, on the model endpoint of an
// open-source engine (ossengines.ts), with its whole config in an agent dir of its own (--agent-dir): never the user's
// ~/.pi. Used by both sides: the container's workers (osssession.ts) and joined machines' (hosts/enginehost.ts).
// Checked against 1.8.0 (docs/cli.md, json.md, mcp.md, models-configuration.md of that release; real runs on
// Inkling-2-Mini, 4 Dec 2026):
//   pi --agent-dir <dir> --mode json --model kriya/<model> -na [--session-id <id>] [--thinking <level>]
//      [--append-system-prompt <rules file>]  with the prompt on stdin.
//   --mode json   one session header, then agent/turn/message/tool_execution events; exits when the prompt is done.
//   -na           ignore trust-gated project-local config (.pi/settings.json, .pi/mcp.json, extensions): unattended.
//   --session-id  continues (or creates) the session with that id for this folder: the next turn's thread.
//   <dir>/models.json  provider "kriya" (openai-completions or anthropic-messages), apiKey "$KRIYA_ENGINE_KEY".
//   <dir>/mcp.json     upa (HTTP, Authorization "Bearer ${UPA_TOKEN}") and the worker's tools (gortex's code-graph
//                      among them), each with exposure "direct": declared to the model as mcp__<server>__<tool>.
//   PI_OFFLINE=1  no pi.dev version check or model catalog fetch.
// NAT-SHELL1 (0.5.4/0.5.5, toolset.ts): a non-full toolset adds `--tools bash[,read],mcp__upa__progress,…` (an entry
// starting mcp__ filters MCP tools too: docs/cli.md#mcp-tools; Pi 1.8.0 has no built-in web search/fetch tool, so the
// `shell-web` preset gives bash + read when vision is on), `-ns` (no skills) and `-nc` (no AGENTS.md / CLAUDE.md); the
// files carry it as well (settings.json defaultTools; mcp.json only upa, exposure "hidden" with its essentials
// "direct" in toolExposure: docs/mcp.md#control-tool-exposure), which is all Kriya Host's Pi gets (its argv is Go's).
// The model's `input` is ["text","image"] when the service's probe says it sees images, else ["text"] (Pi's default).
// Pi asks no permission (docs/security.md: it doesn't ask before tool calls): the container / the machine's job user
// is the boundary, as for Codex and OpenCode. It exits 0 even when the model failed: an error is an assistant message
// with stopReason "error" (and auto_retry_end success false), which the parser reads.

/** The pinned release (bump per Kriya One release; engineinstall.ts installs exactly this). */
export const PI_VERSION = '1.8.0';
export const PI_NPM = '@earendil-works/pi-coding-agent';
export const PI_PACKAGE = `${PI_NPM}@${PI_VERSION}`;
/** Measured for 1.8.0 (4 Dec 2026): npm's tarballs for it and its dependencies, and the folder installed. */
export const PI_SIZE = { downloadMb: 27, installedMb: 173 }; // measured 4 Dec 2026, linux-arm64, npm 11.21 -g (129 tarballs)
/** turn.exit code the turn script writes when Pi is not installed. */
export const EXIT_NO_PI = 89;
export const PROVIDER = 'kriya';
export const KEY_ENV = 'KRIYA_ENGINE_KEY';
export const THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;

/** The environment of every `pi` Kriya starts. */
export const PI_ENV: Record<string, string> = { PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' };

export type McpSpec = Record<string, unknown>;
export interface PiConfig {
  /** The endpoint's base URL: …/v1 (OpenAI-compatible) or without /v1 (Anthropic). */
  baseUrl: string;
  api: 'openai' | 'anthropic';
  modelId: string;
  modelName?: string;
  context?: number;
  temperature?: number | null;
  /** upa's MCP URL and the env var with its bearer token (UPA_TOKEN in the container, HW_TOKEN on a machine). */
  upa?: { url: string; tokenEnv: string } | null;
  /** MCP servers: stdio {command, args, env} or http {url, headers}. */
  tools?: Record<string, McpSpec>;
  /** NAT-SHELL1: the worker's toolset (absent or full: Pi's defaults and every MCP server, as before). */
  toolset?: Resolved | null;
  /** The model sees images (the service's probe): Pi may hand it image files. */
  vision?: boolean;
}

/** Pi's ${VAR} for OpenCode-style {env:VAR} values (the worker's tool specs use either). */
const envRefs = (v: unknown): unknown => (typeof v === 'string' ? v.replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, '${$1}') : v);
const mapVals = (o: unknown) => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o as Record<string, unknown>).map(([k, v]) => [k, envRefs(v)])) : undefined);

/** The MCP servers in Pi's mcp.json shape (also Qwen Code's settings.json: the same `mcpServers` keys). */
export function mcpServers(c: Pick<PiConfig, 'upa' | 'tools'>, extra: (name: string) => Record<string, unknown> = () => ({})): Record<string, McpSpec> {
  const out: Record<string, McpSpec> = {};
  if (c.upa) out.upa = { url: c.upa.url, headers: { Authorization: `Bearer \${${c.upa.tokenEnv}}` }, ...extra('upa') };
  for (const [name, s] of Object.entries(c.tools ?? {})) {
    if (!/^[A-Za-z0-9_-]+$/.test(name) || name === 'upa') continue;
    if (s.type === 'http' || s.url) {
      const headers = mapVals(s.headers);
      out[name] = { url: String(s.url), ...(headers ? { headers } : {}), ...extra(name) };
    } else {
      const env = mapVals(s.env);
      out[name] = { command: String(s.command), args: Array.isArray(s.args) ? s.args.map(String) : [], ...(env ? { env } : {}), ...(typeof s.cwd === 'string' ? { cwd: s.cwd } : {}), ...extra(name) };
    }
  }
  return out;
}

/** The files of Pi's agent dir for one worker or test (the key is never in them: `$KRIYA_ENGINE_KEY`). */
export function piFiles(c: PiConfig): { 'models.json': Record<string, unknown>; 'mcp.json': Record<string, unknown>; 'settings.json': Record<string, unknown> } {
  const model: Record<string, unknown> = {
    id: c.modelId,
    name: c.modelName || c.modelId,
    reasoning: true,
    // NAT-PI1: the service's probed context (e.g. 1,048,576 for DeepSeek V4.1); 131072 only when it is unknown.
    contextWindow: c.context && c.context > 0 ? c.context : 131072,
    maxTokens: 32768,
    input: c.vision ? ['text', 'image'] : ['text'],
    ...(typeof c.temperature === 'number' ? { samplingParams: { temperature: c.temperature } } : {}),
  };
  return {
    'models.json': {
      providers: {
        [PROVIDER]: { name: 'Kriya model endpoint', baseUrl: c.baseUrl.replace(/\/+$/, ''), api: c.api === 'anthropic' ? 'anthropic-messages' : 'openai-completions', apiKey: `$${KEY_ENV}`, models: [model] },
      },
    },
    // "direct": the tools are declared to the model (not only reachable from codemode scripts), which small models use best.
    // A slim toolset: upa alone, its essentials direct and the rest hidden (not declared, not reachable from codemode).
    'mcp.json': { mcpServers: slim(c.toolset) ? mcpServers({ upa: c.upa }, () => ({ exposure: 'hidden', toolExposure: Object.fromEntries(ESSENTIALS.map((e) => [e, 'direct'])) })) : mcpServers(c, () => ({ exposure: 'direct' })) },
    'settings.json': { defaultProvider: PROVIDER, defaultModel: c.modelId, quietStartup: true, ...(slim(c.toolset) ? { defaultTools: piToolNames(c.toolset!) } : {}) },
  };
}

/** The argv after the binary for one turn (the prompt comes on stdin). */
export function runArgs(o: { agentDir: string; modelId: string; sessionId?: string | null; reasoning?: string | null; rules?: string | null; toolset?: Resolved | null }): string[] {
  const thinking = o.reasoning && (THINKING as readonly string[]).includes(o.reasoning) ? o.reasoning : null;
  const tools = o.toolset ? piToolsArg(o.toolset) : null;
  return ['--agent-dir', o.agentDir, '--mode', 'json', '--model', `${PROVIDER}/${o.modelId}`, '-na', ...(tools ? ['--tools', tools, '-ns', '-nc'] : []), ...(o.sessionId ? ['--session-id', o.sessionId] : []), ...(thinking ? ['--thinking', thinking] : []), ...(o.rules ? ['--append-system-prompt', o.rules] : [])];
}

const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The shell line of one turn, run in tmux in the worker's folder: the prompt file on stdin, events to turn.jsonl. */
export function turnScript(o: { bin: string; dir: string; cwd: string; args: string[] }): string {
  const d = sh(o.dir);
  const done = (code: string) => `echo ${code} > ${d}/turn.exit.tmp && mv -f ${d}/turn.exit.tmp ${d}/turn.exit`;
  return [
    `cd ${sh(o.cwd)} || { echo "can't open the folder" > ${d}/turn.err; ${done('2')}; exit; }`,
    `command -v ${sh(o.bin)} >/dev/null 2>&1 || { echo "Pi is not installed here: Settings → Assistant → Engines → Open source → Download Pi" > ${d}/turn.err; ${done(String(EXIT_NO_PI))}; exit; }`,
    `${sh(o.bin)} ${o.args.map(sh).join(' ')} < ${d}/prompt.txt > ${d}/turn.jsonl 2> ${d}/turn.err`,
    'rc=$?',
    done('$rc'),
  ].join('\n');
}

const short = (s: unknown, n: number) => {
  const t = (typeof s === 'string' ? s : JSON.stringify(s ?? '')).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** A Pi tool as the panels show it (Bash, Edit, … or mcp__<server>__<tool>). */
export function toolOf(tool: string, input: any): { name: string; summary: string } {
  const a = input && typeof input === 'object' ? input : {};
  switch (tool) {
    case 'bash':
    case 'powershell':
      return { name: 'Bash', summary: `$ ${short(a.command, 100)}` };
    case 'edit':
      return { name: 'Edit', summary: `Edit ${short(a.path ?? a.file_path ?? '', 100)}` };
    case 'write':
      return { name: 'Write', summary: `Write ${short(a.path ?? a.file_path ?? '', 100)}` };
    case 'read':
      return { name: 'Read', summary: `Read ${short(a.path ?? a.file_path ?? '', 100)}` };
    case 'grep':
    case 'find':
    case 'ls':
      return { name: tool === 'grep' ? 'Grep' : tool === 'find' ? 'Glob' : 'LS', summary: `${tool} ${short(a.pattern ?? a.path ?? '', 80)}` };
    case 'codemode':
      return { name: 'Execute', summary: short(a.code ?? a.script ?? '', 100) };
  }
  const m = tool.match(/^mcp__([A-Za-z0-9_-]+?)__(.+)$/);
  if (m) {
    const [, server, name] = m;
    if (server === 'upa' && name === 'progress') return { name: 'mcp__upa__progress', summary: `Progress: ${short(a.text, 80)}` };
    if (server === 'upa' && name === 'finish') return { name: 'mcp__upa__finish', summary: `Finish: ${short(a.status, 20)}` };
    if (server === 'upa' && name === 'ask_master') return { name: 'mcp__upa__ask_master', summary: `Ask: ${short(a.question, 80)}` };
    return { name: tool, summary: `${server}.${name}` };
  }
  return { name: tool, summary: tool };
}

/** The MCP server of a tool name (mcp__<server>__<tool>; Pi turns "-" into "_" in it: code-graph → code_graph). */
export const mcpServerOf = (name: string) => name.match(/^mcp__([A-Za-z0-9_-]+?)__/)?.[1]?.replace(/_/g, '-') ?? null;

type Usage = { input_tokens: number; output_tokens: number };

/** Follows one turn's `pi --mode json` events (one JSON object per line). */
export class PiParser {
  threadId: string | null = null;
  lastText = '';
  error: string | null = null;
  usage: Usage | null = null;
  /** Its MCP calls by server (gortex: code-graph), for the record. */
  mcpCalls: Record<string, number> = {};
  completed = false;
  failed = false;
  steps = 0;

  feed(line: string): CodexEvent[] {
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      return [];
    }
    const out: CodexEvent[] = [];
    switch (e?.type) {
      case 'session':
        if (typeof e.id === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(e.id)) this.threadId = e.id;
        break;
      case 'message_end': {
        const m = e.message ?? {};
        if (m.role !== 'assistant') break;
        this.steps++;
        const u = m.usage ?? {};
        this.usage = { input_tokens: (this.usage?.input_tokens ?? 0) + (Number(u.input) || 0) + (Number(u.cacheRead) || 0) + (Number(u.cacheWrite) || 0), output_tokens: (this.usage?.output_tokens ?? 0) + (Number(u.output) || 0) };
        const text = (Array.isArray(m.content) ? m.content : []).filter((c: any) => c?.type === 'text' && typeof c.text === 'string').map((c: any) => c.text).join('\n').trim();
        if (text) {
          this.lastText = text;
          out.push({ kind: 'text', text });
        }
        if (m.stopReason === 'error' || m.stopReason === 'aborted') {
          this.failed = true;
          this.error = short(m.errorMessage ?? `the model's answer ended with ${m.stopReason}`, 400);
        } else if (m.stopReason === 'stop' || m.stopReason === 'length') {
          this.completed = true;
          this.failed = false;
          this.error = null;
        }
        break;
      }
      case 'tool_execution_start': {
        const t = toolOf(String(e.toolName ?? ''), e.args);
        out.push({ kind: 'tool', id: String(e.toolCallId ?? ''), ...t });
        break;
      }
      case 'tool_execution_end': {
        const t = toolOf(String(e.toolName ?? ''), e.args);
        const server = mcpServerOf(String(e.toolName ?? ''));
        if (server) this.mcpCalls[server] = (this.mcpCalls[server] ?? 0) + 1;
        out.push({ kind: 'tool_result', id: String(e.toolCallId ?? ''), name: t.name, ok: !e.isError, summary: t.summary });
        break;
      }
      case 'auto_retry_end':
        if (e.success === false) {
          this.failed = true;
          this.completed = false;
          this.error = short(e.finalError ?? 'the model failed after retries', 400);
        }
        break;
      case 'agent_settled':
        if (e.aborted) this.failed = true;
        break;
    }
    return out;
  }
}

/** One line per event, for the Terminal view and get_worker(screen). */
export function renderEvents(lines: string[]): string {
  const out: string[] = [];
  const p = new PiParser();
  for (const l of lines) {
    for (const e of p.feed(l)) {
      if (e.kind === 'text') out.push(`● ${e.text}`);
      else if (e.kind === 'tool') out.push(`  ⎿ ${e.summary}`);
    }
  }
  if (p.threadId) out.push(`[pi session ${p.threadId}]`);
  if (p.error) out.push(`✗ ${p.error}`);
  if (p.completed) out.push(`[turn done${p.usage ? `: ${p.usage.input_tokens} in / ${p.usage.output_tokens} out tokens` : ''}${Object.keys(p.mcpCalls).length ? `; MCP calls: ${Object.entries(p.mcpCalls).map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}]`);
  return out.join('\n');
}

/** What a followed turn means: ok with its last message, or why not. */
export function turnOutcome(f: Followed<PiParser>): { ok: boolean; reached: boolean; text: string; kind: 'done' | 'error' | Followed['reason']; error?: string } {
  const p = f.parser;
  if (f.reason !== 'done') return { ok: false, reached: true, text: p.lastText, kind: f.reason, error: f.reason === 'exited' ? 'pi exited' : f.reason };
  if (f.code === EXIT_NO_PI) return { ok: false, reached: false, text: '', kind: 'error', error: f.stderr.trim().slice(-300) || 'Pi is not installed here' };
  if (f.code === 0 && !p.failed && (p.completed || p.lastText)) return { ok: true, reached: true, text: p.lastText.trim(), kind: 'done' };
  const said = p.error ?? (f.stderr.trim().split('\n').filter(Boolean).slice(-3).join(' ') || `exit ${f.code}`);
  return { ok: false, reached: true, text: p.lastText, kind: 'error', error: `Pi: ${short(said, 400)}` };
}
