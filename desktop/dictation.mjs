// NAT-DICTATE1: dictation in any app. A global shortcut (Settings → Voice → Dictation, off by default) opens a small
// always-on-top "listening" pill without taking the focus from the app the user is in; the pill records with the
// panel's own voice pipeline (web/dictatepill.js → web/voice.js transcribe: native, this browser's or the speech
// servers, as Settings → Voice says), the same shortcut again stops, and the text is pasted into the focused window:
//   clipboard  the user's clipboard (text, HTML, RTF, image) is saved, the text written, Ctrl/Cmd+V synthesised, and
//              the saved clipboard put back after RESTORE_MS (only if the clipboard still holds our text);
//   macOS      osascript "keystroke v using command down": needs Accessibility for Kriya One (detected; the pill and
//              Settings say how to allow it). Without it: copied, "press ⌘V";
//   Windows    WScript.Shell SendKeys ^v through PowerShell;
//   Linux X11  xdotool key --clearmodifiers ctrl+v;  Wayland: wtype (synthetic input is otherwise blocked there);
//              neither: "Copied: press Ctrl+V" (the text stays on the clipboard, nothing restored).
// Esc cancels while the pill is up (a global shortcut held only while it listens).
// No electron import here: main.mjs hands its modules to installDictation, so tests drive it with fakes.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_HOTKEY = 'CommandOrControl+Shift+Space';
export const RESTORE_MS = 600;
export const PILL = { width: 340, height: 64 };
// The clicker's and the panel's talk keys (web/shortcuts-map.js: Tab, F8), and keys a global grab would break.
const RESERVED = new Set(['F8', 'Tab', 'Escape', 'Enter', 'Backspace', 'Delete', 'Space']);
const MODS = ['CommandOrControl', 'Command', 'Control', 'Ctrl', 'Alt', 'Option', 'AltGr', 'Shift', 'Super', 'Meta'];
const MOD_CANON = { Ctrl: 'Control', Option: 'Alt', Meta: 'Super', Cmd: 'Command', CmdOrCtrl: 'CommandOrControl' };
const KEY_RE = /^(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Space|Tab|Escape|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|Plus|[`\-=[\]\\;',./])$/;

/** A shortcut from Settings → { ok, accel } (canonical Electron accelerator) or { ok: false, error } in plain words. */
export function normalizeHotkey(raw) {
  const parts = String(raw ?? '').split('+').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return { ok: false, error: 'Press a shortcut first.' };
  const mods = [];
  let key = null;
  for (const p0 of parts) {
    const p = MOD_CANON[p0] ?? p0;
    if (MODS.includes(p)) {
      if (!mods.includes(p)) mods.push(p);
    } else if (key) return { ok: false, error: 'A shortcut has one key besides Ctrl, Alt, Shift or Cmd.' };
    else key = p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1);
  }
  if (!key || !KEY_RE.test(key)) return { ok: false, error: 'Add a key to the shortcut (a letter, a number, Space or F1–F24).' };
  const fkey = /^F\d+$/.test(key);
  if (!mods.length && (key === 'F8' || !fkey)) return { ok: false, error: key === 'F8' ? 'F8 is the clicker’s talk key: choose another.' : 'Use Ctrl, Alt, Cmd or Shift with it, so it doesn’t take the key from every app.' };
  if (!mods.length && RESERVED.has(key)) return { ok: false, error: `${key} is used by the clicker: choose another.` };
  if (mods.length === 1 && mods[0] === 'Shift' && !fkey) return { ok: false, error: 'Shift alone with a key types a character: add Ctrl, Alt or Cmd.' };
  const order = (m) => MODS.indexOf(m);
  return { ok: true, accel: [...mods.sort((a, b) => order(a) - order(b)), key].join('+') };
}

/** How this computer pastes into the focused window: { cmd, args, needs? } or null (copy only, with a notice). */
export function pasteCommand(platform, env = {}, has = () => false) {
  if (platform === 'darwin') return { cmd: 'osascript', args: ['-e', 'tell application "System Events" to keystroke "v" using command down'], needs: 'accessibility' };
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', "(New-Object -ComObject WScript.Shell).SendKeys('^v')"] };
  const wayland = env.XDG_SESSION_TYPE === 'wayland' || (!!env.WAYLAND_DISPLAY && env.XDG_SESSION_TYPE !== 'x11');
  // GNOME's compositor has no virtual-keyboard protocol: wtype fails there, so the text is copied (Ctrl+V).
  if (wayland) return has('wtype') && !gnome(env) ? { cmd: 'wtype', args: ['-M', 'ctrl', 'v', '-m', 'ctrl'] } : null;
  if (env.DISPLAY && has('xdotool')) return { cmd: 'xdotool', args: ['key', '--clearmodifiers', 'ctrl+v'] };
  return null;
}

const gnome = (env) => /gnome/i.test(env.XDG_CURRENT_DESKTOP || '');

/** What to tell the user when the text could only be copied. */
export function copiedNotice(platform, why = '', env = {}) {
  const keys = platform === 'darwin' ? '⌘V' : 'Ctrl+V';
  if (why === 'accessibility') return `Copied: press ${keys}. To paste for you, allow Kriya One in System Settings → Privacy & Security → Accessibility.`;
  if (why === 'wayland' && gnome(env)) return `Copied: press ${keys}. (GNOME doesn’t let apps type for you.)`;
  if (why === 'wayland') return `Copied: press ${keys}. (This desktop doesn’t let apps type for you; on wlroots desktops (Sway, Hyprland…) and KDE, installing wtype lets Kriya paste.)`;
  if (why === 'no-tool') return `Copied: press ${keys}. (Installing xdotool lets Kriya paste for you.)`;
  return `Copied: press ${keys}.`;
}

// Electron's main-process clipboard comes in two shapes: the classic one (readText / readHTML / readRTF / readImage /
// availableFormats, write({ text, html, rtf, image }), all synchronous) and, from Electron 44, a web-style async one
// (readText / writeText / read() → ClipboardItem[] / write([ClipboardItem]) / has / clear, all promises; its
// ClipboardItem is electron.ClipboardItem). Both are handled; the raw "electron application/osclipboard;format=…"
// types of the async one are X11 internals (TARGETS…) and are not put back.
const RAW_TYPE = /^electron application\/osclipboard/i;
const asyncClipboard = (cb) => typeof cb.availableFormats !== 'function' && typeof cb.read === 'function';

/** Everything on the clipboard that can be put back: { formats, text, … } (classic) or { formats, text, parts }. */
export async function saveClipboard(clipboard) {
  if (asyncClipboard(clipboard)) {
    const parts = [];
    try {
      for (const item of (await clipboard.read()) ?? []) {
        for (const type of item.types ?? []) {
          if (RAW_TYPE.test(type) || parts.some((p) => p.type === type)) continue;
          const blob = await item.getType(type);
          parts.push({ type, bytes: new Uint8Array(await blob.arrayBuffer()) });
        }
      }
    } catch {
      /* unreadable: the text below is kept at least */
    }
    let text = '';
    try {
      text = String((await clipboard.readText()) ?? '');
    } catch {
      /* none */
    }
    if (text && !parts.some((p) => p.type === 'text/plain')) parts.unshift({ type: 'text/plain', bytes: new TextEncoder().encode(text) });
    return { formats: parts.map((p) => p.type), text, parts };
  }
  let formats = [];
  try {
    formats = clipboard.availableFormats() ?? [];
  } catch {
    /* none */
  }
  const s = { formats, text: String(clipboard.readText() ?? '') };
  if (formats.some((f) => /html/i.test(f))) s.html = clipboard.readHTML();
  if (formats.some((f) => /rtf/i.test(f))) s.rtf = clipboard.readRTF();
  if (formats.some((f) => /^image\//i.test(f))) {
    const img = clipboard.readImage();
    if (img && !img.isEmpty()) s.image = img;
  }
  return s;
}

/** Put a saved clipboard back (empty stays empty). ClipboardItem: electron.ClipboardItem for the async clipboard. */
export async function restoreClipboard(clipboard, s, ClipboardItem) {
  if (s.parts) {
    if (!s.parts.length) return void (await clipboard.clear());
    try {
      await clipboard.write([new ClipboardItem(Object.fromEntries(s.parts.map((p) => [p.type, new Blob([p.bytes], { type: p.type })])))]);
    } catch {
      await clipboard.writeText(s.text); // a type it would not take: the text at least
    }
    return;
  }
  const data = {};
  if (s.text) data.text = s.text;
  if (s.html) data.html = s.html;
  if (s.rtf) data.rtf = s.rtf;
  if (s.image) data.image = s.image;
  if (Object.keys(data).length) clipboard.write(data);
  else clipboard.clear();
}

/** <instance>/dictation.json: { enabled, hotkey, stopOnSilence }. Off by default; stopOnSilence too (press again). */
export function readSettings(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const hk = normalizeHotkey(j.hotkey);
    return { enabled: j.enabled === true, hotkey: hk.ok ? hk.accel : DEFAULT_HOTKEY, stopOnSilence: j.stopOnSilence === true };
  } catch {
    return { enabled: false, hotkey: DEFAULT_HOTKEY, stopOnSilence: false };
  }
}
export function writeSettings(file, s) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ enabled: !!s.enabled, hotkey: s.hotkey, stopOnSilence: !!s.stopOnSilence }, null, 2)}\n`, { mode: 0o600 });
}

/** Is a program on the PATH (xdotool, wtype)? */
export function hasCommand(cmd, env = process.env) {
  return String(env.PATH ?? '').split(path.delimiter).some((d) => {
    try {
      return !!d && fs.statSync(path.join(d, cmd)).isFile();
    } catch {
      return false;
    }
  });
}

/** Run a short helper (the paste keystroke) without a window; rejects on a non-zero exit or after 5 s. */
export function runQuiet(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 5000, windowsHide: true }, (err, _out, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve()));
  });
}

/** Before app ready: on Wayland, Chromium's global shortcuts go through the desktop portal (GNOME 48+, KDE 6). */
export function beforeReady(app, platform = process.platform, env = process.env) {
  const wayland = env.XDG_SESSION_TYPE === 'wayland' || !!env.WAYLAND_DISPLAY;
  if (platform === 'linux' && wayland) app.commandLine.appendSwitch('enable-features', 'GlobalShortcutsPortal');
}

/**
 * The dictation controller. deps: { globalShortcut, clipboard, platform, env, has(cmd), run(cmd, args) → Promise,
 * accessibility() → 'granted' | 'needed' | 'n/a', askAccessibility(), pill: { show(), hide(), send(msg) }, notify(text),
 * log(line), file, setTimeout }.
 */
export function createDictation(deps) {
  const d = { setTimeout, log: () => {}, notify: () => {}, accessibility: () => 'n/a', askAccessibility: () => {}, ...deps };
  let settings = d.file ? readSettings(d.file) : { enabled: false, hotkey: DEFAULT_HOTKEY, stopOnSilence: false };
  let registered = null; // the accelerator held now
  let lastError = '';
  let state = 'idle'; // idle | listening | transcribing
  let escHeld = false;

  function holdEsc(on) {
    if (on && !escHeld) escHeld = !!d.globalShortcut.register('Escape', () => cancel());
    else if (!on && escHeld) {
      d.globalShortcut.unregister('Escape');
      escHeld = false;
    }
  }
  function unregister() {
    if (registered) d.globalShortcut.unregister(registered);
    registered = null;
  }
  /** (Re)register the shortcut for the settings in force. */
  function apply() {
    unregister();
    lastError = '';
    if (!settings.enabled) return status();
    let ok = false;
    try {
      ok = d.globalShortcut.register(settings.hotkey, () => toggle());
    } catch (e) {
      lastError = String(e?.message ?? e);
    }
    if (ok) registered = settings.hotkey;
    else lastError ||= `${settings.hotkey} is taken by another app or the system: choose another shortcut.`;
    d.log(`dictation: ${ok ? `shortcut ${settings.hotkey} on` : `shortcut ${settings.hotkey} refused: ${lastError}`}`);
    return status();
  }
  function status() {
    const paste = pasteCommand(d.platform, d.env, d.has);
    return {
      enabled: settings.enabled,
      hotkey: settings.hotkey,
      stopOnSilence: !!settings.stopOnSilence,
      defaultHotkey: DEFAULT_HOTKEY,
      registered: !!registered,
      error: lastError,
      state,
      platform: d.platform,
      paste: paste ? (paste.needs === 'accessibility' && d.accessibility() !== 'granted' ? 'needs-accessibility' : 'auto') : 'copy',
      accessibility: d.accessibility(),
    };
  }
  /** Settings → Voice → Dictation saved: { enabled?, hotkey?, stopOnSilence? }. */
  function set(patch = {}) {
    const next = { ...settings };
    if (patch.hotkey !== undefined) {
      const hk = normalizeHotkey(patch.hotkey);
      if (!hk.ok) return { ...status(), ok: false, error: hk.error };
      next.hotkey = hk.accel;
    }
    if (patch.enabled !== undefined) next.enabled = !!patch.enabled;
    if (patch.stopOnSilence !== undefined) next.stopOnSilence = !!patch.stopOnSilence;
    const prev = settings;
    settings = next;
    const st = apply();
    if (settings.enabled && !st.registered) {
      // Keep the old shortcut working rather than none.
      settings = prev;
      apply();
      return { ...status(), ok: false, error: st.error };
    }
    if (d.file) writeSettings(d.file, settings);
    if (!settings.enabled) cancel();
    return { ...status(), ok: true };
  }
  function toggle() {
    if (state === 'idle') {
      state = 'listening';
      holdEsc(true);
      d.pill.show();
      d.pill.send({ cmd: 'start', hotkey: settings.hotkey, stopOnSilence: !!settings.stopOnSilence });
    } else if (state === 'listening') {
      state = 'transcribing';
      d.pill.send({ cmd: 'stop' });
    }
    return state;
  }
  /** The pill heard the user stop talking ("Stop when I stop talking" on): the same as pressing the shortcut again. */
  function silence() {
    if (state === 'listening' && settings.stopOnSilence) toggle();
    return state;
  }
  function cancel() {
    if (state === 'idle') return;
    state = 'idle';
    d.pill.ended?.();
    holdEsc(false);
    d.pill.send({ cmd: 'cancel' });
    d.pill.hide();
  }
  /** The pill's answer: { text } or { error } or { cancelled }. */
  async function finished(msg = {}) {
    if (state === 'idle') return { ok: false };
    state = 'idle';
    d.pill.ended?.();
    holdEsc(false);
    const text = typeof msg.text === 'string' ? msg.text.trim() : '';
    if (msg.error || !text) {
      d.pill.send({ cmd: 'show', kind: msg.error ? 'error' : 'info', text: msg.error ? String(msg.error) : 'Nothing heard.' });
      d.setTimeout(() => state === 'idle' && d.pill.hide(), 2500);
      d.log(`dictation: ${msg.error ? `take failed: ${String(msg.error).slice(0, 200)}` : 'nothing heard'}`); // never the words
      return { ok: false };
    }
    d.pill.hide();
    return paste(text);
  }
  /** Paste text into the focused window (or copy it, with a notice). */
  async function paste(text) {
    const how = pasteCommand(d.platform, d.env, d.has);
    let why = !how ? (d.platform === 'linux' && (d.env.XDG_SESSION_TYPE === 'wayland' || d.env.WAYLAND_DISPLAY) ? 'wayland' : 'no-tool') : '';
    if (how?.needs === 'accessibility' && d.accessibility() !== 'granted') {
      d.askAccessibility();
      why = 'accessibility';
    }
    if (why) {
      await d.clipboard.writeText(text);
      d.notify(copiedNotice(d.platform, why, d.env));
      d.log(`dictation: copied ${text.length} characters (${why})`);
      return { ok: true, pasted: false, why };
    }
    const saved = await saveClipboard(d.clipboard);
    await d.clipboard.writeText(text);
    try {
      await d.run(how.cmd, how.args);
    } catch (e) {
      // The text stays on the clipboard: the user pastes it.
      d.notify(copiedNotice(d.platform));
      d.log(`dictation: paste with ${how.cmd} failed: ${e?.message ?? e}`);
      return { ok: true, pasted: false, why: 'failed' };
    }
    await new Promise((r) => d.setTimeout(r, RESTORE_MS));
    // Put the user's clipboard back unless something else was copied meanwhile.
    const ours = String((await d.clipboard.readText()) ?? '') === text;
    if (ours) await restoreClipboard(d.clipboard, saved, d.ClipboardItem ?? (saved.parts ? (await import('electron')).ClipboardItem : null));
    d.log(`dictation: pasted ${text.length} characters with ${how.cmd}; clipboard ${ours ? `restored (${saved.formats.join(', ') || 'empty'}, ${saved.text.length} characters)` : 'changed meanwhile: left as it is'}`);
    return { ok: true, pasted: true };
  }
  return { apply, set, status, toggle, silence, cancel, finished, paste, state: () => state, dispose: () => (cancel(), unregister()) };
}

/**
 * Electron wiring (main.mjs calls it once the app is ready). e: { app, BrowserWindow, globalShortcut, clipboard,
 * ipcMain, screen, shell, systemPreferences, Notification }. o: { file, preload, pillUrl() → the active Kriya origin's
 * /ui/dictatepill.html or '', onListening(on) → the pill starts or stops using the microphone, allowed(ev) → the IPC came from the active panel, log, run, has, hardened }.
 */
export function installDictation(e, o) {
  let pill = null;
  const mac = process.platform === 'darwin';
  const pillWin = () => {
    const url = o.pillUrl();
    if (!url) return null;
    if (pill && !pill.isDestroyed() && pill.kriyaUrl === url) return pill;
    if (pill && !pill.isDestroyed()) pill.destroy();
    pill = new e.BrowserWindow({
      ...PILL,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      focusable: false, // the focus stays in the app the text goes to
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      ...(mac ? { type: 'panel' } : {}),
      webPreferences: { preload: o.preload, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, backgroundThrottling: false },
    });
    pill.kriyaUrl = url;
    pill.webContents.on('did-finish-load', () => queue.splice(0).forEach((m) => pill?.webContents.send('kriya:dictation-cmd', m)));
    pill.setAlwaysOnTop(true, 'screen-saver');
    pill.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
    pill.loadURL(url).catch((err) => o.log(`dictation: pill ${err}`));
    return pill;
  };
  const queue = [];
  const send = (msg) => {
    const w = pill && !pill.isDestroyed() ? pill : null;
    if (!w) return;
    if (w.webContents.isLoading()) queue.push(msg);
    else w.webContents.send('kriya:dictation-cmd', msg);
  };
  const ctl = createDictation({
    file: o.file,
    globalShortcut: e.globalShortcut,
    clipboard: e.clipboard,
    platform: process.platform,
    env: o.env ?? process.env,
    has: o.has,
    run: o.run,
    log: o.log,
    accessibility: () => (mac ? (e.systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'needed') : 'n/a'),
    askAccessibility: () => mac && e.systemPreferences.isTrustedAccessibilityClient(true),
    notify: (text) => {
      if (e.Notification?.isSupported?.()) new e.Notification({ title: 'Kriya dictation', body: text, silent: true }).show();
      else send({ cmd: 'show', kind: 'info', text });
    },
    pill: {
      show: () => {
        o.onListening?.(true); // COMPANION1: Companion's window lets go of the microphone meanwhile
        const w = pillWin();
        if (!w) return o.log('dictation: no Kriya window to listen with yet');
        const at = e.screen.getDisplayNearestPoint(e.screen.getCursorScreenPoint()).workArea;
        w.setBounds({ x: Math.round(at.x + (at.width - PILL.width) / 2), y: Math.round(at.y + at.height - PILL.height - 48), ...PILL });
        w.showInactive();
      },
      ended: () => o.onListening?.(false),
      hide: () => pill && !pill.isDestroyed() && pill.hide(),
      send,
    },
  });
  const fromPill = (ev) => !!pill && !pill.isDestroyed() && ev.sender === pill.webContents;
  e.ipcMain.on('kriya:dictation-role', (ev) => (ev.returnValue = fromPill(ev)));
  e.ipcMain.handle('kriya:dictation-done', (ev, msg) => (fromPill(ev) ? ctl.finished(msg) : { ok: false }));
  e.ipcMain.handle('kriya:dictation-silence', (ev) => (fromPill(ev) ? { ok: true, state: ctl.silence() } : { ok: false }));
  e.ipcMain.handle('kriya:dictation-cancel', (ev) => (fromPill(ev) ? (ctl.cancel(), { ok: true }) : { ok: false }));
  e.ipcMain.handle('kriya:dictation-get', (ev) => (o.allowed(ev) ? ctl.status() : { ok: false }));
  e.ipcMain.handle('kriya:dictation-set', (ev, patch) => (o.allowed(ev) ? ctl.set(patch && typeof patch === 'object' ? { enabled: patch.enabled, hotkey: patch.hotkey, stopOnSilence: patch.stopOnSilence } : {}) : { ok: false }));
  e.ipcMain.handle('kriya:dictation-accessibility', (ev) => {
    if (!o.allowed(ev) || !mac) return { ok: false };
    e.systemPreferences.isTrustedAccessibilityClient(true);
    e.shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility').catch(() => {});
    return { ok: true };
  });
  e.app.on('will-quit', () => ctl.dispose());
  ctl.apply();
  return ctl;
}
