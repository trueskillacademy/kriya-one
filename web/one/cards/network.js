// Kriya One settings → Devices → Network (server/onenetwork.ts, docs/kriya-one/NETWORK.md): the network mode
// (read-only: the installer chooses it), the local network on/off, which of this machine's ports the assistant may
// reach (closed, a list, all), a "Can Kriya reach…?" test, and the disk soft cap the installer set.
import { api } from '../core.js';
import { S } from '../state.js';
import { busy, h, live, msg, say } from '../ui.js';

export function networkCard() {
  let v = S.network;
  let shown = ''; // the state the card shows now (JSON): a repaint with the same state changes nothing
  const $m = msg();
  const $mode = h('p', { class: 'muted small' });
  const $lan = h('input', { type: 'checkbox', id: 'net-lan' });
  // The same choice rows as the other cards (label.choice: the input, then a bold title and a muted line).
  const choice = (val, label, note) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'net-host', value: val }), h('span', {}, h('b', {}, label), h('span', { class: 'muted small' }, note)));
  const $closed = choice('none', 'Closed', 'Recommended: nothing on this machine, except the services saved in Models & services.');
  const $list = choice('ports', 'These ports', 'Only what the assistant needs, e.g. a model server (Ollama 11434) or a database.');
  const $all = choice('all', 'All of it', 'Every service on this machine’s network addresses.');
  const $svc = h('p', { class: 'muted small', 'data-net': 'services' });
  const $ports = h('input', { type: 'text', id: 'net-ports', placeholder: '22, 11434, 8000-8010', 'aria-label': 'Ports of this machine' });
  const $restart = h('button', { type: 'button', hidden: true, 'data-act': 'restart', onclick: () => busy($restart, async () => {
    try {
      await api('/api/one/restart', {});
      say($m, 'Restarting… this page comes back in a few seconds.', 'ok');
      setTimeout(() => location.reload(), 8000);
    } catch (err) {
      say($m, err.message, 'err');
    }
  }) }, 'Restart now');
  const radios = () => [$closed, $list, $all].map((r) => r.querySelector('input'));

  function show() {
    const host = v.mode === 'host';
    $mode.replaceChildren(
      h('strong', {}, host ? 'Host network. ' : 'Bridge (the default). '),
      host ? 'The assistant can reach this machine and the LAN like any program you run: there is no firewall in this mode.' : 'Other machines on your network work as they are; this machine itself is closed except the ports you open here.',
      ' To change the mode, run on this machine: ', h('code', {}, host ? 'kriya-one config --network bridge' : 'kriya-one config --network host'), host ? '' : ' (Linux only).',
    );
    $lan.checked = v.lan;
    const sel = v.hostPorts === 'none' ? 'none' : v.hostPorts === 'all' ? 'all' : 'ports';
    for (const r of [$closed, $list, $all]) {
      const i = r.querySelector('input');
      i.checked = i.value === sel;
      i.disabled = host;
    }
    $lan.disabled = host;
    if (sel === 'ports') $ports.value = v.hostPorts.replace(/,/g, ', ');
    $ports.disabled = host;
    const sp = v.servicePorts ?? [];
    $svc.hidden = host || !sp.length;
    $svc.replaceChildren('Also open for your services: ', h('b', {}, sp.join(', ')), ' (set in ', h('a', { href: '#settings/models/services' }, 'Models & services'), ').');
    $restart.hidden = !v.restart;
    // Drawn with a restart still due: the card's own line says so (no toast: nothing was done just now).
    if (v.restart) ($m.textContent = 'Saved. Kriya One restarts to apply it.'), ($m.className = 'msg ok');
  }

  const $save = h('button', { type: 'button', class: 'primary', 'data-act': 'save-network', onclick: () => busy($save, async () => {
    const sel = radios().find((r) => r.checked)?.value ?? 'none';
    const hostPorts = sel === 'ports' ? $ports.value.trim() || 'none' : sel;
    try {
      v = await api('/api/one/network', { hostPorts, lan: $lan.checked });
      S.network = v;
      shown = JSON.stringify(v);
      show();
      say($m, v.restart ? 'Saved. Kriya One restarts to apply it.' : 'Saved.', v.restart ? 'warn' : 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  }) }, 'Save');
  $ports.addEventListener('focus', () => ($list.querySelector('input').checked = true));

  // Can Kriya reach…? A TCP connect from the server (the same firewall as the assistant's).
  const $target = h('input', { type: 'text', id: 'net-probe', 'data-transient': '', placeholder: '10.0.0.20:8123 or localhost:11434', 'aria-label': 'Address and port to test' });
  const $res = msg();
  const $test = h('button', { type: 'button', 'data-act': 'net-probe', onclick: () => busy($test, async () => {
    say($res, 'Testing…');
    try {
      const r = await api('/api/one/network/probe', { target: $target.value.trim() });
      say($res, r.ok ? `Yes: ${r.target} answers (${r.ms} ms).` : `No: ${r.target}: ${r.error}.`, r.ok ? 'ok' : 'err');
    } catch (err) {
      say($res, err.message, 'err');
    }
  }) }, 'Test');
  $target.addEventListener('keydown', (e) => e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && $test.click());

  // The disk soft cap (install.sh --disk): Docker can't cap a folder, so Kriya One watches it.
  const $disk = h('p', { class: 'muted small' });
  const diskText = (d) => {
    if (!d?.capGb) return 'No disk cap set (the installer’s --disk sets one).';
    const used = d.usedGb === null ? 'not checked yet' : `${d.usedGb} GB used${d.partial ? ' or more' : ''}`;
    return `Disk: ${used} of the ${d.capGb} GB cap${d.freeGb !== null ? `, ${d.freeGb} GB free on the disk` : ''}.${d.warn ? ` ${d.warn}` : ''}`;
  };
  $disk.textContent = diskText(v.disk);
  const $dm = msg();
  const $check = h('button', { type: 'button', 'data-act': 'disk-check', onclick: () => busy($check, async () => {
    say($dm, 'Checking… (up to a minute)');
    try {
      const d = await api('/api/one/network/disk', {});
      v.disk = d;
      shown = JSON.stringify(v);
      $disk.textContent = diskText(d);
      say($dm, d?.warn ? d.warn : 'Checked.', d?.warn ? 'warn' : 'ok');
    } catch (err) {
      say($dm, err.message, 'err');
    }
  }) }, 'Check now');

  show();
  // The card stays the node it is when another card saves (what is chosen and not saved, a test's answer): only
  // when the server's network state changed is it shown again.
  shown = JSON.stringify(v);
  const refresh = () => {
    if (JSON.stringify(S.network) === shown) return;
    v = S.network;
    shown = JSON.stringify(v);
    show();
    $disk.textContent = diskText(v.disk);
  };
  return live(h(
    'div',
    { class: 'card', id: 'network-card' },
    h('h2', {}, 'Network'),
    $mode,
    h('label', { class: 'choice', 'data-setting': 'net-lan' }, $lan, h('span', {}, h('b', {}, 'The local network'), h('span', { class: 'muted small' }, 'Other machines on your LAN and your tailnet (printers, a NAS, Home Assistant, another computer).'))),
    h('h3', { class: 'small', 'data-setting': 'net-host' }, 'This machine (the host)'),
    $closed,
    $list,
    $ports,
    $all,
    $svc,
    h('div', { class: 'row' }, $save, $restart),
    $m,
    h('h3', { class: 'small', 'data-setting': 'net-probe' }, 'Can Kriya reach…?'),
    h('div', { class: 'row' }, $target, $test),
    $res,
    h('div', { class: 'row', 'data-setting': 'disk' }, $disk, $check),
    $dm,
  ), refresh);
}
