# NAT-QA2 · founder walkthrough QA (drop into `scripts/qa-walkthrough/`)

```sh
node scripts/qa-walkthrough/run.mjs --repo . --out qa-out --baselines qa-baselines --theme both   # ~3 min, 0 tokens
node scripts/qa-walkthrough/shard.mjs --report qa-out/run-report.json --baselines qa-baselines     # shards of ≤3
# master: run_workflow("qa-out/jury_workflow.py")  → qa-out/verdicts.json (flash/haiku, Opus only for DEFECT)
node scripts/qa-walkthrough/dashboard.mjs --run qa-out --verdicts qa-out/verdicts.json             # dashboard.html
node scripts/qa-walkthrough/shard.mjs --report qa-out/run-report.json --baselines qa-baselines --verdicts qa-out/verdicts.json --accept
node --test test/qa-walkthrough.test.ts
```

| File | What |
|---|---|
| `journeys.mjs` | 28 declarative founder journeys (setup, chat, Express + Advanced settings, devterm, mobile, OS bridge) |
| `run.mjs` | boots an isolated Kriya Native (mock Claude 2.1.345), walks every journey per theme, 1280×800 PNG + telemetry |
| `shard.mjs` | SHA-256 + pure-Node dHash + DOM/text hash cache → `CACHED_PASS (0 tokens)`; ≤3–4 image stateless shards; `jury_workflow.py` |
| `dashboard.mjs` | Kriya-branded light/dark dashboard: KPIs, defects first, OS-Spy table, filterable gallery |
| `os-spy-patch.md` | the opt-in `KRIYA_QA_OS_SPY` record hooks for `server/one.ts` and `desktop/main.mjs` |

Statuses: `PASS` · `FAIL` (deterministic error) · `BLOCKED` (the machine running QA refused something Kriya needs,
e.g. a sandbox denying tmux's unix socket; never counted as pass).

Sandboxed runners: if Chromium may not open sockets (`ERR_NETWORK_ACCESS_DENIED`), `run.mjs` detects it and carries
every request through Node (`--net-bridge auto|on|off`): HTTP via `node:http` with the Sec-Fetch-* headers restored
(Kriya issues its settings key only to a real navigation), `/api/events` SSE in 1.2 s windows, WebSockets piped. The
PWA service worker is blocked in that mode. On a normal Mac/Windows/Linux machine the browser connects directly.

OS-Spy without the patch: `run.mjs` puts recording shims for `xdg-open`, `open`, `zenity`, `kdialog`, `osascript`
first on the server's PATH (source `path-shim`); with the patch the server/desktop add their own records.
