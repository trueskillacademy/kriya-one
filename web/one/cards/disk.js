// HY1 · Settings → System → Disk: what old workers left on the machines joined with Kriya Host (server/hosts/
// leftovers.ts, host/leftovers.go). Look for leftovers → tick lines → Move to trash… → approve exactly those lines.
// The trash is emptied after 7 days; until then Put back. Nothing is ticked, looked for or deleted by itself.
import { button, chip, confirm } from '../../kit/kit.js';
import { api } from '../core.js';
import { busy, h, live, msg, say } from '../ui.js';

const KIND = { folder: 'Job folder', state: 'Worker’s notes and logs', engine: 'Old engine version', download: 'Broken-off install' };
export function size(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) (n /= 1000), i++;
  return `${i && n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}
const day = (t) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'not known');
export function ago(t, now = Date.now()) {
  const d = Math.floor((now - Date.parse(t)) / 86_400_000);
  return Number.isFinite(d) ? (d < 1 ? 'today' : d === 1 ? '1 day ago' : `${d} days ago`) : '';
}
const items = (n) => `${n} item${n === 1 ? '' : 's'}`;
const total = (l) => l.reduce((a, x) => a + x.bytes, 0);
const pathOf = (p) => h('code', { class: 'disk-path' }, p);

/** One machine: its button, and what was found. */
function machineBox(mc) {
  const $m = msg();
  const $out = h('div', { class: 'disk-out' });
  const url = `/api/one/machines/${mc.id}/leftovers`;
  let found = null;
  const $look = button({ label: 'Look for leftovers', size: 'sm', icon: 'search', disabled: !mc.online, title: mc.online ? '' : `${mc.label} is offline`, attrs: { name: 'disk-look', 'aria-label': `Look for leftovers on ${mc.label}` }, onClick: () => busy($look, () => look()) });

  async function look(quiet = false) {
    if (!quiet) say($m, `Looking on ${mc.label}. Large folders take a while…`);
    try {
      found = await api(url, { action: 'list' });
      draw();
      if (!quiet) say($m, found.items.length ? `${items(found.items.length)}, ${size(total(found.items))}, can go.` : 'Nothing is left over.', 'ok');
    } catch (err) {
      say($m, err.message, 'err');
    }
  }

  /** What an action answered: how many went well, and each one that didn't, with why. */
  const tell = async (res, did) => {
    const bad = res.results.filter((x) => !x.ok);
    await look(true);
    if (bad.length) $out.prepend(h('div', { class: 'note', role: 'alert', 'data-disk-stayed': '' }, h('b', {}, `${items(bad.length)} stayed as ${bad.length === 1 ? 'it was' : 'they were'}:`), h('ul', { class: 'disk-plain' }, bad.map((x) => h('li', {}, x.path ? [pathOf(x.path), ' '] : null, x.error)))));
    const n = res.results.length - bad.length;
    say($m, n ? `${items(n)} ${did}.` : `Nothing was ${did}.`, bad.length ? 'warn' : 'ok');
  };
  const act = async (body, did) => {
    try {
      say($m, 'Working…');
      await tell(await api(url, body), did);
    } catch (err) {
      say($m, err.message, 'err');
    }
  };

  async function toTrash(btn, picked) {
    const ok = await confirm({
      title: `Move ${items(picked.length)} to the trash?`,
      message: h('div', { class: 'disk-ask' },
        h('p', {}, `On ${mc.label}, ${size(total(picked))}:`),
        h('ul', { class: 'disk-plain', tabindex: '0', 'aria-label': 'What is moved to the trash' }, picked.map((x) => h('li', {}, pathOf(x.path), ` ${size(x.bytes)}`))),
        h('p', {}, 'After 7 days they are deleted for good. Until then you can put them back. The space is free once they are deleted.')),
      ok: 'Move to trash',
      danger: true,
    });
    if (ok) await busy(btn, () => act({ action: 'remove', list: found.list, items: picked.map((x) => x.id) }, 'moved to the trash'));
  }

  async function endWorker(btn, x) {
    if (!(await confirm({ title: `End ${x.name || 'this worker'} for good?`, message: 'It can’t be continued with a message after that. Its files stay until you move them to the trash.', ok: 'End for good', danger: true }))) return;
    await busy(btn, async () => {
      try {
        await api(`/api/one/host-workers/${x.worker}/stop`, {});
        await look();
      } catch (err) {
        say($m, err.message, 'err');
      }
    });
  }

  async function purge(btn, x) {
    if (await confirm({ title: 'Delete it for good now?', message: h('div', {}, h('p', {}, pathOf(x.path)), h('p', {}, 'This can’t be undone.')), ok: 'Delete for good', danger: true })) await busy(btn, () => act({ action: 'purge', items: [x.id] }, 'deleted for good'));
  }

  const facts = (x) => `${KIND[x.kind]}${x.name ? ` · ${x.name}` : ''} · ${size(x.bytes)}${x.lastUsed ? ` · last used ${ago(x.lastUsed)}` : ''}`;
  function draw() {
    const boxes = found.items.map((x) => h('input', { type: 'checkbox', name: 'disk-item', value: x.id, onchange: count }));
    const picked = () => found.items.filter((_, i) => boxes[i].checked);
    const $all = h('input', { type: 'checkbox', name: 'disk-all', onchange: () => (boxes.forEach((b) => (b.checked = $all.checked)), count()) });
    const $go = button({ label: 'Move to trash…', size: 'sm', icon: 'trash-2', disabled: true, attrs: { name: 'disk-trash' }, onClick: () => void toTrash($go, picked()) });
    const $sum = h('span', { class: 'small', 'data-disk-sum': '' });
    function count() {
      const l = picked();
      $go.disabled = !l.length;
      $all.checked = l.length === boxes.length;
      $all.indeterminate = l.length > 0 && l.length < boxes.length;
      $sum.textContent = l.length ? `${items(l.length)} chosen, ${size(total(l))}` : 'Nothing chosen';
    }
    const row = (x, lead, ...more) => h('li', { class: 'disk-row', 'data-disk-path': x.path }, lead, h('div', { class: 'disk-text' }, pathOf(x.path), h('span', { class: 'small' }, facts(x)), ...more));
    $out.replaceChildren(...[
      found.disk ? h('p', { class: 'small' }, `${size(found.disk.avail)} of ${size(found.disk.total)} free on this disk.`) : null,
      found.items.length
        ? h('div', { 'data-disk-items': '' },
            h('label', { class: 'disk-row disk-all' }, $all, h('b', {}, 'Select all')),
            h('ul', { class: 'disk-list' }, found.items.map((x, i) => (boxes[i].setAttribute('aria-label', `${x.path}, ${size(x.bytes)}`), row(x, boxes[i], h('span', { class: 'small' }, x.why))))),
            h('div', { class: 'row' }, $go, $sum))
        : null,
      found.kept.length
        ? h('details', { 'data-disk-kept': '' }, h('summary', {}, `Kept: ${items(found.kept.length)}`),
            h('ul', { class: 'disk-list' }, found.kept.map((x) => {
              const $end = x.worker ? button({ label: 'End for good…', size: 'sm', attrs: { name: 'disk-end' }, onClick: () => void endWorker($end, x) }) : null;
              return row(x, null, h('span', { class: 'small' }, `Kept because ${x.why}.`), $end);
            })))
        : null,
      found.trash.length
        ? h('div', { 'data-disk-trash': '' }, h('h4', {}, `In the trash: ${items(found.trash.length)}, ${size(total(found.trash))}`),
            h('ul', { class: 'disk-list' }, found.trash.map((x) => {
              const $back = button({ label: 'Put back', size: 'sm', attrs: { name: 'disk-restore', 'aria-label': `Put back ${x.path}` }, onClick: () => busy($back, () => act({ action: 'restore', items: [x.id] }, 'put back')) });
              const $now = button({ label: 'Delete now…', size: 'sm', variant: 'danger-quiet', attrs: { name: 'disk-purge', 'aria-label': `Delete ${x.path} now` }, onClick: () => void purge($now, x) });
              return row(x, null, h('span', { class: 'small' }, `Deleted for good after ${day(x.until)}.`), h('div', { class: 'row' }, $back, $now));
            })))
        : null,
    ].filter(Boolean));
    count();
  }
  return h('li', { class: 'disk-machine', 'data-disk-machine': mc.id },
    h('div', { class: 'row disk-head' }, h('b', {}, mc.label), mc.online ? null : chip('Offline', 'off'), $look),
    $m,
    $out);
}

export function diskCard() {
  const $list = h('ul', { class: 'disk-machines' });
  const $m = msg();
  let shown = '';
  const load = async () => {
    try {
      const l = (await api('/api/one/machines')).machines;
      const key = JSON.stringify(l.map((x) => [x.id, x.label, x.online]));
      if (key === shown) return; // what was found stays on the page
      shown = key;
      $list.replaceChildren(...l.map(machineBox));
      say($m, l.length ? '' : 'No computer is joined with Kriya Host. Add one under Your computers.');
    } catch (err) {
      say($m, err.message, 'err');
    }
  };
  const $card = h('section', { class: 'card disk-card', 'data-disk-card': '' },
    h('h2', {}, 'Disk'),
    h('p', { class: 'small' }, 'What finished workers left on your other computers. Kriya shows only folders it made itself, and deletes nothing unless you choose it here.'),
    $m,
    $list);
  void load();
  return live($card, load);
}
