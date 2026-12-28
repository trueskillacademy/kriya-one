// The worker strip above the message box: Classic's own (web/app/worker-strip-view.js, its model, markup and styles), on a
// phone in the chat and on a computer in Kriya's window at a side. There is one of them, and it stands where it is seen.
import { h } from '/ui/app/dom.js';
import { buildStripItems } from '/ui/app/worker-strip-model.js';
import { workerStrip } from '/ui/app/worker-strip-view.js';
import { hydrateIcons } from '/ui/icons.js';
import { borrowStyles } from './borrow.js';

/** Has this form of Kriya's window room for it? Only the small window and the icon have none. */
export const hasStrip = (form) => form !== 'float' && form !== 'mini';

let one = null;
export const stripFor = (desk) => (one ??= makeStrip(desk));

function makeStrip(desk) {
  const box = h('div', { class: 'kw-ws', hidden: true });
  let feed = null;
  let view = null;
  let loading = null;
  const source = () => ({ workers: feed?.workers ?? [], hostWorkers: feed?.hostWorkers });

  /** Its parts come from Classic's page, once there is a worker to show. */
  async function load() {
    const [html] = await Promise.all([
      fetch('/ui/index.html').then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`)))),
      borrowStyles('/ui/style.css', ['button', '.icon', '[data-icon]', '.worker-strip', '.ws-', '.status-chip', '.host-badge'], { under: '.kw-ws', vars: /^--(mono|sans|eng-.+|gem-fill)$/ }),
    ]);
    const page = new DOMParser().parseFromString(html, 'text/html');
    box.replaceChildren(...['worker-strip', 'worker-popover', 'worker-overflow-popover'].map((id) => document.adoptNode(page.getElementById(id))));
    hydrateIcons(box);
    view = workerStrip({
      root: box, source, open, tapOpens: true,
      openAll: () => desk.openApp('workforce'),
      selected: (item) => desk.front()?.id === 'workforce' && desk.front().title === item.name,
    });
  }
  function open(item) {
    // A worker that has not begun: its question stands in the conversation above.
    const ask = item.kind === 'approval' ? box.closest('.kw')?.querySelector(`[data-approval="${CSS.escape(item.id)}"]`) : null;
    if (!ask) return void desk.openApp('workforce', item.kind === 'approval' ? {} : { tab: item.id });
    ask.scrollIntoView({ block: 'center' });
    ask.querySelector('button')?.focus({ preventScroll: true });
  }

  /** before: the message box it stands above; null: nowhere now. */
  return function draw(now, before) {
    feed = now;
    if (!before) return view?.hide(), box.remove();
    if (before.previousElementSibling !== box) view?.hide(), before.before(box);
    if (view) view.draw(), (box.hidden = box.firstElementChild.hidden);
    else if (buildStripItems(source()).length) loading ??= load().then(() => box.isConnected && draw(feed, box.nextElementSibling), (e) => (console.warn('the worker strip did not load', e), setTimeout(() => (loading = null), 5000)));
  };
}
