// Canvas on the desk: the items that are open on Kriya's canvas, one tab each, through Kriya's own frame, address and
// sandbox (web/canvasframe.js, web/app/framed.js). What is opened, closed or changed here or in the main
// window shows in both at once: both follow the same server events. Under the tabs the page's versions, the newest first and
// chosen; looking at an older one is only for this window and changes nothing. A page is loaded when its tab is first
// shown, and stays loaded (not drawn) behind the others. The same item in both windows is two pages of one item, as two
// tabs of Kriya are: they share its canvas state; what is only typed stays where it was typed.
import { api } from '../../app/api.js';
import { FRAME_ALLOW, viewable } from '../../app/framed.js';
import { greet, loadFrame, onCanvasOrigin, setCanvasConfig } from '../../canvasframe.js';
import { trusted } from '../../panelauth.js';
import { watch } from './live.js';
import { meant, tabRow } from './tabs.js';

const make = (tag, props = {}, ...kids) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
};

let reviewReady = false;
/** ctx: { title(t), point?: Point & say over the page (the OS view's Whiteboard: web/review.js, Kriya's own) }. */
export async function mount(el, ctx) {
  const rv = ctx.point ? await import('../../review.js') : null; // Kriya's Point & say, only where it is asked for
  await Promise.race([setCanvasConfig(), new Promise((r) => setTimeout(r, 1500))]); // where canvas pages live
  let at = null;
  let live = null;
  const frames = new Map(); // item → { el, url }
  const tabs = tabRow({ label: 'Canvas', find: 'Find a tab', many: 'tabs', pick: (id) => ((at = id), draw()), close: (id) => void api(`/api/canvas/${id}/close`, {}).catch((e) => say(e.message)) });
  const older = new Map(); // item → the older version the person looks at
  const newest = (item) => item.versions.at(-1)?.n ?? item.current;
  const chosen = (item) => (item.versions.some((v) => v.n === older.get(item.id)) ? older.get(item.id) : newest(item));
  const look = (n) => {
    const item = items().find((i) => i.id === at);
    if (n === newest(item)) older.delete(at);
    else older.set(at, n);
    draw();
  };
  const vers = tabRow({ label: 'Versions of this page', find: '', many: '', cls: 'ver', head: 'Versions', pick: look });
  vers.el.classList.add('versions');
  const bar = make('div', { className: 'item-line' });
  const body = make('div', { className: 'tab-body pages' });
  const root = make('div', { className: 'tabbed' }, tabs.el, vers.el, bar, body);
  root.classList.add('with-line');
  el.replaceChildren(root);
  const items = () => live?.state.canvas.items ?? [];
  const say = (t) => (note.textContent = t);
  const note = make('span', { className: 'line-note' });
  note.setAttribute('role', 'status');
  let pointBtn = null;
  if (ctx.point && !reviewReady) {
    reviewReady = true;
    rv.initReview({ api, toast: (t) => (ctx.toast ? ctx.toast(t) : say(t)), onSent: () => {}, focusPanel: () => tabs.focus() });
  }

  function draw() {
    const list = items();
    if (!list.some((i) => i.id === at)) at = list.find((i) => i.id === live.state.canvas.focus)?.id ?? list.at(-1)?.id ?? null;
    tabs.draw(list.map((i) => ({ id: i.id, name: i.title })), at);
    for (const [id, f] of frames) if (!list.some((i) => i.id === id)) f.el.remove(), frames.delete(id), older.delete(id);
    const item = list.find((i) => i.id === at);
    body.querySelector('.none')?.remove();
    ctx.title(item?.title ?? '');
    root.classList.toggle('empty-tabs', !item);
    const many = !!item && item.kind !== 'tool' && item.versions.length > 1;
    vers.el.hidden = !many;
    vers.draw(many ? item.versions.map((v) => ({ id: v.n, name: `Version ${v.n}${v.n === newest(item) ? ', newest' : ''}`, title: `Version ${v.n}${v.note ? `: ${v.note}` : ''}` })).reverse() : [], many ? chosen(item) : null);
    if (!item) return void (review(null), body.append(make('p', { className: 'none', textContent: ctx.empty ?? 'Nothing is open on the canvas. What Kriya puts there shows here too.' })));
    page(item);
    for (const [id, f] of frames) f.el.hidden = id !== at;
    line(item);
    review(item);
  }
  // Point & say over the page on the screen: only its newest version (a review is about what Kriya made last).
  function review(item) {
    if (!ctx.point) return;
    const f = frames.get(item?.id);
    const can = !!item && f?.el.tagName === 'IFRAME' && chosen(item) === item.current && !root.hidden;
    if (can) rv.attachReview(body, { el: f.el, itemId: item.id, url: f.url }, item);
    else rv.detachReview();
    if (pointBtn) {
      pointBtn.disabled = !can;
      pointBtn.title = can ? 'Point & say: pin what should change and say it' : item && chosen(item) !== item.current ? 'Point at the newest version' : 'Nothing to point at';
    }
  }
  function page(item) {
    const v = item.versions.find((x) => x.n === chosen(item));
    const url = viewable(v?.url ?? item.url);
    const blocked = item.kind === 'url' ? v?.frameBlocked : null;
    const key = blocked ? `blocked:${url}` : url;
    const old = frames.get(item.id);
    if (old?.url === key) return;
    let f;
    if (blocked) {
      const a = make('a', { href: url, target: '_blank', rel: 'noopener', textContent: 'Open in a new tab' });
      f = make('div', { className: 'none' }, make('p', { textContent: `This site can’t show here: ${blocked}.` }), a);
      f.classList.replace('none', 'site-card');
    } else {
      f = make('iframe', { allow: FRAME_ALLOW, title: item.title });
      loadFrame(f, url);
      f.addEventListener('load', () => greet(f));
    }
    body.append(f);
    frames.set(item.id, { el: f, url: key });
    if (!old) return;
    // The page before stays until the new one is there.
    const gone = () => old.el.remove();
    f.addEventListener('load', gone, { once: true });
    setTimeout(gone, blocked ? 0 : 4000);
  }
  let lineKey = '';
  function line(item) {
    const a = item.approval?.status === 'pending' ? item.approval : null;
    const old = chosen(item) !== newest(item);
    const key = JSON.stringify([item.id, old, a?.id, !!ctx.point]);
    if (key === lineKey) return;
    lineKey = key;
    note.textContent = '';
    const kids = [];
    if (a) {
      const drawn = performance.now();
      const b = (label, decision, look) => make('button', {
        type: 'button', className: `btn small ${look}`, textContent: label,
        // Only the person's own click, and not one that was meant for what was there before.
        onclick: (e) => trusted(e) && performance.now() - drawn > 400 && void api(`/api/approvals/${a.id}`, { decision, comment: '' }).catch((x) => say(x.message)),
      });
      kids.push(make('span', { className: 'q', textContent: `Approval needed: ${a.title}` }));
      // Nobody approves the newest version while an older one is on the screen.
      if (old) kids.push(make('button', { type: 'button', className: 'btn small go', textContent: 'Show the newest version', onclick: () => look(newest(item)) }));
      else kids.push(b('Approve', 'approve', 'go'), b('Request changes', 'changes', ''));
    }
    if (ctx.point) {
      pointBtn ??= rv.pointButton();
      kids.push(pointBtn);
    }
    bar.replaceChildren(...kids, note);
    root.classList.toggle('with-line', kids.length > 0);
  }

  // A page's own Approve button can't decide (server/panelauth.ts): the line above the page does.
  const onMessage = (e) => {
    const d = e.data;
    if (d?.upa !== 'decide' || typeof d.rid !== 'string') return;
    if (![...frames.values()].some((f) => f.el.contentWindow === e.source)) return;
    say('Press Approve or Request changes here.');
    e.source.postMessage({ upa: 'decide:result', rid: d.rid, error: 'the user decides above the page' }, '*');
  };
  addEventListener('message', onMessage);
  onCanvasOrigin((where) => {
    for (const [id, f] of frames) if (/\/_c\//.test(f.el.getAttribute?.('src') ?? '') && !f.el.src.startsWith(where)) f.el.remove(), frames.delete(id);
    if (live) draw();
  });
  live = await watch((what, e) => {
    if (!live && what !== 'all') return;
    if (what === 'canvas.state') return void frames.get(e.itemId)?.el.contentWindow?.postMessage({ upa: 'state', itemId: e.itemId, state: e.state, from: e.from }, '*');
    if (live && (what === 'all' || what === 'canvas')) draw();
  });
  draw();
  return {
    shown(on) {
      root.hidden = !on; // not drawn while another app is on the screen; the pages stay loaded
      if (ctx.point) review(items().find((i) => i.id === at));
    },
    focus: () => tabs.focus(),
    tab(said) {
      const id = meant(items().map((i) => ({ id: i.id, name: i.title })), said);
      if (id) (at = id), draw();
      return !!id;
    },
    at: () => at,
    close() {
      if (ctx.point) rv.detachReview();
      live.stop();
      removeEventListener('message', onMessage);
    },
  };
}
