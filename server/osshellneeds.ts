import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

// What a native app needs from the computer itself and Kriya can't bring: the part of the system that shows web pages
// (WebKitGTK 4.1 on Linux, WebView2 on Windows; a Mac has its own). Said before an app is made, never after. And what a
// started app gets to know of Kriya's surroundings: the person's session, nothing else.

export interface Needs {
  /** In plain words, with the package's name. */
  text: string;
  /** What to type in a terminal. */
  command: string | null;
  /** Where to get it. */
  url: string | null;
}
/** Runs a program of the system: what it said ('' when it found nothing), null when it can't be asked. */
type Run = (file: string, args: string[]) => string | null;
export interface NeedsLook {
  platform: NodeJS.Platform;
  arch: string;
  run: Run;
  osRelease?: () => string;
  glibc?: () => string | undefined;
}

const LIBS = [
  { file: 'libwebkit2gtk-4.1.so.0', name: 'WebKitGTK 4.1', apt: 'libwebkit2gtk-4.1-0', dnf: 'webkit2gtk4.1', pacman: 'webkit2gtk-4.1', zypper: 'libwebkit2gtk-4_1-0' },
  { file: 'libgtk-3.so.0', name: 'GTK 3', apt: 'libgtk-3-0', dnf: 'gtk3', pacman: 'gtk3', zypper: 'libgtk-3-0' },
  { file: 'libasound.so.2', name: 'ALSA', apt: 'libasound2', dnf: 'alsa-lib', pacman: 'alsa-lib', zypper: 'libasound2' },
] as const;
const INSTALL = { apt: 'sudo apt install', dnf: 'sudo dnf install', pacman: 'sudo pacman -S', zypper: 'sudo zypper install' };
const FAMILY: [RegExp, keyof typeof INSTALL][] = [[/\b(debian|ubuntu)\b/, 'apt'], [/\b(fedora|rhel|centos)\b/, 'dnf'], [/\barch\b/, 'pacman'], [/suse/, 'zypper']];
const and = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0]!);

function linuxNeeds(o: NeedsLook): Needs | null {
  const [major = 0, minor = 0] = (o.glibc?.() ?? '').split('.').map(Number);
  // The program is built on Ubuntu 22.04 (native-shell/linux.Dockerfile).
  if (major * 1000 + minor < 2035) return { text: 'Native apps need a newer Linux than the one on this computer: Ubuntu 22.04, Debian 12, or another one from 2022 or later.', command: null, url: null };
  const out = o.run('ldconfig', ['-p']);
  if (!out) return null;
  const have = new Set(out.split('\n').filter((l) => l.includes(o.arch === 'arm64' ? 'AArch64' : 'x86-64')).map((l) => l.trim().split(' ')[0]));
  const missing = LIBS.filter((l) => !have.has(l.file));
  if (!missing.length) return null;
  const release = o.osRelease?.() ?? '';
  const ids = [...release.matchAll(/^ID(?:_LIKE)?=(.*)$/gm)].map((m) => m[1]).join(' ');
  const by = FAMILY.find(([r]) => r.test(ids))?.[1];
  const names = and(missing.map((l) => l.name));
  const first = `Native apps on Linux need ${names}, and this computer does not have ${missing.length > 1 ? 'them' : 'it'}.`;
  if (!by) return { text: `${first} Install ${missing.length > 1 ? 'them' : 'it'} with your system’s own software tool, then try again.`, command: null, url: null };
  const renamed = by === 'apt' && !/CODENAME=(jammy|focal|bookworm|bullseye)\b/.test(release);
  const packages = missing.map((l) => (renamed && l.apt === 'libasound2' ? 'libasound2t64' : l[by]));
  return { text: `${first} Install the package${packages.length > 1 ? 's' : ''} ${and(packages)}, then try again.`, command: `${INSTALL[by]} ${packages.join(' ')}`, url: null };
}

/** Where Microsoft says to look for it: for everybody on this computer, or for this person only. */
const WEBVIEW2 = ['HKLM\\SOFTWARE\\WOW6432Node\\Microsoft', 'HKLM\\SOFTWARE\\Microsoft', 'HKCU\\Software\\Microsoft'].map((k) => `${k}\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}`);
function windowsNeeds(o: NeedsLook): Needs | null {
  for (const key of WEBVIEW2) {
    const out = o.run('reg.exe', ['query', key, '/v', 'pv']);
    if (out === null) return null;
    const v = out.match(/\bpv\s+REG_SZ\s+([\d.]+)/)?.[1];
    if (v && v !== '0.0.0.0') return null;
  }
  return { text: 'Native apps on Windows need Microsoft Edge WebView2, and this computer does not have it. It is free and comes from Microsoft. Install it, then try again.', command: null, url: 'https://developer.microsoft.com/microsoft-edge/webview2/' };
}

/** null: nothing is missing, or it can't be found out (then the app itself says so when it starts). */
export const needsOf = (o: NeedsLook): Needs | null => (o.platform === 'linux' ? linuxNeeds(o) : o.platform === 'win32' ? windowsNeeds(o) : null);

const run: Run = (file, args) => {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 5000, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, PATH: process.platform === 'win32' ? process.env.PATH : `${process.env.PATH ?? ''}:/usr/sbin:/sbin` } });
  return r.error ? null : r.stdout;
};
const real: NeedsLook = {
  platform: process.platform, arch: process.arch, run,
  osRelease: () => {
    try {
      return fs.readFileSync('/etc/os-release', 'utf8');
    } catch {
      return '';
    }
  },
  glibc: () => {
    // Without the connections: for each of them it would ask the DNS for a name, and the whole server stands still meanwhile.
    const report = process.report as NodeJS.ProcessReport & { excludeNetwork: boolean }; // not in Node's types yet
    const was = report.excludeNetwork;
    report.excludeNetwork = true;
    try {
      return (report.getReport() as { header?: { glibcVersionRuntime?: string } }).header?.glibcVersionRuntime;
    } finally {
      report.excludeNetwork = was;
    }
  },
};
let seen: { at: number; needs: Needs | null } | null = null;
/** Of this computer. Once all is there it is not looked at again; something missing is looked for anew after three seconds. */
export function needsHere(): Needs | null {
  if (!seen || (seen.needs && Date.now() - seen.at > 3000)) seen = { at: Date.now(), needs: needsOf(real) };
  return seen.needs;
}

// ---------------------------------------------------------------- starting it

/** Names of the session an app may know. Kriya's own (keys, tokens, Node's options) stay with Kriya. */
const SESSION = /^(PATH|PATHEXT|HOME|USER|USERNAME|USERPROFILE|USERDOMAIN|LOGNAME|SHELL|LANG|LANGUAGE|LC_\w+|TZ|TMPDIR|TMP|TEMP|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_\w+|DBUS_SESSION_BUS_ADDRESS|AT_SPI_BUS_ADDRESS|DESKTOP_SESSION|GDK_\w+|GTK_\w+|QT_IM_MODULE|XMODIFIERS|PULSE_SERVER|PIPEWIRE_\w+|WEBKIT_\w+|LIBGL_\w+|NO_AT_BRIDGE|SESSIONNAME|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES.*|COMMONPROGRAMFILES.*|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|HOMEDRIVE|HOMEPATH|PUBLIC|NUMBER_OF_PROCESSORS|PROCESSOR_\w+|OS|COMPUTERNAME)$/i;
const SCREEN = ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP', 'DBUS_SESSION_BUS_ADDRESS'];

/**
 * What the app is started with; null: nobody is signed in at a screen of this computer. Kriya may run as a service, which
 * knows of no screen: then it is the one the person's session told systemd.
 */
export function appEnv(o: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv; run: Run } = { platform: process.platform, env: process.env, run }): Record<string, string> | null {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.env)) if (v !== undefined && SESSION.test(k)) e[k] = v;
  if (o.platform !== 'linux' || e.DISPLAY || e.WAYLAND_DISPLAY) return e;
  for (const l of (o.run('systemctl', ['--user', 'show-environment']) ?? '').split('\n')) {
    const at = l.indexOf('=');
    if (at > 0 && SCREEN.includes(l.slice(0, at))) e[l.slice(0, at)] = l.slice(at + 1);
  }
  return e.DISPLAY || e.WAYLAND_DISPLAY ? e : null;
}
