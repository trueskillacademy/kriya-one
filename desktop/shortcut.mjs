// SHORTCUT1: a shortcut to an app made in Kriya, on the desktop of the computer this window is on. The page (web/universe/
// newapp/desktop.js) gives a name and an address, nothing else, and this is no way to write files for it:
//   - the address must be an app's own window of the Kriya this window shows now (/window/<slug>/), and that Kriya must have it
//   - the picture comes from that address, not from the page, and is drawn again here
//   - the person is asked in a window of the system's own; what the file holds and is called is made here
//   - a file that is there already is never written over
// The shortcut opens the address in the person's own browser. Pure parts first; installShortcut() has Electron.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isKriyaOrigin } from './lib.mjs';

const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/gu;
/** A file name that is good on every system (the same as in web/universe/newapp/desktop.js, which the page can't share). */
export function fileName(name) {
  const s = [...String(name).normalize('NFC').replace(HIDDEN, '').replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ')].slice(0, 60).join('').replace(/^[. ]+|[. ]+$/g, '');
  return !s || /^(con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³])$/i.test(s.split('.')[0].trim()) ? `${s || 'App'} app` : s;
}

/** { name, slug, url } of what the page asked for, or null: only an app's window of the Kriya that is shown now. */
export function checked(asked, target) {
  const { name, url } = asked ?? {};
  if (typeof name !== 'string' || typeof url !== 'string' || !name.trim() || name.length > 2000 || url.length > 500) return null;
  if (!isKriyaOrigin(url, target)) return null;
  const u = new URL(url);
  const slug = u.pathname.match(/^\/window\/([a-z][a-z0-9-]{0,63})\/$/)?.[1];
  if (!slug || u.username || u.password || u.search || u.hash) return null;
  return { name: fileName(name), slug, url: `${u.origin}/window/${slug}/` };
}

/** A Windows icon file around one PNG of 256 px. */
export function ico(png) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2); // an icon
  head.writeUInt16LE(1, 4); // one picture; its width and height 0: 256
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, png]);
}

/** { ext, text, mode } of the file. `icon`: the picture's own file, or ''. `url` is a checked one: no character in it needs quoting. */
export function shortcutFile(platform, { name, url, icon = '' }) {
  if (platform === 'win32') {
    // The file is read in the system's old character set: a folder with other letters is left out, the icon is then the browser's.
    const its = /^[\x20-\x7e]+$/.test(icon) ? `IconFile=${icon}\r\nIconIndex=0\r\n` : '';
    return { ext: '.url', mode: 0o644, text: `[InternetShortcut]\r\nURL=${url}\r\n${its}` };
  }
  if (platform === 'darwin') return { ext: '.webloc', mode: 0o644, text: `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>URL</key><string>${url}</string></dict></plist>\n` };
  // Type=Link would be the plain one, but GNOME's desktop opens programs only.
  return { ext: '.desktop', mode: 0o755, text: `[Desktop Entry]\nVersion=1.0\nType=Application\nName=${name}\nComment=An app made in Kriya\nExec=xdg-open ${url}\nIcon=${/^[^\n\r\\]+$/.test(icon) ? icon : 'text-html'}\nTerminal=false\n` };
}

/** Written under this name, or "name (2)"; the same one that is there already is enough. The full path, or null: too many. */
export function place(dir, name, { ext, text, mode }) {
  for (let n = 1; n < 20; n++) {
    const at = path.join(dir, `${name}${n > 1 ? ` (${n})` : ''}${ext}`);
    try {
      fs.writeFileSync(at, text, { flag: 'wx', mode });
      return at;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    const there = fs.lstatSync(at);
    if (there.isFile() && there.size === Buffer.byteLength(text) && fs.readFileSync(at, 'utf8') === text) return at;
  }
  return null;
}

/** Linux desktops start only what is marked as trusted. The person has just said yes to this very file. */
export const trustCommands = (file, text) => [
  ['gio', ['set', file, 'metadata::trusted', 'true']], // GNOME
  ['gio', ['set', '-t', 'string', file, 'metadata::xfce-exe-checksum', crypto.createHash('sha256').update(text).digest('hex')]], // Xfce
];

const BIG = 4 * 1024 * 1024;
export function installShortcut({ app, dialog, ipcMain, nativeImage }, { target, allowed, owner, log, run, platform = process.platform }) {
  let asking = false;
  /** The app's picture from Kriya itself, which also says that there is such an app. */
  async function picture(a, session) {
    const r = await session.fetch(`${a.url}icon-512.png`, { credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!r.ok || !/^image\/png\b/.test(r.headers.get('content-type') ?? '')) throw new Error(`its picture: ${r.status}`);
    const b = Buffer.from(await r.arrayBuffer());
    const p = b.length > BIG ? null : nativeImage.createFromBuffer(b);
    if (!p || p.isEmpty()) throw new Error('its picture is none');
    return p.resize({ width: 256, height: 256, quality: 'best' });
  }
  /** Kept with the program's own files: the shortcut only names it. A Mac shows its own picture for such a file. */
  function keep(a, png) {
    if (platform === 'darwin') return '';
    const dir = path.join(app.getPath('userData'), 'shortcut-icons');
    const at = path.join(dir, `${a.slug}-${crypto.createHash('sha256').update(a.url).update(png).digest('hex').slice(0, 12)}.${platform === 'win32' ? 'ico' : 'png'}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(at, platform === 'win32' ? ico(png) : png);
    return at;
  }
  async function put(ev, asked) {
    if (!allowed(ev)) return { ok: false, error: 'not allowed' };
    const a = checked(asked, target());
    if (!a) {
      log('shortcut: refused, not the address of an app in this Kriya');
      return { ok: false, error: 'This is not the address of an app in this Kriya.' };
    }
    if (asking) return { ok: false, error: 'Kriya is already asking you about a shortcut.' };
    asking = true;
    try {
      const pic = await picture(a, ev.sender.session).catch((e) => void log(`shortcut: ${a.slug}: ${e?.message ?? e}`));
      if (!pic) return { ok: false, error: 'Kriya could not find this app. Is it still there, and are you signed in?' };
      const { response } = await dialog.showMessageBox(owner(ev), { type: 'question', icon: pic, title: app.name, message: `Put a shortcut to “${a.name}” on this computer’s desktop?`, detail: `It opens ${a.url} in your browser.`, buttons: ['Put it there', 'Not now'], defaultId: 0, cancelId: 1, noLink: true });
      if (response !== 0) return { ok: false, cancelled: true };
      const file = shortcutFile(platform, { ...a, icon: keep(a, pic.toPNG()) });
      const at = place(app.getPath('desktop'), a.name, file);
      if (!at) return { ok: false, error: 'There are many shortcuts with this name on your desktop. Remove some first.' };
      if (platform === 'linux') for (const [cmd, args] of trustCommands(at, file.text)) await run(cmd, args).catch(() => {}); // another desktop: it may ask once
      log(`shortcut: ${a.slug} is on the desktop`);
      return { ok: true };
    } catch (e) {
      log(`shortcut: ${e?.code ?? ''} ${e?.message ?? e}`);
      const no = e?.code === 'EPERM' || e?.code === 'EACCES';
      if (no && platform === 'darwin') return { ok: false, error: 'Your Mac did not let Kriya write to the desktop. Allow it in System Settings → Privacy & Security → Files and Folders, then try again.' };
      return { ok: false, error: no ? 'This computer did not let Kriya write to the desktop.' : e?.code === 'ENOENT' ? 'Kriya found no desktop folder on this computer.' : 'The shortcut could not be written.' };
    } finally {
      asking = false;
    }
  }
  ipcMain.handle('kriya:put-shortcut', put);
  return put;
}
