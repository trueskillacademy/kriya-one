// An app's window in the person's hands: pulling its edges and corners with a mouse, a pen or a finger, and the same with the
// arrow keys on its corner. What a pull means is winrect.js; universe.js puts the window there and keeps it.

const EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'sw', 'se'];
const STEP = 20;
const FINE = 4;

/**
 * One pull. o: { cursor, start(): it moved for the first time, to(dx, dy): at most once a picture, end(done): false when it was
 * called off (Escape, or the pointer was lost) }.
 */
export function pull(e, handle, o) {
  if (e.button || !e.isPrimary) return;
  const from = { x: e.clientX, y: e.clientY };
  const far = e.pointerType === 'mouse' ? 3 : 7;
  let on = false;
  let shield = null;
  let before = null;
  let next = 0;
  let by = [0, 0];
  handle.setPointerCapture?.(e.pointerId);
  // From the first moment: an app's sandboxed frame takes the pointer from a page that has captured it (Chrome).
  const root = document.documentElement;
  root.classList.add('pulling');
  const draw = () => ((next = 0), o.to(...by));
  const move = (m) => {
    if (m.pointerId !== e.pointerId) return;
    if (!m.buttons) return end(true); // let go where this page did not hear it
    by = [m.clientX - from.x, m.clientY - from.y];
    if (!on) {
      if (Math.hypot(...by) < far) return;
      on = true;
      shield = Object.assign(document.createElement('div'), { className: 'pull-shield' });
      shield.style.cursor = o.cursor;
      document.body.append(shield);
      // Escape has to be heard here: a key in an app's frame stays there. Afterwards the keyboard is back where it was.
      before = document.activeElement;
      shield.tabIndex = -1;
      shield.focus({ preventScroll: true });
      o.start?.();
    }
    next ||= requestAnimationFrame(draw);
  };
  const up = (u) => u.pointerId === e.pointerId && ((by = on ? [u.clientX - from.x, u.clientY - from.y] : by), end(true));
  const lost = (u) => u.pointerId === e.pointerId && end(false);
  const key = (k) => {
    if (k.key !== 'Escape' || !on) return;
    k.preventDefault();
    k.stopPropagation();
    end(false);
  };
  const heard = [['pointermove', move], ['pointerup', up], ['pointercancel', lost]];
  function end(done) {
    for (const [t, f] of heard) removeEventListener(t, f);
    removeEventListener('keydown', key, true);
    handle.removeEventListener('lostpointercapture', lost);
    if (handle.hasPointerCapture?.(e.pointerId)) handle.releasePointerCapture(e.pointerId);
    cancelAnimationFrame(next);
    root.classList.remove('pulling');
    if (!on) return;
    on = false;
    shield.remove();
    if (done) o.to(...by);
    if (before?.isConnected && before !== document.body) before.focus({ preventScroll: true });
    o.end(done);
  }
  for (const [t, f] of heard) addEventListener(t, f);
  addEventListener('keydown', key, true);
  handle.addEventListener('lostpointercapture', lost);
}

/**
 * The grips of one window, outside its edge so that they lie on no button and no scroll bar. o: { name(), hold(how) → the pull's
 * start/to/end, by(dw, dh): the keys, own(): back to the app's own size }.
 */
export function addGrips(el, o) {
  for (const how of EDGES) {
    const g = document.createElement(how === 'se' ? 'button' : 'div');
    g.className = `rs rs-${how}`;
    g.dataset.rs = how;
    if (how === 'se') {
      g.type = 'button';
      g.title = 'Drag to change the size';
      g.setAttribute('aria-label', `Size of ${o.name()}`);
      g.setAttribute('aria-description', 'Arrow keys change the size, with Shift in small steps. Home: the app’s own size.');
      g.onkeydown = (e) => {
        const n = e.shiftKey ? FINE : STEP;
        const d = { ArrowRight: [n, 0], ArrowLeft: [-n, 0], ArrowDown: [0, n], ArrowUp: [0, -n] }[e.key];
        if (e.ctrlKey || e.altKey || e.metaKey || (!d && e.key !== 'Home')) return;
        e.preventDefault();
        if (d) o.by(...d);
        else o.own();
      };
    } else g.setAttribute('aria-hidden', 'true');
    g.addEventListener('pointerdown', (e) => {
      e.preventDefault(); // the keyboard stays where it is
      pull(e, g, { cursor: getComputedStyle(g).cursor, ...o.hold(how) });
    });
    el.append(g);
  }
}
