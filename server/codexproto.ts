import fs from 'node:fs';
import path from 'node:path';
import type { UsageLimit } from './usage.ts';

// Codex CLI's side of the harness layer (docs/HARNESSES.md): the config.toml a worker's CODEX_HOME gets, the shell
// line of one turn (`codex exec --json`), and the following of its JSONL events in the state folder. The agent's
// workers (codex.ts) and the launchpad's host workers (launchpad/server/codexhost.ts) both use it, so it imports no
// Kriya module (the launchpad image copies it on its own).

/** Installed on first use (or in the image with WITH_CODEX=1); the protocol below was checked against this version. */
export const CODEX_VERSION = '0.166.0';
export const CODEX_PACKAGE = `@openai/codex@${CODEX_VERSION}`;

// Kriya One (KRIYA_MODE=one) signs in on its own settings page (server/one.ts); env, not config: the launchpad imports this file.
export const NOT_SIGNED_IN = process.env.KRIYA_MODE === 'one' ? 'Codex is not signed in: sign in (⋯ → Kriya One settings → Engine → Sign in to Codex)' : 'Codex is not signed in for this agent: sign in to Codex in Settings → Providers';
export const HOST_NOT_SIGNED_IN = 'Codex is not signed in on this host: sign in to Codex in Settings → Providers (Host workers)';
/** turn.exit codes the turn script itself writes (Codex's own are 0/1). */
export const EXIT_SIGNED_OUT = 86;
export const EXIT_NO_CODEX = 87;

const q = (s: string) => JSON.stringify(s); // a TOML basic string (JSON's escapes are all valid TOML escapes)
const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const inline = (o: Record<string, unknown>) => `{ ${Object.entries(o).map(([k, v]) => `${q(k)} = ${q(String(v))}`).join(', ')} }`;

/** Kriya's effort names → Codex's model_reasoning_effort. */
export const reasoningEffort = (e: string) => (({ low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' }) as Record<string, string>)[e] ?? 'medium';

export interface CodexConfig {
  model?: string;
  effort?: string;
  // In a container the container is the sandbox; on a host, the worker's folders.
  sandbox: 'danger-full-access' | 'workspace-write' | 'read-only';
  writableRoots?: string[];
  upaUrl: string;
  // The env var holding the upa bearer token (never written into the file).
  tokenEnv: string;
  // Other MCP servers (tools.ts mcpServersFor): stdio {command, args, env} or http {url, headers}.
  tools?: Record<string, Record<string, unknown>>;
  /**
   * EN1: an open-source engine's model endpoint (ossengines.ts) instead of the ChatGPT sign-in: a model provider of
   * its own in this CODEX_HOME. Codex 0.166 speaks only the Responses API to it (`wire_api = "chat"` is refused at
   * load: "is no longer supported"), and its hosted web_search tool is turned off (a function-tools-only server
   * refuses the whole request otherwise). The key is in the env var `envKey`, never in the file.
   */
  provider?: { name: string; baseUrl: string; envKey: string; context?: number };
  /** A locked session (codexlock.ts): 'companion' asks before everything, in `folders`; 'none' has no tools but `tools`. */
  locked?: 'companion' | 'none';
  /** With 'none': the worker of an app. Its tools come from Kriya's MCP address, by its token. */
  app?: boolean;
  folders?: string[];
}

/**
 * Codex's own extras that are off in every locked session. Some models of 0.166.0 are offered sub-agents all the same: the
 * bridge and codexlock.ts itemOk end the turn as soon as one is asked for.
 */
const OFF = ['multi_agent', 'apps', 'plugins', 'remote_plugin', 'tool_suggest', 'image_generation', 'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser', 'goals', 'hooks', 'memories', 'skill_mcp_dependency_install', 'unified_exec_tty'];
const OFF_NONE = ['shell_tool', 'unified_exec', 'view_image', 'sleep_tool'];

/** The provider id an open-source engine's endpoint gets in config.toml. */
export const OWN_PROVIDER = 'kriya';

export function configToml(c: CodexConfig): string {
  const out: string[] = ['# Written by Kriya for this worker (docs/HARNESSES.md); rewritten before every turn.'];
  if (c.model) out.push(`model = ${q(c.model)}`);
  if (c.effort) out.push(`model_reasoning_effort = ${q(reasoningEffort(c.effort))}`);
  if (c.provider) {
    out.push(`model_provider = ${q(OWN_PROVIDER)}`, 'web_search = "disabled"');
    if (c.provider.context && c.provider.context > 0) out.push(`model_context_window = ${Math.floor(c.provider.context)}`);
  }
  // Companion: no approval_policy. The untrusted folder below makes Codex ask before everything (config.toml refuses "untrusted").
  if (c.locked === 'companion') out.push('approvals_reviewer = "user"');
  else out.push('approval_policy = "never"');
  out.push(`sandbox_mode = ${q(c.sandbox)}`, 'check_for_update_on_startup = false');
  // NAT-CDX2: the sign-in Kriya links in is a file; never the OS keyring the guarded session can't reach.
  if (!c.provider) out.push('cli_auth_credentials_store = "file"');
  if (!c.provider && (c.sandbox === 'read-only' || c.locked === 'none')) out.push('web_search = "disabled"');
  if (c.locked) {
    out.push('', '[features]', ...OFF.concat(c.locked === 'none' ? OFF_NONE : []).map((f) => `${f} = false`));
    if (c.locked === 'companion') for (const f of new Set(c.folders ?? [])) out.push('', `[projects.${q(f)}]`, 'trust_level = "untrusted"');
  }
  if (c.provider) out.push('', `[model_providers.${OWN_PROVIDER}]`, `name = ${q(c.provider.name)}`, `base_url = ${q(c.provider.baseUrl)}`, 'wire_api = "responses"', `env_key = ${q(c.provider.envKey)}`);
  if (c.sandbox === 'workspace-write') {
    out.push('', '[sandbox_workspace_write]', `writable_roots = [${(c.writableRoots ?? []).map(q).join(', ')}]`, 'network_access = true');
  }
  // Its tools run without asking: under workspace-write Codex (0.154 and later) otherwise refuses every MCP call with
  // "MCP tool call requires approval, but approval policy is never" (found on a real host worker, N10).
  if (c.locked !== 'none' || c.app) out.push('', '[mcp_servers.upa]', `url = ${q(c.upaUrl)}`, `bearer_token_env_var = ${q(c.tokenEnv)}`, 'default_tools_approval_mode = "approve"', 'tool_timeout_sec = 600');
  for (const [name, s] of Object.entries(c.tools ?? {})) {
    if (!/^[A-Za-z0-9_-]+$/.test(name) || name === 'upa') continue;
    out.push('', `[mcp_servers.${name}]`);
    if (s.type === 'http' || s.url) {
      out.push(`url = ${q(String(s.url))}`);
      if (s.headers && typeof s.headers === 'object') out.push(`http_headers = ${inline(s.headers as Record<string, unknown>)}`);
    } else {
      out.push(`command = ${q(String(s.command))}`);
      if (Array.isArray(s.args)) out.push(`args = [${s.args.map((a) => q(String(a))).join(', ')}]`);
      if (s.env && typeof s.env === 'object') out.push(`env = ${inline(s.env as Record<string, unknown>)}`);
      if (typeof s.cwd === 'string') out.push(`cwd = ${q(s.cwd)}`);
    }
    if (c.locked) out.push('default_tools_approval_mode = "approve"');
    out.push('tool_timeout_sec = 600');
  }
  return out.join('\n') + '\n';
}

/**
 * The shell line of one turn, run in tmux in the worker's folder with CODEX_HOME set. It checks the sign-in (the
 * file's presence only), links it into CODEX_HOME (Codex reads it there; Kriya never does), installs Codex on first
 * use, runs `codex exec --json` (or `exec resume <thread>`) on the prompt file, keeps a login Codex refreshed, and
 * writes the exit code last: turn.exit present = the turn is over.
 */
export function turnScript(o: { bin: string; dir: string; cwd: string; authDir: string; threadId: string | null; install: boolean; ownProvider?: boolean; instead?: string[] }): string {
  const d = sh(o.dir);
  const auth = sh(`${o.authDir}/auth.json`);
  const done = (code: string) => `echo ${code} > ${d}/turn.exit.tmp && mv -f ${d}/turn.exit.tmp ${d}/turn.exit`;
  const resume = o.threadId ? ` resume ${sh(o.threadId)}` : '';
  return [
    `cd ${sh(o.cwd)} || { echo "can't open the folder" > ${d}/turn.err; ${done('2')}; exit; }`,
    // An open-source engine (its own model provider) needs no ChatGPT sign-in, and never gets it linked in.
    ...(o.ownProvider ? [] : [`if [ ! -s ${auth} ]; then echo ${sh(NOT_SIGNED_IN)} > ${d}/turn.err; ${done(String(EXIT_SIGNED_OUT))}; exit; fi`, `ln -sfn ${auth} "$CODEX_HOME/auth.json"`]),
    o.install
      ? `command -v ${sh(o.bin)} >/dev/null 2>&1 || npm install -g --no-audit --no-fund ${CODEX_PACKAGE} > ${d}/install.log 2>&1 || { tail -5 ${d}/install.log > ${d}/turn.err; ${done(String(EXIT_NO_CODEX))}; exit; }`
      : `command -v ${sh(o.bin)} >/dev/null 2>&1 || { echo "Codex CLI not found: ${o.bin.replace(/["`$\\]/g, '')}" > ${d}/turn.err; ${done(String(EXIT_NO_CODEX))}; exit; }`,
    `${o.instead ? o.instead.map(sh).join(' ') : `${sh(o.bin)} exec --json --skip-git-repo-check${resume} -`} < ${d}/prompt.txt > ${d}/turn.jsonl 2> ${d}/turn.err`,
    'rc=$?',
    // Codex replaced the link with a refreshed login: that is the login now.
    ...(o.ownProvider ? [] : [`if [ -f "$CODEX_HOME/auth.json" ] && [ ! -L "$CODEX_HOME/auth.json" ]; then mv -f "$CODEX_HOME/auth.json" ${auth} && ln -sfn ${auth} "$CODEX_HOME/auth.json"; fi`]),
    done('$rc'),
  ].join('\n');
}

/**
 * Codex's plan limits, asked of `codex app-server` (its JSON-RPC over stdio, in one go): `account/rateLimits/read`, what its own
 * /status shows. No thread and no turn is started, so nothing of the plan is used. It ends when its input closes, so that
 * stays open until the answer (RATE_LIMITS_SAID) is there.
 */
export const RATE_LIMITS_ASK = [
  { id: 1, method: 'initialize', params: { clientInfo: { name: 'kriya', title: null, version: '1' } } },
  { method: 'initialized' },
  { id: 2, method: 'account/rateLimits/read' },
].map((m) => `${JSON.stringify(m)}\n`).join('');
export const RATE_LIMITS_SAID = /"id":\s*2\b.*\n/;
/** Its answer: the limits, the short one first; or why there are none (not signed in, an API key). */
export function codexLimits(out: string): { limits: UsageLimit[]; why: string | null } {
  for (const l of out.split('\n')) {
    if (!l.startsWith('{')) continue;
    try {
      const j = JSON.parse(l);
      if (j.id !== 2) continue;
      if (j.error) return { limits: [], why: String(j.error.message ?? 'an error').slice(0, 200) };
      const r = j.result?.rateLimits;
      const limits = [r?.primary, r?.secondary].filter((w) => typeof w?.usedPercent === 'number' && Number.isFinite(w.usedPercent)).map((w): UsageLimit => ({ minutes: w.windowDurationMins || null, usedPct: Math.min(100, Math.max(0, w.usedPercent)), resetsAt: w.resetsAt || null }));
      return { limits: limits.sort((a, b) => (a.minutes ?? 1e9) - (b.minutes ?? 1e9)), why: limits.length ? null : 'its plan has no limits to show' };
    } catch {}
  }
  return { limits: [], why: 'it did not answer' };
}

export type CodexEvent = { kind: 'text'; text: string } | { kind: 'tool'; id: string; name: string; summary: string } | { kind: 'tool_result'; id: string; name: string; ok: boolean; summary: string };

const short = (s: unknown, n: number) => {
  const t = (typeof s === 'string' ? s : JSON.stringify(s ?? '')).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

function toolOf(item: any): { name: string; summary: string } | null {
  switch (item?.type) {
    case 'command_execution':
      return { name: 'Bash', summary: `$ ${short(item.command, 100)}` };
    case 'file_change':
      return { name: 'Edit', summary: `Edit ${short((item.changes ?? []).map((c: any) => c.path).join(', '), 100)}` };
    case 'mcp_tool_call': {
      const name = `mcp__${item.server}__${item.tool}`;
      const a = item.arguments ?? {};
      if (item.server === 'upa' && item.tool === 'progress') return { name, summary: `Progress: ${short(a.text, 80)}` };
      if (item.server === 'upa' && item.tool === 'finish') return { name, summary: `Finish: ${short(a.status, 20)}` };
      return { name, summary: `${item.server}.${item.tool}` };
    }
    case 'web_search':
      return { name: 'WebSearch', summary: `Search ${short(item.query, 100)}` };
    case 'todo_list':
      return { name: 'TodoWrite', summary: 'Planning steps' };
  }
  return null;
}

/** Follows one turn's `codex exec --json` events. */
export class CodexParser {
  threadId: string | null = null;
  lastText = '';
  error: string | null = null;
  usage: { input_tokens: number; output_tokens: number } | null = null;
  completed = false;
  failed = false;
  /** A locked session: something was used that isn't on its list. The turn ends (codex.ts). */
  breach: string | null = null;
  private allowed: ((item: any) => boolean) | undefined;

  constructor(allowed?: (item: any) => boolean) {
    this.allowed = allowed;
  }

  feed(line: string): CodexEvent[] {
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      return [];
    }
    const out: CodexEvent[] = [];
    switch (e?.type) {
      case 'thread.started':
        if (typeof e.thread_id === 'string') this.threadId = e.thread_id;
        break;
      case 'turn.completed':
        this.completed = true;
        if (e.usage) this.usage = { input_tokens: Number(e.usage.input_tokens) || 0, output_tokens: Number(e.usage.output_tokens) || 0 };
        break;
      case 'turn.failed':
        this.failed = true;
        this.error = String(e.error?.message ?? 'the turn failed');
        break;
      case 'error':
        this.error = String(e.message ?? 'error');
        break;
      case 'item.started':
      case 'item.completed': {
        const item = e.item ?? {};
        if (this.allowed && !this.allowed(item)) this.breach ??= String(item.type);
        if (item.type === 'agent_message' && e.type === 'item.completed') {
          this.lastText = String(item.text ?? '');
          out.push({ kind: 'text', text: this.lastText });
        } else if (item.type === 'error' && e.type === 'item.completed') {
          this.error = String(item.message ?? 'error');
        } else {
          const t = toolOf(item);
          if (t && e.type === 'item.started') out.push({ kind: 'tool', id: String(item.id ?? ''), ...t });
          else if (t) out.push({ kind: 'tool_result', id: String(item.id ?? ''), name: t.name, ok: !['failed', 'declined'].includes(item.status) && !(item.exit_code > 0), summary: t.summary });
        }
        break;
      }
    }
    return out;
  }
}

// NAT-CDX1: what each failure means. Order matters: a sign-in the server refused (401, an expired or reused refresh
// token) is a sign-in problem even when other lines say more; a request that never reached a server (DNS, TCP, TLS:
// "error sending request", "invalid peer certificate", the macOS guard without SSL_CERT_FILE) is a network problem,
// even when what failed was the refresh of the token ("Failed to refresh token: error sending request …"), and only
// then does a bare "refresh token" mean the sign-in.
const AUTH = /\b(401|unauthori[sz]ed|not (logged|signed) in|log ?in (again|required)|sign ?in again|authentication (failed|required|expired)|token (has )?expired|invalid api key|incorrect api key|refresh[_ ]token[_ ](was )?(already used|reused|expired|invalid|revoked)|invalid_grant)\b/i;
const AUTH_WEAK = /\b(refresh token|refresh_token)\b/i;
const NETWORK = /(error sending request|error trying to connect|dns error|failed to lookup address|name or service not known|nodename nor servname|no such host|could not resolve|temporary failure in name resolution|connection (refused|reset|closed|aborted|timed out)|connect(ion)? error|network (is )?unreachable|no route to host|operation timed out|timed out|\btls\b|\bssl\b|handshake|certificate|unknownissuer|unknown issuer|peer certificate|trust settings|SecTrust|SecurityServer|routing discovery failed|stream disconnected|os error (54|60|61|65|8|51)\b|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)/i;
const PLAN = /\b(insufficient_quota|exceeded your current quota|not (available|included) (on|in|with) your (plan|subscription)|upgrade your plan|requires a (paid|plus|pro|team|business) (plan|subscription)|billing|plan does not (include|support)|model is not supported when using codex with a chatgpt account)\b/i;
const LIMIT = /\b(usage limit|rate limit|429|quota|too many requests)\b/i;

/** NAT-CDX1: the user-facing words for a Codex that never reached its servers. */
export const CODEX_NETWORK = "Codex can't reach its servers (network/TLS): check the internet connection, a VPN or proxy, or a firewall. Codex's sign-in is not the problem";
/** NAT-CDX1: the user-facing words for a request the Codex plan or quota doesn't allow. */
export const CODEX_PLAN = "Codex's plan or quota doesn't allow this request: check the ChatGPT plan, or the API key's billing";

/** "try again in 2 hours 5 minutes" → epoch s; null when it names no wait. */
export function retryAt(text: string, now = Date.now()): number | null {
  const m = text.match(/try again in\s+(?:(\d+)\s*d(?:ays?)?)?[\s,]*(?:(\d+)\s*h(?:ours?|rs?)?)?[\s,]*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?/i);
  if (!m || !(m[1] || m[2] || m[3])) return null;
  const s = (Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 3600 + Number(m[3] ?? 0) * 60;
  return Math.floor(now / 1000) + s;
}

/**
 * What a turn that did not complete means: a sign-in problem (shown as the sign-in hint), a usage limit (worded so
 * server/limits.ts limitHit() reads it, with the reset as `|epoch` when Codex names one), or another error.
 */
export function classifyFailure(message: string, stderr: string, notSignedIn = NOT_SIGNED_IN, now = Date.now()): { kind: 'signed-out' | 'limit' | 'network' | 'plan' | 'error'; error: string } {
  const all = `${message}\n${stderr}`.trim();
  const said = short(message || stderr.trim().split('\n').filter(Boolean).slice(-3).join(' ') || 'Codex exited without an answer', 400);
  // The line that says it, when a long stderr has it somewhere in the middle.
  const line = (re: RegExp) => short(all.split('\n').find((l) => re.test(l)) ?? said, 300);
  if (PLAN.test(all)) return { kind: 'plan', error: `${CODEX_PLAN} (Codex said: ${line(PLAN)})` };
  if (LIMIT.test(all)) {
    const at = retryAt(all, now);
    return { kind: 'limit', error: `Codex usage limit reached${at ? `|${at}` : ''}: ${said}` };
  }
  if (AUTH.test(all)) return { kind: 'signed-out', error: `${notSignedIn} (Codex said: ${line(AUTH)})` };
  if (NETWORK.test(all)) return { kind: 'network', error: `${CODEX_NETWORK} (Codex said: ${line(NETWORK)})` };
  if (AUTH_WEAK.test(all)) return { kind: 'signed-out', error: `${notSignedIn} (Codex said: ${line(AUTH_WEAK)})` };
  return { kind: 'error', error: `Codex: ${said}` };
}

/** One line per event, for the Terminal view and get_worker(screen). */
export function renderEvents(lines: string[]): string {
  const out: string[] = [];
  for (const l of lines) {
    const p = new CodexParser();
    for (const e of p.feed(l)) {
      if (e.kind === 'text') out.push(`● ${e.text}`);
      else if (e.kind === 'tool') out.push(`  ⎿ ${e.summary}`);
    }
    if (p.threadId) out.push(`[codex thread ${p.threadId}]`);
    if (p.error) out.push(`✗ ${p.error}`);
    if (p.completed) out.push(`[turn done${p.usage ? `: ${p.usage.input_tokens} in / ${p.usage.output_tokens} out tokens` : ''}]`);
  }
  return out.join('\n');
}

// ---- following one turn in the state folder (turn.jsonl, turn.err, turn.exit) ----

/** A turn whose tmux session is gone this long without turn.exit was killed. */
const GONE_MS = 3000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type Followed<P = CodexParser> = { reason: 'done' | 'cancelled' | 'exited' | 'timeout'; parser: P; code: number | null; stderr: string };
/** What followTurn reads the events with: CodexParser, or another harness's (agyproto.ts AgyParser). */
export type EventParser = { feed(line: string): CodexEvent[] };

/**
 * Where a turn's files are read: turn.jsonl from `offset` (the bytes there, and the offset they start at), turn.exit
 * (null while the turn runs) and turn.err. null: not known right now (a joined machine offline), keep waiting. The
 * state folder here by default; a machine joined with Kriya Host answers it over its connection (enginehost.ts).
 */
export type TurnSource = (offset: number) => Promise<{ chunk: Buffer; offset: number; exit: string | null; stderr: string } | null>;

/** The turn files in a local state folder. */
export const localTurnSource = (dir: string): TurnSource => async (offset) => {
  const read = (n: string) => {
    try {
      return fs.readFileSync(path.join(dir, n));
    } catch {
      return null;
    }
  };
  const buf = read('turn.jsonl') ?? Buffer.alloc(0);
  const from = buf.length < offset ? 0 : offset;
  return { chunk: buf.subarray(from), offset: from, exit: read('turn.exit')?.toString('utf8') ?? null, stderr: read('turn.err')?.toString('utf8') ?? '' };
};

/** Read the turn's events as they come until turn.exit appears (or it is cancelled, gone, or out of time). */
/**
 * WT3: what keeps the turn's lines as they come (enginesteps.ts turnRecorder), with the time each was seen. Declared
 * here, not imported, as this file imports no Kriya module.
 */
export type TurnRecord = { line(l: string, t?: number): void; end(code: number | null, t?: number): void };

export async function followTurn<P extends EventParser = CodexParser>(o: { dir: string; alive: () => Promise<boolean>; cancelled: () => boolean; deadline: number; kill: () => Promise<unknown>; onEvent?: (e: CodexEvent) => void; pollMs?: number; parser?: P; source?: TurnSource; record?: TurnRecord | null }): Promise<Followed<P>> {
  const source = o.source ?? localTurnSource(o.dir);
  const parser = (o.parser ?? new CodexParser()) as P;
  let offset = 0;
  let carry = '';
  let last: Awaited<ReturnType<TurnSource>> = null;
  const feed = async () => {
    const r = await source(offset);
    if (!r) return;
    last = r;
    // The file started anew (a rewritten turn.jsonl): from its start.
    if (r.offset < offset) carry = '';
    const parts = (carry + r.chunk.toString('utf8')).split('\n');
    offset = r.offset + r.chunk.length;
    carry = parts.pop() ?? '';
    for (const l of parts) {
      if (!l.trim()) continue;
      o.record?.line(l);
      for (const e of parser.feed(l)) o.onEvent?.(e);
    }
  };
  const ended = () => last !== null && last.exit !== null;
  let reason: Followed['reason'] = 'done';
  let goneSince = 0;
  while (true) {
    await feed();
    if (ended()) break;
    if (o.cancelled()) {
      reason = 'cancelled';
      break;
    }
    if (await o.alive()) goneSince = 0;
    else if (!goneSince) goneSince = Date.now();
    else if (Date.now() - goneSince > GONE_MS) {
      await feed();
      if (ended()) break;
      reason = 'exited';
      break;
    }
    if (Date.now() > o.deadline) {
      reason = 'timeout';
      await o.kill();
      break;
    }
    await sleep(o.pollMs ?? 300);
  }
  // Whatever came after turn.exit was seen (a large turn.jsonl comes in parts).
  for (let i = 0; i < 64; i++) {
    const before = offset;
    await feed();
    if (offset === before) break;
  }
  if (carry.trim()) {
    o.record?.line(carry);
    for (const e of parser.feed(carry)) o.onEvent?.(e);
  }
  const fin = last as Awaited<ReturnType<TurnSource>>;
  const code = reason === 'done' && fin?.exit != null ? Number(fin.exit.trim()) : null;
  o.record?.end(code !== null && Number.isFinite(code) ? code : null);
  return { reason, parser, code: code !== null && Number.isFinite(code) ? code : null, stderr: fin?.stderr ?? '' };
}

/**
 * What a followed turn means: ok with the last message; a usage limit is a turn that ended, its text worded for
 * limits.ts; a sign-in problem says to sign in (`notSignedIn`); anything else is Codex's error.
 */
export function turnOutcome(f: Followed, notSignedIn = NOT_SIGNED_IN): { ok: boolean; reached: boolean; text: string; kind: 'done' | 'limit' | 'signed-out' | 'network' | 'plan' | 'error' | Followed['reason']; error?: string } {
  const p = f.parser;
  if (f.reason !== 'done') return { ok: false, reached: true, text: p.lastText, kind: f.reason, error: f.reason === 'exited' ? 'codex exited' : f.reason };
  if (f.code === EXIT_SIGNED_OUT) return { ok: false, reached: false, text: '', kind: 'signed-out', error: notSignedIn };
  if (f.code === EXIT_NO_CODEX) return { ok: false, reached: false, text: '', kind: 'error', error: `Codex CLI is not available: ${f.stderr.trim().slice(-500)}` };
  if (f.code === 0 && p.completed && !p.failed) return { ok: true, reached: true, text: p.lastText.trim(), kind: 'done' };
  const c = classifyFailure(p.error ?? '', f.stderr, notSignedIn);
  if (c.kind === 'limit') return { ok: true, reached: true, text: c.error, kind: 'limit', error: c.error };
  return { ok: false, reached: true, text: p.lastText, kind: c.kind, error: c.error };
}

// ---- NAT-AGY4 · the verbose Agent console (rendering only) ----
// Every engine that runs one process per turn (Codex here, Antigravity in agyproto.ts agyConsoleTurn) shows its
// turns in the Agent console as Claude Code's TUI shows its own: the prompt, the text as it is written, thinking,
// every tool call with its result (exit code, duration, a few lines of output), errors and retries in full, the model
// and token usage of each call, and each turn's start, end and duration. One line per row, each opening with a glyph
// that web/app/terminal.js styles (and hides in its compact mode when the glyph marks a detail):
//   ╭─ turn start   ❯ prompt   ● text   ✻ thinking   ┆ thinking text (detail)   ⏺ tool call   ⎿ its result
//   │ output (detail)   │ + / │ - diff (detail)   ∑ usage (detail)   ◇ session facts (detail)   ✗ error   ⚠ warning
//   ↻ retry   ⇄ engine switch   ⟲ compaction / new conversation   ⏹ stopped   ⋯ working   ╰─ turn end
// Continuation lines are indented two spaces. Never a secret: engineconsole.ts runs redactSecrets over the screen.

/** One turn as Kriya keeps it (enginesteps.ts Turn; declared here: this file imports no Kriya module). */
export type ConsoleTurn = { at: number; end?: number; code?: number | null; prompt?: string; cut?: boolean; lines: { t?: number; e: any }[] };
/** now: the clock of a live turn; live: this turn is running now; model: the model the turn ran on, when known. */
export type ConsoleOpts = { now?: number; live?: boolean; model?: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RX_KNOWN: RegExp[] = [
  /\bsk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{16,}/g, // Anthropic / OpenAI keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bya29\.[A-Za-z0-9_.-]{10,}/g, // Google OAuth access tokens
  /\b1\/\/0[A-Za-z0-9_-]{20,}/g, // Google refresh tokens
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, // JWTs
];
const RX_BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const RX_ASSIGN = /\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|token|secret|client[_-]?secret|password|passwd|private[_-]?key)["']?\s*[:=]\s*["']?)([A-Za-z0-9._~+/=-]{12,})/gi;
const RX_LONG = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g;
export const REDACTED = '‹redacted›';
const tokenish = (s: string) => /\d/.test(s) && /[A-Za-z]/.test(s);

/**
 * The console never shows a secret: known key and token shapes, `Bearer …`, `token=…`-style assignments, and any
 * other long run of token characters (32+, letters and digits mixed) become ‹redacted›. A UUID (conversation and
 * thread ids) and a 40/64-hex digest (a git commit, a sha256) stay.
 */
export function redactSecrets(text: string): string {
  let s = String(text ?? '');
  for (const re of RX_KNOWN) s = s.replace(re, REDACTED);
  s = s.replace(RX_BEARER, `$1${REDACTED}`);
  s = s.replace(RX_ASSIGN, (m, k: string, v: string) => (tokenish(v) ? `${k}${REDACTED}` : m));
  s = s.replace(RX_LONG, (m) => (UUID.test(m) || /^[0-9a-f]{40}$|^[0-9a-f]{64}$/i.test(m) || !tokenish(m) ? m : REDACTED));
  return s;
}

/** 12345 → "12,345". */
export const fmtN = (n: number) => Math.round(n).toLocaleString('en-US');
/** Seconds as the console words them: 0.8s, 12s, 3m 05s, 12h 11m. */
export function fmtDur(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '';
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) {
    const m = Math.floor(s / 60);
    return `${m}m ${String(Math.round(s % 60)).padStart(2, '0')}s`;
  }
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}
/** A time of day (the server's clock, as the chat shows it): 11:31:02. */
export const fmtClock = (ms: number) => {
  const d = new Date(ms);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
};
/** One line, at most n characters. */
export const clip = (s: unknown, n: number) => {
  const t = (typeof s === 'string' ? s : s == null ? '' : JSON.stringify(s)).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
/** A block of text under a glyph: the first line after it, the rest indented two spaces (blank lines kept). */
export function consoleBlock(glyph: string, text: string): string[] {
  const ls = String(text ?? '').replace(/\r/g, '').replace(/\n+$/, '').split('\n');
  return ls.map((l, i) => (i === 0 ? `${glyph} ${l}` : l ? `  ${l}` : ''));
}
/** A tool's output as detail lines (│), the first `max` of them, each cut at 200 characters. */
export function consoleBody(text: string, max = 8, mark = '│'): string[] {
  const ls = String(text ?? '').replace(/\r/g, '').replace(/\n+$/, '').split('\n');
  if (ls.length === 1 && !ls[0]!.trim()) return [];
  const out = ls.slice(0, max).map((l) => `  ${mark} ${l.length > 200 ? `${l.slice(0, 199)}…` : l}`.trimEnd());
  if (ls.length > max) out.push(`  ${mark} … +${ls.length - max} more lines`);
  return out;
}
/** "in 2,314 + cached 15,228 · out 94 · thinking 52": input is the uncached part. */
export function usageWords(u: { input: number; cached: number; output: number; thinking?: number; thinkingWord?: string }): string {
  return [`in ${fmtN(u.input)}${u.cached ? ` + cached ${fmtN(u.cached)}` : ''}`, `out ${fmtN(u.output)}`, ...(u.thinking ? [`${u.thinkingWord ?? 'thinking'} ${fmtN(u.thinking)}`] : [])].join(' · ');
}
const seconds = (a?: number, b?: number) => (a !== undefined && b !== undefined && b >= a ? (b - a) / 1000 : null);
/**
 * The end of a turn: done / failed / stopped with its duration (from when Kriya sent it), or, while it runs, how long
 * it has been working. `failed`: the engine's own failure; `detail`: what follows (usage).
 */
export function turnEnd(turn: ConsoleTurn, o: ConsoleOpts, s: { completed: boolean; failed: boolean; detail?: string }): string[] {
  const dur = seconds(turn.at, turn.end);
  const took = dur !== null ? ` · ${fmtDur(dur)}` : '';
  const tail = s.detail ? ` · ${s.detail}` : '';
  if (turn.end === undefined && !s.completed && !s.failed) {
    if (o.live) return [`⋯ Working · ${fmtDur(((o.now ?? Date.now()) - turn.at) / 1000)}`];
    return [`⏹ This turn didn't finish here (Kriya restarted, or the engine changed, while it ran)`];
  }
  if (s.failed) return [`╰─ Turn failed${took}${tail}`];
  if (!s.completed) return [`⏹ Stopped${took}: interrupted, timed out or the engine exited${turn.code ? ` (exit code ${turn.code})` : ''}`];
  return [`╰─ Turn done${took}${tail}`];
}

/** `/bin/bash -lc '<script>'`: the script (Codex runs every command so). */
function unshell(cmd: string): string {
  const m = cmd.match(/^(?:\/(?:usr\/)?bin\/)?(?:ba|z|da)?sh\s+-l?c\s+([\s\S]+)$/);
  if (!m) return cmd;
  const w = m[1]!.trim();
  if (w.length >= 2 && w[0] === "'" && w.endsWith("'")) return w.slice(1, -1).replace(/'\\''/g, "'");
  if (w.length >= 2 && w[0] === '"' && w.endsWith('"')) return w.slice(1, -1).replace(/\\(["\\$`])/g, '$1');
  return w;
}
/** A command as one call line: its first line, and how many more it has. */
export function commandWords(cmd: string): string {
  const ls = cmd.replace(/\r/g, '').split('\n');
  return `$ ${clip(ls[0], 140)}${ls.length > 1 ? `  (+${ls.length - 1} lines)` : ''}`;
}
/** A upa tool call in words (progress, finish, ask_master), else null. */
export function upaWords(tool: string, a: any): string | null {
  if (/(^|[_./:])progress$/.test(tool)) return `Progress: ${clip(a?.text, 120)}`;
  if (/(^|[_./:])finish$/.test(tool)) return `Finish: ${clip(a?.status, 20)}${a?.summary ? ` · ${clip(a.summary, 100)}` : ''}`;
  if (/(^|[_./:])ask_master$/.test(tool)) return `Ask: ${clip(a?.question, 120)}`;
  return null;
}
const argWords = (a: unknown) => (a && typeof a === 'object' && Object.keys(a).length ? clip(a, 120) : '');

/** Codex's `exec --json` turn in the console (NAT-AGY4). */
export function codexConsoleTurn(turn: ConsoleTurn, o: ConsoleOpts = {}): string[] {
  const out: string[] = [];
  const startedAt = new Map<string, number | undefined>();
  let usage: any = null;
  let completed = false;
  let failed = false;
  const call = (item: any, t?: number) => {
    const id = String(item.id ?? '');
    if (startedAt.has(id)) return;
    startedAt.set(id, t);
    switch (item.type) {
      case 'command_execution':
        out.push(`⏺ Bash · ${commandWords(unshell(String(item.command ?? '')))}`);
        break;
      case 'file_change':
        for (const c of Array.isArray(item.changes) ? item.changes : []) out.push(`⏺ ${c?.kind === 'add' ? 'Write' : c?.kind === 'delete' ? 'Delete' : 'Edit'} · ${clip(c?.path, 160)}`);
        break;
      case 'mcp_tool_call': {
        const said = item.server === 'upa' ? upaWords(String(item.tool), item.arguments) : null;
        out.push(`⏺ ${said ?? `${item.server}.${item.tool}${argWords(item.arguments) ? ` · ${argWords(item.arguments)}` : ''}`}`);
        break;
      }
      case 'web_search':
        out.push(`⏺ WebSearch · ${clip(item.query, 140)}`);
        break;
      case 'todo_list':
        out.push('⏺ Plan');
        break;
    }
  };
  for (const { t, e } of turn.lines) {
    switch (e?.type) {
      case 'thread.started':
        out.push(`◇ Codex thread ${e.thread_id}${o.model ? ` · ${o.model}` : ''}`);
        break;
      case 'error': {
        const m = String(e.message ?? 'error');
        const r = /^Reconnecting\.*\s*(\d+)\/(\d+)\s*\(([\s\S]*)\)\s*$/.exec(m);
        out.push(...consoleBlock(r ? '↻' : '✗', r ? `Reconnecting ${r[1]}/${r[2]}: ${r[3]}` : m));
        break;
      }
      case 'turn.failed':
        failed = true;
        out.push(...consoleBlock('✗', `Turn failed: ${String(e.error?.message ?? 'the turn failed')}`));
        break;
      case 'turn.completed':
        completed = true;
        usage = e.usage ?? null;
        break;
      case 'item.started':
      case 'item.completed': {
        const item = e.item ?? {};
        const done = e.type === 'item.completed';
        if (item.type === 'agent_message') {
          if (done) out.push(...consoleBlock('●', String(item.text ?? '')));
          break;
        }
        if (item.type === 'reasoning') {
          if (done) out.push('✻ Thinking', ...consoleBody(String(item.text ?? ''), 40, '┆'));
          break;
        }
        if (item.type === 'error') {
          if (done) out.push(...consoleBlock('⚠', String(item.message ?? 'error')));
          break;
        }
        call(item, t);
        if (!done) break;
        const d = seconds(startedAt.get(String(item.id ?? '')), t);
        const took = d !== null ? ` · ${fmtDur(d)}` : '';
        const bad = item.status === 'failed' || item.status === 'declined';
        switch (item.type) {
          case 'command_execution': {
            const code = typeof item.exit_code === 'number' ? item.exit_code : bad ? 1 : 0;
            const text = String(item.aggregated_output ?? '');
            const n = text.replace(/\n+$/, '') ? text.replace(/\n+$/, '').split('\n').length : 0;
            if (item.status === 'declined') out.push(`  ⎿ ✗ not allowed by Codex's sandbox${took}`);
            else out.push(`  ⎿ ${code ? '✗ ' : ''}exit ${code}${took} · ${n ? `${n} line${n === 1 ? '' : 's'}` : 'no output'}`);
            out.push(...consoleBody(text));
            break;
          }
          case 'file_change': {
            const ch = Array.isArray(item.changes) ? item.changes : [];
            out.push(bad ? `  ⎿ ✗ the change wasn't made (${item.status})${took}` : `  ⎿ ${ch.length} file${ch.length === 1 ? '' : 's'} changed${took}`);
            for (const c of ch) if (typeof c?.diff === 'string' || typeof c?.unified_diff === 'string') out.push(...diffBody(String(c.diff ?? c.unified_diff)));
            break;
          }
          case 'mcp_tool_call': {
            if (item.error) out.push(...consoleBlock('  ⎿ ✗', String(item.error.message ?? item.error)));
            else {
              const c = item.result?.content;
              const text = Array.isArray(c) ? c.map((x: any) => (x?.type === 'text' ? String(x.text ?? '') : `[${x?.type ?? 'content'}]`)).join('\n') : item.result == null ? '' : clip(item.result, 400);
              out.push(`  ⎿ ${bad ? '✗ failed' : 'done'}${took}`, ...consoleBody(text, 6));
            }
            break;
          }
          case 'todo_list':
            out.push(`  ⎿ ${(item.items ?? []).length} steps${took}`);
            for (const x of Array.isArray(item.items) ? item.items : []) out.push(`  │ ${x?.completed ? '☑' : '☐'} ${clip(x?.text, 160)}`);
            break;
          default:
            out.push(`  ⎿ ${bad ? `✗ ${item.status}` : 'done'}${took}`);
        }
        break;
      }
    }
  }
  // Codex reports its usage once per turn (turn.completed), for the whole turn: input counts the cached part.
  let detail = '';
  if (usage) {
    const input = Number(usage.input_tokens) || 0;
    const cached = Math.min(input, Number(usage.cached_input_tokens) || 0);
    detail = `this turn: ${usageWords({ input: input - cached, cached, output: Number(usage.output_tokens) || 0, thinking: Number(usage.reasoning_output_tokens) || 0, thinkingWord: 'reasoning' })}`;
  }
  if (turn.cut) out.push("⚠ The rest of this turn wasn't kept (its session file reached its size limit)");
  out.push(...turnEnd(turn, o, { completed, failed: failed || (!completed && turn.end !== undefined && !!turn.code), detail }));
  return out;
}

/** A unified diff (or old/new text) as detail lines: at most `max` changed lines, with the counts. */
export function diffBody(diff: string, max = 8): string[] {
  const ls = diff.replace(/\r/g, '').split('\n').filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)( |$)/.test(l));
  const add = ls.filter((l) => l[0] === '+').length;
  const del = ls.length - add;
  const out = ls.slice(0, max).map((l) => `  │ ${l[0]} ${l.slice(1, 200)}`.trimEnd());
  if (ls.length > max) out.push(`  │ … +${ls.length - max} more changed lines`);
  return ls.length ? [`  │ +${add} −${del} lines`, ...out] : [];
}

/**
 * stderr in the console: the timestamps and log levels dropped and repeats folded (Codex retries print the same line
 * dozens of times), every distinct message in full, at most `max` of them (the last ones).
 */
export function stderrLines(stderr: string, max = 20): string[] {
  const order: string[] = [];
  const count = new Map<string, number>();
  for (const raw of String(stderr ?? '').replace(/\r/g, '').split('\n')) {
    const l = raw.replace(/^\s*\d{4}-\d\d-\d\dT[\d:.]+Z?\s+/, '').trim();
    if (!l) continue;
    if (!count.has(l)) order.push(l);
    count.set(l, (count.get(l) ?? 0) + 1);
  }
  if (!order.length) return [];
  const shown = order.slice(-max);
  const total = [...count.values()].reduce((a, b) => a + b, 0);
  return [`⚠ stderr: ${total} line${total === 1 ? '' : 's'}${order.length < total ? `, ${order.length} distinct` : ''}${shown.length < order.length ? ` (the last ${shown.length} shown)` : ''}`, ...shown.map((l) => `✗ ${l}${count.get(l)! > 1 ? `  ×${count.get(l)}` : ''}`)];
}
