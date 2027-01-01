import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NewAppError, readFiles, type WebFile } from './osnewapprules.ts';
import { appleTool, defaultXcodeSelectPath } from './progtools.ts';

// "Add New App" > Native OS app > Swift: from the worker's Swift sources to one program file, with the tools Apple's
// Xcode or Command Line Tools put on this Mac. osshellpack.ts makes the signed .app around it, as for every native app.
//
//   - swiftc is called directly. A Swift package or an Xcode project could run code of its own while it is built.
//   - The app's name and description never come here. What does (the files' names) is checked, and is given as ./path.
//   - Tools are only looked for as files. Apple's stubs in /usr/bin would open its installer when nothing is there.

export interface SwiftView {
  ready: boolean;
  /** Why it can't be chosen, in plain words. */
  note: string | null;
}
export interface Swift extends SwiftView {
  /** Apple's developer folders with a Swift compiler; the one chosen on this Mac first. */
  dirs: string[];
  /** For the compiler, and the oldest macOS the app starts on. */
  target: string;
  minimum: string;
}

const XCODE = '/Applications/Xcode.app/Contents/Developer';
const CLT = '/Library/Developer/CommandLineTools';
export const GET_TOOLS = 'Needs Apple’s tools on this Mac: Xcode from the App Store, or the smaller Command Line Tools from developer.apple.com/download/all. Kriya does not install them.';

export interface Look {
  platform?: NodeJS.Platform;
  arch?: string;
  release?: string;
  chosen?: () => string | null;
  exists?: (p: string) => boolean;
}
/** null: this computer is not a Mac, and nothing is said about Swift. */
export function findSwift(o: Look = {}): Swift | null {
  if ((o.platform ?? process.platform) !== 'darwin') return null;
  const darwin = Number.parseInt(o.release ?? os.release(), 10);
  // Darwin 21 is macOS 12. An app for macOS 14 can use what SwiftUI has now; an older Mac gets one for itself.
  const minimum = `${Math.min(14, darwin - 9)}.0`;
  const target = `${(o.arch ?? process.arch) === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos${minimum}`;
  const dirs = [...new Set([(o.chosen ?? defaultXcodeSelectPath)(), XCODE, CLT])].filter((d): d is string => !!d && path.posix.isAbsolute(d) && !!appleTool(d, 'swiftc', o.exists));
  const note = darwin < 21 ? 'Needs macOS 12 or newer.' : dirs.length ? null : GET_TOOLS;
  return { ready: !note, note, dirs, target, minimum };
}
let seen: { at: number; swift: Swift | null } | null = null;
/** The same, looked at again after ten seconds: the page asks every second while something is built. */
export function swiftHere(): Swift | null {
  if (!seen || Date.now() - seen.at > 10_000) seen = { at: Date.now(), swift: findSwift() };
  return seen.swift;
}

// ---------------------------------------------------------------- the sources

export interface Sources {
  swift: WebFile[];
  resources: WebFile[];
}
const bad = (code: string, message: string) => new NewAppError(422, code, message);
const MEDIA = /\.(png|jpe?g|gif|heic|webp|svg|pdf|ico|icns|json|txt|md|csv|mp3|wav|aiff?|caf|m4a|mp4|mov|ttf|otf|metal)$/i;

/** What the worker wrote, read once; these bytes are compiled. */
export function readSources(folder: string): Sources {
  const dir = (name: string) => fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false })?.isDirectory() === true;
  if (!dir('Sources')) throw bad('files', 'The app has no Swift files in Sources.');
  const swift = readFiles(path.join(folder, 'Sources'), /\.swift$/i, { files: 500, bytes: 10 * 1024 * 1024 });
  if (!swift.length) throw bad('files', 'The app has no Swift files in Sources.');
  if (!swift.some((f) => path.posix.basename(f.rel) === 'main.swift' || /@main\b/.test(f.data.toString('utf8')))) throw bad('files', 'No Swift file says where the app starts (@main).');
  const resources = dir('Resources') ? readFiles(path.join(folder, 'Resources'), MEDIA) : [];
  const own = resources.find((f) => /^(app\/|icon\.icns$)/i.test(f.rel));
  if (own) throw bad('files', `Resources/${own.rel}: this name is Kriya’s own. Give the file another one.`);
  return { swift, resources };
}

// ---------------------------------------------------------------- the compiler

export type Run = (file: string, args: string[], o: { cwd: string; env: Record<string, string>; ms: number }) => Promise<{ ok: boolean; out: string; late?: boolean }>;
/** In a group of its own, so that nothing of the compiler goes on after its time is over. */
const runReal: Run = (file, args, o) =>
  new Promise((ok) => {
    const c = spawn(file, args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let out = '';
    let late = false;
    const add = (d: Buffer) => void (out.length < 400_000 && (out += d));
    c.stdout.on('data', add);
    c.stderr.on('data', add);
    const t = setTimeout(() => {
      late = true;
      try {
        process.kill(-c.pid!, 'SIGKILL');
      } catch {}
    }, o.ms);
    c.on('error', (e) => (clearTimeout(t), ok({ ok: false, out: `xcrun: error: ${e.message}` })));
    c.on('close', (code) => (clearTimeout(t), ok({ ok: code === 0, out, late })));
  });

/** Not the app's fault: another copy of the tools may do it, and a worker can't repair it. */
const TOOLS_FAULT = /xcrun: error|xcodebuild: error|xcode-select: error|license agreements?|failed to build module|could not build (?:Objective-C )?module|unable to load standard library|SDK (?:is|does) not support/i;

/** The compiler's errors, short: each once, where it is and what is wrong. */
export function errorsOf(out: string): string[] {
  const lines = out.split('\n').map((l) => l.trim());
  const at = lines.map((l) => l.match(/^\.?\/?(.+?\.swift:\d+:\d+): error: (.+)$/)).filter((m) => !!m).map((m) => `${m[1]}: ${m[2]}`);
  const other = lines.filter((l) => /^(?:<unknown>:0: |ld: |clang: |swiftc: )?(?:fatal )?error: |^ld: |^Undefined symbols|^"_.+referenced from/i.test(l));
  return [...new Set(at.length ? at : other)].slice(0, 12).map((l) => l.slice(0, 300));
}

export interface CompileArgs {
  swift: Swift;
  files: WebFile[];
  /** An empty folder for this one build. */
  dir: string;
  run?: Run;
}
/** One program file for this Mac, or an error: code "compile" for the worker, "swift_tools" for the person. */
export async function compileSwift(a: CompileArgs): Promise<string> {
  const src = path.join(a.dir, 'src');
  for (const f of a.files) {
    fs.mkdirSync(path.dirname(path.join(src, f.rel)), { recursive: true });
    fs.writeFileSync(path.join(src, f.rel), f.data);
  }
  let fault = '';
  for (const [n, dev] of a.swift.dirs.entries()) {
    const out = path.join(a.dir, `program-${n}`);
    const tmp = path.join(a.dir, `tmp-${n}`);
    fs.mkdirSync(tmp, { recursive: true });
    const r = await (a.run ?? runReal)('/usr/bin/xcrun', ['--sdk', 'macosx', 'swiftc', ...FLAGS(a.swift, a.files), '-O', '-module-cache-path', path.join(tmp, 'modules'), '-o', out, ...a.files.map((f) => `./${f.rel}`)], {
      cwd: src, ms: 5 * 60_000,
      // Nothing of Kriya's own environment: no keys, and no setting that changes what the compiler does.
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: tmp, TMPDIR: tmp, LANG: 'en_US.UTF-8', DEVELOPER_DIR: dev },
    });
    if (r.ok && fs.existsSync(out)) return out;
    if (r.late) throw bad('compile', 'It took longer than 5 minutes to compile. Split long expressions and views into smaller ones.');
    if (!TOOLS_FAULT.test(r.out)) throw compileProblem(r.out);
    fault = r.out;
    console.error(`newapp: the Swift tools in ${dev} can't be used: ${(errorsOf(r.out)[0] ?? r.out.trim()).slice(0, 300)}`);
  }
  throw compileProblem(fault);
}
/** What the compiler said, as an error: "compile" for the worker, "swift_tools" for the person. Also for a Mac that is not this computer (osnewappmac.ts). */
export function compileProblem(out: string): NewAppError {
  if (!TOOLS_FAULT.test(out)) return bad('compile', errorsOf(out).join('\n') || `The compiler stopped: ${out.trim().slice(-300)}`);
  return new NewAppError(500, 'swift_tools', /license/i.test(out) ? 'Apple’s licence for Xcode is not accepted on this Mac yet. Open Xcode once, agree to it, then try again.' : 'Apple’s Swift tools on this Mac are damaged or too old. Update Xcode or the Command Line Tools, then try again. What was written is kept.');
}
const FLAGS = (s: Swift, files: { rel: string }[]) => ['-target', s.target, '-swift-version', '5', '-module-name', 'KriyaApp', ...(files.some((f) => path.posix.basename(f.rel) === 'main.swift') ? [] : ['-parse-as-library'])];

// ---------------------------------------------------------------- what the worker is told

/** The rules of the sources: for the first build, and for whoever changes the app later. */
export function swiftRules(folder: string, s: Pick<Swift, 'minimum'> & Partial<Swift>, size: { width: number; height: number }, may: Record<string, string>): string {
  // -disable-sandbox: a worker is in Kriya's own sandbox already, and macOS allows no second one inside it.
  // No `dirs`: the app is for a Mac elsewhere, and nothing can be compiled where the worker is.
  const check = !s.dirs ? '' : `find Sources -name '*.swift' -print0 | ${s.dirs[0] && s.dirs[0] !== defaultXcodeSelectPath() ? `DEVELOPER_DIR='${s.dirs[0].replace(/'/g, `'\\''`)}' ` : ''}xargs -0 xcrun --sdk macosx swiftc -typecheck -disable-sandbox ${FLAGS(s as Swift, []).join(' ')}`;
  return `Write Swift with SwiftUI, and AppKit where SwiftUI is not enough. Only these belong to the app:
- ${folder}/Sources/*.swift: one file has the @main App. No Package.swift, Xcode project, Info.plist, asset catalog or packages from the internet: only Apple's own frameworks. No #Preview.
- ${folder}/Resources/ if it needs pictures or sounds: they are found with Bundle.main. The app's icon is not among them.
- ${folder}/native.json: {"permissions":[only what the app really uses],"why":{"microphone":"one short sentence people see when macOS asks them"},"window":${JSON.stringify(size)}}. Nothing else goes in it. "window" is the size the app's window opens at: decide it for this app and set the same one in the code (.defaultSize).
  The permissions there are: ${Object.entries(may).map(([k, v]) => `"${k}" (${v})`).join(', ')}. macOS ends an app that uses the microphone, the camera or anything else it asks about without being listed.
Kriya, not you, compiles it for macOS ${s.minimum} and newer, makes the Info.plist, the icon and the .app, and signs it. ${check ? `Check your code as you go, in the app's folder:
  ${check}` : 'You can NOT compile here: this computer is not the Mac the app is for. Write plain, well-known SwiftUI that is sure to compile, with types written out, and read every file once more before you are done. That Mac compiles it, and its errors come back to you.'}
DON'T start the app or any part of it that opens a window, plays a sound or asks for a permission: it would happen on the person's screen.
What the app keeps goes into UserDefaults or its own folder in Application Support (use Bundle.main.bundleIdentifier). It touches no other files unless the person picks them. The app is signed on this Mac without an Apple developer account: no iCloud, push messages, WeatherKit or Sign in with Apple.`;
}
