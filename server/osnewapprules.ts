import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// "Add New App" (osnewapp.ts): the checks, without any state. Names, ids, the list of what a program may use and the
// app's files come from people's words and from an AI: each is checked here, and what is not plainly right is refused.

export class NewAppError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const bad = (message: string, code = 'bad_request') => new NewAppError(400, code, message);

export const KINDS = ['desk', 'web', 'native'] as const;
export type Kind = (typeof KINDS)[number];
export const GLYPHS = ['box', 'check', 'leaf', 'star', 'pin', 'bell'];
export const COLOURS = ['sea', 'leaf', 'sun', 'rose', 'plum', 'slate'];
export const NAME_MAX = 40;
/** What it should do can be spoken for minutes (web/universe/newapp/speak.js): about twenty minutes of speech fit. */
export const WANT_MAX = 20_000;

/** Characters that are not seen, or turn the reading direction: a name must be what it looks like. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/gu;

/** A name as people see it: one line, nothing hidden in it, 1 to 40 characters with a letter or a digit among them. */
export function cleanName(v: unknown): string {
  if (typeof v !== 'string') throw bad('Give the app a name.', 'name');
  const s = v.normalize('NFC').replace(/\s+/g, ' ').replace(HIDDEN, '').trim();
  if (!/[\p{L}\p{N}]/u.test(s)) throw bad('Give the app a name with at least one letter or number.', 'name');
  if ([...s].length > NAME_MAX) throw bad(`The name is too long: ${NAME_MAX} characters at most.`, 'name');
  return s;
}
export function cleanWant(v: unknown): string {
  const s = typeof v === 'string' ? v.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[^\n\P{Cc}]/gu, '').trim() : '';
  if (s.length < 3) throw bad('Say in a few words what the app should do.', 'want');
  if (s.length > WANT_MAX) throw bad(`That is too long: ${s.length.toLocaleString('en')} characters, and ${WANT_MAX.toLocaleString('en')} is the most. Make it a little shorter. You can tell Kriya the rest later.`, 'want');
  return s;
}

/** What a new icon should show, in the person's words. Empty: Kriya decides. */
export function iconSay(v: unknown): string {
  const s = typeof v === 'string' ? v.normalize('NFC').replace(/\s+/g, ' ').replace(HIDDEN, '').trim() : '';
  if (s.length > 300) throw bad('That is too long: 300 characters at most.', 'say');
  return s;
}

/** A web app's page with Kriya's picture as its icon, in place of any other. A page without a <head> stays as it is. */
export function withWebIcon(html: string): string {
  const ours = '<link rel="icon" type="image/png" href="app-icon.png"><link rel="apple-touch-icon" href="app-icon.png">';
  if (html.includes(ours) || !/<head(\s[^>]*)?>/i.test(html)) return html;
  const icon = /[ \t]*<link\b[^>]*\brel\s*=\s*["']?(?:shortcut\s+)?(?:icon|apple-touch-icon(?:-precomposed)?|mask-icon)["'\s/>][^>]*>?[ \t]*\n?/gi;
  return html.replace(icon, '').replace(/<head(\s[^>]*)?>/i, (h) => `${h}\n${ours}`);
}

/** Lower-case letters, digits and dashes, from any name; one with none of them (another script, an emoji) gets a short code. */
export function slugOf(name: string, taken: (slug: string) => boolean = () => false): string {
  const plain = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^[-0-9]+|-+$/g, '').slice(0, 32).replace(/-+$/, '');
  const base = plain.length >= 2 ? plain : `app-${crypto.createHash('sha256').update(name).digest('hex').slice(0, 6)}`;
  let s = RESERVED.test(base) ? `${base}-app` : base;
  for (let n = 2; taken(s); n++) s = `${base}-${n}`;
  return s;
}
/** Names Windows keeps for devices. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** The name of a file or folder made from an app's name, good on Windows, Mac and Linux. */
export function fileNameOf(name: string): string {
  const s = name.replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
  return !s || RESERVED.test(s.split('.')[0]!) ? `${s || 'App'} app` : s;
}

export const appIdOf = (slug: string) => `one.kriya.app.${slug}`;
export const APP_ID = /^one\.kriya\.app\.[a-z](?:[a-z0-9-]{0,58}[a-z0-9])?$/;

// ---------------------------------------------------------------- what a program may use

/** The shell knows these and no others (native-shell/src/app.rs KNOWN). */
export const PERMISSIONS = {
  microphone: 'the microphone',
  'computer-sound': 'the sound this computer plays',
  shortcut: 'a key combination that works everywhere',
  tray: 'an icon in the bar at the edge of the screen',
  autostart: 'starting together with the computer',
  files: 'files and folders you pick',
  notifications: 'notifications',
} as const;
export type Permission = keyof typeof PERMISSIONS;

/**
 * What an app in Swift can say it uses. macOS itself asks for those with `keys` (Info.plist), with the app's reason, and
 * ends an app that uses one without it. The others are only said: nothing holds a Swift app to this list.
 */
export const SWIFT_PERMISSIONS: Record<string, { say: string; keys?: string[] }> = {
  ...Object.fromEntries(Object.entries(PERMISSIONS).map(([k, say]) => [k, { say }])),
  microphone: { say: 'the microphone', keys: ['NSMicrophoneUsageDescription'] },
  'computer-sound': { say: 'the sound this computer plays', keys: ['NSAudioCaptureUsageDescription'] },
  camera: { say: 'the camera', keys: ['NSCameraUsageDescription'] },
  speech: { say: 'turning speech into text', keys: ['NSSpeechRecognitionUsageDescription'] },
  bluetooth: { say: 'Bluetooth', keys: ['NSBluetoothAlwaysUsageDescription'] },
  location: { say: 'where this Mac is', keys: ['NSLocationUsageDescription'] },
  contacts: { say: 'your contacts', keys: ['NSContactsUsageDescription'] },
  calendar: { say: 'your calendar', keys: ['NSCalendarsUsageDescription', 'NSCalendarsFullAccessUsageDescription'] },
  reminders: { say: 'your reminders', keys: ['NSRemindersUsageDescription', 'NSRemindersFullAccessUsageDescription'] },
  photos: { say: 'your photos', keys: ['NSPhotoLibraryUsageDescription'] },
  'other-apps': { say: 'controlling other apps', keys: ['NSAppleEventsUsageDescription'] },
  'local-network': { say: 'devices in your network', keys: ['NSLocalNetworkUsageDescription'] },
  internet: { say: 'the internet' },
  devices: { say: 'devices on USB or a serial port' },
};

export interface AppFile {
  format: 1;
  id: string;
  name: string;
  version: string;
  permissions: string[];
  why: Record<string, string>;
  window: { width: number; height: number };
}

const only = (o: object, keys: string[], what: string) => {
  const extra = Object.keys(o).filter((k) => !keys.includes(k));
  if (extra.length) throw bad(`${what} has something Kriya does not know: ${extra.slice(0, 3).map((k) => k.slice(0, 40)).join(', ')}`, 'app_file');
};
const object = (v: unknown, what: string) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(`${what} is not as it should be.`, 'app_file');
  return v as Record<string, unknown>;
};

/**
 * What the worker wrote into the app's native.json: only the list of what it uses, why, and the window's size. The
 * name and the id are Kriya's own, never the worker's.
 */
export function readAppFile(raw: unknown, own: { name: string; slug: string; version?: string }, known: object = PERMISSIONS): AppFile {
  const o = object(raw, 'The app’s list');
  only(o, ['permissions', 'why', 'window'], 'The app’s list');
  const list = o.permissions ?? [];
  if (!Array.isArray(list) || list.length > 20) throw bad('The app’s list of what it uses is not a list.', 'app_file');
  for (const [i, p] of list.entries()) {
    if (typeof p !== 'string' || !Object.hasOwn(known, p)) throw bad(`The app wants something ${known === PERMISSIONS ? 'a ready-made program can’t do' : 'Kriya does not know'}: ${String(p).slice(0, 40)}`, 'permission');
    if (list.indexOf(p) !== i) throw bad(`The app’s list names ${p} twice.`, 'app_file');
  }
  const permissions = list as string[];
  const why: AppFile['why'] = {};
  for (const [k, v] of Object.entries(object(o.why ?? {}, 'The app’s reasons'))) {
    if (!permissions.includes(k)) throw bad(`The app gives a reason for something it does not list: ${k.slice(0, 40)}`, 'app_file');
    const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').replace(HIDDEN, '').trim() : '';
    if (!t || [...t].length > 160) throw bad(`The reason for ${k} is missing or too long.`, 'app_file');
    why[k] = t;
  }
  const w = object(o.window ?? { width: 1000, height: 700 }, 'The app’s window size');
  only(w, ['width', 'height'], 'The app’s window size');
  const side = (v: unknown, min: number, max: number) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad('The app’s window size is not possible.', 'app_file');
    return Math.round(v);
  };
  const id = appIdOf(own.slug);
  if (!APP_ID.test(id)) throw bad('The app has no proper id.', 'app_file');
  return { format: 1, id, name: cleanName(own.name), version: own.version ?? '1.0.0', permissions, why, window: { width: side(w.width, 320, 4000), height: side(w.height, 240, 3000) } };
}

// ---------------------------------------------------------------- the app's files

export interface WebFile {
  rel: string;
  data: Buffer;
}
const WEB_TYPES = /\.(html|css|js|mjs|json|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp3|wav|ogg|m4a|mp4|webm|txt|md|csv|wasm|webmanifest)$/i;
export const WEB_LIMITS = { files: 2000, bytes: 200 * 1024 * 1024 };

/** An app's files: plain files of these types inside `dir` only, no links, no hidden ones. Read once; these bytes are used. */
export function readFiles(dir: string, types: RegExp, limits = WEB_LIMITS): WebFile[] {
  const out: WebFile[] = [];
  let bytes = 0;
  const walk = (d: string, rel: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) throw bad(`${r} is a link. Only the app’s own files can go into it.`, 'files');
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      if (/[<>:"\\|?*\p{Cc}]/u.test(e.name) || /[. ]$/.test(e.name) || RESERVED.test(e.name.split('.')[0]!)) throw bad(`${r}: this file name does not work on every computer.`, 'files');
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else if (e.isFile()) {
        if (!types.test(e.name)) throw bad(`${r}: this kind of file can’t go into an app.`, 'files');
        const fd = fs.openSync(path.join(d, e.name), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        try {
          bytes += fs.fstatSync(fd).size;
          if (out.length >= limits.files || bytes > limits.bytes) throw bad('The app has too many files, or they are too large.', 'files');
          out.push({ rel: r, data: fs.readFileSync(fd) });
        } finally {
          fs.closeSync(fd);
        }
      }
    }
  };
  walk(dir, '');
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}
/** An app's web files: no programs among them, and each page as the shell wants it. */
export function readWebFiles(dir: string, limits = WEB_LIMITS): WebFile[] {
  const out = readFiles(dir, WEB_TYPES, limits);
  const start = out.find((f) => f.rel === 'index.html');
  if (!start) throw bad('The app has no first page (index.html).', 'files');
  for (const f of out) if (/\.html$/i.test(f.rel)) checkPage(f);
  return out;
}

/** The shell blocks these anyway; said here, the builder can still repair them. */
function checkPage(f: WebFile) {
  const t = f.data.toString('utf8').replace(/<!--[\s\S]*?-->/g, '');
  if (/<(?:script|link|img|iframe|audio|video|source)\b[^>]*\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(t)) throw bad(`${f.rel} loads something from the internet. An app has to bring everything with it.`, 'outside');
  if (/<script\b(?![^>]*\bsrc\s*=)[^>]*>\s*\S/i.test(t) || /<[a-z][^>]*\son[a-z]+\s*=\s*["']/i.test(t)) throw bad(`${f.rel} has code inside the page. It must be in its own .js file.`, 'inline');
}

/** Words that mean the app must talk to a device or the system in a way the ready-made program can't. */
const MORE = /\b(usb|serial port|com port|bluetooth|label printer|receipt printer|barcode scanner|scanner|smart ?card|nfc|midi|webcam|camera|gpio|kernel|driver)\b/i;
/**
 * Swift on a Mac reaches all of these: USB and serial ports (IOKit, /dev/cu.*), Bluetooth, printers, scanners, smart
 * cards and NFC readers (PCSC), MIDI, cameras. Not: pins a Mac does not have, and code inside macOS (Apple must allow it).
 */
const MORE_SWIFT = /\b(gpio|kernel (?:extension|module|driver)|(?:device|usb|printer|graphics|audio|system) driver|driverkit)\b/i;
/** Recording what the computer plays: a Mac and Windows can, Linux has no way for it (native-shell/src/sound.rs). */
export const wantsComputerSound = (want: string) => /\b(record|captur|transcri|listen)/i.test(want) && /\b(?:(?:computer|system|desktop|pc|laptop)(?:[’']s)? (?:own )?(?:sound|audio)|what (?:the|this|my) (?:computer|pc|laptop) (?:plays|is playing)|loopback)\b/i.test(want);
/** The person names Swift themselves (the same words as in web/universe/newapp/lang.js). */
export const saysSwift = (text: string) => /(?<!\btaylor )\b(swift|swiftui|appkit)\b/i.test(text);
/**
 * An app for the Mac somebody looks from (osnewappmac.ts): Kriya chooses how it is made. Web pages in the ready-made
 * window, Swift when it is asked for or needed, or when this Mac has no such window. `missing`: what it lacks.
 */
export function macKind(text: string, has: { web: boolean; swift: 'ready' | 'none' | 'old' }, web = false): { swift: boolean; missing: null | 'tools' | 'macos' | 'intel'; needs: string | null } {
  const needs = needsMore(text);
  const wants = !web && (saysSwift(text) || (!!needs && !needsMore(text, true)));
  if (!wants && has.web) return { swift: false, missing: null, needs };
  if (has.swift === 'ready') return { swift: true, missing: null, needs };
  return { swift: true, missing: has.swift === 'old' ? 'macos' : has.web ? 'tools' : 'intel', needs };
}
export const needsMore = (want: string, swift = false): string | null => want.match(swift ? MORE_SWIFT : MORE)?.[0] ?? null;
