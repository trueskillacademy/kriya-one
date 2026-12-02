// The panel's chat list stays bounded (item 105, docs/HEALTH.md in kriya-desktop). load() fetches the newest 400
// messages, but the live stream (upsertMessage) only ever appended: a panel left open on Kriya Desktop for days kept
// every message in S.chat and its node tree in the DOM (app.js's chatNodes), in every agent's panel at once. Past
// CHAT_MAX the oldest go, back to CHAT_KEEP (renderChat then drops their nodes). While the user reads back up the list
// (scrolled up, on screen) it waits, unless the list is far over.

export const CHAT_KEEP = 400;
export const CHAT_MAX = 500;

/** Trim `list` in place to the newest `keep` once it passes `max`. Returns how many were dropped. */
export function capChat(list, { keep = CHAT_KEEP, max = CHAT_MAX, reading = false } = {}) {
  if (list.length <= max) return 0;
  if (reading && list.length <= max * 4) return 0;
  const n = list.length - keep;
  list.splice(0, n);
  return n;
}
