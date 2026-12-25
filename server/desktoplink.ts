import { z } from 'zod';
import { config } from './config.ts';
import * as local from './desktopdriver.ts';
import { runDesk } from './desk.ts';
import * as computer from './onecomputer.ts';
import { healthFor } from './onedesktop.ts';
import { oneHostLink, type OneMachine } from './onehostlink.ts';
import type { Caller } from './verbs.ts';

// Desktop control, agent side (docs/DESKTOP-CONTROL.md, item 79):
//   - desktop_window {state: dot | restore}: Kriya Desktop tucks itself away as a small always-on-top dot (its voice
//     keeps running) or comes back: "minimise yourself", "go small", "come back". Through the desk verb's channel
//     (desk.dot on the desk panel, window.UPADesk.run). {gamepad: off | on} (item 99): the panel's gamepad control.
//   - desktop_link (tools only): the desktop tool's way to the user's machines: list them, one step on one (the
//     launchpad's /agent-api/desktops, launchpad/server/desktoplink.ts → that machine's Kriya Host, host/desk.go).
// The launchpad decides who may drive which desktop; this server only forwards (it holds the launchpad token).
// Kriya One (KRIYA_MODE=one, no launchpad): the machines joined to this agent directly (server/onehostlink.ts, the
// link server/onehosts.ts registers), with the launchpad's own rules (launchpad/server/desktoplink.ts: the ops, the
// time limits, the steps a minute); every machine joined to a Kriya One is its one owner's, so no per-user check.
// On top, Kriya One's own Computer control switch per machine (server/onecomputer.ts, Settings → Devices → Machines,
// item B4): off (the default) refuses every step, whatever the machine's Kriya Host says.
// The machine "local" (0.5.9, Beta) is the computer this Kriya runs on: no Kriya Host, server/desktopdriver.ts.

const isOne = () => config.mode === 'one';
const enabled = () => isOne();

const OPS = new Set(['status', 'read', 'click', 'type', 'key', 'scroll', 'open', 'windows', 'focus', 'screenshot', 'steps']);
const TIMEOUT: Record<string, number> = { click: 210_000, type: 210_000, key: 210_000, scroll: 210_000, focus: 210_000, screenshot: 70_000, read: 30_000, open: 30_000 };
const CALLS_PER_MINUTE = Number(process.env.UPA_DESKTOP_CALLS_PER_MIN ?? 240);
const NO_HOSTS = { ok: false, code: 'no_desktop', error: 'no computer to use yet. This one: the user sets it up in Companion’s window or in Settings → Devices → Machines → Companion (Beta). Another one: Settings → Devices → Machines → Add machine, then turn Computer control on for it there' };

const desktopOf = (m: OneMachine) => computer.desktopCaps(m);
let recent: number[] = [];
/** Tests only. */
export const _resetOne = () => void (recent = []);

function tooFast(steps = 1) {
  const now = Date.now();
  recent = recent.filter((t) => now - t < 60_000);
  if (recent.length >= CALLS_PER_MINUTE) return { ok: false, code: 'rate_limited', error: `${CALLS_PER_MINUTE} desktop steps a minute at most: slow down` };
  for (let i = 0; i < steps; i++) recent.push(now);
  return null;
}

/** One step on the computer this Kriya runs on. The log says the step and how it went, never what was read or typed. */
async function localStep(a: { op?: string; args?: Record<string, unknown> }, caller?: Caller): Promise<Record<string, unknown>> {
  if (!a.op || !OPS.has(a.op)) return { ok: false, code: 'bad_args', error: 'give op: one of the desktop steps' };
  const list = a.op === 'steps' && Array.isArray(a.args?.steps) ? a.args.steps.length : 1;
  const slow = tooFast(Math.min(list, 50)); // a list counts as its steps
  if (slow) return slow;
  const t0 = Date.now();
  const r = await local.step(caller?.session ?? null, { op: a.op, args: a.args ?? {} });
  console.log(`desktop: local ${a.op}: ${r.ok === false ? r.code ?? 'error' : 'ok'} (${Date.now() - t0} ms)`);
  return r;
}

/** Kriya One: desktop_link, straight to the joined machines. */
export async function oneDesktops(a: { action: 'list' | 'call'; machine?: string; op?: string; args?: Record<string, unknown> }, caller?: Caller): Promise<Record<string, unknown>> {
  if (a.action === 'call' && a.machine === local.LOCAL_ID) return localStep(a, caller);
  const link = oneHostLink();
  const here = a.action === 'list' ? await local.listed() : null;
  if (!link) return here ? { ok: true, desktops: [here] } : NO_HOSTS;
  const mine = link.machines().filter((m) => !m.revokedAt);
  if (a.action === 'list') {
    const desktops = mine.filter((m) => desktopOf(m)).map((m) => {
      const d = desktopOf(m)!;
      const host = typeof m.info?.hostname === 'string' ? m.info.hostname : null;
      // enabled: Kriya One's switch and the machine's own; supported: false on macOS / Windows (not yet)
      const on = computer.isOn(m.id);
      return { id: m.id, label: m.label, online: link.online(m.id), enabled: on && d.enabled === true, computerControl: on, supported: d.supported !== false, input: d.input ?? null, granted: d.granted === true, session: d.session ?? null, os: m.info ? `${m.info.os}/${m.info.arch}` : null, health: healthFor(host) };
    });
    return { ok: true, desktops: here ? [here, ...desktops] : desktops };
  }
  if (!a.machine || !a.op) return { ok: false, code: 'bad_args', error: 'give machine (an id from action list) and op' };
  const m = mine.find((x) => x.id === a.machine);
  if (!m) return { ok: false, code: 'no_such_desktop', error: 'no such desktop', status: 404 };
  if (!OPS.has(a.op)) return { ok: false, code: 'error', error: `unknown op "${a.op.slice(0, 30)}"`, status: 400 };
  const d = desktopOf(m);
  if (!d) return { ok: false, code: 'old_host', error: `${m.label} runs a Kriya Host without desktop control: update it there`, status: 409 };
  if (d.supported === false) return { ok: false, code: 'unsupported', error: `${m.label}: ${computer.osNote(m.info?.os)}` };
  if (!computer.isOn(m.id)) return { ok: false, code: 'disabled', error: `computer control is off for ${m.label}: the user turns it on in Settings → Devices → Machines → Computer control` };
  if (d.enabled !== true) return { ok: false, code: 'disabled', error: d.localOff ? `desktop control was turned off on ${m.label} itself: its user turns it on there with kriya-host desktop enable` : `desktop control is off on ${m.label}: switch Computer control off and on again in Settings → Devices → Machines` };
  if (!link.online(m.id)) return { ok: false, code: 'offline', error: `${m.label} is offline` };
  const slow = tooFast();
  if (slow) return slow;
  const t0 = Date.now();
  try {
    const r = await link.call(m.id, 'desktop', { op: a.op, args: a.args ?? {} }, TIMEOUT[a.op] ?? 20_000);
    console.log(`desktop: ${m.id} ${a.op}: ${r?.ok === false ? r.code ?? 'error' : 'ok'} (${Date.now() - t0} ms)`);
    return r && typeof r === 'object' ? r : { ok: false, code: 'error', error: 'no answer' };
  } catch (e) {
    console.log(`desktop: ${m.id} ${a.op}: failed (${Date.now() - t0} ms)`);
    const msg = (e as Error).message;
    if (/unknown call/.test(msg)) return { ok: false, code: 'old_host', error: `${m.label} runs an older Kriya Host without desktop control: update it there` };
    return { ok: false, code: 'error', error: msg.slice(0, 300) };
  }
}

const MACHINE = z.string().regex(/^[\w.-]{1,64}$/);

export const DESKTOP_VERBS = {
  desktop_window: {
    description:
      'Kriya Desktop\'s own window: state "dot" makes it a small always-on-top dot in a corner (the screen is free for other apps; the mic, wake word, push-to-talk and your spoken replies keep working, a short caption shows next to the dot), "restore" brings the full window back. Use it when the user says "minimise yourself", "go small", "get out of the way" (dot) or "come back", "show yourself" (restore). "game": nothing on screen at all while they play a full-screen game (voice only; "come back" restores). The user can also tap the dot or use the clicker (its desk.dot button). gamepad "off" / "on": Kriya\'s gamepad control (Settings → Gamepad, saved) when the user says "gamepad off" / "gamepad on" (Kriya never reads the pad while minimised or in game mode anyway, except its PS / Guide button, which brings Kriya Desktop to the front and, pressed again, back: "gamepad off" turns that off too); it can go with a state or alone.',
    input: {
      state: z.enum(['dot', 'restore', 'game']).optional().describe('"dot": tuck Kriya away as a small dot; "restore": the full window again; "game": no dot either, voice only'),
      gamepad: z.enum(['on', 'off']).optional().describe('Kriya\'s gamepad control on or off (saved in the panel)'),
    },
    roles: ['master'] as Caller['role'][],
    // The desk panel (web/desk.js) applies gamepad itself and passes only the state to Kriya Desktop.
    run: (a: { state?: 'dot' | 'restore' | 'game'; gamepad?: 'on' | 'off' }) =>
      !a.state && !a.gamepad
        ? { ok: false, code: 'bad_args', error: 'give state (dot, restore, game) or gamepad (on, off)' }
        : runDesk({ action: 'desk.dot', args: { ...(a.state ? { state: a.state } : {}), ...(a.gamepad ? { gamepad: a.gamepad } : {}) } }),
  },
  desktop_link: {
    description: 'desktop tool: the user\'s desktops (list), or one step on one (call: machine + op + args), through that machine\'s Kriya Host.',
    input: {
      action: z.enum(['list', 'call']),
      machine: MACHINE.optional(),
      op: z.string().regex(/^[a-z]{2,20}$/).optional(),
      args: z.record(z.string(), z.unknown()).optional(),
    },
    roles: [] as Caller['role'][],
    forTools: true,
    enabled,
    run: async (a: { action: 'list' | 'call'; machine?: string; op?: string; args?: Record<string, unknown> }, caller?: Caller) => {
      return oneDesktops(a, caller);
    },
  },
};
