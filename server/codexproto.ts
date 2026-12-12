import fs from 'node:fs';
import path from 'node:path';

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
  sandbox: 'danger-full-access' | 'workspace-write';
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
}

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
  out.push(`approval_policy = "never"`, `sandbox_mode = ${q(c.sandbox)}`, 'check_for_update_on_startup = false');
  if (c.provider) out.push('', `[model_providers.${OWN_PROVIDER}]`, `name = ${q(c.provider.name)}`, `base_url = ${q(c.provider.baseUrl)}`, 'wire_api = "responses"', `env_key = ${q(c.provider.envKey)}`);
  if (c.sandbox === 'workspace-write') {
    out.push('', '[sandbox_workspace_write]', `writable_roots = [${(c.writableRoots ?? []).map(q).join(', ')}]`, 'network_access = true');
  }
  // Its tools run without asking: under workspace-write Codex (0.154 and later) otherwise refuses every MCP call with
  // "MCP tool call requires approval, but approval policy is never" (found on a real host worker, N10).
  out.push('', '[mcp_servers.upa]', `url = ${q(c.upaUrl)}`, `bearer_token_env_var = ${q(c.tokenEnv)}`, 'default_tools_approval_mode = "approve"', 'tool_timeout_sec = 600');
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
export function turnScript(o: { bin: string; dir: string; cwd: string; authDir: string; threadId: string | null; install: boolean; ownProvider?: boolean }): string {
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
    `${sh(o.bin)} exec --json --skip-git-repo-check${resume} - < ${d}/prompt.txt > ${d}/turn.jsonl 2> ${d}/turn.err`,
    'rc=$?',
    // Codex replaced the link with a refreshed login: that is the login now.
    ...(o.ownProvider ? [] : [`if [ -f "$CODEX_HOME/auth.json" ] && [ ! -L "$CODEX_HOME/auth.json" ]; then mv -f "$CODEX_HOME/auth.json" ${auth} && ln -sfn ${auth} "$CODEX_HOME/auth.json"; fi`]),
    done('$rc'),
  ].join('\n');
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
