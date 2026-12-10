import { z } from 'zod';
import type { Caller } from './verbs.ts';

// Item 81 (app): Google-Assistant-style tasks the Kriya app runs on the phone with Android intents, while the user
// talks to the agent from the app (docs/PHONE-ACTIONS.md). The agent calls phone_action({device, action, params});
// the voice session (voicesession.ts) sends {type: "action"} to the app and hands back its first answer. Calls and
// messages wait for a confirm on the phone: a tap on its sheet, or a spoken "yes" in the session (classifyReply).
//
// The {action, params} shape is the one part A (the USB bridge, ACTION-SCHEMA.json) uses; this file is its zod twin.

const HHMM = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'time is HH:MM, 24-hour (e.g. 06:30)');
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const LOCAL_DT = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/, 'at is a local date-time, YYYY-MM-DDTHH:MM (no zone)');
const who = {
  contact: z.string().min(1).max(120).optional().describe('A name to look up in the phone\'s contacts'),
  number: z.string().regex(/^\+?[\d\s().-]{3,25}$/, 'number is a phone number').optional().describe('A phone number, when known'),
};
const needWho = (p: { contact?: string; number?: string }) => !!(p.contact || p.number);
const whoMsg = { message: 'give contact (a name) or number' };

export const ACTION_PARAMS = {
  alarm: z.object({ time: HHMM, label: z.string().max(80).optional(), days: z.array(z.enum(DAYS)).max(7).optional() }).strict(),
  timer: z.object({ seconds: z.number().int().min(1).max(86_400), label: z.string().max(80).optional() }).strict(),
  reminder: z
    .object({ title: z.string().min(1).max(200), at: LOCAL_DT, minutes_before: z.number().int().min(0).max(10_080).optional(), notes: z.string().max(1000).optional() })
    .strict(),
  call: z.object(who).strict().refine(needWho, whoMsg),
  sms: z.object({ ...who, text: z.string().min(1).max(1000) }).strict().refine(needWho, whoMsg),
  whatsapp: z.object({ ...who, text: z.string().min(1).max(1000) }).strict().refine(needWho, whoMsg),
  navigate: z.object({ destination: z.string().min(1).max(300), mode: z.enum(['driving', 'walking', 'bicycling', 'transit']).optional() }).strict(),
  play_music: z.object({ query: z.string().min(1).max(200), artist: z.string().max(120).optional(), album: z.string().max(120).optional() }).strict(),
  open_app: z.object({ app: z.string().min(1).max(120).describe('The app\'s name as shown on the phone, or its package') }).strict(),
  flashlight: z.object({ on: z.boolean() }).strict(),
  dnd: z.object({ on: z.boolean() }).strict(),
  volume: z
    .object({ stream: z.enum(['music', 'ring', 'alarm', 'notification', 'call']).optional(), level: z.number().int().min(0).max(100).optional(), change: z.enum(['up', 'down', 'mute', 'unmute']).optional() })
    .strict()
    .refine((p) => (p.level === undefined) !== (p.change === undefined), { message: 'give level (0-100) or change (up, down, mute, unmute), not both' }),
} as const;

export type ActionName = keyof typeof ACTION_PARAMS;
export const ACTION_NAMES = Object.keys(ACTION_PARAMS) as ActionName[];
/** Wait for the user's confirm on the phone (its sheet or a spoken "yes"): they reach other people. */
export const CONFIRMED: ReadonlySet<ActionName> = new Set(['call', 'sms', 'whatsapp']);

/** Part A's other names (message, play, toggle), mapped by normalizeAction. */
export const PART_A_NAMES = ['message', 'play', 'toggle'] as const;

export type PhoneAction = { action: ActionName; params: Record<string, unknown>; confirm: boolean };

// ---- part A's vocabulary (the USB bridge, ACTION-SCHEMA.json): accepted too, so one {action, params} runs on both ----

const MODES: Record<string, string> = { drive: 'driving', walk: 'walking', bike: 'bicycling', two_wheeler: 'driving', transit: 'transit' };
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** "10m", "1h30m", "90s", "10 minutes" → seconds (null: not a duration). */
export function durationSeconds(d: string): number | null {
  const t = d.trim().toLowerCase();
  if (/^\d+$/.test(t)) return Number(t);
  const re = /(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/g;
  let total = 0;
  let seen = '';
  for (const m of t.matchAll(re)) {
    total += Number(m[1]) * (m[2]!.startsWith('h') ? 3600 : m[2]!.startsWith('m') ? 60 : 1);
    seen += m[0];
  }
  return seen && t.replace(/\s|and|,/g, '') === seen.replace(/\s/g, '') ? total : null;
}

/**
 * Part A's names and params (message, play, toggle; reminder {text, when, minutes}; timer {duration}; navigate's
 * drive/walk/bike) as this file's. Relative times ("tomorrow 10:00") need the phone's clock: refused, with the reason.
 */
export function normalizeAction(action: string, params: unknown): { action: string; params: unknown } {
  if (!isObj(params)) return { action, params };
  const p = { ...params };
  switch (action) {
    case 'message': {
      const { app, ...rest } = p;
      return { action: app === 'whatsapp' ? 'whatsapp' : 'sms', params: rest };
    }
    case 'play': {
      const { app: _app, ...rest } = p;
      return { action: 'play_music', params: rest };
    }
    case 'toggle': {
      const { what, value, stream } = p;
      if (what === 'flashlight' || what === 'dnd') return { action: what, params: { on: value === 'on' || value === true } };
      if (what === 'volume') {
        const level = typeof value === 'number' ? value : /^\d+$/.test(String(value)) ? Number(value) : undefined;
        return { action: 'volume', params: { ...(stream ? { stream } : {}), ...(level !== undefined ? { level } : { change: value }) } };
      }
      return { action: `toggle ${String(what)}`, params: {} }; // brightness: not in the app
    }
    case 'reminder':
      if ('text' in p || 'when' in p) {
        const when = String(p.when ?? '').trim().replace(' ', 'T');
        return { action, params: { title: p.text, at: when, ...(p.minutes !== undefined ? { minutes_before: p.minutes } : {}) } };
      }
      return { action, params: p };
    case 'timer':
      if (typeof p.duration === 'string' && p.seconds === undefined) {
        const { duration, ...rest } = p;
        return { action, params: { ...rest, seconds: durationSeconds(duration) ?? duration } };
      }
      return { action, params: p };
    case 'navigate':
      return { action, params: typeof p.mode === 'string' && MODES[p.mode] ? { ...p, mode: MODES[p.mode] } : p };
    case 'alarm':
      // Part A's op: only "set" is something the app does.
      if (p.op === undefined || p.op === 'set') {
        const { op: _op, ...rest } = p;
        return { action, params: rest };
      }
      return { action: `alarm ${String(p.op)}`, params: {} };
  }
  return { action, params: p };
}

/** Validate an {action, params} pair: the action with its params as the app gets them, or the reason it's refused. */
export function parseAction(rawAction: unknown, rawParams: unknown): { ok: true; value: PhoneAction } | { ok: false; error: string } {
  const { action, params } = typeof rawAction === 'string' ? normalizeAction(rawAction, rawParams) : { action: rawAction, params: rawParams };
  if (typeof action === 'string' && /^(alarm|toggle) /.test(action)) return { ok: false, error: `${action} isn't something the app does (alarm: set only; toggle: flashlight, dnd, volume)` };
  if (typeof action !== 'string' || !(action in ACTION_PARAMS)) return { ok: false, error: `action is one of ${ACTION_NAMES.join(', ')}` };
  const name = action as ActionName;
  const r = ACTION_PARAMS[name].safeParse(params ?? {});
  if (!r.success) return { ok: false, error: `${name}: ${r.error.issues.map((i) => `${i.path.join('.') || 'params'}: ${i.message}`).join('; ')}` };
  return { ok: true, value: { action: name, params: r.data as Record<string, unknown>, confirm: CONFIRMED.has(name) } };
}

// ---- the user's spoken answer to a confirm sheet or a choice list ----

export type Reply = { kind: 'confirm' } | { kind: 'cancel' } | { kind: 'choose'; index: number } | { kind: 'other' };

const YES = /^(yes|yeah|yea|yep|yup|ya|sure|ok|okay|confirm|confirmed|correct|right|go ahead|do it|go|please|please do|send|send it|call|call (him|her|them|it)|that'?s right|affirmative)$/;
const NO = /^(no|nope|nah|cancel|cancel it|stop|don'?t|do not|never ?mind|forget it|not now|wait|abort)$/;
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];
const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six'];

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * What a transcript says to a pending confirm (choices empty) or choice list: confirm, cancel, a choice (0-based) or
 * something else (then it goes to the agent as usual). Short answers only: "yes, and also…" is for the agent.
 */
export function classifyReply(text: string, choices: string[] = []): Reply {
  let t = norm(text).replace(/^(um+|uh+|oh|ah|hey kriya|kriya)\s+/, '');
  t = t.replace(/\s+(please|thanks|thank you)$/, '').trim();
  if (!t || t.split(' ').length > 6) return { kind: 'other' };
  const lead = t.replace(/^(yes|yeah|yep|ok|okay)\s+/, '');
  if (choices.length) {
    // "the second one", "number two", "2", or (part of) a choice's label.
    const m = lead.match(/^(?:the |number |option )?(\w+)(?: one)?$/);
    if (m) {
      const w = m[1]!;
      const i = /^\d+$/.test(w) ? Number(w) - 1 : Math.max(ORDINALS.indexOf(w), NUMBERS.indexOf(w));
      if (i >= 0 && i < choices.length) return { kind: 'choose', index: i };
      if (w === 'last') return { kind: 'choose', index: choices.length - 1 };
    }
    const labels = choices.map(norm);
    const exact = labels.indexOf(lead);
    if (exact >= 0) return { kind: 'choose', index: exact };
    const hits = labels.map((l, i) => [l, i] as const).filter(([l]) => lead.length >= 3 && (l.includes(lead) || lead.split(' ').every((w) => l.split(' ').includes(w))));
    if (hits.length === 1) return { kind: 'choose', index: hits[0]![1] };
    // Words that tell them apart ("mobile", "work").
    const words = lead.split(' ').filter((w) => w.length >= 3);
    const by = labels.map((l, i) => [i, words.filter((w) => l.split(' ').includes(w)).length] as const).filter(([, n]) => n > 0);
    if (by.length === 1) return { kind: 'choose', index: by[0]![0] };
    if (NO.test(t)) return { kind: 'cancel' };
    return { kind: 'other' };
  }
  if (YES.test(t) || /^(yes|yeah|yep|ok|okay) (go ahead|do it|please|send it|call|confirm)$/.test(t)) return { kind: 'confirm' };
  if (NO.test(t) || /^no\b/.test(t)) return { kind: 'cancel' };
  return { kind: 'other' };
}

// ---- the verb ----

export type ActionResult = {
  ok: boolean;
  status: 'done' | 'confirm' | 'choose' | 'permission' | 'cancelled' | 'failed' | 'unsupported';
  say?: string;
  message?: string;
  choices?: string[];
  code?: string;
};

export const NO_APP_ERROR =
  'No Kriya Android companion app is connected to this agent. phone_action requires the Kriya Android companion app connected on the user\'s phone — talking by voice in the browser control panel does NOT connect a phone app. ' +
  'Fall back to a Kriya automation/reminder if appropriate, or ask the user to pair the Android app in Settings → Devices → Phones.';

/** Set by voicesession.ts: the app session to send an action to (`device` an id or name), or why there is none. */
let target: (device: string | undefined) => { ok: true; send: (a: PhoneAction) => Promise<ActionResult>; device: string } | { ok: false; code: string; error: string } = () => ({
  ok: false,
  code: 'no_app',
  error: NO_APP_ERROR,
});
export function setActionTarget(fn: typeof target) {
  target = fn;
}

const NEXT: Record<string, string> = {
  done: 'Done on the phone. Make your SAY line exactly the `say` text (or a shorter version of it); don\'t add more.',
  confirm: 'The phone shows a confirm sheet. End your turn now with the `say` text as your SAY line; the user taps Confirm or says "yes", and the app does it and says so. Don\'t call phone_action again for it.',
  choose: 'The phone shows a choice list. End your turn now with the `say` text as your SAY line; the user taps one or says which, then confirms.',
  permission: 'The phone asks the user for a permission first, then does it. End your turn with the `say` text as your SAY line.',
  cancelled: 'The user cancelled it on the phone.',
  failed: 'It didn\'t work on the phone: tell the user briefly, with the message.',
  unsupported: 'This app version can\'t do that action: tell the user, or offer another way.',
};

export const PHONE_ACTION_VERBS = {
  phone_action: {
    description:
      'Do a phone task on the user\'s phone through the Kriya Android companion app: set an alarm or timer, add a reminder (calendar event with an alert), call or text someone (SMS or WhatsApp; the phone looks the name up in its contacts), navigate somewhere, play music, open an app, flashlight, do not disturb, volume. ' +
      'Requires the Kriya Android companion app connected on the user\'s phone (paired in Settings → Devices → Phones) — talking by voice in the browser control panel does NOT connect a phone app (if no Android app is connected, fall back to a Kriya automation/reminder or ask the user to pair the Android app in Settings → Devices → Phones). ' +
      'Calls and messages wait for the user to confirm on the phone (tap or spoken "yes"); the rest happen at once. ' +
      'params by action: alarm {time "HH:MM" 24h, label?, days?[mon..sun]}; timer {seconds, label?}; reminder {title, at "YYYY-MM-DDTHH:MM" local, minutes_before?, notes?}; call {contact | number}; sms / whatsapp {contact | number, text}; ' +
      'navigate {destination, mode? driving|walking|bicycling|transit}; play_music {query, artist?, album?}; open_app {app}; flashlight {on}; dnd {on}; volume {stream? music|ring|alarm|notification|call, level 0-100 | change up|down|mute|unmute}. ' +
      'Part A\'s names (message {app sms|whatsapp}, play, toggle {what, value}) work too. The result has `say` (what to tell the user) and `next` (what to do now).',
    input: {
      device: z.string().max(64).optional().describe('The phone\'s device id or name; default the device the user is talking from'),
      action: z.enum([...ACTION_NAMES, ...PART_A_NAMES] as unknown as [string, ...string[]]),
      params: z.record(z.string(), z.unknown()).default({}),
    },
    roles: ['master'] as Caller['role'][],
    run: async (a: { device?: string; action: string; params: Record<string, unknown> }) => {
      const parsed = parseAction(a.action, a.params);
      if (!parsed.ok) return { ok: false, code: 'bad_params', error: parsed.error };
      const t = target(a.device);
      if (!t.ok) return { ok: false, code: t.code, error: t.error };
      const r = await t.send(parsed.value);
      return { ...r, device: t.device, next: NEXT[r.status] ?? '' };
    },
  },
};
