# NAT-FV1: the 4-layer formal verification pyramid in Kriya One

Branch `ws/nat-fv1-formal-verify` (off `ws/native-only-ga` @ `285c5ff`), code commit `3690b89`, checked on
a Linux arm64 build machine. Not pushed.

## The result

| Layer | What runs | Result on `3690b89` |
|---|---|---|
| 1 Static contracts | `scripts/lint-pending-calls.mjs` (TS compiler API, 10 rules) in `npm run lint` | **0 findings**. On 285c5ff: 74 findings. Every rule caught when its hazard is put back (`test/formal-static.test.ts`). |
| 2 Model checking | `npm run verify:models`: 4 Quint specs, Quint simulation (5000 × 12 steps) + **Apalache bounded proof (every path ≤ 12 steps)** | **18/18 gate invariants PROVED, 14/14 bug regressions reproduced, 0 counterexamples to gates**, 82 s. `specs/proof-report.json` (commit `3690b89`, clean). |
| 3 Model-based + chaos | `test/formal-mbt.test.ts`: fast-check chains, spec actions 1:1 on the real code. `test/formal-pending-chaos-browser.test.ts`: Chromium explorer, I1–I7 | 100 auth chains (472 actions) + 300 updater walks (~3 000 real actions: renames, SIGKILL faults, launcher, locks); 3 seeds × 30 random steps + a two-tab claim: **all invariants hold**. |
| 4 Fault injection | `test/updater-fault-injection.test.ts`: real `kill -9` mid-swap and mid-soak, duplicate launches, `.sh` and `.ps1` launchers | **6/6 pass**. On 285c5ff code, 4 of 6 fail (F4 `.sh`, F5 ×2, F6). |

Each layer was **mutation-checked**: with the 285c5ff version of each fix restored, the layer fails, with a
shrunk 1-step counterexample where it applies.

## Hazards

| # | Hazard | Fix (in scope) | Caught by |
|---|---|---|---|
| F2 | `TSKit.setMode` wrote `<meta ts-theme-saved>` even when the save was refused (pending), so the page claimed a theme the server never stored | `web/kit/theme.js` no longer writes it; `web/themeprefs.js` mirrors it only after a 2xx save | Apalache `SavedMirrorTruthful` (1 step), MBT, lint `setmode-writes-saved-mirror` / `mirror-without-2xx` |
| F3 | While pending, signed-in routes answered **401**, which `core.js` turns into a navigation to /login (the loop guard is only time-based). **New instance found by the explorer:** the page's own `/api/one/panel` token check on window focus gets a 401 while pending. | `server/one.ts`: every signed-in `/api/one/*` answers `409 {code:'pending'}` while no password exists (`status` and `setup/password` stay open); `web/one/core.js` never navigates on it | Apalache `No401WhilePending`, MBT, Playwright I2, lint `pending-gate-missing` / `pending-may-navigate` / `gated-call-while-pending` |
| F4 | A crash between the swap's two renames leaves no `appDir`: nothing can boot, not even the rollback | `kriya-native.sh` / `.ps1` put `<app>.prev` back (in `start`, `supervise` and a new `recover`); the server's boot does the same; the update is marked `interrupted`, never counted as a failed boot | Apalache `AlwaysBootable` (2 steps), MBT, real SIGKILL drill |
| F5 | An update counted as confirmed as soon as `listen()` fired, so a build that crashed right after was kept | Confirmed only after the server's own `/healthz` answers **and** a soak window (`KRIYA_UPDATE_SOAK_MS`, default 60 s); a failing probe rolls back (exit 75) | `NeverKeepBadBuild` (4 steps), drill: 3 × `kill -9` mid-soak leads to a rollback |
| F6 | Boot attempts were counted **before** the instance lock, so 2 duplicate launches rolled back a **good** update | `nativeUpdater.bootAfterLock`: the lock first; a duplicate exits 78 and touches nothing | `NeverRollBackGoodBuild` (5 steps), drill: 3 duplicates, attempts stay 1, then confirmed |
| F7 | `/api/one/setup/password` checked, `await`ed the body, then set the password: a TOCTOU race. **Confirmed real**: on 285c5ff, two concurrent first-run posts both got 200 (the second password replaced the first). | A claim flag set before the first `await`; a concurrent post gets `409 'claiming'`; the check is repeated after the body is read | `OnlyOnePasswordSet` (4 steps), MBT (raw concurrent posts), Playwright (two tabs: exactly one wins, the loser shows why), lint `password-claim-not-atomic` |

### Fixed at integration on ws/native-only-ga (after the merge of NAT-FV1 + NAT-UX4)

- **F11 (medium), `desktop/main.mjs`.** `ensureBackend()` did not re-check `bootSeq` after its 3 s health wait: a
  switch to **Remote** during that wait still started the local backend (`run('start')`); `electronLifecycle.qnt`
  `shipped` (285c5ff) violates `RemoteNeverStartsLocal` in 3 steps. Fixed: `ensureBackend(seq)` returns false when
  `seq !== bootSeq || activeMode !== 'local'` after the wait, and every caller (bootLocal, restartBackend) passes its
  seq. Module `fixed` is the gate (proved); `shipped` stays as the regression. Static check in
  `test/native-electron-shell.test.ts`.
- **F12 (low, page UX).** A theme picked on /setup before the password was set was never saved for the user (its
  save was skipped: no sign-in yet). Fixed: `web/themeprefs.js` remembers the last skipped pick and `replayTheme()`
  saves it through the page's own save callback once `web/one/state.js load()` has the signed-in state; the meta
  still mirrors only a save that answered (SavedMirrorTruthful), and no call runs while pending (lint-pending-calls
  0 findings). `test/formal-f12-theme-replay-browser.test.ts` (fails without the fix).

## What runs where

- `npm run lint` now includes `lint-pending-calls`.
- `npm run verify:models` (and `node scripts/verify-models.mjs --install` for portable Quint 0.35.0, Apalache 0.62.4
  and Temurin 21 into `~/.cache/kriya-formal`; `--quick` for simulation only). It exits 1 on any gate
  counterexample or lost regression.
- `scripts/ci-local.mjs` adds a step `models` (after the parallel group, before the tests; skipped with a warning
  when the tools are missing; `--skip models`).
- `scripts/release.mjs` runs it before packaging and writes `dist/proof/proof-report.json`.
  `KRIYA_RELEASE_REQUIRE_PROOFS=1` makes missing tools fatal.
- Specs: see `specs/README.md`. Seeds for replay: `KRIYA_MBT_SEED`, `KRIYA_CHAOS_SEED`.

## Verification (sequential, on HEAD `3690b89`, Linux arm64)

```
npm run lint                     exit 0. lint-js 405/405, lint-kit, lint-imports, lint-sh 22 scripts OK (shellcheck in Docker),
                                 lint-native-copy 0 findings, lint-pending-calls 0 findings, release-identity, release-notes
node scripts/arch-map.mjs --check   224 server files in 15 groups and 9 tools, all mapped
npm run verify:models            18/18 gate invariants proved, 14/14 regressions reproduced, 0 counterexamples to gates · 82.2 s
node --test test/formal-mbt.test.ts test/formal-pending-chaos-browser.test.ts test/updater-fault-injection.test.ts \
  test/native-w3-tools-updater.test.ts test/ux-setup-native.test.ts test/native-electron-shell.test.ts
                                 72 tests: 71 pass, 0 fail, 1 skip (macOS packager shellcheck: not installed natively; lint runs it in Docker) · 94 s
node --test test/formal-static.test.ts      4/4 pass
regression set (scripts/test.mjs, 31 files incl. one, server, onesetup-browser, native-w2-security, theme-browser,
  onesettings-browser, set2-settings-modes*, release-*, native-*):   389 passed, 0 failed, 7 skipped
```

Notes:
- `server/main.ts` exits 75 on a rollback and 78 on a duplicate launch (as before); the supervisors already
  restart on 75.
- The soak delays the confirmation, not the boot: the UI is up at `listen()` as before.
- The spec counterexamples are bounded proofs (≤ 12 steps, enough to cover every bug found, the longest needs 5),
  not unbounded proofs.
