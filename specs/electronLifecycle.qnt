// Kriya One desktop shell (Electron) · Local vs Remote mode picker, single-instance lock, tray close / quit.
// NAT-FV1 Layer 2. Mirrors desktop/main.mjs (ws/native-only-ga 285c5ff):
//   app.requestSingleInstanceLock() else quit; 'second-instance' → showMain() (no new window)
//   boot() → resolveStartupMode → bootLocal | bootRemote | openModePicker; each bumps bootSeq
//   bootLocal → ensureBackend(seq): healthy? else waitHealthy(3 s), then run('start') (the local backend, detached)
//     F11 (found here, fixed in ws/native-only-ga after 285c5ff): ensureBackend(seq) re-checks
//     `seq !== bootSeq || activeMode !== 'local'` after the wait, before run('start'); at 285c5ff it did not, so a
//     switch to Remote during that wait still started the local backend
//   tray: local → 'Quit Kriya completely' (quitPlan('local'): stop the backend, confirm) · remote / picker →
//     'Quit Kriya' (quitPlan('remote'): no stop) · window close → hide while a tray exists and the mode is not picker
// SEQ_GUARD = true is the F11 fix (ensureBackend(seq) returns before run('start') when seq !== bootSeq).
// Module `fixed` = today's desktop/main.mjs (with SEQ_GUARD); `shipped` = 285c5ff, before F11; `noLock` drops the
// single-instance lock.
module electronLifecycle {
  const SEQ_GUARD: bool
  const SINGLE_LOCK: bool

  var mode: str            // activeMode: "picker" | "local" | "remote"
  var bootSeq: int
  var pendingStart: int    // the bootSeq of an ensureBackend between its health wait and run('start'), -1 = none
  var backend: str         // the local backend: "stopped" | "running"
  var startedInRemote: bool // a local backend start was issued while the window was in Remote mode
  var stoppedInRemote: bool // the local backend was stopped by a quit made in Remote mode
  var windows: int         // BrowserWindows of Kriya One
  var visible: bool
  var exited: bool         // app.exit / app.quit

  action init = all {
    nondet b = Set("stopped", "running").oneOf()
    all { mode' = "picker", bootSeq' = 0, pendingStart' = -1, backend' = b, startedInRemote' = false,
      stoppedInRemote' = false, windows' = 1, visible' = true, exited' = false }
  }
  def quitStops(m: str): bool = m == "local"                               // lib.quitPlan(m).stopBackend
  action same = all { startedInRemote' = startedInRemote, stoppedInRemote' = stoppedInRemote }

  // ---- user actions in the window / tray / the OS
  action pickLocal = all { not(exited), bootSeq < 6, mode' = "local", bootSeq' = bootSeq + 1,
    pendingStart' = if (backend == "running") -1 else bootSeq + 1,        // healthy → no start
    backend' = backend, windows' = windows, visible' = true, exited' = false, same }
  action connectRemote = all { not(exited), bootSeq < 6, mode' = "remote", bootSeq' = bootSeq + 1,
    pendingStart' = pendingStart, backend' = backend, windows' = windows, visible' = true, exited' = false, same }
  action switchMode = all { not(exited), mode != "picker", bootSeq < 6, mode' = "picker", bootSeq' = bootSeq + 1,
    pendingStart' = pendingStart, backend' = backend, windows' = windows, visible' = true, exited' = false, same }
  action launchAgain = all { not(exited),                                   // the user opens Kriya One again
    windows' = if (SINGLE_LOCK) windows else windows + 1, visible' = true,
    mode' = mode, bootSeq' = bootSeq, pendingStart' = pendingStart, backend' = backend, exited' = false, same }
  action closeWindow = all { not(exited), visible,
    if (mode != "picker") all { visible' = false, exited' = false }       // hide to the tray, nothing stops
    else all { visible' = false, exited' = true },                         // window-all-closed: quit, no stop
    mode' = mode, bootSeq' = bootSeq, pendingStart' = pendingStart, backend' = backend, windows' = windows, same }
  action quit = all { not(exited), exited' = true, visible' = false,
    backend' = if (mode == "local") "stopped" else backend,                // quitPlan(activeMode): stop only in local
    stoppedInRemote' = (stoppedInRemote or (mode == "remote" and quitStops(mode))),
    startedInRemote' = startedInRemote,
    mode' = mode, bootSeq' = bootSeq, pendingStart' = -1, windows' = windows }

  // ---- system steps
  action startIssued = all { pendingStart >= 0, not(exited), pendingStart' = -1,
    if (SEQ_GUARD and pendingStart != bootSeq) all { backend' = backend, startedInRemote' = startedInRemote }
    else all { backend' = "running", startedInRemote' = (startedInRemote or mode == "remote") },
    stoppedInRemote' = stoppedInRemote, mode' = mode, bootSeq' = bootSeq, windows' = windows, visible' = visible,
    exited' = exited }
  action backendStops = all { backend == "running", backend' = "stopped",  // a crash, `kriya-native.sh stop`
    mode' = mode, bootSeq' = bootSeq, pendingStart' = pendingStart, windows' = windows, visible' = visible,
    exited' = exited, same }

  action step = any { pickLocal, connectRemote, switchMode, launchAgain, closeWindow, quit, startIssued, backendStops }

  val RemoteNeverStartsLocal = not(startedInRemote)
  val RemoteQuitNeverStopsLocal = not(stoppedInRemote)
  val SingleWindow = windows <= 1
  val Safety = RemoteNeverStartsLocal and RemoteQuitNeverStopsLocal and SingleWindow
}
module shipped { import electronLifecycle(SEQ_GUARD = false, SINGLE_LOCK = true).* }
module fixed { import electronLifecycle(SEQ_GUARD = true, SINGLE_LOCK = true).* }
module noLock { import electronLifecycle(SEQ_GUARD = true, SINGLE_LOCK = false).* }
