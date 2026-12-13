// test/real-env/lib/fixtures.mjs: the REAL-ENV fixtures that need more than the sidecar's routes.
//
// releaseTwin(): RE-00's other half. A second instance ("re00", port 8850, data ~/KriyaLab/re00) of the RELEASE
// artefact, started with exactly the command the release desktop shell runs for its backend (desktop/lib.mjs
// backendCommand: kriya-native.sh install on Linux, the bundle's kriya-launcher on macOS, kriya-native.ps1 on Windows)
// and the shell's clean desktop env. Only its name, folder and port differ from a person's install, and RE-00
// normalises exactly those away. It never touches ~/Kriya or the "assistant" instance.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanEnv, instancePaths } from '../sidecar/paths.mjs';
import { KriyaClient } from '../sidecar/kriya.mjs';
import { CONTROL, LAB_DIR, waitFor } from './lab.mjs';

export const TWIN = { name: 're00', port: Number(process.env.REAL_ENV_TWIN_PORT || 0) || 8850, dataDir: path.join(LAB_DIR, 're00') };

/**
 * the Linux test server is shared: another person's Kriya may already listen on 8850. The twin takes the first port from 8850
 * whose panel AND canvas (+100) ports are both free right now.
 */
export async function pickTwinPort() {
  const { portBusy } = await import('../sidecar/osinfo.mjs');
  // the twin is (re)installed on every run: a port pair that is free now, never one only remembered from before
  for (const p of Array.from({ length: 40 }, (_, i) => 8850 + i)) {
    if (!(await portBusy(p)) && !(await portBusy(p + 100))) {
      TWIN.port = p;
      return p;
    }
  }
  throw new Error('no free port pair for the release twin in 8850-8889');
}

/** The app root (the folder holding server/, scripts/, deploy/) inside a release artefact folder. */
export function appRootOf(artefact) {
  const tries = [path.join(artefact, 'resources', 'kriya'), path.join(artefact, 'Contents', 'Resources', 'kriya'), path.join(artefact, 'app'), artefact];
  return tries.find((d) => fs.existsSync(path.join(d, 'server', 'main.ts'))) ?? null;
}

/** The release shell's own backend command for the twin (desktop/lib.mjs backendCommand, first start). */
export function twinCommand(artefact, platform = process.platform) {
  const appRoot = appRootOf(artefact);
  if (!appRoot) throw new Error(`no Kriya app root in ${artefact}`);
  if (platform === 'darwin') {
    const launcher = path.join(artefact, 'Contents', 'Resources', 'kriya-launcher');
    return { appRoot, cmd: '/bin/sh', args: [launcher], env: { KRIYA_NO_OPEN: '1', KRIYA_ONE_NAME: TWIN.name, KRIYA_DIR: TWIN.dataDir, KRIYA_ONE_PORT: String(TWIN.port) } };
  }
  if (platform === 'win32') {
    const ps1 = path.join(appRoot, 'deploy', 'one', 'kriya-native.ps1');
    return { appRoot, cmd: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, 'install', '-NoAutoStart', '-NoWait', '-Name', TWIN.name, '-Port', String(TWIN.port), '-Data', TWIN.dataDir, '-AppRoot', appRoot], env: {} };
  }
  const sh = path.join(appRoot, 'deploy', 'one', 'kriya-native.sh');
  // REAL_ENV_UNGUARDED=1 (run.mjs --unguarded-host): the same documented opt-out the Lab took on this host
  const unguarded = process.env.REAL_ENV_UNGUARDED === '1' ? ['--unguarded'] : [];
  return { appRoot, cmd: '/bin/sh', args: [sh, 'install', '--no-open', ...unguarded, '--name', TWIN.name, '--port', String(TWIN.port), '--data', TWIN.dataDir, '--app-root', appRoot], env: {} };
}

/** Installs and starts the release twin, then sets it up like the Lab (same engine and model). */
export async function startReleaseTwin(artefact, { engine = 'claude', model = 'claude-haiku-5-5', effort = 'low' } = {}) {
  await pickTwinPort();
  const c = twinCommand(artefact);
  const want = appRootOf(artefact) && fs.existsSync(path.join(appRootOf(artefact), 'BUILD_ID')) ? fs.readFileSync(path.join(appRootOf(artefact), 'BUILD_ID'), 'utf8').trim() : null;
  const r = spawnSync(c.cmd, c.args, { env: cleanEnv(process.env, c.env), encoding: 'utf8', timeout: 300_000 });
  if (r.status !== 0) throw new Error(`release twin install: exit ${r.status}\n${(r.stdout + r.stderr).slice(-1500)}`);
  const inst = { ...instancePaths({ name: TWIN.name, dataDir: TWIN.dataDir, port: TWIN.port }), appRoot: c.appRoot };
  const client = new KriyaClient({ base: `http://127.0.0.1:${TWIN.port}`, port: TWIN.port, controlDir: CONTROL });
  const h = await waitFor(() => client.health().then((x) => (x?.ok ? x : null)), { timeoutMs: 300_000, everyMs: 2000, what: 'the release twin /healthz' });
  // never sign in to (or set up) something that is not the twin this run started
  if (want && h.build !== want) throw new Error(`port ${TWIN.port} answers with build ${h.build}, not the release twin's ${want}: refusing to touch it`);
  await client.signIn({ engine, model, effort });
  await waitFor(() => client.master().then((m) => (m && ['idle', 'attention'].includes(m.status) ? m : null)), { timeoutMs: 300_000, everyMs: 3000, what: 'the release twin master idle' });
  return { inst, client, command: [c.cmd, ...c.args].join(' ').split(LAB_DIR).join('~/KriyaLab') };
}

/** Stops and unregisters the twin (its data folder stays for the report unless purge). */
export function stopReleaseTwin(artefact, { purge = false } = {}) {
  const appRoot = appRootOf(artefact);
  if (process.platform === 'win32') {
    spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(appRoot, 'deploy', 'one', 'kriya-native.ps1'), 'uninstall', '-Name', TWIN.name, '-Data', TWIN.dataDir], { env: cleanEnv(), timeout: 120_000 });
  } else {
    spawnSync('/bin/sh', [path.join(appRoot, 'deploy', 'one', 'kriya-native.sh'), 'uninstall', '--name', TWIN.name, '--data', TWIN.dataDir], { env: cleanEnv(), timeout: 120_000 });
  }
  if (purge) fs.rmSync(TWIN.dataDir, { recursive: true, force: true });
}

/**
 * Differences RE-00 expects between the Lab and the release twin, each with its reason. Anything else fails RE-00.
 * The build id is the only one: N and the release are two builds of one commit (a person's upgrade has it too).
 */
export const PARITY_ALLOWED = [
  { path: /^env\.(KRIYA_BUILD_ID|UPA_BUILD_ID)$/, why: 'the two builds carry their own build stamp' },
];
