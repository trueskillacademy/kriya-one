import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toIco, toIcns, resize, writePng, type Picture } from './osnewappicon.ts';
import { APP_ID, fileNameOf, NewAppError, SWIFT_PERMISSIONS, type AppFile, type WebFile } from './osnewapprules.ts';
import { Data, NtExecutable, NtExecutableResource, Resource } from './vendor-winres/index.js';

// A person's app becomes a program of its own: a copy of the ready-made shell (native-shell/) with the app's name, icon,
// list and files put beside or into it. The shell itself is never compiled again. Everything here is files, so the Mac's
// and the Windows result can be looked at on any computer; only signing and the start menu need the system itself.

export type System = 'darwin' | 'win32' | 'linux';
export interface Places {
  /** Where programs of this person go. */
  programs: string;
  /** Where the system looks for start entries (Linux, Windows). */
  menu: string;
}
export interface PackArgs {
  system: System;
  /** The downloaded shell: one file. */
  shell: string;
  app: AppFile;
  files: WebFile[];
  /** An app in Swift (osswift.ts): `shell` is its own program, these lie beside it, and it needs this macOS. */
  swift?: { resources: WebFile[]; minimum: string };
  icon: Picture;
  places?: Places;
  /** Runs a program of the system; tests put a stand-in here. */
  run?: (file: string, args: string[], env?: Record<string, string>) => Promise<{ ok: boolean; out: string }>;
}
export interface Packed {
  /** What is started. */
  open: string;
  /** What was made: the .app, or the folder. */
  path: string;
}

export function placesFor(system: System, home = os.homedir(), env: NodeJS.ProcessEnv = process.env): Places {
  if (system === 'darwin') return { programs: path.join(home, 'Applications'), menu: '' };
  if (system === 'win32')
    return {
      programs: path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', 'Kriya apps'),
      menu: path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    };
  const data = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(home, '.local', 'share');
  return { programs: path.join(data, 'kriya-apps'), menu: path.join(data, 'applications') };
}

const runReal: NonNullable<PackArgs['run']> = (file, args, env) =>
  new Promise((ok) => execFile(file, args, { timeout: 120_000, windowsHide: true, env: env ? { ...process.env, ...env } : process.env }, (e, out, err) => ok({ ok: !e, out: `${out}${err}`.trim() || (e?.message ?? '') })));

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function infoPlist(app: AppFile, executable: string, swift?: { minimum: string }): string {
  const e: [string, string | true][] = [
    ['CFBundleDevelopmentRegion', 'en'], ['CFBundleDisplayName', app.name], ['CFBundleExecutable', executable], ['CFBundleIconFile', 'icon.icns'],
    ['CFBundleIdentifier', app.id], ['CFBundleInfoDictionaryVersion', '6.0'], ['CFBundleName', app.name], ['CFBundlePackageType', 'APPL'],
    ['CFBundleShortVersionString', app.version], ['CFBundleVersion', app.version], ['LSMinimumSystemVersion', swift?.minimum ?? '11.0'], ['NSHighResolutionCapable', true],
  ];
  // macOS shows these in its own question. Without the key the system refuses, so an app that doesn't list it can't ask.
  if (swift) {
    e.push(['NSPrincipalClass', 'NSApplication']);
    for (const p of app.permissions) for (const k of SWIFT_PERMISSIONS[p]?.keys ?? []) e.push([k, app.why[p] ?? `${app.name} uses ${SWIFT_PERMISSIONS[p]!.say}.`]);
  } else if (app.permissions.includes('microphone')) e.push(['NSMicrophoneUsageDescription', app.why.microphone ?? `${app.name} records what you say.`]);
  if (!swift && app.permissions.includes('computer-sound')) e.push(['NSAudioCaptureUsageDescription', app.why['computer-sound'] ?? `${app.name} records what this computer plays.`]);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${e.map(([k, v]) => `  <key>${k}</key>\n  ${v === true ? '<true/>' : `<string>${xml(v)}</string>`}`).join('\n')}\n</dict>\n</plist>\n`;
}

/** The shell's .exe with this app's icon, name and version in it. The program's code is not touched. */
export function windowsExe(shell: Buffer, app: AppFile, icon: Picture, fileName: string): Buffer {
  const exe = NtExecutable.from(shell);
  const res = NtExecutableResource.from(exe);
  const icons = Data.IconFile.from(toIco(icon)).icons.map((i) => i.data);
  const groups = Resource.IconGroupEntry.fromEntries(res.entries) as { id: number | string; lang: number }[];
  for (const g of groups.length ? groups : [{ id: 1, lang: 1033 }]) Resource.IconGroupEntry.replaceIconsForResource(res.entries, g.id, g.lang, icons);
  const v = Resource.VersionInfo.fromEntries(res.entries)[0] ?? Resource.VersionInfo.createEmpty();
  const lang = v.getAllLanguagesForStringValues()[0] ?? { lang: 1033, codepage: 1200 };
  const [a = 1, b = 0, c = 0] = app.version.split('.').map((n) => Number.parseInt(n, 10) || 0);
  v.setFileVersion(a, b, c, 0, lang.lang);
  v.setProductVersion(a, b, c, 0, lang.lang);
  v.setStringValues(lang, { ProductName: app.name, FileDescription: app.name, InternalName: app.id, OriginalFilename: `${fileName}.exe`, CompanyName: '', LegalCopyright: '', FileVersion: app.version, ProductVersion: app.version });
  v.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  return Buffer.from(exe.generate());
}

const quoteExec = (p: string) => `"${p.replace(/[\\"`$]/g, '\\$&').replace(/%/g, '%%')}"`;
export function desktopEntry(app: AppFile, exe: string, icon: string): string {
  const line = (s: string) => s.replace(/\\/g, '\\\\');
  return `[Desktop Entry]\nType=Application\nVersion=1.0\nName=${line(app.name)}\nExec=${line(quoteExec(exe))}\nIcon=${line(icon)}\nTerminal=false\nCategories=Utility;\nStartupWMClass=${path.posix.basename(exe)}\n`; // the window is called like the program's file
}

/**
 * The start menu entry: the paths travel in the environment, never inside the script's text. WScript.Shell can't write a
 * name or a folder outside this Windows' own code page (a user called Łukasz, an app called 时间). So Kriya writes an empty
 * link (EMPTY_LINK), Explorer's own link object fills it in, and it gets its name last. It is read back.
 */
const LINK = [
  "$ErrorActionPreference='Stop'",
  '$new=Join-Path $env:KRIYA_MENU $env:KRIYA_TMP',
  '$dir=(New-Object -ComObject Shell.Application).NameSpace($env:KRIYA_MENU)',
  '$l=$dir.ParseName($env:KRIYA_TMP).GetLink',
  '$l.Path=$env:KRIYA_EXE',
  '$l.WorkingDirectory=$env:KRIYA_DIR',
  '$l.SetIconLocation($env:KRIYA_EXE,0)',
  '$l.Save()',
  '$read=$dir.ParseName($env:KRIYA_TMP).GetLink.Path',
  'Move-Item -LiteralPath $new -Destination $env:KRIYA_LINK -Force',
  'if(-not (Test-Path -LiteralPath $read -PathType Leaf)){Write-Output $read;exit 3}', // not compared: Windows writes RUNNER~1 in full
].join(';');
/** A link that leads nowhere ([MS-SHLLINK]): the header of 76 bytes, then the end mark of four. */
const EMPTY_LINK = Buffer.alloc(80);
EMPTY_LINK.writeUInt32LE(76, 0);
Buffer.from('0114020000000000c000000000000046', 'hex').copy(EMPTY_LINK, 4); // what a link is called in Windows
EMPTY_LINK.writeUInt32LE(0x80, 20); // its texts are Unicode
EMPTY_LINK.writeUInt32LE(1, 60); // an ordinary window
/**
 * Is this Start menu entry one of an app made here? Other programs put theirs into the same folder, under names a person
 * may choose too. A link has the folder it starts in as it was given (LINK: WorkingDirectory), in Windows' own letters.
 */
function linkIsOurs(link: string, name: string): boolean | null {
  try {
    return fs.readFileSync(link).toString('latin1').toLowerCase().includes(Buffer.from(`\\Kriya apps\\${name}`, 'utf16le').toString('latin1').toLowerCase());
  } catch {
    return null; // none there
  }
}
/** Windows shows notifications only of programs it knows by an id; for one without an installer this entry is enough. */
const KNOWN_AS = 'HKCU\\Software\\Classes\\AppUserModelId\\';
/** By its full path: what else is called powershell on the PATH does not matter. */
const system32 = (...file: string[]) => (process.env.SystemRoot ? path.win32.join(process.env.SystemRoot, 'System32', ...file) : file.at(-1)!);

/** Is this program running? Windows and Linux both let nobody write into the file of one that is. */
export function inUse(file: string): boolean {
  try {
    fs.closeSync(fs.openSync(file, 'r+'));
    return false;
  } catch (e) {
    return ['EBUSY', 'ETXTBSY', 'EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '');
  }
}
/** A program that was just closed holds its file a moment longer. */
async function staysOpen(file: string) {
  for (let n = 0; inUse(file); n++) {
    if (n === 6) return true;
    await new Promise((ok) => setTimeout(ok, 250));
  }
  return false;
}
/** With an icon in the bar a program goes on when its window is closed. */
const closeFirst = (app: { name: string; permissions?: string[] }) => new NewAppError(409, 'running', `Close ${app.name} first, then try again.${app.permissions?.includes('tray') ? ' If its icon is still in the bar, choose Quit there.' : ''}`);
/** Windows: a virus scanner may hold a file that was just written for a moment. */
async function patiently(f: () => void, tries: number) {
  for (let n = 1; ; n++) {
    try {
      return f();
    } catch (e) {
      if (n >= tries || !['EBUSY', 'EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await new Promise((ok) => setTimeout(ok, 150 * n));
    }
  }
}

/** Whose program stands there: ours (its id), nobody's (null), or somebody else's (''). */
function ownerOf(target: string, system: System): string | null {
  if (!fs.existsSync(target)) return null;
  const f = system === 'darwin' ? path.join(target, 'Contents', 'Resources', 'app', 'app.json') : path.join(target, 'app', 'app.json');
  try {
    return String(JSON.parse(fs.readFileSync(f, 'utf8')).id ?? '');
  } catch {
    return '';
  }
}

const targetOf = (system: System, app: { id: string; name: string }, places: Places, p: path.PlatformPath = path) => p.join(places.programs, system === 'darwin' ? `${fileNameOf(app.name)}.app` : system === 'win32' ? fileNameOf(app.name) : app.id.slice('one.kriya.app.'.length));

/** Where a finished app keeps what people save in it (native-shell/src/main.rs, data_dir), and what its web view puts elsewhere. */
export function dataOf(system: System, id: string, home = os.homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  if (!APP_ID.test(id)) throw new NewAppError(400, 'app_file', 'The app has no proper id.');
  const at = (k: string, ...d: string[]) => path.join(env[k] && path.isAbsolute(env[k]!) ? env[k]! : path.join(home, ...d), id);
  if (system === 'win32') return [at('LOCALAPPDATA', 'AppData', 'Local')];
  if (system === 'darwin') return [path.join(home, 'Library', 'Application Support', id)];
  return [at('XDG_DATA_HOME', '.local', 'share'), at('XDG_CACHE_HOME', '.cache'), at('XDG_CONFIG_HOME', '.config')];
}

/**
 * Takes away what packApp made on Linux and Windows: the program, its entry in the menu, its start with the computer.
 * Only a program with this app's own id. What people saved in it stays, unless they say otherwise (`data`).
 */
export async function unpackApp(a: { system: System; app: { id: string; name: string; permissions?: string[] }; places?: Places; data?: string[] | null; autostart?: string; run?: PackArgs['run'] }): Promise<void> {
  const { system, app } = a;
  if (system === 'darwin') throw new NewAppError(409, 'by_hand', `Move ${app.name} to the Trash in Finder.`);
  if (!APP_ID.test(app.id)) throw new NewAppError(400, 'app_file', 'The app has no proper id.');
  const places = a.places ?? placesFor(system);
  const target = targetOf(system, app, places);
  const ours = ownerOf(target, system) === app.id;
  const exe = path.join(target, system === 'win32' ? `${fileNameOf(app.name)}.exe` : path.basename(target));
  // Also on Linux: an open app would write its data again when it closes.
  if (ours && (await staysOpen(exe))) throw closeFirst(app);
  if (ours) {
    // In one move, so that no half a program stays behind.
    const gone = path.join(places.programs, `.${path.basename(target)}.${crypto.randomBytes(4).toString('hex')}.old`);
    try {
      await patiently(() => fs.renameSync(target, gone), system === 'win32' ? 6 : 1);
    } catch {
      throw closeFirst(app);
    }
    fs.rmSync(gone, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  // Somebody else's program of that name keeps its entry.
  const entry = path.join(places.menu, system === 'win32' ? `${fileNameOf(app.name)}.lnk` : `${app.id}.desktop`);
  if (ours || (!fs.existsSync(target) && (system !== 'win32' || linkIsOurs(entry, fileNameOf(app.name))))) fs.rmSync(entry, { force: true });
  if (system === 'win32') {
    // Not there: nothing to do.
    await (a.run ?? runReal)(system32('reg.exe'), ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', app.id, '/f']);
    await (a.run ?? runReal)(system32('reg.exe'), ['delete', KNOWN_AS + app.id, '/f']);
  }
  else fs.rmSync(path.join(a.autostart ?? path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart'), `${app.id}.desktop`), { force: true });
  for (const d of a.data ?? []) if (path.basename(d) === app.id) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export async function packApp(a: PackArgs): Promise<Packed> {
  const { system, app } = a;
  if (!APP_ID.test(app.id)) throw new NewAppError(400, 'app_file', 'The app has no proper id.');
  const run = a.run ?? runReal;
  const places = a.places ?? placesFor(system);
  const p = system === 'win32' && process.platform === 'win32' ? path.win32 : path;
  const slug = app.id.slice('one.kriya.app.'.length);
  const name = fileNameOf(app.name);
  const target = targetOf(system, app, places, p);
  const owner = ownerOf(target, system);
  // A new app only: one that is there has its entry already, and must always take a change.
  const theirs = owner === null && system === 'win32' && linkIsOurs(p.join(places.menu, `${name}.lnk`), name) === false;
  if ((owner !== null && owner !== app.id) || theirs) throw new NewAppError(409, 'name_taken', `There is already a program called ${name} on this computer. Give the app another name.`);
  // Windows can't replace a program that runs: said before anything is made. On Linux the open one goes on as it was.
  if (owner !== null && system === 'win32' && (await staysOpen(p.join(target, `${name}.exe`)))) throw closeFirst(app);
  const tries = system === 'win32' ? 6 : 1;

  fs.mkdirSync(places.programs, { recursive: true });
  const tmp = p.join(places.programs, `.${slug}.${crypto.randomBytes(4).toString('hex')}.new`);
  const old = `${tmp}.old`;
  try {
    const content = system === 'darwin' ? p.join(tmp, 'Contents', 'Resources', 'app') : p.join(tmp, 'app');
    for (const f of a.files) {
      const to = p.join(content, 'web', ...f.rel.split('/'));
      if (path.relative(p.join(content, 'web'), to).startsWith('..')) throw new NewAppError(400, 'files', `${f.rel}: not a file of the app.`);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, f.data);
    }
    fs.mkdirSync(content, { recursive: true });
    fs.writeFileSync(p.join(content, 'app.json'), `${JSON.stringify(app, null, 2)}\n`);
    fs.writeFileSync(p.join(content, 'icon.png'), writePng(resize(a.icon, Math.min(a.icon.size, 256))));

    let exe: string;
    if (system === 'darwin') {
      const c = p.join(tmp, 'Contents');
      exe = p.join('Contents', 'MacOS', slug);
      fs.mkdirSync(p.join(c, 'MacOS'), { recursive: true });
      fs.copyFileSync(a.shell, p.join(tmp, exe));
      fs.chmodSync(p.join(tmp, exe), 0o755);
      fs.writeFileSync(p.join(c, 'Info.plist'), infoPlist(app, slug, a.swift));
      for (const f of a.swift?.resources ?? []) {
        const to = p.join(c, 'Resources', ...f.rel.split('/'));
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, f.data);
      }
      fs.writeFileSync(p.join(c, 'PkgInfo'), 'APPL????');
      fs.writeFileSync(p.join(c, 'Resources', 'icon.icns'), toIcns(a.icon));
      // Last, once every file is in: the signature covers them all. Apple's own tool, no account ("ad hoc").
      for (const args of [['--force', '--sign', '-', '--timestamp=none', '--identifier', app.id, tmp], ['--verify', '--strict', tmp]]) {
        const r = await run('/usr/bin/codesign', args);
        if (!r.ok) throw new NewAppError(500, 'signing', /codesign_allocate|xcrun|xcode-select/i.test(r.out) ? 'This Mac needs one more part from Apple to finish the app: the Command Line Tools.' : `The Mac did not accept the finished app: ${r.out.slice(0, 200)}`);
      }
    } else if (system === 'win32') {
      exe = `${name}.exe`;
      fs.writeFileSync(p.join(tmp, exe), windowsExe(fs.readFileSync(a.shell), app, a.icon, name));
    } else {
      exe = slug;
      fs.copyFileSync(a.shell, p.join(tmp, exe));
      fs.chmodSync(p.join(tmp, exe), 0o755);
    }

    // The new one takes the old one's place in one move; if that fails the old one is still there.
    if (owner !== null) {
      try {
        await patiently(() => fs.renameSync(target, old), tries);
      } catch {
        throw closeFirst(app);
      }
    }
    try {
      await patiently(() => fs.renameSync(tmp, target), tries);
    } catch (e) {
      if (owner !== null) fs.renameSync(old, target);
      throw e;
    }
    const open = p.join(target, exe);
    if (system === 'linux') {
      fs.mkdirSync(places.menu, { recursive: true });
      fs.writeFileSync(p.join(places.menu, `${app.id}.desktop`), desktopEntry(app, open, p.join(target, 'app', 'icon.png')));
    } else if (system === 'win32') {
      fs.mkdirSync(places.menu, { recursive: true });
      const link = `kriya-${slug}.new.lnk`;
      fs.writeFileSync(p.join(places.menu, link), EMPTY_LINK);
      const r = await run(system32('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', LINK], { KRIYA_MENU: places.menu, KRIYA_TMP: link, KRIYA_LINK: p.join(places.menu, `${name}.lnk`), KRIYA_EXE: open, KRIYA_DIR: target });
      fs.rmSync(p.join(places.menu, link), { force: true }); // there only if it broke off
      if (!r.ok) console.error(`newapp: no start menu entry for ${app.id}: ${r.out.slice(0, 200)}`);
      if (app.permissions.includes('notifications'))
        for (const [k, v] of [['DisplayName', app.name], ['IconUri', p.join(target, 'app', 'icon.png')]] as const) await run(system32('reg.exe'), ['add', KNOWN_AS + app.id, '/v', k, '/t', 'REG_SZ', '/d', v, '/f']);
    }
    return { path: target, open: system === 'darwin' ? target : open };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(old, { recursive: true, force: true });
  }
}

/** Start a program Kriya made. */
export function startCommand(system: System, open: string): [string, string[]] {
  return system === 'darwin' ? ['/usr/bin/open', [open]] : [open, []];
}
