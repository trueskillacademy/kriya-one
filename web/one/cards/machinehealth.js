// HW-CAP: machine health telemetry, warning badges/banners, and optional collapsed "Advanced limits"
// (TasksMax / MemoryMax) for Settings → Devices → Machines.
import { button, chip } from '../../kit/kit.js';
import { api } from '../core.js';
import { busy, h } from '../ui.js';

function shortWarningLabel(w) {
  if (w.kind === 'conntrack') return 'High conntrack';
  if (w.kind === 'procs') return 'High worker procs';
  return 'High load';
}

/** Row chip: calm (null) when healthy or offline; clear warning/critical chip when dangerously high. */
export function healthChip(mc) {
  const health = mc.health;
  if (!mc.online || !health?.warnings?.length) return null;
  const sev = health.status === 'critical' ? 'down' : 'warn';
  const label = health.warnings.length === 1 ? shortWarningLabel(health.warnings[0]) : `${health.warnings.length} health warnings`;
  const title = health.warnings.map((w) => w.message).join(' · ');
  return h('span', { 'data-health-badge': health.status }, chip(label, sev, { dot: true, icon: 'triangle-alert', title }));
}

/** Prominent warning banner in the Machine Dialog Overview tab when load, conntrack %, or worker procs are high. */
export function healthWarningBanner(mc) {
  const health = mc.health;
  if (!mc.online || !health?.warnings?.length) return null;
  const crit = health.status === 'critical';
  return h(
    'div',
    { class: `mc-health-warn${crit ? ' mc-health-warn--critical' : ''}`, role: 'alert', 'data-machine-health-warning': health.status },
    h('b', {}, crit ? 'Machine health critical' : 'Machine health warning'),
    h('ul', { class: 'mc-health-warn-list' }, health.warnings.map((w) => h('li', { 'data-health-kind': w.kind }, w.message))),
  );
}

/** KV items for Load, Conntrack (when reported), Worker processes/RSS, and Isolation/Limits. */
export function healthKvItems(mc, kv) {
  const health = mc.health;
  if (!health) return [];
  const items = [];
  if (health.load1 !== null) {
    const loadText = health.cpus ? `${health.load1.toFixed(2)} (${health.cpus} CPUs)` : health.load1.toFixed(2);
    items.push(kv('Load (1m)', loadText, true));
  }
  if (health.conntrackPct !== null) {
    const ct = health.conntrackCount !== null && health.conntrackMax
      ? `${health.conntrackPct.toFixed(1)}% (${health.conntrackCount.toLocaleString()} / ${health.conntrackMax.toLocaleString()})`
      : `${health.conntrackPct.toFixed(1)}%`;
    items.push(kv('Conntrack', ct, true));
  }
  const procText = health.workerProcs > 0
    ? `${health.workerProcs.toLocaleString()} ${health.workerProcs === 1 ? 'proc' : 'procs'} · ${health.workerRssMB.toLocaleString()} MB`
    : '0 procs';
  items.push(kv('Worker procs', procText, true));
  const lim = health.limits;
  const isoText = health.scopeAvailable === true
    ? `systemd scope · TasksMax ${lim.effectiveTasksMax.toLocaleString()}${lim.effectiveMemoryMax ? ` · MemoryMax ${lim.effectiveMemoryMax}` : ''}`
    : health.scopeAvailable === false
      ? 'Process group (fallback)'
      : 'Not reported';
  items.push(kv('Worker isolation', isoText));
  return items;
}

/**
 * Optional collapsed "Advanced limits" control (founder guidance: liberal defaults by default;
 * power users can expand to tighten TasksMax / MemoryMax per machine).
 */
export function limitsSection(mc, { refresh, say }) {
  const lim = mc.health?.limits ?? { tasksMax: null, memoryMax: null, effectiveTasksMax: 4096, effectiveMemoryMax: null, defaultTasksMax: 4096 };
  const hasOverride = lim.tasksMax !== null || lim.memoryMax !== null;
  const save = (reset) => async (e) => {
    const btn = e.currentTarget ?? e.target;
    const form = btn.closest('[data-machine-limits]');
    const tasksEl = form?.querySelector('input[name="limits-tasks-max"]');
    const memEl = form?.querySelector('input[name="limits-memory-max"]');
    const payload = reset
      ? { tasksMax: null, memoryMax: null }
      : {
          tasksMax: tasksEl?.value.trim() ? Number(tasksEl.value.trim()) : null,
          memoryMax: memEl?.value.trim() || null,
        };
    await busy(btn, async () => {
      try {
        await api(`/api/one/machines/${mc.id}/limits`, payload);
        if (reset && tasksEl) tasksEl.value = '';
        if (reset && memEl) memEl.value = '';
        await refresh();
        say(reset ? `Reset ${mc.label} to liberal defaults (TasksMax ${lim.defaultTasksMax.toLocaleString()}, no memory cap).` : `Saved worker limits for ${mc.label}.`, 'ok');
      } catch (err) {
        say(err.message, 'err');
      }
    });
  };
  return h(
    'details',
    { class: 'mc-limits-details', 'data-key': `mc-limits-${mc.id}`, 'data-machine-limits': mc.id },
    h(
      'summary',
      { class: 'mc-limits-summary' },
      h('span', {}, 'Advanced limits'),
      hasOverride ? chip(`Custom (${[lim.tasksMax ? `TasksMax ${lim.tasksMax}` : null, lim.memoryMax ? `MemoryMax ${lim.memoryMax}` : null].filter(Boolean).join(', ')})`, 'info') : h('span', { class: 'small muted' }, `Default: TasksMax ${lim.defaultTasksMax.toLocaleString()}, MemoryMax off`),
    ),
    h(
      'div',
      { class: 'mc-limits-body' },
      h('p', { class: 'small muted' }, `Each worker on Linux runs in its own systemd scope so all processes are reaped cleanly on stop. Defaults are intentionally liberal (TasksMax ${lim.defaultTasksMax.toLocaleString()}, MemoryMax off) so heavy builds and ML jobs are never interrupted. Set tighter caps here only when needed.`),
      h(
        'div',
        { class: 'mc-limits-fields' },
        h(
          'label',
          { class: 'mc-limits-field' },
          h('span', { class: 'small' }, h('b', {}, 'Max processes per worker'), ' ', h('span', { class: 'muted mono' }, '(TasksMax)')),
          h('input', { type: 'number', name: 'limits-tasks-max', class: 'k-input', min: '64', max: '65536', step: '1', inputmode: 'numeric', placeholder: `${lim.defaultTasksMax} (default)`, value: lim.tasksMax !== null ? String(lim.tasksMax) : '', 'aria-label': `Max processes per worker on ${mc.label}` }),
        ),
        h(
          'label',
          { class: 'mc-limits-field' },
          h('span', { class: 'small' }, h('b', {}, 'Max memory per worker'), ' ', h('span', { class: 'muted mono' }, '(MemoryMax)')),
          h('input', { type: 'text', name: 'limits-memory-max', class: 'k-input', placeholder: 'Off (e.g. 80% or 32G)', maxlength: '20', value: lim.memoryMax ?? '', 'aria-label': `Max memory per worker on ${mc.label}` }),
        ),
      ),
      h(
        'div',
        { class: 'row', style: 'gap:8px;flex-wrap:wrap' },
        button({ label: 'Save limits', size: 'sm', variant: 'primary', attrs: { name: 'limits-save', 'aria-label': `Save worker limits for ${mc.label}` }, onClick: save(false) }),
        hasOverride ? button({ label: 'Reset to defaults', size: 'sm', attrs: { name: 'limits-reset', 'aria-label': `Reset worker limits for ${mc.label}` }, onClick: save(true) }) : null,
      ),
    ),
  );
}
