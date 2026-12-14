// ⋯ → App → VS Code (server/vscode.ts, docs/kriya-one/vscode.md): a folder picker over the folders the assistant can
// see, then VS Code opens on the canvas with that folder (POST /api/vscode/open). The places first (shared files,
// drafts, micro apps, canvas pages, workers' folders); a click goes into a folder, Up goes back; Open opens the one
// shown. The folder VS Code has open now is where it starts.
import { icon } from '/ui/icons.js';
import { h } from '/ui/kit/dom.js';
import { dialog } from '/ui/kit/kit.js';

/** Open the picker; `api`, `toast` and `show` (the canvas in view, on a phone) from the panel. */
export async function openVsCodePicker({ api, toast, show }) {
  let st;
  try {
    st = await api('/api/vscode');
  } catch (e) {
    return toast(`VS Code: ${e.message}`);
  }
  if (!st.available) {
    await dialog({ title: 'VS Code', body: 'VS Code is not available here: there is no VS Code for the canvas for this computer, and no desktop VS Code was found (install Visual Studio Code).' });
    return;
  }
  // NAT-VSC1: a native install where VS Code can't be on the canvas (no build for this computer, downloads off): the
  // folder opens in the desktop VS Code instead. Not installed yet: Open downloads it, and the canvas shows the progress.
  const desktopOnly = st.native && ['unsupported', 'disabled'].includes(st.install?.state) && !!st.desktop;
  let openBtn = null; // the dialog's Open (off at the places)
  let at = null; // the folder shown ({path, parent, dirs, git}) or null: the places
  const where = h('div', { class: 'vsp-where k-mono', 'aria-live': 'polite' });
  const list = h('ul', { class: 'vsp-list', role: 'list', 'aria-label': 'Folders' });
  const note = h('p', { class: 'vsp-note', role: 'status' });
  const up = h('button', { type: 'button', class: 'k-btn k-btn--secondary k-btn--sm vsp-up', onclick: () => go(at?.parent ?? null) }, icon('chevron-left'), 'Up');
  const body = h('div', { class: 'vsp' }, h('div', { class: 'vsp-bar' }, up, where), list, note);

  const row = (label, sub, p, git) =>
    h('li', {}, h('button', { type: 'button', class: 'vsp-item', 'data-path': p, onclick: () => go(p) },
      icon('folder'), h('span', { class: 'vsp-name' }, label, sub ? h('small', { class: 'k-mono' }, sub) : null), git ? h('span', { class: 'vsp-git', title: 'a git repository: the assistant can show its diff' }, 'git') : null, icon('chevron-right', 'vsp-go')));

  async function go(p) {
    note.textContent = '';
    try {
      at = p ? await api(`/api/vscode/folders?path=${encodeURIComponent(p)}`) : null;
    } catch (e) {
      if (!p) return;
      await go(null);
      note.textContent = e.message;
      return;
    }
    up.disabled = !at;
    // A long path keeps its end (the folder's own name): …/the/last/parts.
    const full = at ? at.path : 'Pick a place, then a folder';
    where.textContent = full.length > 64 ? `…${full.slice(-63)}` : full;
    where.title = full;
    const items = at ? at.dirs.map((d) => row(d.name, null, d.path, d.git)) : st.places.map((r) => row(r.label, r.path, r.path, false));
    list.replaceChildren(...(items.length ? items : [h('li', { class: 'vsp-empty' }, 'No folders in here: Open shows this one.')]));
    openBtn?.toggleAttribute('disabled', !at);
    list.querySelector('button')?.focus({ preventScroll: true });
  }

  // Start where VS Code is now (or at the places).
  if (st.native && st.install?.state && !['ready', 'unsupported', 'disabled'].includes(st.install.state) && !st.install.bundled)
    body.append(h('p', { class: 'vsp-note', 'data-vscode-install': st.install.state }, st.install.state === 'error' ? `VS Code for the canvas: the last download failed (${st.install.error}). Open tries again.` : `The first time, VS Code for the canvas is downloaded${st.install.size ? ` (about ${Math.round(st.install.size / 1048576)} MB)` : ''}: the canvas shows the progress.`));
  const shown = dialog({ title: desktopOnly ? 'Open a folder in your VS Code' : 'Open a folder in VS Code', body, actions: [{ label: 'Cancel', value: null }, { label: 'Open', value: 'open', variant: 'primary' }] });
  const box = document.querySelector('dialog.k-dialog:last-of-type');
  box?.classList.add('vsp-dialog');
  openBtn = box?.querySelector('.k-dialog-acts button:last-child') ?? null;
  await go(st.folder ?? null);
  if ((await shown) !== 'open' || !at) return;
  try {
    if (desktopOnly) {
      await api('/api/vscode/desktop', { folder: at.path });
      return toast('Opened in your VS Code');
    }
    await api('/api/vscode/open', { folder: at.path });
    show?.();
  } catch (e) {
    toast(`VS Code: ${e.message}`);
  }
}

/**
 * VS Code's colours follow this panel's theme (System, Light or Dark): a frame on the canvas origin doesn't get the
 * panel's colour scheme, so the server passes the panel's choice to VS Code's built-in extension (server/vscode.ts
 * setTheme). Said when the panel loads and whenever the theme changes; the panel changed last wins.
 */
export function syncVsCodeTheme(api) {
  const say = () => api('/api/vscode/theme', { mode: window.TSKit?.scheme?.() ?? window.TSKit?.mode() ?? 'system' }).catch(() => {});
  window.addEventListener('ts-themechange', say);
  void say();
}
