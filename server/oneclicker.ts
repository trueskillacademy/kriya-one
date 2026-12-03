import { bus } from './bus.ts';
import { clickerRoute, type ClickerRoute } from './inbox.ts';
import type * as HostClickerMod from './hosts/hostclicker.ts';

// Kriya One: the presenter of a machine joined with Kriya Host (host/clicker.go, docs/CLICKER.md). Its Kriya Host
// reads the device (held exclusively where the OS allows it) and sends each button on its WebSocket; the launchpad's
// hostlink.ts cleans it (launchpad/server/hostclicker.ts) and hands it here. Each event goes on the panels' event
// stream as {type:'clicker', machine, label, ev, to, route}: `to` is the panel tab on that same machine (R20: the
// desk's clicker drives the desk's window, even when the phone was used last; inbox.ts clickerRoute), else the one the
// user is at (in view, focused last: inbox.ts foremostPanel), and only that tab acts on it (web/app.js), so a laptop
// and a phone with Kriya open don't both switch tabs, cancel or approve on one press. `route` says why (Settings →
// Clicker shows it). Every tab still hears the hellos (Settings → Clicker shows them).
// The press ids (`h…-N`) also become the take ids of a talk started by the press (server/takes.ts), so a second panel
// that acted anyway (an old one) can't send the same spoken message twice.

type State = { machine: string; label: string; hello: Extract<HostClickerMod.ClickerEvent, { type: 'hello' }> | null; lastAt: string | null; online: boolean };
const machines = new Map<string, State>();
let labelOf: (id: string) => string = (id) => id;
let ipOf: (id: string) => string = () => '';

/**
 * server/onehosts.ts init (mode one): take the machines' clicker events. ip: the address a machine's Kriya Host is
 * connected from (hostlink.ts machineIp), which its own panels come from too.
 */
export function init(hostClicker: typeof HostClickerMod, label: (id: string) => string, ip: (id: string) => string = () => '') {
  labelOf = label;
  ipOf = ip;
  hostClicker.setClickerSink(receive);
}

/** Where this machine's presses go now (inbox.ts clickerRoute). */
const routeOf = (machine: string): ClickerRoute | null => clickerRoute(machine, ipOf(machine));

export function receive(machine: string, ev: HostClickerMod.ClickerEvent | null) {
  const st = machines.get(machine) ?? { machine, label: labelOf(machine), hello: null, lastAt: null, online: true };
  st.label = labelOf(machine);
  machines.set(machine, st);
  if (!ev) {
    // Disconnected: its devices are released; the panels show it.
    if (!st.hello) return void machines.delete(machine);
    st.online = false;
    bus.publish({ type: 'clicker', machine, label: st.label, ev: { ...st.hello, devices: [], online: false }, to: null });
    return;
  }
  st.online = true;
  if (ev.type === 'hello') {
    st.hello = ev;
    bus.publish({ type: 'clicker', machine, label: st.label, ev, to: null, route: routeOf(machine) });
    return;
  }
  st.lastAt = new Date().toISOString();
  const route = routeOf(machine);
  bus.publish({ type: 'clicker', machine, label: st.label, ev, to: route?.tab ?? null, route });
}

/** GET /api/one/clicker: each machine's clicker as last said (Settings → Clicker). */
export function status() {
  return { machines: [...machines.values()].map((s) => ({ machine: s.machine, label: s.label, online: s.online, lastAt: s.lastAt, route: routeOf(s.machine), ...(s.hello ? { enabled: s.hello.enabled, configured: s.hello.configured, seize: s.hello.seize, devices: s.hello.devices, ...(s.hello.airClick ? { airClick: s.hello.airClick } : {}), ...(s.hello.airClickWhy ? { airClickWhy: s.hello.airClickWhy } : {}) } : {}) })) };
}

export class ClickerError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * POST /api/one/clicker/air-click {machine, airClick: 'talk' | 'mouse'} (Settings → Clicker, 0.4.5 N6): what the air
 * mouse's click does on that machine. Its Kriya Host keeps it (config.json clicker.airClick) and picks it up within a
 * few seconds; the next hello says how it went.
 */
export async function setAirClick(b: { machine?: unknown; airClick?: unknown }, call: (id: string, op: string, args: Record<string, unknown>, ms: number) => Promise<any>) {
  const machine = typeof b?.machine === 'string' ? b.machine : '';
  if (!machines.has(machine)) throw new ClickerError('no clicker on that machine', 404);
  if (b.airClick !== 'talk' && b.airClick !== 'mouse') throw new ClickerError('airClick is "talk" or "mouse"');
  const r = await call(machine, 'clicker', { airClick: b.airClick }, 10_000);
  return { ok: true, airClick: r?.airClick ?? b.airClick };
}

export function _reset() {
  machines.clear();
}
