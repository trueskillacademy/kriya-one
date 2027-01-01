# Harnesses: Claude Code, Codex, Antigravity, a local model, and the next one

A **harness** is the coding-agent program a session runs on. A whole agent picks one in the launchpad (**Runs on**:
its master and, by default, its workers; see [The agent's harness](#the-agents-harness-item-46)). A worker
(`spawn_worker`) or a host worker (`spawn_host_worker`) picks one with `harness`:

| harness | program | how Kriya drives it | since |
|---|---|---|---|
| `claude` (default) | Claude Code | interactive TUI in tmux; Stop hook (`stop.json`) ends a turn; status line (`status.json`) gives context %, cost and plan limits | always |
| `codex` | OpenAI Codex CLI | one `codex exec --json` per turn (`codex exec resume <thread> --json` after the first), in tmux; the JSONL event stream ends a turn | item 37, phase 1 (workers); item 46 (whole agents) |
| `agy` | Google Antigravity CLI | one `agy --input-format stream-json --output-format stream-json --print=` per turn (`--conversation <id>` after the first), in tmux, with a HOME of its own; its `result` event ends a turn | item 107 (workers, host workers, whole agents) |
| `local` | Claude Code on your own model | exactly as `claude`, started on the llm service of Settings → Services (an Anthropic Messages endpoint) instead of the Claude plan | item 37, phase 2a |
| `opencode` | OpenCode (anomalyco/opencode, MIT), V2 | one `opencode run --standalone --auto --format json --model kriya/<model>[#effort]` per turn (`--session <id>` after the first), in tmux, its config and XDG folders in the worker's own state folder; always on an open-source engine | EN1 |

Open-source engines (EN1): see [Open-source engines](#open-source-engines-en1).
Shell-command tools & reporting (`kriya-tool` / `kriya`, NAT-SHELL1): see [docs/KRIYA-TOOL.md](KRIYA-TOOL.md).

## The interface

`server/harness.ts` defines what the worker loop (`server/workers.ts`) and the master loop (`server/master.ts`) need
from a session, whatever runs it:

```ts
interface HarnessSession {
  readonly harness: HarnessName;         // 'claude' | 'codex' | 'agy' | 'local'
  readonly name: string;                 // 'w-<id>': the state folder paths.session(name)
  readonly token: string;                // the upa MCP bearer token of this session
  readonly record: SessionRecord;        // durable: conversation/thread id, the turn in flight
  readonly isBusy: boolean;
  readonly tmuxName: string;             // where a person can watch it (tmux -L <socket> attach -t …)
  runTurn(spec, prompt | null, opts): Promise<TurnResult>; // start if needed + send prompt + wait for turn-done
  status(): StatusFile | null;           // context and usage: what the harness reports, null fields = unknown
  view(): Promise<SessionView>;          // idle / working / attention / stopped
  screen(lines?): Promise<string>;       // what it shows (TUI text, or the turn's events rendered as lines)
  interrupt(): Promise<void>;            // stop the turn in progress
  reset(): Promise<void>;                // compact: a fresh conversation next turn (autocompact.ts carries a summary)
  kill(): Promise<void>;                 // stop the session
}
```

| Concern | Claude Code (`server/session.ts`, adapter #1) | Codex (`server/codex.ts` + `server/codexproto.ts`) | Antigravity (`server/agy.ts` + `server/agyproto.ts`) |
|---|---|---|---|
| start | `claude --session-id/--resume …` in tmux, kept running between turns | nothing between turns; each turn is a process in tmux | the same as Codex |
| send prompt | bracketed paste into the TUI | the prompt file on stdin of `codex exec … -` | `prompt.jsonl` (one `{"event":"user",…}` line) on stdin of `agy --input-format stream-json --print=` |
| turn done | Stop hook writes `stop.json` | `turn.completed` / `turn.failed` in `turn.jsonl`, and the exit code in `turn.exit` | the `result` event (`status` `SUCCESS` / `ERROR` …) in `turn.jsonl`, and `turn.exit` |
| status idle/working/attention | the screen (`screen.ts`), the live status line (item 43) | working while a turn runs; never "attention" (exec asks nothing) | the same (`--dangerously-skip-permissions`: print mode asks nothing) |
| context % | status line `context_window.used_percentage` | **unknown** (`null`): Codex reports tokens per turn, not the window | **unknown**: agy's `result.usage` is tokens (input, output, thinking, cache read), not the window |
| plan limits (item 44) | status line `rate_limits`, the 95 % hold, waiting for the reset | **unknown**: no hold; a usage-limit error waits for the time Codex names (else 15 min) and says so in progress | **unknown** (agy's quota is in `/usage`, interactive only): a quota error (`You have exhausted your quota…`, `RESOURCE_EXHAUSTED`, 429) waits for a time it names (else 15 min), said in progress |
| cost | status line `cost.total_cost_usd` | **unknown**; tokens are kept in `status.json` `usage` | **unknown**; tokens (thinking counted as output) in `status.json` `usage` |
| hooks | Stop + status line (`bin/upa-hook`) | none needed | none needed |
| stop | kill the tmux session | kill the tmux session (the exec process) | the same |
| compact | `reset()`: new session id, summary carried | `reset()`: forget the thread id, summary carried | `reset()`: forget the conversation id, summary carried |
| MCP config | `mcp.json` (`--mcp-config --strict-mcp-config`) | `$CODEX_HOME/config.toml` `[mcp_servers.upa]` (`bearer_token_env_var = "UPA_TOKEN"`) | `~/.gemini/config/mcp_config.json` of the session's own HOME (`url` + `headers.Authorization`, 0640 like `mcp.json`) |
| instruction file | `--append-system-prompt` (the worker rules), brief as first prompt | `$CODEX_HOME/AGENTS.md` (the same worker rules), brief as first prompt | `~/.gemini/GEMINI.md` of the session's HOME (a global rule file; past 23 KB, `config/rules/kriya-N.md`), brief as first prompt |
| sign-in | Claude Code's `/login` in the container | Codex's own `auth.json` (`codex login`, device code or API key) in the container's home | agy's own Google OAuth (its TUI: a link, the code pasted back), kept by agy in the real `~/.gemini` (keyring, or its file storage where there is no D-Bus); "signed in" = `agy models` answers |

Unknown values are `null` in every view (`contextPct`, `costUsd`, `rateLimits`), and the panels show "unknown",
never an error. `harnessInfo(name).caps` says which ones a harness has, so a panel can tell "unknown" from "zero".

### One source for the instructions

`server/instructions.ts` holds the worker rules (what `--append-system-prompt` always said) and the protocol section
of the brief. Claude Code gets the rules through `--append-system-prompt` (unchanged), Codex gets them as `AGENTS.md` in
the worker's own `CODEX_HOME` (never in the project folder, so a project's own `AGENTS.md` is untouched), Antigravity
as `GEMINI.md` in the `~/.gemini` of its own session HOME (a global rule file of that HOME, never in the project
folder; a project's own `GEMINI.md` / `AGENTS.md` still apply, as for any agy run there). All get the same brief as
their first prompt, and `brief.md` in the state folder.

## Which engine may be used where

Companion works on the user's computer, a meeting hears strangers, an app's worker belongs to the app. `safeFor(engine,
use)` in `server/enginesafety.ts` says whether an engine may be used there; everything not listed is off, with a reason
the start screens show. An engine is on only where its protection was tried on the real program.

| Engine | Companion (`companion`) | Meeting Coach (`meeting`) | An app (`sdk-app`) | How it is held | Proven how |
|---|---|---|---|---|---|
| Claude Code, local model | on | on | on | Companion: a PreToolUse hook puts every command to `companion_command_check`; the others: `--tools ""` | as before (`companion*.test.ts`, `coach*.test.ts`) |
| Antigravity 1.6.4 and later 1.6, Linux | on | on | on | `server/agylock.ts`: never `--dangerously-skip-permissions`; agy refuses by itself, and Kriya's hook approves one call at a time; its "auto" mode is pinned off; an agent file with only the tools allowed; every event watched | real tries: `test/live/agy-live.sh`; an app's worker also on a stand-in: `test/sdkagy.test.ts` |
| Antigravity elsewhere (macOS, Windows, other versions) | off | off | off | | not tried there |
| Codex 0.166.0, Linux | on | on | on | `server/codexlock.ts`. Companion: `bin/kriya-codex-bridge.mjs` answers Codex's question before every command and file change, after Kriya's check; no answer is a no. The others: `codex exec` with its shell, pictures, web search and extras switched off, a read-only sandbox, only the servers named; every event watched, anything else ends the turn (also a sub-agent, which some models are offered although `multi_agent` is off). An app's worker has Kriya's MCP address alone, where its token gets the app's tools | real tries: `test/live/codex-live-test/`; an app's worker through the whole server only on a stand-in: `test/sdkcodex.test.ts` |
| Codex elsewhere (macOS, Windows, other versions) | off | off | off | | not tried there |
| OpenCode, Pi, Qwen | off | off | off | | |

What no engine is protected from, Claude Code included: Kriya reads the text of a command, not what a script file or a
program does once it runs.

An app's worker is a session with `noTools` and its own `mcpServers`: on a locked engine only those servers can be called
(`upa` is left out), and a server's script has to be in the session's folder, as the native guard hides the rest.

## Codex workers

```
spawn_worker({ name, task, …, harness: 'codex', model: 'gpt-5.5' })      // model: Codex's default when omitted
spawn_host_worker({ name, task, folder, …, harness: 'codex' })           // the launchpad's host, or a joined machine (docs/HOST.md)
```

The worker's state folder (`/agent/state/sessions/w-<id>/`) holds:

| file | what |
|---|---|
| `codex/config.toml` | model, reasoning effort, sandbox/approvals, `[mcp_servers.upa]` + the worker's tools (0640) |
| `codex/AGENTS.md` | the worker rules |
| `codex/auth.json` | a symlink to the sign-in (`~/.codex/auth.json`), made by the session's own shell; Kriya never reads it |
| `codex/sessions/` | Codex's own threads, so `exec resume <thread>` continues the conversation |
| `prompt.txt` | the prompt of the turn in flight (0640, removed when it ends) |
| `turn.jsonl`, `turn.err`, `turn.exit` | the turn's events, its stderr, its exit code |
| `status.json` | `{ harness: 'codex', thread_id, model, usage }` (the adapter writes it; no context or plan fields) |

A turn is `cd <folder>; codex exec --json --skip-git-repo-check [resume <thread>] - < prompt.txt`, run as the session
user in tmux (so it survives a server restart and a person can attach). Everything else is in `config.toml`: the
command line carries no secret and no instructions. In the container the sandbox is the container
(`sandbox_mode = "danger-full-access"`, `approval_policy = "never"`). On the host a Codex host worker runs with
`sandbox_mode = "workspace-write"` (its folder and extra folders writable, network on) unless the brief's approval
lifts `delete-outside-folder`, or the sandbox can't start on that machine (bubblewrap without unprivileged user
namespaces, as Ubuntu 24.04+ ship: checked with `codex sandbox … -- true` at the spawn on the launchpad's host, by
Kriya Host on a joined machine): then it runs with `danger-full-access` and its progress and report say "running
without Codex's sandbox (it can't start on this machine)". Claude Code's per-command deny rules (sudo, `systemctl … controlpanel`) have no Codex
equivalent, so those guard rails are the brief's rules plus the sandbox.

Messages from the master mid-turn wait in the worker's queue and are the next turn's prompt (Codex exec takes no
input mid-turn), exactly like a Claude worker's messages between turns.

Errors show plainly:

| what happens | the worker | the master's inbox |
|---|---|---|
| no Codex sign-in | refused at `spawn_worker` when the server can tell, else stalled at once | "Codex is not signed in for this agent: sign in to Codex in Settings → Providers" |
| sign-in expired / 401 | stalled | the same, with Codex's message |
| usage limit | waits (`waiting for reset (HH:MM)`), progress line with Codex's message | nothing until it continues |
| other failure | stalled | Codex's error message and the end of stderr |

### Sign-in (per agent, by its owner)

Settings → Providers lists each agent with its Claude and Codex sign-in. The owner signs an agent in to Codex with
their own ChatGPT account (`codex login --device-auth` in the agent's container: a URL and a one-time code to enter at
OpenAI) or with an OpenAI API key (`codex login --with-api-key`, the key on stdin through `docker exec -i`: never on a
command line, in a log or in Kriya's files). Codex keeps it in `/home/agent/.codex/auth.json`, the agent's own home:
one login per agent, never pooled. Host workers on the launchpad's host use the host's own Codex login (as they use
the host's Claude login).

### The image

Codex CLI is **not** in the default agent image. It is installed on first use into `/home/agent/.npm-global` (the
agent's home, so it survives recreates): by the sign-in flow, or by the first Codex turn if it is still missing. An
image with Codex built in: `docker build --build-arg WITH_CODEX=1 …`. The size change: none by default; with
`WITH_CODEX=1` the platform package adds about 410 MB on arm64 and 455 MB on amd64 (`@openai/codex@0.166.0`, its
unpacked npm size; one native binary per platform).

## Antigravity workers (item 107)

```
spawn_worker({ name, task, …, harness: 'agy', model: 'Gemini 4 Hydrogen (High)' })  // model: agy's default when omitted
spawn_host_worker({ name, task, folder, …, harness: 'agy' })                         // the launchpad's host, or a joined machine
```

A whole agent can run on it too (**Runs on → Antigravity**, item 46): its master and, by default, its workers.

### What agy offers headless (researched on agy 1.5.16, linux arm64, 25 Nov 2026)

Checked by running the binary (`agy --help`, `agy mcp add --help`, print runs without a sign-in, its TUI in tmux), its
built-in docs (`~/.gemini/antigravity-cli/builtin/skills/…`), `agy changelog` and antigravity.google/docs/cli.

| question | answer |
|---|---|
| non-interactive mode | `agy -p` / `--print` runs one prompt and exits. `--output-format text\|json\|stream-json`; `--input-format stream-json` reads NDJSON user messages from stdin, one turn each, and needs `--output-format stream-json`. The prompt then comes only from stdin, so Kriya passes `--print=` (an empty `-p` argument: `-p` takes the next word as the prompt otherwise). |
| events | NDJSON, every line `{"event": X, X: {…}}`: `init` (`conversation_id`, `cwd`, `tools`, `permission_mode`, `model`), `step_update` (`step_index`, `state` ACTIVE/DONE, `step_type` `user_input` / `agent_response` / `tool` / `checkpoint`, `text_delta`, `tool_name`, `tool_info` {name, parameters, output, error}), `result` (`conversation_id`, `status` SUCCESS / ERROR / CANCELED / INTERRUPTED …, `response`, `error`, `usage` {input, output, thinking, cache_read, total tokens}, `finished_reason`). Exit 0 on success, 1 on a failed run, 2 on a usage error. |
| resume | `--conversation <id>` (alias `-r`, `--resume`) continues a conversation by the `conversation_id` of the last run; `-c` the most recent one. Conversations live in `~/.gemini/antigravity-cli`. |
| MCP servers | `~/.gemini/config/mcp_config.json` (`{"mcpServers": {name: {url, headers} \| {command, args, env}}}`; `agy mcp add` writes it), or a workspace's `.agents/mcp_config.json`. No flag or environment variable points elsewhere. Streamable HTTP is supported (not the legacy SSE). |
| instructions | rule files: `GEMINI.md` / `AGENTS.md` (and `.agents/…`) from the folder up to the repository root, and global ones in `~/.gemini/GEMINI.md`, `~/.gemini/AGENTS.md`, `~/.gemini/config/rules/*.md` (these need `trigger: always_on` front matter). 24 000 bytes per file, 20 000 tokens for all rules. No `--append-system-prompt`. |
| config directory | **everything is under `$HOME/.gemini`** (`config/` and `antigravity-cli/`); no `CODEX_HOME`-like variable (`ANTIGRAVITY_APP_DATA_DIR`, `ANTIGRAVITY_GEMINI_DIR`, `JETSKI_APP_DATA_DIR` change nothing). |
| unattended runs | `--dangerously-skip-permissions` (`permission_mode: always-proceed`): no prompts; a tool that would need an approval in print mode is otherwise soft-denied. `--sandbox`: the terminal sandbox (namespaces on Linux). `--mode accept-edits\|auto\|plan`. `--effort low…max`, `--model <label>` (`agy models` lists them; an unknown one exits 1 with `invalid model selection`). `--add-dir` adds workspace folders. `AGY_CLI_DISABLE_AUTO_UPDATE=true` stops the self-updater. |
| sign-in | Google OAuth from the TUI: `Select login method → Google OAuth`, a link to accounts.google.com, then the code Google shows pasted back (no timeout in the TUI; 60 s in a print run with a terminal). 1.5.28+ also has `agy login` (`--no-browser`: the link printed, the code read from stdin; `--status`: exit 0 when signed in). The TUI opens the browser by itself (the OS launcher: `xdg-open`, `open`, `rundll32 url.dll,FileProtocolHandler` on Windows; `BROWSER` is ignored), so Kriya signs in with `agy login --no-browser` when the build has it and opens the link itself (NAT-WIN5). Kept in the OS keyring (Windows Credential Manager: generic credential `gemini:antigravity`), or in agy's own file storage where there is no D-Bus (containers, headless hosts) or with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`. Also `GEMINI_API_KEY` with `"modelProvider": "gemini"`, or `AGY_ADC_AUTH=true` (Google Cloud ADC); Kriya offers only the Google sign-in. |
| no sign-in, no terminal | at once: stderr `Error: authentication required. Run 'agy' to log in, then retry.`, a `result` with `status: "ERROR"`, `error: "authentication failed or timed out"`, empty `conversation_id`, exit 1. `agy models`: `Error: Please sign in to view available models…`, exit 1. |
| usage limits | not reproducible without a sign-in; the binary's own texts: `You have exhausted your quota on this model.`, gRPC `RESOURCE_EXHAUSTED`, HTTP 429 (agy retries waits of up to 4 minutes itself). A failed run reports them as `result.error`. Quota and reset times are in `/usage` (`agy -p /usage`), not in a turn's events. |
| context, cost | not reported: tokens only. |

So agy is driven like Codex (a structured event stream per turn), not like Claude Code's TUI.

### How Kriya runs it

The worker's state folder (`/agent/state/sessions/w-<id>/`, or the host worker's) holds:

| file | what |
|---|---|
| `agy/` | the session's own **HOME** for agy (0700 on a host) |
| `agy/.gemini/config/mcp_config.json` | `upa` (the panel's `/mcp`, or the launchpad's `/hw/mcp`, with `Authorization: Bearer <this session's token>`) and the worker's tools; 0640 (0600 on a host), rewritten before every turn |
| `agy/.gemini/GEMINI.md` | the worker rules (`workerInstructions('agy')`), or the master's CLAUDE.md with its includes inlined; `config/rules/kriya-N.md` beyond 23 KB |
| `agy/.gemini/<everything else>`, `agy/<everything else>` | symlinks to the real home's entries (`/home/agent`, or the host user's): the sign-in and conversations in `~/.gemini/antigravity-cli`, `settings.json`, and what the agent's own commands need (`~/.ssh`, `~/.gitconfig`, `~/.npm-global` …). Made by the turn's shell before agy starts; Kriya never reads them. **Windows (NAT-WIN4):** no links at all (a process kriya-win-guard starts may not cross a junction the server made: "untrusted mount point", ERROR_UNTRUSTED_MOUNT_POINT): copies of the top-level files of `~/.gemini/antigravity-cli` (the file sign-in `*oauth-token`, `installation_id`; no csrf token), `~/.gemini/settings.json` and `~/.gitconfig`, made before every start (agy.ts `prepareAgyHome`, the probe's too); a token agy refreshed goes back after the turn (`syncAgyHomeBack`), a sign-out removes the copies; conversations stay in the session's own folder. |
| `prompt.jsonl` | the prompt of the turn in flight as one stream-json user message (0640, removed when it ends) |
| `turn.jsonl`, `turn.err`, `turn.exit` | the turn's events, its stderr, its exit code |
| `status.json` | `{ harness: 'agy', session_id: <conversation>, model, usage }` |

A turn is `cd <folder>; AGY_CLI_DISABLE_AUTO_UPDATE=true HOME=<state>/agy agy --output-format stream-json
--input-format stream-json --dangerously-skip-permissions [--model M] [--effort E] [--sandbox --add-dir D…]
[--conversation <id>] --print= < prompt.jsonl`, as the session user in tmux. Only agy's HOME is the session's: the
shell commands agy runs see that HOME too, which is why every other entry links to the real one (a file a command
creates directly in `~` stays in the session HOME). In the container the sandbox is the container; a host worker runs
in agy's terminal sandbox with its extra folders added to the workspace, unless the brief's approval lifts
`delete-outside-folder`. The CLI auto-updates itself in normal use; Kriya's turns don't (a pinned protocol), and the
first-use install is the pinned build.

Errors show plainly, like Codex's:

| what happens | the worker | the master's inbox |
|---|---|---|
| no sign-in (agy says so before the model sees the prompt) | stalled at once; a host worker is refused at spawn once `agy models` said so within the minute | "Antigravity is not signed in for this agent: sign in to Antigravity in Settings → Providers" with agy's line |
| quota | waits (`waiting for reset (HH:MM)`, 15 min unless agy names a time), progress line with agy's message | nothing until it continues |
| agy missing (host) / install failed (container) | stalled | "Antigravity CLI is not available: …" |
| other failure | stalled | agy's error message and the end of stderr |

### Sign-in (per agent, by its owner)

Settings → Providers shows **Antigravity · signed in / not signed in / unknown** beside Claude and Codex. "Signed
in" is what `agy models` says, asked in the agent's container (`docker exec`, at most once a minute; a stopped agent
reads "unknown"). **Sign in to Antigravity… → Sign in with Google** starts `agy` (its TUI) in a tmux session
(`agy-login`, socket `kriya-signin`) in the container, presses Enter for *Google OAuth* and shows the link. The owner
signs in with their own Google account and pastes the code Google shows into the box: it reaches agy through
`tmux load-buffer` on stdin (never a command line, a log or a Kriya file), agy keeps the sign-in in
`/home/agent/.gemini` (one per agent, never pooled), and the page asks `agy models` until it answers. Sign out is
agy's own `/logout`, typed into its TUI. Host workers use the host's own agy sign-in: the same flow for an admin, run
as the launchpad's user (`LP_HOST_AGY_BIN`, default `~/.local/bin/agy`, else `agy` on PATH; `LP_HOST_AGY_HOME`).

### The image

agy is **not** in the default agent image. It is installed on first use into `/home/agent/.local/bin/agy` (on the
agent's PATH, in its home so it survives recreates): by the sign-in flow, or by the first agy turn. Kriya installs the
official installer's own download, pinned (`AGY_BUILD` 1.5.16-5250855658717184, the `.tar.gz` of its manifest,
checked against its sha512), not the moving `install.sh`. An image with agy built in: `docker build --build-arg
WITH_AGY=1 …` (into `/usr/local/bin/agy`). The size change: none by default; with `WITH_AGY=1` one static binary of
258 MB on arm64 and 275 MB on amd64 (downloads of 88 MB and 97 MB).

## Local workers (Claude Code on a local model)

```
spawn_worker({ name, task, …, harness: 'local' })                         // model: the llm service's, unless named
spawn_host_worker({ name, task, folder, …, harness: 'local' })            // the launchpad's own host only
```

`local` is the Claude Code adapter, unchanged (`server/local.ts` subclasses `Session`; the host worker path in
`launchpad/server/hostworkers.ts` is the Claude one): the same tmux session, Stop hook, status line, screen reading,
MCP config, permission rules and worker rules. What differs is the environment it starts with
(`server/localproto.ts`, shared by both):

| variable | value |
|---|---|
| `ANTHROPIC_BASE_URL` | the llm service's URL (Claude Code appends `/v1/messages`) |
| `ANTHROPIC_AUTH_TOKEN` | the service's token if it has one, else `local-no-key` (a dummy; a local server ignores it) |
| `ANTHROPIC_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL` | the model: the worker's `model`, else the service's |
| `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU,FABLE}_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL` | the same model, so no alias or subagent falls back to a Claude model |
| `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` | empty |
| `CLAUDE_CONFIG_DIR` | `<state folder>/claude-local`: a Claude Code home of its own, with **no login** in it |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | `1`: no telemetry, error reports or update checks to Anthropic |
| `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` | `1`: no beta fields in requests (a gateway or local server may answer 400 to one it doesn't know) |

So **nothing uses the Claude plan**: the session's Claude Code home has no credentials (the agent's or host's own
`~/.claude` login is never in reach), the credential variables are blank, and every request goes to the llm service.
The variables go in the session's env file (0640 in the container, 0600 on the host), which its shell reads and removes
before `claude` starts: none of them is on a command line (`claude`'s argv has `--model <name>` as for any worker, and
tmux's command line has only the path of that file). The session's shell also seeds `claude-local/.claude.json`
(onboarding done, the work folder trusted), so a fresh home starts straight at the input box.

What a panel shows: provider **Local · <model>**; cost and context **unknown** (the status line's numbers are Claude
Code's estimates for Claude models: its cost table, and a 200k window for a model it doesn't know); no plan limits,
so no item 44 hold and no wait for a reset. Without an llm service, or one without a model, `spawn_worker` and
`spawn_host_worker` refuse with "no local model: add an llm service (its URL and model) in Settings → Services".

### The llm service

Settings → Services, kind **llm** ("local LLM"): a host and port (scheme and path too), optionally a token, and its
**models**: **Fetch models** GETs `<url>/v1/models` through the launchpad (OpenAI and Anthropic `{"data": [{"id"}]}`,
or `{"models": [{"name"}]}`; an error says unreachable, refused, not JSON, no list or a wrong token) and the owner
ticks the models to offer and picks the default (`model`, always `models[0]`; typed by hand when the server has no
list). The service keeps `models` (offered), `available` (what the server last listed) and `fetchedAt`; **Refresh
models** (`POST /api/services/<id>/refresh-models`) fetches again and updates `available` only, so a model an agent
runs on is never dropped by a refresh. An entry from before item 46 (one `model`) reads as `models: [model]` and
`migrateLlmModels()` writes that back once when the launchpad starts. Like the vision services: several may exist and one is the default (the one local workers use); per agent it
can be turned off. It reaches the agent as every service does: in `run/services.json` (with `model`), and its
host:port in the agent's firewall (`UPA_ALLOW_DESTS`, or `UPA_HOST_PORTS` when it is on this machine): a restart
of the agent applies a new address. A host worker reaches it from the host (`host` = 127.0.0.1). Nothing is seeded;
the server must speak the Anthropic Messages API (`POST /v1/messages`, streaming, tool use): vLLM, llama.cpp's
server, LiteLLM or another proxy in front of the model. Its **Test** GETs the health path, and when that path
answers 404/405, sends a one-token `/v1/messages` ping with the model. Settings → Providers shows the default llm
service as **Local · <model>** with that check (reachable, and how fast, or the error). It is for the install's owner
and the owner's agents: there is no per-person sign-in or sharing.

For example: `http://10.0.0.20:8186` (the model server on a GPU box on the LAN), added by hand in Settings → Services.

### Which jobs suit it

A local model is slower and weaker than Claude at planning, and its context is shorter. Give it **bounded,
mechanical** jobs with a clear finish line: rename or reformat across files, apply a known fix in many places,
write tests to a given pattern, convert data, summarize logs, run a script and report. Keep architecture, debugging
across a codebase and anything ambiguous on `claude`.

Caveats:
- **Tool calling** is the model's: a model or server that emits malformed tool calls stalls the worker (it never
  calls `finish`; after the reminders it is reported stalled). Use a model trained for tool use (e.g. Qwen3-Coder,
  gpt-oss) and a server whose Anthropic endpoint supports `tools` and streaming.
- **Context**: Claude Code assumes 200k tokens for a model it doesn't know and compacts at that size; a model served
  with a smaller window fails earlier with a context error from the server. Keep briefs and folders small, or serve
  the model with a large window. (Claude Code also reads `CLAUDE_CODE_AUTO_COMPACT_WINDOW`; Kriya doesn't set it.)
- **Speed**: one GPU serves one model; several local workers at once queue on it.
- Thinking (`effort`) is passed as for Claude; a server that doesn't support it ignores it.

### In Kriya One (no launchpad)

Kriya One has its own service registry (`server/oneservices.ts`, [kriya-one/SERVICES.md](kriya-one/SERVICES.md)):
Settings → **Models & services** → **Services** adds the llm service by its address (or the assistant does, with
`service_add`, after the user's approval). Adding probes it: `GET /v1/models` (its models; the context window when
the server says it: vLLM's `max_model_len`, Ollama's `/api/show`), then a one-token `POST /v1/messages` and, when that
404s, `POST /v1/chat/completions`. Only an endpoint that answers `/v1/messages` (`api: 'anthropic'`: Ollama ≥ 0.14,
llama.cpp's `llama-server`, vLLM, or a LiteLLM proxy) can run the `local` harness; an OpenAI-only one is kept but
refused for workers and the engine, and the card says what to put in front of it. A context under 32k is warned.

**Local models** (the card) chooses what the model is for (`.one/models.json`, `server/onemodels.ts`):

| Use it for | what happens |
|---|---|
| workers when asked (default) | the master may `spawn_worker({harness: 'local'})`; its CLAUDE.md says so, with the model's name |
| all workers by default | `spawn_worker` without `harness` runs `local` (on `workerService`); the master passes `harness: 'claude'` for Claude |
| the main agent | the engine **Local model** (Settings → Assistant → Engines, `id: 'local'`, its `service` and `model`): `one.json`'s engine, which `config.ts oneEngine()` reads at start (`masterHarness: 'local'`, `masterLlmService`, `masterHarnessModel`); switching restarts Kriya One |

Claude Code takes one base URL and one credential per process, so a session is either on the Claude sign-in or on
the local endpoint, never both, and the subagents inside a session can't switch provider: Kriya's answer is per
session (the master on Claude and a worker on `local`, or the master itself on `local`). Anthropic doesn't support
non-Claude models in Claude Code: quality depends on the model's tool use.

## Open-source engines (EN1)

An **engine** = a harness × a model endpoint you run (`server/ossengines.ts`; Settings → Assistant → Engines → Open
source). The endpoints are the llm services of Models & services (one registry, two views: "My models"); the key stays
with the service tokens and reaches only the harness's environment (`KRIYA_ENGINE_KEY`, or Claude Code's
`ANTHROPIC_AUTH_TOKEN`). Engine ids are `<harness>·<model>` (`opencode·inkling-2-mini`), a named variant adds
`·<name>`; `spawn_worker({engine})` and the per-kind worker defaults take them, `list_engines` lists them.

| Harness | On an endpoint | Needs | Settings | Assistant? |
|---|---|---|---|---|
| Claude Code | `local` (localEnv: ANTHROPIC_BASE_URL without `/v1`) | Anthropic Messages (`/v1/messages`) | effort | yes (the Local model engine) |
| Codex 0.166 | its own `CODEX_HOME/config.toml`: `model_provider = "kriya"`, `[model_providers.kriya] base_url, wire_api = "responses", env_key`, `web_search = "disabled"` | OpenAI **Responses** (`/v1/responses`): `wire_api = "chat"` is refused since early 2026 | reasoning effort | workers only |
| OpenCode 2.4.4 | `opencode.json`: provider `kriya` (`@ai-sdk/openai-compatible`, or `@ai-sdk/anthropic`), `apiKey: "{env:KRIYA_ENGINE_KEY}"` | OpenAI Chat Completions (or Anthropic Messages) | temperature, reasoning effort (a variant) | workers only |

- OpenCode is not in the image: Download installs `@opencode/cli@<OPENCODE_VERSION>` from npm into the home volume
  (`engineinstall.ts`, on demand only; Uninstall too). V2 calls MCP tools in "code mode": one `execute` tool runs a
  script calling `tools["<server>"].<tool>(…)`; `OpenCodeParser` counts those calls per server (and V1's
  `<server>_<tool>` tools).
- Codex and OpenCode engines get the code graph (gortex, `code-graph`) as an MCP server; the worker's folder is
  tracked first (one `gortex track` at a time) and the brief waits for it. gortex's `run.sh` unsets the XDG folders,
  which an OpenCode worker points at its own (else gortex sees no daemon: "repository not tracked").
- 0.4.14: on a joined machine every engine (Claude Code included) gets `kriya-host gortex-mcp` as `code-graph` when
  Kriya Host installed gortex (`harnessSetup.gortexSetup`) and a repo is selected for the code graph; a gortex the
  user installed on PATH is no longer used. Only a checkout of a selected repo is tracked there
  (docs/kriya-one/CODE-TOOLS.md).
- Test (per engine) runs a tiny real prompt through the harness (`claude -p`, `codex exec --json`, `opencode run`) and
  learns whether the endpoint answers the Responses API.
- Removing a model deletes its engines (the confirm names them) and the worker defaults on them.
- **Pi context window (NAT-PI1):** when the model service's probe learns its context window (e.g. `1,048,576`), Kriya
  writes that `contextWindow` into Pi's `models.json` instead of the `131072` fallback (both inside Kriya One and on
  machines joined with Kriya Host).

## Worker toolset

A worker's **toolset** (`server/toolset.ts`, NAT-SHELL1) controls which tools its model is declared (applies to workers
only; the assistant keeps all its tools):

- `full` (default): what every harness gives today.
- `shell-web` (**Shell + image + web**; legacy `"shell"` resolves here): a shell tool, **one image-viewing tool when
  the model sees images** (from the service's probed capabilities — `architecture.input_modalities`, `supports_vision`,
  or Ollama `/api/show` `capabilities`; unknown or text-only models get no image viewer), **web search + fetch** where
  the harness provides them, and Kriya's worker essentials (`progress`, `finish`, `ask_master`). File, skill, subagent
  and other MCP tools are reached through the shell or left out.
- Custom…: any subset of Kriya's generic tool names (`shell`, `image`, `read`, `edit`, `write`, `search`, `web`),
  mapped to each harness's own tool names, plus the essentials.

Set it **per engine** in **Settings → Assistant → Engines** (signed-in engines and open-source engines) and **per
worker** with `spawn_worker({…, toolset: "shell-web"})` or `spawn_host_worker({…, toolset: "shell-web"})` (legacy
`toolset: "shell"` is accepted and resolves to `"shell-web"`; a worker's own `toolset` overrides the engine's). It is
stored on the worker and shown on its card as **Tools the model got**.

| Harness | Support | How Kriya applies `shell-web` (Shell + image + web) |
|---|---|---|
| **Claude Code** (`claude`, `local`) | Supported | `--tools "Bash,Read,WebSearch,WebFetch"` (`Read` only when vision is on; else `"Bash,WebSearch,WebFetch"`), `--strict-mcp-config` with only `upa` (no other MCP servers, no `--plugin-dir`), slim `permissions.allow`, and env `CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT=1`, `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS=1`, `CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS=1`, `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`. Never `--bare` (which drops OAuth sign-in). |
| **Pi** (`pi`) | Supported (no built-in web tool) | `--tools bash[,read],mcp__upa__progress,mcp__upa__finish,mcp__upa__ask_master` with `-ns -nc` (keep `-na`), `settings.json` `defaultTools`, `mcp.json` with only `upa` (`exposure: "hidden"`, `toolExposure` direct for the three essentials), and `models.json` `input: ["text", "image"]` only when vision is on. Pi 1.8.0 has no built-in web search/fetch tool; workers use shell commands for web and the card/UI states this plainly. |
| **Qwen Code** (`qwen`) | Supported | `settings.json` `tools.core: ["run_shell_command"[, "read_file"], "web_search", "web_fetch"]` and only `upa` in `mcpServers` with `includeTools: ["progress", "finish", "ask_master"]`. |
| **Codex** (`codex`) | Not supported (opt-in soft steering) | No CLI tool allow-list: shows `shell toolset not supported on Codex: it runs with its full tools` and falls back to full. Optional NAT-SHELL2 soft steering tick-box prefers shell + reading images + web via system instruction. |
| **Antigravity** (`agy`) | Not supported (opt-in soft steering) | No CLI tool allow-list: shows `shell toolset not supported on Antigravity: it runs with its full tools` and falls back to full. Optional NAT-SHELL2 soft steering tick-box prefers shell + reading images + web via system instruction. |
| **OpenCode** (`opencode`) | Not supported (opt-in soft steering) | No CLI tool allow-list for `run`: shows `shell toolset not supported on OpenCode: it runs with its full tools` and falls back to full. Optional NAT-SHELL2 soft steering tick-box prefers shell + reading images + web via system instruction. |

On a non-full toolset, Kriya's own `upa` MCP server (`server/mcp.ts`, `server/verbs.ts`, and `/hw/mcp` for host
workers) lists and allows only `progress`, `finish`, and `ask_master`, and the worker's standing rules add the
shell-toolset paragraph (`shellRulesLine` in `server/toolset.ts` + `shellToolsetPrompt` in `server/kriyatool.ts`,
including the `code-graph` hint only when the repo is indexed). The worker's authorized tools stay on `w.tools` (never
declared in the model's MCP config) and are reached from its shell via `kriya-tool` (`list` / `help` / `call`) and
`kriya` (`progress` / `ask` / `finish`) through the same server-side tool broker and approval checks
([docs/KRIYA-TOOL.md](KRIYA-TOOL.md)).

## The agent's harness (item 46)

An agent's settings carry `harness: { name: 'codex' | 'agy' | 'local', model?, service? }` (absent = Claude Code). New
agent and Agent settings → Models offer it as **Runs on**: Claude Code, Codex (a model field, empty = Codex's default),
Antigravity (a model field: agy's model label, e.g. `Gemini 4 Hydrogen (High)`, empty = its default) or Local (a dropdown of every model the enabled llm services offer, "model · endpoint name", from `GET /api/agents`'s
`defaults.llmModels`). It is a container setting: a change shows "Restart needed" and applies at the next start, when
compose passes `UPA_MASTER_HARNESS`, `UPA_MASTER_HARNESS_MODEL` and `UPA_MASTER_LLM_SERVICE`. The chosen llm service
is always in the agent's `run/services.json` and its firewall (`UPA_ALLOW_DESTS`, or `UPA_HOST_PORTS` on this
machine), even when the agent's Services override says "off". A local, Codex or Antigravity agent needs no Claude sign-in
for its panel to open.

In the agent, `master.ts` makes its session with `newHarnessSession(config.masterHarness, 'master', service)` and
drives it only through `HarnessSession`:

| what the master relies on | Claude Code | local | Codex | Antigravity |
|---|---|---|---|---|
| start | warmed up at boot (`ensure` + `waitReady`) | the same, with the local env | none: a process per turn | the same |
| instructions | `CLAUDE.md` in `master/` | the same | `$CODEX_HOME/AGENTS.md` = `agentsMd()`: the same text, `@memory/MEMORY.md` and `@INSTRUCTIONS.md` inlined | `~/.gemini/GEMINI.md` of its session HOME = the same `agentsMd()`, split into `config/rules/kriya-N.md` past agy's per-file cap |
| the inbox prompt loop, the reply (final text, `SAY:` line), `say`, canvas, approvals | ✓ (MCP) | ✓ | ✓ (`[mcp_servers.upa]`) | ✓ (`mcp_config.json`) |
| watchdog turns (silent on `WATCHDOG_OK`) | ✓ | ✓ | ✓ | ✓ |
| compact / clear | `reset()`: new session id + summary | the same | `reset()`: forget the thread, summary carried | `reset()`: forget the conversation id, summary carried |
| auto-compact | at the threshold | skipped: the context % is unknown (`caps.contextPct`) | skipped | skipped |
| busy detection (item 43) | ✓ | ✓ (the Claude adapter) | the turn process | the turn process |
| plan limits (item 44) | ✓ | none (`rateLimits: null`) | none; a usage-limit message is the reply | none; a quota message is the reply |
| the user's message mid-turn (server/sendnow.ts) | into the running turn, at its next step | the same | next turn; the panel's header says so (`midTurn`) | the same |
| signed out | "Claude Code is not signed in" | n/a (no login used) | Codex's sign-in message; the message is kept | Antigravity's sign-in message; the message is kept |

`masterView()` adds `harness`, `harnessLabel` ("Claude", "Codex · <model>", "Antigravity · <model>", "Local ·
<model>") and, for Codex and Antigravity, `midTurn`; the panel header shows the label and "ctx unknown" where the harness can't say. When the harness changes
(`state.masterHarness` differs at start) the master starts a new conversation (new ids) whose first prompt carries the
last messages, as after a compaction. Workers default to the agent's harness: a local agent's workers run on its
endpoint (`Worker.llmService`) and model, a Codex or Antigravity agent's on its model; `harness` on `spawn_worker` still overrides,
and a Claude alias (`sonnet`) given to a non-Claude worker means its default model. Host workers keep their own
default (`claude`): they run on another machine with its own logins.

## Adding a harness

1. **Protocol module** (`server/<name>proto.ts`): pure functions only, so the launchpad can import it too: render its
   config (MCP servers with the upa bearer token from an env var, model, instructions file), the turn command, and a
   parser from its event stream to `{ threadId, text, error, usage, tools }`. Prefer a structured stream (JSON
   events, an RPC mode) over reading the terminal.
2. **Session class** (`server/<name>.ts`) implementing `HarnessSession`: start a turn in tmux through `tmux.ts`
   (`newSession`, the env file, so no secret is on a command line), follow its events, write `status.json` with what
   it knows (leave the rest out: unknown).
3. **Register it** in `server/harness.ts` (`HARNESSES`, `harnessInfo`, `newHarnessSession`) with its capabilities.
4. **Fake binary** in `test/fixtures/fake-<name>.mjs` speaking the same event protocol, and a test like
   `test/codex-worker.test.ts`: brief → progress → finish → the master's inbox, ask_master, a mid-turn message,
   stop, a limit error, a missing sign-in.
5. **Sign-in**: `launchpad/server/providers.ts` gets an entry (status check by file presence, or by asking the CLI
   when its storage can't be seen, as for agy; the login flow in the container, never reading the credential).
6. **Image**: optional layer (`WITH_<NAME>=1`) or install on first use; say the size.

Antigravity (item 107) followed these steps: `agyproto.ts` / `agy.ts` / `launchpad/server/agyhost.ts`,
`test/fixtures/fake-agy.mjs` with `test/agy-worker.test.ts`, `test/master-agy.test.ts`,
`launchpad/test/hostworkers-agy.test.ts`, and the manual check on a signed-in machine, `scripts/agy-e2e-check.mjs`.
A CLI with no config-dir variable gets a HOME of its own whose other entries link to the real one (`turnScript`).

A local model needs no new harness when its server speaks the Anthropic Messages API: that is `local` above. For an
OpenAI-compatible base URL there is `opencode` (EN1); Goose would be another harness of its own, on the same llm service.
