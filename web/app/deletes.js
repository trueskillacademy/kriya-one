// CV1: deleting a canvas item and its files from the panel (the ⋯ menu on the item bar → Delete…), and the Recently
// deleted view (the canvas ⋯ menu) with Restore. The user's own click on Delete is the approval; the server checks
// what may go (server/deletes.ts: inside the assistant's workspace only) and moves it to the trash for 7 days.
import { dialog, openMenu } from '/ui/kit/kit.js';
import { icon } from '/ui/icons.js';
import { api } from '/ui/app/api.js';
import { itemMenuExtras, registerItemMenu, registerView, setView } from '/ui/app/canvas.js';
import { h, toast, toastAction } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';

const $body = document.getElementById('canvas-body');

const size = (b) => (b < 1024 ? `${b} B` : b < 1024 ** 2 ? `${(b / 1024).toFixed(1)} KB` : b < 1024 ** 3 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${(b / 1024 ** 3).toFixed(2)} GB`);
const count = (n) => `${n} file${n === 1 ? '' : 's'}`;
const when = (iso) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** The ⋯ button at the end of an item bar: Close, Delete…, Recently deleted. */
function itemMenu(item) {
  const b = h('button', { type: 'button', class: 'ghost icon-btn item-more', title: 'More', 'aria-label': `More for ${item.title}` }, icon('ellipsis'));
  b.addEventListener('click', () => {
    const extras = itemMenuExtras(item);
    openMenu(b, [
      ...extras,
      ...(extras.length ? ['-'] : []),
      { label: 'Close tab', icon: 'x', run: () => api(`/api/canvas/${item.id}/close`, {}) },
      ...(S.viewer?.role === 'shared' ? [] : ['-', { label: 'Delete…', icon: 'trash-2', danger: true, run: () => void confirmDelete(item.id) }, { label: 'Recently deleted', icon: 'undo-2', run: () => setView('trash') }]),
    ], { label: `${item.title}: more` });
  });
  return b;
}
registerItemMenu(itemMenu);

/** The confirmation: the item, the folder it came from (files, size, the first names), "Also delete its files". */
export async function confirmDelete(id) {
  let plan;
  try {
    plan = await api(`/api/canvas/${id}/delete`);
  } catch (e) {
    return toast(e.message);
  }
  const has = plan.files.length > 0;
  const box = h('input', { type: 'checkbox', id: 'del-files', checked: has, disabled: !has });
  const filesBlock = plan.files.map((f) =>
    h('div', { class: 'del-folder' },
      h('div', { class: 'del-path mono' }, icon(f.folder ? 'folder' : 'paperclip'), h('span', {}, f.path)),
      h('div', { class: 'del-meta' }, `${f.folder ? 'Folder · ' : ''}${count(f.files)} · ${size(f.bytes)}`),
      f.folder && f.list.length ? h('ul', { class: 'del-list mono' }, f.list.map((n) => h('li', {}, n)), f.more ? h('li', { class: 'more' }, `… and ${f.files - f.list.length} more`) : null) : null));
  const body = h('div', { class: 'del-body' },
    h('p', {}, `The canvas item “${plan.item.title}”${plan.item.kind === 'tool' ? '' : ` and its ${plan.item.versions} stored version${plan.item.versions === 1 ? '' : 's'}`} will be removed.`),
    ...filesBlock,
    plan.kept.length ? h('div', { class: 'del-kept' }, plan.kept.map((k) => h('div', {}, icon('shield-check'), h('span', {}, `${k.path}: ${k.reason.replace(/^kept: /, 'kept, ')}`)))) : null,
    h('label', { class: `del-check${has ? '' : ' off'}`, for: 'del-files' }, box, h('span', {}, has ? 'Also delete its files' : 'No files of its own in the workspace to delete')),
    h('p', { class: 'del-note' }, icon('undo-2'), `You can restore it from Recently deleted for ${plan.trashDays} days.`));
  const ok = await dialog({ title: `Delete “${plan.item.title}”?`, body, tone: 'danger', actions: [{ label: 'Cancel', value: false, autofocus: true }, { label: 'Delete', value: true, variant: 'danger' }] });
  if (ok !== true) return;
  try {
    const r = await api(`/api/canvas/${id}/delete`, { delete_files: has && box.checked });
    const what = `Deleted “${plan.item.title}”${r.deleted.length ? ` and ${count(r.deleted.reduce((n, d) => n + d.files, 0))}` : ''}`;
    if (r.trash_id) toastAction(what, { action: 'Undo', run: () => restore(r.trash_id) });
    else toast(what);
    if (r.skipped?.length) toast(`Kept: ${r.skipped.map((s) => s.path).join(', ')}`, 6000);
  } catch (e) {
    toast(e.message);
  }
}

async function restore(id) {
  try {
    const r = await api(`/api/trash/${id}/restore`, {});
    toast(r.item_id ? 'Restored to the canvas' : `Restored ${r.paths.join(', ')}`);
    if (S.view === 'trash') renderTrash();
  } catch (e) {
    toast(e.message, 6000);
  }
}

// ---------------- Recently deleted ----------------

async function renderTrash() {
  const { entries, days } = await api('/api/trash').catch((e) => ({ entries: [], days: 7, error: e.message }));
  if (S.view !== 'trash') return;
  const rows = entries.slice().reverse().map((e) =>
    h('div', { class: 'trash-row', 'data-id': e.id },
      h('div', { class: 'trash-main' },
        h('div', { class: 'trash-title' }, icon(e.kind === 'canvas' ? 'layout-grid' : 'folder'), h('b', {}, e.title || '(untitled)'), e.kind === 'canvas' ? h('span', { class: 'kind' }, 'canvas item') : null),
        e.paths.length ? h('div', { class: 'trash-paths mono' }, e.paths.join(' · ')) : null,
        h('div', { class: 'trash-meta' }, `Deleted ${when(e.deletedAt)}${e.by === 'approval' ? ' (approved)' : ''}${e.files ? ` · ${count(e.files)} · ${size(e.bytes)}` : ''} · removed for good on ${day(e.purgeAt)}`)),
      h('button', { type: 'button', class: 'primary', onclick: () => restore(e.id) }, icon('rotate-ccw'), 'Restore')));
  $body.replaceChildren(h('div', { class: 'view trash-view' },
    h('div', { class: 'trash-head' }, h('h2', {}, 'Recently deleted'), h('p', { class: 'muted' }, `Deleted canvas items and files stay here ${days} days, then they're removed for good.`)),
    rows.length ? h('div', { class: 'trash-list' }, rows) : h('div', { class: 'empty' }, h('p', { class: 'muted' }, 'Nothing deleted in the last 7 days.'))));
}
registerView('trash', renderTrash);
