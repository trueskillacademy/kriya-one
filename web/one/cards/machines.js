// Machines joined with Kriya Host (server/onehosts.ts): add one (a join code and the command to run there), the list,
// the host workers on them, and whether each host worker asks first. UI1 (0.4.12, the founder's "Dialog (Main)"
// design): each machine is a compact row (online, name, OS/arch, harnesses, workers, last seen, its Guard button,
// Manage ›); the row opens the machine's dialog (machinedialog.js: Overview, Harnesses, Guard, Engines, Actions), the
// Guard button opens it on Guard.
import { button, chip, confirm, statusDot } from '../../kit/kit.js';
import { icon } from '../../icons.js';
import { api } from '../core.js';
import { M, setM } from '../state.js';
import { patch } from '../../kit/live.js';
import { busy, copyBtn, every, h, live, msg, say } from '../ui.js';
import { guardButton } from './machineguard.js';
import { healthChip } from './machinehealth.js';
import { hostLine, updateChip, updatesSection } from './machineupdate.js';
import { canHostSignIn, openMachineSignin, signinPanelEl } from './machinesignin.js';
import { closeMachineDialog, drawMachineDialog, openMachineDialog, osOf, runningOn, seenText } from './machinedialog.js';
import { companionSection } from './companionbeta.js';

// M (web/one/state.js): GET /api/one/machines, read again every 5 s while the card shows; a change is patched into
// the card in place (web/kit/live.js): the rows are keyed, the fields and the message line are made once.
let joinShown = null;
let opener = null; // the card on the page: how its machine dialog opens (SET2: the Your computers map opens it too)
/** Open a machine's dialog (on `tab`) through the Machines card on the page; false when there is none. */
export function openMachine(id, tab = 'overview') {
  if (!opener) return false;
  opener(id, tab);
  return true;
}
const TERMINAL_HW = ['done', 'failed', 'blocked', 'stalled', 'stopped'];

export function machinesCard() {
  const $box = h('div', { class: 'card', id: 'machines' });
  const $m = msg();
  // Redrawn only when something changed, so a poll doesn't take the focus from a field being typed in.
  let shown = '';
  const refresh = async () => {
    try {
      setM(await api('/api/one/machines'));
    } catch (err) {
      say($m, err.message, 'err');
    }
    const now = JSON.stringify([M, joinShown]);
    if (now !== shown) draw();
  };
  // 0.4.14: "Most host workers at once" (0 = no limit). Saved when the field is left or Enter is pressed.
  const setMax = (e) => busy(e.target, async () => {
    const v = e.target.value.trim() === '' ? 0 : Number(e.target.value);
    if (v === M.settings.maxHostWorkers) return;
    try {
      M.settings = await api('/api/one/machines/settings', { maxHostWorkers: v });
      say($m, v ? `Saved: at most ${v} at once; more wait in a queue.` : 'Saved: no limit.', 'ok');
    } catch (err) {
      e.target.value = String(M.settings.maxHostWorkers);
      say($m, err.message, 'err');
    }
  });
  const toggle = (key) => (e) => busy(e.target, async () => {
    try {
      M.settings = await api('/api/one/machines/settings', { [key]: e.target.checked });
      say($m, 'Saved.', 'ok');
    } catch (err) {
      e.target.checked = !e.target.checked;
      say($m, err.message, 'err');
    }
  });
  const sayCard = (text, kind) => say($m, text, kind);
  // The machine's own actions (in its dialog): each reports with `tell` (the dialog's message line).
  const remove = (mc, tell = sayCard) => async (e) => {
    const btn = e.currentTarget ?? e.target;
    if (!(await confirm({ title: `Remove ${mc.label}?`, message: 'Its key stops working at once and its jobs stop. To come back it joins again with a new code.', ok: 'Remove', danger: true }))) return;
    await busy(btn, async () => {
      try {
        await api(`/api/one/machines/${mc.id}/remove`, {});
        closeMachineDialog();
        await refresh();
        say($m, `${mc.label} removed.`, 'ok');
      } catch (err) {
        tell(err.message, 'err');
      }
    });
  };
  const stopHw = (w, tell = sayCard) => async (e) => {
    await busy(e.currentTarget ?? e.target, async () => {
      try {
        await api(`/api/one/host-workers/${w.id}/stop`, {});
        await refresh();
        tell(`${w.name} stopped.`, 'ok');
      } catch (err) {
        tell(err.message, 'err');
      }
    });
  };
  // HS1 rollout, KH1's Update now and the Actions tab: update Kriya Host there (onehosts.ts updateHost →
  // hosts/hostupdate.ts: the portal's binary for this version, checksum-checked, rolled back if it doesn't come back).
  // KH2, a development build there: the published version it offered; a downgrade (or maybe one) is confirmed first.
  const updateHost = (mc, tell = sayCard) => async (e) => {
    const btn = e.currentTarget ?? e.target;
    const offer = mc.update?.state === 'dev' ? mc.update.offer : null;
    if (offer?.warning && !(await confirm({ title: `${offer.change === 'older' ? 'Downgrade' : 'Install'} Kriya Host on ${mc.label}?`, message: `${mc.label} runs a development build (${mc.info?.version}). ${offer.warning}`, ok: `${offer.change === 'older' ? 'Downgrade to' : 'Install'} v${offer.version}`, danger: true }))) return;
    await busy(btn, async () => {
      try {
        await api(`/api/one/machines/${mc.id}/update-host`, offer ? { version: offer.version, downgrade: !!offer.warning } : {});
        await refresh();
        tell(`${offer ? 'Installing Kriya Host' : 'Updating Kriya Host'} on ${mc.label}${offer ? ', ' : ' to '}v${mc.update?.latest ?? 'latest'}: it reconnects by itself in a minute or two${mc.guard?.state === 'pending' ? ', and the guard turns on' : ''}. If it doesn’t come back, the previous version is put back.`, 'ok');
      } catch (err) {
        tell(err.message, 'err');
      }
    });
  };
  // KH1: resume the automatic updates a failure paused.
  const resumeUpdates = (e) => busy(e.currentTarget ?? e.target, async () => {
    try {
      await api('/api/one/machines/updates/resume', {});
      await refresh();
      say($m, 'Automatic Kriya Host updates resumed.', 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  });
  // Computer control (server/onecomputer.ts, item B4): the assistant sees and uses this machine's screen when on.
  const setComputer = (mc, tell) => (e) => busy(e.target, async () => {
    const on = e.target.checked;
    try {
      const r = await api(`/api/one/machines/${mc.id}/computer`, { on });
      await refresh();
      tell(on ? `Computer control on for ${mc.label}.${r.a11y === false ? ' Accessibility could not be switched on there, so apps may show no elements.' : ''}` : `Computer control off for ${mc.label}.`, 'ok');
    } catch (err) {
      e.target.checked = !on;
      tell(err.message, 'err');
    }
  });
  const stopComputer = (mc, tell) => (e) => busy(e.target, async () => {
    try {
      await api(`/api/one/machines/${mc.id}/computer-stop`, {});
      tell(`Control of ${mc.label} is back with you: the assistant stops until you tell it to carry on.`, 'ok');
    } catch (err) {
      tell(err.message, 'err');
    }
  });
  const computerLine = (mc, cc) => {
    if (cc.old) return 'This Kriya Host is too old for computer control: update it there.';
    if (!cc.supported) return 'Linux only for now.';
    if (!cc.on) return 'Off: the assistant can’t see or use this computer’s screen.';
    if (cc.localOff) return 'Turned off on the computer itself: its user turns it on there with kriya-host desktop enable.';
    if (!cc.hostEnabled) return mc.online ? 'On here, waiting for the computer to confirm.' : 'On; the computer is offline.';
    return 'On: when you ask, the assistant reads the window in front, clicks, types and takes screenshots there. Sending, paying, deleting and installing ask you first; any key or mouse move there takes control back.';
  };
  const computerBox = (mc, tell = sayCard) => {
    const cc = mc.computer;
    if (!cc) return null;
    return h(
      'div',
      { style: 'display:grid;gap:4px', 'data-computer': mc.id },
      h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'computer-control', 'aria-label': `Computer control on ${mc.label}`, checked: cc.on, disabled: !cc.on && (!cc.supported || cc.old || !mc.online), onchange: setComputer(mc, tell) }), h('span', { style: 'display:grid;gap:2px' }, h('b', {}, `Computer control: ${cc.on ? 'on' : 'off'}`), h('span', { class: 'muted small', style: 'font-weight:400', 'data-computer-state': '' }, computerLine(mc, cc)))),
      h('span', { class: 'muted small', 'data-computer-note': '' }, cc.note),
      cc.on ? h('div', { class: 'row' }, h('button', { type: 'button', name: 'computer-stop', 'aria-label': `Stop the assistant on ${mc.label}`, onclick: stopComputer(mc, tell), disabled: !mc.online }, 'Stop now')) : null,
    );
  };
  const $label = h('input', { type: 'text', 'data-transient': '', placeholder: 'e.g. Office PC', maxlength: '40', 'aria-label': 'Machine name' });
  const $base = h('input', { type: 'url', 'data-transient': '', value: location.origin, 'aria-label': 'Kriya One address as the machine reaches it' });
  // Made once: a poll that redraws the card leaves what is typed here, and the caret, alone.
  const $fields = h('div', { class: 'row' }, h('label', { style: 'flex:1 1 200px' }, h('span', {}, 'Name ', h('span', { class: 'muted', style: 'font-weight:400' }, '(optional)')), $label), h('label', { style: 'flex:2 1 260px' }, 'This Kriya One’s address, as that machine reaches it', $base));
  const add = async (e) => {
    await busy(e.target, async () => {
      try {
        joinShown = await api('/api/one/machines/join-code', { label: $label.value, base: $base.value });
        await refresh();
        say($m, 'Join code ready: run the command below on the machine.', 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    });
  };
  // EN1: Install / Uninstall a harness there (onehosts.ts harness → Kriya Host, host/harness.go).
  const harnessAct = (mc, x, action, tell) => async (e) => {
    if (action === 'uninstall' && !(await confirm({ title: `Uninstall ${x.label} from ${mc.label}?`, message: `Kriya removes the ${x.label} it installed there (${x.version ?? ''}). Host workers on it stop working there until it is installed again.`, ok: 'Uninstall', danger: true }))) return;
    await busy(e.currentTarget ?? e.target, async () => {
      try {
        const r = await api(`/api/one/machines/${mc.id}/harness`, { harness: x.id, action });
        await refresh();
        tell(action === 'install' ? `Installing ${x.label} ${r.version} on ${mc.label}${r.method === 'npm' ? ' with npm' : r.method === 'native' ? ' (its native package)' : ''}…` : `Uninstalling ${x.label} from ${mc.label}…`, 'ok');
      } catch (err) {
        tell(err.message, 'err');
      }
    });
  };
  const mb = (n) => `${Math.round(n / 1e6)} MB`;
  // One harness on the machine: installed (version, whose, sign-in state + Sign in), being installed (progress), or Not installed · Install / Retry.
  const harnessRow = (mc, x, tell = sayCard) => {
    const i = x.install;
    const running = i?.state === 'running';
    const failed = i?.state === 'failed' && !x.installed === (i.action === 'install');
    const pct = running && i.total ? Math.min(100, Math.round(((i.bytes ?? 0) / i.total) * 100)) : null;
    const accountEngine = canHostSignIn(x.id);
    const state = running
      ? chip(i.action === 'install' ? 'Installing' : 'Uninstalling', 'info', { dot: true })
      : x.installed
        ? chip(`Installed · ${x.version ?? 'unknown version'}`, 'ok', { dot: true, title: x.by === 'kriya' ? 'Installed by Kriya' : 'The machine’s own install' })
        : chip('Not installed', 'neutral');
    const authChip =
      !running && x.installed && accountEngine
        ? x.signedIn === true
          ? chip('Signed in', 'ok', { dot: true })
          : x.signedIn === false
            ? chip('Not signed in', 'warn')
            : null
        : null;
    const whereInstalled = x.id === 'agy' ? '~/.local/bin' : 'Kriya Host’s own folder';
    const note = running
      ? h('span', { class: 'muted small', role: 'status', 'data-harness-progress': x.id }, i.action === 'install' ? (i.total ? `${mb(i.bytes ?? 0)} of ${mb(i.total)} · ${pct}% · ${x.label} ${i.version}` : i.method === 'npm' ? `npm install ${x.label} ${i.version}…` : `Downloading ${x.label} ${i.version}…`) : 'Removing…')
      : failed
        ? h('span', { class: 'small', style: 'color:var(--ts-danger)', 'data-harness-error': x.id }, i.error || `${i.action === 'install' ? 'Install' : 'Uninstall'} failed`)
        : x.installed
          ? h('span', { class: 'muted small' }, x.by === 'kriya' ? `Installed by Kriya${x.id === 'agy' ? ' (~/.local/bin/agy)' : ''}${x.version !== x.pinned ? ` (Kriya pins ${x.pinned})` : ''}` : ['opencode', 'pi', 'qwen'].includes(x.id) ? 'The machine’s own install' : x.signedIn === false ? 'The machine’s own install · sign in to run host workers on its account' : 'The machine’s own install')
          : h('span', { class: 'muted small' }, x.canInstall ? `${x.pinned}, ${x.method === 'npm' ? 'with npm (Node.js is there)' : x.id === 'agy' ? 'Google’s native download (no Node.js needed)' : 'its native package (no Node.js needed)'}, into ${whereInstalled}` : x.why ?? '');
    const signBtn =
      !running && x.installed && accountEngine && x.signedIn !== true
        ? button({
            label: 'Sign in',
            size: 'sm',
            variant: 'primary',
            icon: 'external-link',
            disabled: !mc.online,
            title: mc.online ? `Sign in to ${x.label} on ${mc.label}` : `${mc.label} is offline`,
            attrs: { name: 'harness-signin', 'data-signin-engine': x.id, 'aria-label': `Sign in to ${x.label} on ${mc.label}` },
            onClick: () => {
              openMachineSignin(mc, x, { refresh, tell });
              drawMachineDialog();
            },
          })
        : null;
    const act = running
      ? null
      : !x.installed
        ? button({ label: failed ? 'Retry' : 'Install', size: 'sm', variant: 'primary', icon: failed ? 'refresh-cw' : 'download', disabled: !x.canInstall, title: x.canInstall ? `${failed ? 'Retry installing' : 'Install'} ${x.label} ${x.pinned} on ${mc.label}` : x.why ?? '', attrs: { name: 'harness-install', 'data-harness': x.id, 'aria-label': `${failed ? 'Retry installing' : 'Install'} ${x.label} on ${mc.label}` }, onClick: harnessAct(mc, x, 'install', tell) })
        : x.by === 'kriya'
          ? button({ label: 'Uninstall', size: 'sm', variant: 'danger-quiet', icon: 'trash-2', disabled: !mc.online, attrs: { name: 'harness-uninstall', 'data-harness': x.id, 'aria-label': `Uninstall ${x.label} from ${mc.label}` }, onClick: harnessAct(mc, x, 'uninstall', tell) })
          : null;
    const $signin = !running && x.installed && accountEngine ? signinPanelEl(mc, x, { refresh, tell }) : null;
    return h(
      'li',
      { class: 'mc-harness', 'data-key': `${mc.id}-h-${x.id}`, 'data-machine-harness-row': x.id, 'data-state': running ? 'running' : x.installed ? 'installed' : 'missing', 'data-signed-in': x.signedIn === true ? '1' : x.signedIn === false ? '0' : '' },
      h('div', { class: 'mc-h-main' }, h('div', { class: 'mc-h-left' }, h('b', { class: 'mc-h-name' }, x.label), note), h('div', { class: 'mc-h-right' }, state, authChip, signBtn, act)),
      running && pct !== null ? h('progress', { class: 'dl', max: '100', value: String(pct), 'aria-label': `${x.label} download on ${mc.label}` }) : null,
      $signin,
    );
  };
  const copy = (text) => copyBtn(text);
  // The machine's dialog: what it needs from this card.
  const dctx = {
    mc: (id) => M?.machines.find((x) => x.id === id) ?? null,
    hostWorkers: () => M?.hostWorkers ?? [],
    refresh,
    harnessRow,
    computerBox,
    stopHw,
    updateHost,
    remove,
    // The focus goes back to the row (or its Guard button) that opened the dialog, even if a redraw replaced it.
    invoker: (id, kind) => $box.querySelector(`li.mc-row[data-machine="${CSS.escape(id)}"] ${kind === 'guard' ? 'button.guard-btn' : 'button.mc-row-trigger'}`),
  };
  opener = (id, tab) => openMachineDialog(id, tab, dctx, 'row');
  // One machine: a compact row. The whole row opens its dialog (the button stretches over it); the Guard button opens
  // it on the Guard tab.
  const machineRow = (mc) => {
    const inv = mc.harnessInventory ?? [];
    const installed = inv.filter((x) => x.installed).length;
    const running = runningOn(M.hostWorkers, mc.id).length;
    const os = osOf(mc);
    const sep = () => h('span', { class: 'mc-meta-sep', 'aria-hidden': 'true' }, '·');
    const meta = [
      h('span', { class: mc.online ? 'mc-meta-online' : null }, mc.online ? 'Online' : 'Offline'),
      inv.length ? h('span', {}, `${installed} of ${inv.length} harnesses`) : null,
      h('span', { class: running ? 'mc-meta-workers' : null }, running ? `${running} ${running === 1 ? 'worker' : 'workers'} running` : '0 workers'),
      h('span', {}, seenText(mc)),
      // KH1: the Kriya Host version there (and the latest, when it is behind).
      mc.info?.version ? h('span', { class: 'mc-meta-host', 'data-host-version': mc.info.version }, hostLine(mc)) : null,
    ].filter(Boolean).flatMap((x, i) => (i ? [sep(), x] : [x]));
    return h(
      'li',
      { class: 'mc-row', 'data-machine': mc.id, 'data-online': String(!!mc.online), 'data-guard': mc.guard?.state ?? '' },
      h(
        'button',
        { type: 'button', class: 'mc-row-trigger', name: 'machine-open', 'aria-label': `Manage ${mc.label} (${[os, mc.online ? 'online' : 'offline', inv.length ? `${installed} of ${inv.length} harnesses` : null].filter(Boolean).join(', ')})`, onclick: () => openMachineDialog(mc.id, 'overview', dctx, 'row') },
        h('span', { class: 'mc-sum-line1' }, statusDot(mc.online ? 'ok' : 'neutral', { pulse: mc.online }), h('span', { class: 'mc-name' }, mc.label), os ? h('span', { class: 'mc-os' }, os) : null),
        h('span', { class: 'mc-sum-meta' }, meta),
      ),
      h(
        'span',
        { class: 'mc-row-right' },
        healthChip(mc),
        running ? chip(`${running} running`, 'info', { dot: true }) : null,
        updateChip(mc, { quiet: true }),
        guardButton(mc, () => openMachineDialog(mc.id, 'guard', dctx, 'guard')),
        h('span', { class: 'mc-manage-cue', 'aria-hidden': 'true' }, 'Manage', icon('chevron-right')),
      ),
    );
  };
  const hwRow = (w) =>
    h(
      'li',
      { 'data-key': `hw-${w.id}` },
      h('span', { style: 'display:grid;gap:2px;min-width:0' }, h('span', {}, h('b', {}, w.name), ' ', h('span', { class: `pill${w.status === 'done' ? ' ok' : ''}` }, w.status)), h('span', { class: 'muted small' }, [w.harnessLabel, `on ${w.machineLabel}`, w.progress?.at(-1)?.text].filter(Boolean).join(' · '))),
      TERMINAL_HW.includes(w.status) ? null : h('button', { type: 'button', name: 'hw-stop', 'aria-label': `Stop ${w.name}`, onclick: stopHw(w) }, 'Stop'),
    );
  function draw() {
    shown = JSON.stringify([M, joinShown]);
    if (!M) return patch($box, [h('h2', {}, 'Machines'), h('p', { class: 'muted small' }, 'Loading…'), $m]);
    const online = M.machines.filter((x) => x.online).length;
    const workers = M.hostWorkers.filter((w) => !TERMINAL_HW.includes(w.status)).length;
    const join = joinShown && Date.parse(joinShown.expiresAt) > Date.now() ? joinShown : null;
    const joinedNow = join && M.machines.some((mc) => Date.parse(mc.createdAt) > Date.parse(join.expiresAt) - 3600_000);
    patch($box, [
      h('div', { class: 'row mc-card-head' }, h('h2', {}, 'Machines'), M.machines.length ? h('span', { class: 'mc-summary-stats' }, chip(`${online} of ${M.machines.length} online`, online ? 'ok' : 'neutral', { dot: true }), workers ? chip(`${workers} ${workers === 1 ? 'worker' : 'workers'} running`, 'info', { dot: true }) : null) : null),
      h('p', { class: 'muted small' }, 'Computers your assistant can work on directly with Kriya Host: their GPU, installed tools, services and files, for host workers (Claude Code, Codex or Antigravity signed in there, or OpenCode, Pi or Qwen Code on a model of yours) and task jobs (a script). The machine connects out to this Kriya One; nothing is opened on it. Click a machine to open its settings, or its Guard button to change the folders its workers get.'),
      M.machines.length ? h('ul', { class: 'mc-rows', 'aria-label': 'Joined machines' }, M.machines.map(machineRow)) : h('p', { class: 'muted small' }, 'No machine yet.'),
      companionSection(M.companion === true, M.desktopSetup, { refresh, tell: sayCard }),
      h('h3', {}, 'Add a machine'),
      $fields,
      /^(localhost|127\.|\[::1\])/.test(location.hostname) ? h('p', { class: 'note' }, 'localhost works for this computer only. For another computer, put an address of this one that it can reach (e.g. its LAN or Tailscale address); Kriya One must listen there too (by default it listens on this computer only).') : '',
      h('div', { class: 'row' }, h('button', { class: 'primary', type: 'button', name: 'join-code', onclick: add }, join ? 'New join code' : 'Get a join code'), h('span', { class: 'muted small' }, 'A new machine starts guarded: its job folder only, the key files hidden; any command, the full network and the tools installed there.')),
      join
        ? h(
            'div',
            { style: 'display:grid;gap:8px', 'data-key': 'join' },
            joinedNow ? h('p', { class: 'msg ok' }, 'Joined. It shows in the list above.') : h('p', { class: 'small' }, `Run this on the machine (Linux or macOS). The code works once, until ${new Date(join.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`),
            h('div', { class: 'devcode', 'aria-label': 'Join code' }, join.code),
            h('div', { class: 'row', 'data-join': 'sh' }, h('div', { class: 'url', style: 'flex:1 1 240px' }, join.sh), copy(join.sh)),
            // Several Kriya Ones on one machine: this one's Kriya Host has a folder and a service of its own.
            join.instance ? h('p', { class: 'note' }, `This Kriya One is "${join.instance.name}": the commands join with a Kriya Host of its own (${join.instance.env.KRIYA_HOST_HOME}, service ${join.instance.env.KRIYA_HOST_UNIT}), so a machine joined to another Kriya One keeps that join. ${join.instance.note}`) : null,
            // NAT-HOST3: a machine already joined to another Kriya keeps that join (install.sh / install.ps1).
            join.profile ? h('p', { class: 'small muted', 'data-join': 'profile' }, `Already joined to another Kriya? That join is left alone: this one gets a Kriya Host of its own on that machine (${join.profile.home}, service ${join.profile.unit}), and the command says so.`) : null,
            // NAT-HOST3: no Kriya Host downloads here (a native install): the official one from the Kriya portal, checked.
            join.download?.from === 'portal' ? h('p', { class: 'small muted', 'data-join': 'download' }, `The command downloads the official Kriya Host from ${join.download.portal} and checks its SHA-256 against the portal's list before it runs it.`) : null,
            // A clicker-only computer joins with the same command (no Node.js needed): docs/CLICKER.md.
            h('p', { class: 'small muted', 'data-join': 'clicker' }, 'Only for a presenter (a meeting-room PC, the laptop at the TV)? Add --clicker-only at the end (Windows: -ClickerOnly): it then runs no jobs. Afterwards, on that machine: kriya-host clicker learn.'),
            join.npx ? h('p', { class: 'small' }, 'Or, with Node.js on the machine (Linux, macOS or Windows):') : null,
            join.npx ? h('div', { class: 'row', 'data-join': 'npx' }, h('div', { class: 'url', style: 'flex:1 1 240px' }, join.npx), copy(join.npx)) : null,
            h('details', {}, h('summary', { class: 'small' }, 'Windows, or join by hand'), h('p', { class: 'small' }, 'Windows (PowerShell):'), h('div', { class: 'row', 'data-join': 'ps' }, h('div', { class: 'url', style: 'flex:1 1 240px' }, join.ps), copy(join.ps)), h('p', { class: 'small' }, 'With kriya-host already installed:'), h('div', { class: 'row' }, h('div', { class: 'url', style: 'flex:1 1 240px' }, join.join), copy(join.join))),
          )
        : '', // replaceChildren prints a null as "null"
      ...updatesSection(M, { toggle, resume: resumeUpdates }),
      h('h3', {}, 'Host workers'),
      h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'hw-ask', checked: M.settings.ask, onchange: toggle('ask') }), h('span', { style: 'display:grid;gap:2px' }, h('b', {}, 'Ask me before each host worker'), h('span', { class: 'muted small', style: 'font-weight:400' }, 'Otherwise one starts at once when the assistant asks for it, unless it would lift a guard rail.'))),
      h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'hw-auto-allow', checked: M.settings.autoAllow, onchange: toggle('autoAllow') }), h('span', { style: 'display:grid;gap:2px' }, h('b', {}, 'Also without asking when it lifts a guard rail'), h('span', { class: 'muted small', style: 'font-weight:400' }, 'sudo, restarting the service manager, deleting outside its folder. Off: those always ask you first.'))),
      h(
        'label',
        { class: 'choice', style: 'align-items:center' },
        h('input', { type: 'number', name: 'hw-max', min: '0', max: '1000', step: '1', inputmode: 'numeric', value: String(M.settings.maxHostWorkers ?? 0), class: 'k-input', style: 'width:5.5em;min-height:0;padding:4px 8px', 'aria-describedby': 'hw-max-help', onchange: setMax }),
        h('span', { style: 'display:grid;gap:2px' }, h('b', {}, 'Most host workers at once'), h('span', { id: 'hw-max-help', class: 'muted small', style: 'font-weight:400' }, '0 = no limit. Over it, a new one waits in a queue and starts when one ends; it is never refused. Task jobs don’t count.')),
      ),
      h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'hw-low-memory', checked: M.settings.lowMemoryGuard, onchange: toggle('lowMemoryGuard') }), h('span', { style: 'display:grid;gap:2px' }, h('b', {}, 'Wait while a machine is low on memory'), h('span', { class: 'muted small', style: 'font-weight:400' }, 'A new host worker waits in the queue while its machine has under 2 GB free, and starts when there is enough.'))),
      M.hostWorkers.length ? h('ul', { class: 'list' }, M.hostWorkers.slice(0, 8).map(hwRow)) : h('p', { class: 'muted small' }, 'None yet.'),
      $m,
    ]);
    drawMachineDialog();
  }
  draw();
  void refresh();
  live($box, refresh);
  every($box, 5000, refresh);
  return $box;
}
