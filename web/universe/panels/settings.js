// Settings in the OS view: today's Settings sections, each drawn by the same cards as the Settings page (web/one/:
// sections.js, cards/*, state.js; their styles web/one/page.css and settings.css, moved under this panel), and one page
// of the OS view's own: Kriya's window, the way to talk, the wallpaper, Classic or OS view, downloaded parts. Saving
// goes through the cards' own calls (web/one/core.js, with this page's panel token). On the phone: the list first.
//
// The OS view's own choices belong to other parts of the desk. They come through `desk.osPrefs`, when the desk has it:
// { get() → { form, talk, wallpaper }, set(key, value), wallpapers() → [{ id, name }], parts() → a promise of [{ id, name, state, size, text }],
//   removePart(id), switchTo('classic'), on(f) } (prefs.js). Without it, the row says where to change it.
import { icon } from '../../icons.js';
import { button, make, scopedSheet, styles, twoPane } from './ui.js';

const SCOPE = '.osp-set .set-scope';
const OS = 'os-view';

export function mount(el, desk, opts = {}) {
  styles();
  const sheets = Promise.all([scopedSheet('/ui/one/page.css', SCOPE), scopedSheet('/ui/one/settings.css', SCOPE)]);
  const two = twoPane(desk, { cls: 'osp-set', listLabel: 'Settings', backLabel: 'All settings' });
  el.replaceChildren(two.el);
  const cards = make('main', { className: 'set-cards', attrs: { 'data-view': 'section', 'data-mode': 'express' } });
  const headEl = make('div', { className: 'set-head' });
  const page = make('div', { className: 'set-main' }, headEl, make('div', { className: 'set-scope' }, cards));
  two.detail.replaceChildren(page);
  let one = null; // { sections, MAKERS, state }
  let at = { sec: OS, sub: null };
  let title = 'Settings';
  let marks = []; // the OS view's choices on the screen: marked again when they are changed at their own place
  const setTitle = (t) => {
    title = t;
    desk.title?.(t);
    el.dispatchEvent(new CustomEvent('os-title', { detail: t, bubbles: true }));
  };

  function drawNav() {
    const row = (id, name, ic) => make('button', { type: 'button', className: 'osp-row', onclick: () => go({ tab: id }), attrs: { 'data-sec': id, 'aria-current': at.sec === id ? 'true' : null } }, icon(ic), make('span', { className: 'tx', textContent: name }));
    const secs = one ? one.sections.sections() : [];
    two.list.replaceChildren(...[row(OS, 'OS view', 'layout-grid'), make('h3', { textContent: 'Kriya' }), ...secs.map((s) => row(s.id, s.name, s.icon)), one ? null : make('p', { className: 'osp-quiet', textContent: 'Loading…' })].filter(Boolean));
  }

  // ------------------------------------------------------------ a section of today's Settings, by its own cards
  function section(id, subKey) {
    const sec = one.sections.sections().find((s) => s.id === id);
    if (!sec) return osPage();
    const sub = sec.subs.find((x) => x.key === subKey) ?? sec.subs[0];
    at = { sec: id, sub: sub.key };
    cards.dataset.mode = one.state.modeOf();
    cards.dataset.sub = sub.key;
    const pills = sec.subs.length > 1 ? make('div', { className: 'osp-seg set-pills', attrs: { role: 'group', 'aria-label': `${sec.name}: parts` } }, ...sec.subs.map((x) => make('button', { type: 'button', textContent: x.title, onclick: () => go({ tab: `${sec.id}/${x.key}` }), attrs: { 'aria-pressed': String(x.key === sub.key) } }))) : null;
    headEl.replaceChildren(make('h2', { textContent: sec.subs.length > 1 ? sub.title : sec.name, tabIndex: -1 }), make('p', { className: 'osp-quiet', textContent: sec.summary }), pills);
    const made = sub.cards.map((k) => {
      let c;
      try {
        c = one.MAKERS[k]();
      } catch (e) {
        c = make('section', { className: 'card' }, make('h2', { textContent: one.sections.titleOf(k) }), make('p', { className: 'msg err', textContent: `This part could not be shown: ${e.message}` }));
      }
      c.dataset.setting = k;
      c.dataset.section = sec.id;
      c.dataset.sub = sub.key;
      return c;
    });
    cards.replaceChildren(...made);
    setTitle(sec.subs.length > 1 ? sub.title : sec.name);
  }

  // ------------------------------------------------------------ the OS view's own page
  function osPage() {
    at = { sec: OS, sub: null };
    const P = desk.osPrefs;
    const now = P?.get?.() ?? {};
    marks = [];
    headEl.replaceChildren(make('h2', { textContent: 'OS view', tabIndex: -1 }), make('p', { className: 'osp-quiet', textContent: 'How the OS view looks and how you talk to Kriya in it. You can also just ask Kriya.' }));
    const seg = (key, label, options) => {
      if (!P?.set) return make('span', { className: 'osp-quiet', textContent: key === 'talk' ? 'Change it in Kriya’s window.' : key === 'form' ? 'Change it at the top of Kriya’s window.' : 'Right-click the desktop to change it.' });
      const g = make('div', { className: 'osp-seg', attrs: { role: 'group', 'aria-label': label } });
      for (const [v, t] of options) g.append(make('button', { type: 'button', textContent: t, attrs: { 'aria-pressed': String(now[key] === v), 'data-v': v }, onclick: async (e) => {
        const b = e.currentTarget;
        await P.set(key, v);
        marks.forEach((f) => f());
        b.focus();
      } }));
      marks.push(() => {
        const at = P.get()[key];
        for (const b of g.children) b.setAttribute('aria-pressed', String(b.dataset.v === at));
      });
      return g;
    };
    const row = (name, about, ctl) => make('div', { className: 'set-row', attrs: { 'data-row': name } }, make('div', {}, make('b', { textContent: name }), about ? make('p', { textContent: about }) : null), ctl);
    const walls = P?.wallpapers?.() ?? [];
    const kids = [
      desk.phone ? null : row('Kriya’s window', 'Where it stands. Also at the top of the window.', seg('form', 'Kriya’s window', [['left', 'Left'], ['right', 'Right'], ['float', 'Small window'], ['mini', 'Icon']])),
      row('Way to talk', desk.phone ? 'With the round button at the bottom.' : 'Space or the clicker, as you choose.', seg('talk', 'Way to talk', [['hands', 'Hands-free'], ['hold', desk.phone ? 'Hold the button' : 'Hold to talk'], ['press', desk.phone ? 'Tap to start and end' : 'Press to start and end']])),
      row('Wallpaper', walls.find((w) => w.id === now.wallpaper)?.name ?? '', walls.length ? seg('wallpaper', 'Wallpaper', walls.map((w) => [w.id, w.name])) : seg('wallpaper', 'Wallpaper', [])),
      row('Light or dark', 'In Look, with the rest of Kriya.', button('Open Look', () => go({ tab: 'look' }), { cls: 'btn' })),
      row('Linked folders', 'You link and unlink folders in Files, right next to them. They are the same as Shared folders here.', make('div', { className: 'row' }, button('Open Files', () => desk.openApp('files'), { cls: 'btn' }), button('Shared folders', () => go({ tab: 'files/shares' }), { cls: 'btn' }))),
      partsRow(P, row),
      row('OS view or Classic', desk.phone ? 'Classic has chat in one tab and results in the other. Your work is the same in both.' : 'Classic has chat on the left and results on the right. Your work is the same in both.', button('Switch to Classic', () => (P?.switchTo ? P.switchTo('classic') : (location.href = '/')), { cls: 'btn' })),
    ];
    cards.dataset.sub = OS;
    cards.replaceChildren(make('section', { className: 'os-page' }, ...kids.filter(Boolean)));
    setTitle('OS view');
  }

  function partsRow(P, row) {
    const list = make('div', { className: 'set-parts' });
    const el = row('Downloaded parts', 'Parts that some kinds of new apps need are downloaded only when you make one. They show here.', list);
    const about = el.querySelector('p');
    const fill = async () => {
      const parts = (await P?.parts?.()) ?? null;
      if (!parts) return;
      about.textContent = parts.length ? 'You can remove them; the next app that needs them asks again.' : 'Nothing is downloaded. Some kinds of new apps need parts; Kriya asks before it gets them.';
      list.replaceChildren(...parts.map((x) => make('div', { className: 'row' }, make('span', { textContent: [x.name, x.size, x.text].filter(Boolean).join(', ') }), button(x.state === 'loading' ? 'Stop' : 'Remove', async () => {
        await P.removePart(x.id).catch((e) => desk.toast?.(e.message));
        await fill();
      }, { cls: 'btn sm' }))));
      if (parts.some((x) => x.state === 'loading') && el.isConnected) setTimeout(fill, 1500);
    };
    void fill();
    return el;
  }

  function draw() {
    drawNav();
    if (at.sec === OS || !one) osPage();
    else section(at.sec, at.sub);
  }
  function go({ tab } = {}) {
    if (typeof tab === 'string' && tab) {
      const [sec, sub] = tab.replace(/^#?settings\/?/, '').split('/');
      at = { sec: sec || OS, sub: sub ?? null };
    }
    draw();
    two.show('detail', !!tab);
    if (tab) headEl.querySelector('h2')?.focus({ preventScroll: true });
  }

  // A card that goes somewhere else in Settings sets location.hash (#settings/<section>/<part>): it goes there here,
  // and the desk's own address is put back.
  let before = location.href;
  const onHash = () => {
    if (!/^#settings\b/.test(location.hash)) return void (before = location.href);
    const to = location.hash;
    history.replaceState(history.state, '', before);
    go({ tab: to });
  };
  addEventListener('hashchange', onHash);

  const offPrefs = desk.osPrefs?.on?.(() => {
    marks.forEach((f) => f());
    const w = desk.osPrefs.wallpapers().find((x) => x.id === desk.osPrefs.get().wallpaper);
    const p = cards.querySelector('[data-row="Wallpaper"] p');
    if (p && w) p.textContent = w.name;
  });
  const ready = (async () => {
    drawNav();
    osPage();
    const [sections, state] = await Promise.all([import('../../one/sections.js'), import('../../one/state.js')]);
    await state.load();
    await sheets;
    one = { sections, MAKERS: sections.MAKERS, state };
    state.onRender(() => at.sec !== OS && section(at.sec, at.sub)); // a card asks for the same page again
    if (opts.tab) go({ tab: opts.tab });
    else draw();
    if (!desk.phone) two.show('detail', false);
  })().catch((e) => cards.replaceChildren(make('p', { className: 'pv-none', textContent: e?.message || 'Settings did not open.' })));

  return {
    ready,
    shown(on) {
      two.el.hidden = !on;
    },
    go,
    title: () => title,
    focus: () => (two.list.querySelector('[aria-current]') ?? two.list.querySelector('button'))?.focus(),
    close() {
      removeEventListener('hashchange', onHash);
      offPrefs?.();
      two.off();
    },
  };
}
