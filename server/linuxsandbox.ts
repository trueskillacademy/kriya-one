import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from './config.ts';

// NAT-LNX1 · Ubuntu 24.04+ and Kriya's Linux sandbox.
//
// Ubuntu 24.04 sets kernel.apparmor_restrict_unprivileged_userns=1: a program without an AppArmor profile that
// allows `userns` can't set up a user namespace, so bubblewrap fails ("bwrap: setting up uid map: Permission denied",
// or with --unshare-net "bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted"). Kriya runs every engine in
// bwrap and fails closed (S4), so on a default Ubuntu desktop nothing can chat until this is fixed.
//
// The fix Kriya offers mirrors Ubuntu's own bwrap-userns-restrict approach, scoped to Kriya only: a root-owned copy
// of the system's bwrap at KRIYA_BWRAP and an AppArmor profile that lets that one path create user namespaces.
// The system /usr/bin/bwrap (and every other program) stays restricted. deploy/one/kriya-native.sh sandbox-enable
// installs both (root, once, asked); sandbox-disable removes them. This file only detects and explains: the sysctl,
// whether a profile on disk allows the bwrap Kriya uses, and the real probe's error (nativeguard.ts probeBwrap).
// Loaded profiles (/sys/kernel/security/apparmor/profiles) are root-only, so the probe is what proves it works.
//
// KRIYA_SANDBOX_ROOT (tests only) prefixes the system paths read here, like a DESTDIR.

/** Kriya's own bwrap: a root-owned copy of the system's, the only path the profile below lets create user namespaces. */
export const KRIYA_BWRAP = '/usr/local/libexec/kriya-one/bwrap';
export const KRIYA_APPARMOR_NAME = 'kriya-bwrap';
export const KRIYA_APPARMOR_PROFILE = `/etc/apparmor.d/${KRIYA_APPARMOR_NAME}`;
export const USERNS_SYSCTL = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns';
const APPARMOR_DIR = '/etc/apparmor.d';

export type LinuxSandboxState = 'ok' | 'userns-restricted' | 'profile-not-loaded' | 'blocked' | 'missing';
export type KriyaBwrapState = 'installed' | 'absent' | 'untrusted';

export interface LinuxSandboxDiagnosis {
  state: LinuxSandboxState;
  /** kernel.apparmor_restrict_unprivileged_userns: 1, 0, or null when this kernel has no such switch. */
  sysctl: 0 | 1 | null;
  /** The bwrap Kriya runs ('' when none). */
  bwrap: string;
  kriyaBwrap: KriyaBwrapState;
  /** An AppArmor profile on disk that allows that bwrap to create user namespaces. */
  profile: { file: string; name: string } | null;
  /** The probe's own last line (the real error text). */
  probeError: string;
  /** The one command that fixes it ('' when it is not this cause). */
  command: string;
  /** Why, in a sentence or two (no jargon beyond the names a person can search for). */
  why: string;
  /** What works meanwhile. */
  stillWorks: string[];
}

/** Under KRIYA_SANDBOX_ROOT (tests), else the real path. */
export function sysPath(p: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.KRIYA_SANDBOX_ROOT ? path.join(env.KRIYA_SANDBOX_ROOT, p) : p;
}

/** The profile file Kriya installs (deploy/one/kriya-native.sh writes exactly this text). */
export function apparmorProfileText(bwrap = KRIYA_BWRAP): string {
  return [
    "# Kriya One (NAT-LNX1): lets Kriya's own copy of bubblewrap create the user namespace its sandbox needs.",
    '# Ubuntu 24.04+ restricts unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns=1).',
    '# Only this root-owned copy is allowed; the system bwrap and every other program stay restricted.',
    '# Remove: sudo sh <Kriya app>/deploy/one/kriya-native.sh sandbox-disable',
    'abi <abi/4.0>,',
    'include <tunables/global>',
    '',
    `profile ${KRIYA_APPARMOR_NAME} ${bwrap} flags=(unconfined) {`,
    '  userns,',
    '',
    `  include if exists <local/${KRIYA_APPARMOR_NAME}>`,
    '}',
    '',
  ].join('\n');
}

/** kernel.apparmor_restrict_unprivileged_userns: 1 (restricted), 0, or null (no such switch: not this cause). */
export function readUsernsRestriction(env: NodeJS.ProcessEnv = process.env): 0 | 1 | null {
  try {
    const v = fs.readFileSync(sysPath(USERNS_SYSCTL, env), 'utf8').trim();
    return v === '1' ? 1 : v === '0' ? 0 : null;
  } catch {
    return null;
  }
}

const PROFILE_HEAD = /^[ \t]*(?:profile[ \t]+(\S+)[ \t]+)?(\/\S+)[ \t]*(?:flags[ \t]*=[ \t]*\(([^)]*)\))?[ \t]*\{/gm;

/** Does this profile text attach to `bwrap` and allow `userns`? Returns the profile's name. */
export function profileAllowing(text: string, bwrap: string): string | null {
  const src = text.replace(/^[ \t]*#.*$/gm, '');
  for (const m of src.matchAll(PROFILE_HEAD)) {
    if (m[2] !== bwrap) continue;
    const body = src.slice((m.index ?? 0) + m[0].length);
    const end = body.search(/^\}/m);
    if (/^[ \t]*(?:allow[ \t]+)?userns[ \t]*,/m.test(end < 0 ? body : body.slice(0, end))) return m[1] ?? m[2];
  }
  return null;
}

/** The first AppArmor profile on disk (top-level files of apparmor.d) that lets `bwrap` create user namespaces. */
export function findAllowingProfile(bwrap: string, dir = APPARMOR_DIR): { file: string; name: string } | null {
  if (!bwrap) return null;
  let names: string[];
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return null;
  }
  const targets = new Set([bwrap]);
  try {
    targets.add(fs.realpathSync(bwrap));
  } catch {}
  // NAT-LNX3: Kriya's own profile first, so a system one for the same bwrap never hides it.
  names = [...names.filter((n) => n === KRIYA_APPARMOR_NAME), ...names.filter((n) => n !== KRIYA_APPARMOR_NAME)];
  for (const n of names) {
    const file = path.join(dir, n);
    let text: string;
    try {
      if (!fs.statSync(file).isFile()) continue;
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (!text.includes('userns')) continue;
    for (const t of targets) {
      const name = profileAllowing(text, t);
      if (name) return { file, name };
    }
  }
  return null;
}

/** Is a bwrap error the user-namespace restriction (the real texts seen on Ubuntu 24.04)? */
export function isUsernsDenied(detail: string): boolean {
  return /setting up uid map: Permission denied|Failed RTM_NEWADDR: Operation not permitted|No permissions to create new namespace|Creating new namespace failed|unshare.*(?:Operation not permitted|Permission denied)|loopback: Failed/i.test(detail);
}

/**
 * Kriya's copy is trusted only when it and its folder are root-owned and not writable by others: the profile
 * attaches by path, so a copy anyone else can replace would hand user namespaces to whatever is put there.
 */
export function kriyaBwrapState(file = KRIYA_BWRAP, stat: (p: string) => fs.Stats = fs.statSync): KriyaBwrapState {
  let f: fs.Stats;
  let d: fs.Stats;
  try {
    f = stat(file);
    d = stat(path.dirname(file));
  } catch {
    return 'absent';
  }
  const safe = (s: fs.Stats) => s.uid === 0 && (s.mode & 0o022) === 0;
  return f.isFile() && safe(f) && safe(d) ? 'installed' : 'untrusted';
}

/**
 * NAT-LNX3 D4: what `sudo` runs when the script is not in a root-owned folder (the AppImage's copy in ~/Kriya/app, a
 * source checkout): root copies it to a fresh root-owned temp file, checks that copy's SHA-256 against the one Kriya
 * showed, and runs only the copy. Anything that can write the user's folder can't swap in other code between the
 * moment the person reads the command and the moment root runs it. $1 the script, $2 its SHA-256, $3 the action.
 * deploy/one/kriya-native.sh SB_VERIFIED is the same text (test/nat-lnx3-linux-polish.test.ts compares them).
 */
export const VERIFIED_SUDO_SH =
  'f=$(mktemp) || exit 1; if cat "$1" >"$f" && echo "$2  $f" | sha256sum -c --status; then sh "$f" "$3"; r=$?; else echo "Kriya: $1 changed after Kriya showed this command, so it was not run. Copy the command from Kriya again." >&2; r=1; fi; rm -f "$f"; exit $r';

/** Is `file` and every folder above it root-owned and writable by no one else (so only root can change what runs)? */
export function rootOwnedChain(file: string, stat: (p: string) => fs.Stats = fs.statSync): boolean {
  try {
    for (let p = path.resolve(file); ; p = path.dirname(p)) {
      const s = stat(p);
      if (s.uid !== 0 || (s.mode & 0o022) !== 0) return false;
      if (p === path.dirname(p)) return true;
    }
  } catch {
    return false;
  }
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The one command that installs Kriya's profile (a person runs it: it needs their password once). A root-owned
 * script (the .deb's /opt/kriya-one) runs as it is; any other is copied and checked first (VERIFIED_SUDO_SH).
 */
export function sandboxEnableCommand(appRoot = APP_ROOT, io: { stat?: (p: string) => fs.Stats; read?: (p: string) => Buffer } = {}, action = 'sandbox-enable'): string {
  const sh = path.join(appRoot, 'deploy', 'one', 'kriya-native.sh');
  if (rootOwnedChain(sh, io.stat)) return `sudo sh ${shq(sh)} ${action}`;
  let sum = '';
  try {
    sum = crypto.createHash('sha256').update((io.read ?? fs.readFileSync)(sh)).digest('hex');
  } catch {
    return `sudo sh ${shq(sh)} ${action}`; // no script to check (a test's app root): the plain form names it
  }
  return `sudo sh -c ${shq(VERIFIED_SUDO_SH)} kriya ${shq(sh)} ${sum} ${action}`;
}

const STILL_WORKS = [
  'Setup, Settings and signing in to your AI accounts work now.',
  'Voice set-up and your files are not affected.',
  'Chats and workers start as soon as the sandbox works: Kriya never runs them unprotected.',
];

/** What is wrong with the Linux sandbox, why, and the exact step (pure: the inputs are gathered by linuxSandboxInputs). */
export function diagnoseLinuxSandbox(i: {
  sysctl: 0 | 1 | null;
  bwrapPath: string;
  kriyaBwrap: KriyaBwrapState;
  profile: { file: string; name: string } | null;
  probe: { state: 'usable' | 'blocked' | 'missing' | 'unsupported'; detail: string };
  appRoot?: string;
}): LinuxSandboxDiagnosis {
  const base = { sysctl: i.sysctl, bwrap: i.bwrapPath, kriyaBwrap: i.kriyaBwrap, profile: i.profile, probeError: i.probe.state === 'blocked' ? i.probe.detail : '', stillWorks: STILL_WORKS };
  if (i.probe.state === 'usable') return { ...base, state: 'ok', command: '', why: '', stillWorks: [] };
  if (i.probe.state === 'missing' || i.probe.state === 'unsupported')
    return { ...base, state: 'missing', command: 'sudo apt install bubblewrap', why: 'Kriya’s sandbox uses bubblewrap (bwrap), which is not installed on this computer.' };
  const command = sandboxEnableCommand(i.appRoot);
  // NAT-LNX3 F2: "written but not loaded" only for Kriya's own profile. Another one that names this bwrap (Ubuntu's
  // bwrap-userns-restrict for /usr/bin/bwrap: its children run under unpriv_bwrap, which still can't map users) is
  // loaded and still blocks: that is the restriction itself, and Kriya's own copy + profile is the fix.
  if (i.sysctl === 1 && i.profile?.name === KRIYA_APPARMOR_NAME)
    return {
      ...base,
      state: 'profile-not-loaded',
      command,
      why: `The AppArmor profile that allows Kriya’s sandbox is on disk (${i.profile.file}) but not loaded yet, so Ubuntu still blocks it (kernel.apparmor_restrict_unprivileged_userns = 1). Running the command again loads it.`,
    };
  if (i.sysctl === 1 && isUsernsDenied(i.probe.detail))
    return {
      ...base,
      state: 'userns-restricted',
      command,
      why: `Ubuntu 24.04 and later block the kind of sandbox Kriya puts every AI assistant in (kernel.apparmor_restrict_unprivileged_userns = 1).${i.profile ? ` The system’s own bubblewrap profile (${i.profile.name}, ${i.profile.file}) does not allow it either.` : ''} The command installs a root-owned copy of bubblewrap for Kriya and an AppArmor profile that allows only that copy; the rest of this computer keeps the restriction.`,
    };
  return {
    ...base,
    state: 'blocked',
    command: '',
    why: i.sysctl === 1 ? 'Kriya’s sandbox could not start on this computer (see the error below).' : 'Kriya’s sandbox could not start on this computer, and Ubuntu’s AppArmor restriction is not the cause (see the error below).',
  };
}

/** Gather the facts for the bwrap Kriya runs (`bwrapPath`) and diagnose them with the probe's result. */
export function linuxSandboxDiagnosis(bwrapPath: string, probe: { state: 'usable' | 'blocked' | 'missing' | 'unsupported'; detail: string }, env: NodeJS.ProcessEnv = process.env): LinuxSandboxDiagnosis {
  const dir = sysPath(APPARMOR_DIR, env);
  const kriya = kriyaBwrapState(sysPath(KRIYA_BWRAP, env));
  // The profile's attachment is the real path; under KRIYA_SANDBOX_ROOT the bwrap tested may be any file.
  const profile = findAllowingProfile(bwrapPath, dir);
  return diagnoseLinuxSandbox({ sysctl: readUsernsRestriction(env), bwrapPath, kriyaBwrap: kriya, profile, probe });
}
