// KH1 (0.4.15): Kriya Host updates itself along with Kriya One (server/hosts/hostupdate.ts). Per machine (its row,
// its dialog's Overview and Actions): the Kriya Host version, the latest, the status (up to date / updating / waiting
// for idle / failed and why / update by hand with the command) and Update now. On the Machines card: the switch
// "Keep Kriya Host up to date automatically" and, when a failure paused the rollout, why and Resume.
import { button, chip } from '../../kit/kit.js';
import { copyBtn, h } from '../ui.js';

// state → [the chip's words, its tone]
export const UPDATE_STATUS = {
  'up-to-date': ['Up to date', 'ok'],
  updating: ['Updating', 'info'],
  'waiting-back': ['Waiting for it to come back', 'warn'],
  queued: ['Update queued', 'neutral'],
  'waiting-idle': ['Waiting for idle', 'neutral'],
  'waiting-online': ['Updates when online', 'neutral'],
  paused: ['Update paused', 'warn'],
  failed: ['Update failed', 'down'],
  manual: ['Update by hand', 'warn'],
  off: ['Update available', 'warn'],
  unknown: ['Version unknown', 'neutral'],
  dev: ['Development build', 'warn'],
};
/** "v0.5.11"; a development build's own name as it is ("dev", a commit; KH2). */
export const ver = (mc) => (/^\d/.test(mc.info.version) && mc.update?.state !== 'dev' ? `v${mc.info.version}` : mc.info.version);
/** The machine's row: which Kriya Host it runs, and the version it goes to. */
export const hostLine = (mc) =>
  mc.update?.state === 'dev' ? 'Kriya Host, development build' : mc.update && !['up-to-date', 'unknown'].includes(mc.update.state) ? `Kriya Host ${ver(mc)} → v${mc.update.latest}` : `Kriya Host ${ver(mc)}`;

/** The update's status chip; with quiet, nothing while it is up to date (the row stays calm). */
export function updateChip(mc, { quiet = false } = {}) {
  const u = mc.update;
  if (!u || (quiet && (u.state === 'up-to-date' || u.state === 'unknown'))) return null;
  const [words, tone] = UPDATE_STATUS[u.state] ?? [u.state, 'neutral'];
  const label = u.state === 'waiting-back' ? `Waiting for ${mc.label}` : words;
  return h('span', { 'data-update-badge': u.state }, chip(label, tone, { dot: true, icon: u.state === 'updating' ? 'refresh-cw' : u.state === 'failed' || u.state === 'manual' ? 'triangle-alert' : undefined, title: u.reason ?? '' }));
}

/** "v0.4.12 · latest v0.4.14" (the Overview's line). */
export const versionLine = (mc) => {
  const u = mc.update;
  const v = mc.info?.version ? ver(mc) : 'Not reported';
  if (u?.state === 'dev') return `${v} (development build)${u.offer ? ` · latest published v${u.offer.version}` : ''}`;
  return u && u.state !== 'up-to-date' && u.latest ? `${v} · latest v${u.latest}` : v;
};

/** The Actions tab's Kriya Host card. updateHost(mc, say) is the card's Update now. */
export function updateCard(mc, updateHost, say) {
  const u = mc.update ?? { state: 'unknown', latest: null, reason: null, warning: null, command: null };
  const can = !!u.canUpdateNow;
  const dev = u.state === 'dev';
  const down = dev && !!u.offer?.warning;
  const why = dev && mc.online ? (u.offer ? 'Run the command on the machine' : 'The latest published version can’t be read now') : u.state === 'waiting-back' ? `Waiting for ${mc.label} to come back` : !mc.online ? `${mc.label} is offline: it is updated when it reconnects` : u.state === 'updating' ? 'Being updated' : u.state === 'up-to-date' ? 'Already the latest Kriya Host' : u.state === 'manual' ? 'Run the command on the machine' : '';
  return h(
    'div',
    { class: 'mc-action-card mc-update-card', 'data-host-update': mc.id, 'data-update-state': u.state },
    h(
      'div',
      { class: 'mc-action-text' },
      h('span', { class: 'row', style: 'gap:8px;align-items:center;flex-wrap:wrap' }, h('b', {}, 'Kriya Host'), updateChip(mc)),
      h('span', { class: 'small', 'data-update-versions': '' }, dev ? `This machine: ${ver(mc)} · Latest published: ${u.offer ? `v${u.offer.version}` : 'not known now'}` : `This machine: ${mc.info?.version ? ver(mc) : 'not reported'} · Latest: ${u.latest ? `v${u.latest}` : '—'}${u.portalLatest && u.portalLatest !== u.latest ? ` (the Kriya portal has v${u.portalLatest})` : ''}`),
      u.reason ? h('span', { class: `small${u.state === 'failed' ? ' mc-update-failed' : dev ? '' : ' muted'}`, 'data-update-reason': '' }, u.state === 'failed' ? `Update failed: ${u.reason}` : u.reason) : null,
      down ? h('span', { class: 'small note', style: 'color:var(--ts-text)', role: 'note', 'data-update-downgrade': u.offer.change }, u.offer.warning) : null,
      u.warning ? h('span', { class: 'small note', role: 'note', 'data-update-warning': '' }, u.warning) : null,
      u.command ? h('div', { class: 'row', style: 'gap:6px' }, h('div', { class: 'url', style: 'flex:1 1 240px', 'data-update-command': '' }, u.command), copyBtn(u.command)) : null,
    ),
    button({ label: dev && u.offer ? `${u.offer.change === 'older' ? 'Downgrade to' : 'Install'} v${u.offer.version}` : u.state === 'failed' ? 'Try again' : 'Update now', size: 'sm', variant: u.state === 'up-to-date' || down ? undefined : 'primary', icon: 'refresh-cw', disabled: !can, title: can ? `Install Kriya Host ${u.latest ?? ''} on ${mc.label} now` : why, attrs: { name: 'machine-update-host', 'aria-label': `Update Kriya Host on ${mc.label} now` }, onClick: updateHost(mc, say) }),
  );
}

/** The Machines card's section: the switch, and the paused rollout (why, Resume). */
export function updatesSection(M, { toggle, resume }) {
  const r = M.updates ?? {};
  const behind = M.machines.filter((x) => x.update && !['up-to-date', 'unknown', 'dev'].includes(x.update.state)).length;
  return [
    h('h3', {}, 'Kriya Host updates'),
    h(
      'label',
      { class: 'choice' },
      h('input', { type: 'checkbox', name: 'host-auto-update', checked: M.settings.autoUpdateHost !== false, onchange: toggle('autoUpdateHost') }),
      h('span', { style: 'display:grid;gap:2px' }, h('b', {}, 'Keep Kriya Host up to date automatically'), h('span', { class: 'muted small', style: 'font-weight:400' }, `When this Kriya One is newer (now v${r.target ?? '?'}), each machine gets the same Kriya Host from the Kriya portal, checksum-checked: only while it runs no jobs, one machine at a time, and one that doesn’t come back is rolled back. Off: use Update now on a machine.`)),
    ),
    r.paused
      ? h(
          'div',
          { class: 'note mc-updates-paused', role: 'alert', 'data-updates-paused': r.paused.machine },
          h('span', {}, h('b', {}, 'Automatic updates are paused. '), `The update on ${r.paused.label} failed: ${r.paused.reason}`),
          button({ label: 'Resume updates', size: 'sm', icon: 'play', attrs: { name: 'host-updates-resume' }, onClick: resume }),
        )
      : null,
    r.waiting && !r.paused
      ? h(
          'div',
          { class: 'note mc-updates-paused', role: 'status', 'data-updates-waiting': r.waiting.machine },
          h('span', {}, h('b', {}, `Waiting for ${r.waiting.label}. `), 'It went offline during its update; the other machines wait until it is back.'),
          button({ label: 'Update the others now', size: 'sm', icon: 'play', attrs: { name: 'host-updates-resume' }, onClick: resume }),
        )
      : null,
    r.portalError && behind ? h('p', { class: 'small muted', 'data-updates-portal': '' }, `Waiting for the Kriya portal: ${r.portalError}.`) : null,
  ];
}
