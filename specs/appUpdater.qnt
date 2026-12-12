// Kriya One app installer and updater (NAT-INST1). Mirrors deploy/one/install-app.sh (macOS) and install-app.ps1
// (Windows), which the one-line install and (NAT-UPG3, 0.5.1) the app's Update button (--from-app) both run:
//   download (resumable)  →  SHA-256 against the release's SHA256SUMS (a mismatch: the part is deleted, nothing changes)
//   → the turn wait (--from-app: until the assistant is idle twice in a row, however long)  →  stage + check the bundle
//   → swap: TARGET → .prev (a rename), staged → TARGET (a rename)   [Windows: {app} copied to {app}.rollback, then Setup]
//   → restart the server and the window  →  /healthz must answer with the new build within the timeout
//   → healthy: .prev removed, "done" · not healthy: .prev put back (rollback), the old server restarted, the user told.
//   A run killed half way (power loss, Ctrl-C) leaves TARGET missing at worst: the next run, and the launcher, put .prev
//   back first ("recover").
// The model's parameters are the guards; module `fixed` has them all, each regression module drops one:
//   VERIFY     the SHA-256 check before anything is installed
//   WAIT_TURN  no swap while a reply is in progress (--from-app)
//   HEALTH     the new build must answer /healthz before the old copy is dropped
//   ATOMIC     the old copy is renamed aside (kept), not deleted before the new one is in place
//   RECOVER_ALL a kept copy left by a cut-short run is put back first, even when TARGET holds the unchecked new one
module appUpdater {
  const VERIFY: bool
  const WAIT_TURN: bool
  const HEALTH: bool
  const ATOMIC: bool
  const RECOVER_ALL: bool    // the next run puts a left-over kept copy back even when TARGET is there
  var phase: str        // idle | downloaded | verified | moving | swapped | done | refused | rolledback | killed
  var app: str          // what is at TARGET (/Applications/Kriya One.app, {app}): "old" | "new" | "none"
  var prev: str         // the kept copy (.Kriya One.app.prev, {app}.rollback): "old" | "none"
  var dl: str           // the downloaded file: "none" | "good" | "tampered"
  var installedFrom: str // the download the app at TARGET came from: "release" (the old one) | "good" | "tampered"
  var turn: bool        // the assistant is in the middle of a reply
  var tamper: bool      // the network (or a mirror) hands over a file that is not the release's
  var newIsBad: bool    // the new build doesn't come up healthy
  var swappedMidTurn: bool   // ghost: a swap happened while a reply was in progress

  // The run starts on a clean install, or where an earlier run was cut short: between its two moves (TARGET gone,
  // the old app in .prev), or after the swap (TARGET the new app, never checked; the old one in .prev).
  action init = { nondet t = Set(true, false).oneOf()
    nondet b = Set(true, false).oneOf()
    nondet r = Set(true, false).oneOf()
    nondet start = Set("clean", "cutMoving", "cutSwapped").oneOf()
    all { phase' = if (start == "clean") "idle" else "killed",
          app' = if (start == "clean") "old" else if (start == "cutMoving") "none" else "new",
          prev' = if (start == "clean") "none" else "old",
          dl' = "none", installedFrom' = if (start == "cutSwapped") "good" else "release", turn' = r,
          tamper' = t, newIsBad' = b, swappedMidTurn' = false } }

  action download = all { phase == "idle", phase' = "downloaded", dl' = if (tamper) "tampered" else "good",
    app' = app, prev' = prev, installedFrom' = installedFrom, turn' = turn, tamper' = tamper, newIsBad' = newIsBad,
    swappedMidTurn' = swappedMidTurn }
  action verify = all { phase == "downloaded",
    phase' = if (VERIFY and dl == "tampered") "refused" else "verified",
    dl' = if (VERIFY and dl == "tampered") "none" else dl,       // the part is deleted
    app' = app, prev' = prev, installedFrom' = installedFrom, turn' = turn, tamper' = tamper, newIsBad' = newIsBad,
    swappedMidTurn' = swappedMidTurn }
  // The assistant starts or finishes a reply at any time (the user, a schedule, a phone).
  action replyStarts = all { not(turn), turn' = true,
    phase' = phase, app' = app, prev' = prev, dl' = dl, installedFrom' = installedFrom, tamper' = tamper,
    newIsBad' = newIsBad, swappedMidTurn' = swappedMidTurn }
  action replyEnds = all { turn, turn' = false,
    phase' = phase, app' = app, prev' = prev, dl' = dl, installedFrom' = installedFrom, tamper' = tamper,
    newIsBad' = newIsBad, swappedMidTurn' = swappedMidTurn }
  // The swap's first half: the old copy aside (ATOMIC: renamed to .prev; else deleted before the copy).
  action moveOld = all { phase == "verified", not(WAIT_TURN) or not(turn),
    phase' = "moving", app' = "none", prev' = if (ATOMIC) app else "none", swappedMidTurn' = (swappedMidTurn or turn),
    dl' = dl, installedFrom' = installedFrom, turn' = turn, tamper' = tamper, newIsBad' = newIsBad }
  action moveNew = all { phase == "moving", phase' = "swapped", app' = "new", installedFrom' = dl,
    prev' = prev, dl' = dl, turn' = turn, tamper' = tamper, newIsBad' = newIsBad, swappedMidTurn' = swappedMidTurn }
  // The new build answers /healthz (or not) within the timeout. Without HEALTH the old copy is dropped at once.
  action healthy = all { phase == "swapped", not(HEALTH) or not(newIsBad),
    phase' = "done", prev' = "none",
    app' = app, dl' = dl, installedFrom' = installedFrom, turn' = turn, tamper' = tamper, newIsBad' = newIsBad,
    swappedMidTurn' = swappedMidTurn }
  action unhealthy = all { phase == "swapped", HEALTH, newIsBad, prev != "none",
    phase' = "rolledback", app' = prev, prev' = "none", installedFrom' = "release",
    dl' = dl, turn' = turn, tamper' = tamper, newIsBad' = newIsBad, swappedMidTurn' = swappedMidTurn }
  // The installer is killed at any step (power loss, Ctrl-C, the Mac sleeps for good).
  action kill = all { not(phase.in(Set("idle", "done", "refused", "rolledback", "killed"))),
    phase' = "killed",
    app' = app, prev' = prev, dl' = dl, installedFrom' = installedFrom, turn' = turn, tamper' = tamper,
    newIsBad' = newIsBad, swappedMidTurn' = swappedMidTurn }
  // The next run first puts the kept copy back whenever there is one (TARGET missing, or holding a new version that
  // was never checked), then starts over. Found by RollbackRestores: putting it back only when TARGET was missing let
  // the next run move an unchecked build aside as "the previous version" (and "already installed" kept it).
  action recover = all { phase == "killed",
    phase' = "idle",
    app' = if (RECOVER_ALL) (if (prev != "none") prev else app) else (if (app == "none" and prev != "none") prev else app),
    prev' = if (RECOVER_ALL or app == "none") "none" else prev,
    installedFrom' = if (prev != "none" and (RECOVER_ALL or app == "none")) "release" else installedFrom,
    dl' = "none", turn' = turn, tamper' = tamper, newIsBad' = newIsBad, swappedMidTurn' = swappedMidTurn }

  action step = any { download, verify, replyStarts, replyEnds, moveOld, moveNew, healthy, unhealthy, kill, recover }

  val NeverInstallUnverified = installedFrom != "tampered"       // only the release's bytes are ever installed
  val NeverSwapMidTurn = not(swappedMidTurn)                     // never in the middle of a reply (--from-app)
  val AlwaysLaunchable = app != "none" or prev != "none"         // a copy of Kriya One is always there to open
  val NoUnhealthyKept = not(phase == "done" and app == "new" and newIsBad)
  val RollbackRestores = phase == "rolledback" implies (app == "old" and installedFrom == "release")
  val Safety = NeverInstallUnverified and NeverSwapMidTurn and AlwaysLaunchable and NoUnhealthyKept and RollbackRestores
}
module fixed { import appUpdater(VERIFY = true, WAIT_TURN = true, HEALTH = true, ATOMIC = true, RECOVER_ALL = true).* }
module firstCut { import appUpdater(VERIFY = true, WAIT_TURN = true, HEALTH = true, ATOMIC = true, RECOVER_ALL = false).* }
module noVerify { import appUpdater(VERIFY = false, WAIT_TURN = true, HEALTH = true, ATOMIC = true, RECOVER_ALL = true).* }
module noTurnWait { import appUpdater(VERIFY = true, WAIT_TURN = false, HEALTH = true, ATOMIC = true, RECOVER_ALL = true).* }
module noHealth { import appUpdater(VERIFY = true, WAIT_TURN = true, HEALTH = false, ATOMIC = true, RECOVER_ALL = true).* }
module deleteFirst { import appUpdater(VERIFY = true, WAIT_TURN = true, HEALTH = true, ATOMIC = false, RECOVER_ALL = true).* }
