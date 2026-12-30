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
  return `[Desktop Entry]\nType=Application\nVersion=1.0\nName=${line(app.name)}\nExec=${line(quoteExec(exe))}\nIcon=${line(icon)}\nTerminal=false\nCategories=Utility;\nStartupWMClass=${app.id}\n`;
}

/** The start menu entry: the paths travel in the environment, never inside the script's text. */
const LINK = "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:KRIYA_LINK);$s.TargetPath=$env:KRIYA_EXE;$s.WorkingDirectory=$env:KRIYA_DIR;$s.IconLocation=$env:KRIYA_EXE+',0';$s.Save()";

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

export async function packApp(a: PackArgs): Promise<Packed> {
  const { system, app } = a;
  if (!APP_ID.test(app.id)) throw new NewAppError(400, 'app_file', 'The app has no proper id.');
  const run = a.run ?? runReal;
  const places = a.places ?? placesFor(system);
  const p = system === 'win32' && process.platform === 'win32' ? path.win32 : path;
  const slug = app.id.slice('one.kriya.app.'.length);
  const name = fileNameOf(app.name);
  const target = p.join(places.programs, system === 'darwin' ? `${name}.app` : system === 'win32' ? name : slug);
  const owner = ownerOf(target, system);
  if (owner !== null && owner !== app.id) throw new NewAppError(409, 'name_taken', `There is already a program called ${name} on this computer. Give the app another name.`);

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
        fs.renameSync(target, old);
      } catch {
        throw new NewAppError(409, 'running', `Close ${app.name} first, then try again.`);
      }
    }
    try {
      fs.renameSync(tmp, target);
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
      const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', LINK], { KRIYA_LINK: p.join(places.menu, `${name}.lnk`), KRIYA_EXE: open, KRIYA_DIR: target });
      if (!r.ok) console.error(`newapp: no start menu entry for ${app.id}: ${r.out.slice(0, 200)}`);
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
