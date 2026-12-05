// Files in and out of the browser: browser_upload attaches a file to a page's file input (a visible one, a hidden one
// behind a button, or whatever the page's file chooser asks for), browser_print_pdf saves the page as a PDF, and
// browser_unlock_pdf asks the agent server for an unlocked copy of a password-protected PDF (the password comes from
// the vault and never reaches this tool or the session). Only files under the allowed roots, and never one that looks
// like a secret.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { STATE, sleep, where } from './browser.mjs';
import { DOWNLOAD_DIR, size } from './downloads.mjs';
import { JS_AT, locate } from './ground.mjs';

/** The shared folder (/shared in an agent container). */
export const SHARED = process.env.UPA_SHARED_DIR || process.env.WEB_BROWSER_SHARED || '/shared';

/** Folders files may come from or go to: the shared folder, the downloads, the agent's home (UPA_HOME), and any extra
 *  in WEB_BROWSER_FILE_ROOTS (colon-separated). */
export function roots() {
  const extra = (process.env.WEB_BROWSER_FILE_ROOTS ?? '').split(':').filter(Boolean);
  return [SHARED, DOWNLOAD_DIR, process.env.UPA_HOME, ...extra].filter(Boolean).map(realp);
}

// Secret-looking files and folders: keys, credentials, the browser's own profile, Claude's and the host's config.
const SECRET_NAME = /^(\.env(\..*)?|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.git-credentials|\.htpasswd|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|known_hosts|authorized_keys|shadow|.*\.(pem|key|p12|pfx|kdbx|keystore|jks|ovpn|gpg|asc|ppk)|.*(secret|credential|passw(or)?d|token|api[_-]?key|private[_-]?key).*)$/i;
const SECRET_DIR = /^(\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.claude|\.kriya-host|\.config|secrets)$/i;
const realp = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** The real path of a file the agent names, or an Error saying why it may not be used. */
export function checkFile(p, { mustExist = true } = {}) {
  if (!p || typeof p !== 'string') throw new Error('give a file path');
  let real = path.resolve(p.replace(/^~(?=\/)/, os.homedir()));
  if (mustExist) {
    try { real = fs.realpathSync(real); } catch { throw new Error(`no such file: ${p}`); }
    if (!fs.statSync(real).isFile()) throw new Error(`not a file: ${p}`);
  } else {
    try { real = path.join(fs.realpathSync(path.dirname(real)), path.basename(real)); } catch { throw new Error(`no such folder: ${path.dirname(p)}`); }
  }
  const root = roots().find((r) => inside(real, r));
  if (!root) throw new Error(`refused: ${p} is outside the folders the browser may use (${roots().join(', ')})`);
  const parts = path.relative(root, real).split(path.sep);
  if (inside(real, realp(STATE)) && !inside(real, realp(DOWNLOAD_DIR))) throw new Error(`refused: ${p} is the browser's own data`);
  if (parts.slice(0, -1).some((d) => SECRET_DIR.test(d)) || SECRET_NAME.test(parts.at(-1))) throw new Error(`refused: ${path.basename(p)} looks like a secret (keys, passwords and credentials are never uploaded)`);
  return real;
}

// In the page: the file input for the element at a point: itself, its label's control, or the one input of its
// form / container (a hidden input behind a button). Returns the element (by reference) or null.
const JS_FILE_INPUT = `(([x, y]) => { const e = document.elementFromPoint(x, y); if (!e) return null;
  const own = e.closest('input[type=file]') || e.closest('label')?.control;
  if (own?.type === 'file') return own;
  for (let p = e; p && p !== document.documentElement; p = p.parentElement) { const l = p.querySelectorAll('input[type=file]'); if (l.length === 1) return l[0]; if (l.length > 1) return null; }
  return null; })`;
const JS_FILES = `function () { return [...(this.files || [])].map((f) => f.name); }`;

/** A copy Chromium can read, in the broker's transfer folder (group agent): with the browser isolated it runs as
 *  kriya-browser and can't read the user's 0600 files; the broker copies it again into its own folder before
 *  Chromium sees it (lib/browserd.mjs seal). The name stays, so the page sees the file's own name. */
export function stage(real) {
  const dir = path.join(where().run, 'transfer', 'uploads', crypto.randomBytes(8).toString('hex'));
  fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
  const dest = path.join(dir, path.basename(real));
  fs.copyFileSync(real, dest);
  fs.chmodSync(dest, 0o640);
  // ours from earlier uploads, older than an hour: the broker has its own copies by then
  try {
    const up = path.dirname(dir);
    for (const d of fs.readdirSync(up)) { const p = path.join(up, d); try { if (fs.statSync(p).mtimeMs < Date.now() - 3600_000) fs.rmSync(p, { recursive: true, force: true }); } catch {} }
  } catch {}
  return dest;
}

/** Attach files to the file input `target` describes. One short line. */
export async function upload(tab, target, files, mark) {
  const real = files.map((f) => checkFile(f));
  await tab.attach();
  const f = await locate(tab, target, {});
  if (!f) throw new Error(`not found on screen: "${target}"`);
  mark({ kind: 'click', text: `upload to ${target}`, x: f.x, y: f.y, box: f.box, via: f.via });
  const names = real.map((r) => `${path.basename(r)} (${size(fs.statSync(r).size)})`).join(', ');
  const ev = await tab.cmd('Runtime.evaluate', { expression: `(${JS_FILE_INPUT})(${JSON.stringify([f.x, f.y])})` });
  let objectId = ev.result?.subtype === 'node' ? ev.result.objectId : null;
  let how = 'its file input';
  if (!objectId) {
    // A button that opens the chooser itself (input.click() on a hidden input): catch the chooser and answer it.
    let chooser = null;
    const off = tab.c.on('Page.fileChooserOpened', (p) => { chooser = p; });
    await tab.cmd('Page.setInterceptFileChooserDialog', { enabled: true });
    try {
      await tab.mouse(f.x, f.y);
      for (let i = 0; i < 30 && !chooser; i++) await sleep(100);
    } finally {
      await tab.cmd('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
      off();
    }
    if (!chooser) throw new Error(`${f.under || target} is not a file input and clicking it opened no file chooser`);
    if (chooser.mode === 'selectSingle' && real.length > 1) throw new Error('that input takes one file only');
    await tab.cmd('DOM.setFileInputFiles', { files: real.map(stage), backendNodeId: chooser.backendNodeId });
    const { object } = await tab.cmd('DOM.resolveNode', { backendNodeId: chooser.backendNodeId });
    objectId = object?.objectId;
    how = 'the file chooser it opened';
  } else {
    await tab.cmd('DOM.setFileInputFiles', { files: real.map(stage), objectId });
  }
  await tab.settle(300);
  const got = objectId ? (await tab.cmd('Runtime.callFunctionOn', { objectId, functionDeclaration: JS_FILES, returnByValue: true }).catch(() => null))?.result?.value : null;
  const under = (await tab.js(JS_AT, [f.x, f.y]).catch(() => '')) || f.under;
  return `attached ${names} to ${under} via ${how}${got ? ` (the page has: ${got.join(', ') || 'nothing'})` : ''}`;
}

/** A free file name in a folder: "name.ext", else "name (2).ext", … */
export function freeName(dir, name) {
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 1000; i++) {
    const p = path.join(dir, i === 1 ? name : `${stem} (${i})${ext}`);
    if (!fs.existsSync(p)) return p;
  }
  throw new Error('no free file name');
}

export const safeFileName = (s, ext) => {
  const base = String(s || 'page').replace(/[/\\\0:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 100) || 'page';
  return base.toLowerCase().endsWith(ext) ? base : base + ext;
};

/** Where a file the browser makes goes: /shared/Outputs when the shared folder is there, else the session's downloads.
 *  `out` may name a file (put there) or a path (checked against the roots). */
export function outPath(out, fallbackName, ext, session) {
  if (out && (out.includes('/') || out.startsWith('~'))) {
    const p = checkFile(out.endsWith(ext) || path.extname(out) ? out : out + ext, { mustExist: false });
    return fs.existsSync(p) ? freeName(path.dirname(p), path.basename(p)) : p;
  }
  const dir = fs.existsSync(SHARED) ? path.join(SHARED, 'Outputs') : path.join(DOWNLOAD_DIR, session);
  fs.mkdirSync(dir, { recursive: true });
  return freeName(dir, safeFileName(out || fallbackName, path.extname(out || '') || ext));
}

/** The page as a PDF (what Print → Save as PDF would make). */
export async function printPdf(tab, { name, landscape = false } = {}, session) {
  const info = await tab.info();
  const file = outPath(name, info.title || new URL(info.url).hostname || 'page', '.pdf', session);
  const r = await tab.cmd('Page.printToPDF', { printBackground: true, landscape, preferCSSPageSize: true }, 60000);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  return { file, bytes: fs.statSync(file).size };
}

/** Write the unlocked copy the agent server returned next to the original (or into Outputs if that folder is read-only). */
export function saveUnlocked(original, base64, session) {
  const name = `${path.basename(original, path.extname(original))} (unlocked).pdf`;
  let file;
  try {
    fs.accessSync(path.dirname(original), fs.constants.W_OK);
    file = freeName(path.dirname(original), name);
  } catch {
    file = outPath(name, name, '.pdf', session);
  }
  fs.writeFileSync(file, Buffer.from(base64, 'base64'));
  return file;
}
