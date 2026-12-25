// Opening a document on the computer Kriya runs on (Desktop control (Beta), desktop_open({file})): which files may be
// opened, with which program and how, and how a changed file is shown again without losing anybody's work. Used by the
// server only (server/desktopdriver.ts gives the folders and starts the program); nothing here goes through a shell.
//   - documents only, by their type and what is in them: never a program, script, app bundle, installer or shortcut, nor
//     something else under a document's name (programs like Word and LibreOffice go by what is in a file), nor macros;
//   - the real path, after every link is followed, lies inside the folders given;
//   - a file that someone else changed, or that a program has open, is never written over.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export class FileError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// Left out on purpose: web pages and SVG (they run code), and Office files that can hold macros (xlsm, docm, xls, doc, ppt).
const CSV = ['text/csv', 'application/csv', 'text/comma-separated-values'];
const TYPES = {
  csv: CSV,
  tsv: ['text/tab-separated-values', 'application/tab-separated-values'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ods: ['application/vnd.oasis.opendocument.spreadsheet'],
  numbers: ['application/vnd.apple.numbers', 'application/x-iwork-numbers-sffnumbers'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  odt: ['application/vnd.oasis.opendocument.text'],
  pages: ['application/vnd.apple.pages', 'application/x-iwork-pages-sffpages'],
  rtf: ['application/rtf', 'text/rtf'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  odp: ['application/vnd.oasis.opendocument.presentation'],
  key: ['application/vnd.apple.keynote', 'application/x-iwork-keynote-sffkey'],
  txt: ['text/plain'],
  md: ['text/markdown', 'text/plain'],
  pdf: ['application/pdf'],
  png: ['image/png'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  gif: ['image/gif'],
  webp: ['image/webp'],
};
export const DOCUMENTS = Object.keys(TYPES);
const extOf = (f) => path.extname(f).slice(1).toLowerCase();

/** The first bytes of a program or a script, whatever the file is called. */
function runs(head) {
  const hex = head.subarray(0, 4).toString('hex');
  const text = head.toString('latin1').replace(/^\u00ef\u00bb\u00bf/, '').trimStart();
  return text.startsWith('#!') || /^MZ/.test(text) || /^(7f454c46|feedface|feedfacf|cefaedfe|cffaedfe|cafebabe|4c000000)$/.test(hex) || /^\[(desktop entry|internetshortcut)\]/i.test(text);
}

// ---------------------------------------------------------------- is it what its name says?

const ZIPPED = new Set(['xlsx', 'ods', 'numbers', 'docx', 'odt', 'pages', 'pptx', 'odp', 'key']);
const STARTS = { pdf: /%PDF-/, rtf: /^\{\\rtf/, png: /^\x89PNG\r\n\x1a\n/, jpg: /^\xff\xd8\xff/, jpeg: /^\xff\xd8\xff/, gif: /^GIF8/, webp: /^RIFF[^]{4}WEBP/ };
// In a text: a zip, an old Office file (these can hold macros), a PDF, RTF, a page or XML.
const NOT_TEXT = /^(PK\x03\x04|\xd0\xcf\x11\xe0|%PDF-|\{\\rtf|(\xef\xbb\xbf)?\s*<(\?xml|!doctype|html)\b)/i;
const MACRO_PARTS = /(^|\/)(vba[^/]*\.(bin|xml)|(basic|scripts|macrosheets|activex)\/.)/i;
const MACRO_TYPES = /macroenabled|vbaproject|macrosheet|activex/i;
const MAX_BYTES = 200 << 20;

/** What an Office, LibreOffice or iWork file (a zip) holds: null when it can't be read as one, else {macros}. */
function zipped(fd, size) {
  const at = (pos, n) => {
    const b = Buffer.alloc(Math.max(0, Math.min(n, size - pos)));
    return b.subarray(0, fs.readSync(fd, b, 0, b.length, pos));
  };
  try {
    if (at(0, 4).readUInt32LE(0) !== 0x04034b50) return null;
    const from = Math.max(0, size - 65_557);
    const tail = at(from, 65_557);
    let e = tail.length - 22;
    while (e >= 0 && !(tail.readUInt32LE(e) === 0x06054b50 && e + 22 + tail.readUInt16LE(e + 20) === tail.length)) e--;
    if (e < 0) return null;
    const count = tail.readUInt16LE(e + 10);
    const dir = at(tail.readUInt32LE(e + 16), tail.readUInt32LE(e + 12));
    let macros = false;
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (dir.readUInt32LE(p) !== 0x02014b50) return null;
      const n = dir.readUInt16LE(p + 28);
      const name = dir.toString('utf8', p + 46, p + 46 + n).replace(/\\/g, '/');
      macros ||= MACRO_PARTS.test(name);
      if (/^\/?\[content_types\]\.xml$/i.test(name)) {
        const local = dir.readUInt32LE(p + 42);
        const h = at(local, 30);
        const data = at(local + 30 + h.readUInt16LE(26) + h.readUInt16LE(28), dir.readUInt32LE(p + 20));
        const how = dir.readUInt16LE(p + 10);
        if (how !== 0 && how !== 8) return null;
        const text = (how ? zlib.inflateRawSync(data, { maxOutputLength: 8 << 20 }) : data).toString('latin1').replace(/\0/g, '');
        macros ||= MACRO_TYPES.test(text);
      }
      p += 46 + n + dir.readUInt16LE(p + 30) + dir.readUInt16LE(p + 32);
    }
    return count ? { macros } : null;
  } catch {
    return null;
  }
}

function checkContent(ext, head, fd, size) {
  const text = head.toString('latin1');
  const z = ZIPPED.has(ext) ? zipped(fd, size) : null;
  if (ZIPPED.has(ext) ? !z : STARTS[ext] ? !STARTS[ext].test(text) : NOT_TEXT.test(text)) throw new FileError('refused', `that file is not what its name says (${ext}): save it in its own type, or make a new one`);
  if (z?.macros) throw new FileError('refused', 'that file holds macros or scripts, and those are not opened this way');
}

const inside = (root, f) => {
  const r = path.relative(root, f);
  return r !== '' && !path.isAbsolute(r) && r.split(path.sep)[0] !== '..' ? r : null;
};

/** The real path of a document that may be opened, or a FileError that says why not. roots: the folders allowed. */
export function documentAt(file, roots, { platform = process.platform } = {}) {
  const want = String(file ?? '');
  // Signs that turn the reading direction can make "exe.csv" look like something else.
  if (!want || want.length > 1000 || /[\u0000-\u001f\u007f\u2028-\u202e\u2066-\u2069]/.test(want)) throw new FileError('bad_args', 'file: the path of a document');
  if (!path.isAbsolute(want)) throw new FileError('bad_args', 'file: give the whole path');
  const kind = (f) => {
    if (!TYPES[extOf(f)] || (platform === 'win32' && /[:"]/.test(path.basename(f)))) throw new FileError('refused', `only documents open this way (${DOCUMENTS.join(', ')}), not programs, scripts, apps, installers, shortcuts or web pages`);
  };
  kind(want);
  // On Windows: a name that stands for a setting (%TEMP%), and a sign that old programs read as a quote.
  if (platform === 'win32' && /%[^%\\/]+%|\uff02/.test(want)) throw new FileError('refused', 'that name has signs in it that Windows may read as something else: give the file a plain name');
  // native: the name as it is on the disk, also where capitals or short names (SECRET~1) lead to the same file
  const folders = roots.flatMap((r) => { try { return [fs.realpathSync.native(r)]; } catch { return []; } });
  const out = () => new FileError('refused', `only files in your own workspace or the shared folder open this way (${roots.join(', ')})`);
  let real;
  try {
    real = fs.realpathSync.native(want);
  } catch {
    // The same words for a file outside, there or not: this is no way to find out.
    if (!roots.some((r) => inside(path.resolve(r), path.resolve(want)))) throw out();
    throw new FileError('no_file', 'there is no such file: write it first');
  }
  const rel = folders.map((r) => inside(r, real)).find((r) => r !== null);
  if (rel == null) throw out();
  if (rel.split(path.sep).some((p) => p.startsWith('.'))) throw new FileError('refused', 'hidden files and folders are not opened');
  kind(real);
  const st = fs.lstatSync(real);
  if (!st.isFile()) throw new FileError('refused', 'that is not a single file');
  if (st.nlink > 1) throw new FileError('refused', 'that file has a second name elsewhere (a hard link): make a copy and open the copy');
  if (!st.size) throw new FileError('refused', 'that file is empty');
  if (platform !== 'win32' && st.mode & 0o111) throw new FileError('refused', 'that file is marked as a program: take the mark off (chmod -x) if it is a document');
  if (st.size > MAX_BYTES) throw new FileError('refused', 'that file is too large to open this way');
  let head = Buffer.alloc(256);
  const fd = fs.openSync(real, 'r');
  try {
    head = head.subarray(0, fs.readSync(fd, head, 0, 256, 0));
    if (runs(head)) throw new FileError('refused', 'that file is a program or a script, whatever its name says');
    checkContent(extOf(real), head, fd, st.size);
  } finally {
    fs.closeSync(fd);
  }
  return real;
}

// ---------------------------------------------------------------- the program

// A program that runs what it is given is not one that shows a document.
const RUNNERS = /\b(terminal|iterm2?|warp|ghostty|kitty|alacritty|wezterm|hyper|console|konsole|xterm|automator|shortcuts|installer|script editor|platypus|powershell|cmd|pwsh|bash|zsh|sh|python[\d.]*|node|perl|ruby|java|wscript|cscript|mshta|rundll32|regedit)\b/i;
const WIN_DOC_APPS = { excel: 'excel', 'microsoft excel': 'excel', word: 'winword', 'microsoft word': 'winword', powerpoint: 'powerpnt', 'microsoft powerpoint': 'powerpnt', notepad: 'notepad', wordpad: 'write', paint: 'mspaint' };

/** The .desktop file of an app by its name or id, when that app says it opens this type and is no terminal. */
export function desktopEntry(app, ext, dirs) {
  const want = app.toLowerCase();
  for (const dir of dirs) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.desktop')); } catch { continue; }
    for (const f of names) {
      let text;
      try { text = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
      const main = text.split(/^\[(?!Desktop Entry\])/m)[0];
      const get = (k) => main.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1].trim() ?? '';
      const id = f.slice(0, -8).toLowerCase();
      if (id !== want && get('Name').toLowerCase() !== want && id.replace(/^libreoffice-/, '') !== want) continue;
      const mimes = get('MimeType').split(';');
      if (/^true$/i.test(get('Terminal')) || /TerminalEmulator/.test(get('Categories')) || !TYPES[ext].some((m) => mimes.includes(m))) return null;
      return path.join(dir, f);
    }
  }
  return undefined;
}

/** {cmd, args} that shows this file, in this app or in the one the user chose for its type. Never a shell. */
export function opener(file, app, { platform = process.platform, env = process.env } = {}) {
  if (app && RUNNERS.test(app)) throw new FileError('refused', `“${app}” runs files, so no file is opened with it`);
  if (platform === 'darwin') return { cmd: '/usr/bin/open', args: [...(app ? ['-a', app] : []), file] };
  if (platform === 'win32') {
    if (!app) return { cmd: path.win32.join(env.SystemRoot || 'C:\\Windows', 'explorer.exe'), args: [`"${file}"`], verbatim: true };
    const exe = WIN_DOC_APPS[app.toLowerCase()];
    if (!exe) throw new FileError('no_app', `files open here in ${[...new Set(Object.keys(WIN_DOC_APPS))].join(', ')}, or without app in the program the user chose for that type`);
    return { launch: exe };
  }
  if (!app) return { cmd: 'gio', args: ['open', file] };
  const dirs = [env.XDG_DATA_HOME || path.join(env.HOME || '/', '.local/share'), ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':'), '/var/lib/snapd/desktop', '/var/lib/flatpak/exports/share'].filter(Boolean).map((d) => path.join(d, 'applications'));
  const entry = desktopEntry(app, extOf(file), dirs);
  if (entry === undefined) throw new FileError('no_app', `no app called “${app}” was found on this computer`);
  if (!entry) throw new FileError('refused', `“${app}” does not say that it opens ${extOf(file)} files`);
  return { cmd: 'gio', args: ['launch', entry, file] };
}

// ---------------------------------------------------------------- its window

const flat = (s) => String(s ?? '').normalize('NFC').toLowerCase();
/** Does this window's title name the file? "squares" and "squares.csv — Calc" do, "squares-2" does not. */
export function namesFile(title, file) {
  const t = flat(title);
  const stem = flat(path.basename(file, path.extname(file)));
  for (const want of [flat(path.basename(file)), stem]) {
    for (let i = t.indexOf(want); want && i >= 0; i = t.indexOf(want, i + 1)) {
      const before = t[i - 1] ?? ' ';
      const after = t.slice(i + want.length);
      if (!/[\p{L}\p{N}_.-]/u.test(before) && !/^([\p{L}\p{N}_-]|\.[\p{L}\p{N}])/u.test(after)) return true;
    }
  }
  return false;
}
/** The title says there are changes that were not saved. */
export const unsaved = (title) => /^\s*[*●•]|[*●•]\s*$|[—–-]\s*edited\s*$/i.test(String(title ?? ''));

/** Office and LibreOffice leave a file beside a document while they have it open. */
export const heldOpen = (file) => [`.~lock.${path.basename(file)}#`, `~$${path.basename(file)}`, `~$${path.basename(file).slice(2)}`].some((n) => fs.existsSync(path.join(path.dirname(file), n)));

// ---------------------------------------------------------------- changing it again

const hash = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

/** One file under two names (capitals on macOS and Windows)? Then it is no new version, and never to be removed. */
const sameFile = (a, b) => {
  const [x, y] = [a, b].map((f) => fs.statSync(f, { bigint: true }));
  return a === b || (x.ino === y.ino && x.dev === y.dev);
};

/** Puts version in the place of file in one go, also from another disk. */
function swapIn(version, file) {
  try {
    fs.renameSync(version, file);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    const near = path.join(path.dirname(file), `.${crypto.randomUUID()}${path.extname(file)}`);
    try {
      fs.copyFileSync(version, near, fs.constants.COPYFILE_EXCL);
      fs.renameSync(near, file);
    } catch (e2) {
      fs.rmSync(near, { force: true });
      throw e2;
    }
    fs.rmSync(version);
  }
}

/** What each file was like when it was last opened here, and how a new version of it is put in place. */
export class Shown {
  constructor() {
    this.files = new Map(); // real path → {hash, told}
  }

  /** Opened here. True when it was opened before with other content: who changed it is not known, so that stays noted. */
  opened(file) {
    const now = hash(file);
    const was = this.files.get(file);
    if (was) return was.hash !== now;
    this.files.set(file, { hash: now });
    if (this.files.size > 200) this.files.delete(this.files.keys().next().value);
    return false;
  }

  /**
   * version: a new version the assistant wrote. It takes the file's place only when the file is still exactly the one
   * that was opened here and nobody has it open; else it gets a name of its own beside it. Never writes over anything
   * that someone else changed, nor over a file it does not know.
   * → {file, kept: null | 'open' | 'changed' | 'unknown'}
   */
  replace(file, version, { open = false } = {}) {
    if (sameFile(file, version)) throw new FileError('bad_args', 'new_version is the file itself: write the new version under another name first');
    if (extOf(file) !== extOf(version)) throw new FileError('bad_args', 'new_version has to be the same type of file');
    const was = this.files.get(file);
    const now = hash(file);
    if (was && was.hash !== now && was.told !== now) {
      was.told = now;
      throw new FileError('changed', `“${path.basename(file)}” was changed by someone else since you opened it. Nothing was written. Read it again, put those changes into your new version, then call this again`);
    }
    const kept = !was ? 'unknown' : was.hash !== now ? 'changed' : open || heldOpen(file) ? 'open' : null;
    if (!kept) {
      const next = hash(version);
      swapIn(version, file);
      this.files.set(file, { hash: next });
      return { file, kept };
    }
    const ext = path.extname(file);
    const [, stem, n] = path.basename(file, ext).match(/^(.*?)(?:-(\d{1,3}))?$/s);
    for (let i = Number(n ?? 1) + 1; i < 1000; i++) {
      const to = path.join(path.dirname(file), `${stem}-${i}${ext}`);
      if (to === version) return { file: version, kept };
      try {
        fs.copyFileSync(version, to, fs.constants.COPYFILE_EXCL); // never over a file that is there
      } catch (e) {
        if (e.code === 'EEXIST') continue;
        throw e;
      }
      fs.rmSync(version);
      return { file: to, kept };
    }
    throw new FileError('error', 'there are too many versions of this file');
  }
}
