// Kriya item 81 (part A): assistant-style quick actions on the user's phone, one verb each (device_alarm, device_timer,
// device_reminder, device_call, device_message, device_navigate, device_play, device_toggle). Each is ONE request,
// the phone bridge's op "action" {action, params, approved} (host/pb_actions.go; the shared schema is
// docs/PHONE-ACTIONS-BRIDGE.md, {action, params}), which does it with Android intents / content providers and reads it back;
// the result is the bridge's one line.
// Calls and messages are outward: the bridge first resolves the recipient (approved:false: nothing is dialled or
// sent), then the APPROVED approval is checked here for that recipient (outward_check, action "android-device.call" /
// "android-device.send", target = the contact's name, or the number), and only then is the request sent with
// approved:true. Without an approval the result says how to ask, naming who.
import { clip } from './act.mjs';

export const ACTIONS = ['alarm', 'timer', 'reminder', 'call', 'message', 'navigate', 'play', 'toggle'];
const OUTWARD = { call: 'android-device.call', message: 'android-device.send' };
const q = (s) => String(s).replace(/"/g, "'");

/** The approval ask for a resolved call / message (r = the bridge's needsApproval answer). */
export function approvalAsk(action, params, r) {
  const who = r.to ? `${r.to} (${r.number})` : r.number;
  const target = r.to || r.number;
  const app = params.app === 'whatsapp' ? 'WhatsApp message' : 'SMS';
  const title = action === 'call' ? `Call ${who}` : `${app} to ${who}`;
  const details = action === 'call' ? '<why the call>' : `'${clip(q(params.text ?? ''), 200)}'`;
  return `${r.line}. Ask the user first: request_approval({title: "${q(title)}", details: "${details}", action: "${OUTWARD[action]}", target: "${q(target)}"}), end your turn, then device_${action} again with the same arguments and approval_id.`;
}

/**
 * One quick action on the device `d` (from pick()): {line, isError}. `approvalId` for call / message.
 * The bridge's errors throw (PhoneError; the caller's fail() shows them).
 */
export async function quickAction(d, action, params, { approvalId, upa }) {
  if (d.kind !== 'phone') return { line: `not on the emulator: device_${action} runs on the user's phone through the phone bridge (give device, e.g. "my phone"; device_list shows them)` };
  if (!d.dev.caps.includes('actions')) return { line: `not on ${d.label}: quick actions need the phone bridge from Kriya Host batch 19 (cap "actions"); device_act can do it on the screen instead` };
  const ask = (approved) => d.dev.call('action', { action, params, ...(approved ? { approved: true } : {}) });
  if (!OUTWARD[action]) {
    const r = await ask(false);
    return { line: r.line || `${action}: done` };
  }
  // outward: resolve (nothing happens without approved), check the approval for that recipient, then do it
  const r = await ask(false);
  if (!r.needsApproval) return { line: r.line, isError: false };
  if (!approvalId) return { line: approvalAsk(action, params, r), isError: true };
  await upa('outward_check', { approval_id: approvalId, action: OUTWARD[action], tool: 'android-device', target: r.to || r.number });
  const done = await ask(true);
  return { line: done.line, isError: done.done === false && !done.ambiguous };
}

/** Register the eight verbs. `ctx`: {server, z, serial, on, text, upa, DEVICE, APPROVAL, note, setNoteKey}. */
export function registerQuickActions({ server, z, serial, on, text, upa, DEVICE, APPROVAL, note, setNoteKey }) {
  const PHONE = ' On the user\'s phone through the phone bridge (give `device`); one line back, read back on the phone where it can be.';
  const verb = (name, description, inputSchema, toParams) => server.registerTool(`device_${name}`, { description: description + PHONE, inputSchema: { ...inputSchema, device: DEVICE } }, serial(async (a) => {
    const d = await on(a);
    setNoteKey(d.key);
    const params = toParams(a);
    for (const k of Object.keys(params)) if (params[k] === undefined) delete params[k];
    const r = await quickAction(d, name, params, { approvalId: a.approval_id, upa });
    const t = text(`${r.line}${note()}`, 900);
    return r.isError ? { ...t, isError: true } : t;
  }));
  const DAY = z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
  const CONTACT = z.string().max(80).optional().describe('A contact name on the phone (looked up in its contacts; several matches list the candidates)');
  const NUMBER = z.string().max(20).optional().describe('A phone number instead of a contact');

  verb('alarm', 'Set an alarm (the Clock app, no UI: "alarm set for 06:30 \'walk\'"), or op list (the next alarm) / dismiss (by time or label).',
    { time: z.string().max(5).optional().describe('24-hour HH:MM, the phone\'s time'), label: z.string().max(80).optional(), days: z.array(DAY).max(7).optional().describe('repeat on these days'), op: z.enum(['set', 'list', 'dismiss']).optional() },
    (a) => ({ op: a.op ?? 'set', time: a.time, label: a.label, days: a.days }));
  verb('timer', 'Start a timer (the Clock app, no UI).',
    { seconds: z.number().int().min(1).max(86400).optional(), duration: z.string().max(40).optional().describe('"5m", "1h30m", "90s", "10 minutes"'), label: z.string().max(80).optional() },
    (a) => ({ seconds: a.seconds, duration: a.duration, label: a.label }));
  verb('reminder', 'A reminder: a calendar event with an alert, inserted into the phone\'s calendar (the result says whether through the calendar provider or the Calendar app\'s editor).',
    { text: z.string().min(1).max(200), when: z.string().max(40).describe('the phone\'s local time: "2026-11-09 09:00", "HH:MM", "tomorrow 09:00", "in 20 minutes"'), minutes: z.number().int().min(0).max(40320).optional().describe('alert this many minutes before (default 0)') },
    (a) => ({ text: a.text, when: a.when, minutes: a.minutes }));
  verb('call', 'Call a contact or a number. Needs `approval_id` from an APPROVED request_approval({action: "android-device.call", target: <the contact\'s name as the result names it, or the number>}); without it nothing is dialled and the result says exactly how to ask.',
    { contact: CONTACT, number: NUMBER, approval_id: APPROVAL },
    (a) => ({ contact: a.contact, number: a.number }));
  verb('message', 'Send an SMS or a WhatsApp message (prefilled by an intent, then the Send tap; read back in the conversation). Needs `approval_id` from an APPROVED request_approval({action: "android-device.send", target: <the recipient as the result names it>}); without it nothing is sent.',
    { contact: CONTACT, number: NUMBER, text: z.string().min(1).max(1000), app: z.enum(['sms', 'whatsapp']).optional().describe('default sms'), approval_id: APPROVAL },
    (a) => ({ contact: a.contact, number: a.number, text: a.text, app: a.app }));
  verb('navigate', 'Start Google Maps navigation to a place (transit: directions).',
    { destination: z.string().min(1).max(200), mode: z.enum(['drive', 'walk', 'bike', 'two_wheeler', 'transit']).optional() },
    (a) => ({ destination: a.destination, mode: a.mode }));
  verb('play', 'Play music by search (YouTube Music or Spotify; default: the one installed).',
    { query: z.string().min(1).max(200), app: z.enum(['youtube_music', 'spotify']).optional() },
    (a) => ({ query: a.query, app: a.app }));
  verb('toggle', 'Switch flashlight (on/off), dnd (on/off/alarms/none), volume (media, 0-100 %, up/down/mute) or brightness (0-100 %, auto). A setting the phone\'s work policy holds is said plainly.',
    { what: z.enum(['flashlight', 'dnd', 'volume', 'brightness']), value: z.union([z.string().max(10), z.number()]) },
    (a) => ({ what: a.what, value: String(a.value) }));
}
