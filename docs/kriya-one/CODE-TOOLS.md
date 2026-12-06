# Code tools in Kriya One (Graphviz, Web DevTools, gortex)

Settings → **Code & files** → **Code tools**. Each tool is a setting: on, Kriya installs it and the assistant uses it.
Server: `server/onecodetools.ts`; card: `web/one/cards/codetools.js`; routes `/api/one/codetools*`.

## Diagrams with Graphviz (on by default)

Graphviz (`dot`, EPL-1.0) is in the Kriya One image (`docker/one.Dockerfile`, with poppler-utils for file search:
+17.7 MB together). The setting only controls the line in the master's CLAUDE.md ("## Code tools") that tells it to
write DOT and render `dot -Tsvg … -o /shared/Outputs/<name>.svg`. Setting key `codetools.graphviz` (approval none).

## Web DevTools: a clean test browser with Chrome DevTools (off by default; on = workers only)

Google's [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) (Apache-2.0), pinned at
**1.15.0** in `package.json` (exact version, sha512 in `package-lock.json`), installed with the image's
`node_modules` at build time. The built-in tool `tools/web-devtools` (opt-in: `"optIn": true`, `"master": false` in
its manifest; `server/tools.ts` loads it only when the setting is on and never gives it to the master). Setting key
`codetools.devtools`: `off` (default, also for a 0.4.13 `codetools.json`, which has no key) or `workers` (approval
ask: the assistant can propose it, the user switches it). On: every new worker (also one doing a release check of a
web app) gets it by default; the master's CLAUDE.md says to give web work to workers and have them audit with it.
Why not the master or always on: its 33 tools are ~30 KB of schema (~8k tokens) in every session that has it.

What a worker gets: performance traces with LCP (and its breakdown), CLS and the trace insights
(`performance_start_trace({reload: true, autoStop: true})`, `performance_analyze_insight`), console messages,
network requests, Lighthouse, screenshots and snapshots, clicks and form filling, JS evaluation in the page, heap
snapshots, and CPU / network / device emulation (`emulate`). Notes for the agents: the manifest's description
(`reference/tools/web-devtools.md`) and the MCP `initialize` instructions the relay adds.

### Isolation (SEC1)

| Layer | What it does | Where |
|---|---|---|
| Its own user `kriya-devtools` | own group, **not** in group `agent`: none of the agent's files, the vault (`.one`, upa 0600) or the web browser's profile (kriya-browser 0700) by permissions | `docker/agent.Dockerfile` (`DEVTOOLS_UID=992`) |
| One sudo target | `agent` may run only `tools/web-devtools/bin/kriya-devtoolsd` as it (`env_reset`; the script starts from `env -i`, takes one argument: a session key) | sudoers `kriya-devtools` |
| The command jail with its own policy | Landlock + seccomp + no_new_privs on the server and Chromium; `/agent`, `/home`, `/shared`, `/tmp`, `/dev/shm`, `/vault-key`, `/run`, `/root` and `/var/lib/kriya-browser` hidden whole (so even where Docker Desktop doesn't enforce permissions); it writes only `/var/lib/kriya-devtools` | `tools/web-devtools/jail-policy.json` |
| A clean, throwaway browser | Playwright's headless shell (already in the image; full Chromium's process-singleton socket is refused by the jail's seccomp), started by the server over a pipe (no debugging port), `--isolated` (a temporary profile deleted with the browser), no logins, never `--browserUrl`/`--autoConnect`/`--userDataDir` | `tools/web-devtools/lib/policy.mjs` `serverArgs` |
| Network: loopback only | the relay refuses non-loopback pages and Kriya's own ports (7800, 7900); Chromium sends everything else to a proxy that isn't there (no UDP out); the firewall lets uid `kriya-devtools` reach `lo` only, minus 7800/7900, even with `UPA_HOST_PORTS=all` | `policy.mjs` `refusal`, `docker/upa-firewall` |
| Files | the relay and the server (`--workspace`) allow file paths only in the session's own `/var/lib/kriya-devtools/s-<key>/files` (readable by the session, kept a day); `file:` navigations off (`--fileNavigations=false`) | `policy.mjs`, `lib/devtoolsd.mjs` |
| Nothing to Google | `--no-usage-statistics`, `--no-performance-crux` (trace URLs are not sent to CrUX), no update check, no config discovery | `serverArgs`, `serverEnv` |

Not offered: the extension tools (off), uploads of the user's files (only files in its own folder), IPv6 loopback
(`[::1]`: the server's URL patterns can't take it). Without the user (a dev checkout) the relay runs the server as the
caller, in its temp folder, and says so on stderr. Tests: `test/webdevtools.test.ts` (unit),
`test/onesettings-browser.test.ts` (the switch), `test/image/web-devtools.image.ts` (in the image:
`tools/web-devtools/test/image-check.sh`, with the demo `tools/web-devtools/test/demo-audit.mjs`).

Image size: +11.6 MB on disk (the package; ~2.9 MB compressed), the tool itself 40 KB; the headless shell was
already there. Updating the pin: `npm install --save-exact chrome-devtools-mcp@<v>`, `DEVTOOLS_MCP_VERSION` in
`tools/web-devtools/lib/policy.mjs` and `server/onecodetools.ts`, re-check the bundled licences
(`node_modules/chrome-devtools-mcp/out/Default/gen/src/third_party/THIRD_PARTY_NOTICES`) and run the image test.

## Code knowledge graph: gortex (off by default)

[gortex](https://github.com/zzet/gortex) (Apache-2.0) indexes git repos into a knowledge graph and serves it over MCP.
Turning it on (key `codetools.gortex`, approval **ask**: it downloads and runs a program):

1. downloads the pinned release `GORTEX_VERSION` (0.64.11) for linux/amd64 or arm64 from GitHub releases and checks
   its sha256 against the constant in `server/onecodetools.ts` (from the release's cosign-signed `checksums.txt`); a
   mismatch is refused and deleted. Never `curl | sh`.
2. unpacks the static binary to `$UPA_HOME/opt/gortex/<version>/gortex` (0755, the server's: sessions can run it but
   not replace it).
3. writes the user tool `$UPA_HOME/tools/code-graph/` (`manifest.json`, `run.sh` → `gortex mcp --tools nav,+explain_change_impact`,
   `workers: true`) and rescans the tools: new sessions (master and workers) get it in their `mcp.json`.
4. starts the daemon as the sessions' user (`gortex daemon start --detach`), with `HOME=$UPA_HOME/state/gortex` (all
   gortex state there: store, cache, socket) and `GORTEX_TELEMETRY=0 DO_NOT_TRACK=1`. `gortex mcp` also starts it
   by itself if it isn't running.

Repos: the assistant calls `code_graph_track({folder})` (a verb for master and workers) once per git repo before a
coding task there (the CLAUDE.md line says so); the card lists tracked repos with their index state (`gortex repos
--json`) and an Untrack button.

**MCP only**: Kriya never runs `gortex init` / `gortex install` (their hooks redirect Read/Grep/Glob and would fight
Kriya's own hooks). The tool surface is gortex's `nav` preset plus `explain_change_impact` (22 read-only tools, ~56 KB of tool schema; the `readonly` preset is 145 tools, ~222 KB, which would cost more context than gortex saves): no edit verbs that would bypass Kriya's guards.

Off: the tool folder is removed (the next session's `mcp.json` has no `code-graph`) and the daemon stops; the download
stays until **Remove download**.

**Network/telemetry** (checked on 0.64.11): telemetry is opt-in and off by default, with no ingest endpoint configured
("nothing is transmitted"); Kriya sets `GORTEX_TELEMETRY=0` and `DO_NOT_TRACK=1` anyway. The daemon, indexing and
queries work with no network at all (tested with `--network none`). The built-in semantic search uses bundled word
vectors; only `--embeddings` without a URL would download a model (~87 MB), which Kriya never passes. With **Use my
embedding service for code search** (`codetools.gortexEmbeddings`, ask) the daemon gets `--embeddings-url` /
`--embeddings-model` of the `embedding` service (its token as `GORTEX_EMBEDDINGS_API_KEY`). `gortex upgrade` is never
run: a new version is a new pin here.

Updating the pin: change `GORTEX_VERSION` and both `GORTEX_SHA256` values together (from `checksums.txt`; verify it
with `cosign verify-blob --certificate checksums.txt.pem --signature checksums.txt.sig checksums.txt
--certificate-identity-regexp 'https://github.com/zzet/gortex/' --certificate-oidc-issuer
https://token.actions.githubusercontent.com`).
