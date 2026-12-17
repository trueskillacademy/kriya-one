import type { CodexEvent, Followed } from './codexproto.ts';
import { KEY_ENV, mcpServers, type McpSpec } from './piproto.ts';
import { ESSENTIALS, qwenToolNames, slim, type Resolved } from './toolset.ts';

// Qwen Code's side of the harness layer (EN1, docs/HARNESSES.md): its settings, the argv of one turn and the reading
// of its stream-json events. Qwen Code (QwenLM/qwen-code, Apache-2.0; npm @qwen-code/qwen-code, LICENSE in the
// package) is not in the Kriya One image: Settings → Assistant → Engines → Open source → Download installs it from npm
// (sha512-checked by npm, `--omit=optional`: its Bun, sharp, node-pty and clipboard packages are for the TUI) at the
// version pinned here. Kriya runs it only headless, one non-interactive run per turn, on the model endpoint of an
// open-source engine, with its config home of its own (QWEN_HOME): never the user's ~/.qwen. Both sides use this
// module: the container's workers (osssession.ts) and joined machines' (hosts/enginehost.ts).
// Checked against 0.29.4 (`qwen --help`, real runs on Inkling-2-Mini, 4 Dec 2026):
//   qwen --auth-type openai --openai-base-url <…/v1> -m <model> -o stream-json --approval-mode yolo
//        [--resume <session id>]  with the prompt on stdin (a positional prompt is one-shot; stdin alone is too).
//   -o stream-json      system init {session_id, mcp_servers} · assistant {message.content: thinking / text /
//                       tool_use} · user {tool_result} · result {subtype, is_error, result, usage, error}: Claude
//                       Code's shapes. Exit 1 on an API error.
//   --approval-mode yolo  no permission prompts (a worker: nobody answers them); the container / the machine's job
//                       user is the boundary, as for Codex and OpenCode.
//   QWEN_HOME/settings.json  mcpServers (upa over HTTP with "Bearer ${UPA_TOKEN}", the worker's tools: gortex's
//                       code-graph among them; trust + alwaysLoadTools so they are declared, not behind tool_search),
//                       usage statistics off. ${VAR} in it is expanded (not in --mcp-config files: so not that).
//   QWEN_HOME/QWEN.md   the worker's rules (its global context file; --append-system-prompt takes text, not a file).
//   OPENAI_API_KEY      the endpoint's key, from KRIYA_ENGINE_KEY (env only).
//   NAT-SHELL1 (toolset.ts): a non-full toolset is `tools.core` in settings.json (the core-tool allow-list, which
//                       `argv.coreTools || settings.tools.core` reads; `shell-web` allows `run_shell_command`,
//                       `read_file` with vision, `web_search`, `web_fetch`; MCP tools aren't core tools) and only upa
//                       in mcpServers with `includeTools` = its essentials. Settings only, so Kriya Host's Qwen gets it too.

/** The pinned release (bump per Kriya One release; engineinstall.ts installs exactly this). */
export const QWEN_VERSION = '0.29.4';
export const QWEN_NPM = '@qwen-code/qwen-code';
export const QWEN_PACKAGE = `${QWEN_NPM}@${QWEN_VERSION}`;
/** Measured for 0.29.4 (4 Dec 2026), installed with --omit=optional: one bundled package, no dependencies. */
/** The optional native packages removed after Kriya One's global npm install (engineinstall.ts). kriya-host's npm install is
 *  local (--prefix), where --omit=optional is honoured, so it needs no prune. */
export const QWEN_PRUNE = ['@oven', '@img', 'sharp', '@teddyzhu', '@lydell', '@qwen-code/audio-capture'];
export const QWEN_SIZE = { downloadMb: 106, installedMb: 164 }; // measured 4 Dec 2026, linux-arm64, npm 11.21 -g (Bun's tarball is fetched, then pruned)
/** turn.exit code the turn script writes when Qwen Code is not installed. */
export const EXIT_NO_QWEN = 90;

/** The environment of every `qwen` Kriya starts (the key: OPENAI_API_KEY="$KRIYA_ENGINE_KEY", set by the caller). */
export const QWEN_ENV: Record<string, string> = {
  QWEN_CODE_SUPPRESS_YOLO_WARNING: '1',
  QWEN_USAGE_STATISTICS_ENABLED: 'false',
  NO_UPDATE_NOTIFIER: '1',
};

export interface QwenConfig {
  upa?: { url: string; tokenEnv: string } | null;
  tools?: Record<string, McpSpec>;
  temperature?: number | null;
  /** NAT-SHELL1: the worker's toolset (absent or full: every core tool and MCP server, as before). */
  toolset?: Resolved | null;
}

/** QWEN_HOME/settings.json for one worker or test (no key in it). */
export function qwenSettings(c: QwenConfig): Record<string, unknown> {
  return {
    usageStatistics: { enabled: false },
    telemetry: { enabled: false },
    general: { disableAutoUpdate: true, disableUpdateNag: true, checkpointing: { enabled: false } },
    ...(typeof c.temperature === 'number' ? { model: { generationConfig: { samplingParams: { temperature: c.temperature } } } } : {}),
    // An HTTP server is `httpUrl` here (Streamable HTTP, as Kriya's /mcp and Kriya Host's /hw/mcp speak): Qwen Code takes
    // `url` for SSE (its MCP client, from Gemini CLI), and upa would not connect.
    ...(slim(c.toolset) ? { tools: { core: qwenToolNames(c.toolset!) } } : {}),
    mcpServers: Object.fromEntries(Object.entries(slim(c.toolset) ? mcpServers({ upa: c.upa }, () => ({ trust: true, alwaysLoadTools: true, includeTools: [...ESSENTIALS] })) : mcpServers(c, () => ({ trust: true, alwaysLoadTools: true }))).map(([k, v]) => {
      const { url, ...rest } = v as Record<string, unknown>;
      return [k, typeof url === 'string' ? { httpUrl: url, ...rest } : v];
    })),
  };
}

/** The argv after the binary for one turn (the prompt on stdin). Anthropic-only endpoints: --auth-type anthropic. */
export function runArgs(o: { baseUrl: string; api?: 'openai' | 'anthropic'; modelId: string; sessionId?: string | null }): string[] {
  const anthropic = o.api === 'anthropic';
  return ['--auth-type', anthropic ? 'anthropic' : 'openai', ...(anthropic ? [] : ['--openai-base-url', o.baseUrl.replace(/\/+$/, '')]), '-m', o.modelId, '-o', 'stream-json', '--approval-mode', 'yolo', ...(o.sessionId ? ['--resume', o.sessionId] : [])];
}

/** The key and (Anthropic) base URL as env: never in a file or on the command line. */
export function keyEnv(o: { api?: 'openai' | 'anthropic'; baseUrl: string; key: string }): Record<string, string> {
  return o.api === 'anthropic' ? { ANTHROPIC_API_KEY: o.key || 'none', ANTHROPIC_BASE_URL: o.baseUrl.replace(/\/+$/, '') } : { OPENAI_API_KEY: o.key || 'none' };
}
export { KEY_ENV };

const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The shell line of one turn, run in tmux in the worker's folder: the prompt file on stdin, events to turn.jsonl. */
export function turnScript(o: { bin: string; dir: string; cwd: string; args: string[] }): string {
  const d = sh(o.dir);
  const done = (code: string) => `echo ${code} > ${d}/turn.exit.tmp && mv -f ${d}/turn.exit.tmp ${d}/turn.exit`;
  return [
    `cd ${sh(o.cwd)} || { echo "can't open the folder" > ${d}/turn.err; ${done('2')}; exit; }`,
    `command -v ${sh(o.bin)} >/dev/null 2>&1 || { echo "Qwen Code is not installed here: Settings → Assistant → Engines → Open source → Download Qwen Code" > ${d}/turn.err; ${done(String(EXIT_NO_QWEN))}; exit; }`,
    `OPENAI_API_KEY="\${${KEY_ENV}:-none}" ${sh(o.bin)} ${o.args.map(sh).join(' ')} < ${d}/prompt.txt > ${d}/turn.jsonl 2> ${d}/turn.err &`,
    'pid=$!',
    // Qwen Code 0.29.4 can stay up ~45 s after its result line while its HTTP MCP client closes (upa): the turn ends a
    // few seconds after that line (TERM, then KILL), and counts as its result says.
    `( until grep -q '"type":"result"' ${d}/turn.jsonl 2>/dev/null; do kill -0 $pid 2>/dev/null || exit 0; sleep 1; done; sleep "\${KRIYA_QWEN_LINGER_S:-5}"; kill $pid 2>/dev/null; sleep 5; kill -9 $pid 2>/dev/null ) &`,
    'watch=$!',
    'wait $pid; rc=$?',
    'kill $watch 2>/dev/null',
    `[ $rc -ge 128 ] && grep -q '"type":"result"' ${d}/turn.jsonl && rc=0`,
    done('$rc'),
  ].join('\n');
}

const short = (s: unknown, n: number) => {
  const t = (typeof s === 'string' ? s : JSON.stringify(s ?? '')).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** A Qwen Code tool as the panels show it. A deferred MCP tool is called through `tool_call` {name, arguments}. */
export function toolOf(tool: string, input: any): { name: string; summary: string } {
  const a = input && typeof input === 'object' ? input : {};
  switch (tool) {
    case 'run_shell_command':
      return { name: 'Bash', summary: `$ ${short(a.command, 100)}` };
    case 'edit':
    case 'replace':
      return { name: 'Edit', summary: `Edit ${short(a.file_path ?? a.path ?? '', 100)}` };
    case 'write_file':
      return { name: 'Write', summary: `Write ${short(a.file_path ?? a.path ?? '', 100)}` };
    case 'read_file':
    case 'read_many_files':
      return { name: 'Read', summary: `Read ${short(a.file_path ?? a.path ?? a.paths ?? '', 100)}` };
    case 'glob':
    case 'grep_search':
    case 'list_directory':
      return { name: tool === 'glob' ? 'Glob' : tool === 'grep_search' ? 'Grep' : 'LS', summary: `${tool} ${short(a.pattern ?? a.path ?? '', 80)}` };
    case 'todo_write':
      return { name: 'TodoWrite', summary: 'Planning steps' };
    case 'web_fetch':
      return { name: 'WebFetch', summary: `Fetch ${short(a.url ?? '', 100)}` };
    case 'web_search':
      return { name: 'WebSearch', summary: `Search ${short(a.query ?? '', 100)}` };
    case 'tool_search':
      return { name: 'ToolSearch', summary: `find tool: ${short(a.query, 60)}` };
    case 'tool_call':
      if (typeof a.name === 'string') {
        let args: unknown = a.arguments;
        try {
          if (typeof args === 'string') args = JSON.parse(args);
        } catch {}
        return toolOf(a.name, args);
      }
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

type Usage = { input_tokens: number; output_tokens: number };

/** Follows one turn's `qwen -o stream-json` events (one JSON object per line). */
export class QwenParser {
  threadId: string | null = null;
  lastText = '';
  error: string | null = null;
  usage: Usage | null = null;
  mcpCalls: Record<string, number> = {};
  /** MCP servers that didn't connect at start (init's mcp_servers). */
  mcpDown: string[] = [];
  completed = false;
  failed = false;
  steps = 0;
  private tools = new Map<string, { name: string; summary: string }>();

  feed(line: string): CodexEvent[] {
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      return [];
    }
    const out: CodexEvent[] = [];
    if (typeof e?.session_id === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(e.session_id)) this.threadId = e.session_id;
    switch (e?.type) {
      case 'system':
        if (e.subtype === 'init' && Array.isArray(e.mcp_servers)) this.mcpDown = e.mcp_servers.filter((s: any) => s?.status && s.status !== 'connected').map((s: any) => String(s.name));
        break;
      case 'assistant': {
        const content = Array.isArray(e.message?.content) ? e.message.content : [];
        const text = content.filter((c: any) => c?.type === 'text' && typeof c.text === 'string').map((c: any) => c.text).join('\n').trim();
        if (text) {
          this.lastText = text;
          out.push({ kind: 'text', text });
        }
        for (const c of content) {
          if (c?.type !== 'tool_use') continue;
          const t = toolOf(String(c.name ?? ''), c.input);
          const id = String(c.id ?? '');
          this.tools.set(id, t);
          out.push({ kind: 'tool', id, ...t });
        }
        if (e.message?.stop_reason) this.steps++;
        break;
      }
      case 'user': {
        const content = Array.isArray(e.message?.content) ? e.message.content : [];
        for (const c of content) {
          if (c?.type !== 'tool_result') continue;
          const id = String(c.tool_use_id ?? '');
          const t = this.tools.get(id) ?? { name: 'tool', summary: 'tool' };
          const server = t.name.match(/^mcp__([A-Za-z0-9_-]+?)__/)?.[1];
          if (server) this.mcpCalls[server] = (this.mcpCalls[server] ?? 0) + 1;
          out.push({ kind: 'tool_result', id, name: t.name, ok: !c.is_error, summary: t.summary });
        }
        break;
      }
      case 'result': {
        const u = e.usage ?? {};
        // input_tokens counts the cached part too (cache_read_input_tokens is a share of it).
        this.usage = { input_tokens: Number(u.input_tokens) || 0, output_tokens: Number(u.output_tokens) || 0 };
        if (typeof e.result === 'string' && e.result.trim()) this.lastText = e.result.trim();
        if (e.is_error || (e.subtype && e.subtype !== 'success')) {
          this.failed = true;
          this.error = short(e.error?.message ?? e.result ?? e.subtype ?? 'Qwen Code reported an error', 400);
        } else this.completed = true;
        break;
      }
    }
    return out;
  }
}

/** One line per event, for the Terminal view and get_worker(screen). */
export function renderEvents(lines: string[]): string {
  const out: string[] = [];
  const p = new QwenParser();
  for (const l of lines) {
    for (const e of p.feed(l)) {
      if (e.kind === 'text') out.push(`● ${e.text}`);
      else if (e.kind === 'tool') out.push(`  ⎿ ${e.summary}`);
    }
  }
  if (p.threadId) out.push(`[qwen session ${p.threadId}]`);
  if (p.mcpDown.length) out.push(`[MCP not connected: ${p.mcpDown.join(', ')}]`);
  if (p.error) out.push(`✗ ${p.error}`);
  if (p.completed) out.push(`[turn done${p.usage ? `: ${p.usage.input_tokens} in / ${p.usage.output_tokens} out tokens` : ''}${Object.keys(p.mcpCalls).length ? `; MCP calls: ${Object.entries(p.mcpCalls).map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}]`);
  return out.join('\n');
}

/** What a followed turn means: ok with its last message, or why not. */
export function turnOutcome(f: Followed<QwenParser>): { ok: boolean; reached: boolean; text: string; kind: 'done' | 'error' | Followed['reason']; error?: string } {
  const p = f.parser;
  if (f.reason !== 'done') return { ok: false, reached: true, text: p.lastText, kind: f.reason, error: f.reason === 'exited' ? 'qwen exited' : f.reason };
  if (f.code === EXIT_NO_QWEN) return { ok: false, reached: false, text: '', kind: 'error', error: f.stderr.trim().slice(-300) || 'Qwen Code is not installed here' };
  if (f.code === 0 && !p.failed && (p.completed || p.lastText)) return { ok: true, reached: true, text: p.lastText.trim(), kind: 'done' };
  const said = p.error ?? (f.stderr.split('\n').filter((l) => l.trim() && !/^Warning: Node\.js/.test(l)).slice(-3).join(' ') || `exit ${f.code}`);
  return { ok: false, reached: true, text: p.lastText, kind: 'error', error: `Qwen Code: ${short(said, 400)}` };
}
