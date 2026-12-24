// MEET-CARDS1 · pick a file or a folder on the computer Kriya runs on, for a card to look in. The lists come from
// GET /api/coach/browse (only places and files the coach may read); on a server without it, from File search's folder
// list (/api/one/files/browse) plus a typed path.
import { button, dialog } from '../kit/kit.js';
import { h } from '../kit/dom.js';
import { icon } from '../icons.js';
import { baseName } from './cardslib.js';

const parentOf = (r) => (r.parent !== undefined ? r.parent : !r.path || r.roots?.includes(r.path) ? null : r.path.replace(/[\\/][^\\/]+$/, '') || '/');

/** Resolves { type: 'file' | 'folder', path }, or null when cancelled. api(path) → JSON or throws (`.status`). */
export async function pickPath({ api }) {
  let picked = null;
  let dlg = null;
  const $where = h('p', { class: 'coach-pick-where', tabindex: '-1' });
  const $list = h('ul', { class: 'coach-pick-list', 'data-coach-pick': '' });
  const $err = h('p', { class: 'coach-err', role: 'alert', hidden: true });
  const $use = button({ label: 'Use this whole folder', icon: 'folder', attrs: { 'data-act': 'pick-folder' } });
  const $typed = h('input', { class: 'k-input', type: 'text', 'aria-label': 'Or type a full path', placeholder: 'Or type a full path', spellcheck: 'false', autocapitalize: 'off' });
  const done = (type, path) => ((picked = { type, path }), dlg.close());
  const typed = (type) => ($typed.value.trim() ? done(type, $typed.value.trim()) : $typed.focus());
  const row = (name, ico, act, onclick, path) => h('li', {}, h('button', { type: 'button', class: 'coach-pick-row', 'data-act': act, title: path, onclick }, icon(ico), h('span', {}, name)));

  let ask = 0;
  async function go(path, focus = true) {
    const mine = ++ask;
    const q = path ? `?path=${encodeURIComponent(path)}` : '';
    let r;
    try {
      r = await api(`/api/coach/browse${q}`).catch((e) => {
        if (e.status !== 404) throw e;
        return api(`/api/one/files/browse${q}`).catch(() => Promise.reject(e));
      });
    } catch (e) {
      if (mine !== ask) return;
      $err.textContent = e.message;
      $err.hidden = false;
      return;
    }
    if (mine !== ask) return; // a later click won
    $err.hidden = true;
    const up = parentOf(r);
    $where.textContent = r.path ?? 'Places Kriya can read';
    $use.hidden = !r.path;
    $use.onclick = () => done('folder', r.path);
    const rows = [
      r.path ? row(up ? `Up to ${baseName(up)}` : 'All places', 'chevron-up', 'pick-up', () => go(up)) : null,
      ...(r.folders ?? []).map((p) => row(r.path ? baseName(p) : p, 'folder', 'pick-open', () => go(p), p)),
      ...(r.files ?? []).map((p) => row(baseName(p), 'file-text', 'pick-file', () => done('file', p), p)),
    ].filter(Boolean);
    $list.replaceChildren(...rows, ...(r.folders?.length || r.files?.length ? [] : [h('li', { class: 'coach-muted' }, 'Nothing here that a card can read.')]));
    $list.scrollTop = 0;
    if (focus) $list.querySelector('button')?.focus();
  }

  $typed.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); // Enter would submit the dialog's form and close it
    typed(/[\\/][^\\/]*\.[a-z0-9]{1,5}$/i.test($typed.value.trim()) ? 'file' : 'folder');
  });
  const body = h('div', { class: 'coach-pick' }, $where, $err, $list, h('div', { class: 'coach-row' }, $use),
    h('div', { class: 'coach-row' }, $typed, button({ label: 'Add file', size: 'sm', attrs: { 'data-act': 'typed-file' }, onClick: () => typed('file') }), button({ label: 'Add folder', size: 'sm', attrs: { 'data-act': 'typed-folder' }, onClick: () => typed('folder') })));
  await dialog({ title: 'Pick a file or folder', body, actions: [{ label: 'Cancel', value: null }], focus: $where, onOpen: (d) => ((dlg = d), go(null)) });
  return picked;
}
