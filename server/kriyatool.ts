import path from 'node:path';
import { config } from './config.ts';
import { isKriyaToolEntry, relayEntry } from './toolbroker.ts';

// NAT-SHELL1 · `kriya-tool` and `kriya` (bin/kriya-cli/): a session's tools and the orchestrator channel as shell
// commands, for workers whose toolset is "shell" (no MCP tools in the model's prompt: ~20 code-graph tools alone are
// 6–12k prompt tokens). Nothing here decides anything the MCP path doesn't: the CLI is an MCP client.
//   - upa's own verbs: the CLI calls POST /mcp with the session's token, the very handler the engine's MCP client calls
//     (mcp.ts → verbs.ts callVerb(…, 'mcp')): the same role filter, guard gate, approval checks, deadlines and errors.
//   - the session's other MCP servers (the user's tools, code-graph where indexed): the CLI asks for the entries the
//     session was configured with (cliServers below, the cli-only verb kriya_tool_servers) and talks MCP to each:
//     a tool Kriya ships through the tool broker's relay (toolbroker.ts, started by the server outside the guard, as a
//     guarded engine gets it); any other tool started by the CLI itself, inside the shell's guard. Its approvals,
//     untrusted-content wrapping and secrets checks are the tool's own and the server's, as for an MCP call.
//   - ask: the cli-only verb ask_master_wait (workers.ts askMasterWait): the same question to the master as
//     ask_master, but the shell waits for the answer and prints it.
// Secrets: a guarded shell never gets the user's secrets unless the user let commands use them (S13), so an entry for
// a tool the CLI starts itself comes without the secret values in its environment, unless allowed ("withheld" names
// them; the tool then says what it is missing). The tools Kriya ships keep theirs: the server starts them.

type Entry = Record<string, unknown>;

/** The folder with the commands (`kriya-tool`, `kriya`, and their .cmd for Windows): on every session's PATH. */
export const cliBinDir = (appRoot: string = config.appRoot) => path.join(appRoot, 'bin', 'kriya-cli');

/**
 * At server start: the commands' folder last on this process's PATH, which every session (master, workers, the host
 * workers run on this computer, and their guarded shells: the app's folder is read-only visible there) inherits.
 * Last, so nothing of the user's is shadowed. Windows keeps its `Path` spelling.
 */
export function addCliToPath(env: NodeJS.ProcessEnv = process.env, dir: string = cliBinDir(), platform: NodeJS.Platform = process.platform): string {
  const win = platform === 'win32';
  const key = win ? (Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'Path') : 'PATH';
  const delim = win ? ';' : ':';
  const parts = (env[key] ?? '').split(delim).filter(Boolean);
  if (!parts.includes(dir)) parts.push(dir);
  env[key] = parts.join(delim);
  return env[key]!;
}

/**
 * POSIX shell snippet for a session's env file (sourced AFTER `bash -lc` runs `/etc/profile`): keeps `bin/kriya-cli`
 * last on `PATH` even if the login profile reset `PATH` or an older tmux server didn't inherit it, and defaults
 * `KRIYA_NATIVE_NODE` to Kriya's own Node binary so the shims never fail when `node` isn't on the default PATH.
 */
export function cliPathShellSnippet(dir: string = cliBinDir(), nodeBin: string = process.execPath): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return [
    `_kriya_cli=${q(dir)}`,
    'case ":$PATH:" in *":$_kriya_cli:"*) ;; *) export PATH="${PATH:+$PATH:}$_kriya_cli" ;; esac',
    'unset _kriya_cli',
    `[ -n "$KRIYA_NATIVE_NODE" ] || export KRIYA_NATIVE_NODE=${q(nodeBin)}`,
    '',
  ].join('\n');
}

const SECRETISH = /(TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH_KEY|ACCESS_KEY|SESSION_KEY)/i;

/**
 * The MCP servers of a session as the CLI gets them: Kriya's tools behind the relay (no secret leaves the server),
 * other tools as configured minus the secrets commands may not use. `secrets`: the user's secrets (tools.ts
 * readSecrets); `pass`: the names commands may use (Settings → "Commands may use this", KRIYA_JAIL_PASS_ENV).
 */
export function cliServers(servers: Record<string, Entry>, token: string, secrets: Record<string, string>, pass: string[] = [], repoTools?: string): Record<string, Entry & { withheld?: string[] }> {
  const allowed = new Set(pass);
  const secretValues = new Set(Object.values(secrets).filter((v) => v && v.length >= 4));
  const out: Record<string, Entry & { withheld?: string[] }> = {};
  for (const [slug, e] of Object.entries(servers ?? {})) {
    if (isKriyaToolEntry(e, repoTools)) {
      out[slug] = relayEntry(slug, token);
      continue;
    }
    if (e.type === 'http' || e.url) {
      // An HTTP server's headers may carry a secret: only when it is just the session's own token.
      const headers = (e.headers as Record<string, string> | undefined) ?? {};
      const withheld = Object.keys(headers).filter((k) => !String(headers[k]).includes(token) && (SECRETISH.test(k) || /^authorization$/i.test(k) || secretValues.has(String(headers[k]))));
      out[slug] = { ...e, headers: Object.fromEntries(Object.entries(headers).filter(([k]) => !withheld.includes(k))), ...(withheld.length ? { withheld } : {}) };
      continue;
    }
    const env = (e.env as Record<string, string> | undefined) ?? {};
    const keep: Record<string, string> = {};
    const withheld: string[] = [];
    for (const [k, v] of Object.entries(env)) {
      if (k === 'UPA_TOKEN' || allowed.has(k)) keep[k] = v;
      else if (k in secrets || secretValues.has(v) || (SECRETISH.test(k) && k !== 'UPA_TOKEN')) withheld.push(k);
      else keep[k] = v;
    }
    out[slug] = { ...e, env: keep, ...(withheld.length ? { withheld } : {}) };
  }
  return out;
}

// ---------------------------------------------------------------- the prompt for a "shell" toolset

/**
 * The paragraph a worker whose toolset is "shell" gets instead of MCP tool schemas (054-toolset's hook appends it to
 * the worker rules). One line more where the code graph covers the repo.
 */
export const SHELL_TOOLSET_SNIPPET =
  'Your tools are shell commands. Report with `kriya progress "<one line>"` at milestones, `kriya ask "<question>"` only when blocked on a decision you can\'t make (it waits for the master\'s answer and prints it), and `kriya finish --status done|blocked|failed --summary "…" --verification "…" [--outputs /abs/a,/abs/b]` exactly once at the end (`--summary-file f` for a long one). Other tools: `kriya-tool list`, then `kriya-tool help <server.tool>` and `kriya-tool call <server.tool> --arg value …` (or `--json \'{…}\'`). Approvals work as for any tool: a tool that needs one says so; ask for it, end your turn, and call it again with the approval_id.';

export const SHELL_TOOLSET_CODE_GRAPH =
  'This repo is in the code graph (gortex): ask it before reading files one by one, e.g. `kriya-tool call code-graph.search_symbols --query X` or `kriya-tool call code-graph.get_callers --symbol X` (`kriya-tool list --server code-graph` for the rest; `kriya-tool help` shows their arguments).';

/** The shell toolset's paragraph for a worker: with the code-graph line when it has the code graph. */
export const shellToolsetPrompt = (o: { codeGraph?: boolean } = {}) => (o.codeGraph ? `${SHELL_TOOLSET_SNIPPET}\n\n${SHELL_TOOLSET_CODE_GRAPH}` : SHELL_TOOLSET_SNIPPET);

/**
 * NAT-SHELL1 · Safety net: when a worker session ends without calling `finish`, record a result with status
 * "ended without report" and the session's last output so the master, the Workers view and the timeline always see
 * what happened (if the worker is later resumed and calls `finish`, that real report replaces this one).
 */
export function endedWithoutReportResult(lastOutput: string, detail?: string): { status: 'ended without report'; summary: string; verification: string; outputs: string[] } {
  const out = String(lastOutput ?? '').trim().slice(0, 3000);
  const head = detail ? `Ended without calling finish (${detail}).` : 'Ended without calling finish.';
  return {
    status: 'ended without report',
    summary: out ? `${head} Last output:\n${out}` : `${head} No output was captured.`,
    verification: '',
    outputs: [],
  };
}
