// Kriya Native self-updater. NAT-FV1 Layer 2. Mirrors server/nativeupdater.ts + server/main.ts + the launchers:
//   stageAndApply: update-pending.json written, then appDir -> .prev, candidate -> appDir, exit 75
//   bootAfterLock (main.ts): FIXED takes the single-instance lock first, a duplicate exits 78 uncounted (F6);
//     shipped counted the boot attempt before the lock. confirmOrRollbackOnBoot boot: attempts+1, > 2 => rollbackUpdate
//   recoverInterruptedSwap + kriya-native.sh / .ps1 restore_interrupted_update: .prev back when appDir is gone (F4)
//   confirmAfterSoak (main.ts listen): FIXED confirms only after /healthz answers, the soak window passes and
//     /healthz answers again; a failed self-check rolls back (F5). Shipped confirmed on listen() alone.
// FIXED = false: ws/native-only-ga 285c5ff (module `shipped`) · FIXED = true: NAT-FV1 (module `fixed`).
module nativeUpdater {
  const FIXED: bool
  var app: str          // what is in appDir: "old" | "new" | "none"
  var prev: str         // <appDir>.prev: "old" | "none"
  var status: str       // update-pending.json: none | pending | confirmed | rolled_back | interrupted
  var attempts: int
  var alive: bool       // a Kriya process is running from appDir
  var booted: bool      // that process passed the boot phase (it counted an attempt for the pending update)
  var newIsBad: bool    // the downloaded build crashes shortly after listen()
  var swapping: bool    // between the two renames
  var kills: int        // outside crashes (power loss, kill -9) of a booted process while the update was pending

  action init = { nondet bad = Set(true, false).oneOf()
    all { app' = "old", prev' = "none", status' = "none", attempts' = 0, alive' = true, booted' = true,
          newIsBad' = bad, swapping' = false, kills' = 0 } }

  action apply = all { alive, app == "old", not(swapping), status != "pending",
    status' = "pending", attempts' = 0, app' = "none", prev' = "old", swapping' = true, kills' = 0,
    alive' = alive, booted' = booted, newIsBad' = newIsBad }
  action finishSwap = all { swapping, alive, app' = "new", swapping' = false, alive' = false, booted' = false, // exit 75
    prev' = prev, status' = status, attempts' = attempts, newIsBad' = newIsBad, kills' = kills }
  action crash = all { alive, alive' = false, swapping' = false, booted' = false,       // power loss, OOM, kill -9
    kills' = if (status == "pending" and booted and app != "none") kills + 1 else kills,
    app' = app, prev' = prev, status' = status, attempts' = attempts, newIsBad' = newIsBad }
  // The supervisor / launcher starts Kriya: server/main.ts runs only if appDir has it. FIXED: the launcher first puts
  // .prev back when appDir is gone (F4).
  action launcherRestore = all { FIXED, not(alive), app == "none", prev != "none",
    app' = prev, prev' = "none", status' = "interrupted", attempts' = attempts, alive' = false, booted' = false,
    newIsBad' = newIsBad, swapping' = false, kills' = kills }
  action bootPhase(dup: bool): bool = all { app != "none", newIsBad' = newIsBad, swapping' = false, kills' = kills,
    if (FIXED and dup)                                       // F6: the lock is held, exit 78 before counting
      all { app' = app, prev' = prev, status' = status, attempts' = attempts, alive' = alive, booted' = booted }
    else if (FIXED and status == "pending" and prev == "none")   // recoverInterruptedSwap: .prev gone, old kept
      all { app' = app, prev' = prev, status' = "interrupted", attempts' = attempts, alive' = true, booted' = true }
    else if (status == "pending" and attempts + 1 > 2)       // rollbackUpdate, exit 75
      all { app' = prev, prev' = "none", status' = "rolled_back", attempts' = attempts, alive' = false, booted' = false }
    else all { app' = app, prev' = prev, status' = status,
               attempts' = if (status == "pending") attempts + 1 else attempts,
               alive' = true,                                // a shipped duplicate exits 78 after counting
               booted' = if (dup) booted else true } }
  action boot = all { not(alive), bootPhase(false) }
  action duplicateLaunch = all { alive, bootPhase(true) }   // a second launch while one runs
  action confirmHealthy = all { alive, booted, status == "pending", not(swapping),
    not(FIXED) or app != "new" or not(newIsBad),             // F5: /healthz + soak + /healthz catch a bad build
    status' = "confirmed",
    app' = app, prev' = prev, attempts' = attempts, alive' = alive, booted' = booted, newIsBad' = newIsBad,
    swapping' = false, kills' = kills }
  action soakFails = all { FIXED, alive, booted, status == "pending", app == "new", newIsBad,  // F5: rolled back at once
    app' = prev, prev' = "none", status' = "rolled_back", attempts' = attempts, alive' = false, booted' = false,
    newIsBad' = newIsBad, swapping' = false, kills' = kills }
  action badBuildDies = all { alive, app == "new", newIsBad, alive' = false, booted' = false,
    app' = app, prev' = prev, status' = status, attempts' = attempts, newIsBad' = newIsBad, swapping' = swapping,
    kills' = kills }

  action step = any { apply, finishSwap, crash, boot, duplicateLaunch, confirmHealthy, soakFails, badBuildDies,
    launcherRestore }

  def canStart = app != "none" or (FIXED and prev != "none")
  val AlwaysBootable = alive or canStart                        // a stopped Kriya can always start again
  val NeverKeepBadBuild = not(status == "confirmed" and app == "new" and newIsBad)
  // A good build is rolled back only when it really failed to come up maxAttempts (2) times: killed from outside
  // before it could confirm. No pure boot counter can tell that from a bad build, and it fails safe to the old one.
  val NeverRollBackGoodBuild = (status == "rolled_back" and not(newIsBad)) implies kills >= 2
  val NoLostBuild = not(app == "none" and prev == "none")   // the swap never loses both copies
  val Safety = AlwaysBootable and NeverKeepBadBuild and NeverRollBackGoodBuild and NoLostBuild
}
module shipped { import nativeUpdater(FIXED = false).* }
module fixed { import nativeUpdater(FIXED = true).* }
