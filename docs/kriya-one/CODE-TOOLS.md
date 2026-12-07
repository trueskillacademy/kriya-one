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
3. writes the user tool `$UPA_HOME/tools/code-graph/` (`manifest.json`, `run.sh`, `workers: true`) and rescans the
   tools: new sessions (master and workers) get it in their `mcp.json`. Since 0.4.14 `run.sh` runs
   `server/gortexproxy.mjs` in front of `gortex mcp --tools nav,+explain_change_impact` (below).
4. starts the daemon as the sessions' user (`gortex daemon start --detach`), with `HOME=$UPA_HOME/state/gortex` (all
   gortex state there: store, cache, socket), `GORTEX_TELEMETRY=0 DO_NOT_TRACK=1` and `GOMEMLIMIT` (below).

### Only the repos the user selects (0.4.14)

gortex indexes only the GitHub repos listed in **Settings → Code & files → Code tools → Repos gortex indexes**
(add a repo's folder, or Remove it). Their worktrees and other clones (same `origin`) use the same graph; any other
folder gets Read/Grep. Kriya never tracks a worktree, a `/tmp` checkout or a worker's folder by itself:
`code_graph_track({folder})` answers at once, and refuses ("not one of the repos the user picked…") when the folder
isn't a selected repo's checkout. At boot only the selected repos are re-tracked, one at a time, 15 s apart, and only
with free memory. A repo with more than `UPA_GORTEX_MAX_FILES` (25,000) files is refused with that reason.

Never indexed: gortex's own skips (node_modules, vendor, .venv, venv, dist, build, target, .next, Pods…), what
`.gitignore` leaves out, and Kriya's global excludes (added once, `excludesV`): `_vendor/`, `third_party/`,
`*.min.js`, `*.min.css`, `*.map`, lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.lock`,
`go.sum`, `poetry.lock`, `Gemfile.lock`, `composer.lock`), `*.generated.*`, `*_pb2.py`, `*.pb.go`. Measured on
kriya-one-public (1,449 git files): indexed by default 1,205 files / 56,917 nodes; with node_modules forced in, 4,630
files / 144,658 nodes and 4.7 GB peak.

Upgrade from 0.4.13: its tracked repos are kept as "carried over from 0.4.13" (a git checkout outside /tmp, not a
worktree of one already listed); the rest are dropped and listed on the card. `tracked` stays in the state file so a
rollback to 0.4.13 still works.

### 0.4.15: embeddings without downtime, vendored bundles, worktrees, the assistant's ask (GX2-GX4)

Evidence: `~/kriya-jobs/host-jobs/gortex-stuck-diagnose/REPORT.md` (7 Dec) and the 0415-gortex-fixes job folder
(measured with the real gortex 0.64.11 in a temporary HOME).

- **Embeddings (`codetools.gortexEmbeddings`)**: gortex 0.64.11 embeds a store that has no vectors inside its
  warm-up (`reconcile` → `apply`, `census_noop`) and opens the graph only after it (`daemon: graph queryable`): 636 s
  on 7 Dec. Kriya therefore never starts the live daemon with `--embeddings` until the store has vectors for that
  service and model (`vectorsFor` in codetools.json: `url|model`; `legacy` = built inline by 0.4.14). Turning it on
  without them starts a **shadow build**: the live store is copied (`VACUUM INTO`, a consistent copy with its WAL) to
  `$UPA_HOME/state/gortex-shadow` with `config.yaml`; a second daemon with `HOME` there and the `--embeddings` flags
  builds the vectors (its socket is under its own HOME: no session reaches it) while the live daemon (embeddings off)
  answers; it waits for free memory for its own hard limit and is killed above it. Progress: N = the nodes of the
  tracked repos (live `daemon status`), n from the shadow's `durable vector corpus published` log lines and the
  rate (90 items/s until measured); timeouts are counted. When the shadow's `daemon status` says `ready`, it is
  stopped, its store copied next to the live one, the live daemon stopped (and again, if a session's `gortex mcp`
  started one), the copy renamed over the live store and the live daemon started with the embeddings: it restores the
  vectors without embedding (measured: queryable 0.08 s after its start). Off during the build: the shadow is stopped
  and removed, the live daemon untouched. A restart of Kriya mid-build starts the build again.
- **Vendored bundles**: `GORTEX_EXCLUDES` v2 adds `**/three.core.js`, `**/three.module.js`, `**/three.cjs`,
  `**/three.webgpu.js`, `**/three.tsl.js`, `**/jquery*.js`, `**/*.bundle.js`, `**/*.umd.js`, `**/*.min.mjs`,
  `**/*.min.cjs`, `**/*-min.js`, `**/vendor*/` (`EXCLUDES_V` 2: added once, the repos indexed again). gortex's
  `max_file_size` (bytes) works only under `index:` in a repo's own `.gortex.yaml`, not in the global config
  (measured on 0.64.11), so Kriya lists per repo, before each track, the files over `UPA_GORTEX_MAX_FILE_KB` (256)
  and code files of 16 KB+ whose first KB has `@license` (or `/*!`) and a known library's name, in a block of the
  repo's `.gortexignore` (the user's own lines stay); an untracked `.gortexignore` goes into `.git/info/exclude`.
  The machines (`host/gortex.go`) still have the v1 list.
- **Worktrees**: `run.sh` leaves a session in a worktree of a selected repo in its own folder (it used to `cd` to the
  main checkout, whose graph lacked the branch's commits: `find_files timelineview` → 0). gortex 0.64.11 serves a
  session-discovered linked worktree as an automatic overlay on the repo's graph (measured: a symbol added in a
  worktree commit is found with `freshness.exact:true`; a new commit is seen within ~3 s; `require_fresh:true` waits
  for it). `code_graph_track` on a worktree answers with the repo and `worktree`, and never tracks the worktree.
  `gortexproxy.mjs` adds a note to a tool result whose `_meta.freshness` says `exact:false` (another view was
  served) or `fresh:false` (the overlay is catching up).
- **The assistant asks to add a repo** (`codetools.gortexRepos`, approval **ask**, `{ "<repo folder>": true | false
  }`, at most 5): settings_change shows an approval card with the path, origin, file count, size and what is left out
  (OneSetting `preview`); refused before any card: not absolute, not a git repo, outside `repoRoots()` (the master's
  folder, workers' folders, the shared folder and `UPA_FILE_ROOTS`; `UPA_GORTEX_REPO_ROOTS` replaces them; never
  `$UPA_HOME/state` or `opt`; symlinks resolved, also for the repo a worktree belongs to). Checked again when the
  approval applies. settings_change is the master's only (workers get 403); the approval is decided in the panel.
  `code_graph_track` on an unpicked repo and a worker spawned in one (`code_graph` in the spawn result) say how to ask.
- After Kriya's own `daemon stop` the leftover `daemon.pid` is removed without the "container was recreated" line.

### Memory and responsiveness (0.4.14)

- The daemon gets `GOMEMLIMIT=1536MiB` (`UPA_GORTEX_GOMEMLIMIT_MB`). A supervisor in the server reads its RSS every
  5 s (asynchronously, from /proc); above `UPA_GORTEX_MAX_MB` (3072) it is killed and restarted with backoff (5 s,
  doubling to 5 min, reset after 10 min up); it starts only with enough free memory; `oom_score_adj` 900, so the
  kernel takes gortex before Kriya. The card shows the memory now and at most, and the last kill.
- No server path waits on gortex: the card's repo list has a 1.5 s budget, track never waits for the index, savings
  are cached.
- `gortexproxy.mjs` answers initialize and tools/list itself while the daemon is down, and a tool call with "warming
  up" / "unavailable: … Kriya restarts it at …" at once (gortex's own `mcp` takes 20 s to notice a dead daemon). When
  the daemon comes back it starts `gortex mcp`, replays initialize and tells the client its tools changed. A call
  gortex doesn't answer in 20 s gets "slow".
- The tools' start-up check (toolguard) waits up to 15 s for the daemon before checking the code-graph tool: the
  5 Dec rollback ("gortex daemon is unavailable and embedded MCP mode is disabled") can't happen.

Measured on kriya-one-public: no limit 2.7 GB peak RSS; with `GOMEMLIMIT=1GiB` 1.6 GB; 0.4.14's defaults 1.47 GB.

### Savings

**Settings → Assistant → Code graph savings**: the tokens (and dollars at claude-opus-5's input price) gortex saved,
by repo, from its ledger (`.gortex/sidecar.sqlite`, read-only, as the sessions' user), here and on each joined
machine. For a release report: `node scripts/gortex-savings.mjs <saved GET /api/one/codetools/savings JSON | gortex
home>... [--since DATE]`.

### Host workers on joined machines

Kriya Host installs gortex there (`op gortex install`, the pinned version, its sha256 per OS/CPU in kriya-host) when
a host worker starts and the code graph is on here; its own gortex home, its daemon under the same supervisor. Workers
(Claude Code, OpenCode, Pi, Qwen Code) get `kriya-host gortex-mcp` (the same proxy) as `code-graph`, only while a repo
is selected here. The job's checkout is tracked there only when its origin is a selected repo (at most 3 at once); a
worker names another checkout with `code_graph_track` on its upa MCP server.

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
