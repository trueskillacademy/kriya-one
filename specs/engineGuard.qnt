// Kriya Native · engine selection/switching + the fail-closed security guard. NAT-FV1 Layer 2. Mirrors:
//   server/nativeguard.ts requireNativeGuard: KRIYA_NATIVE_GUARD=unguarded → 'unguarded'; else an unavailable guard
//     throws NativeGuardUnavailableError (the session does not start); the probe is cached for the process's life
//   server/engineguard.ts engineGuard: every engine session start (master and workers) goes through it
//   server/session.ts sessionJailed (name !== 'master' && native && guard) · claudeArgs: `--setting-sources user`
//     only when jailed && name !== 'master' (def9387: master/CLAUDE.md always loads)
//   server/one.ts setEngine (saves the choice, reports `restart` once set up) · /api/one/setup/finish →
//     applySavedEngineToRuntime(s.engine) before readyHooks (f94e10e) · restartMaster
// FAIL_CLOSED / MASTER_FIX / APPLY_ON_FINISH = true is today's code (module `current`); the other modules flip one of them to show the
// properties are not vacuous: each is violated by the bug it guards against.
module engineGuard {
  const FAIL_CLOSED: bool
  const MASTER_FIX: bool
  const APPLY_ON_FINISH: bool
  pure val ENGINES = Set("claude", "agy", "codex")

  var unguardedEnv: bool    // KRIYA_NATIVE_GUARD=unguarded (the user's explicit, recorded choice)
  var guardAvail: bool      // this process's cached probe: bwrap / Seatbelt / AppContainer usable
  var chosen: str           // s.engine (chosenEngine)
  var running: str          // config.masterHarness (runningEngine)
  var setupDone: bool
  var restartOffered: bool  // setEngine answered `restart` and the user has not restarted yet
  var master: str           // "none" | "guarded" | "unguarded" | "refused"
  var masterRestricted: bool // the master's argv carries --setting-sources user
  var worker: str           // an untrusted worker: "none" | "guarded" | "unguarded" | "refused"
  var workerRestricted: bool

  // engineGuard → requireNativeGuard
  def startMode: str = if (unguardedEnv) "unguarded" else if (guardAvail) "guarded"
                       else if (FAIL_CLOSED) "refused" else "unguarded"
  def jailed(isMaster: bool): bool = (not(isMaster) or not(MASTER_FIX)) and guardAvail     // sessionJailed
  def restrict(isMaster: bool): bool = jailed(isMaster) and (not(isMaster) or not(MASTER_FIX)) // claudeArgs

  action init = all {
    nondet u = Set(true, false).oneOf()
    nondet g = Set(true, false).oneOf()
    all { unguardedEnv' = u, guardAvail' = g, chosen' = "claude", running' = "claude", setupDone' = false,
      restartOffered' = false, master' = "none", masterRestricted' = false, worker' = "none",
      workerRestricted' = false }
  }

  action chooseEngine = all {
    nondet e = ENGINES.oneOf()
    all { chosen' = e, restartOffered' = (setupDone and e != running),
      unguardedEnv' = unguardedEnv, guardAvail' = guardAvail, running' = running, setupDone' = setupDone,
      master' = master, masterRestricted' = masterRestricted, worker' = worker, workerRestricted' = workerRestricted }
  }
  // /api/one/setup/finish: the saved engine becomes the runtime's, then the master starts (readyHooks).
  action finishSetup = all { not(setupDone), setupDone' = true, running' = if (APPLY_ON_FINISH) chosen else running, restartOffered' = false,
    master' = startMode, masterRestricted' = restrict(true),
    unguardedEnv' = unguardedEnv, guardAvail' = guardAvail, chosen' = chosen, worker' = worker,
    workerRestricted' = workerRestricted }
  // The user restarts the master (the restart the page offered, or Settings): it starts on the chosen engine.
  action restartMaster = all { setupDone, running' = chosen, restartOffered' = false,
    master' = startMode, masterRestricted' = restrict(true),
    unguardedEnv' = unguardedEnv, guardAvail' = guardAvail, chosen' = chosen, setupDone' = setupDone,
    worker' = worker, workerRestricted' = workerRestricted }
  action startWorker = all { setupDone, worker' = startMode, workerRestricted' = restrict(false),
    unguardedEnv' = unguardedEnv, guardAvail' = guardAvail, chosen' = chosen, running' = running,
    setupDone' = setupDone, restartOffered' = restartOffered, master' = master, masterRestricted' = masterRestricted }
  // Kriya restarts (an upgrade, a reboot, the user changes KRIYA_NATIVE_GUARD): the probe runs again, sessions stop,
  // the master comes back on the saved engine once set up.
  action restartServer = all {
    nondet u = Set(true, false).oneOf()
    nondet g = Set(true, false).oneOf()
    all { unguardedEnv' = u, guardAvail' = g, running' = chosen, restartOffered' = false, chosen' = chosen,
      setupDone' = setupDone,
      master' = if (not(setupDone)) "none"
                else if (u) "unguarded" else if (g) "guarded" else if (FAIL_CLOSED) "refused" else "unguarded",
      masterRestricted' = (setupDone and not(MASTER_FIX) and g),
      worker' = "none", workerRestricted' = false }
  }

  action step = any { chooseEngine, finishSetup, restartMaster, startWorker, restartServer }

  def started(s: str): bool = s == "guarded" or s == "unguarded"
  // Never silently degraded: a session runs unguarded only by the explicit KRIYA_NATIVE_GUARD=unguarded; it runs
  // "guarded" only when the guard is really there; otherwise the start is refused.
  val GuardedOrRefused =
    (worker == "unguarded" implies unguardedEnv) and (master == "unguarded" implies unguardedEnv)
    and (worker == "guarded" implies guardAvail) and (master == "guarded" implies guardAvail)
  val WorkerIsolated = worker == "guarded" implies workerRestricted        // a cloned repo's .claude/ never loads
  val MasterLoadsInstructions = not(masterRestricted)                      // master/CLAUDE.md (SAY:, identity) loads
  val EngineConsistent = (setupDone and started(master) and not(restartOffered)) implies running == chosen
  val Safety = GuardedOrRefused and WorkerIsolated and MasterLoadsInstructions and EngineConsistent
}
module current { import engineGuard(FAIL_CLOSED = true, MASTER_FIX = true, APPLY_ON_FINISH = true).* }
module failOpen { import engineGuard(FAIL_CLOSED = false, MASTER_FIX = true, APPLY_ON_FINISH = true).* }
module preDef9387 { import engineGuard(FAIL_CLOSED = true, MASTER_FIX = false, APPLY_ON_FINISH = true).* }
module preF94e10e { import engineGuard(FAIL_CLOSED = true, MASTER_FIX = true, APPLY_ON_FINISH = false).* }
