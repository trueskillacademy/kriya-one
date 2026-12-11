// SET2 At a glance: plain status tiles, each opening its area. Express: your AI, voice, phone access, safety and the
// version, and one banner when something only Advanced shows needs a look (a computer short of memory, a service down,
// the disk nearly full). Advanced adds the technical tiles: computers, services, automations and skills.
import { api } from '../core.js';
import { M, modeOf, S, setM } from '../state.js';
import { patch } from '../../kit/live.js';
import { h, live, pill } from '../ui.js';
import { engineOf } from './engine.js';
import { shieldOf } from './shield.js';

const NAMES = { claude: 'Claude', codex: 'ChatGPT', agy: 'Gemini', local: 'Your own model' };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What only Advanced shows and needs a look now: [{ text, href }]. */
export function attention() {
  const out = [];
  const down = (S.services ?? []).filter((x) => x.enabled && x.lastCheck && !x.lastCheck.ok);
  if (down.length) out.push({ text: `${plural(down.length, 'add-on service')} not answering`, href: '#settings/engines/services' });
  for (const mc of M?.machines ?? []) {
    if (mc.online && mc.health?.status === 'critical') out.push({ text: `${mc.label} is working too hard`, href: '#settings/computers/map' });
  }
  if (S.network?.disk?.warn) out.push({ text: 'The disk is nearly full', href: '#settings/remote/network' });
  return out;
}

/** The tiles for a mode: [{ id, kicker, status, kind, href, tech? }]. */
export function glanceTiles(mode = modeOf()) {
  const e = engineOf();
  const sh = shieldOf();
  const voiceOn = S.voice.effective !== 'off';
  const adv = mode === 'advanced';
  const tiles = [
    { id: 'ai', kicker: 'Your AI', status: e ? `${NAMES[e.id] ?? e.label}${e.id === 'local' || e.signedIn ? ' · signed in' : ' · not signed in'}` : 'Not chosen yet', kind: e && (e.id === 'local' || e.signedIn) ? 'ok' : 'warn', href: '#settings/signins/accounts' },
    { id: 'voice', kicker: 'Voice', status: voiceOn ? 'On' : 'Off', kind: voiceOn ? 'ok' : 'off', href: adv ? '#settings/voice/voice' : '#settings/voice/basics' },
    { id: 'phone', kicker: 'Phone access', status: S.https.mode === 'off' ? 'Off' : 'On', kind: S.https.mode === 'off' ? 'off' : 'ok', href: adv ? '#settings/remote/https' : '#settings/devices/https' },
    { id: 'safety', kicker: 'Safety', status: sh.off ? `${plural(sh.off, 'setting')} off` : 'Protected', kind: sh.off ? 'warn' : 'ok', href: adv ? '#settings/shield/overview' : '#settings/safety/shield' },
    { id: 'version', kicker: 'Version', status: `Kriya ${S.oneVersion ?? ''}`.trim(), kind: 'off', href: adv ? '#settings/system/version' : '#settings/updates/version' },
  ];
  if (adv) {
    const online = (M?.machines ?? []).filter((m) => m.online).length;
    const down = (S.services ?? []).filter((x) => x.enabled && x.lastCheck && !x.lastCheck.ok).length;
    tiles.push(
      { id: 'computers', tech: true, kicker: 'Computers', status: M ? `${online} of ${M.machines.length} online` : 'Checking…', kind: !M || !M.machines.length || online ? 'ok' : 'warn', href: '#settings/computers/map' },
      { id: 'services', tech: true, kicker: 'Services', status: `${plural((S.services ?? []).length, 'service')}${down ? ` · ${down} down` : ''}`, kind: down ? 'warn' : 'ok', href: '#settings/engines/services' },
      { id: 'automations', tech: true, kicker: 'Automations', status: plural(S.automations?.length ?? 0, 'automation'), kind: 'off', href: '#settings/work/automations' },
      { id: 'skills', tech: true, kicker: 'Skills', status: plural(S.skills?.skills?.length ?? S.skills?.count ?? 0, 'skill'), kind: 'off', href: '#settings/work/skills' },
    );
  }
  return tiles;
}

export function glanceCard() {
  const $card = h('section', { class: 'card glance-card' });
  const draw = () => {
    const mode = modeOf();
    const need = attention();
    patch($card, [
      h('h2', { 'data-key': 'glance-h' }, 'At a glance'),
      mode === 'express' && need.length
        ? h('div', { class: 'adv-banner', role: 'note', 'data-key': 'glance-attention', 'data-glance-attention': String(need.length) },
            h('span', {}, h('b', {}, need.length === 1 ? 'One thing needs a technical look' : `${need.length} things need a technical look`), `: ${need.map((x) => x.text).join(' · ')}.`),
            h('button', { type: 'button', class: 'small-btn primary', 'data-act': 'glance-open-advanced', onclick: () => dispatchEvent(new CustomEvent('one:mode', { detail: { mode: 'advanced', to: need[0].href } })) }, 'Open in Advanced'))
        : null,
      h('ul', { class: 'glance', 'data-key': 'glance-tiles', 'aria-label': 'Status' },
        glanceTiles(mode).map((t) =>
          h('li', { 'data-key': `g-${t.id}` },
            h('a', { class: `gtile${t.tech ? ' tech' : ''}`, href: t.href, 'data-glance': t.id },
              h('span', { class: 'gk' }, t.kicker),
              h('b', { class: 'gs' }, t.status),
              pill(t.kind, t.kind === 'ok' ? 'Good' : t.kind === 'warn' ? 'Needs a look' : 'Info'))))),
    ]);
  };
  draw();
  if (!M) api('/api/one/machines').then((v) => (setM(v), draw()), () => {});
  return live($card, draw);
}
