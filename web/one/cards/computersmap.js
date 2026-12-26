// SET2 Advanced › Your computers › Map: Kriya on this computer in the middle and one node per joined computer around
// it (its name, system, memory and state: helpers busy, short of memory, offline since…), from M, which the Machines
// card under it keeps fresh (machines.js polls every 5 s). A node opens that computer's dialog (machinedialog.js:
// overview, its AI sign-ins, folder access, updates). Past 8 computers the rest fold into one "+N more" node.
import { M, S } from '../state.js';
import { every, h, live, svg } from '../ui.js';
import { place } from '../place.js';
import { openMachine } from './machines.js';
import { osOf, runningOn, seenText } from './machinedialog.js';

const MAX = 8;
/** One computer's state on the map → { kind: ok | warn | off, text }. */
export function machineState(mc, hostWorkers = M?.hostWorkers ?? []) {
  if (!mc.online) return { kind: 'off', text: `offline · ${seenText(mc).toLowerCase()}` };
  if (mc.health?.status === 'critical') return { kind: 'warn', text: 'low memory: new work waits' };
  if (mc.health?.warnings?.length) return { kind: 'warn', text: 'working hard' };
  const n = runningOn(hostWorkers, mc.id).length;
  return { kind: 'ok', text: n ? `${n} helper${n === 1 ? '' : 's'} busy` : 'ready' };
}

/** The map as an SVG: the hub and its spokes (colours by class: settings.css .dg). */
export function mapSvg(machines, hostWorkers = []) {
  if (!machines.length) return emptySvg();
  const shown = machines.slice(0, MAX);
  const more = machines.length - shown.length;
  const nodes = more > 0 ? [...shown, { id: '__more', label: `+${more} more`, more: true }] : shown;
  const W = 760;
  const H = nodes.length > 4 ? 520 : 400;
  const cx = W / 2;
  const cy = H / 2;
  const rx = W / 2 - 110;
  const ry = H / 2 - 62;
  const nw = 176;
  const nh = 74;
  const pos = (i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, nodes.length);
    return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) };
  };
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  return svg('svg', { class: 'dg dg-computers', viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': `Your computers: this Kriya and ${machines.length} joined` },
    nodes.map((mc, i) => {
      const p = pos(i);
      const st = mc.more ? { kind: '' } : machineState(mc, hostWorkers);
      const busy = st.kind === 'ok' && st.text.includes('busy');
      return svg('path', { class: `ln${busy && !reduce ? ' on' : ''}${st.kind === 'off' ? ' offl' : ''}`, d: `M ${cx} ${cy} L ${p.x.toFixed(1)} ${p.y.toFixed(1)}` });
    }),
    svg('g', { 'data-node': 'hub' },
      svg('rect', { class: 'n pri', x: cx - 92, y: cy - 40, width: 184, height: 80, rx: 14 }),
      svg('text', { class: 't', x: cx, y: cy - 8, 'text-anchor': 'middle' }, 'Kriya'),
      svg('text', { class: 'm', x: cx, y: cy + 14, 'text-anchor': 'middle' }, S?.name ? `${S.name} · this computer` : 'this computer')),
    nodes.map((mc, i) => {
      const p = pos(i);
      const x = p.x - nw / 2;
      const y = p.y - nh / 2;
      if (mc.more)
        return svg('g', { class: 'node', 'data-node': 'more', tabindex: '0', role: 'link', 'aria-label': `${more} more computers: see the list below` },
          svg('rect', { class: 'n off', x, y, width: nw, height: nh, rx: 12 }),
          svg('text', { class: 't', x: p.x, y: p.y + 5, 'text-anchor': 'middle' }, mc.label));
      const st = machineState(mc, hostWorkers);
      const mem = mc.info?.memGb ?? mc.info?.ramGb ?? mc.info?.totalMemGb;
      const sys = [osOf(mc), mem ? `${Math.round(mem)} GB` : null, mc.info?.gpu ? 'graphics card' : null].filter(Boolean).join(' · ');
      return svg('g', { class: 'node', 'data-node': mc.id, 'data-state': st.kind, tabindex: '0', role: 'button', 'aria-label': `${mc.label}: ${st.text}. Open its settings.` },
        svg('rect', { class: `n ${st.kind}`, x, y, width: nw, height: nh, rx: 12 }),
        svg('circle', { class: `dot ${st.kind}`, cx: x + 16, cy: y + 20, r: 5 }),
        svg('text', { class: 't', x: x + 28, y: y + 25 }, mc.label.length > 17 ? `${mc.label.slice(0, 16)}…` : mc.label),
        svg('text', { class: 'm', x: x + 14, y: y + 45 }, sys.length > 24 ? `${sys.slice(0, 23)}…` : sys || ' '),
        svg('text', { class: st.kind === 'warn' ? 'wt' : st.kind === 'ok' ? 'okt' : 'm', x: x + 14, y: y + 63 }, st.text.length > 24 ? `${st.text.slice(0, 23)}…` : st.text));
    }));
}

/** Only this computer: a short picture, this Kriya and a dashed "Add a computer" that leads to the form below. */
function emptySvg() {
  const hub = (S?.name ? `${S.name} · this computer` : 'this computer');
  return svg('svg', { class: 'dg dg-computers', viewBox: '0 0 760 140', role: 'group', 'aria-label': 'Your computers: only this Kriya so far' },
    svg('path', { class: 'ln offl', d: 'M 330 70 L 450 70' }),
    svg('g', { 'data-node': 'hub' },
      svg('rect', { class: 'n pri', x: 146, y: 30, width: 184, height: 80, rx: 14 }),
      svg('text', { class: 't', x: 238, y: 62, 'text-anchor': 'middle' }, 'Kriya'),
      svg('text', { class: 'm', x: 238, y: 84, 'text-anchor': 'middle' }, hub.length > 26 ? `${hub.slice(0, 25)}…` : hub)),
    svg('g', { class: 'node', 'data-node': 'add', tabindex: '0', role: 'link', 'aria-label': 'Add a computer: the form below' },
      svg('rect', { class: 'n off', x: 450, y: 33, width: 176, height: 74, rx: 12 }),
      svg('text', { class: 't', x: 538, y: 66, 'text-anchor': 'middle' }, '+ Add a computer'),
      svg('text', { class: 'm', x: 538, y: 87, 'text-anchor': 'middle' }, 'it appears here')));
}

export function computersMapCard() {
  const $fig = h('div', { class: 'dg-wrap', 'data-computers-map': '' });
  const $empty = h('p', { class: 'muted small' });
  let shown = '';
  const draw = () => {
    const list = M?.machines ?? [];
    const now = JSON.stringify([!!M, list.map((m) => [m.id, m.label, m.online, m.health?.status, m.lastSeen, m.info?.os]), (M?.hostWorkers ?? []).map((w) => [w.id, w.status, w.machine])]);
    if (now === shown) return;
    shown = now;
    $fig.replaceChildren(mapSvg(list, M?.hostWorkers ?? []));
    $empty.textContent = !M ? 'Loading your computers…' : list.length ? `${list.filter((m) => m.online).length} of ${list.length} online. Click a computer to open its settings: its AI sign-ins, folder access and updates.` : 'Only this computer so far. Add another under “Add a machine” below: it appears here.';
  };
  const open = (e) => {
    const g = e.target.closest?.('g.node');
    if (!g) return;
    if (g.dataset.node === 'add') return void document.querySelector('[data-setting="machines"] input, [data-setting="machines"] button.primary')?.scrollIntoView({ block: 'center' });
    if (g.dataset.node === 'more') return void document.querySelector('[data-setting="machines"] .mc-rows')?.scrollIntoView({ block: 'start' });
    if (!openMachine(g.dataset.node)) place.hash = '#settings/computers/map';
  };
  $fig.addEventListener('click', open);
  $fig.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open(e)));
  const $card = h('section', { class: 'card computersmap-card' },
    h('h2', {}, 'Your computers'),
    h('p', { class: 'muted small' }, 'This Kriya and the computers it can work on. Busy lines move; a computer short of memory turns amber and new work waits.'),
    $fig, $empty);
  draw();
  every($card, 2500, draw);
  return live($card, draw);
}
