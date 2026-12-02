# Code coverage

One report for the server and the browser code, from the same test run, with no extra dependency.

```
npm run coverage                     # every suite (as npm test), then the report
npm run coverage -- unit             # any scripts/test.mjs arguments: a suite, file names, --changed …
npm run coverage -- --write-baseline # also rewrite docs/coverage-baseline.json from this run
```

It writes `coverage/index.html` (open it: the areas, the 25 least covered files, then a table per area with the least
covered files first; click a column to sort, a file to see which lines never ran) and
`coverage/coverage-summary.json` (the same numbers per file, and `leastCovered`). The folder is git-ignored.

## How it is measured

- **Server and unit code**: every Node process of the run writes V8's precise coverage when it exits
  (`NODE_V8_COVERAGE`): the test files themselves and the servers they start. Node runs the TypeScript sources by
  stripping types in place, so the offsets are the file's own and no source map is needed.
- **Browser code**: `scripts/coverage-hook.mjs` is preloaded into the run's Node processes and acts only inside a
  browser test: it wraps Playwright's `chromium` so every page records V8's JavaScript coverage (`page.coverage`) and
  writes it out when the page, context or browser closes. Tests need no change. A script is matched to a repo file by
  the hash of its source, so only files served byte for byte count.
- `scripts/coverage.mjs` merges all of it while the tests run (the raw files are large; each is deleted once read).
  A **line** counts as covered when any code on it ran in some process; blank and comment lines don't count. A
  **function** counts when it was called at least once. "Never loaded" marks a file no process or page loaded at all.

Not measured: Kriya Host (Go: `cd host && go test -cover ./...`), the service worker and the audio/voice workers
(not page scripts), and code that only runs inside an agent session's scrubbed environment (a tool's MCP server
started by the agent server; the tools' own tests cover those directly).

A coverage run is slower than `npm test` (V8 keeps counters and every process writes its result), so it is its own
command, not the default.

## The baseline, and CI

`docs/coverage-baseline.json` holds the numbers of the last baseline run: the total, each area and each file.
CI runs the suites under coverage (the unit + tools job and the three browser shards each upload a partial result),
and the `coverage` job merges them (`node scripts/coverage.mjs report partials/*.json`), puts the table in the run's
summary, uploads the HTML report as the `coverage-report` artifact and **warns** (annotations; it never fails the
build) when:

- the total drops 0.5 points or more below the baseline, or an area drops 1 point or more;
- a file drops 5 points or more;
- a new file of 30 lines or more is under 50 %.

Only the merged result is compared: a run that writes a `--partial` (one job's share of the suite) is not compared
with the baseline unless `--baseline` is given (against the whole suite every area of a shard "dropped").

Raise the baseline when coverage has gone up for good: `npm run coverage -- --write-baseline` on a quiet machine,
and commit the file.

<!-- baseline:start -->
## The baseline (30 Nov 2026, the 0.4.6 refactor branch, `3f9dab85`)

From `npm run coverage -- --write-baseline` (the whole suite: 327 files, 14 at a time, 195 s; 8 files never loaded).

| area | files | lines | functions |
|---|---:|---:|---:|
| server | 130 | 94.3 % | 90.9 % |
| web | 110 | 81.5 % | 74.3 % |
| launchpad/server | 57 | 93.5 % | 91 % |
| launchpad/web | 28 | 72.6 % | 67.3 % |
| tools | 84 | 76.4 % | 78.9 % |
| **total** | 409 | **86 %** | **82.2 %** |

Least covered first (the report has all of them):

| file | lines covered | lines not covered |
|---|---:|---:|
| `tools/web-browser/server.mjs` | 0 % | 284 of 284 |
| `tools/android-device/server.mjs` | 0 % | 275 of 275 |
| `tools/music-player/mcp.mjs` | 0 % | 109 of 109 |
| `tools/android-device/app/audio-worklet.js` | 0 % | 95 of 95 |
| `tools/web-browser/lib/audiostream.mjs` | 0 % | 55 of 55 |
| `tools/desktop/mcp.mjs` | 0 % | 49 of 49 |
| `tools/file-search/mcp.mjs` | 0 % | 46 of 46 |
| `launchpad/web/secure.js` | 5.7 % | 100 of 106 |
| `tools/android-device/app/audio.js` | 9.5 % | 95 of 105 |
| `web/one/setup.js` | 10.3 % | 122 of 136 |
| `tools/desktop/lib/vision.mjs` | 12.1 % | 29 of 33 |
| `launchpad/web/setup.js` | 15.5 % | 229 of 271 |
| `tools/web-browser/lib/scroll.mjs` | 17 % | 230 of 277 |
| `tools/web-browser/lib/dom.mjs` | 18.2 % | 338 of 413 |

The tools' servers and MCP servers at 0 % run inside an agent session's scrubbed environment, which is not measured
(see above); their own tests cover them.
<!-- baseline:end -->
