// The OS view on a narrow screen: two tabs at the bottom, Kriya and Desktop, with the talk button between them. Both stay
// in place while the other is shown, so each keeps its scroll and its half-typed line. The look is phone.css, which needs
// :root[data-phone]. The conversation, the talk button and the line above the tabs are Kriya's window's (kriya/window.js).
import { glyph, iconHtml } from './icons.js';

const LONG_MS = 480;
/**
 * Two quick taps go to the home screen. `on`: the bars and empty places where they count; `but`: what a finger presses there
 * for itself; `also`: the one button where they count too. Inside an app they are the app's own (zoom, select a word): to
 * count there as well, add '.win-body' to `on` (a frame's page keeps its taps to itself all the same).
 */
const HOME_TAP = { on: '.strip, .home, .win-top, .k-bar, #tabs', but: 'button, a, input, select, textarea, .wg, .d-ico', also: '[data-tab-to="desk"]', ms: 320, px: 30 };
const $ = (id) => document.getElementById(id);

/** page: { tab, keep(tab), changed(), items() for the menu, longPress(target, x, y), show(id), openApps(), home() } */
export function makePhone(desk, page) {
  const root = document.documentElement;
  let tab = page.tab === 'kriya' ? 'kriya' : 'desk';
  let dot = false;

  function draw() {
    root.toggleAttribute('data-phone', desk.phone);
    document.body.dataset.tab = tab;
    for (const b of $('tabs').querySelectorAll('[data-tab-to]')) b.dataset.tabTo === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
    $('t-dot').hidden = !dot;
    $('t-new').textContent = dot ? ', something changed' : '';
    const n = page.openApps().length;
    for (const e of document.querySelectorAll('.n-apps')) if (e.textContent !== `${n}`) e.textContent = n;
    for (const e of document.querySelectorAll('[data-apps]')) e.setAttribute('aria-label', `Open apps: ${n}`), (e.hidden = !n);
  }
  function go(to) {
    if (!desk.phone || to === tab) return;
    tab = to;
    if (to === 'desk') dot = false;
    page.keep(to);
    draw();
    page.changed();
  }
  /** Something changed on the desktop while the person is with Kriya. */
  function mark() {
    if (!desk.phone || tab === 'desk' || dot) return;
    dot = true;
    draw();
  }

  // ---- open apps
  function apps() {
    const box = document.createElement('div');
    box.className = 'p-apps';
    let close = null;
    const fill = () => {
      const list = page.openApps();
      box.replaceChildren(...list.map((a) => {
        const row = document.createElement('div');
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'p-app';
        b.innerHTML = `${iconHtml(a.icon)}<span><b></b><small></small></span>`;
        b.querySelector('b').textContent = a.name;
        b.querySelector('small').textContent = a.file;
        if (a.front) b.setAttribute('aria-current', 'true');
        b.onclick = () => (close(), page.show(a.id));
        const x = document.createElement('button');
        Object.assign(x, { type: 'button', className: 'icon-btn', innerHTML: glyph('x') });
        x.setAttribute('aria-label', `Close ${a.name}`);
        x.onclick = async () => {
          await desk.closeApp(a.id);
          page.openApps().length ? fill() : close();
        };
        row.append(b, x);
        return row;
      }));
    };
    fill();
    close = desk.dialog(box, { title: 'Open apps' });
  }

  // ---- a long press is the right click of a finger
  let press = null;
  const letGo = () => (clearTimeout(press?.t), (press = null));
  $('home').addEventListener('pointerdown', (e) => {
    if (!desk.phone || e.button || !e.isPrimary) return;
    const { clientX: x, clientY: y, target } = e;
    const t = setTimeout(() => {
      press = null;
      navigator.vibrate?.(12);
      // Lifting the finger is not a tap on what lies under it.
      const eat = (c) => (c.stopPropagation(), c.preventDefault());
      addEventListener('click', eat, { capture: true, once: true });
      addEventListener('pointerdown', () => removeEventListener('click', eat, true), { capture: true, once: true });
      page.longPress(target, x, y);
    }, LONG_MS);
    press = { x, y, t };
  });
  addEventListener('pointermove', (e) => press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10 && letGo());
  for (const n of ['pointerup', 'pointercancel']) addEventListener(n, letGo);

  // ---- two quick taps: the home screen. One tap does what it does at once: nothing waits for a second one
  let tap = null; // the finger that is down: { x, y, at }
  let one = null; // the tap before
  const counts = (t) => !!t.closest?.(HOME_TAP.also) || (!!t.closest?.(HOME_TAP.on) && !t.closest(HOME_TAP.but));
  addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return void (tap = one = null); // two fingers
    tap = desk.phone && !e.button && counts(e.target) ? { x: e.clientX, y: e.clientY, at: e.timeStamp } : null;
    if (!tap) one = null;
  }, true);
  addEventListener('pointercancel', () => (tap = one = null), true); // it scrolls
  addEventListener('pointerup', (e) => {
    const t = tap;
    tap = null;
    if (!t || e.timeStamp - t.at > HOME_TAP.ms || Math.hypot(e.clientX - t.x, e.clientY - t.y) > 10) return void (one = null);
    const second = one && t.at - one.at < HOME_TAP.ms && Math.hypot(t.x - one.x, t.y - one.y) < HOME_TAP.px;
    one = second ? null : { x: t.x, y: t.y, at: e.timeStamp };
    if (!second) return;
    // Its click is not one on what lies there now.
    const eat = (c) => (c.stopPropagation(), c.preventDefault());
    const done = () => (removeEventListener('click', eat, true), removeEventListener('pointerdown', done, true));
    addEventListener('click', eat, true);
    addEventListener('pointerdown', done, true);
    setTimeout(done, 400);
    page.home();
    $('home').scrollTo({ top: 0 });
  }, true);

  document.addEventListener('click', (e) => {
    const to = e.target.closest('[data-tab-to]');
    if (to) return go(to.dataset.tabTo);
    if (e.target.closest('[data-apps]')) return apps();
    const more = e.target.closest('[data-more]');
    if (!more) return;
    const r = more.getBoundingClientRect();
    desk.menu(r.right, r.bottom + 4, page.items(more.dataset.more));
  });
  desk.on('phone', () => (draw(), page.changed()));
  draw();

  return {
    go, mark, draw,
    get tab() {
      return tab;
    },
    /** Is the person looking at the desktop and its apps? */
    get onDesk() {
      return !desk.phone || tab === 'desk';
    },
    /** The parts of Kriya's window that a phone has (kriya/window.js). */
    brain(m) {
      m.mountConversation($('conv'), desk);
      m.mountTalk($('talk'), $('ph-strip'), desk);
    },
  };
}
