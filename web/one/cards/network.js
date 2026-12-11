// Kriya One settings → Devices → Network (server/onenetwork.ts): Kriya runs on this computer, so the assistant reaches
// this computer and the local network like any program you run. A "Can Kriya reach…?" test, and the Kriya data
// folder's disk use.
import { api } from '../core.js';
import { S } from '../state.js';
import { busy, h, live, msg, say } from '../ui.js';

export function networkCard() {
  let v = S.network;
  let shown = ''; // the state the card shows now (JSON): a repaint with the same state changes nothing
  const $mode = h('p', { class: 'muted small', 'data-net': 'mode' }, h('strong', {}, 'On this computer. '), 'The assistant can reach this computer and your local network (printers, a NAS, Home Assistant, another computer) like any program you run. The commands it runs go out through Kriya’s guarded network door (', h('a', { href: '#settings/shield/jail' }, 'Safety shield'), ').');

  // Can Kriya reach…? A TCP connect from the server (on this computer, as the assistant is).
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

  // The Kriya data folder's disk use (and a soft cap when one is set: Kriya watches it).
  const $disk = h('p', { class: 'muted small' });
  const diskText = (d) => {
    if (!d?.capGb) return d?.usedGb != null ? `Kriya data folder: ${d.usedGb} GB used.` : 'No disk cap set for the Kriya data folder.';
    const used = d.usedGb === null ? 'not checked yet' : `${d.usedGb} GB used${d.partial ? ' or more' : ''}`;
    return `Disk: ${used} of the ${d.capGb} GB cap${d.freeGb !== null ? `, ${d.freeGb} GB free on the disk` : ''}.${d.warn ? ` ${d.warn}` : ''}`;
  };
  $disk.textContent = diskText(v?.disk);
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

  shown = JSON.stringify(v);
  const refresh = () => {
    if (JSON.stringify(S.network) === shown) return;
    v = S.network;
    shown = JSON.stringify(v);
    $disk.textContent = diskText(v?.disk);
  };
  return live(h(
    'div',
    { class: 'card', id: 'network-card' },
    h('h2', {}, 'Network'),
    $mode,
    h('h3', { class: 'small', 'data-setting': 'net-probe' }, 'Can Kriya reach…?'),
    h('div', { class: 'row' }, $target, $test),
    $res,
    h('div', { class: 'row', 'data-setting': 'disk' }, $disk, $check),
    $dm,
  ), refresh);
}
