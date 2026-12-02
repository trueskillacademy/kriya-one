# Code tools in Kriya One (Graphviz, gortex)

Settings → **Code & files** → **Code tools**. Each tool is a setting: on, Kriya installs it and the assistant uses it.
Server: `server/onecodetools.ts`; card: `web/one/cards/codetools.js`; routes `/api/one/codetools*`.

## Diagrams with Graphviz (on by default)

Graphviz (`dot`, EPL-1.0) is in the Kriya One image (`docker/one.Dockerfile`, with poppler-utils for file search:
+17.7 MB together). The setting only controls the line in the master's CLAUDE.md ("## Code tools") that tells it to
write DOT and render `dot -Tsvg … -o /shared/Outputs/<name>.svg`. Setting key `codetools.graphviz` (approval none).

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
