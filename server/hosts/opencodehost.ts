import type { CodexEvent, Followed } from '../codexproto.ts';

// OpenCode host workers on a machine joined with Kriya Host (EN1: engines are harness × model endpoint;
// https://github.com/anomalyco/opencode, MIT). The container side of OpenCode is server/opencodeproto.ts (feat/0411-
// en1-engines), which owns the pinned version; this is what the joined machine's turns need. Driven one turn at
// a time like Codex: `opencode run --format json [--session <id>]` with the prompt on stdin, its config from
// OPENCODE_CONFIG (written by Kriya for the worker: the model endpoint as provider "kriya", the MCP servers), the
// endpoint's key in KRIYA_ENGINE_KEY (env only). Its JSON events (1.19.6), one object per line, all with `sessionID`:
//   step_start · tool_use {part:{tool, callID, state:{status, input, output, error}}} · text {part:{text}}
//   · step_finish {part:{reason: "tool-calls" | "stop" | …, tokens:{input, output, reasoning, cache:{read, write}}}}
//   · error {error:{name, data:{message}}}
// A turn is over when the process exits (turn.exit); it is done when the last step_finish's reason is "stop" (or any
// reason but "tool-calls") and no error came.

// OpenCode 2 (npm @opencode/cli; V1 was opencode-ai, last 1.19.6): the same pin as Kriya One's own (opencodeproto.ts on
// feat/0411-en1-engines). Kriya Host runs `run --standalone --auto` for 2.x (host/engine.go) and reads either's events.
export const OPENCODE_VERSION = '2.4.5';
export const OPENCODE_NPM = '@opencode/cli';

export type Endpoint = { url: string; api: 'openai' | 'anthropic'; model: string; key?: string; context?: number; vision?: boolean };

export interface OpencodeConfig {
  endpoint: Endpoint;
  // Kriya's /hw/mcp as the machine reaches it; the bearer token comes from $HW_TOKEN (never written in the file).
  upaUrl: string;
  // Everything allowed but outside the folder (external_directory) unless the brief lifts that guard rail.
  open: boolean;
  temperature?: number;
  // gortex on that machine: its path (its MCP server with the read-only tool preset), or (0.4.14) the command Kriya
  // Host gives for it (`kriya-host gortex-mcp`, the proxy that answers "warming up / unavailable" at once).
  gortex?: { bin: string; tools: string } | { command: string[]; environment?: Record<string, string> } | null;
}

/** The worker's opencode.json (a JSON object; OpenCode substitutes {env:…} itself). */
export function opencodeConfig(c: OpencodeConfig): Record<string, unknown> {
  const e = c.endpoint;
  const base = e.url.replace(/\/+$/, '');
  const mcp: Record<string, unknown> = {
    upa: { type: 'remote', url: c.upaUrl, enabled: true, headers: { Authorization: 'Bearer {env:HW_TOKEN}' } },
  };
  const g = c.gortex;
  if (g && 'command' in g && g.command.length) mcp.gortex = { type: 'local', command: g.command, ...(g.environment && Object.keys(g.environment).length ? { environment: g.environment } : {}), enabled: true };
  else if (g && 'bin' in g && g.bin) mcp.gortex = { type: 'local', command: [g.bin, 'mcp', '--tools', g.tools], enabled: true };
  return {
    $schema: 'https://opencode.ai/config.json',
    autoupdate: false,
    share: 'disabled',
    provider: {
      kriya: {
        // OpenAI-compatible (/v1/chat/completions) or Anthropic Messages, as the endpoint speaks.
        npm: e.api === 'anthropic' ? '@ai-sdk/anthropic' : '@ai-sdk/openai-compatible',
        name: 'Kriya model endpoint',
        options: { baseURL: e.api === 'anthropic' && !/\/v1$/.test(base) ? `${base}/v1` : base, apiKey: '{env:KRIYA_ENGINE_KEY}' },
        models: { [e.model]: { name: e.model } },
      },
    },
    model: `kriya/${e.model}`,
    ...(c.temperature !== undefined ? { agent: { build: { temperature: c.temperature } } } : {}),
    permission: { edit: 'allow', bash: 'allow', webfetch: 'allow', ...(c.open ? {} : { external_directory: 'deny' }) },
    mcp,
  };
}

/** The worker's rules for OpenCode (AGENTS.md beside its config). */
export const agentsMd = (rules: string, protocol: string) => `# AGENTS.md: Kriya worker\n\n${rules}\n\n${protocol}\n`;

type Usage = { input_tokens: number; output_tokens: number };

const short = (s: unknown, n: number) => {
  const t = (typeof s === 'string' ? s : JSON.stringify(s ?? '')).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

function toolSummary(name: string, input: any): string {
  const a = input && typeof input === 'object' ? input : {};
  // OpenCode 2 calls MCP tools in code mode: one `execute` whose script calls tools.<server>.<tool>(…) (or
  // tools["<server>"].<tool>), or looks one up with search({query}).
  if (name === 'execute' && typeof a.code === 'string') {
    const calls = [...a.code.matchAll(/tools(?:\.([\w$]+)|\[\s*["']([\w-]+)["']\s*\])\.(\w+)\s*\(/g)].map((m) => `${m[1] ?? m[2]}.${m[3]}`);
    if (calls.includes('upa.finish')) return 'Finish';
    if (calls.length) return calls.join(', ');
    const q = a.code.match(/search\(\s*\{\s*query:\s*["'`]([^"'`]{1,60})/);
    if (q) return `find tool: ${q[1]}`;
  }
  if (/(^|_)progress$/.test(name)) return `Progress: ${short(a.text, 80)}`;
  if (/(^|_)finish$/.test(name)) return `Finish: ${short(a.status, 20)}`;
  if (/(^|_)ask_master$/.test(name)) return `Ask: ${short(a.question, 80)}`;
  if (typeof a.command === 'string') return `$ ${short(a.command, 100)}`;
  const file = a.filePath ?? a.path ?? a.file_path;
  if (typeof file === 'string') return `${name} ${short(file, 100)}`;
  return name;
}

/** Follows one turn's `opencode run --format json` events (followTurn's parser). */
export class OpencodeParser {
  threadId: string | null = null;
  lastText = '';
  error: string | null = null;
  usage: Usage | null = null;
  lastReason: string | null = null;
  completed = false;
  failed = false;
  private texts: string[] = [];
  private toolsSeen = new Set<string>();

  feed(line: string): CodexEvent[] {
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      return [];
    }
    const out: CodexEvent[] = [];
    if (typeof e?.sessionID === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(e.sessionID)) this.threadId = e.sessionID;
    const p = e?.part ?? {};
    switch (e?.type) {
      case 'step_start':
        this.texts = [];
        break;
      case 'text':
        if (typeof p.text === 'string' && p.text.trim()) {
          this.texts.push(p.text);
          this.lastText = this.texts.join('\n');
          out.push({ kind: 'text', text: p.text });
        }
        break;
      case 'tool_use': {
        const name = String(p.tool ?? 'tool');
        const id = String(p.callID ?? p.id ?? name);
        const st = p.state ?? {};
        const summary = toolSummary(name, st.input);
        if (!this.toolsSeen.has(id)) {
          this.toolsSeen.add(id);
          out.push({ kind: 'tool', id, name, summary });
        }
        if (st.status === 'completed' || st.status === 'error') out.push({ kind: 'tool_result', id, name, ok: st.status === 'completed', summary });
        break;
      }
      case 'step_finish': {
        this.lastReason = String(p.reason ?? '');
        const t = p.tokens ?? {};
        const u = { input_tokens: (Number(t.input) || 0) + (Number(t.cache?.read) || 0), output_tokens: (Number(t.output) || 0) + (Number(t.reasoning) || 0) };
        this.usage = this.usage ? { input_tokens: this.usage.input_tokens + u.input_tokens, output_tokens: this.usage.output_tokens + u.output_tokens } : u;
        if (this.lastReason !== 'tool-calls') this.completed = true;
        break;
      }
      case 'error': {
        const err = e.error ?? {};
        this.failed = true;
        this.error = short(err.data?.message ?? err.message ?? err.name ?? 'OpenCode reported an error', 500);
        break;
      }
    }
    return out;
  }
}

/** One line per event, for get_host_worker's screen. */
export function renderEvents(lines: string[]): string {
  const out: string[] = [];
  const p = new OpencodeParser();
  for (const l of lines) {
    for (const e of p.feed(l)) {
      if (e.kind === 'text') out.push(`● ${e.text}`);
      else if (e.kind === 'tool') out.push(`  ⎿ ${e.summary}`);
    }
  }
  if (p.threadId) out.push(`[opencode session ${p.threadId}]`);
  if (p.error) out.push(`✗ ${p.error}`);
  if (p.completed) out.push(`[turn done${p.usage ? `: ${p.usage.input_tokens} in / ${p.usage.output_tokens} out tokens` : ''}]`);
  return out.join('\n');
}

/**
 * What a followed turn means: ok with the turn's last text; the endpoint unreachable or the model refusing is said in
 * OpenCode's own words (its error event, else the end of its stderr).
 */
export function turnOutcome(f: Followed<OpencodeParser>, where = 'OpenCode'): { ok: boolean; reached: boolean; text: string; kind: 'done' | 'limit' | 'signed-out' | 'error' | Followed['reason']; error?: string } {
  const p = f.parser;
  if (f.reason !== 'done') return { ok: false, reached: true, text: p.lastText, kind: f.reason, error: f.reason === 'exited' ? 'opencode exited' : f.reason };
  if (f.code === 0 && p.completed && !p.failed) return { ok: true, reached: true, text: p.lastText.trim(), kind: 'done' };
  const err = p.error ?? (f.stderr.trim().split('\n').slice(-3).join(' ').slice(-500) || `${where} ended with exit code ${f.code ?? '?'} and no answer`);
  return { ok: false, reached: !!p.threadId, text: p.lastText, kind: 'error', error: `${where}: ${err}` };
}
