// Where a message is that the user sent while Kriya works (`meta.sent`, server/sendnow.ts), in few words: Classic's chat
// (web/app/chat.js) and the OS view's conversation (web/universe/kriya/rules.js) show the same. Nothing once it is answered.
import { icon } from './icons.js';

const SENT = {
  soon: ['clock', 'Goes in at the next step', 'Kriya reads it as soon as the step it is on is done'],
  in: ['check', 'Taken in', 'Kriya has read it and works with it now'],
  waits: ['clock', 'Waits until this is done', 'Kriya reads it when the work that runs now is over'],
  stopped: ['x', 'Not read: you pressed Stop', 'Kriya never read it. Send it again if you still want it'],
  out: ['x', 'Taken out', 'Kriya never read it'],
};
export const sentWords = (sent) => SENT[sent]?.[1] ?? '';

/** The line under a message, or null. */
export function sentMark(sent) {
  const s = Object.hasOwn(SENT, sent ?? '') ? SENT[sent] : null;
  if (!s) return null;
  const el = document.createElement('div');
  el.className = 'sent-mark';
  el.dataset.sent = sent;
  el.title = s[2];
  el.append(icon(s[0]), s[1]);
  return el;
}
