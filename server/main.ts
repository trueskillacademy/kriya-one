// SET2: the console is also kept in memory, for Settings → System & diagnostics → Logs (server/onelogs.ts).
import { capture as captureConsole, shutdownCode } from './onelogs.ts';
captureConsole();
import { applySystemCa } from './systemca.ts';
import fs from 'node:fs';
import path from 'node:path';
import { stopAllApps } from './apps.ts';
import { claudeModels } from './claudemodels.ts';
import { config, paths } from './config.ts';
import { startSweep as startAudioJobs } from './audiorender.ts';
import { startAutomations } from './automations.ts';
import { startCanvasPrune } from './canvasprune.ts';
import { startTrashPurge } from './deletes.ts';
import { cancelStaleApprovals } from './canvas.ts';
import { attachCanvasUpgrades, attachUpgrades, createCanvasServer, createServer } from './http.ts';
import * as health from './health.ts';
import { acquireInstanceLock, EXIT_ADDR_IN_USE, EXIT_ALREADY_RUNNING, EXIT_RESTART } from './instancelock.ts';
import * as logRotate from './logrotate.ts';
import { prepareAgyHome } from './agy.ts';
import { sessionHome } from './agyproto.ts';
import { guardSelfCheck, homeLinkSelfCheck } from './guardinvariant.ts';
import { syncPlugin } from './skills.ts';
import { restartMaster, startMaster, writeMasterFiles } from './master.ts';
import * as nativeUpdater from './nativeupdater.ts';
import { recordServerPid } from './nativepid.ts';
import { dropOtherVersions, isNative, stableCwd } from './runtime.ts';
import { activateProgTools } from './progtools.ts';
import { onPath } from './safeenv.ts';
import { activateBundledTmux, getDirectSessionHost, resolveSessionHostKind, sessionHostLine } from './sessionhost.ts';
import { addCliToPath } from './kriyatool.ts';
import { store } from './store.ts';
import { startStubMaster } from './stubmaster.ts';
import * as memlog from './memlog.ts';
import * as memsearch from './memsearch.ts';
import { loadTools, retireStaleToolDaemons } from './tools.ts';
import { guardTools } from './toolguard.ts';
import { startJail } from './jailboot.ts';
import { ensureEgressProxy, stopEgressProxy } from './egressproxy.ts';
import { resumeWorkers } from './workers.ts';
import { resume as resumeBrowserHandoffs } from './browserhandoff.ts';
import * as one from './one.ts';
import * as coach from './coach.ts';
import * as companion from './companion.ts';
import * as os from './os.ts';
import * as universe from './universe.ts';
import * as oneHosts from './onehosts.ts';
import * as jobs from './jobs.ts';
import * as lag from './lag.ts';
import { voiceHost } from './voicehost.ts';

// NAT-TLS1: trust the OS certificate store (a company proxy's root) in this process and its children, before any download.
{
  const ca = applySystemCa({ bundleFile: path.join(paths.home, '.one', 'system-ca.pem') });
  console.log(`tls: system trust store ${ca.mode === 'off' ? 'off (NODE_USE_SYSTEM_CA=0)' : ca.mode === 'none' ? `not used (${ca.why ?? 'none'})` : `used (${ca.system} certificates${ca.bundle ? `, bundle for children: ${ca.bundle}` : ''})`}`);
}

// upa: boot the store and toolbox, serve the control panel, start (or re-attach to) the master and workers.

// NAT-UPG1: natively, run from the agent's home, never from the app (an older LaunchAgent / unit / launcher starts us
// in it): an in-place upgrade deletes the app, and every tmux server, sign-in or child started from here keeps its cwd.
if (isNative()) process.chdir(stableCwd([paths.home]));

// O3: Automatic native log rotation on boot & periodically (copytruncate-safe on launchd/Windows/nohup).
const logRotator = isNative() ? logRotate.startLogRotation() : null;

// L10: cross-OS single-instance PID lockfile (atomic O_EXCL with stale-PID recovery) prevents duplicate starts from
// corrupting state.json and exits with EXIT_ALREADY_RUNNING (78) so supervisors don't crash-loop.
// U2: Boot-time update confirmation / automatic rollback guard for Kriya Native self-updates.
// NAT-FV1 F6: the lock comes first and the boot attempt is counted only by the instance that holds it
// (nativeupdater.ts bootAfterLock): a duplicate launch exits 78 without touching update-pending.json, so it can never
// roll back a good update. Still before anything else of this build runs, so a build that crashes early is counted.
const boot = await nativeUpdater.bootAfterLock({
  native: isNative(),
  acquireLock: () => (process.env.UPA_NO_INSTANCE_LOCK === '1' ? null : acquireInstanceLock(path.join(paths.state, 'kriya-one.lock'))),
});
const instanceLock = boot.lock;
if (instanceLock && !instanceLock.ok) {
  console.error(`upa: ${instanceLock.reason} (lock: ${instanceLock.lockFile})`);
  process.exit(EXIT_ALREADY_RUNNING);
}
// NAT-ORPHAN1: unsupervised, this server's PID for kriya-native.sh stop (a self-restart is not its launcher's child).
if (isNative()) recordServerPid(process.pid);
nativeUpdater.resumeLinuxUpdate(); // NAT-LINUXUPD1: an "Update now" that was cut off, on Linux
if (boot.update?.action === 'interrupted') console.error(`kriya-native: ${boot.update.reason}`);
if (boot.update?.action === 'rolled_back') {
  console.error(`kriya-native: ${boot.update.reason ?? 'rolled back failed update to previous version'}; restarting onto restored build`);
  if (instanceLock?.ok) instanceLock.release();
  process.exit(EXIT_RESTART);
}

// Kriya One (KRIYA_MODE=one): its own folder, the cookie key and the env the rest reads, before anything uses them.
one.init();
const local = ['127.0.0.1', 'localhost', '::1'].includes(config.host);
if (!local && !config.password) {
  console.error(`Refusing to listen on ${config.host} without UPA_PASSWORD.`);
  process.exit(1);
}
if (isNative() && process.platform !== 'win32') dropOtherVersions(config.appRoot);
// NAT-NOTMUX1: the Mac and Linux apps bundle tmux (vendor/tmux): first on this process's PATH, so the sessions run on it
// whether or not the computer has its own.
const tmuxFound = activateBundledTmux();
// NAT-TOOLS1: expose bundled Node.js (node, npm, npx) without shadowing a user's newer/equal node, plus Kriya-managed
// tools (~/Kriya/bin: uv/python3, Windows MinGit) and npm cache/prefix inside Kriya's folder.
if (isNative()) activateProgTools();
// NAT-SHELL1: `kriya-tool` and `kriya` (bin/kriya-cli) last on the sessions' PATH (never shadows user commands).
addCliToPath();
if (isNative()) console.log(sessionHostLine(resolveSessionHostKind(), tmuxFound));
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

store.load();
// Kriya One: what this start changed for the user, said once in the chat (one.ts takeNotices: the low-RAM voice switch).
for (const t of one.takeNotices()) store.postChat('event', t, { kind: 'notice' });
// MC1: coach workers left running by the last server are stopped (after the load: coach.ts endStaleSessions).
if (one.isOne()) coach.endStaleSessions();
// Companion: what ran when the last server ended waits for "carry on" (companion.ts restore).
if (one.isOne()) companion.restore();
// The OS view: which of its requests goes on, and which one the restart lost (universe.ts restore).
if (one.isOne()) universe.restore();
// The OS view's parts that keep something of their own (os.ts).
if (one.isOne()) await os.init();
// 0.4.14 (responsiveness, docs/RESPONSIVE.md) & L8 (cross-OS diagnostics): configure process.report cleanly across
// Linux, macOS, and Windows (writes to <instDir>/logs/ via process.report.writeReport(); SIGUSR2 enabled only off Windows).
lag.setJobsProbe(jobs.running);
try {
  health.configureStallDiagnostics();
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
// The agent's own tools: a git repo each, changes since the last run committed and checked (toolguard.ts). After the
// server listens (0.4.14): its children are asynchronous and never hold the first requests.
setTimeout(() => void guardTools('boot'), 1000).unref();
// UPG4: a tool daemon an older build started (the web browser's, detached) is stopped; the next use starts this build's.
setTimeout(() => void Promise.all(retireStaleToolDaemons()), 1500).unref();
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
  // U2 + NAT-FV1 F5: a pending native self-update is confirmed only after this server answers its own /healthz, stays
  // up for the soak window (KRIYA_UPDATE_SOAK_MS, 60 s) and answers it again; listen() alone proves nothing. A failed
  // self-check rolls back and restarts onto the restored build.
  if (isNative()) void confirmUpdateAfterSoak();
  if (process.env.UPA_NO_AGENTS === '1') {
    // Tests and demos: a canned master that answers the inbox (UPA_STUB_MASTER=1).
    if (process.env.UPA_STUB_MASTER === '1') startStubMaster();
    return;
  }
  // The models Claude Code offers, for the model menu (Kriya One asks with its engine checks: engineregistry.ts).
  if (config.mode !== 'one' && config.masterHarness === 'claude') void claudeModels();
  // Kriya One starts the agents once its first-run setup is finished (at once when it is).
  one.whenReady(async () => {
    // Kriya One: the engines' CLIs it doesn't ship (Claude Code, Antigravity) are installed into the volume first when
    // missing or older than the pin (an upgrade from an image that had them): the master waits for its own.
    await one.ensureEngineClis().catch((e) => console.error(`kriya-one: engine CLIs: ${(e as Error).message}`));
    one.startEngines();
    // NAT-WIN3: every session start's guard plan on this machine, checked against the real blocked paths; a plan the
    // guard would refuse is logged loudly here instead of surfacing as "The turn ended early" in a chat.
    if (isNative()) {
      try {
        guardSelfCheck();
      } catch (e) {
        console.error(`!!! native guard self-check could not run: ${(e as Error).message}`);
      }
      // NAT-WIN4 (Windows): the session HOMEs and skills folders hold no junction or symlink the guarded engines
      // can't cross ("untrusted mount point"): the agy probe's HOME and the skills made as a start makes them first.
      try {
        homeLinkSelfCheck({
          prepare: () => {
            prepareAgyHome(config.agyHome, sessionHome(paths.session('.agy-probe')));
            syncPlugin();
          },
          log: (l) => (l.startsWith('!!!') ? console.error(l) : console.log(l)),
        });
      } catch (e) {
        console.error(`!!! native guard home check could not run: ${(e as Error).message}`);
      }
    }
    startMaster();
    // Before the workers resume: an automation's worker that finishes now reports to its run.
    startAutomations();
    resumeWorkers();
    resumeBrowserHandoffs();
  });
  // A new Claude sign-in: the master starts again on it (it may have started signed out).
  one.onSignedIn(() => one.setupDone() && void restartMaster().catch((e) => console.error(`kriya-one: master restart: ${(e as Error).message}`)));
});

async function confirmUpdateAfterSoak() {
  const host = ['0.0.0.0', '::', ''].includes(config.host) ? '127.0.0.1' : config.host.includes(':') ? `[${config.host}]` : config.host;
  const probe = async () => {
    const r = await fetch(`http://${host}:${config.port}/healthz`, { signal: AbortSignal.timeout(5000) });
    return r.ok && ((await r.json()) as { ok?: unknown }).ok === true;
  };
  try {
    const r = await nativeUpdater.confirmAfterSoak({ probe });
    if (r.action === 'confirmed') console.log(`kriya-native: update ${r.state?.toVersion} confirmed healthy`);
    if (r.action === 'rolled_back' && !shuttingDown) {
      console.error(`kriya-native: ${r.reason}; restarting onto restored build`);
      shuttingDown = true;
      cleanupBeforeExit();
      closeHttpServers(() => process.exit(EXIT_RESTART));
    }
  } catch (e) {
    console.error(`kriya-native: update confirm failed: ${(e as Error).message}`);
  }
}

function cleanupBeforeExit() {
  // Agent sessions keep running in tmux; DirectSessionHost child processes are stopped cleanly.
  logRotator?.stop();
  store.flush();
  jobs.stop();
  voiceHost.stopSync();
  stopAllApps();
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
  // 75 after "Restart Kriya" under a service manager (systemd, launchd, the Windows supervisor): it starts Kriya
  // again (server/onelogs.ts); 0 otherwise.
  closeHttpServers(() => process.exit(shutdownCode()));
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
