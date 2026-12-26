// The OS view (Experimental) in Settings → Devices → Machines, under Companion: on and off (server/universe.ts). Its visible
// name comes from the server (server/universeapps.ts NAME). u: { on, name }
import { chip } from '../../kit/kit.js';
import { api } from '../core.js';
import { busy, h } from '../ui.js';

export function universeSection(u, { refresh, tell }) {
  const { on, name } = u;
  const toggle = (e) => busy(e.target, async () => {
    const next = e.target.checked;
    try {
      await api('/api/one/universe', { on: next });
      await refresh();
      tell(`${name} (Experimental) is ${next ? 'on' : 'off'}.`, 'ok');
    } catch (err) {
      e.target.checked = !next;
      tell(err.message, 'err');
    }
  });
  return h(
    'section',
    { class: 'db-card', 'data-universe-beta': on ? 'on' : 'off', 'aria-label': `${name} (Experimental)` },
    h('div', { class: 'db-head' }, h('div', { class: 'db-title-wrap' }, h('h3', { class: 'db-title' }, name), chip('Experimental', 'info')), chip(on ? 'On' : 'Off', on ? 'ok' : 'neutral', { dot: on })),
    h('p', { class: 'small db-desc' }, 'A full screen of small apps that you and Kriya work in together. Type or say what you want done, and watch it happen.'),
    h('p', { class: 'small muted db-never' }, 'It asks before it sends, pays or deletes anything. Stop ends the work at once, and one Undo takes back a whole request. The microphone is off until you turn it on.'),
    h('label', { class: 'choice db-switch' },
      h('input', { type: 'checkbox', name: 'universe-beta', 'aria-label': `${name} (Experimental)`, checked: on, onchange: toggle }),
      h('b', {}, `${name} (Experimental): ${on ? 'on' : 'off'}`)),
  );
}
