// The phone without a page around it: in the OS view its window is only a thin edge (`"frame": "thin"` in manifest.json,
// web/universe/thinwin.js), so the picture fills this page. The buttons are in the window's own strip: this page says what it
// has to offer and is told what was pressed. Messages count only from the parent window, which asks for it
// ({upa: 'window-frame', thin}); in Classic and on a phone's screen nobody does, and the page is as it always was.

const NEAR = 28; // px from the edge: the pointer is on its way to the strip
const line = (d) => `<svg viewBox="0 0 24 24">${d}</svg>`;
/** What stands over the words on the phone's screen. */
export const SIGNS = {
  phone: line('<rect x="6.5" y="2" width="11" height="20" rx="2.5"/><path d="M11 18.5h2"/>'),
  lock: line('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
  lost: line('<path d="m2 2 20 20M8.5 16.5a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 5.2-2.7M2 8.8a15 15 0 0 1 4.2-2.6M10.7 5A15 15 0 0 1 22 8.8M16.8 11.2a10 10 0 0 1 2.2 1.7M12 20h.01"/>'),
  power: line('<path d="M12 3v9M6.3 7a8 8 0 1 0 11.4 0"/>'),
  share: line('<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 14V8M9 10.5 12 7.500l3 3"/>'),
};

/** o: { report() → {shape?, controls, items, who}, press(id, value), changed(on) } → { on, tell(), near() } */
export function initWindow(o) {
  const parent = window.parent !== window ? window.parent : null;
  const root = document.documentElement;
  const send = (m) => parent?.postMessage({ upa: 'window', ...m }, '*');
  let on = false;
  let told = '';
  let last = 0;
  function tell() {
    if (!on) return;
    const m = o.report();
    const key = JSON.stringify(m);
    if (key !== told) (told = key), send(m);
  }
  function set(to) {
    if (to) told = ''; // asked again: the window may be a new one
    if (to !== on) (on = to), root.toggleAttribute('data-thin', on), o.changed(on);
    tell();
  }
  const near = (how = true) => {
    if (!on || (how === true && performance.now() - last < 400)) return;
    last = performance.now();
    send({ near: how });
  };
  addEventListener('message', (e) => {
    if (!parent || e.source !== parent || !e.data) return;
    if (e.data.upa === 'window-frame') set(e.data.thin === true);
    else if (e.data.upa === 'window-press' && on && typeof e.data.id === 'string') o.press(e.data.id, e.data.value), tell();
  });
  addEventListener('pointermove', (e) => on && Math.min(e.clientX, e.clientY, innerWidth - e.clientX, innerHeight - e.clientY) < NEAR && near(), { passive: true });
  // F6 goes to the strip, also while the keys go to the phone: otherwise the keyboard could not get out.
  addEventListener('keydown', (e) => {
    if (!on || e.key !== 'F6' || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    near('keys');
  }, true);
  if (root.hasAttribute('data-thin')) (on = true), o.changed(true); // from its address, before anything is drawn
  return { get on() { return on; }, tell, near };
}
