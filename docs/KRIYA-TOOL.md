# `kriya-tool` and `kriya`: Tools and Worker Reporting as Shell Commands (NAT-SHELL1)

`kriya-tool` and `kriya` (`bin/kriya-cli/`) expose a Kriya One session's MCP tools and worker→master reporting channel as plain shell commands. They ship with Kriya One as cross-platform Node shims (Linux, macOS, Windows; no FUSE) and are added last on `PATH` for the master session, every worker, and local host workers.

They exist primarily for **slim-toolset workers** (`toolset: "shell-web"`, legacy alias `"shell"`, NAT-SHELL1): instead of loading dozens of MCP tool schemas (~6–12k prompt tokens for code-graph alone) into the model's context up front, the model gets a shell (+ image reading for vision models + web search/fetch where supported) plus a short prompt snippet (`shellToolsetPrompt`) and discovers or calls Kriya tools on demand.

---

## Commands

### `kriya-tool` — discover and call this session's MCP tools

```sh
kriya-tool list [--server <slug>]
kriya-tool help <server.tool> [--schema]
kriya-tool call <server.tool> [--arg value …] [--json '{…}' | --json-file <file|->]
```

- **`kriya-tool list [--server X]`**: Lists every MCP tool this session may use today (`server.tool — one-line summary`), filtered to the session's role and configured tools. Hidden CLI-only helper verbs (`ask_master_wait`, `kriya_tool_servers`) are never listed.
- **`kriya-tool help <server.tool>`**: Prints the tool's description and readable argument schema (`--schema` prints the raw JSON Schema).
- **`kriya-tool call <server.tool> …`**: Connects once to the owning MCP server, reads the tool's input schema to coerce CLI flags (numbers, booleans, comma-separated or repeated or JSON arrays, JSON objects; `--kebab-case` maps to `snake_case`; CLI flags override `--json` / `--json-file`), calls the tool, and prints text results to stdout.
  - Binary results (images, audio, resource blobs) are saved to `$KRIYA_TOOL_OUT` (default: `<tmpdir>/kriya-tool`, which points into the guard's writable temp directory) and their paths are printed as `[image image/png saved: /path/to/file.png]`.

### `kriya` — worker → master channel (the `upa` trio)

```sh
kriya progress "<one line>"
kriya ask "<question>" [--timeout 30m]
kriya finish --status done|blocked|failed --summary "…" [--summary-file <file|->] \
             [--verification "…" | --verification-file <file|->] \
             [--outputs /abs/a,/abs/b] [--learnings-file <file|->]
```

- **`kriya progress`**: Same semantics as MCP `progress`.
- **`kriya ask`**: Sends the question to the master (`ask_master`) and waits in chunks for the master's reply, printing it to stdout once received and acknowledging delivery. If no answer arrives within `--timeout` (default `30m`; supports `s`, `m`, `h`), it releases the wait and exits with code **3**: the question stays with the master, and the answer arrives as the worker's next turn message when it ends its turn.
- **`kriya finish`**: Same semantics as MCP `finish`. Supports `--summary-file`, `--verification-file`, comma-separated or repeated `--outputs`, and `--learnings-file` (JSON array of strings/`{text, tags}` or blank-line-separated paragraphs).
- Alias: `kriya tool …` is equivalent to `kriya-tool …`.

### Exit codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | Tool or verb returned an error (including approval refusal, rate limit, untrusted-worker refusal) |
| `2` | CLI usage or argument error |
| `3` | `kriya ask` timed out waiting for the master's answer |
| `4` | Missing session token/URL, invalid token, or MCP server unreachable |

---

## Architecture: Same Backend, Zero Drift

The CLI does **not** duplicate approval logic, role filtering, or guard checks. It is a thin MCP client of the very same handlers engines call:

1. **`upa` verbs (`POST /mcp`)**: `kriya-tool` and `kriya` talk Streamable HTTP MCP to `$UPA_API/mcp` (or `$KRIYA_MCP_URL` for host workers) with `Authorization: Bearer $UPA_TOKEN` (or `$HW_TOKEN`). That hits `server/mcp.ts` → `server/verbs.ts callVerb(…, 'mcp')` — identical role filtering, `guard.gateVerb`, `outward_check`, rate limits, untrusted-content wrapping, deadlines, and audit logs.
2. **Other MCP servers (`kriya_tool_servers`)**: The CLI calls the hidden `cliOnly` verb `POST /api/agent/kriya_tool_servers` (never exposed in MCP `tools/list` or callable over MCP) to retrieve the session's configured tool entries (`server/kriyatool.ts cliServers`):
   - **Kriya's built-in tools** (e.g. `web-browser`, `gmail`, `code-graph`): returned as tool-broker relay entries (`server/toolbroker.ts`), so the server spawns the real tool outside the guard with its secrets and `tool-data/` while the shell stays inside the guard.
   - **Custom/user stdio tools**: started inside the shell's guard with secret values stripped unless explicitly allowed in Settings (`KRIYA_JAIL_PASS_ENV`). Any withheld secret names are noted on stderr.
   - **Untrusted workers**: keep `UPA_UNTRUSTED=1` on their read-only tools and remain blocked by `guard.gateVerb` on every verb outside `UNTRUSTED_OK` (`kriya_tool_servers` and `ask_master_wait` are in `UNTRUSTED_OK` so untrusted workers can still list their read-only tools and ask/report).
3. **Blocking ask (`ask_master_wait`)**: A hidden `cliOnly` verb on `server/workers.ts` (and `/hw/mcp` `tools/call` on `server/hosts/hostworkers.ts`) that delegates to `ask_master`, holds the master's reply in memory for the waiting shell until `ack`, and flushes any untaken answer into `w.pending` on `give_up` or turn end (`releaseShellAsk`) so replies are never lost.

---

## Environment, PATH & Guard (S13)

- At server startup, `server/main.ts` calls `addCliToPath()` (`server/kriyatool.ts`), appending `bin/kriya-cli` **last** on `PATH` (preserving Windows `Path` casing and `;` delimiter) so user binaries are never shadowed.
- The POSIX shims (`kriya`, `kriya-tool`) invoke `${KRIYA_NATIVE_NODE:-node} main.mjs …`; the Windows shims (`kriya.cmd`, `kriya-tool.cmd`) invoke `%KRIYA_NATIVE_NODE%` when set, else `node`.
- **S13 token policy (`server/nativeguard.ts`, `server/engineguard.ts`)**: Ordinary guarded shells still scrub `UPA_TOKEN`. Only sessions with a non-full (`slim(spec.toolset)`) toolset pass `shellToken: true` → `passSessionToken: true` on the `shell` guard plan, keeping **only** `UPA_TOKEN` while continuing to scrub `KRIYA_TOOL_TOKEN`, `KRIYA_ENGINE_KEY`, and all user secrets.
- **Local host workers**: `codexhost.ts`, `agyhost.ts`, and `hostworkers.ts` (`startSession`) write `HW_TOKEN` and `KRIYA_MCP_URL` into the session's `0600` env file (read and removed at start). Remote machines joined via `kriya-host` do not bundle Node or `bin/kriya-cli` yet; they continue to use `/hw/mcp` directly unless `kriya-cli` is installed there.

---

## Prompt Snippet for Shell-Toolset Workers

`server/kriyatool.ts` exports the prompt constants used by the shell-toolset hook:

- `SHELL_TOOLSET_SNIPPET`: concise instructions for `kriya progress` / `kriya ask` / `kriya finish`, `kriya-tool list` / `help` / `call`, and the approval flow.
- `SHELL_TOOLSET_CODE_GRAPH`: one extra line pointing workers in indexed repos to `kriya-tool call code-graph.search_symbols` / `get_callers`.
- `shellToolsetPrompt({ codeGraph?: boolean })`: combines them cleanly.

---

## Safety Net: Ended Without Report

When a worker (`server/workers.ts`) or host worker (`server/hosts/hostworkers.ts`) finishes its turn loop without calling `finish` (after reminders are exhausted, or on a fatal turn failure) and has no `result` yet, Kriya records:

```ts
endedWithoutReportResult(lastOutput, detail)
// → { status: 'ended without report', summary: 'Ended without calling finish (…). Last output:\n…', verification: '', outputs: [] }
```

This ensures the Workers view, `worker_status`, and the "How it was done" timeline always show `"ended without report"` along with the last captured output (if the worker is later resumed via `message_worker` and calls `finish`, the real report replaces it).

---

## Evaluation of `openai/mcpfs` (Linux — Documented Only)

We evaluated [`openai/mcpfs`](https://github.com/openai/mcpfs) (OpenAI's experimental Rust project that mounts MCP servers as a read-only Linux filesystem via FUSE 3 or `vhost-user virtio-fs`, exposing tools as executable scripts and resources as files) as an alternative to `kriya-tool`:

| Criterion | `openai/mcpfs` | `kriya-tool` (shipped) |
|---|---|---|
| Platforms | Linux only (FUSE 3 / virtio-fs); macOS requires third-party macFUSE/kext, Windows unsupported | Linux, macOS, Windows (pure Node, already bundled with Kriya One) |
| Native guard compatibility | Blocked inside unprivileged Bubblewrap / Seatbelt / Windows AppContainer guards (no `/dev/fuse` or mount privileges inside shell sandboxes) | Runs cleanly inside every OS guard via loopback HTTP `/mcp` + tool-broker relay |
| Production readiness | Explicitly labeled a developer demo; read-only filesystem with short default call timeouts | Thin MCP client over `@modelcontextprotocol/sdk` using Kriya's own server-side handlers and 20 min tool timeout |
| Extra runtime / daemons | Requires shipping & supervising a Rust FUSE daemon and per-session mount points | Zero extra binaries, daemons, or mount cleanup |

**Conclusion**: `mcpfs` validates the same core thesis (models navigate shell commands and on-demand help far more cheaply than huge upfront MCP tool schemas), but FUSE makes it unsuitable as Kriya One's cross-platform, sandbox-compatible mechanism. `kriya-tool` achieves the same token savings and shell ergonomics across Linux, macOS, and Windows with no FUSE requirement.
