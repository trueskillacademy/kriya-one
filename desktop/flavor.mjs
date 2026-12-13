// Kriya One desktop shell: which flavour this build is (NAT-TEST1 / NAT-SEC2), with no `electron` import so
// node --test can run it.
//
// A build is the release unless the packager put lab-flavor.json next to the shell (Resources/app on macOS,
// shell\resources\app on Windows); it is never an env var or a command-line switch. The lab flavour ("Kriya One Lab",
// REPORT nat-sim-vs-real-gaps §6) is the same code with its own name, app id, data folder, instance, port and tmux
// socket, so it runs side by side with a person's real Kriya One without touching it.
//
// Debugging switches: Electron has no fuse for Chromium's DevTools endpoint, so the release refuses those switches here,
// before any window or session exists (the fuses written by scripts/electron-fuses.mjs already make --inspect,
// NODE_OPTIONS and ELECTRON_RUN_AS_NODE inert). Only the lab opens CDP, on 127.0.0.1.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const FLAVOR_FILE = 'lab-flavor.json';

export const RELEASE = Object.freeze({ flavor: 'release', title: 'Kriya One', appUserModelId: 'in.getkriya.one' });

/** Chromium / Node switches that open a debugger or a DevTools endpoint into the running app. */
export const DEBUG_SWITCHES = Object.freeze(['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'inspect', 'inspect-brk', 'inspect-port', 'inspect-publish-uid']);

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
const validPort = (p) => Number.isInteger(p) && p >= 1024 && p <= 65000;

/**
 * The flavour of the build whose shell lives in `shellDir`: RELEASE, or the lab profile from its lab-flavor.json
 * ({ flavor:'lab', commit, builtAt, title, appUserModelId, instance, dataDirName, port, cdpPort }).
 * A lab-flavor.json that cannot be read or is not a lab profile is an error, never a silent release.
 */
export function readFlavor(shellDir) {
  const file = path.join(shellDir || '', FLAVOR_FILE);
  if (!shellDir || !fs.existsSync(file)) return RELEASE;
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (j?.flavor !== 'lab') throw new Error(`${file}: flavor must be "lab"`);
  const instance = NAME_RE.test(j.instance || '') ? j.instance : 'lab';
  if (instance === 'assistant') throw new Error(`${file}: the lab must not use the release instance name`);
  const dataDirName = /^[A-Za-z0-9._-]+$/.test(j.dataDirName || '') && j.dataDirName !== 'Kriya' ? j.dataDirName : 'KriyaLab';
  const port = validPort(j.port) && j.port !== 8810 ? j.port : 8830;
  const cdpPort = Number.isInteger(j.cdpPort) && j.cdpPort >= 0 && j.cdpPort <= 65535 ? j.cdpPort : 0;
  return Object.freeze({
    flavor: 'lab',
    title: typeof j.title === 'string' && j.title.trim() && j.title !== RELEASE.title ? j.title.trim() : 'Kriya One Lab',
    appUserModelId: typeof j.appUserModelId === 'string' && j.appUserModelId.endsWith('.lab') ? j.appUserModelId : 'in.getkriya.one.lab',
    instance,
    dataDirName,
    port,
    cdpPort,
    commit: String(j.commit || ''),
    builtAt: String(j.builtAt || ''),
  });
}

/** The debugging switches present on this command line (`has(name)` is app.commandLine.hasSwitch), plus --inspect* in argv. */
export function debugSwitches(has, argv = process.argv) {
  const found = DEBUG_SWITCHES.filter((s) => {
    try {
      return has(s);
    } catch {
      return false;
    }
  });
  for (const a of argv.slice(1)) {
    const m = /^--((?:remote-debugging|inspect)[a-z-]*)/.exec(a);
    if (m && !found.includes(m[1])) found.push(m[1]);
  }
  return found;
}

/**
 * The lab's instance, data folder and port, forced into `env` (the launcher, kriya-native.sh/.ps1 and the backend all
 * read them), so nothing it starts can land in a person's ~/Kriya/assistant. Returns the values set.
 */
export function labInstanceEnv(profile, env = process.env, home = os.homedir()) {
  const base = env.USERPROFILE || env.HOME || home;
  const set = { KRIYA_ONE_NAME: profile.instance, KRIYA_DIR: path.join(base, profile.dataDirName), KRIYA_ONE_PORT: String(profile.port) };
  Object.assign(env, set);
  return set;
}

/**
 * Called first thing in main.mjs with the Electron `app`. Release: exits when a debugging switch is on the command line.
 * Lab: forces the lab instance env and opens CDP on 127.0.0.1 (cdpPort, 0 = a free port Chromium writes to
 * <userData>/DevToolsActivePort). Returns the flavour profile.
 */
export function startFlavor({ app, shellDir, env = process.env, argv = process.argv, exit = (code) => process.exit(code), log = (m) => process.stderr.write(`${m}\n`) }) {
  const profile = readFlavor(shellDir);
  if (profile.flavor !== 'lab') {
    const bad = debugSwitches((s) => app.commandLine.hasSwitch(s), argv);
    if (bad.length) {
      log(`Kriya One: refusing to start with debugging switches (${bad.map((s) => `--${s}`).join(', ')}): they would let another program drive your signed-in Kriya.`);
      exit(1);
    }
    return profile;
  }
  labInstanceEnv(profile, env);
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
  app.commandLine.appendSwitch('remote-debugging-port', String(profile.cdpPort));
  return profile;
}
