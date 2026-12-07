# The server stays responsive (0.4.14)

The founder's rule (6 Dec 2026): **the main agent/server is always responsive, and heavy work runs in a side
process.** The server's main thread only routes: it parses small requests, checks auth, reads in-memory state, sends
messages to side processes and answers. Work whose cost grows with the user's data runs elsewhere, with deadlines.

## The jobs process

`server/jobs.ts` forks `server/jobsworker.ts` on first use: its own heap (`--max-old-space-size`, default 1536 MB,
`UPA_JOBS_HEAP_MB`), its own crash domain, and the **only** connection to the two file-search indexes.

| Runs there | Before 0.4.14 |
|---|---|
| File search: passes, purges, counts, searches (`tools/file-search/lib/index.mjs`) | in the server's thread (a 25k-file purge blocked it 281 s) |
| The memory index: passes and `memory_search`, the chat read from where it stopped (`server/memsearchdocs.ts`) | in the server, re-reading all of chat.jsonl, O(n²) per day |
| The tool guard's `VACUUM INTO` (`server/toolguard.ts`) | a `DatabaseSync` in the server |

- Requests carry an id and a deadline (`jobs.call(op, args, ms)`); past it: a 504, and a pass is cancelled.
- It dies: its requests fail, the server stays up, and it starts again with back-off (1 s, doubling to 60 s).
- **Pause**: while the server's event loop lags more than 500 ms (any second in the last 5), background work waits at
  its next batch; it resumes after 10 s under 100 ms. Searches are never paused.
- **Watchdog**: the server sends it a heartbeat every second. One that stops for 5 s means the server's event loop is
  blocked (its own timers freeze with it); past 30 s the jobs process asks for a Node diagnostic report
  (`SIGUSR2`, into `state/diagnostics/`), and when the loop is back the stall is logged and listed in /healthz.
- **Boot gate** (`jobs.whenCalm`): nothing heavy starts in the first 120 s (`UPA_JOBS_BOOT_DELAY_MS`), then only while
  the event loop's p99 is under 50 ms, there is memory free for it, and it did not die in its last 2 runs. An
  interrupted purge or pass resumes this way, in batches.

## Every batch is bounded

In `tools/file-search/lib/index.mjs`: a purge removes 500 paths per transaction; changed files are written up to 32
per transaction; the walk yields every 500 entries; counts live in `meta` (no `COUNT(*)` on a request); a signature
change drops and recreates the tables; vectors are cached up to 192 MB and paged from disk above that. Between
batches: `gate()` (a yield, the pause, a cancel).

## Deadlines

| Where | Deadline |
|---|---|
| Every verb (`callVerb`, verbs.ts) | 120 s (`UPA_VERB_TIMEOUT_MS`); longer for the verbs that wait by design (`LONG_VERBS`: reload_tools 15 min, a desk action its own timeout + 60 s, …); then a 504 and the verb's `signal` aborts |
| Tools' calls to the server (`tools/*/mcp.mjs`) | `AbortSignal.timeout`: 70 s for file search, 16 min elsewhere (a backstop) |
| Claude Code sessions | `MCP_TOOL_TIMEOUT` 20 min |
| The tool guard's children (cp, rm, find, git) | async, 300 s / 60 s, killed at the deadline |
| Jobs process requests | per request (search 15 s, status 5 s, estimate 120 s) |

## What /healthz says

`GET /healthz` answers from memory: `{ ok, agent, version, master, lag: { p99Ms, maxMs, windowS, utilization,
degraded }, degraded, jobs: { up, pid, restarts, running, paused, lastStall }, stateWrite: "ok" | "failing" }`.
`ok` stays true while the lag is high (Docker must not flap). The master's status is the last one read (refreshed in
the background at most every 5 s); /healthz no longer waits for tmux. Settings → Version and updates shows the same in
one line (**Responsiveness**).

## The state file

`state.json` is written asynchronously (temp file, rename), compact, and a failed write never stops the server: the
state stays in memory, the write is retried with back-off, and /healthz says `stateWrite: "failing"`. A canvas item's
state over 64 KB is kept in its own file (`state/canvas-state/<item>.json`, written only when it changes), and
state.json holds `{"$stateRef": "<item>.json"}` in its place. Uploads stream to their file (no body in memory; over
200 MB is refused from the Content-Length).

## Tests

`test/responsive/` (a real server, /healthz sampled every 50 ms, from a separate process in state-upload.test.ts so the
test's own uploads can't delay the samples; the server's own lag read back): a purge of 25k
files, a restart in the middle of it, a first pass over 50k files, Settings with a 300k-chunk index (on and off),
state with 80 canvas items × 400 KB, 3 uploads of 190 MB at once. Run one with
`node --test test/responsive/<name>.test.ts`; `KRIYA_RESP_OUT=<folder>` keeps the numbers as JSON. They are not in the
unit suite (minutes each, GBs of disk). `test/responsive-units.test.ts` (in the unit suite) covers the pieces.
