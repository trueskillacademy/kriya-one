// Only the agent in focus speaks (item 78; docs/voice-focus.md).
//
// A client of this agent (a panel tab `panel:<tab>`, a phone's voice session `voice:<session>`) is in focus while this
// agent is the one on its device's screen. A panel inside the launchpad says so with POST /api/panel/active {shown}
// (the launchpad's hello tells it whether it is the panel on screen); a voice session is in focus until the launchpad
// moves its phone to another agent (handoff `switched`, or a handoff to another agent). A client never heard from
// counts as in focus (a standalone tab, an old client): nothing changes for them.
//
// A reply that would be spoken to clients none of which is in focus is held instead (inbox.ts, unheard.ts): it waits
// in this agent's "unheard" list until a device switches to the agent, and is spoken there.
//
// No imports: inbox.ts uses this, and unheard.ts uses inbox.ts.

const away = new Map<string, number>(); // origin → since when it is out of focus
const MAX = 500;

/** A client came into focus (true) or went out of it (false). */
export function setFocus(origin: string, focused: boolean, at = Date.now()) {
  if (!origin) return;
  if (focused) away.delete(origin);
  else {
    away.delete(origin);
    away.set(origin, at);
    if (away.size > MAX) away.delete(away.keys().next().value!);
  }
}

/** Is this client in focus (or never said otherwise)? */
export const isFocused = (origin: string) => !away.has(origin);

/** Is this client known to be out of focus (switched to another agent)? */
export const isAway = (origin: string) => away.has(origin);

/** Off with UPA_VOICE_FOCUS=off: every agent speaks as before item 78. */
export const focusHoldOn = () => (process.env.UPA_VOICE_FOCUS ?? 'on') !== 'off';

/** For the tests. */
export const resetFocus = () => away.clear();

/** The per-device settings (the launchpad's Voice settings, the app's config) and their defaults. */
export const FOCUS_DEFAULTS = Object.freeze({
  /** "Speak other agents' replies right away": off, so only the agent in focus speaks. */
  speakNow: false,
  /** A soft chime instead of the voice when a reply is held. */
  chime: true,
  /** "<Agent> has a reply for you", said by the agent in focus. */
  cue: true,
});

/** The spoken cue: no content, only who has a reply. */
export function cueLine(agent: string | null | undefined, count = 1): string {
  const name = String(agent ?? '').trim() || 'Another agent';
  return count > 1 ? `${name} has ${count} replies for you` : `${name} has a reply for you`;
}
