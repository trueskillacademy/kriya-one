// Settings → Look → OS view or Classic: which of the two Kriya opens in, and the way over. The same card in both views; from
// the OS view the way to Classic is the desktop's own (place.toClassic, web/universe/panels/settings.js), which asks about
// running work first.
import { icon } from '../../icons.js';
import { api } from '../core.js';
import { place } from '../place.js';
import { h, msg, say } from '../ui.js';

const VIEWS = [
  { id: 'os', icon: 'layout-grid', name: 'OS view', text: 'A desktop with apps. Kriya works in them with you.' },
  { id: 'classic', icon: 'message-circle', name: 'Classic', text: 'Chat on the left, results on the right.' },
];

const desk = window.kriyaDesktop?.universe ?? null;
const keep = (view) => api('/api/os/desk/view', { view });
// This page is the one in the window and the app's menu switched to the OS view (desktop/universewin.mjs).
if (location.pathname === '/setup') desk?.onKeep?.((view) => void keep(view).catch(() => {}));

export function viewCard() {
  const $m = msg();
  let busy = false;
  async function pick(view) {
    if (busy) return;
    busy = true;
    say($m, '');
    try {
      if (view === 'classic' && place.toClassic) await place.toClassic();
      else await keep(view);
      if (view === 'os' && !place.toClassic) desk ? await desk.open() : (location.href = '/universe');
      await mark();
    } catch (e) {
      say($m, `That did not work: ${e.message}`, 'err');
    }
    busy = false;
  }
  const buttons = VIEWS.map((v) => h('button', { type: 'button', class: 'vw-pick', 'data-view': v.id, 'aria-pressed': 'false', onclick: () => void pick(v.id) }, icon(v.icon), h('span', {}, h('b', {}, v.name), h('span', { class: 'small muted' }, v.text)), icon('check')));
  const show = (view) => buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  const mark = () => api('/api/os/desk/state').then((r) => show(r.view));
  void mark().catch(() => {});
  return h('section', { class: 'card', id: 'view', 'data-card': 'view' },
    h('h2', {}, 'OS view or Classic'),
    h('p', { class: 'muted small' }, 'Kriya opens in the one you choose, on all your devices. Your work and your chat are the same in both.'),
    h('div', { class: 'vw-two', role: 'group', 'aria-label': 'OS view or Classic' }, buttons),
    $m);
}
