// The cues after a send (web/turncues.js) in Classic: sent(), which every request to the assistant goes through, and the bell
// button that turns all beeps on or off.
import { cueSettings } from '/ui/cue.js';
import { icon } from '/ui/icons.js';
import { cued, setBeeps as beeps, turnStarted, wireTurnCues } from '/ui/turncues.js';
import { onTake } from '/ui/voice.js';
import { toast } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';
import { activityBeat } from '/ui/app/timers.js';

export { landed, sendPending, turnStarted } from '/ui/turncues.js';
export let lastSent = 0; // when this tab last sent something (the conversation window for unclassified messages)

/** Wrap a request that hands the assistant something to do (voice: it was said): thinking at its turn. */
export function sent(p, voice = false) {
  lastSent = S.askedAt = Date.now();
  // It went into the turn that runs: no other one starts for it.
  return cued(p, voice).then((r) => (r?.joined && turnStarted(), r));
}

// The bell: all the beeps on or off (the details are in the voice settings menu).
const $cueBtn = document.getElementById('btn-cue');
function renderCueBtn() {
  const on = cueSettings.on;
  $cueBtn.classList.toggle('off', !on);
  $cueBtn.replaceChildren(icon(on ? 'bell' : 'bell-off'));
  $cueBtn.setAttribute('aria-pressed', String(on));
  $cueBtn.title = on ? 'Beeps on: a beep when a take starts, a soft double beep when the assistant starts on what you said' : 'Beeps off';
}
export function setBeeps(on) {
  beeps(on);
  renderCueBtn();
}
$cueBtn.onclick = () => setBeeps(!cueSettings.on);
renderCueBtn();

/** Boot (app.js). */
export function wireCues() {
  // Speaking to the assistant (a hands-free take too) is activity for the break reminders.
  onTake((what) => (what === 'start' || what === 'text') && activityBeat.poke());
  wireTurnCues({ toast });
}
