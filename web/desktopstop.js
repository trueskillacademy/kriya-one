// Desktop control (Beta): while the assistant uses this computer, a bar over the panel says so and has Stop. The server
// (server/desktopdriver.ts) sends a `desktop` event with every step and one when it ends; Stop kills the running step
// and nothing more runs there until the user writes again.
const HOLD_MS = 25_000; // a missed end event never leaves the bar behind
let el = null;
let hide = null;

function build(stop) {
  const box = document.createElement('div');
  box.id = 'desktop-stop';
  box.className = 'desktop-stop';
  box.setAttribute('role', 'status');
  box.hidden = true;
  const dot = document.createElement('span');
  dot.className = 'desktop-stop-dot';
  dot.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.className = 'desktop-stop-text';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.name = 'desktop-stop';
  btn.textContent = 'Stop';
  btn.setAttribute('aria-label', 'Stop Kriya using this computer');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      await stop();
      show('Stopped. Kriya does nothing more there until you ask.', { button: false, ms: 6000 });
    } catch (e) {
      show(`Could not stop it: ${e.message}`, { button: true });
    } finally {
      btn.disabled = false;
    }
  });
  box.append(dot, text, btn);
  document.body.append(box);
  return { box, text, btn };
}

function show(words, { button, ms = HOLD_MS }) {
  el.text.textContent = words;
  el.btn.hidden = !button;
  el.box.classList.toggle('done', !button);
  el.box.hidden = false;
  clearTimeout(hide);
  hide = setTimeout(() => (el.box.hidden = true), ms);
}

/** The `desktop` event: {driving, op}. stop: asks the server to stop (api). */
export function onDesktopDriving(e, { stop }) {
  if (!e.driving && !el) return;
  el ??= build(stop);
  if (e.driving) return show('Kriya is using the computer', { button: true });
  if (!el.box.classList.contains('done')) el.box.hidden = true;
}
