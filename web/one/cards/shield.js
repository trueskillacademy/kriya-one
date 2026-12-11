// SET2 Safety Shield: one picture of how the assistant is protected. Advanced › Safety Shield › Overview draws a ring of
// four parts (the fence round commands, folder access on your computers, the network commands get, risky admin
// actions) with a row each that links into its setting; Express › Password & safety › Safety shows only the verdict
// ("Your assistant is protected" or "1 safety setting is off"). Read-only: every switch stays in its own card.
import { M, modeOf, S } from '../state.js';
import { h, live, pill, svg, visualCard } from '../ui.js';
import { jailState } from './security.js';

/** The four parts and how many are on → { rows: [{ id, name, plain, ok, state, href }], on, off, total }. */
export function shieldOf() {
  // W2 (S8): natively jailState() reports the OS guard (bubblewrap / sandbox-exec / kriya-win-guard), not a container jail.
  const j = jailState(S?.jail);
  const ns = S?.nativeSecurity;
  const machines = M?.machines ?? [];
  const unguarded = machines.filter((m) => m.guard?.state && m.guard.state !== 'guarded');
  const rows = [
    { id: 'fence', name: 'Command fence', plain: 'Commands it runs are fenced in', ok: j.state === 'on', state: j.state === 'on' ? (ns?.native ? j.label.replace(/^Protection: /, '') : 'On') : j.state === 'unavailable' ? 'Not available on this computer' : 'Off', href: '#settings/shield/jail' },
    { id: 'folders', name: 'Folder access', plain: 'Helpers on your other computers see only their own folder', ok: !unguarded.length, state: machines.length ? (unguarded.length ? `${unguarded.length} of ${machines.length} computers open` : `All ${machines.length} computers guarded`) : 'No other computers', href: '#settings/computers/map' },
    // W2 (S8): on this computer the network part is the egress proxy (server/egressproxy.ts, S.nativeSecurity.egress).
    ns?.native
      ? { id: 'network', name: 'Network for commands', plain: 'Commands go out through Kriya’s guarded network door', ok: !!ns.egress?.on, state: ns.egress?.on ? 'Guarded' : 'Not guarded', href: '#settings/shield/jail' }
      : { id: 'network', name: 'Network for commands', plain: 'Commands can’t reach Kriya’s own private parts', ok: !S?.jailNet?.full, state: S?.jailNet?.full ? 'Fully open' : 'Websites only', href: '#settings/shield/jail' },
    { id: 'admin', name: 'Admin actions', plain: 'Risky admin actions always ask you first', ok: !M?.settings?.autoAllow, state: M?.settings?.autoAllow ? 'Allowed without asking' : 'Always ask', href: '#settings/computers/map' },
  ];
  const on = rows.filter((r) => r.ok).length;
  return { rows, on, off: rows.length - on, total: rows.length };
}

/** The ring: four arcs, green when on and amber when off (colours by class: settings.css .dg). */
function ring(rows) {
  const cx = 90;
  const cy = 90;
  const r = 66;
  const gap = 0.12;
  const arc = (i) => {
    const a0 = -Math.PI / 2 + (i * Math.PI) / 2 + gap / 2;
    const a1 = a0 + Math.PI / 2 - gap;
    const p = (a) => `${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`;
    return `M ${p(a0)} A ${r} ${r} 0 0 1 ${p(a1)}`;
  };
  const on = rows.filter((x) => x.ok).length;
  return svg('svg', { class: 'dg dg-shield', viewBox: '0 0 180 180', role: 'img', 'aria-label': `Safety Shield: ${on} of ${rows.length} parts on` },
    rows.map((x, i) => svg('path', { class: `ring ${x.ok ? 'r-ok' : 'r-warn'}`, d: arc(i), 'data-ring': x.id })),
    svg('path', { class: 'shield', d: 'M90 58 L114 68 L114 92 C114 108 103 118 90 124 C77 118 66 108 66 92 L66 68 Z' }),
    svg('text', { class: 'on-brand', x: 90, y: 97, 'text-anchor': 'middle' }, `${on}/${rows.length}`));
}

export function shieldCard() {
  const $card = h('section', { class: 'card', 'data-shield': '' });
  const draw = () => {
    const s = shieldOf();
    const express = modeOf() === 'express';
    $card.dataset.shieldOn = String(s.on);
    if (express) {
      $card.replaceChildren(
        h('h2', {}, 'Safety'),
        h('p', { class: 'shield-verdict', 'data-shield-verdict': s.off ? 'off' : 'ok' }, s.off ? pill('warn', `${s.off} safety setting${s.off === 1 ? ' is' : 's are'} off`) : pill('ok', 'Your assistant is protected ✓')),
        h('ul', { class: 'shield-rows' }, s.rows.map((x) => h('li', { 'data-shield-row': x.id }, pill(x.ok ? 'ok' : 'warn', x.ok ? 'On' : 'Off'), h('span', {}, x.plain)))),
        s.off ? h('p', { class: 'muted small' }, 'A technical person can look at this under Advanced › Safety Shield.') : null,
      );
      return;
    }
    $card.replaceChildren(...[
      ...visualCard({ key: 'shield', title: 'Safety Shield', sub: 'Four parts protect your passwords, files and computers from what the assistant and its helpers run.', svg: ring(s.rows) },
        h('ul', { class: 'shield-rows adv' }, s.rows.map((x) =>
          h('li', { 'data-shield-row': x.id }, pill(x.ok ? 'ok' : 'warn', x.ok ? 'On' : 'Check'), h('span', {}, h('b', {}, x.name), h('span', { class: 'muted small' }, ` · ${x.state}`)), h('a', { href: x.href, class: 'small' }, 'Open ›')))),
        h('p', { class: 'small shield-links' }, 'Also here: ', h('a', { href: '#settings/shield/secrets' }, 'Keys for tools'), ' · ', h('a', { href: '#settings/shield/vault' }, 'Saved website logins'), ' · ', h('a', { href: '#settings/shield/codes' }, 'Login codes'), ' · ', h('a', { href: '#settings/computers/map' }, 'Folder access per computer'))).children,
    ]);
  };
  draw();
  return live($card, draw);
}
