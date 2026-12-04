// Machines joined with Kriya Host (server/onehosts.ts): add one (a join code and the command to run there), the list
// with what each can do, remove; the host workers on them; and whether each host worker asks first.
import { button, chip, confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { M, setM } from '../state.js';
import { patch } from '../../kit/live.js';
import { busy, copyBtn, every, h, live, msg, say } from '../ui.js';
import { guardBadge, guardBox } from './machineguard.js';

// M (web/one/state.js): GET /api/one/machines, read again every 5 s while the card shows; a change is patched into
// the card in place (web/kit/live.js): the rows are keyed, the fields and the message line are made once.
let joinShown = null;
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
  const toggle = (key) => (e) => busy(e.target, async () => {
    try {
      M.settings = await api('/api/one/machines/settings', { [key]: e.target.checked });
      say($m, 'Saved.', 'ok');
    } catch (err) {
      e.target.checked = !e.target.checked;
      say($m, err.message, 'err');
    }
  });
  const remove = (mc) => async (e) => {
    if (!(await confirm({ title: `Remove ${mc.label}?`, message: 'Its key stops working at once and its jobs stop. To come back it joins again with a new code.', ok: 'Remove', danger: true }))) return;
    await busy(e.target, async () => {
      try {
        await api(`/api/one/machines/${mc.id}/remove`, {});
        await refresh();
        say($m, `${mc.label} removed.`, 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    });
  };
  const stopHw = (w) => async (e) => {
    await busy(e.target, async () => {
      try {
        await api(`/api/one/host-workers/${w.id}/stop`, {});
        await refresh();
        say($m, `${w.name} stopped.`, 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    });
  };
  // Computer control (server/onecomputer.ts, item B4): the assistant sees and uses this machine's screen when on.
  const setComputer = (mc) => (e) => busy(e.target, async () => {
    const on = e.target.checked;
    try {
      const r = await api(`/api/one/machines/${mc.id}/computer`, { on });
      await refresh();
      say($m, on ? `Computer control on for ${mc.label}.${r.a11y === false ? ' Accessibility could not be switched on there, so apps may show no elements.' : ''}` : `Computer control off for ${mc.label}.`, 'ok');
    } catch (err) {
      e.target.checked = !on;
      say($m, err.message, 'err');
    }
  });
  const stopComputer = (mc) => (e) => busy(e.target, async () => {
    try {
      await api(`/api/one/machines/${mc.id}/computer-stop`, {});
      say($m, `Control of ${mc.label} is back with you: the assistant stops until you tell it to carry on.`, 'ok');
    } catch (err) {
      say($m, err.message, 'err');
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
  const computerBox = (mc) => {
    const cc = mc.computer;
    if (!cc) return null;
    return h(
      'div',
      { style: 'display:grid;gap:4px', 'data-computer': mc.id },
      h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'computer-control', 'aria-label': `Computer control on ${mc.label}`, checked: cc.on, disabled: !cc.on && (!cc.supported || cc.old || !mc.online), onchange: setComputer(mc) }), h('span', { style: 'display:grid;gap:2px' }, h('b', {}, `Computer control: ${cc.on ? 'on' : 'off'}`), h('span', { class: 'muted small', style: 'font-weight:400', 'data-computer-state': '' }, computerLine(mc, cc)))),
      h('span', { class: 'muted small', 'data-computer-note': '' }, cc.note),
      cc.on ? h('div', { class: 'row' }, h('button', { type: 'button', name: 'computer-stop', 'aria-label': `Stop the assistant on ${mc.label}`, onclick: stopComputer(mc), disabled: !mc.online }, 'Stop now')) : null,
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
  const harnessAct = (mc, x, action) => async (e) => {
    if (action === 'uninstall' && !(await confirm({ title: `Uninstall ${x.label} from ${mc.label}?`, message: `Kriya removes the ${x.label} it installed there (${x.version ?? ''}). Host workers on it stop working there until it is installed again.`, ok: 'Uninstall', danger: true }))) return;
    await busy(e.currentTarget ?? e.target, async () => {
      try {
        const r = await api(`/api/one/machines/${mc.id}/harness`, { harness: x.id, action });
        await refresh();
        say($m, action === 'install' ? `Installing ${x.label} ${r.version} on ${mc.label}${r.method === 'npm' ? ' with npm' : r.method === 'native' ? ' (its native package)' : ''}…` : `Uninstalling ${x.label} from ${mc.label}…`, 'ok');
      } catch (err) {
        say($m, err.message, 'err');
      }
    });
  };
  const mb = (n) => `${Math.round(n / 1e6)} MB`;
  // One harness on the machine: installed (version, whose), being installed (progress), or Not installed · Install.
  const harnessRow = (mc, x) => {
    const i = x.install;
    const running = i?.state === 'running';
    const failed = i?.state === 'failed' && !x.installed === (i.action === 'install');
    const pct = running && i.total ? Math.min(100, Math.round(((i.bytes ?? 0) / i.total) * 100)) : null;
    const state = running
      ? chip(i.action === 'install' ? 'Installing' : 'Uninstalling', 'info', { dot: true })
      : x.installed
        ? chip(`Installed · ${x.version ?? 'unknown version'}`, 'ok', { dot: true, title: x.by === 'kriya' ? 'Installed by Kriya' : 'The machine’s own install' })
        : chip('Not installed', 'neutral');
    const note = running
      ? h('span', { class: 'muted small', role: 'status', 'data-harness-progress': x.id }, i.action === 'install' ? (i.total ? `${mb(i.bytes ?? 0)} of ${mb(i.total)} · ${pct}% · ${x.label} ${i.version}` : i.method === 'npm' ? `npm install ${x.label} ${i.version}…` : `Downloading ${x.label} ${i.version}…`) : 'Removing…')
      : failed
        ? h('span', { class: 'small', style: 'color:var(--ts-danger)', 'data-harness-error': x.id }, i.error || `${i.action === 'install' ? 'Install' : 'Uninstall'} failed`)
        : x.installed
          ? h('span', { class: 'muted small' }, x.by === 'kriya' ? `Installed by Kriya${x.version !== x.pinned ? ` (Kriya pins ${x.pinned})` : ''}` : ['opencode', 'pi', 'qwen'].includes(x.id) ? 'The machine’s own install' : x.signedIn === false ? 'The machine’s own install · not signed in there (fine on a model endpoint)' : 'The machine’s own install')
          : h('span', { class: 'muted small' }, x.canInstall ? `${x.pinned}, ${x.method === 'npm' ? 'with npm (Node.js is there)' : 'its native package (no Node.js needed)'}, into Kriya Host’s own folder` : x.why ?? '');
    const act = running
      ? null
      : !x.installed
        ? button({ label: 'Install', size: 'sm', variant: 'primary', icon: 'download', disabled: !x.canInstall, title: x.canInstall ? `Install ${x.label} ${x.pinned} on ${mc.label}` : x.why ?? '', attrs: { name: 'harness-install', 'data-harness': x.id, 'aria-label': `Install ${x.label} on ${mc.label}` }, onClick: harnessAct(mc, x, 'install') })
        : x.by === 'kriya'
          ? button({ label: 'Uninstall', size: 'sm', variant: 'danger-quiet', icon: 'trash-2', disabled: !mc.online, attrs: { name: 'harness-uninstall', 'data-harness': x.id, 'aria-label': `Uninstall ${x.label} from ${mc.label}` }, onClick: harnessAct(mc, x, 'uninstall') })
          : null;
    return h(
      'li',
      { class: 'mc-harness', 'data-key': `${mc.id}-h-${x.id}`, 'data-machine-harness-row': x.id, 'data-state': running ? 'running' : x.installed ? 'installed' : 'missing' },
      h('span', { class: 'mc-h-top' }, h('b', {}, x.label), h('span', { class: 'sp' }), state),
      running && pct !== null ? h('progress', { class: 'dl', max: '100', value: String(pct), 'aria-label': `${x.label} download on ${mc.label}` }) : null,
      h('span', { class: 'mc-h-foot' }, note, act),
    );
  };
  const copy = (text) => copyBtn(text);
  const machineRow = (mc) => {
    const c = mc.caps || {};
    const os = mc.info ? `${mc.info.os}/${mc.info.arch}` : '';
    const facts = [mc.id, os, c.gpus?.length ? c.gpus.map((g) => g.name).join(', ') : '', mc.jobs ? `${mc.jobs} running` : ''].filter(Boolean).join(' · ');
    // The engines the machine reports (Kriya Host checks them on every connect): one pill each.
    // Claude Code, Codex and OpenCode have their own rows below (harnessInventory, EN1); the others stay pills.
    const found = (mc.engines ?? []).filter((e) => e.found && !(mc.harnessInventory?.length && ['claude', 'codex', 'opencode', 'pi', 'qwen'].includes(e.id)));
    const engine = (e) => h('span', { class: `pill${e.signedIn ? ' ok' : ''}`, 'data-machine-engine': e.id, title: e.models?.length ? `Models: ${e.models.join(', ')}` : '' }, `${e.label}${e.version ? ` ${e.version}` : ''} · ${e.signedIn ? 'signed in' : e.signedIn === false ? 'not signed in' : 'not checked'}${e.models?.length ? ` · ${e.models.length} models` : ''}`);
    const $engines = h('span', { class: 'row small', style: 'gap:4px;flex-wrap:wrap', 'data-machine-engines': mc.id }, found.length ? found.map(engine) : mc.harnessInventory?.length ? null : h('span', { class: 'muted' }, mc.engines?.length ? 'No coding engine installed there' : 'Engines: not reported yet (an older Kriya Host, or it is checking)'));
    const $inventory = mc.harnessInventory?.length ? h('div', { class: 'mc-harnesses', 'data-machine-inventory': mc.id }, h('span', { class: 'muted small' }, 'Harnesses (the agent programs host workers run on, with a model of yours or their own account):'), h('ul', {}, mc.harnessInventory.map((x) => harnessRow(mc, x)))) : null;
    // The host-worker harnesses it can run (Claude Code, Codex, Antigravity): ✓, ⚠ with a condition, or ✗ (why on hover).
    const harness = (x) => h('span', { class: `pill${x.ok && !x.note ? ' ok' : ''}`, 'data-machine-harness': x.id, 'data-ok': x.ok ? '1' : '0', title: x.ok ? x.note || `Host workers with harness ${x.id} run here` : x.why || '' }, `${x.ok ? (x.note ? '⚠' : '✓') : '✗'} ${x.label}${x.note ? ' (no sandbox here)' : ''}`);
    const $harnesses = mc.harnesses?.length ? h('span', { class: 'row small', style: 'gap:4px;flex-wrap:wrap;align-items:center', 'data-machine-harnesses': mc.id }, h('span', { class: 'muted' }, 'Runs host workers on:'), mc.harnesses.map(harness)) : null;
    return h(
      'li',
      { 'data-machine': mc.id },
      h('span', { style: 'display:grid;gap:4px;min-width:0' }, h('span', {}, h('b', {}, mc.label), ' ', h('span', { class: `pill${mc.online ? ' ok' : ''}` }, mc.online ? 'online' : 'offline'), ' ', guardBadge(mc)), h('span', { class: 'muted small' }, facts), $inventory, $engines, $harnesses, mc.ready ? h('span', { class: 'small note' }, mc.ready) : null, guardBox(mc, { refresh, say: (t, k) => say($m, t, k) }), computerBox(mc)),
      h('button', { type: 'button', name: 'machine-remove', 'aria-label': `Remove ${mc.label}`, onclick: remove(mc) }, 'Remove'),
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
    const join = joinShown && Date.parse(joinShown.expiresAt) > Date.now() ? joinShown : null;
    const joinedNow = join && M.machines.some((mc) => Date.parse(mc.createdAt) > Date.parse(join.expiresAt) - 3600_000);
    patch($box, [
      h('h2', {}, 'Machines'),
      h('p', { class: 'muted small' }, 'Computers your assistant can work on directly with Kriya Host: their GPU, Docker, services and files, for host workers (Claude Code, Codex or Antigravity signed in there, or OpenCode, Pi or Qwen Code on a model of yours) and task jobs (a script). Each machine reports the engines installed and signed in on it when it connects. The machine connects out to this Kriya One; nothing is opened on it.'),
      M.machines.length ? h('ul', { class: 'list' }, M.machines.map(machineRow)) : h('p', { class: 'muted small' }, 'No machine yet.'),
      h('h3', {}, 'Add a machine'),
      $fields,
      /^(localhost|127\.|\[::1\])/.test(location.hostname) ? h('p', { class: 'note' }, 'localhost works for this computer only. For another computer, put an address of this one that it can reach (e.g. its LAN or Tailscale address); Kriya One must listen there too (by default it listens on this computer only).') : '',
      h('div', { class: 'row' }, h('button', { class: 'primary', type: 'button', name: 'join-code', onclick: add }, join ? 'New join code' : 'Get a join code')),
      join
        ? h(
            'div',
            { style: 'display:grid;gap:8px', 'data-key': 'join' },
            joinedNow ? h('p', { class: 'msg ok' }, 'Joined. It shows in the list above.') : h('p', { class: 'small' }, `Run this on the machine (Linux or macOS). The code works once, until ${new Date(join.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`),
            h('div', { class: 'devcode', 'aria-label': 'Join code' }, join.code),
            h('div', { class: 'row' }, h('div', { class: 'url', style: 'flex:1 1 240px' }, join.sh), copy(join.sh)),
            // Several Kriya Ones on one machine: this one's Kriya Host has a folder and a service of its own.
            join.instance ? h('p', { class: 'note' }, `This Kriya One is "${join.instance.name}": the commands join with a Kriya Host of its own (${join.instance.env.KRIYA_HOST_HOME}, service ${join.instance.env.KRIYA_HOST_UNIT}), so a machine joined to another Kriya One keeps that join. ${join.instance.note}`) : null,
            // A clicker-only computer joins with the same command (no Node.js needed): docs/CLICKER.md.
            h('p', { class: 'small muted', 'data-join': 'clicker' }, 'Only for a presenter (a meeting-room PC, the laptop at the TV)? Add --clicker-only at the end (Windows: -ClickerOnly): it then runs no jobs. Afterwards, on that machine: kriya-host clicker learn.'),
            join.npx ? h('p', { class: 'small' }, 'Or, with Node.js on the machine (Linux, macOS or Windows):') : null,
            join.npx ? h('div', { class: 'row', 'data-join': 'npx' }, h('div', { class: 'url', style: 'flex:1 1 240px' }, join.npx), copy(join.npx)) : null,
            h('details', {}, h('summary', { class: 'small' }, 'Windows, or join by hand'), h('p', { class: 'small' }, 'Windows (PowerShell):'), h('div', { class: 'row' }, h('div', { class: 'url', style: 'flex:1 1 240px' }, join.ps), copy(join.ps)), h('p', { class: 'small' }, 'With kriya-host already installed:'), h('div', { class: 'row' }, h('div', { class: 'url', style: 'flex:1 1 240px' }, join.join), copy(join.join))),
            M.built.length ? null : h('p', { class: 'note' }, 'This image has no Kriya Host downloads built in, so the install command can’t fetch the program: use the npx command (the program comes from the Kriya portal), or install kriya-host on the machine yourself and use “join by hand”.'),
          )
        : '', // replaceChildren prints a null as "null"
      h('h3', {}, 'Host workers'),
      h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'hw-ask', checked: M.settings.ask, onchange: toggle('ask') }), h('span', { style: 'display:grid;gap:2px' }, h('b', {}, 'Ask me before each host worker'), h('span', { class: 'muted small', style: 'font-weight:400' }, 'Otherwise one starts at once when the assistant asks for it, unless it would lift a guard rail.'))),
      h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'hw-auto-allow', checked: M.settings.autoAllow, onchange: toggle('autoAllow') }), h('span', { style: 'display:grid;gap:2px' }, h('b', {}, 'Also without asking when it lifts a guard rail'), h('span', { class: 'muted small', style: 'font-weight:400' }, 'sudo, restarting the service manager, deleting outside its folder. Off: those always ask you first.'))),
      M.hostWorkers.length ? h('ul', { class: 'list' }, M.hostWorkers.slice(0, 8).map(hwRow)) : h('p', { class: 'muted small' }, 'None yet.'),
      $m,
    ]);
  }
  draw();
  void refresh();
  live($box, refresh);
  every($box, 5000, refresh);
  return $box;
}
