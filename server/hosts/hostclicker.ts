// The clicker bridge of a joined machine (host/clicker.go, docs/CLICKER.md): its Kriya Host reads the presenter and
// sends each button as {t:"clicker", ev} on its WebSocket (hostlink.ts upgrade). Here an event is cleaned (known
// fields only, short strings, at most RATE a second per machine) and handed to the sink Kriya One registered
// (server/oneclicker.ts), which puts it on the panels' event stream. Without a sink (the launchpad) it is dropped.

export type ClickerEvent =
  | { type: 'hello'; source: 'host'; enabled: boolean; configured: boolean; seize: boolean; pointer: string; devices: ClickerDeviceView[]; airClick?: AirClick; airClickWhy?: string }
  | { type: 'key'; key: string; code: string; down: boolean; repeat: boolean; shift?: true; ctrl?: true; alt?: true; meta?: true; id?: string; at?: number; seize: boolean }
  | { type: 'button'; button: number; code: string; down: boolean; id?: string; at?: number; seize: boolean }
  // Grabbed-clicker actions allowed from Kriya Host: Talk (air-mouse click), Review mode, Chat/Canvas full screen.
  | { type: 'action' | 'action-up'; action: HostClickerAction; code: string; phase?: 'down' | 'up'; id?: string; at?: number; seize: boolean };

export type HostClickerAction = 'talk' | 'reviewmode' | 'chat-fullscreen' | 'canvas-fullscreen';
const HOST_ACTIONS = new Set<string>(['talk', 'reviewmode', 'chat-fullscreen', 'canvas-fullscreen']);

/** What the air mouse's click does on that machine: Talk, or an ordinary click (off, or it can't: airClickWhy). */
export type AirClick = 'talk' | 'mouse';

export type ClickerDeviceView = { name: string; vid: string; pid: string; kind: string; grabbed: boolean; error?: string };

/** caps.clicker: on, clicker-only, whether it can hold the device, the devices it holds now. */
export type ClickerCaps = { enabled: boolean; only: boolean; configured: boolean; seize: boolean; devices: ClickerDeviceView[]; airClick?: AirClick };
const airClick = (v: unknown): { airClick?: AirClick } => (v === 'talk' || v === 'mouse' ? { airClick: v } : {});

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
const hex4 = (v: unknown) => (typeof v === 'string' && /^[0-9a-f]{4}$/i.test(v) ? v.toLowerCase() : '');
const CODE_RE = /^[A-Z][A-Z0-9_]{0,31}$/;
const ID_RE = /^[\w:.-]{1,80}$/;

function devices(raw: unknown): ClickerDeviceView[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 16).filter((d) => d && typeof d === 'object').map((d: any) => {
    const v: ClickerDeviceView = { name: str(d.name, 120), vid: hex4(d.vid), pid: hex4(d.pid), kind: ['keys', 'pointer', 'pointer+keys', 'buttons', 'other'].includes(d.kind) ? d.kind : '', grabbed: d.grabbed === true };
    if (d.error) v.error = str(d.error, 300);
    return v;
  });
}

export function cleanClickerCaps(raw: any): ClickerCaps | null {
  if (!raw || typeof raw !== 'object') return null;
  return { enabled: raw.enabled === true, only: raw.only === true, configured: raw.configured === true, seize: raw.seize === true, devices: devices(raw.devices), ...airClick(raw.airClick) };
}

/** One event from a machine, cleaned; null when it isn't one. */
export function cleanClickerEvent(raw: any): ClickerEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const meta = () => ({
    ...(typeof raw.id === 'string' && ID_RE.test(raw.id) ? { id: raw.id } : {}),
    ...(typeof raw.at === 'number' && Number.isFinite(raw.at) ? { at: Math.round(raw.at) } : {}),
    seize: raw.seize === true,
  });
  if (raw.type === 'hello') return { type: 'hello', source: 'host', enabled: raw.enabled !== false, configured: raw.configured === true, seize: raw.seize === true, pointer: str(raw.pointer, 12) || 'os', devices: devices(raw.devices), ...airClick(raw.airClick), ...(raw.airClickWhy ? { airClickWhy: str(raw.airClickWhy, 300) } : {}) };
  // Only safe UI actions (talk, reviewmode, chat-fullscreen, canvas-fullscreen): a machine can't send approve/automations this way.
  if ((raw.type === 'action' || raw.type === 'action-up') && typeof raw.action === 'string' && HOST_ACTIONS.has(raw.action)) {
    const code = typeof raw.code === 'string' && CODE_RE.test(raw.code) ? raw.code : '';
    return { type: raw.type, action: raw.action as HostClickerAction, code, ...(raw.phase === 'down' || raw.phase === 'up' ? { phase: raw.phase } : {}), ...meta() };
  }
  if (raw.type === 'key') {
    const key = str(raw.key, 32);
    const code = typeof raw.code === 'string' && CODE_RE.test(raw.code) ? raw.code : '';
    if (!key) return null;
    const e: ClickerEvent = { type: 'key', key, code, down: raw.down === true, repeat: raw.repeat === true, ...meta() };
    for (const m of ['shift', 'ctrl', 'alt', 'meta'] as const) if (raw[m] === true) e[m] = true;
    return e;
  }
  if (raw.type === 'button' && Number.isInteger(raw.button) && raw.button >= 0 && raw.button <= 4) {
    return { type: 'button', button: raw.button, code: typeof raw.code === 'string' && CODE_RE.test(raw.code) ? raw.code : '', down: raw.down === true, ...meta() };
  }
  return null;
}

export type ClickerSink = (machine: string, ev: ClickerEvent | null) => void;
let sink: ClickerSink | null = null;
/** Kriya One (server/oneclicker.ts): where the machines' clicker events go. ev null: that machine disconnected. */
export const setClickerSink = (f: ClickerSink | null) => void (sink = f);

export const RATE = 50; // events a second per machine (a held key repeats ~30/s)
const buckets = new Map<string, { n: number; at: number }>();

/** A {t:"clicker"} message from a joined machine (hostlink.ts). */
export function clickerIn(machine: string, raw: unknown, now = Date.now()) {
  if (!sink) return;
  const b = buckets.get(machine) ?? { n: RATE, at: now };
  b.n = Math.min(RATE, b.n + ((now - b.at) / 1000) * RATE);
  b.at = now;
  buckets.set(machine, b);
  if (b.n < 1) return;
  const ev = cleanClickerEvent(raw);
  if (!ev || seen(machine, ev)) return;
  b.n -= 1;
  sink(machine, ev);
}

// A press counts once: each event's id is `<boot>-<seq>` (per kriya-host run, increasing). A repeat or an older seq of
// the same boot (a resend, an out-of-order copy) is dropped; a new boot (kriya-host restarted) starts again.
const lastSeq = new Map<string, { boot: string; seq: number }>();
function seen(machine: string, ev: ClickerEvent): boolean {
  if (ev.type === 'hello' || !ev.id) return false;
  const m = /^(.+)-(\d{1,15})$/.exec(ev.id);
  if (!m) return false;
  const boot = m[1]!;
  const seq = Number(m[2]);
  const last = lastSeq.get(machine);
  if (last && last.boot === boot && seq <= last.seq) return true;
  lastSeq.set(machine, { boot, seq });
  return false;
}

/** The machine's connection closed (hostlink.ts). */
export function clickerGone(machine: string) {
  buckets.delete(machine);
  sink?.(machine, null);
}
