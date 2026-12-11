// SEC-PATH: first, before anything looks a program up (server/syspath.ts).
import './syspath.ts';
import fs from 'node:fs';
import path from 'node:path';
import { stopAllApps } from './apps.ts';
import { config, paths } from './config.ts';
import { startSweep as startAudioJobs } from './audiorender.ts';
import { startAutomations } from './automations.ts';
import { startCanvasPrune } from './canvasprune.ts';
import { startTrashPurge } from './deletes.ts';
import { cancelStaleApprovals } from './canvas.ts';
import { attachCanvasUpgrades, attachUpgrades, createCanvasServer, createServer } from './http.ts';
import { acquireInstanceLock, EXIT_ADDR_IN_USE, EXIT_ALREADY_RUNNING, EXIT_RESTART } from './instancelock.ts';
import { restartMaster, startMaster, writeMasterFiles } from './master.ts';
import { isNative } from './runtime.ts';
import { onPath } from './safeenv.ts';
import { getDirectSessionHost } from './sessionhost.ts';
import { store } from './store.ts';
import { startStubMaster } from './stubmaster.ts';
import * as memlog from './memlog.ts';
import * as memsearch from './memsearch.ts';
import { loadTools } from './tools.ts';
import { guardTools } from './toolguard.ts';
import { startJail, startOrphanReaper } from './jailboot.ts';
import { ensureEgressProxy, stopEgressProxy } from './egressproxy.ts';
import { stopCanary } from './jail.ts';
import { liveSessionNames, resumeWorkers } from './workers.ts';
import { resume as resumeBrowserHandoffs } from './browserhandoff.ts';
import * as one from './one.ts';
import * as coach from './coach.ts';
import * as oneHosts from './onehosts.ts';
import * as jobs from './jobs.ts';
import * as lag from './lag.ts';
import { voiceHost } from './voicehost.ts';

// upa: boot the store and toolbox, serve the control panel, start (or re-attach to) the master and workers.

// Kriya One (KRIYA_MODE=one): its own folder, the cookie key and the env the rest reads, before anything uses them.
one.init();
const local = ['127.0.0.1', 'localhost', '::1'].includes(config.host);
if (!local && !config.password) {
  console.error(`Refusing to listen on ${config.host} without UPA_PASSWORD.`);
  process.exit(1);
}
// Kriya One installs Claude Code on first use (engineinstall.ts: it isn't in the image), so only the rest must be here.
// Native mode (D13, KRIYA_RUNTIME=native): zero-dependency desktops (Windows, fresh macOS/Linux) may not have tmux or jq
// installed; warn rather than refusing to boot the panel/canvas server.
const requiredBins = isNative()
  ? (config.mode === 'one' ? [] : [config.claudeBin])
  : (config.mode === 'one' ? ['tmux', 'jq'] : ['tmux', 'jq', config.claudeBin]);
for (const bin of requiredBins) {
  // Looked up here, nothing run (SEC-PATH: `which` from the PATH was the first program a planted file could be).
  if (!onPath(bin)) {
    console.error(`upa needs ${bin} on the PATH.`);
    process.exit(1);
  }
}
if (isNative()) {
  for (const bin of ['tmux', 'jq']) {
    if (!onPath(bin)) console.error(`kriya-native: optional ${bin} not found on PATH`);
  }
}

// L10: cross-OS single-instance PID lockfile (atomic O_EXCL with stale-PID recovery) prevents duplicate starts from
// corrupting state.json and exits with EXIT_ALREADY_RUNNING (78) so supervisors don't crash-loop.
const instanceLock = process.env.UPA_NO_INSTANCE_LOCK === '1'
  ? null
  : acquireInstanceLock(path.join(paths.state, 'kriya-one.lock'));
if (instanceLock && !instanceLock.ok) {
  console.error(`upa: ${instanceLock.reason} (lock: ${instanceLock.lockFile})`);
  process.exit(EXIT_ALREADY_RUNNING);
}

store.load();
// MC1: coach workers left running by the last server are stopped (after the load: coach.ts endStaleSessions).
if (one.isOne()) coach.endStaleSessions();
// 0.4.14 (responsiveness, docs/RESPONSIVE.md): the event-loop lag monitor knows what the jobs process runs, and a
// blocked event loop (seen by the jobs process: its heartbeat stops) gets a Node diagnostic report on SIGUSR2, in
// state/diagnostics/, with the stack where it is stuck.
lag.setJobsProbe(jobs.running);
try {
  process.report.directory = path.join(paths.state, 'diagnostics');
  process.report.signal = 'SIGUSR2';
  process.report.reportOnSignal = true;
  process.report.excludeEnv = true;
  fs.mkdirSync(process.report.directory, { recursive: true, mode: 0o700 });
} catch (e) {
  console.error(`upa: no diagnostic reports (${(e as Error).message})`);
}
// Kriya One: machines joined with Kriya Host, and the host workers on them (the launchpad's modules, in process),
// after the store: relays waiting since the last run land in the inbox.
await oneHosts.init().catch((e) => console.error(`kriya-one: Kriya Host machines are off: ${(e as Error).message}`));
// Item-less approvals a later request superseded before that was automatic (item 96): cancelled, so no panel offers them.
cancelStaleApprovals();
startCanvasPrune();
// CV1: Recently deleted keeps what was deleted 7 days; purged now and hourly (deletes.ts).
startTrashPurge();
// Audio files being made (render_audio): a tab that stopped rendering one gives it back; one nobody takes fails.
startAudioJobs();
loadTools();
// SEC1: the command jail's state (Settings badge, a notice when the kernel can't) and the canary watch.
startJail();
// S6: natively, guarded commands and engines reach the network through the loopback egress proxy (egressproxy.ts).
if (isNative()) await ensureEgressProxy(config.port);
startOrphanReaper(liveSessionNames);
// The agent's own tools: a git repo each, changes since the last run committed and checked (toolguard.ts). After the
// server listens (0.4.14): its children are asynchronous and never hold the first requests.
setTimeout(() => void guardTools('boot'), 1000).unref();
writeMasterFiles();
// Long-term memory (0.4.12, MEM1): the memory write log (its snapshot on the first start) and the memory index, which
// indexes memory/, the archived chats and the chat in the background (a 0.4.11 install's on its first start).
memlog.init();
memlog.onChange(() => memsearch.kick());
memsearch.init();

const server = createServer();
attachUpgrades(server);
// L11: exit with a distinct non-restartable exit code (78) on EADDRINUSE so launchd/systemd/Windows supervisors do not crash-loop.
server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(`upa: failed to bind ${config.host}:${config.port} (${e.code ?? e.message})`);
  cleanupBeforeExit();
  process.exit(e.code === 'EADDRINUSE' ? EXIT_ADDR_IN_USE : 1);
});
// Canvas pages and tool apps on their own origin (canvasorigin.ts). If the port is taken the panel falls back to an
// opaque origin on its own port (it checks the canvas origin answers as this server first).
const canvasServer = config.canvasPort ? createCanvasServer() : null;
if (canvasServer) attachCanvasUpgrades(canvasServer);
canvasServer?.on('error', (e) => console.error(`upa: the canvas origin is off (port ${config.canvasPort}: ${(e as Error).message})`));
canvasServer?.listen(config.canvasPort, config.host, () => console.log(`upa: canvas origin on port ${config.canvasPort}`));
server.listen(config.port, config.host, () => {
  console.log(`upa: http://${config.host}:${config.port}  (data: ${paths.home})`);
  if (process.env.UPA_NO_AGENTS === '1') {
    // Tests and demos: a canned master that answers the inbox (UPA_STUB_MASTER=1).
    if (process.env.UPA_STUB_MASTER === '1') startStubMaster();
    return;
  }
  // Kriya One starts the agents once its first-run setup is finished (at once when it is).
  one.whenReady(async () => {
    // Kriya One: the engines' CLIs it doesn't ship (Claude Code, Antigravity) are installed into the volume first when
    // missing or older than the pin (an upgrade from an image that had them): the master waits for its own.
    await one.ensureEngineClis().catch((e) => console.error(`kriya-one: engine CLIs: ${(e as Error).message}`));
    one.startEngines();
    startMaster();
    // Before the workers resume: an automation's worker that finishes now reports to its run.
    startAutomations();
    resumeWorkers();
    resumeBrowserHandoffs();
  });
  // A new Claude sign-in: the master starts again on it (it may have started signed out).
  one.onSignedIn(() => one.setupDone() && void restartMaster().catch((e) => console.error(`kriya-one: master restart: ${(e as Error).message}`)));
});

function cleanupBeforeExit() {
  // Agent sessions keep running in tmux; DirectSessionHost child processes are stopped cleanly.
  store.flush();
  jobs.stop();
  voiceHost.stopSync();
  stopAllApps();
  stopCanary();
  void stopEgressProxy();
  void getDirectSessionHost()?.killAll().catch(() => {});
  if (instanceLock && instanceLock.ok) instanceLock.release();
}

function closeHttpServers(done: () => void) {
  let left = canvasServer ? 2 : 1;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(t);
    done();
  };
  const onClosed = () => {
    if (--left <= 0) finish();
  };
  const t = setTimeout(finish, 2000);
  t.unref?.();
  try {
    server.close(onClosed);
    server.closeAllConnections?.();
  } catch {
    onClosed();
  }
  if (canvasServer) {
    try {
      canvasServer.close(onClosed);
      canvasServer.closeAllConnections?.();
    } catch {
      onClosed();
    }
  }
}

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  cleanupBeforeExit();
  closeHttpServers(() => process.exit(0));
}

one.registerShutdownHandler(() => shutdown());

one.registerRestartHandler((mode) => {
  if (shuttingDown) return;
  shuttingDown = true;
  cleanupBeforeExit();
  closeHttpServers(() => {
    if (mode === 'launchd' || mode === 'systemd' || mode === 'supervisor') {
      // Non-zero exit 75 tells launchd (KeepAlive: SuccessfulExit=false), systemd (Restart=on-failure),
      // and the Windows PowerShell supervisor to relaunch cleanly.
      process.exit(EXIT_RESTART);
    } else if (mode === 'respawn') {
      one.respawnDetachedSelf();
      process.exit(0);
    } else {
      process.exit(0);
    }
  });
});

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// L20: handle SIGHUP gracefully (log and stay up when a controlling terminal detaches in native mode).
process.on('SIGHUP', () => {
  console.log('upa: received SIGHUP (ignored; server remains running)');
});
