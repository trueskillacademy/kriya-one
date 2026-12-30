// The `desk` object: what the OS view's page (universe.js) hands to every part of it, Kriya's window, the panels and
// Add New App. The parts know nothing else of the page.
//   theme 'light'|'dark' · phone · room {left,right,bottom,over} px
//   on(type, f) → unsubscribe; types: theme, phone, room, front, apps, state, kriya (her window's form or place),
//     touched ('press' | 'focus': in an app's own frame, where this page hears nothing)
//   apps() · openApp(id, {path?, tab?, last?: to what Kriya changed last in it}) · closeApp(id) · showDesktop(on?) · front()
//   addIcon({id,name,icon,kind,building?}) · updateIcon(id, patch) · removeIcon(id)
//   say(text) · toast(text, {action?: {label, run}}) · menu(x, y, items) · dialog(el, {title}) → close
//   api(path, opts) JSON in and out, throws {error, code}, with this page's name (what it asked for is read aloud only here) · setKriya({form, width, rect}) (Kriya's window calls it)
//   iconHtml(app id) · showTab('desktop'|'kriya') on a phone · osPrefs (prefs.js), put there by the page
//   canvasItem(): the id of the item of Kriya's canvas that is on the screen, or null
//   typing() · commenting(): somebody types, here or in an app; somebody comments on an app
import { panelFetch } from '../panelauth.js';
import { ORIGIN } from '../app/api.js';
import { glyph } from './icons.js';

const TYPES = ['theme', 'phone', 'room', 'front', 'apps', 'state', 'kriya', 'touched'];
export const PHONE = '(max-width: 760px), (max-width: 950px) and (max-height: 480px)';

/** page: { apps(), open(id, o), close(id), desktop(on), front(), say(text), icon(id), tab(to), bottom } · host: where menus and notes go. */
export function makeDesk(page, host = document.body) {
  const heard = new Map(TYPES.map((t) => [t, new Set()]));
  const icons = new Map(); // id → { id, name, icon, kind, building? }: put here by a part
  const narrow = matchMedia(PHONE);
  let kriya = { form: 'float', width: 0, rect: null };
  let room = { left: 0, right: 0, bottom: page.bottom ?? 0, over: null };
  let last = '';

  /** One part's mistake doesn't keep the news from the others. */
  function emit(type, value) {
    for (const f of [...heard.get(type)]) {
      try {
        f(value);
      } catch (e) {
        console.error(e);
      }
    }
  }
  function setRoom(patch) {
    const next = { ...room, ...patch };
    if (JSON.stringify(next) === JSON.stringify(room)) return;
    room = next;
    emit('room', room);
  }

  // ---- a menu: arrows, Enter, Escape; the keyboard goes back to where it was
  let shut = null;
  function menu(x, y, items) {
    shut?.();
    const from = document.activeElement;
    const el = document.createElement('div');
    el.className = 'os-menu';
    el.setAttribute('role', 'menu');
    for (const it of items) {
      if (!it) {
        el.append(document.createElement('hr'));
        continue;
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      if (it.note && it.off) b.setAttribute('aria-disabled', 'true'); // it can be read, and says why
      else b.disabled = !!it.off;
      if (it.icon) b.innerHTML = glyph(it.icon);
      if (it.note) {
        const t = document.createElement('span');
        t.append(it.label, Object.assign(document.createElement('small'), { textContent: it.note }));
        b.append(t);
      } else b.append(it.label);
      b.onclick = () => it.off || (close(true), it.run());
      el.append(b);
    }
    const away = (e) => !el.contains(e.target) && close(false);
    function close(back) {
      if (shut !== shutThis) return;
      shut = null;
      document.removeEventListener('pointerdown', away, true);
      removeEventListener('blur', shutThis);
      el.remove();
      if (back && from?.isConnected) from.focus({ preventScroll: true });
    }
    const shutThis = () => close(false);
    shut = shutThis;
    el.onkeydown = (e) => {
      const all = [...el.querySelectorAll('button:not(:disabled)')];
      const i = all.indexOf(document.activeElement);
      const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
      if (to !== undefined) e.preventDefault(), all[(to + all.length) % all.length]?.focus();
      else if (e.key === 'Escape' || e.key === 'Tab') e.preventDefault(), e.stopPropagation(), close(true);
    };
    host.append(el);
    const r = host.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(x - r.left, r.width - el.offsetWidth - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(y - r.top, r.height - el.offsetHeight - 8))}px`;
    document.addEventListener('pointerdown', away, true);
    addEventListener('blur', shutThis); // a press inside an app's frame
    el.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
    return close;
  }

  function dialog(content, { title } = {}) {
    const d = document.createElement('dialog');
    d.className = 'os-dialog';
    const top = document.createElement('header');
    const h = document.createElement('h2');
    h.textContent = title ?? '';
    const x = document.createElement('button');
    Object.assign(x, { type: 'button', className: 'icon-btn', innerHTML: glyph('x') });
    x.setAttribute('aria-label', 'Close');
    top.append(h, x);
    d.append(top, content);
    d.setAttribute('aria-label', title ?? '');
    const close = () => d.open && d.close();
    x.onclick = close;
    // Braces: a handler that returns false takes away what the click does by itself, here sending a form in the dialog.
    d.onclick = (e) => {
      if (e.target === d) close(); // beside it
    };
    d.onclose = () => d.remove();
    host.append(d);
    d.showModal();
    return close;
  }

  let noteEl = null;
  let noteT = 0;
  function toast(text, { action } = {}) {
    noteEl?.remove();
    clearTimeout(noteT);
    const el = document.createElement('div');
    el.className = 'os-toast';
    el.setAttribute('role', 'status');
    const p = document.createElement('p');
    el.append(p);
    if (action) {
      const b = document.createElement('button');
      Object.assign(b, { type: 'button', className: 'btn small', textContent: action.label });
      b.onclick = () => (el.remove(), action.run());
      el.append(b);
    }
    host.append(el);
    p.textContent = text; // after it is in the page, so that it is read out
    noteEl = el;
    // It waits while the person points at it or has the keyboard in it.
    const later = () => (noteT = setTimeout(() => (el.matches(':hover, :focus-within') ? later() : el.remove()), action ? 10_000 : 6000));
    later();
  }

  async function api(path, { method, body, ...rest } = {}) {
    const r = await panelFetch(path, { cache: 'no-store', ...rest, method: method ?? (body === undefined ? 'GET' : 'POST'), headers: { 'x-upa-origin': ORIGIN, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const error = j.error || `Kriya answered ${r.status}`;
      throw Object.assign(new Error(error), { error, code: j.code, status: r.status });
    }
    return j;
  }

  const desk = {
    get theme() {
      return TSKit.isDark() ? 'dark' : 'light';
    },
    get phone() {
      return narrow.matches;
    },
    get room() {
      return structuredClone(room);
    },
    get kriya() {
      return { ...kriya };
    },
    on(type, f) {
      if (!heard.has(type)) throw new Error(`desk.on: there is no "${type}"`);
      heard.get(type).add(f);
      return () => void heard.get(type).delete(f);
    },
    apps: () => page.apps(),
    openApp: (id, o = {}) => page.open(id, o),
    closeApp: (id) => page.close(id),
    showDesktop: (on) => page.desktop(on),
    front: () => page.front(),
    icons: () => [...icons.values()].map((i) => ({ ...i })),
    addIcon(i) {
      icons.set(i.id, { ...i });
      emit('apps', desk.apps());
    },
    updateIcon(id, patch) {
      if (!icons.has(id)) return;
      icons.set(id, { ...icons.get(id), ...patch, id });
      emit('apps', desk.apps());
    },
    removeIcon(id) {
      if (icons.delete(id)) emit('apps', desk.apps());
    },
    say: (text) => page.say(text),
    iconHtml: (id) => page.icon?.(id) ?? '',
    showTab: (to) => page.tab?.(to),
    toast,
    menu,
    dialog,
    api,
    setKriya(k) {
      const was = kriya;
      kriya = { ...kriya, ...k };
      const fixed = !narrow.matches && (kriya.form === 'left' || kriya.form === 'right');
      // The app area itself gets narrower for a fixed window: nothing covers it then.
      host.style.setProperty('--kriya-left', fixed && kriya.form === 'left' ? `${kriya.width}px` : '0px');
      host.style.setProperty('--kriya-right', fixed && kriya.form === 'right' ? `${kriya.width}px` : '0px');
      const r = fixed || narrow.matches || !kriya.rect ? null : kriya.rect; // on a phone it is a tab: it covers nothing
      setRoom({ over: r && { x: r.x, y: r.y, w: r.w ?? r.width, h: r.h ?? r.height } });
      if (was.form !== kriya.form || JSON.stringify(was.rect) !== JSON.stringify(kriya.rect)) emit('kriya', desk.kriya);
    },
  };
  addEventListener('ts-themechange', () => emit('theme', desk.theme));
  narrow.addEventListener('change', () => (desk.setKriya({}), emit('phone', desk.phone)));

  return {
    desk,
    setRoom,
    touched: (how) => emit('touched', how),
    /** The page's news: Kriya's state, and the apps when something about them changed. */
    news(state) {
      const apps = desk.apps();
      const front = desk.front();
      const now = JSON.stringify([apps, front]);
      if (now !== last) {
        const was = last ? JSON.parse(last) : [null, null];
        last = now;
        if (JSON.stringify(was[1]) !== JSON.stringify(front)) emit('front', front);
        if (JSON.stringify(was[0]) !== JSON.stringify(apps)) emit('apps', apps);
      }
      if (state !== undefined) emit('state', state);
    },
  };
}
