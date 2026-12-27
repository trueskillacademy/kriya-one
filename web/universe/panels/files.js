// Files in the OS view: the folders Kriya may see (the shared folder, what was made here, the linked folders), as tiles
// or a list, a search by name, a preview of pictures, PDF, text, sound and video; presentations, tables and documents
// open in Presentation, Sheets and Document. "Link a folder" links a folder of the computer Kriya runs on in two steps
// (which folder, then what Kriya may do), through the same shares as Settings → Shared folders (server/osfiles.ts).
// Names come from the server and are only ever text here. The page never sends a path to read: a place and names.
import { button, ic, make, sizeText, statusLine, styles, twoPane, whenText } from './ui.js';
import { download, kindWord, OPENS, preview } from './preview.js';

const KIND_ICON = { folder: 'folder', picture: 'image', pdf: 'file-text', text: 'file-text', sound: 'music', video: 'film', presentation: 'presentation', sheets: 'sheet', document: 'file-text', other: 'file', outside: 'link' };
const THUMB_MAX = 8 * 1024 * 1024;

export function mount(el, desk, opts = {}) {
  styles();
  const two = twoPane(desk, { narrow: 600, cls: 'osp-files', listLabel: 'Folders', backLabel: 'All folders' });
  el.replaceChildren(two.el);
  const S = { places: [], link: { can: false, why: '' }, at: null, dir: [], items: [], total: 0, more: false, view: 'tiles', sel: null, q: '', hits: null, linking: null, error: '' };
  let pv = null;
  let seq = 0;
  const say = statusLine();
  const api = (p, body) => desk.api(`/api/os/files/${p}`, body === undefined ? undefined : { method: 'POST', body });
  const placeOf = (id = S.at) => S.places.find((p) => p.id === id);
  const sepOf = (p) => (p.path.includes('\\') && !p.path.includes('/') ? '\\' : '/');
  const absOf = (place, dir, name) => [place.path.replace(/[\\/]+$/, ''), ...dir, ...(name ? [name] : [])].join(sepOf(place));
  let title = 'Files';
  const setTitle = (t) => {
    title = t;
    desk.title?.(t);
    el.dispatchEvent(new CustomEvent('os-title', { detail: t, bubbles: true }));
  };

  // ------------------------------------------------------------ the left side: places
  function drawPlaces() {
    const row = (p) => {
      const b = make('button', { type: 'button', className: 'osp-row', onclick: () => go({ tab: p.id }) },
        make('span', { className: `fo${p.kind === 'linked' ? ' ln' : ''}`, attrs: { 'aria-hidden': 'true' } }),
        make('span', { className: 'tx', textContent: p.name }));
      if (p.kind === 'linked') b.setAttribute('aria-label', `${p.name}, linked, ${p.mode === 'ro' ? 'look only' : 'look and change'}`);
      if (p.id === S.at && !S.linking) b.setAttribute('aria-current', 'true');
      return b;
    };
    const here = S.places.filter((p) => p.kind === 'here');
    const linked = S.places.filter((p) => p.kind === 'linked');
    two.list.replaceChildren(...[
      make('h3', { textContent: 'Here' }), ...here.map(row),
      make('h3', { textContent: desk.phone ? 'From the computer Kriya runs on' : 'From this computer' }),
      ...(linked.length ? linked.map(row) : [make('p', { className: 'osp-quiet', textContent: 'No folder linked yet.' })]),
      button('Link a folder', startLink, { cls: `btn go f-link${S.linking ? ' on' : ''}`, icon: 'link' }),
      desk.phone ? make('p', { className: 'osp-quiet', textContent: 'A folder of the computer Kriya runs on, not of this phone.' }) : null,
    ].filter(Boolean));
  }

  // ------------------------------------------------------------ the folder
  const head = make('div', { className: 'f-head' });
  const findField = make('input', { type: 'search', className: 'osp-find', placeholder: 'Search by name', autocomplete: 'off', attrs: { 'aria-label': 'Search by name in this folder' } });
  const body = make('div', { className: 'f-body' });
  const aside = make('aside', { className: 'f-prev', hidden: true, attrs: { 'aria-label': 'Preview' } });
  const main = make('div', { className: 'f-mainin' }, head, body, say);
  two.detail.replaceChildren(main, aside);

  async function loadPlaces() {
    const r = await api('places');
    S.places = r.places;
    S.link = r.link;
    if (!placeOf()) {
      S.at = S.places[0]?.id ?? null;
      S.dir = [];
    }
    drawPlaces();
  }

  async function load(from = 0) {
    const my = ++seq;
    const place = placeOf();
    if (!place) {
      body.replaceChildren(make('p', { className: 'pv-none', textContent: 'There is no folder Kriya may show yet. Link one of this computer’s folders.' }));
      return drawHead();
    }
    try {
      const q = new URLSearchParams({ place: place.id, dir: JSON.stringify(S.dir), from: String(from) });
      const r = await api(`list?${q}`);
      if (my !== seq) return;
      S.items = from ? [...S.items, ...r.items] : r.items;
      S.total = r.total;
      S.more = r.more;
      S.error = '';
    } catch (e) {
      if (my !== seq) return;
      if (e.code === 'gone' && S.dir.length) {
        say.textContent = 'That folder is not there any more.';
        S.dir = [];
        return load();
      }
      if (e.code === 'no_place') {
        await loadPlaces();
        return load();
      }
      S.items = [];
      S.error = e.error || e.message || 'This folder can’t be read.';
    }
    drawHead();
    drawItems();
  }

  /** The folder on the screen changed: only what is different is drawn again. Nothing scrolls, and the keyboard stays. */
  async function refresh() {
    const place = placeOf();
    if (!place || S.linking || S.hits) return;
    const my = seq;
    const items = [];
    let r;
    try {
      do {
        r = await api(`list?${new URLSearchParams({ place: place.id, dir: JSON.stringify(S.dir), from: String(items.length) })}`);
        items.push(...r.items);
      } while (r.more && r.items.length && items.length < S.items.length);
    } catch {
      return void (my === seq && load()); // it is gone: said there
    }
    if (my !== seq || S.linking || S.hits) return;
    if (!S.error && r.more === S.more && JSON.stringify(items) === JSON.stringify(S.items)) return;
    const before = S.items;
    Object.assign(S, { items, total: r.total, more: r.more, error: '' });
    const had = body.contains(document.activeElement) ? document.activeElement.dataset.name : undefined;
    drawItems(true);
    if (had) [...body.querySelectorAll('.f-it')].find((x) => x.dataset.name === had)?.focus({ preventScroll: true });
    if (!pv || !S.sel || JSON.stringify(S.sel.dir) !== JSON.stringify(S.dir)) return;
    const now = items.find((x) => x.name === S.sel.name);
    const was = before.find((x) => x.name === S.sel.name);
    if (now && was && (now.at !== was.at || now.size !== was.size) && ![...aside.querySelectorAll('audio, video')].some((m) => !m.paused)) showPreview(now, S.dir, false);
  }

  function drawHead() {
    const place = placeOf();
    const kids = [];
    if (S.dir.length) kids.push(make('button', { type: 'button', className: 'ib', title: 'Up', onclick: () => openDir(S.dir.slice(0, -1)), attrs: { 'aria-label': `Up to ${S.dir.at(-2) ?? place.name}` } }, ic('folder-up')));
    const crumbs = make('nav', { className: 'crumbs', attrs: { 'aria-label': 'Where you are' } });
    if (place) {
      const parts = [place.name, ...S.dir];
      parts.forEach((p, i) => {
        if (i) crumbs.append(make('span', { className: 'sep', textContent: '›', attrs: { 'aria-hidden': 'true' } }));
        if (i === parts.length - 1) crumbs.append(make('h2', { textContent: p }));
        else crumbs.append(make('button', { type: 'button', className: 'crumb', textContent: p, onclick: () => openDir(S.dir.slice(0, i)) }));
      });
    }
    kids.push(crumbs);
    if (place?.kind === 'linked') {
      kids.push(make('span', { className: 'badge-l' }, ic('link'), make('span', { textContent: place.mode === 'ro' ? 'Linked. Look only: Kriya is told not to change anything here.' : 'Linked. Kriya may look and change.' })));
      kids.push(button('Unlink', () => askUnlink(place), { cls: 'btn sm' }));
    }
    const sp = make('span', { className: 'sp' });
    const view = make('div', { className: 'osp-seg', attrs: { role: 'group', 'aria-label': 'Show as' } },
      ...[['tiles', 'Tiles', 'layout-grid'], ['list', 'List', 'list']].map(([v, t, i]) => make('button', { type: 'button', title: t, onclick: () => ((S.view = v), drawHead(), drawItems()), attrs: { 'aria-pressed': String(S.view === v), 'aria-label': t } }, ic(i))));
    const typing = document.activeElement === findField; // moving it takes the keyboard from it
    head.replaceChildren(...kids, sp, findField, view);
    if (typing) findField.focus();
    setTitle(place ? [place.name, ...S.dir].at(-1) : 'Files');
  }

  // Tiles get small pictures, a few at a time, when they come into view.
  let thumbs = [];
  const seen = new IntersectionObserver((es) => {
    for (const e of es) if (e.isIntersecting) seen.unobserve(e.target), queue.push(e.target), pump();
  });
  const queue = [];
  let running = 0;
  function pump() {
    while (running < 3 && queue.length) {
      const t = queue.shift();
      if (!t.isConnected) continue;
      running++;
      const { place, dir, name } = t.thumb;
      import('./preview.js').then(({ bytes }) => bytes(place, dir, name, /\.svg$/i.test(name) ? 'image/svg+xml' : 'image/png')).then((b) => {
        const u = URL.createObjectURL(b);
        thumbs.push(u);
        const img = make('img', { alt: '', decoding: 'async', src: u });
        img.onerror = () => img.remove();
        t.replaceChildren(img);
      }, () => {}).finally(() => ((running--), pump()));
    }
  }
  const dropThumbs = () => {
    for (const u of thumbs) URL.revokeObjectURL(u);
    thumbs = [];
    queue.length = 0;
  };

  function itemEl(it, where = null) {
    const place = placeOf();
    const dir = where ?? S.dir;
    const pv = make('span', { className: `pv k-${it.kind}`, attrs: { 'aria-hidden': 'true' } }, it.kind === 'folder' ? make('span', { className: 'folder' }) : ic(KIND_ICON[it.kind] ?? 'file'));
    if (S.view === 'tiles' && it.kind === 'picture' && it.size <= THUMB_MAX) {
      pv.thumb = { place: place.id, dir, name: it.name };
      seen.observe(pv);
    }
    const about = it.kind === 'folder' ? 'Folder' : it.kind === 'outside' ? 'A link to a place outside this folder' : `${kindWord(it.kind)}, ${sizeText(it.size)}`;
    const b = make('button', { type: 'button', className: 'f-it', onclick: () => ((pressed = { it, dir }), pick(it, dir)) },
      pv, make('b', { textContent: it.name }),
      make('small', { textContent: where ? `in ${[place.name, ...where].join(' › ')}` : S.view === 'list' ? about : it.kind === 'folder' ? 'Folder' : whenText(it.at) }),
      S.view === 'list' && !where ? make('small', { className: 'when', textContent: whenText(it.at) }) : null);
    b.dataset.name = it.name;
    b.setAttribute('aria-label', `${it.name}, ${about}${where ? `, in ${[place.name, ...where].join(', ')}` : ''}`);
    if (S.sel && S.sel.name === it.name && JSON.stringify(S.sel.dir) === JSON.stringify(dir)) b.setAttribute('aria-pressed', 'true');
    if (it.kind === 'outside') b.disabled = true;
    return b;
  }

  let drawn = new Map(); // what an item says → its element, in the folder as it is drawn now
  function drawItems(again = false) {
    if (!again) dropThumbs(), drawn.clear();
    if (S.linking) return;
    if (S.error) return body.replaceChildren(make('p', { className: 'pv-none', textContent: S.error }));
    const hits = S.hits;
    const list = hits ? hits.hits : S.items;
    const grid = make('div', { className: S.view === 'list' ? 'f-rows' : 'f-grid', attrs: { role: 'list' } });
    grid.addEventListener('keydown', arrows);
    const now = new Map();
    for (const it of list) {
      const key = JSON.stringify(it);
      const li = drawn.get(key) ?? make('div', { attrs: { role: 'listitem' } }, itemEl(it, hits ? it.dir : null));
      now.set(key, li);
      grid.append(li);
    }
    drawn = now;
    const kids = [];
    if (hits) kids.push(make('p', { className: 'osp-quiet', attrs: { role: 'status' }, textContent: list.length ? `${list.length}${hits.done ? '' : '+'} found for “${S.q}”${hits.done ? '' : '. Only the first ones are shown.'}` : `Nothing here is called “${S.q}”.` }));
    else if (!list.length) kids.push(make('p', { className: 'pv-none', textContent: 'This folder is empty.' }));
    kids.push(grid);
    if (!hits && S.more) kids.push(button(`Show more (${S.items.length} of ${S.total})`, () => void load(S.items.length), { cls: 'btn more' }));
    body.replaceChildren(...kids);
  }

  // Arrow keys move between the files, as in a file window.
  function arrows(e) {
    const all = [...e.currentTarget.querySelectorAll('.f-it:not(:disabled)')];
    const i = all.indexOf(document.activeElement);
    if (i < 0) return;
    const cols = S.view === 'list' ? 1 : Math.max(1, Math.round(e.currentTarget.clientWidth / (all[0].parentElement.offsetWidth || 1)));
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + cols, ArrowUp: i - cols, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, to))]?.focus();
  }

  function openDir(dir) {
    S.dir = dir;
    S.sel = null;
    clearFind();
    closePreview();
    void load();
  }
  // The first press shows the preview (or the folder) and the files move: the second press of a double-click counts for
  // the file that got the first one, whatever lies under the pointer by then.
  let pressed = null;
  two.el.addEventListener('click', (e) => {
    if (e.detail < 2) return void (pressed = null); // a new press, or the keyboard
    if (!pressed) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.detail === 2) openIn(pressed.it, pressed.dir);
  }, true);
  function pick(it, dir) {
    if (it.kind === 'outside') return;
    if (it.kind === 'folder') return openDir([...dir, it.name]);
    if (S.hits && JSON.stringify(dir) !== JSON.stringify(S.dir)) {
      // A file found further down: go to its folder, with it chosen.
      S.dir = dir;
      clearFind();
      return void load().then(() => pick(S.items.find((x) => x.name === it.name) ?? it, dir));
    }
    S.sel = { name: it.name, dir };
    for (const b of body.querySelectorAll('.f-it')) b.toggleAttribute('aria-pressed', b.dataset.name === it.name);
    for (const b of body.querySelectorAll('.f-it[aria-pressed]')) b.setAttribute('aria-pressed', 'true');
    showPreview(it, dir);
  }
  function showPreview(it, dir, take = true) {
    pv?.close();
    aside.hidden = false;
    two.detail.classList.add('with-prev');
    const close = make('button', { type: 'button', className: 'ib shut', title: 'Close the preview', onclick: () => closePreview(true), attrs: { 'aria-label': desk.phone ? 'Back to the folder' : 'Close the preview' } }, ic(desk.phone ? 'arrow-left' : 'x'));
    const box = make('div', { className: 'pv-box' });
    aside.replaceChildren(close, box);
    pv = preview(box, {
      place: S.at, dir, item: it,
      openApp: () => openIn(it, dir),
      onGone: () => {
        say.textContent = `“${it.name}” is not there any more.`;
        void load();
      },
    });
    if (desk.phone && take) close.focus();
  }
  function closePreview(focus = false) {
    pv?.close();
    pv = null;
    const had = S.sel;
    aside.hidden = true;
    aside.replaceChildren();
    two.detail.classList.remove('with-prev');
    if (focus && had) {
      S.sel = null;
      const b = [...body.querySelectorAll('.f-it')].find((x) => x.dataset.name === had.name);
      b?.removeAttribute('aria-pressed');
      b?.focus();
    }
  }
  function openIn(it, dir) {
    const own = OPENS[it.kind];
    if (!own) return;
    desk.openApp(own[0], { path: absOf(placeOf(), dir, it.name) });
  }

  // ------------------------------------------------------------ search
  let findTimer = 0;
  let finding = 0; // the search that counts; a folder that is still on its way comes in beside it
  const clearFind = () => {
    clearTimeout(findTimer);
    finding++;
    findField.value = '';
    S.q = '';
    S.hits = null;
  };
  findField.addEventListener('input', () => {
    clearTimeout(findTimer);
    findTimer = setTimeout(async () => {
      S.q = findField.value.trim();
      const my = ++finding;
      if (!S.q) {
        S.hits = null;
        return drawItems();
      }
      const q = new URLSearchParams({ place: S.at, dir: JSON.stringify(S.dir), q: S.q });
      try {
        const r = await api(`find?${q}`);
        if (my !== finding) return;
        S.hits = r;
      } catch (e) {
        if (my !== finding) return;
        S.hits = { hits: [], done: true };
        say.textContent = e.error || 'The search did not work.';
      }
      drawItems();
    }, 220);
  });
  findField.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && findField.value) {
      e.stopPropagation();
      clearFind();
      drawItems();
    } else if (e.key === 'ArrowDown') body.querySelector('.f-it')?.focus();
  });

  // ------------------------------------------------------------ link a folder: which folder, then what Kriya may do
  function startLink() {
    closePreview();
    S.linking = { step: 1, at: null, folders: [], up: null, chosen: null, mode: 'ro', note: '' };
    two.show('detail');
    drawPlaces();
    if (!S.link.can) return drawLink();
    void browse('');
  }
  async function browse(ticket) {
    const L = S.linking;
    try {
      const r = await api(`browse?${new URLSearchParams({ at: ticket })}`);
      if (S.linking !== L) return;
      Object.assign(L, { at: r.at, up: r.up, folders: r.folders, note: '' });
    } catch (e) {
      L.note = e.error || 'This folder can’t be opened.';
    }
    drawLink();
  }
  async function system() {
    const L = S.linking;
    try {
      const res = await window.kriyaDesktop.pickFolder();
      const path = typeof res === 'string' ? res : res && !res.cancelled && typeof res.path === 'string' ? res.path : '';
      if (res && res.ok === false) throw new Error('The folder window did not open. Pick the folder below.');
      if (!path.trim()) return;
      const r = await api('check', { path });
      choose(r.folder);
    } catch (e) {
      L.note = e.error || e.message;
      drawLink();
    }
  }
  function choose(f) {
    const L = S.linking;
    if (f.linked) L.note = `“${f.name}” is linked already.`;
    else if (f.why) L.note = f.why;
    else Object.assign(L, { step: 2, chosen: f, note: '' });
    drawLink();
    if (L.step === 2) main.querySelector('.lk-may [aria-pressed="true"]')?.focus();
    else main.querySelector('.lk-note')?.focus();
  }
  function drawLink() {
    const L = S.linking;
    const where = desk.phone ? 'the computer Kriya runs on' : 'this computer';
    const close = make('button', { type: 'button', className: 'ib', title: 'Close', onclick: endLink, attrs: { 'aria-label': 'Close, link nothing' } }, ic('x'));
    const kids = [make('div', { className: 'f-head' }, make('h2', { textContent: `Link a folder of ${where}` }), make('span', { className: 'sp' }), close)];
    if (!S.link.can) {
      kids.push(make('p', { className: 'lk-note', tabIndex: -1, textContent: S.link.why }));
      head.replaceChildren();
      body.replaceChildren(make('div', { className: 'link' }, ...kids));
      return;
    }
    kids.push(make('p', { className: 'stp', textContent: L.step === 1 ? 'Step 1 of 2. Which folder?' : `Step 2 of 2. What may Kriya do in “${L.chosen.name}”?` }));
    if (desk.phone) kids.push(make('p', { className: 'osp-quiet', textContent: 'This is a folder of the computer Kriya runs on, not of this phone.' }));
    if (L.step === 1) {
      if (typeof window.kriyaDesktop?.pickFolder === 'function' && !desk.phone) kids.push(button('Choose with this computer’s folder window', () => void system(), { cls: 'btn go', icon: 'folder' }), make('p', { className: 'osp-quiet', textContent: 'Or pick one here:' }));
      const listEl = make('div', { className: 'lk-list', attrs: { role: 'list', 'aria-label': L.at ? `Folders in ${L.at.name}` : 'Folders' } });
      listEl.addEventListener('keydown', arrows);
      if (L.at) {
        const row = make('div', { className: 'lk-at' }, L.up !== undefined ? button(L.up ? 'Up' : 'All places', () => void browse(L.up ?? ''), { cls: 'btn sm', icon: 'folder-up' }) : null, make('b', { textContent: L.at.name }), make('span', { className: 'sp' }));
        if (!L.at.why && !L.at.linked) row.append(button(`Choose “${L.at.name}”`, () => choose(L.at), { cls: 'btn go sm' }));
        else row.append(make('small', { textContent: L.at.linked ? 'Linked already' : L.at.why }));
        kids.push(row);
      }
      for (const f of L.folders) {
        const b = make('button', { type: 'button', className: 'f-it', onclick: () => void browse(f.ticket) }, make('span', { className: 'folder', attrs: { 'aria-hidden': 'true' } }), make('span', { className: 'tx' }, make('b', { textContent: f.name }), make('small', { textContent: f.linked ? 'Linked already' : f.why ?? 'Open to look inside' })), ic('chevron-right'));
        b.setAttribute('aria-label', `${f.name}${f.linked ? ', linked already' : f.why ? `, ${f.why}` : ''}. Open to look inside.`);
        listEl.append(make('div', { attrs: { role: 'listitem' } }, b));
      }
      if (!L.folders.length) listEl.append(make('p', { className: 'osp-quiet', textContent: L.at ? 'No folders in here.' : 'No folders found.' }));
      kids.push(listEl);
    } else {
      const may = make('div', { className: 'lk-may', attrs: { role: 'radiogroup', 'aria-label': 'What Kriya may do' } });
      for (const [k, n, d] of [['ro', 'Look only', 'Kriya is told not to change anything here. It can open the files.'], ['rw', 'Look and change', 'Kriya can open the files and change them.']]) {
        const b = make('button', { type: 'button', onclick: () => ((L.mode = k), drawLink(), main.querySelector(`.lk-may [data-v="${k}"]`)?.focus()), attrs: { 'aria-pressed': String(L.mode === k), 'data-v': k } }, make('b', { textContent: n }), make('span', { textContent: d }));
        may.append(b);
      }
      kids.push(make('p', { className: 'lk-path', textContent: L.chosen.path }), may,
        make('div', { className: 'row' }, button('Back', () => ((L.step = 1), drawLink()), { cls: 'btn' }), button(`Link “${L.chosen.name}”`, () => void doLink(), { cls: 'btn go', attrs: { 'data-act': 'link' } })));
    }
    kids.push(make('p', { className: 'lk-note', tabIndex: -1, attrs: { role: 'status' }, textContent: L.note }));
    kids.push(make('p', { className: 'osp-quiet', textContent: 'The files stay where they are. You can unlink the folder at any time, here or in Settings.' }));
    head.replaceChildren();
    body.replaceChildren(make('div', { className: 'link' }, ...kids));
  }
  async function doLink() {
    const L = S.linking;
    try {
      const r = await api('link', { ticket: L.chosen.ticket, mode: L.mode });
      S.linking = null;
      await loadPlaces();
      desk.toast?.(`Linked “${r.name}”. Kriya can open it now.`);
      go({ tab: r.place });
    } catch (e) {
      L.note = e.error || 'This folder can’t be linked.';
      if (e.code === 'ticket') L.step = 1;
      drawLink();
      main.querySelector('.lk-note')?.focus();
    }
  }
  function endLink() {
    S.linking = null;
    drawPlaces();
    drawHead();
    drawItems();
    if (desk.phone) two.show('list');
  }
  function askUnlink(place) {
    const yes = button(`Unlink “${place.name}”`, async () => {
      try {
        await api('unlink', { place: place.id });
        desk.toast?.(`Unlinked “${place.name}”. The files stay where they are.`);
        S.at = null;
        await loadPlaces();
        void load();
      } catch (e) {
        say.textContent = e.error || 'This folder can’t be unlinked.';
      }
    }, { cls: 'btn danger sm' });
    const no = button('Keep it', () => drawHead(), { cls: 'btn sm' });
    head.replaceChildren(make('p', { className: 'ask', textContent: `Unlink “${place.name}”? Kriya can’t open it any more. The files stay where they are.` }), yes, no);
    no.focus();
  }

  // ------------------------------------------------------------ where to go
  function go({ path, tab } = {}) {
    S.linking = null;
    closePreview();
    clearFind();
    if (tab && S.places.some((p) => p.id === tab)) {
      S.at = tab;
      S.dir = [];
    } else if (typeof path === 'string' && path) {
      // A full path Kriya or the desk names: the place it is in, and the names under it (the server checks each).
      const norm = (x) => x.replace(/[\\/]+/g, '/').replace(/\/$/, '');
      const p = norm(path);
      const place = [...S.places].sort((a, b) => b.path.length - a.path.length).find((x) => p === norm(x.path) || p.startsWith(`${norm(x.path)}/`) || p.toLowerCase().startsWith(`${norm(x.path).toLowerCase()}/`));
      if (place) {
        S.at = place.id;
        const names = p.slice(norm(place.path).length).split('/').filter(Boolean);
        S.dir = names;
        two.show('detail', false);
        drawPlaces();
        return void load().then(async () => {
          if (S.error && names.length) {
            // It was a file: its folder, with it chosen.
            S.dir = names.slice(0, -1);
            await load();
            const it = S.items.find((x) => x.name === names.at(-1));
            if (it) pick(it, S.dir);
          }
        });
      }
      say.textContent = 'Kriya may not show that folder here.';
    }
    drawPlaces();
    if (S.at && (tab || path)) two.show('detail', !!tab);
    void load();
  }

  const ready = loadPlaces().then(() => go(opts), (e) => {
    body.replaceChildren(make('p', { className: 'pv-none', textContent: e.error || 'Files did not start.' }));
  });
  const offPhone = desk.on?.('phone', () => {
    drawPlaces();
    if (S.linking) drawLink();
  });
  return {
    ready,
    shown(on) {
      two.el.hidden = !on;
      if (on && !S.linking) void loadPlaces().then(() => load()).catch(() => {});
    },
    go,
    /** The server saw a change in a folder (null: it may have missed some). */
    changed(m) {
      if (!m || (m.place === S.at && JSON.stringify(m.dir) === JSON.stringify(S.dir))) void refresh();
    },
    title: () => title,
    focus: () => (two.list.querySelector('[aria-current]') ?? two.list.querySelector('button'))?.focus(),
    close() {
      pv?.close();
      dropThumbs();
      seen.disconnect();
      offPhone?.();
      two.off();
    },
  };
}
