import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import * as local from './desktopdriver.ts';
import { setupChanged } from './setupevents.ts';
import type { OneHostLink } from './onehostlink.ts';

// Computer control in Kriya One (item B4): the assistant (and its workers) drive a machine joined with Kriya Host
// through the `desktop` tool (tools/desktop, desktop_link → server/desktoplink.ts oneDesktops → host/desk.go), with
// no Kriya Desktop. Settings → Devices → Machines has a switch per machine, off by default:
//   - on: this Kriya One's own record says yes AND that machine's Kriya Host turns its desktop control on
//     (`desktop_setup`, host/desk_remote.go; refused when its user turned it off there, or on macOS / Windows);
//   - off: Kriya One refuses every step at once (whatever the machine says), and tells the machine to turn it off too;
//   - Stop now: the machine hands control back to the user at once (the `desktop` op "stop"), as a key press does.
// The record: $UPA_HOME/.one/hosts/computer-control.json {on: {machineId: true}}. Approvals (send / pay / delete /
// install), the lock screen, password fields and the hand-back are the desktop tool's and Kriya Host's rules.

export class ComputerError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const file = () => path.join(paths.home, '.one', 'hosts', 'computer-control.json');

function read(): Record<string, true> {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    const out: Record<string, true> = {};
    for (const [k, v] of Object.entries(j?.on ?? {})) if (v === true && /^[\w.-]{1,64}$/.test(k)) out[k] = true;
    return out;
  } catch {
    return {};
  }
}

function write(on: Record<string, true>) {
  fs.mkdirSync(path.dirname(file()), { recursive: true, mode: 0o700 });
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ on }, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file());
  setupChanged('computer control');
}

/** The switch in Kriya One's settings for this machine. */
export const isOn = (id: string) => read()[id] === true;

/** A removed machine is forgotten here too. */
export function forget(id: string) {
  const on = read();
  if (on[id]) {
    delete on[id];
    write(on);
  }
}

type DesktopCaps = { enabled?: boolean; input?: string; granted?: boolean; session?: string; supported?: boolean; localOff?: boolean };
type Machine = { id: string; label?: string; caps?: unknown; info?: { os?: unknown } | null };
export const desktopCaps = (m: { caps?: unknown }) => ((m.caps as Record<string, any> | null | undefined)?.desktop ?? null) as DesktopCaps | null;

/** What the OS asks of the user, and what works there (the card's note). */
export function osNote(os: unknown): string {
  switch (os) {
    case 'linux':
      return 'Linux (GNOME): the first step asks at the computer to allow remote control (choose Allow, and Remember), unless ydotool is set up there. Accessibility is switched on, so apps opened from then on show their buttons and fields. Needs python3-gi there.';
    case 'darwin':
      return 'macOS: not yet, Linux only for now. Planned with the Accessibility API and CGEvent; it will ask for Accessibility and Screen Recording for kriya-host (System Settings → Privacy & Security).';
    case 'windows':
      return 'Windows: not yet, Linux only for now. Planned with UI Automation and SendInput; no permission prompt, but it won’t be able to drive apps run as administrator.';
    default:
      return 'Linux only for now.';
  }
}

/** The machine's computer-control state for the Machines card. */
export function view(m: Machine) {
  const d = desktopCaps(m);
  const os = m.info?.os ?? null;
  // An older Kriya Host without desktop caps can't do it (update it); one without `supported` is a Linux one.
  const supported = d ? d.supported !== false : false;
  const on = isOn(m.id);
  return {
    on,
    supported,
    hostEnabled: d?.enabled === true,
    localOff: d?.localOff === true,
    old: !d,
    granted: d?.granted === true,
    input: d?.input || null,
    session: d?.session || null,
    // on here and there: what the assistant can use now
    ready: on && supported && d?.enabled === true,
    note: osNote(os),
  };
}

const hostError = (label: string, r: any): string => {
  const code = r?.code;
  if (code === 'local_off') return `${label}: its user turned desktop control off there (kriya-host desktop disable); only they turn it on again, with kriya-host desktop enable there`;
  if (code === 'unsupported') return `${label}: ${String(r.error ?? 'computer control is Linux only for now')}`;
  return `${label} didn't take it: ${String(r?.error ?? 'no answer').slice(0, 200)}`;
};

/** The switch: on (the machine must take it) or off (always: Kriya One refuses at once, the machine is told). */
export async function set(link: OneHostLink | null, id: string, on: unknown) {
  if (typeof on !== 'boolean') throw new ComputerError('on: true or false');
  const m = link?.machines().find((x) => x.id === id && !x.revokedAt);
  if (!link || !m) throw new ComputerError(`no machine ${id}`, 404);
  const cur = read();
  if (!on) {
    delete cur[id];
    write(cur);
    let told = false;
    if (link.online(id) && desktopCaps(m)) {
      told = await link.call(id, 'desktop_setup', { enabled: false }, 15_000).then((r) => r?.ok === true, () => false);
    }
    return { ok: true, id, on: false, machineTold: told };
  }
  const d = desktopCaps(m);
  if (!d) throw new ComputerError(`${m.label} runs an older Kriya Host without computer control: update it there (run the join command again, or kriya-host update)`, 409);
  if (d.supported === false) throw new ComputerError(osNote(m.info?.os), 409);
  if (!link.online(id)) throw new ComputerError(`${m.label} is offline: it must be on and connected to turn computer control on`, 409);
  let r: any;
  try {
    r = await link.call(id, 'desktop_setup', { enabled: true }, 20_000);
  } catch (e) {
    const msg = (e as Error).message;
    if (/unknown call/.test(msg)) throw new ComputerError(`${m.label} runs an older Kriya Host: update it there to switch computer control from here`, 409);
    throw new ComputerError(`${m.label}: ${msg.slice(0, 200)}`, 502);
  }
  if (r?.ok !== true) throw new ComputerError(hostError(m.label, r), r?.code === 'local_off' || r?.code === 'unsupported' ? 409 : 502);
  cur[id] = true;
  write(cur);
  return { ok: true, id, on: true, a11y: r.a11y !== false, ...(r.a11yError ? { a11yError: String(r.a11yError).slice(0, 160) } : {}) };
}

/** Stop now: control goes back to the user on that machine at once (the next steps are refused for a while). */
export async function stop(link: OneHostLink | null, id: string) {
  if (id === local.LOCAL_ID) return local.stop(); // Desktop control (Beta): the computer Kriya runs on
  const m = link?.machines().find((x) => x.id === id && !x.revokedAt);
  if (!link || !m) throw new ComputerError(`no machine ${id}`, 404);
  if (!link.online(id)) throw new ComputerError(`${m.label} is offline`, 409);
  try {
    const r = await link.call(id, 'desktop', { op: 'stop', args: {} }, 10_000);
    if (r?.ok !== true) throw new Error(String(r?.error ?? 'no answer'));
    return { ok: true, id, wasDriving: r.wasDriving === true };
  } catch (e) {
    throw new ComputerError(`${m.label}: ${(e as Error).message.slice(0, 200)}`, 502);
  }
}
