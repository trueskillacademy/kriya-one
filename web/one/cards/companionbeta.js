// "Companion (Beta)" in Settings → Devices → Machines, under Desktop control: on and off (server/companion.ts).
import { chip } from '../../kit/kit.js';
import { api } from '../core.js';
import { busy, h } from '../ui.js';

export function companionSection(on, { refresh, tell }) {
  const toggle = (e) => busy(e.target, async () => {
    const next = e.target.checked;
    try {
      await api('/api/one/companion', { on: next });
      await refresh();
      tell(`Companion (Beta) is ${next ? 'on' : 'off'}.`, 'ok');
    } catch (err) {
      e.target.checked = !next;
      tell(err.message, 'err');
    }
  });
  return h(
    'section',
    { class: 'db-card', 'data-companion-beta': on ? 'on' : 'off', 'aria-label': 'Companion (Beta)' },
    h('div', { class: 'db-head' }, h('div', { class: 'db-title-wrap' }, h('h3', { class: 'db-title' }, 'Companion'), chip('Beta', 'info')), chip(on ? 'On' : 'Off', on ? 'ok' : 'neutral', { dot: on })),
    h('p', { class: 'small db-desc' }, 'A small window that listens while it is open and works on this computer. Say what you want, add to it while it works, or say stop.'),
    h('p', { class: 'small muted db-never' }, 'It asks before it sends, pays or deletes anything. You can say yes to sending; paying and deleting need a click. To work in your apps it also needs Desktop control.'),
    h('label', { class: 'choice db-switch' },
      h('input', { type: 'checkbox', name: 'companion-beta', 'aria-label': 'Companion (Beta)', checked: on, onchange: toggle }),
      h('b', {}, `Companion (Beta): ${on ? 'on' : 'off'}`)),
  );
}
