# Formal models of Kriya One (NAT-FV1)

Four Quint specs for the state machines where one bug loses a user's install, their password or their trust. Each spec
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

```sh
npm run verify:models                 # Quint simulation + Apalache bounded proof (≤ 12 steps) of all 32 checks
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
