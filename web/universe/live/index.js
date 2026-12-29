// The way into Live review from anywhere in the OS view, and the places other parts plug into. The window itself is
// panels/livereview.js; the server's side is server/livereview.ts.
//   desk.liveReview.offer(appId)      → { ok, why?, name, review: { id, waiting } | null, back: { at, changes } | null }
//   desk.liveReview.open(appId)       opens the review window of an app: its start, or where it was left
//   desk.liveReview.items(appId)      → menu entries for the app's icon (until the title bar's Review button offers them)
//   desk.liveReview.usePicker(p)      another way to point at a spot: p.pick(stage) → { x, y, el } | null; el as web/bridge.js `probe` gives it
//   desk.sayTo                        set by the window in front: what is said to Kriya goes there (kriya/talk.js)
// appId: an app's id on the desktop ("tool:<slug>", "newapp:…", or { item } for a web app on the canvas).

import { styles } from '../panels/ui.js';

/** The styles of the window and of its questions. */
export function css() {
  styles();
  for (const f of ['../newapp/newapp.css', './livereview.css']) {
    const href = new URL(f, import.meta.url).href;
    if (![...document.styleSheets].some((s) => s.href === href) && !document.querySelector(`link[href="${href}"]`)) document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href }));
  }
}

export function liveReview(desk, { add, drop }) {
  const plugs = { picker: null };
  /** The server's name of an app: tool-<slug> or canvas-<item>; anything else is one of Kriya's own. */
  const keyOf = (id) => {
    if (id?.item) return `canvas-${id.item}`;
    const i = desk.icons().find((x) => x.id === id);
    if (i?.tool) return `tool-${i.tool}`;
    if (i?.item) return `canvas-${i.item}`;
    return String(id).startsWith('tool:') ? `tool-${String(id).slice(5)}` : String(id);
  };
  const nameOf = (id) => (desk.icons().find((x) => x.id === id) ?? desk.apps().find((x) => x.id === id))?.name ?? '';
  const iconOf = (id) => (desk.icons().find((x) => x.id === id) ?? desk.apps().find((x) => x.id === (id?.item ? 'whiteboard' : id)))?.icon ?? 'app';
  const windowId = (key) => `review:${key}`;
  const offer = (id) => desk.api(`/api/os/live/offer?app=${encodeURIComponent(keyOf(id))}`);

  async function open(id) {
    const key = keyOf(id);
    let o;
    try {
      o = await offer(id);
    } catch (e) {
      return desk.toast(e.error ?? 'Kriya didn’t answer. Try again.'), false;
    }
    if (!o.ok && !o.review) return desk.toast(o.why), false;
    add({ id: windowId(key), name: `Review: ${o.name ?? nameOf(id)}`, icon: iconOf(id), panel: 'livereview', tab: key, passing: true, window: { width: 1180, height: 760 } });
    return desk.openApp(windowId(key));
  }
  async function back(id, replace = false) {
    try {
      const r = await desk.api('/api/os/live/back', { body: { app: keyOf(id), replace } });
      if (r.changed) return ask(id, r);
      desk.toast(r.data ? 'The old version is back, with its data from before Freeze. What was entered since is kept in Kriya’s backup.' : 'The old version is back. Your entries are all there.');
    } catch (e) {
      desk.toast(e.error ?? 'It did not work. Try again.');
    }
  }
  /** It says what is lost before anything is. */
  function ask(id, { changed, first, data }) {
    css();
    const el = document.createElement('div');
    el.className = 'lr-ask';
    const p = document.createElement('p');
    p.textContent = `${changed?.length ? `The app was changed since Freeze (${changed.join(', ')}). Going back takes that away too. ` : ''}${first ? 'The design from before Freeze comes back. ' : ''}${data ? 'The data had to change its form, so the data from before Freeze comes back too; what was entered since is kept in Kriya’s backup.' : 'Your entries stay as they are.'}`;
    const row = document.createElement('div');
    row.className = 'lr-row';
    const b = (label, run, cls = 'btn') => row.append(Object.assign(document.createElement('button'), { type: 'button', className: cls, textContent: label, onclick: run }));
    const close = desk.dialog(el, { title: 'Go back to the old version?' });
    b('Go back', () => (close(), void back(id, !!changed)), 'btn go');
    b('Keep the new one', () => close());
    el.append(p, row);
    row.firstChild.focus();
  }
  async function items(id) {
    const key = keyOf(id);
    if (!/^(tool|canvas)-/.test(key)) return [];
    const o = await offer(id).catch(() => null);
    if (!o) return [];
    return [
      { label: o.review ? 'Continue Live review' : 'Live review', icon: 'eye', run: () => void (o.ok || o.review ? open(id) : desk.toast(o.why)) },
      ...(o.back ? [{ label: 'Go back to the old version', icon: 'rotate-ccw', run: () => ask(id, { first: true, data: o.back.data }) }] : []),
    ];
  }
  return { offer, open, items, back: (id) => ask(id, { first: true }), keyOf, plugs, usePicker: (p) => void (plugs.picker = p), closed: (key) => drop(windowId(key)) };
}
