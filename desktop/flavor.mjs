// Kriya One desktop shell: the build's flavour (NAT-SEC2), with no `electron` import so node --test can run it.
//
// Debugging switches: Electron has no fuse for Chromium's DevTools endpoint, so the release refuses those switches here,
// before any window or session exists (the fuses written by scripts/electron-fuses.mjs already make --inspect,
// NODE_OPTIONS and ELECTRON_RUN_AS_NODE inert). Anything that could drive a person's signed-in panel from outside is
// closed in the release build.

export const RELEASE = Object.freeze({ flavor: 'release', title: 'Kriya One', appUserModelId: 'in.getkriya.one' });

/** Chromium / Node switches that open a debugger or a DevTools endpoint into the running app. */
export const DEBUG_SWITCHES = Object.freeze(['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'inspect', 'inspect-brk', 'inspect-port', 'inspect-publish-uid']);

/** The flavour of the build whose shell lives in `shellDir`: the release. */
export function readFlavor(_shellDir) {
  return RELEASE;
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
 * Called first thing in main.mjs with the Electron `app`: exits when a debugging switch is on the command line.
 * Returns the flavour profile ({ flavor, title, appUserModelId }).
 */
export function startFlavor({ app, shellDir, argv = process.argv, exit = (code) => process.exit(code), log = (m) => process.stderr.write(`${m}\n`) }) {
  const profile = readFlavor(shellDir);
  const bad = debugSwitches((s) => app.commandLine.hasSwitch(s), argv);
  if (bad.length) {
    log(`Kriya One: refusing to start with debugging switches (${bad.map((s) => `--${s}`).join(', ')}): they would let another program drive your signed-in Kriya.`);
    exit(1);
  }
  return profile;
}
