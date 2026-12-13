# Formal models of Kriya One (NAT-FV1)

Quint specs for the state machines where one bug loses a user's install, their password or their trust. Each spec
takes the code's fixes as `const` switches, and its `module … { import …(…).* }` instances bind them: one instance for
the code as it is now (a **gate**: every invariant must hold) and one for each bug it covers (a **regression**: the
invariant must still break, or the model no longer sees the bug it was written for).

| Spec | Machine | Invariants (gates) | Regressions |
|---|---|---|---|
| `authTheme.qnt` | password / setup / cookie / theme / redirect, server and page | NoUnauthedWriteWhilePending, NoRedirectLoop, No401WhilePending, SavedMirrorTruthful, OnlyOnePasswordSet | `buggy` (F1 livelock), `shipped` = 285c5ff (F2, F3, F7) |
| `nativeUpdater.qnt` | the self-updater's swap, launcher, boot count, soak, rollback | AlwaysBootable, NeverKeepBadBuild, NeverRollBackGoodBuild, NoLostBuild | `shipped` = 285c5ff (F4, F5, F6) |
| `appUpdater.qnt` | NAT-INST1: the app's one-line installer and in-app Update (install-app.sh / .ps1): download, SHA-256, turn wait, swap, health, rollback, a killed run recovered | NeverInstallUnverified, NeverSwapMidTurn, AlwaysLaunchable, NoUnhealthyKept, RollbackRestores | `noVerify`, `noTurnWait`, `noHealth`, `deleteFirst` (one guard dropped each); `firstCut` (the recovery before its fix) |
| `engineGuard.qnt` | engine choice, OS guard, master/worker instructions | GuardedOrRefused, WorkerIsolated, MasterLoadsInstructions, EngineConsistent | `failOpen`, `preDef9387`, `preF94e10e` |
| `electronLifecycle.qnt` | desktop shell: Local/Remote, tray, quit, single instance, NAT-UPG3 relaunch after a replace | RemoteNeverStartsLocal, RemoteQuitNeverStopsLocal, SingleWindow, NoLostRelaunch | `shipped` = 285c5ff (F11), `noLock`, `noHandover` |
| `agySignIn.qnt` | NAT-WIN5: Antigravity's sign-in as Settings reports it (the guarded probe), "Use the Antigravity sign-in on this PC" (copy from Windows Credential Manager, guarded check, put back), the guarded test reply. Its actions are checked against the code by `test/nat-win5-agy-signin.test.ts` | SignInFromGuard, NoUnguardedChat, NoUnverifiedImport, ImportRollsBack | `trustOutside` (a sample chat with the user's own agy decides), `keepUnchecked`, `noRollback` |

```sh
npm run verify:models                 # Quint simulation + Apalache bounded proof (≤ 12 steps) of all 50 checks
node scripts/verify-models.mjs --install   # portable Quint, Apalache, Temurin 21 JRE into ~/.cache/kriya-formal
node scripts/verify-models.mjs --quick     # simulation only (seconds)
node scripts/verify-models.mjs --only nativeUpdater --bound 20
```

It writes `specs/proof-report.json` (`--out` elsewhere): the tools' versions, the commit, and per check its verdict
with the shortest counterexample as an ITF trace. It exits 1 when a gate has a counterexample or a regression stops
reproducing; without the tools it exits 0 with a note (`--require`, or `KRIYA_RELEASE_REQUIRE_PROOFS=1` in a
release, makes that exit 2). `scripts/ci-local.mjs` (step `models`) and `scripts/release.mjs` run it.

The specs are checked against the real code by `test/formal-mbt.test.ts` (their actions, 1:1, as random chains
against the real server, page modules, updater, lock and launcher), and their premises by
`test/formal-pending-chaos-browser.test.ts`, `test/updater-fault-injection.test.ts` and
`scripts/lint-pending-calls.mjs`. A spec that changes needs its MBT mapping changed with it.

## Hazards the specs cover (F-numbers)

Moved here from the NAT-FV1 stream report (before 0.5.0), so the F-numbers above and in `scripts/verify-models.mjs`
have one home.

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
