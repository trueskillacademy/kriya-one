// UI1 (0.4.12, the founder's frozen "Dialog (Main)" design): one machine joined with Kriya Host in a large modal
// dialog (the kit's dialog, size 'lg': showModal, Esc / the backdrop / Done / ✕ close it, the focus goes back to the row
// or the Guard button that opened it; a full-screen sheet on a phone). Tabs: Overview, Harnesses (install / uninstall
// with progress, EN1), Guard (HS1, machineguard.js), Engines (signed in, Computer control), Actions (Update Kriya
// Host, Allow sudo (NAT-HOST6), Remove). The Machines card (machines.js) reads /api/one/machines every 5 s and calls drawMachineDialog():
// the open dialog is patched in place (web/kit/live.js), so what is typed and the focus stay.
import { button, chip, confirm, dialog, statusDot, tabs, toggle } from '../../kit/kit.js';
import { patch } from '../../kit/live.js';
import { api } from '../core.js';
import { h, msg, say } from '../ui.js';
import { GUARD_STATUS, guardBadge, guardPanel } from './machineguard.js';
import { healthKvItems, healthWarningBanner, limitsSection } from './machinehealth.js';
import { canHostSignIn, closeMachineSignins, openMachineSignin } from './machinesignin.js';
import { updateCard, updateChip, versionLine } from './machineupdate.js';

const TERMINAL_HW = ['done', 'failed', 'blocked', 'stalled', 'stopped'];
export const runningOn = (hostWorkers, id) => (hostWorkers ?? []).filter((w) => w.machine === id && !TERMINAL_HW.includes(w.status));
export const osOf = (mc) => (mc.info ? `${mc.info.os}/${mc.info.arch}` : '');

/** "Active now" while it is connected, else when it was last seen ("Last seen 5 min ago"). */
export function seenText(mc) {
  if (mc.online) return 'Active now';
  if (!mc.lastSeen) return 'Never connected';
  const s = Math.max(0, (Date.now() - Date.parse(mc.lastSeen)) / 1000);
  const ago = s < 90 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
  return `Last seen ${ago}`;
}

let open = null; // { id, d, t, $top, panels: {id → div}, $dm, ctx }

/** The machine whose dialog is open (or null). */
export const openMachineId = () => open?.id ?? null;
export const closeMachineDialog = () => open?.d.close();

/**
 * Open the dialog of machine `id` on tab `tab`. ctx: mc(id) (the machine as last read), hostWorkers(), refresh(),
 * and the card's actions: harnessRow(mc, x, say), computerBox(mc, say), stopHw(w, say), updateHost(mc, say),
 * remove(mc, say), invoker(id, kind) (the element to give the focus back to when the one that opened it is gone).
 */
export function openMachineDialog(id, tab, ctx, kind = 'row') {
  if (open) return open.t.select(tab, { focus: true });
  const mc = ctx.mc(id);
  if (!mc) return;
  const titleId = `mc-dlg-title-${String(id).replace(/[^\w-]/g, '-')}`;
  const panels = Object.fromEntries(['overview', 'harnesses', 'guard', 'engines', 'actions'].map((k) => [k, h('div', { class: 'mc-dlg-panel', 'data-mc-panel': k })]));
  const t = tabs({
    label: `${mc.label} settings`,
    name: `mc-${id}`,
    selected: tab,
    tabs: [
      { id: 'overview', label: 'Overview', panel: panels.overview },
      { id: 'harnesses', label: 'Harnesses', panel: panels.harnesses },
      { id: 'guard', label: 'Guard', panel: panels.guard },
      { id: 'engines', label: 'Engines', panel: panels.engines },
      { id: 'actions', label: 'Actions', panel: panels.actions },
    ],
  });
  const $top = h('div', { class: 'mc-dlg-top' });
  // The tablist sits in the fixed head; its panels scroll in the body (the tabs' keys are on the tablist itself).
  const $tablist = t.querySelector('[role=tablist]');
  const $head = h('div', { class: 'mc-dlg-head' }, $top, $tablist);
  const $dm = msg();
  open = { id, d: null, t, $tablist, $top, panels, $dm, ctx, titleId };
  draw();
  // Leaving the page (the back button, a link elsewhere) closes it: it belongs to Settings → Devices.
  const away = () => open?.d?.close();
  addEventListener('hashchange', away);
  void dialog({
    size: 'lg',
    head: $head,
    labelledBy: titleId,
    body: t,
    note: h('span', { class: 'mc-dlg-note' }, $dm, h('span', { class: 'mc-dlg-hint' }, 'Changes apply immediately · Press ', h('kbd', { class: 'k-kbd' }, 'Esc'), ' to close')),
    actions: [{ label: 'Done', value: true }],
    onOpen: (d) => {
      d.classList.add('mc-dialog');
      d.dataset.machine = id;
      open.d = d;
    },
    focus: () => $tablist.querySelector('[role=tab][aria-selected=true]'),
    back: () => ctx.invoker(id, kind),
  }).then(() => {
    removeEventListener('hashchange', away);
    closeMachineSignins(id);
    open = null;
  });
}

/** Draw the open dialog again from the machine as last read (the card calls it after each read). */
export function drawMachineDialog() {
  if (!open) return;
  const mc = open.ctx.mc(open.id);
  if (!mc) {
    open.d?.close(); // removed (here or elsewhere)
    return;
  }
  draw();
}

function draw() {
  const { ctx, t, $tablist, panels, $top, $dm, titleId } = open;
  const mc = ctx.mc(open.id);
  const sayHere = (text, kind) => say($dm, text, kind);
  const inv = mc.harnessInventory ?? [];
  const installed = inv.filter((x) => x.installed);
  const engines = (mc.engines ?? []).filter((e) => e.found);
  const running = runningOn(ctx.hostWorkers(), mc.id);
  const g = mc.guard;
  const s = g?.settings;
  const close = () => open?.d?.close();

  patch($top, [
    h(
      'div',
      { class: 'mc-dlg-id' },
      h('div', { class: 'mc-dlg-title-row' }, statusDot(mc.online ? 'ok' : 'neutral', { pulse: mc.online }), h('h2', { id: titleId }, mc.label), osOf(mc) ? h('span', { class: 'mc-os' }, osOf(mc)) : null),
      h('span', { class: 'small muted', 'data-mc-status': '' }, [mc.online ? 'Online' : 'Offline', seenText(mc), mc.info?.version ? `Kriya Host v${mc.info.version}` : null].filter(Boolean).join(' · ')),
    ),
    h('div', { class: 'mc-dlg-top-right' }, guardBadge(mc), button({ label: `Close ${mc.label} settings`, variant: 'icon', icon: 'x', attrs: { name: 'dlg-close' }, onClick: close })),
  ]);
  t.setBadge('harnesses', inv.length ? `${installed.length}/${inv.length}` : null);
  t.setBadge('engines', engines.length || null);
  // The Guard tab's dot: the guard's colour.
  const gtab = $tablist.querySelector('[role=tab][data-tab=guard]');
  gtab.querySelector('.k-dot')?.remove();
  if (g) gtab.append(statusDot(GUARD_STATUS[g.state] ?? 'neutral'));

  // ---- Overview
  const extra = s ? s.rw.length + s.ro.length + s.blocked.length : 0;
  const gpu = mc.caps?.gpus?.length ? mc.caps.gpus.map((x) => `${x.name}${x.memMiB ? ` · ${Math.round(x.memMiB / 1024)} GB` : ''}`).join(', ') : 'None reported';
  const kv = (dt, dd, mono) => h('div', { class: 'mc-kv-item' }, h('dt', {}, dt), h('dd', { class: mono ? 'mono' : null }, dd));
  patch(panels.overview, [
    healthWarningBanner(mc),
    h(
      'div',
      { class: 'mc-ov-grid' },
      h(
        'div',
        { class: 'mc-ov-card' },
        h('div', { class: 'mc-ov-card-head' }, h('span', { class: 'mc-ov-card-title' }, 'Guard'), guardBadge(mc)),
        g ? h('p', { class: 'small muted' }, `${s.allowAll ? 'Every folder' : extra ? `${extra} extra ${extra === 1 ? 'folder' : 'folders'}${s.rw.includes('~') ? ' (the home folder among them)' : ''}` : 'Job folder only'} · key files hidden · full network and Docker`) : h('p', { class: 'small muted' }, 'No guard reported.'), // native-copy: allow (Docker on a joined Kriya Host machine)
        h('div', {}, button({ label: 'Edit the guard', size: 'sm', icon: 'sliders-horizontal', attrs: { name: 'dlg-to-guard' }, onClick: () => t.select('guard', { focus: true }) })),
      ),
      h(
        'div',
        { class: 'mc-ov-card' },
        h('div', { class: 'mc-ov-card-head' }, h('span', { class: 'mc-ov-card-title' }, 'Harnesses'), h('span', { class: 'small mono muted' }, `${installed.length} of ${inv.length} installed`)),
        h('p', { class: 'small muted' }, installed.length ? installed.map((x) => x.label).join(', ') : 'None installed yet'),
        h('div', {}, button({ label: 'Manage harnesses', size: 'sm', icon: 'download', attrs: { name: 'dlg-to-harnesses' }, onClick: () => t.select('harnesses', { focus: true }) })),
      ),
    ),
    h(
      'dl',
      { class: 'mc-kv-grid' },
      kv('Status', `${mc.online ? 'Online' : 'Offline'} · ${seenText(mc)}`),
      kv('Platform', osOf(mc) || 'Not reported', true),
      h('div', { class: 'mc-kv-item' }, h('dt', {}, 'Kriya Host'), h('dd', { class: 'mono', 'data-mc-host-version': '' }, versionLine(mc), ' ', updateChip(mc))),
      kv('GPU', gpu),
      kv('Docker', mc.caps?.docker ? 'Available' : 'Not detected'),
      ...healthKvItems(mc, kv),
      kv('Machine ID', mc.id, true),
    ),
    limitsSection(mc, { refresh: ctx.refresh, say: sayHere }),
    mc.ready ? h('p', { class: 'small note' }, mc.ready) : null,
    running.length
      ? h(
          'div',
          { class: 'mc-active-workers' },
          h('span', { class: 'small' }, h('b', {}, `Running host workers on ${mc.label}`)),
          running.map((w) =>
            h(
              'div',
              { class: 'mc-worker-item', 'data-key': `hw-${w.id}` },
              h('div', { style: 'display:grid;gap:2px;min-width:0' }, h('span', { class: 'small' }, h('b', {}, w.name), ' ', chip(w.status, 'info', { dot: true })), h('span', { class: 'small muted' }, [w.harnessLabel, w.progress?.at(-1)?.text].filter(Boolean).join(' · '))),
              button({ label: 'Stop', size: 'sm', icon: 'circle-stop', attrs: { name: 'hw-stop', 'aria-label': `Stop ${w.name}` }, onClick: ctx.stopHw(w, sayHere) }),
            ),
          ),
        )
      : h('p', { class: 'small muted' }, `No host worker running on ${mc.label}.`),
  ]);

  // ---- Harnesses
  patch(panels.harnesses, [
    h('div', { class: 'mc-subhead' }, h('h3', { class: 'mc-subhead-title' }, `Harnesses on ${mc.label}`), h('span', { class: 'small mono muted' }, `${installed.length} of ${inv.length} installed`)),
    h('p', { class: 'small muted' }, 'Agent programs host workers run on, using your model endpoint or their own signed-in account.'),
    inv.length ? h('ul', { class: 'mc-h-list', 'data-machine-inventory': mc.id }, inv.map((x) => ctx.harnessRow(mc, x, sayHere))) : h('p', { class: 'small muted' }, mc.engines?.length ? 'This Kriya Host reports no harnesses to install: update it.' : 'Not reported yet (an older Kriya Host, or it is checking).'),
    mc.harnesses?.length
      ? h('p', { class: 'row small', style: 'gap:4px;flex-wrap:wrap;align-items:center', 'data-machine-harnesses': mc.id }, h('span', { class: 'muted' }, 'Runs host workers on:'), mc.harnesses.map((x) => h('span', { class: `pill${x.ok && !x.note ? ' ok' : ''}`, 'data-machine-harness': x.id, 'data-ok': x.ok ? '1' : '0', title: x.ok ? x.note || `Host workers with harness ${x.id} run here` : x.why || '' }, `${x.ok ? (x.note ? '⚠' : '✓') : '✗'} ${x.label}${x.note ? ' (no sandbox here)' : ''}`)))
      : null,
  ]);

  // ---- Guard
  patch(panels.guard, [
    h('div', { class: 'mc-subhead' }, h('h3', { class: 'mc-subhead-title' }, 'Guard'), guardBadge(mc)),
    ...guardPanel(mc, { refresh: ctx.refresh, say: sayHere, updateHost: ctx.updateHost(mc, sayHere), now: () => ctx.mc(mc.id)?.guard?.settings }),
  ]);

  // ---- Engines
  const engine = (e) => {
    const canSign = canHostSignIn(e.id) && e.signedIn !== true && mc.online;
    return h(
      'span',
      { class: 'mc-eng-item', 'data-key': `mc-eng-${mc.id}-${e.id}` },
      h('span', { class: `pill${e.signedIn ? ' ok' : ''}`, 'data-machine-engine': e.id, title: e.models?.length ? `Models: ${(e.modelInfo?.map((m) => m.label) ?? e.models).join(', ')}` : '' }, `${e.signedIn ? '✓' : '·'} ${e.label}${e.version ? ` ${e.version}` : ''} · ${e.signedIn ? 'signed in' : e.signedIn === false ? 'not signed in' : ['opencode', 'pi', 'qwen'].includes(e.id) ? 'on a model endpoint' : 'not checked'}${e.models?.length ? ` · ${e.models.length} models` : ''}`),
      canSign
        ? button({
            label: 'Sign in',
            size: 'sm',
            variant: 'primary',
            icon: 'external-link',
            attrs: { name: 'engine-signin', 'data-signin-engine': e.id, 'aria-label': `Sign in to ${e.label} on ${mc.label}` },
            onClick: () => {
              t.select('harnesses', { focus: false });
              openMachineSignin(mc, e, { refresh: ctx.refresh, tell: sayHere });
              draw();
            },
          })
        : null,
    );
  };
  patch(panels.engines, [
    h('div', { class: 'mc-subsec' },
      h('div', { class: 'mc-subhead' }, h('h3', { class: 'mc-subhead-title' }, 'Engines & signed-in accounts'), mc.info?.version ? h('span', { class: 'small mono muted' }, `Kriya Host v${mc.info.version}`) : null),
      h('p', { class: 'small muted' }, `Reported by Kriya Host each time ${mc.label} connects.`),
      h('div', { class: 'mc-pills-wrap', 'data-machine-engines': mc.id }, engines.length ? engines.map(engine) : h('span', { class: 'small muted' }, mc.engines?.length ? 'No coding engine installed there.' : 'Engines: not reported yet (an older Kriya Host, or it is checking).')),
    ),
    h('div', { class: 'mc-subsec' }, h('h3', { class: 'mc-subhead-title' }, 'Computer control'), ctx.computerBox(mc, sayHere) ?? h('p', { class: 'small muted' }, 'Not reported by this machine.')),
  ]);

  // ---- Actions
  patch(panels.actions, [
    // KH1: the Kriya Host version, the latest, the update's status, Update now (machineupdate.js).
    updateCard(mc, ctx.updateHost, sayHere),
    sudoCard(mc, ctx, sayHere),
    h(
      'div',
      { class: 'mc-action-card mc-action-card--danger' },
      h('div', { class: 'mc-action-text' }, h('b', { class: 'mc-danger-text' }, `Remove ${mc.label}`), h('span', { class: 'small muted' }, 'Its key stops working at once and running jobs stop. To come back, join it again with a new code.')),
      button({ label: 'Remove machine', size: 'sm', variant: 'danger-quiet', icon: 'trash-2', attrs: { name: 'machine-remove', 'aria-label': `Remove ${mc.label}` }, onClick: ctx.remove(mc, sayHere) }),
    ),
  ]);
}

// NAT-HOST6: "Allow sudo" on this machine (the server's flag, hostlink.ts; a host worker gets sudo only when this is on
// and its own brief allows it). Off by default; turning it on asks first, turning it off doesn't.
const SUDO_WARNING = (label) =>
  `Host workers on ${label} may then run commands as root with sudo, when a worker's brief allows it. A worker that goes wrong, or is talked into it by what it reads, could change anything on ${label}. Kriya can't type a sudo password: this is for a machine where sudo needs none, or one you set up for it.`;
function sudoCard(mc, ctx, sayHere) {
  const set = async (on) => {
    if (on && !(await confirm({ title: `Allow sudo on ${mc.label}?`, message: SUDO_WARNING(mc.label), ok: 'Allow sudo', danger: true }))) throw new Error('cancelled');
    try {
      await api(`/api/one/machines/${mc.id}/sudo`, { on });
      await ctx.refresh();
      sayHere(on ? `${mc.label}: host workers may use sudo when their brief allows it.` : `${mc.label}: no sudo for host workers.`, 'ok');
    } catch (err) {
      sayHere(err.message, 'err');
      throw err;
    }
  };
  const sw = toggle({ checked: !!mc.sudo, name: 'machine-sudo', onChange: set });
  sw.querySelector('[role=switch]').setAttribute('aria-label', `Allow sudo on ${mc.label}`);
  return h(
    'div',
    { class: `mc-action-card${mc.sudo ? ' mc-action-card--danger' : ''}`, 'data-machine-sudo': mc.sudo ? 'on' : 'off' },
    h('div', { class: 'mc-action-text' }, h('b', {}, 'Allow sudo'), h('span', { class: 'small muted' }, mc.sudo ? `On: a host worker on ${mc.label} may use sudo when its brief allows it.` : `Off: no host worker on ${mc.label} may use sudo.`)),
    sw,
  );
}
