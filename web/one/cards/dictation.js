// NAT-DICTATE1: Settings → Voice → Dictation in any app. In the Kriya One app (window.kriyaDesktop.dictation,
// desktop/dictation.mjs) a keyboard shortcut works in every app: speak, press it again, and the words are pasted where
// the cursor is. Off by default. The setting is this computer's (the app's own dictation.json), not the server's.
import { toggle } from '../../kit/kit.js';
import { hotkeyFromEvent, hotkeyLabel } from '../../dictationkeys.js';
import { busy, h, msg, say } from '../ui.js';

/** The app's bridge, or null in a browser. (bridge: tests and screenshots pass a fake.) */
const appBridge = () => (typeof window.kriyaDesktop?.dictation?.get === 'function' ? window.kriyaDesktop.dictation : null);

export function dictationCard({ bridge = appBridge() } = {}) {
  const $card = h('section', { class: 'card', id: 'dictation-card', 'data-dictation': '' });
  const head = [
    h('h2', {}, 'Dictation in any app'),
    h('p', { class: 'small' }, 'Press a shortcut anywhere on this computer, speak, and press it again (or just stop talking, if you turn that on below): what you said is typed where your cursor is, in any app. It hears you with the speech-to-text chosen under Voice; nothing goes to the assistant.'),
  ];
  if (!bridge) {
    $card.append(...head, h('p', { class: 'muted small', 'data-dictation-off': '' }, 'Dictation needs the Kriya One app on a Mac, Windows or Linux computer: open Kriya there and turn it on in this same place.'));
    return $card;
  }
  const $m = msg();
  let st = null;
  let recording = false;
  const platform = () => st?.platform ?? window.kriyaDesktop?.platform ?? 'linux';
  const label = (a) => hotkeyLabel(a, platform());
  const save = async (patch, note) => {
    const r = await bridge.set(patch);
    st = r;
    if (r?.ok === false) {
      say($m, r.error || 'Not saved.', 'err');
      draw();
      throw new Error(r.error || 'not saved');
    }
    say($m, note(r), 'ok');
    draw();
  };
  const $key = h('kbd', { class: 'dict-key', 'data-dictation-hotkey': '' });
  const $change = h('button', { type: 'button', name: 'dictation-change' }, 'Change…');
  const $reset = h('button', { type: 'button', name: 'dictation-reset', class: 'link' }, 'Use the default');
  const $status = h('p', { class: 'small', 'data-dictation-status': '' });
  const $access = h('div', { 'data-dictation-access': '' });
  const $sw = toggle({
    label: 'Turn on dictation',
    checked: false,
    name: 'dictation-enabled',
    onChange: (on) => save({ enabled: on }, (r) => (on ? `On: press ${label(r.hotkey)} in any app to start, and again to paste.` : 'Off.')),
  });
  // 0.5.7: stop by itself after a pause (NAT-HANDSFREE1's detector; the pause is Voice → "Silence before sending").
  // Pressing the shortcut again always works too.
  const $silence = toggle({
    label: 'Stop when I stop talking',
    checked: false,
    name: 'dictation-stop-on-silence',
    onChange: (on) => save({ stopOnSilence: on }, () => (on ? 'It stops by itself when you pause (or press the shortcut again).' : 'Press the shortcut again to finish.')),
  });
  const onKey = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') return stopRecording();
    const accel = hotkeyFromEvent(e, platform());
    if (!accel) return;
    stopRecording();
    busy($change, () => save({ hotkey: accel }, (r) => `Shortcut: ${label(r.hotkey)}.`).catch(() => {}));
  };
  function stopRecording() {
    recording = false;
    removeEventListener('keydown', onKey, true);
    draw();
  }
  $change.addEventListener('click', () => {
    if (recording) return stopRecording();
    recording = true;
    addEventListener('keydown', onKey, true);
    draw();
  });
  $reset.addEventListener('click', () => busy($reset, () => save({ hotkey: st.defaultHotkey }, (r) => `Shortcut: ${label(r.hotkey)}.`).catch(() => {})));
  function draw() {
    if (!st) return;
    $sw.checked = !!st.enabled;
    $silence.checked = !!st.stopOnSilence;
    $key.textContent = recording ? 'Press the new shortcut…' : label(st.hotkey);
    $change.textContent = recording ? 'Cancel' : 'Change…';
    $reset.hidden = st.hotkey === st.defaultHotkey;
    const keys = platform() === 'darwin' ? '⌘V' : 'Ctrl+V';
    $status.textContent = !st.enabled
      ? 'Off.'
      : !st.registered
        ? st.error || 'The shortcut could not be set: choose another.'
        : st.paste === 'auto'
          ? `On. Press ${label(st.hotkey)} in any app, speak, ${st.stopOnSilence ? 'then pause (or press it again)' : 'press it again'}: the text is pasted there. Esc cancels.`
          : st.paste === 'needs-accessibility'
            ? `On. The text is copied for you to paste with ${keys} until Kriya One is allowed in Accessibility (below).`
            : `On. This desktop doesn’t let apps type for you: the text is copied and you press ${keys}.`;
    $status.dataset.state = st.enabled && !st.registered ? 'err' : st.enabled ? 'ok' : 'off';
    $access.replaceChildren();
    if (st.platform === 'darwin' && st.accessibility !== 'granted') {
      $access.append(
        h('p', { class: 'small' }, 'To paste for you, macOS needs Kriya One under System Settings → Privacy & Security → Accessibility. Turn it on there, then come back.'),
        h('button', { type: 'button', name: 'dictation-accessibility', onclick: () => bridge.openAccessibility() }, 'Open Accessibility settings'),
      );
    }
  }
  $card.append(
    ...head,
    $sw,
    h('div', { class: 'row', style: 'align-items:center;gap:8px;margin-top:10px' }, h('span', { class: 'small' }, 'Shortcut'), $key, $change, $reset),
    h('p', { class: 'muted small' }, 'Not F8 or Tab: those are the clicker’s talk keys.'),
    $silence,
    $status,
    $access,
    $m,
  );
  bridge
    .get()
    .then((r) => {
      st = r;
      draw();
    })
    .catch((e) => say($m, e.message, 'err'));
  return $card;
}
