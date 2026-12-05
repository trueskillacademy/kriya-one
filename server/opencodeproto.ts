import { type CodexEvent, type Followed } from './codexproto.ts';

// OpenCode's side of the harness layer (EN1, docs/HARNESSES.md): the opencode.json a worker's OpenCode gets, the shell
// line of one turn (`opencode run --format json`) and the reading of its JSON events. OpenCode (anomalyco/opencode, MIT)
// is not in the Kriya One image: Settings → Assistant → Engines → Open source → Download installs it from npm at the
// version pinned here (engineinstall.ts), into the home volume. Kriya runs it only headless, one `opencode run` per
// turn (`--session <id>` from the second), on the model endpoint of an open-source engine (ossengines.ts), with its
// state in the worker's own folder and none of the user's own OpenCode config, plugins or Claude Code files.
// OpenCode V2 (npm @opencode/cli; V1 was opencode-ai, last 1.19.6 of 17 Nov 2026). Checked against 2.4.4 (4 Dec
// 2026) and 2.4.5 (5 Dec 2026): `run --standalone` (a private server for the run, not V2's background service that would outlive the turn),
// `--auto` (no permission prompts; opencode.json allows all too), `--format json` (the same events as V1: step_start,
// tool_use, text, step_finish with tokens, error), `--session <id>` to continue, `--model provider/model#variant` (V1's
// `--variant` and `--pure` are gone). The model's temperature is a model option (`provider.<id>.models.<model>.options
// .temperature`), its reasoning effort a variant (`variants.<effort>.reasoningEffort`, sent as `reasoning_effort`); MCP
// servers are `mcp.<name>` {type: local, command: [...], environment} or {type: remote, url, headers}. V2 calls MCP
// tools in "code mode": one `execute` tool runs a script that calls `tools["<server>"].<tool>(…)` (V1: a
// `<server>_<tool>` tool each); both are read here.

/** The pinned release (bump per Kriya One release; engineinstall.ts installs exactly this). */
export const OPENCODE_VERSION = '2.4.5';
export const OPENCODE_NPM = '@opencode/cli';
export const OPENCODE_PACKAGE = `${OPENCODE_NPM}@${OPENCODE_VERSION}`;
/**
 * Measured for 2.4.4 (registry sizes, 4 Dec 2026): npm fetches every native package of @opencode/cli for this OS and
 * CPU whatever the libc (`--omit=optional` and `--libc` don't stop it): arm64 glibc 128.6 + musl 127.4 MB; x64 glibc,
 * musl, baseline and baseline-musl ≈ 130 MB each. Its postinstall hardlinks the one for this machine into bin/
 * (261 MB arm64, 267 MB x64); the others are removed after the install (engineinstall.ts).
 */
export const OPENCODE_SIZE = process.arch === 'x64' ? { downloadMb: 520, installedMb: 267 } : { downloadMb: 256, installedMb: 262 };
/** turn.exit code the turn script writes when OpenCode is not installed. */
export const EXIT_NO_OPENCODE = 88;
/** The provider id the engine's endpoint gets in opencode.json, and the env var with its key. */
export const PROVIDER = 'kriya';
export const KEY_ENV = 'KRIYA_ENGINE_KEY';
export const REASONING = ['low', 'medium', 'high', 'xhigh'] as const;

/** The environment of every `opencode` Kriya starts: no update checks, models.dev fetch, LSP downloads or plugins. */
export const OPENCODE_ENV: Record<string, string> = {
  OPENCODE_DISABLE_AUTOUPDATE: '1',
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
  OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
  // Not the user's ~/.claude (CLAUDE.md, skills): the worker's rules come from `instructions`.
  OPENCODE_DISABLE_CLAUDE_CODE: '1',
  OPENCODE_DISABLE_PROJECT_CONFIG: '1',
};

export interface OpenCodeConfig {
  /** The endpoint's base URL with /v1 (OpenAI-compatible) or without (Anthropic). */
  baseUrl: string;
  api: 'openai' | 'anthropic';
  modelId: string;
  modelName?: string;
  context?: number;
  temperature?: number | null;
  /** The worker rules file (AGENTS.md in its state folder). */
  instructions?: string;
  upaUrl?: string;
  /** MCP servers (tools.ts mcpServersFor): stdio {command, args, env} or http {url, headers}. */
  tools?: Record<string, Record<string, unknown>>;
}

/**
 * opencode.json for one worker or test (the key is never in it: `{env:KRIYA_ENGINE_KEY}`), in OpenCode 2's own keys
 * (0.4.12): `providers.<id>` {package: "aisdk:<npm>", settings, models.<id> {body, capabilities, variants: [{id,
 * settings}], limit}}, `model`/`agents.title.model` as {providerID, model}, `permissions` rules, `mcp.servers.<name>`
 * {…, disabled}, `update`. 2.4.4 and 2.4.5 read it exactly as they read the V1 keys Kriya wrote before (provider, npm,
 * options, small_model, permission, autoupdate, mcp.<name>.enabled), which they still migrate (`opencode debug config`).
 */
export function opencodeConfig(c: OpenCodeConfig): Record<string, unknown> {
  const ref = { providerID: PROVIDER, model: c.modelId };
  const model: Record<string, unknown> = {
    name: c.modelName || c.modelId,
    ...(typeof c.temperature === 'number' ? { body: { temperature: c.temperature } } : {}),
    capabilities: { tools: true },
    variants: REASONING.map((r) => ({ id: r, settings: { reasoningEffort: r } })),
    limit: { context: c.context && c.context > 0 ? c.context : 131072, output: 32768 },
  };
  const servers: Record<string, unknown> = {};
  if (c.upaUrl) servers.upa = { type: 'remote', url: c.upaUrl, headers: { Authorization: 'Bearer {env:UPA_TOKEN}' }, disabled: false };
  for (const [name, s] of Object.entries(c.tools ?? {})) {
    if (!/^[A-Za-z0-9_-]+$/.test(name) || name === 'upa') continue;
    if (s.type === 'http' || s.url) servers[name] = { type: 'remote', url: String(s.url), ...(s.headers && typeof s.headers === 'object' ? { headers: s.headers } : {}), disabled: false };
    else servers[name] = { type: 'local', command: [String(s.command), ...(Array.isArray(s.args) ? s.args.map(String) : [])], ...(s.env && typeof s.env === 'object' ? { environment: s.env } : {}), disabled: false };
  }
  return {
    $schema: 'https://opencode.ai/config.json',
    model: ref,
    update: 'disable',
    share: 'disabled',
    // A worker: nobody answers a permission prompt (the container is the sandbox, as for Codex).
    permissions: ['edit', 'shell', 'webfetch', 'external_directory'].map((action) => ({ action, resource: '*', effect: 'allow' })),
    // Session titles on the same model (V1's small_model).
    agents: { title: { model: ref } },
    ...(Object.keys(servers).length ? { mcp: { servers } } : {}),
    ...(c.instructions ? { instructions: [c.instructions] } : {}),
    providers: {
      [PROVIDER]: {
        name: c.modelName || c.modelId,
        package: `aisdk:${c.api === 'anthropic' ? '@ai-sdk/anthropic' : '@ai-sdk/openai-compatible'}`,
        settings: { apiKey: `{env:${KEY_ENV}}`, baseURL: c.baseUrl },
        models: { [c.modelId]: model },
      },
    },
  };
}

const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The argv after the binary for one turn: `run --standalone --auto --format json [--session id] --model kriya/<model>[#r]`. */
export function runArgs(o: { modelId: string; sessionId?: string | null; reasoning?: string | null }): string[] {
  const variant = o.reasoning && (REASONING as readonly string[]).includes(o.reasoning) ? `#${o.reasoning}` : '';
  return ['run', '--standalone', '--auto', '--format', 'json', ...(o.sessionId ? ['--session', o.sessionId] : []), '--model', `${PROVIDER}/${o.modelId}${variant}`];
}

/**
 * The shell line of one turn, run in tmux in the worker's folder with OPENCODE_CONFIG and the XDG folders set (the
 * env file): OpenCode must be installed (Download), it reads the prompt file as its message, writes its JSON events to
 * turn.jsonl, and the exit code goes last into turn.exit.
 */
export function turnScript(o: { bin: string; dir: string; cwd: string; modelId: string; sessionId: string | null; reasoning?: string | null }): string {
  const d = sh(o.dir);
  const done = (code: string) => `echo ${code} > ${d}/turn.exit.tmp && mv -f ${d}/turn.exit.tmp ${d}/turn.exit`;
  return [
    `cd ${sh(o.cwd)} || { echo "can't open the folder" > ${d}/turn.err; ${done('2')}; exit; }`,
    `command -v ${sh(o.bin)} >/dev/null 2>&1 || { echo "OpenCode is not installed here: Settings → Assistant → Engines → Open source → Download OpenCode" > ${d}/turn.err; ${done(String(EXIT_NO_OPENCODE))}; exit; }`,
    `${sh(o.bin)} ${runArgs(o).map(sh).join(' ')} -- "$(cat ${d}/prompt.txt)" < /dev/null > ${d}/turn.jsonl 2> ${d}/turn.err`,
    'rc=$?',
    done('$rc'),
  ].join('\n');
}

const short = (s: unknown, n: number) => {
  const t = (typeof s === 'string' ? s : JSON.stringify(s ?? '')).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** An OpenCode tool part as the panels show it (Bash, Edit, … or mcp__<server>__<tool>). */
function toolOf(tool: string, input: any): { name: string; summary: string } {
  switch (tool) {
    case 'bash':
    case 'shell':
      return { name: 'Bash', summary: `$ ${short(input?.command, 100)}` };
    case 'edit':
    case 'write':
    case 'patch':
      return { name: tool === 'write' ? 'Write' : 'Edit', summary: `${tool === 'write' ? 'Write' : 'Edit'} ${short(input?.filePath ?? input?.path ?? '', 100)}` };
    case 'read':
      return { name: 'Read', summary: `Read ${short(input?.filePath ?? '', 100)}` };
    case 'glob':
    case 'grep':
      return { name: tool === 'glob' ? 'Glob' : 'Grep', summary: `${tool} ${short(input?.pattern ?? '', 80)}` };
    case 'todowrite':
      return { name: 'TodoWrite', summary: 'Planning steps' };
    case 'webfetch':
      return { name: 'WebFetch', summary: `Fetch ${short(input?.url ?? '', 100)}` };
  }
  // V2's code mode: a script calling MCP tools.
  if (tool === 'execute') {
    const calls = codeCalls(input?.code);
    return { name: 'Execute', summary: calls.length ? calls.map(([s, t]) => `${s}.${t}`).join(', ') : short(input?.code, 100) };
  }
  // An MCP tool: <server>_<tool> (the server's name has no "_": Kriya's tool slugs use "-").
  const i = tool.indexOf('_');
  if (i > 0) {
    const server = tool.slice(0, i);
    const name = tool.slice(i + 1);
    if (server === 'upa' && name === 'progress') return { name: `mcp__upa__progress`, summary: `Progress: ${short(input?.text, 80)}` };
    if (server === 'upa' && name === 'finish') return { name: `mcp__upa__finish`, summary: `Finish: ${short(input?.status, 20)}` };
    return { name: `mcp__${server}__${name}`, summary: `${server}.${name}` };
  }
  return { name: tool, summary: tool };
}

/** The MCP calls in a V2 `execute` script: [server, tool] for each `tools["server"].tool(` (or tools.server.tool). */
export function codeCalls(code: unknown): [string, string][] {
  if (typeof code !== 'string') return [];
  const out: [string, string][] = [];
  for (const m of code.matchAll(/\btools\s*(?:\[\s*["'`]([^"'`]+)["'`]\s*\]|\.\s*([A-Za-z_$][\w$]*))\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*["'`]([^"'`]+)["'`]\s*\])\s*\(/g)) out.push([m[1] ?? m[2]!, m[3] ?? m[4]!]);
  return out;
}

/** Follows one turn's `opencode run --format json` events (one JSON object per line). */
export class OpenCodeParser {
  threadId: string | null = null;
  lastText = '';
  error: string | null = null;
  usage: { input_tokens: number; output_tokens: number } | null = null;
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
    if (typeof e?.sessionID === 'string' && !this.threadId) this.threadId = e.sessionID;
    const part = e?.part ?? {};
    switch (e?.type) {
      case 'text':
        if (typeof part.text === 'string' && part.text.trim()) {
          this.lastText = part.text;
          out.push({ kind: 'text', text: part.text });
        }
        break;
      case 'tool_use': {
        const t = toolOf(String(part.tool ?? ''), part.state?.input);
        if (t.name.startsWith('mcp__')) {
          const server = t.name.split('__')[1]!;
          this.mcpCalls[server] = (this.mcpCalls[server] ?? 0) + 1;
        }
        if (part.tool === 'execute' && (part.state?.status === 'completed' || part.state?.status === 'error')) for (const [server] of codeCalls(part.state?.input?.code)) this.mcpCalls[server] = (this.mcpCalls[server] ?? 0) + 1;
        const id = String(part.callID ?? part.id ?? '');
        out.push({ kind: 'tool', id, ...t });
        const st = part.state?.status;
        if (st === 'completed' || st === 'error') out.push({ kind: 'tool_result', id, name: t.name, ok: st === 'completed' && !(part.state?.metadata?.exit > 0), summary: t.summary });
        break;
      }
      case 'step_finish': {
        this.steps++;
        const tk = part.tokens ?? {};
        const input = (Number(tk.input) || 0) + (Number(tk.cache?.read) || 0) + (Number(tk.cache?.write) || 0);
        const output = (Number(tk.output) || 0) + (Number(tk.reasoning) || 0);
        this.usage = { input_tokens: (this.usage?.input_tokens ?? 0) + input, output_tokens: (this.usage?.output_tokens ?? 0) + output };
        if (part.reason === 'stop' || part.reason === 'end_turn' || part.reason === 'length') this.completed = true;
        break;
      }
      case 'error': {
        const er = e.error ?? {};
        this.failed = true;
        this.error = short(er.data?.message ?? er.message ?? er.name ?? e.message ?? 'OpenCode reported an error', 400);
        break;
      }
    }
    return out;
  }
}

/** One line per event, for the Terminal view and get_worker(screen). */
export function renderEvents(lines: string[]): string {
  const out: string[] = [];
  const p = new OpenCodeParser();
  for (const l of lines) {
    for (const e of p.feed(l)) {
      if (e.kind === 'text') out.push(`● ${e.text}`);
      else if (e.kind === 'tool') out.push(`  ⎿ ${e.summary}`);
    }
  }
  if (p.threadId) out.push(`[opencode session ${p.threadId}]`);
  if (p.error) out.push(`✗ ${p.error}`);
  if (p.completed) out.push(`[turn done${p.usage ? `: ${p.usage.input_tokens} in / ${p.usage.output_tokens} out tokens` : ''}${Object.keys(p.mcpCalls).length ? `; MCP calls: ${Object.entries(p.mcpCalls).map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}]`);
  return out.join('\n');
}

/** What a followed turn means: ok with its last message, or why not. */
export function turnOutcome(f: Followed<OpenCodeParser>): { ok: boolean; reached: boolean; text: string; kind: 'done' | 'error' | Followed['reason']; error?: string } {
  const p = f.parser;
  if (f.reason !== 'done') return { ok: false, reached: true, text: p.lastText, kind: f.reason, error: f.reason === 'exited' ? 'opencode exited' : f.reason };
  if (f.code === EXIT_NO_OPENCODE) return { ok: false, reached: false, text: '', kind: 'error', error: f.stderr.trim().slice(-300) || 'OpenCode is not installed here' };
  if (f.code === 0 && !p.failed && (p.completed || p.lastText)) return { ok: true, reached: true, text: p.lastText.trim(), kind: 'done' };
  const said = p.error ?? (f.stderr.trim().split('\n').filter(Boolean).slice(-3).join(' ') || `exit ${f.code}`);
  return { ok: false, reached: true, text: p.lastText, kind: 'error', error: `OpenCode: ${short(said, 400)}` };
}
