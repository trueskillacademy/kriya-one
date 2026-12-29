// Settings → Voice → Keep screen awake (WAKELOCK2), in Express and Advanced: the same choice as in Classic's Voice settings…
// (web/settings.js), kept in this browser and used at once. Below it what the lock really does now. In the OS view this page
// stands beside the lock (window.kriyaWake, web/app/wake.js); on /setup there is none, only whether this browser can.
import { segmented } from '../../kit/kit.js';
import { keepAwake, onVoicePrefs, setKeepAwake } from '../../voiceprefs.js';
import { AWAKE, AWAKE_HINT, wakeLine } from '../../wakelock.js';
import { h, live, msg } from '../ui.js';

function lineNow() {
  if (window.kriyaWake) return wakeLine(window.kriyaWake.state());
  const can = { supported: !!navigator.wakeLock, secure: window.isSecureContext !== false, mode: keepAwake() };
  return !can.supported || can.mode === 'off' ? wakeLine(can) : { is: 'elsewhere', text: 'It works in Kriya’s chat and in the OS view, not on this page.' };
}

export function awakeCard() {
  const $m = msg();
  // Under the control: say() would put it between the choices, at the one that was pressed.
  const tell = (text, kind) => (($m.textContent = text), ($m.className = `msg ${kind}`));
  const $now = h('p', { class: 'small', 'data-wake': '', 'aria-live': 'polite' });
  const $seg = segmented({
    label: 'Keep screen awake', name: 'keep-awake', value: keepAwake(), options: AWAKE.map(([value, label]) => ({ value, label })),
    onChange: (v) => {
      setKeepAwake(v);
      if (keepAwake() === v) return tell('Saved.', 'ok');
      tell('This browser did not keep the choice. Private windows often do not.', 'err');
      throw new Error('not kept');
    },
  });
  const draw = () => {
    if ($seg.value !== keepAwake()) $seg.value = keepAwake();
    const { is, text } = lineNow();
    $now.dataset.wake = is;
    if ($now.textContent !== text) $now.textContent = text;
  };
  const $card = h('section', { class: 'card awake-card' },
    h('h2', {}, 'Keep screen awake'),
    h('p', { class: 'muted small' }, 'So your phone or computer doesn’t turn its screen off while you use Kriya.'),
    $seg,
    $now,
    h('p', { class: 'muted small' }, AWAKE_HINT),
    $m);
  draw();
  // Told of each change until the card has left the page.
  let seen = false;
  const offs = [];
  const news = () => {
    if ($card.isConnected) seen = true;
    else if (seen) return offs.splice(0).forEach((f) => f());
    draw();
  };
  offs.push(onVoicePrefs(news), window.kriyaWake?.on(news) ?? (() => {}));
  return live($card, draw);
}
