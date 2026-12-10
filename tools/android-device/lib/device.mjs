// The phone, at the level the verbs need: screenshots, the UI dump, taps, swipes, text, keys, apps, installs.
// Everything goes through one adb connection (lib/adb.mjs) to ANDROID_ADB (default host.docker.internal:6520, the
// host's Cuttlefish as an agent container sees it; 127.0.0.1:6520 on the host itself).
import fs from 'node:fs';
import path from 'node:path';
import { Adb } from './adb.mjs';
import { APP_URL, SETTINGS_PAGES, safeSetting } from './routes.mjs';
import { imeShown, parseDump } from './ui.mjs';

export const TOOL_DIR = path.resolve(import.meta.dirname, '..');
// Defaults from manifest.json "env" (the process environment wins), like the web-browser tool.
let manifestEnv = {};
try { manifestEnv = JSON.parse(fs.readFileSync(path.join(TOOL_DIR, 'manifest.json'), 'utf8')).env ?? {}; } catch {}
export const env = (k, d = '') => process.env[k] ?? manifestEnv[k] ?? d;
// Runtime data under UPA_HOME (the tool folder is read-only in the agent image), as web-browser and file-downloader do.
export const STATE = env('ANDROID_DEVICE_STATE')
  ? path.resolve(TOOL_DIR, env('ANDROID_DEVICE_STATE'))
  : process.env.UPA_HOME ? path.join(process.env.UPA_HOME, 'tool-data', 'android-device') : path.join(TOOL_DIR, 'state');
fs.mkdirSync(STATE, { recursive: true });

export function adbTarget() {
  const raw = env('ANDROID_ADB', process.env.KRIYA_RUNTIME === 'native' ? '127.0.0.1:6520' : 'host.docker.internal:6520').trim();
  const t = process.env.KRIYA_RUNTIME === 'native' ? raw.replace(/^host\.docker\.internal(?=:|$)/i, '127.0.0.1') : raw;
  const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(t);
  return m ? { host: m[1], port: Number(m[2]) } : { host: t, port: 6520 };
}

// Android key names → keycodes (KeyEvent.KEYCODE_*).
export const KEYS = {
  home: 3, back: 4, call: 5, endcall: 6, up: 19, down: 20, left: 21, right: 22, dpad_center: 23, volume_up: 24, volume_down: 25,
  power: 26, camera: 27, tab: 61, space: 62, enter: 66, delete: 67, backspace: 67, del: 67, menu: 82, notification: 83, search: 84,
  media_play_pause: 85, page_up: 92, page_down: 93, escape: 111, forward_del: 112, move_home: 122, move_end: 123, mute: 164,
  recents: 187, app_switch: 187, overview: 187, wakeup: 224, sleep: 223, select_all: 0,
};
export function keycode(k) {
  if (typeof k === 'number' || /^\d+$/.test(String(k))) return Number(k);
  const n = String(k).trim().toLowerCase().replace(/^keycode_/, '').replace(/[\s-]+/g, '_');
  if (n in KEYS && KEYS[n]) return KEYS[n];
  throw new Error(`unknown key "${String(k).slice(0, 30)}" (back, home, recents, enter, delete, tab, escape, search, menu, power, volume_up, volume_down, or a keycode number)`);
}

/** `input text` needs the shell's quoting and %s for spaces; it types ASCII only. */
export function inputTextArg(s) {
  const t = String(s);
  if (/[^\x20-\x7e]/.test(t)) throw new Error('device_type types ASCII text only (the Android `input` command); for other scripts use the live view');
  return `'${t.replace(/%/g, '\\%').replace(/ /g, '%s').replace(/'/g, "'\\''")}'`;
}

export const PKG = /^[A-Za-z][\w]*(\.[A-Za-z0-9_]+)+$/;

/** The Recents task ids of a package (`dumpsys activity recents`; no home tasks; the exact package). */
export function recentTasks(out, pkg) {
  return [...String(out).matchAll(/Recent #\d+: Task\{\w+ #(\d+) type=(\w+) (?:A=\d+:([\w.]+)|I=([\w.]+)\/)/g)].filter((m) => m[2] !== 'home' && (m[3] === pkg || m[4] === pkg)).map((m) => m[1]);
}

export class Device {
  constructor(opts = {}) {
    this.target = opts.target ?? adbTarget();
    this.keyDir = opts.keyDir ?? path.join(STATE, 'adb');
    this.adb = null;
    this.size = null;
  }

  async conn() {
    if (this.adb?.connected) return this.adb;
    this.adb?.close();
    this.adb = new Adb({ ...this.target, keyDir: this.keyDir });
    this.adb.on('close', () => { this.size = null; });
    await this.adb.connect();
    return this.adb;
  }
  close() { this.adb?.close(); this.adb = null; }
  async sh(cmd, opts) { return (await this.conn()).sh(cmd, opts); }
  async exec(cmd, opts) { return (await this.conn()).exec(cmd, opts); }

  /** {w, h} in device pixels (the override when one is set). */
  async screenSize() {
    if (this.size) return this.size;
    const o = await this.sh('wm size');
    const m = /Override size: (\d+)x(\d+)/.exec(o) ?? /Physical size: (\d+)x(\d+)/.exec(o);
    if (!m) throw new Error(`can't read the screen size: ${o.trim().slice(0, 80)}`);
    this.size = { w: Number(m[1]), h: Number(m[2]) };
    return this.size;
  }

  async info() {
    const o = await this.sh('getprop ro.build.version.release; getprop ro.build.version.sdk; getprop ro.product.model; getprop sys.boot_completed');
    const [release, sdk, model, boot] = o.split('\n').map((s) => s.trim());
    return { release, sdk, model, booted: boot === '1' };
  }

  async screenshot() {
    const png = await this.exec('screencap -p', { timeoutMs: 20000 });
    if (png.subarray(1, 4).toString() !== 'PNG') throw new Error(`screencap failed: ${png.toString().slice(0, 100)}`);
    return png;
  }

  async dump() {
    const f = '/data/local/tmp/kriya-ui.xml';
    // uiautomator waits for the app to be idle; an animating screen can make it fail once: retry.
    for (let i = 0; i < 3; i++) {
      const xml = await this.sh(`uiautomator dump ${f} >/dev/null 2>&1; cat ${f} 2>/dev/null; rm -f ${f}`, { timeoutMs: 30000 });
      if (xml.includes('<hierarchy')) return parseDump(xml);
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error('the UI dump failed (the screen kept changing); try again or use device_screenshot');
  }

  async foreground() {
    const o = await this.sh('dumpsys activity activities | grep -m1 -E "topResumedActivity|mResumedActivity"');
    return /\s([\w.]+)\/([\w.$]+)/.exec(o)?.[1] ?? '';
  }

  tap(x, y) { return this.sh(`input tap ${Math.round(x)} ${Math.round(y)}`); }
  longPress(x, y, ms = 700) { return this.sh(`input swipe ${Math.round(x)} ${Math.round(y)} ${Math.round(x)} ${Math.round(y)} ${ms}`); }
  swipe(x1, y1, x2, y2, ms = 300) { return this.sh(`input swipe ${[x1, y1, x2, y2].map(Math.round).join(' ')} ${Math.round(ms)}`); }
  async text(s) { if (String(s).length) await this.sh(`input text ${inputTextArg(s)}`); }
  key(k) { return this.sh(`input keyevent ${keycode(k)}`); }

  /** A swipe by direction over the middle of the screen ("up" = the finger moves up = the content scrolls down). */
  async swipeDir(dir, amount = 0.5) {
    const { w, h } = await this.screenSize();
    const a = Math.max(0.1, Math.min(0.8, amount));
    const cx = w / 2, cy = h / 2;
    const d = { up: [cx, cy + (h * a) / 2, cx, cy - (h * a) / 2], down: [cx, cy - (h * a) / 2, cx, cy + (h * a) / 2], left: [cx + (w * a) / 2, cy, cx - (w * a) / 2, cy], right: [cx - (w * a) / 2, cy, cx + (w * a) / 2, cy] }[dir];
    if (!d) throw new Error(`direction must be up, down, left or right, not "${dir}"`);
    await this.swipe(...d, 300);
  }

  /** Installed packages: {pkg, launchable, system}. */
  async apps({ all = false } = {}) {
    const third = new Set((await this.sh('pm list packages -3')).split('\n').map((l) => l.replace(/^package:/, '').trim()).filter(Boolean));
    const launch = new Set();
    const q = await this.sh('cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER');
    for (const m of q.matchAll(/^\s*([\w.]+)\//gm)) launch.add(m[1]);
    const pk = new Set([...third, ...(all ? launch : [])]);
    return [...pk].sort().map((pkg) => ({ pkg, launchable: launch.has(pkg), system: !third.has(pkg) }));
  }

  /** A package for "whatsapp", "Google Maps", "com.whatsapp": exact, else the launchable package whose name fits best. */
  async resolvePackage(name) {
    const n = String(name).trim();
    const list = await this.apps({ all: true });
    if (PKG.test(n) && list.some((a) => a.pkg === n)) return n;
    const ws = n.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !['google', 'app', 'the'].includes(w));
    const scored = list.filter((a) => a.launchable).map((a) => ({ a, s: ws.filter((w) => a.pkg.toLowerCase().split('.').some((p) => p === w || p.startsWith(w))).length }))
      .filter((x) => x.s).sort((x, y) => y.s - x.s || Number(x.a.system) - Number(y.a.system));
    if (!scored.length) throw new Error(`no installed app matches "${n.slice(0, 60)}" (device_apps lists them)`);
    return scored[0].a.pkg;
  }

  async open(pkg, url) {
    if (!PKG.test(pkg)) throw new Error(`"${String(pkg).slice(0, 60)}" is not a package name`);
    if (url) {
      if (!APP_URL.test(url)) throw new Error('url: an https:// (or http://) link, opened in that app only');
      const o = await this.sh(`am start -W -a android.intent.action.VIEW -d '${url}' -p ${pkg} 2>&1`);
      if (/Error|unable to resolve|No Activity/i.test(o)) throw new Error(`${pkg} does not open that link`);
      return;
    }
    const o = await this.sh(`monkey -p ${pkg} -c android.intent.category.LAUNCHER 1 2>&1`);
    if (/No activities found|monkey aborted/i.test(o)) throw new Error(`${pkg} has no launcher activity`);
  }

  // ---------------------------------------------------------------- direct routes (lib/routes.mjs)
  /** Close an app: its Recents card (am stack remove) and its process (am force-stop). */
  async closeApp(pkg) {
    if (!PKG.test(pkg)) throw new Error(`"${String(pkg).slice(0, 60)}" is not a package name`);
    const list = await this.sh('am stack list 2>&1; dumpsys activity recents');
    const ids = new Set(recentTasks(list, pkg));
    for (const sec of list.split(/^RootTask /m)) {
      const id = /^id=(\d+)/.exec(sec)?.[1];
      if (id && [...sec.matchAll(/^\s+taskId=\d+: ([\w.]+)\//gm)].some((m) => m[1] === pkg)) ids.add(id);
    }
    let removed = 0;
    for (const id of ids) if (!(await this.sh(`am stack remove ${id} 2>&1`)).trim()) removed++;
    await this.sh(`am force-stop ${pkg}`);
    return { stopped: true, removedTasks: removed, inRecents: recentTasks(await this.sh('dumpsys activity recents'), pkg).length > 0 };
  }
  async settingsPage(name, pkg) {
    const act = SETTINGS_PAGES[String(name).trim().toLowerCase()];
    if (!act) throw new Error(`no settings page "${String(name).slice(0, 40)}" (pages: ${Object.keys(SETTINGS_PAGES).sort().join(', ')})`);
    let cmd = `am start -a ${act}`;
    if (name === 'app' || name === 'app_notifications') {
      if (!PKG.test(pkg ?? '')) throw new Error(`the ${name} page needs app`);
      cmd += name === 'app' ? ` -d package:${pkg}` : ` --es android.provider.extra.APP_PACKAGE ${pkg}`;
    }
    const o = await this.sh(`${cmd} 2>&1`);
    if (/Error|unable to resolve/i.test(o)) throw new Error(`no ${name} settings page on this phone`);
    return {};
  }
  async setting(op, key, value) {
    const s = safeSetting(key);
    if (op === 'set') {
      if (!s.ok(String(value).trim())) throw new Error(`${key}: ${s.hint}`);
      await this.sh(`settings put ${s.ns} ${key} ${String(value).trim()}`);
    }
    const got = (await this.sh(`settings get ${s.ns} ${key}`)).trim();
    return { key, value: got, ...(op === 'set' && got !== String(value).trim() ? { note: `the phone kept ${got}` } : {}) };
  }
  async hideKeyboard() {
    // Back only when the keyboard is really up (else Back closes the app's screen)
    const o = await this.sh("dumpsys input_method | grep -E 'mInputShown=|mWindowVisible=|mIsInputViewShown=|isInputViewShown='");
    if (!imeShown(o)) return { hidden: false };
    await this.key('back');
    return { hidden: true };
  }

  /** Install an APK from bytes: push, pm install (-r replace, -g grant runtime permissions), clean up. Returns the
   *  package it added (or null when it replaced one already there). */
  async installApk(bytes) {
    const before = new Set((await this.apps()).map((a) => a.pkg));
    const tmp = `/data/local/tmp/kriya-install-${Date.now()}.apk`;
    await (await this.conn()).push(bytes, tmp);
    const o = await this.sh(`pm install -r -g ${tmp} 2>&1; rm -f ${tmp}`, { timeoutMs: 180000 });
    if (!/Success/.test(o)) throw new Error(`install failed: ${o.trim().slice(-200)}`);
    return (await this.apps()).map((a) => a.pkg).find((p) => !before.has(p)) ?? null;
  }

  async installed(pkg) { return /package:/.test(await this.sh(`pm path ${pkg} 2>/dev/null`)); }
}
