// The phone-link backend: the user's real Android phone (the Kriya app in agent mode, linked to the launchpad, docs/
// PHONE-LINK.md) with the same methods as the emulator's Device (lib/device.mjs), so the verbs, device_act's grounding,
// the markers and the approvals run unchanged on it. Every call is one PHONE-LINK request through the agent's upa
// server (the verb phone_link), which forwards it to the launchpad with the agent's own launchpad token.
// What is different on a real phone: no adb shell, no APK installs (device_install opens the Play Store page), keys
// are Android's global actions, text goes into the focused field (any script), and payment / PIN screens and
// FLAG_SECURE screens are handed to the user (lib/sensitive.mjs).
import { Device, PKG, env } from './device.mjs';
import { handToUser, sensitiveScreen } from './sensitive.mjs';
import { label } from './ui.mjs';
import { upa } from './upa.mjs';

export const EMULATOR = 'emulator';
const isEmulator = (d) => d == null || d === '' || /^(emulator|cuttlefish|android|the emulator)$/i.test(String(d).trim());

/** A phone request failed: `code` is PHONE-LINK's error code; the message says what to do. */
export class PhoneError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** One line for the agent from a PHONE-LINK error code. */
export function phoneMessage(code, error, name = 'the phone') {
  switch (code) {
    case 'agent_mode_off': return `agent mode is off on ${name}: ask the user to turn it on in the Kriya app (Agent mode), then try again`;
    case 'offline': return `${name} is offline (or agent mode is off): ask the user to open Kriya on the phone and turn agent mode on`;
    case 'secure_screen': return handToUser(name, 'a protected screen (the app blocks screenshots: payment, banking or a password)');
    case 'sensitive_screen': return handToUser(name, 'a payment / PIN screen');
    case 'locked': return `${name} is locked (or its screen is off): ask the user to unlock it, then try again`;
    case 'needs_consent': return `${name} needs the user to allow screen sharing: ask them to share the screen on the phone ("Share entire screen", then "Share screen" or "Start now"), then try again`;
    case 'no_focused_field': return `nothing typed: no text field has the focus on ${name} (tap one first, or give target)`;
    case 'not_supported': return `not on ${name}: ${error}`;
    case 'not_found': return `not on ${name}: ${error}`;
    case 'rate_limited': return `too many requests to ${name}: wait a little`;
    case 'busy': return `${name} is busy: try again in a moment`;
    case 'timeout': return `${name} did not answer in time: try again (device_status shows whether it is online)`;
    case 'no_such_phone': return `no such phone: ${error} (device_list shows your phones)`;
    case 'no_launchpad': return `phones need the launchpad: ${error}`;
    case 'pair_failed': return `${name}: ${error}`;
    case 'unreachable': return `${name}: ${error}`;
    case 'not_paired': return `${name}: ${error} (device_pair with the code and IP address & port the user reads on the phone)`;
    default: return `${name}: ${error || code}`;
  }
}

/** The owner's phones from the launchpad: [{id, name, online, agentMode, model, android, screen, foreground}]. */
export async function listPhones() {
  const r = await upa('phone_link', { action: 'list' });
  if (!r.ok) throw new PhoneError(r.code, phoneMessage(r.code, r.error));
  return r.phones ?? [];
}

const KEYS = { back: 'back', home: 'home', recents: 'recents', app_switch: 'recents', overview: 'recents', notifications: 'notifications', notification: 'notifications', quick_settings: 'quick_settings', power: 'power_dialog', power_dialog: 'power_dialog', lock: 'lock_screen', lock_screen: 'lock_screen', enter: 'enter', delete: 'delete', backspace: 'delete', del: 'delete', escape: 'back' };
export function phoneKey(k) {
  const n = String(k).trim().toLowerCase().replace(/^keycode_/, '').replace(/[\s-]+/g, '_');
  if (KEYS[n]) return KEYS[n];
  throw new Error(`not on a real phone: key "${String(k).slice(0, 30)}" (a real phone has back, home, recents, notifications, quick_settings, power, lock, enter, delete)`);
}

export class PhoneDevice {
  constructor({ id, name }) {
    this.kind = 'phone';
    this.id = id;
    this.name = name;
    this.label = `your phone · ${name}`;
    this.size = null;
    this.sizeAt = 0;
    this.last = null; // the last UI dump: {at, nodes, pkg}
    this.caps = [];
    this.times = []; // per call: {op, ms (the whole round trip), bridge (ms on the bridge), parts, src}
  }

  /** A phone bridge with the b15 drive session (u2, scrcpy input, keep-alive, batches, direct routes). */
  get fast() { return this.caps.includes('act'); }
  get routes() { return this.caps.includes('routes'); }
  /** b23: the bridge finds a tap's text on the screen as it is now (host/pb_ready.go), waiting briefly for it. */
  get tapText() { return this.caps.includes('tap_text'); }
  /** b16: awake on USB (host/pb_awake.go). */
  get awakeUsb() { return this.caps.includes('awake_usb'); }

  async call(op, args = {}) {
    const t0 = Date.now();
    // the org's switch for the keep-alive (manifest env ANDROID_PHONE_KEEP_AWAKE=off); the user's is on the bridge
    if (this.fast && /^(off|0|false|no)$/i.test(env('ANDROID_PHONE_KEEP_AWAKE', 'on'))) args = { ...args, keepAwake: false };
    const r = await upa('phone_link', { action: 'call', phone: this.id, op, args });
    const t = r.result?.t;
    this.times.push({ op: op === 'act' ? `act:${(args.steps ?? []).map((s) => s.op).join('+')}`.slice(0, 40) : op, ms: Date.now() - t0, bridge: t?.ms ?? null, parts: t?.parts ?? null, src: t?.src ?? null });
    if (this.times.length > 40) this.times.splice(0, this.times.length - 40);
    if (!r.ok) throw new PhoneError(r.code, phoneMessage(r.code, r.error, this.label));
    return r.result ?? {};
  }

  /** The tool's own view of the speed: median round trip per op, how much of it the bridge took, and its parts. */
  speedLine() {
    const by = new Map();
    for (const t of this.times) { const k = t.op.replace(/^act:.*/, 'act'); if (!by.has(k)) by.set(k, []); by.get(k).push(t); }
    const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
    const parts = [];
    for (const [op, ts] of by) {
      const total = med(ts.map((t) => t.ms));
      const br = ts.filter((t) => t.bridge != null);
      let s = `${op} ${total} ms`;
      if (br.length) {
        const b = med(br.map((t) => t.bridge));
        const p = {};
        for (const t of br) for (const [k, v] of Object.entries(t.parts ?? {})) (p[k] ??= []).push(v);
        const pp = Object.entries(p).map(([k, v]) => `${k} ${med(v)}`).join(', ');
        s += ` (bridge ${b}${pp ? `: ${pp}` : ''}; relay ${Math.max(0, total - b)})`;
      }
      parts.push(`${s} ×${ts.length}`);
    }
    return parts.length ? parts.join(' · ') : 'no steps yet';
  }

  /** The bridge's nodes → lib/ui.mjs nodes (also this.last). */
  nodesOf(r) {
    const nodes = (r.nodes ?? []).filter((n) => Array.isArray(n.b) && n.b.length === 4 && n.visible !== false).map((n) => {
      const b = n.b.map(Number);
      return {
        text: String(n.text ?? '').trim(), desc: String(n.desc ?? '').trim(), hint: String(n.hint ?? '').trim(), id: String(n.id ?? ''), cls: String(n.cls ?? ''), pkg: String(n.pkg ?? ''),
        click: !!(n.click || n.longClick), edit: !!n.edit || /EditText|AutoCompleteTextView/.test(n.cls ?? ''), check: !!n.check, checked: !!n.checked, focus: !!n.focus, scroll: !!n.scroll,
        enabled: n.enabled !== false, password: !!n.password, selected: !!n.selected, b, x: Math.round((b[0] + b[2]) / 2), y: Math.round((b[1] + b[3]) / 2), depth: Number(n.depth) || 0,
      };
    });
    if (r.screen?.w) { this.size = { w: r.screen.w, h: r.screen.h }; this.sizeAt = Date.now(); }
    this.last = { at: Date.now(), nodes, pkg: r.pkg ?? '' };
    return nodes;
  }

  /**
   * A batch on the bridge (one request): steps [{op: tap|long_press|swipe|scroll|scroll_to|key|home|back|text|
   * hide_keyboard|open|close|wait|wait_for, …}], stopping at the first failure; returns {steps, failed, nodes, pkg}
   * with one fresh observation. `approved`: an approval was checked for the outward taps (the bridge refuses them
   * otherwise: failed.code needs_approval).
   */
  async run(steps, { approved = false, observe = true } = {}) {
    const r = await this.call('act', { steps, approved, ...(observe ? {} : { observe: false }) });
    if (r.nodes) r.uiNodes = this.nodesOf(r);
    return r;
  }
  async power() { return this.call('power_state'); }
  async bridgeTimings() { return this.call('timings'); }
  async closeApp(pkg) { return this.call('close_app', { pkg }); }
  async settingsPage(name, pkg) { return this.call('settings_page', { name, ...(pkg ? { pkg } : {}) }); }
  async setting(op, key, value) { return this.call('setting', { op, key, ...(value != null ? { value: String(value) } : {}) }); }
  async hideKeyboard() { return this.call('hide_keyboard'); }
  /** Awake on USB: set it (true / false) or read it (undefined); {key, value, note, awake: {setting, active, line, dim}}. */
  async awakeOnUsb(on) { return this.call('setting', on == null ? { op: 'get', key: 'awake_on_usb' } : { op: 'set', key: 'awake_on_usb', value: on ? 'on' : 'off' }); }
  /** A small JPEG (u2, default half size): {jpeg: Buffer, w, h}. */
  async screenshotJpeg(scale = 0.5) {
    const r = await this.call('screenshot', { format: 'jpeg', scale });
    if (r.jpeg) return { jpeg: Buffer.from(String(r.jpeg), 'base64'), w: r.w, h: r.h };
    return { png: Buffer.from(String(r.png ?? ''), 'base64'), w: r.w, h: r.h };
  }

  close() {}

  /** A phone bridge's own ops (pair, connect, disconnect, bridge_status): they work with no phone connected. */
  async bridge(op, args = {}) { return this.call(op, args); }

  async screenSize() {
    if (this.size && Date.now() - this.sizeAt < 5000) return this.size;
    const i = await this.call('info');
    this.size = { w: i.screen?.w, h: i.screen?.h };
    this.sizeAt = Date.now();
    return this.size;
  }

  async info() {
    const i = await this.call('info');
    if (i.screen?.w) { this.size = { w: i.screen.w, h: i.screen.h }; this.sizeAt = Date.now(); }
    return { release: i.device?.android ?? '?', sdk: i.device?.sdk ?? null, model: [i.device?.manufacturer, i.device?.model].filter(Boolean).join(' '), booted: true, agentMode: i.agentMode, locked: i.locked, foreground: i.foreground };
  }

  /** A PNG at the screen's own size (grounding coordinates are screen pixels). */
  async screenshot() {
    const s = await this.screenSize();
    const r = await this.call('screenshot', { maxW: s.w });
    const png = Buffer.from(String(r.png ?? ''), 'base64');
    if (png.subarray(1, 4).toString() !== 'PNG') throw new Error(`${this.label}: the screenshot is not a PNG`);
    return png;
  }

  /** The UI as lib/ui.mjs nodes (the phone sends PHONE-LINK Nodes: bounds in screen pixels). A phone bridge with
   *  the drive session reads it through u2 (no idle wait, visible nodes only). */
  async dump() {
    const r = await this.call('ui_dump', this.fast ? { fast: true } : {});
    this.src = r.src ?? null;
    return this.nodesOf(r);
  }

  /** Throws "hand to the user" on a payment / PIN screen (the last dump when it is fresh, else a new one). A phone
   *  bridge with the drive session checks the screen itself on every step (sensitive_screen, password fields), so
   *  there the last read is judged and no extra read is made (b20, item 86 d: one UI dump less per step). */
  async guard() {
    const fresh = this.last && Date.now() - this.last.at < 1500;
    const nodes = fresh ? this.last.nodes : this.fast ? (this.last?.nodes ?? []) : await this.dump();
    const why = sensitiveScreen(nodes, this.last?.pkg);
    if (why) throw new PhoneError('sensitive_screen', handToUser(this.label, why));
    return nodes;
  }

  /** Installing is the user's on a real phone: a tap on the Play Store's Install/Update/Buy is handed to them. */
  async noStoreInstall(x, y) {
    const nodes = this.last?.nodes ?? [];
    if (!/^com\.android\.vending$/.test(this.last?.pkg ?? '')) return;
    const at = nodes.filter((n) => x >= n.b[0] && x <= n.b[2] && y >= n.b[1] && y <= n.b[3]).map(label).join(' ');
    if (/\b(install|update|buy|pre-?register|₹|\$)/i.test(at)) throw new PhoneError('install', `not tapped: installing apps on ${this.label} is the user's. Ask the user to tap Install in the Play Store themselves.`);
  }

  async tap(x, y) { await this.guard(); await this.noStoreInstall(x, y); return this.call('tap', { x: Math.round(x), y: Math.round(y) }); }
  async longPress(x, y, ms = 700) { await this.guard(); return this.call('long_press', { x: Math.round(x), y: Math.round(y), ms }); }
  async swipe(x1, y1, x2, y2, ms = 300) { await this.guard(); return this.call('swipe', { x1: Math.round(x1), y1: Math.round(y1), x2: Math.round(x2), y2: Math.round(y2), ms: Math.round(ms) }); }
  swipeDir(dir, amount) { return Device.prototype.swipeDir.call(this, dir, amount); }
  async text(s) {
    if (!String(s).length) return;
    const nodes = await this.guard();
    if (nodes.some((n) => n.focus && n.password)) throw new PhoneError('sensitive_screen', handToUser(this.label, 'a password field'));
    return this.call('set_text', { text: String(s), mode: 'append' });
  }
  async key(k) {
    const key = phoneKey(k);
    // Leaving a sensitive screen is fine (back, home, recents); entering something on it is not.
    if (key === 'enter' || key === 'delete') await this.guard();
    return this.call('key', { key });
  }

  async foreground() { return (await this.call('foreground')).pkg ?? ''; }

  /** Installed apps: {pkg, label, launchable, system}. */
  async apps({ all = false } = {}) {
    const r = await this.call('list_apps', { all });
    return (r.apps ?? []).filter((a) => PKG.test(a.pkg ?? '')).map((a) => ({ pkg: a.pkg, label: String(a.label ?? ''), launchable: a.launchable !== false, system: !!a.system })).sort((a, b) => a.pkg.localeCompare(b.pkg));
  }

  /** A package for "WhatsApp", "maps", "com.whatsapp": exact, the launcher label, else the package's words. */
  async resolvePackage(name) {
    const n = String(name).trim();
    const list = await this.apps({ all: true });
    if (PKG.test(n) && list.some((a) => a.pkg === n)) return n;
    const l = n.toLowerCase();
    const byLabel = list.find((a) => a.launchable && a.label.toLowerCase() === l) ?? list.find((a) => a.launchable && a.label && a.label.toLowerCase().includes(l));
    if (byLabel) return byLabel.pkg;
    const ws = l.split(/[^a-z0-9]+/).filter((w) => w && !['google', 'app', 'the'].includes(w));
    const scored = list.filter((a) => a.launchable).map((a) => ({ a, s: ws.filter((w) => a.pkg.toLowerCase().split('.').some((p) => p === w || p.startsWith(w)) || a.label.toLowerCase().split(/\s+/).includes(w)).length }))
      .filter((x) => x.s).sort((x, y) => y.s - x.s || Number(x.a.system) - Number(y.a.system));
    if (!scored.length) throw new Error(`no app on ${this.label} matches "${n.slice(0, 60)}" (device_apps lists them)`);
    return scored[0].a.pkg;
  }

  async open(pkg, url) { await this.call('open_app', url ? { pkg, url } : { pkg }); }
  async installed(pkg) { return (await this.apps({ all: true })).some((a) => a.pkg === pkg); }
  /** The Play Store page of a package, for the user to install (never a silent install). */
  async openStorePage(pkg) { await this.call('open_url', { url: `market://details?id=${pkg}` }); }
  async installApk() { throw new Error(`not on a real phone: Kriya doesn't install APK files on ${this.label}; give a Play package (device_install opens its Play Store page for the user)`); }
  async sh() { throw new Error(`not on a real phone: there is no shell on ${this.label}`); }
  async exec() { return this.sh(); }
}

const cache = new Map();
/**
 * The device a verb's `device` names: {key, dev, kind, label}. Default (or "emulator") = the Cuttlefish phone; else
 * one of the owner's phones by id, name (case-insensitive, or a part of it), or "phone" / "my phone" when there is
 * exactly one. `need` = false skips the online / agent-mode check (device_status).
 */
export async function pick(device, emulator, { need = true } = {}) {
  if (isEmulator(device)) return { key: EMULATOR, dev: emulator, kind: 'emulator', label: 'the emulator' };
  const want = String(device).trim();
  const list = await listPhones();
  const low = want.toLowerCase();
  let p = list.find((x) => x.id === want) ?? list.find((x) => x.name.toLowerCase() === low) ?? list.find((x) => x.name.toLowerCase().includes(low));
  if (!p && /^(my )?(real )?phone$/i.test(want)) p = list.filter((x) => x.online).length === 1 ? list.find((x) => x.online) : list.length === 1 ? list[0] : null;
  if (!p) throw new PhoneError('no_such_phone', list.length ? `no phone "${want.slice(0, 40)}": your phones are ${list.map((x) => `${x.name} (${x.id})`).join(', ')}` : `no phone "${want.slice(0, 40)}": the user has no phone paired (the Kriya app, signed in, agent mode on)`);
  let dev = cache.get(p.id);
  if (!dev) cache.set(p.id, (dev = new PhoneDevice({ id: p.id, name: p.name })));
  dev.name = p.name;
  dev.label = `your phone · ${p.name}`;
  dev.caps = Array.isArray(p.caps) ? p.caps : [];
  if (need && !p.online) throw new PhoneError('offline', p.kind === 'bridge' ? `${dev.label}: the phone bridge is offline (the computer it runs on is off, or kriya-phone-bridge stopped)` : phoneMessage('offline', '', dev.label));
  if (need && !p.agentMode) throw new PhoneError('agent_mode_off', p.kind === 'bridge' ? bridgeMessage(dev.label, p.bridge) : phoneMessage('agent_mode_off', '', dev.label));
  return { key: p.id, dev, kind: 'phone', label: dev.label, phone: p };
}

/** Why a phone bridge's phone can't be used now, and what to do (its state line says it for the user). */
export function bridgeMessage(name, b) {
  const st = b?.state;
  const line = b?.line ? ` (${b.line})` : '';
  if (st === 'no_phone') return `${name}: no phone paired with the bridge yet. Ask the user to open Developer options → Wireless debugging → Pair device with pairing code on the phone and read you the 6-digit code and the IP address & port, then device_pair`;
  if (st === 'paused') return `${name}: agent mode is off for this phone in Kriya: ask the user to turn it on (My account → your phones)`;
  if (st === 'disconnected') return `${name}: disconnected by the user: device_connect when they want it back`;
  if (st === 'unreachable') return `${name}: the phone is not reachable over Wi-Fi: ask the user to plug it into the bridge's computer by USB, or turn on Wireless debugging (Developer options; it turns off after a restart), on the same Wi-Fi as the bridge, then device_connect${b?.link?.usbLine ? ` (${b.link.usbLine})` : ''}`;
  return `${name}: the phone is not connected to the bridge${line}; device_connect`;
}

/** How a phone bridge reaches the phone now (its transport), b20 item 86 b: USB, Wi-Fi or Tailscale, never a guess. */
export function linkLine(b) {
  const tr = b?.transport;
  const kind = tr?.kind;
  const derp = /^DERP/.test(String(tr?.path ?? ''));
  if (kind === 'usb') return 'phone bridge over USB';
  if (kind === 'lan') return 'phone bridge over Wi-Fi (Wireless debugging)';
  if (kind === 'tailscale') return `phone bridge over Tailscale (Wireless debugging${derp ? ', relayed through DERP: slow' : tr?.path && tr.path !== 'checking…' ? `, ${tr.path}` : ''})`;
  return 'phone bridge';
}

/** One line about a phone for device_status / device_list. */
export function phoneLine(p) {
  const bits = [`${p.name} (${p.id})`, p.online ? 'online' : 'offline'];
  if (p.kind === 'bridge') bits.push(linkLine(p.bridge));
  if (p.online) bits.push(p.kind === 'bridge' ? (p.agentMode ? 'connected' : `not connected: ${p.bridge?.line ?? p.bridge?.state ?? '?'}`) : p.agentMode ? 'agent mode on' : 'agent mode off');
  if (p.model) bits.push(p.model);
  if (p.android) bits.push(`Android ${p.android}`);
  if (p.screen?.w) bits.push(`${p.screen.w}×${p.screen.h}`);
  if (p.online && p.foreground) bits.push(`in front: ${p.foreground}`);
  if (p.locked) bits.push('locked');
  return bits.join(' · ');
}

/** One bridge step's time: "act 1703 ms (hier 1551 in 2 reads, power 151, input 0)". */
export function stepTiming(t) {
  if (!t?.op) return '';
  const p = t.parts ?? {};
  const bits = Object.entries(p).filter(([k]) => k !== 'reads').map(([k, v]) => (k === 'hier' && p.reads ? `hier ${v} in ${p.reads} read${p.reads === 1 ? '' : 's'}` : `${k} ${v}`));
  return `${t.op} ${t.ms} ms${bits.length ? ` (${bits.join(', ')})` : ''}`;
}
