// Play again: a message with a spoken part (its SAY line, or a progress note, which is read as its gist) has a
// speaker button that says it again in the same voice. It goes through the speech queue like any line (after the one
// playing, never over it; after a take); while it waits or plays the button is pressed and a second press takes back
// just that line (stopLine), not what is queued behind it. Classic's chat (web/app/chat.js) and Kriya's window in the
// OS view (web/universe/kriya/window.js) have the same one.
import { gist, h } from '/ui/app/dom.js';
import { icon } from '/ui/icons.js';
import { speak, stopLine } from '/ui/voice.js';

export const spokenPart = (m) => (m.role !== 'assistant' ? '' : (m.meta?.say ?? (m.meta?.progress ? gist(m.text) : '')).trim());
let replaying = null; // the message id whose spoken part is queued or playing
const replayTag = (id) => `replay:${id}`;

/** The button of message m, for one that has a spokenPart(m). */
export function replayButton(m) {
  const b = h('button', { type: 'button', class: 'replay', 'data-for': m.id, 'aria-label': 'Play again', onclick: (e) => (e.stopPropagation(), void toggleReplay(m)) });
  paintReplayButton(b);
  return b;
}
function paintReplayButton(b) {
  const on = b.dataset.for === replaying;
  if (b.getAttribute('aria-pressed') === String(on)) return;
  b.setAttribute('aria-pressed', String(on));
  b.title = on ? 'Stop' : 'Play again';
  b.replaceChildren(icon(on ? 'circle-stop' : 'volume-2'));
}
const paintReplay = () => document.querySelectorAll('button.replay').forEach(paintReplayButton);

async function toggleReplay(m) {
  if (replaying === m.id) return void stopLine(replayTag(m.id)); // the line's promise resets the button
  if (replaying) stopLine(replayTag(replaying));
  const id = (replaying = m.id);
  paintReplay();
  try {
    await speak(spokenPart(m), undefined, replayTag(id));
  } finally {
    if (replaying === id) replaying = null;
    paintReplay();
  }
}
