// The OS view's desktop: wallpaper, icons, widgets, the right-click menu, Focus. What stands where is desklayout.js, what a
// widget shows widgets.js; both are kept by the server (/api/os/desk/), so the desktop is the same in every browser.
import { installMenuItem, openInstallDialog } from '../appinstall.js';
import { trusted } from '../panelauth.js';
import { denyBody } from '../pendingapprovals.js';
import { keepTheme } from '../themeprefs.js';
import { paintWall, SCENES } from './art.js';
import { boxOf, cellAt, FIRST, gridOf, placeIcons, placeWidgets } from './desklayout.js';
import { glyph, iconHtml } from './icons.js';
import { putItem } from './newapp/desktop.js';
import { offered, shown, WIDGETS } from './widgets.js';

const LOOK_MS = 5000; // how often the widgets are asked for while the desktop is on the screen; behind an app every fourth time
const make = (tag, cls, html = '') => Object.assign(document.createElement(tag), { className: cls, innerHTML: html });

/** page: { classic(): to Classic, kriyaHome(): her small window stands at its first place, more(): the phone's menu, tools(): the
 *  installed tools changed, waiting(n): workers that wait for the person, changed(): the wallpaper, inView(): some of the desktop is seen }; el: { stage, wall, icons, widgets } */
export function makeDesktop(desk, el, page) {
  let kept = { scene: 'valley', quiet: false, icons: {}, widgets: null };
  let data = null;
  let shownAt = 0; // when the approval on the screen was drawn: a click meant for the one before doesn't count
  let approval = '';
  let grid = null;
  let moving = null;
  const drawn = new Map(); // widget → { el, html }

  // ---- kept by the server
  let saveT = 0;
  let unsaved = {};
  function save(patch) {
    Object.assign(kept, patch);
    Object.assign(unsaved, patch);
    clearTimeout(saveT);
    saveT = setTimeout(send, 250);
  }
  /** The server told something newer than what is kept here. */
  const heard = (patch) => {
    Object.assign(kept, patch);
    for (const k of Object.keys(patch)) delete unsaved[k];
  };
  async function send() {
    const body = unsaved;
    unsaved = {};
    if (!Object.keys(body).length) return;
    await desk.api('/api/os/desk/layout', { body, keepalive: true }).catch(() => {
      unsaved = { ...body, ...unsaved };
      desk.toast('Kriya did not keep that change of the desktop.', { action: { label: 'Try again', run: () => void send() } });
    });
  }
  addEventListener('pagehide', () => (clearTimeout(saveT), void send()));

  // ---- what is there
  // A finished new app is one of Kriya's tools too: its own icon stands for both.
  const list = () => {
    const own = desk.icons();
    return [...desk.apps().filter((a) => !a.passing && !own.some((i) => i.tool && a.id === `tool:${i.tool}`)), ...own];
  };
  const newApps = () => import('./newapp/newapp.js');
  const launch = async (id) => (desk.icons().some((i) => i.id === id && i.kind === 'newapp') ? (await newApps()).openIcon(desk, id) : desk.openApp(id));
  const mine = () => (kept.widgets ?? FIRST).filter((w) => shown(data).includes(w.id)); // one whose source is away keeps its place for later

  function drawWall() {
    if (el.stage.clientWidth) paintWall(el.wall, kept.scene, desk.theme === 'dark', el.stage.clientWidth, el.stage.clientHeight);
    el.stage.dataset.scene = kept.scene;
  }
  function drawIcons() {
    const all = list();
    const had = document.activeElement?.closest?.('.d-ico')?.dataset.id;
    for (const b of [...el.icons.children]) if (!all.some((a) => a.id === b.dataset.id)) b.remove();
    for (const a of all) {
      let b = [...el.icons.children].find((x) => x.dataset.id === a.id);
      const built = a.building === undefined ? null : Math.round(Math.max(0, Math.min(1, a.building)) * 100);
      const key = JSON.stringify([a.name, a.icon, built, a.state, a.note]);
      if (!b) {
        b = make('button', 'd-ico');
        b.type = 'button';
        b.dataset.id = a.id;
      }
      el.icons.append(b); // in the order of the list
      if (b.dataset.key === key) continue;
      b.dataset.key = key;
      b.innerHTML = iconHtml(a.icon) + (built === null ? '' : `<span class="built" style="--built:${built}%"></span>`);
      b.append(Object.assign(make('span', 'nm'), { textContent: built === null ? a.name : `Being built, ${built}%` }));
      if (a.note) b.append(Object.assign(make('span', 'nm note'), { textContent: a.note }));
      b.dataset.state = a.state ?? '';
      b.title = a.name;
      b.setAttribute('aria-label', [a.name, built !== null && `is being built, ${built}%`, a.note].filter(Boolean).join(', '));
    }
    if (had) [...el.icons.children].find((x) => x.dataset.id === had)?.focus({ preventScroll: true });
    layout();
  }
  function drawWidgets(fresh) {
    if (!data) return;
    const on = mine();
    for (const [id, w] of drawn) if (!on.some((x) => x.id === id)) w.el.remove(), drawn.delete(id);
    for (const w of on) {
      const d = WIDGETS[w.id];
      let k = drawn.get(w.id);
      if (!k) {
        k = { el: make('section', 'wg'), html: '' };
        k.el.dataset.w = w.id;
        k.el.setAttribute('aria-label', d.name);
        el.widgets.append(k.el);
        drawn.set(w.id, k);
      }
      if (moving === k.el) continue;
      const wide = w.size === 'M';
      const html = `${d[w.size](data[w.id])}<div class="wg-tools"><button type="button" data-act="size" aria-label="${d.name}: make it ${wide ? 'small' : 'wide'}" title="${wide ? 'Small' : 'Wide'}">${wide ? 'S' : 'M'}</button><button type="button" data-act="off" aria-label="Remove ${d.name}" title="Remove">${glyph('x')}</button></div>`;
      k.el.className = `wg ${wide ? 'm' : 's'} ${d.cls ?? ''}${fresh === w.id ? ' fresh' : ''}${d.opens ? ' opens' : ''}`;
      if (k.html === html) continue;
      const at = [...k.el.querySelectorAll('button')].indexOf(document.activeElement);
      k.html = html;
      k.el.innerHTML = html;
      if (at >= 0) k.el.querySelectorAll('button')[at]?.focus({ preventScroll: true });
      const id = w.id === 'approvals' ? data.approvals.list[0]?.id ?? '' : approval;
      if (id !== approval) (approval = id), (shownAt = performance.now());
    }
    layout();
  }
  function layout() {
    el.stage.classList.toggle('quiet', kept.quiet);
    const all = [...el.icons.children, ...[...drawn.values()].map((k) => k.el)];
    if (desk.phone) {
      for (const e of all) e.removeAttribute('style'), (e.hidden = false); // the phone's home screen is phone.css
      const small = [...drawn.values()].map((k) => k.el).filter((e) => e.classList.contains('s')); // two small ones stand above the icons
      for (const k of drawn.values()) k.el.classList.toggle('up', small.length > 1 && small.indexOf(k.el) >= 0 && small.indexOf(k.el) < 2);
      return;
    }
    const [w, h] = [el.icons.clientWidth, el.icons.clientHeight];
    if (!w || h < 100) return;
    const icons = placeIcons([...el.icons.children].map((b) => b.dataset.id), kept.icons, w, h);
    for (const b of el.icons.children) if (b !== moving) b.style.translate = icons.at[b.dataset.id].map((n) => `${n}px`).join(' ');
    grid = gridOf(w, h, icons.width);
    const at = placeWidgets(mine(), grid, page.kriyaHome());
    for (const x of mine()) {
      const e = drawn.get(x.id)?.el;
      if (!e) continue;
      e.hidden = !at[x.id];
      if (!at[x.id] || e === moving) continue;
      const b = boxOf(x.size, at[x.id], grid);
      Object.assign(e.style, { translate: `${b.x}px ${b.y}px`, width: `${b.width}px`, height: `${b.height}px` });
    }
  }

  // ---- drag: a press that moves; one that doesn't stays a click
  function draggable(root, sel, drop) {
    root.addEventListener('pointerdown', (e) => {
      const t = e.target.closest(sel);
      if (!t || e.button || desk.phone || (e.target.closest('button') && e.target.closest('button') !== t)) return;
      const from = [e.clientX, e.clientY];
      const at = (t.style.translate || '0px 0px').split(' ').map(parseFloat);
      const to = (m) => [at[0] + m.clientX - from[0], (at[1] || 0) + m.clientY - from[1]];
      const move = (m) => {
        if (!moving && Math.hypot(m.clientX - from[0], m.clientY - from[1]) < 6) return;
        moving = t;
        t.classList.add('moving');
        t.style.translate = to(m).map((n) => `${n}px`).join(' ');
      };
      const end = (m) => {
        for (const [n, f] of [['pointermove', move], ['pointerup', end], ['pointercancel', end]]) removeEventListener(n, f);
        if (!moving) return;
        moving = null;
        t.classList.remove('moving');
        const stop = (c) => (c.stopPropagation(), c.preventDefault());
        addEventListener('click', stop, { capture: true, once: true });
        setTimeout(() => removeEventListener('click', stop, { capture: true }));
        if (m.type === 'pointerup') drop(t, ...to(m));
        layout();
      };
      for (const [n, f] of [['pointermove', move], ['pointerup', end], ['pointercancel', end]]) addEventListener(n, f);
    });
  }
  draggable(el.icons, '.d-ico', (t, x, y) => {
    const [w, h] = [el.icons.clientWidth, el.icons.clientHeight];
    save({ icons: { ...kept.icons, [t.dataset.id]: [Math.round(Math.max(4, Math.min(x, w - 120))), Math.round(Math.max(4, Math.min(y, h - 96)))] } });
  });
  const change = (id, patch) => save({ widgets: (kept.widgets ?? FIRST).map((w) => (w.id === id ? { ...w, ...patch } : w)) });
  const latest = () => Math.max(0, ...(kept.widgets ?? FIRST).map((w) => w.moved ?? 0)) + 1;
  draggable(el.widgets, '.wg', (t, x, y) => {
    const w = mine().find((k) => k.id === t.dataset.w);
    change(w.id, { at: cellAt(w.size, x, y, grid), moved: latest() });
  });

  // ---- clicks
  el.icons.onclick = (e) => {
    const b = e.target.closest('.d-ico');
    if (b) void launch(b.dataset.id);
  };
  const off = (id) => (save({ widgets: (kept.widgets ?? FIRST).filter((w) => w.id !== id) }), drawWidgets());
  const resize = (id) => (change(id, { size: mine().find((w) => w.id === id).size === 'M' ? 'S' : 'M', moved: latest() }), drawWidgets());
  el.widgets.onclick = (e) => {
    const t = e.target.closest('.wg');
    if (!t) return;
    const id = t.dataset.w;
    const b = e.target.closest('[data-act]');
    if (!b) {
      const app = desk.apps().find((a) => WIDGETS[id].opens?.includes(a.id));
      return void (app && desk.openApp(app.id));
    }
    const act = b.dataset.act;
    if (act === 'off') off(id);
    else if (act === 'size') resize(id);
    else if (act === 'classic') void page.classic();
    else if (['yes', 'no', 'deny'].includes(act)) void decide(e, b, act);
    else void music(act);
  };
  /** Kriya's own call (server/http.ts), for the person's own click only, and not one meant for what stood there before. */
  async function decide(e, b, act) {
    if (!trusted(e) || (e.detail > 0 && performance.now() - shownAt < 400)) return;
    for (const x of b.parentElement.children) x.disabled = true;
    await desk.api(`/api/approvals/${encodeURIComponent(b.dataset.id)}`, { body: act === 'deny' ? denyBody() : { decision: act === 'yes' ? 'approve' : 'changes', comment: '' } }).catch((x) => desk.toast(x.message));
    drawn.get('approvals').html = ''; // its buttons come anew
    await look();
  }
  async function music(act) {
    const p = data.playing;
    const r = await desk.api('/api/os/desk/music', { body: { item: p.item, ...(act === 'play' ? { playing: !p.playing } : { by: act === 'next' ? 1 : -1 }) } }).catch((x) => (desk.toast(x.message), null));
    if (r) (data.playing = r.playing), drawWidgets();
  }

  // ---- the menu
  const cleanUp = () => (save({ icons: {}, widgets: kept.widgets && kept.widgets.map(({ moved: _, ...w }) => ({ ...w, at: FIRST.find((f) => f.id === w.id)?.at })) }), layout());
  const deskItems = () => [
    { label: 'Add New App', icon: 'plus', run: () => void newApp() },
    { label: 'Add widget', icon: 'layout-grid', run: addWidget },
    { label: 'Change wallpaper', icon: 'image', run: pickWall },
    ...(desk.phone ? [] : [{ label: 'Clean up', icon: 'tidy', run: cleanUp }]),
    null,
    { label: kept.quiet ? 'End Focus' : 'Focus: hide the widgets', icon: 'moon', run: () => focus() },
    ...(installMenuItem() ? [{ label: 'Install as app', icon: 'download', run: () => void openInstallDialog() }] : []),
    ...(desk.phone ? page.more() : []),
  ];
  const newApp = async () => (await newApps()).openNewApp(desk);
  function menuFor(target, x, y) {
    const wg = target.closest('.wg');
    const ic = target.closest('.d-ico');
    if (wg) {
      const w = mine().find((k) => k.id === wg.dataset.w);
      return desk.menu(x, y, [{ label: w.size === 'M' ? 'Make it small' : 'Make it wide', icon: 'maximize', run: () => resize(w.id) }, { label: 'Remove', icon: 'x', run: () => off(w.id) }]);
    }
    if (ic) {
      const a = list().find((k) => k.id === ic.dataset.id);
      const its = (more) => desk.menu(x, y, [{ label: 'Open', icon: 'external-link', run: () => void launch(a.id) }, ...more, ...(a.kind === 'newapp' && a.state === 'ready' ? [{ label: 'Change icon', icon: 'image', run: async () => (await newApps()).changeIcon(desk, a.id) }, ...putItem(a, async () => (await newApps()).putOnDesktop(desk, a.id)), ...(a.removable ? [{ label: 'Remove app', icon: 'trash-2', run: async () => (await newApps()).removeProgram(desk, a.id) }] : [])] : []), ...(a.open ? [{ label: 'Close', icon: 'x', run: () => void desk.closeApp(a.id) }] : [])]);
      return void desk.liveReview.items(a.id).then(its, () => its([]));
    }
    desk.menu(x, y, deskItems());
  }
  el.stage.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.win, input, textarea')) return;
    e.preventDefault();
    if (desk.phone && e.pointerType !== 'mouse') return; // a finger's long press is phone.js
    const r = e.target.getBoundingClientRect(); // from the keyboard there is no place of its own
    menuFor(e.target, e.clientX || r.left + 20, e.clientY || r.top + 20);
  });

  // ---- wallpaper, widgets, Focus
  function pickWall() {
    const box = make('div', 'walls');
    for (const night of [false, true]) {
      for (const [id, s] of Object.entries(SCENES)) {
        const b = make('button', 'wall-b');
        b.type = 'button';
        const c = document.createElement('canvas');
        b.append(c, `${s.name}, ${night ? 'night' : 'day'}`);
        const mark = () => b.setAttribute('aria-pressed', String(kept.scene === id && (desk.theme === 'dark') === night));
        b.onclick = () => {
          setScene(id);
          // The night picture brings the dark look with it, for all of Kriya, as the switch in Settings does.
          if ((desk.theme === 'dark') !== night) TSKit.setMode(night ? 'dark' : 'light');
          for (const x of box.children) x.mark();
        };
        b.mark = mark;
        mark();
        box.append(b);
        paintWall(c, id, night, 200, 124);
      }
    }
    desk.dialog(box, { title: 'Wallpaper' });
  }
  function setScene(id) {
    if (!Object.hasOwn(SCENES, id)) return;
    save({ scene: id });
    drawWall();
    page.changed();
  }
  keepTheme((theme) => desk.api('/api/one/appearance', { body: { theme } }));
  function addWidget() {
    const box = make('div', 'gal');
    const have = mine().map((w) => w.id);
    for (const id of offered(data)) {
      const d = WIDGETS[id];
      const c = make('div', '', `<section class="wg m ${d.cls ?? ''}" inert>${d.M(data[id])}</section><div class="row"></div>`);
      const put = (size, label) => {
        const b = make('button', 'btn small');
        Object.assign(b, { type: 'button', textContent: label, disabled: have.includes(id) });
        b.setAttribute('aria-label', `${d.name}: ${label}`);
        b.onclick = () => (close(), add(id, size));
        c.lastChild.append(b);
      };
      if (have.includes(id)) put('M', 'On the desktop');
      else put('S', 'Small'), put('M', 'Wide');
      box.append(c);
    }
    const close = desk.dialog(box, { title: 'Add a widget' });
  }
  function add(id, size) {
    const before = kept.widgets;
    const w = { id, size };
    const next = [...(kept.widgets ?? FIRST).filter((x) => x.id !== id), w];
    if (!desk.phone && grid && !placeWidgets(next.filter((x) => shown(data).includes(x.id)), grid, page.kriyaHome())[id]) {
      kept.widgets = before;
      return desk.toast('There is no room for one more widget. Remove one first, or make one small.');
    }
    save({ widgets: next });
    drawWidgets(id);
  }
  function focus(on = !kept.quiet) {
    save({ quiet: on });
    layout();
    desk.toast(on ? 'Focus is on: the widgets are away.' : 'Focus is off.');
  }

  // ---- fresh data, only while someone can see it
  let turn = 0;
  const seen = () => !document.hidden && (!data || page.inView() || ++turn % 4 === 0);
  let looks = 0;
  let looked = 0;
  async function look() {
    const n = ++looks;
    const d = await desk.api('/api/os/desk/widgets').catch(() => null); // away for a moment: what is there stays
    if (!d || n < looked) return; // one asked later was answered before
    looked = n;
    const was = data;
    data = d;
    drawWidgets();
    page.waiting(d.workers?.waiting ?? 0);
    if (was && was.tools !== d.tools) page.tools();
  }
  /** What waits for the person, as Kriya's window knows it: the card says the same at once, not at the next look. */
  let waits = '';
  function asks(ids) {
    if (ids === waits || !data || document.hidden) return;
    waits = ids;
    void look();
  }
  setInterval(() => seen() && void look(), LOOK_MS);
  document.addEventListener('visibilitychange', () => seen() && void look());

  desk.on('apps', drawIcons);
  desk.on('front', (f) => !f && void look());
  desk.on('theme', drawWall);
  desk.on('phone', layout);
  let sizeT = 0;
  new ResizeObserver(() => {
    layout();
    clearTimeout(sizeT);
    sizeT = setTimeout(drawWall, 120);
  }).observe(el.stage);

  return {
    layout, focus, asks, menuFor, deskItems, save, heard, setScene,
    get scene() {
      return kept.scene;
    },
    get quiet() {
      return kept.quiet;
    },
    /** What the server keeps, once, at the start. */
    begin(state) {
      kept = { ...kept, ...state.layout };
      drawWall();
      drawIcons();
      newApps().then((m) => m.watchNewApps?.(desk)).catch((e) => console.error(e));
      return look();
    },
  };
}
