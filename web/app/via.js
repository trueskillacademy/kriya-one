// What pressed a voice button (Talk, the composer's mic, Send while recording): 'mouse' | 'touch' | 'pen' | 'keyboard'
// | 'other'. The shortcut nudge (web/shortcuts.js, KB3) counts the mouse's. A click's own pointerType when it has one,
// else the last pointer pressed; a click with no pointer (detail 0: Enter / Space on the button) and a form sent from
// the keyboard are the keyboard's. A key pressed since forgets the last pointer, so a later Enter isn't the mouse's.
let lastPointer = '';
window.addEventListener('pointerdown', (e) => (lastPointer = e.pointerType || ''), true);
window.addEventListener('keydown', () => (lastPointer = ''), true);

/** A click (or a form's submit event) on a voice button: what pressed it. */
export function viaOf(e) {
  let via;
  if (!e) via = 'other';
  else if (e.type === 'submit') via = e.submitter ? lastPointer || 'keyboard' : 'keyboard';
  else via = e.detail === 0 ? 'keyboard' : e.pointerType || lastPointer || 'other';
  lastPointer = '';
  return via;
}
