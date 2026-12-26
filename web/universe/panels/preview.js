// A file's preview in Files: pictures, PDF (the bundled pdf.js viewer), text, sound and video. Nothing in a file runs:
// the bytes come from /api/os/files/raw as application/octet-stream and are shown through a Blob of a type this page
// chooses; text is set as text; an SVG is only ever an <img> (no script, no outside request); an HTML file is its
// source, or a page in <iframe sandbox=""> (no script, no form, no navigation) with a policy that loads nothing.
import { panelFetch } from '../../panelauth.js';
import { pdfViewer } from '../../app/dom.js';
import { button, make, sizeText, whenText } from './ui.js';

const TEXT_MAX = 2 * 1024 * 1024;
const SHOW_MAX = 200 * 1024 * 1024;
const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml', pdf: 'application/pdf', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', aac: 'audio/aac', opus: 'audio/ogg', weba: 'audio/webm', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4', ogv: 'video/ogg' };
const ext = (name) => (name.match(/\.([^.]+)$/)?.[1] ?? '').toLowerCase();
export const OPENS = { presentation: ['presentation', 'Presentation'], sheets: ['sheets', 'Sheets'], document: ['document', 'Document'] };
const WHAT = { picture: 'Picture', pdf: 'PDF', text: 'Text', sound: 'Sound', video: 'Video', presentation: 'Presentation', sheets: 'Table', document: 'Document', other: 'File' };
export const kindWord = (k) => WHAT[k] ?? 'File';

export class Gone extends Error {}

/** The bytes of a file in a place: → Blob (of the type given), or throws { error, code }. */
export async function bytes(place, dir, name, type = 'application/octet-stream') {
  const q = new URLSearchParams({ place, dir: JSON.stringify(dir), name });
  const r = await panelFetch(`/api/os/files/raw?${q}`, { cache: 'no-store' });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw Object.assign(new Error(j.error || 'This file can’t be read.'), { code: j.code || 'failed', status: r.status });
  }
  return new Blob([await r.arrayBuffer()], { type });
}

/** Saves a file to the person's downloads. */
export async function download(place, dir, item) {
  const b = await bytes(place, dir, item.name);
  const url = URL.createObjectURL(b);
  const a = make('a', { href: url, download: item.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// A page that loads nothing and runs nothing: only its own inline styles and pictures written into it.
const INERT = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";
export function inertPage(html, title) {
  const f = make('iframe', { className: 'pv-page', title, attrs: { sandbox: '', csp: INERT, referrerpolicy: 'no-referrer' } });
  f.srcdoc = `<meta http-equiv="Content-Security-Policy" content="${INERT}">${html}`;
  return f;
}

/**
 * The preview of one item (as `list` gave it), into `box`. o: { place, dir, item, openApp(kind), onGone() }.
 * → { close() } (frees what it made).
 */
export function preview(box, { place, dir, item, openApp, onGone }) {
  const urls = [];
  let shut = false;
  const head = make('div', { className: 'pv-head' }, make('h3', { textContent: item.name }), make('p', { className: 'pv-about', textContent: [kindWord(item.kind), sizeText(item.size), whenText(item.at)].filter(Boolean).join(' · ') }));
  const show = make('div', { className: 'pv-show', attrs: { 'aria-busy': 'true' } });
  const acts = make('div', { className: 'pv-acts' });
  const note = make('p', { className: 'osp-note', attrs: { role: 'status' } });
  box.replaceChildren(head, show, acts, note);
  const own = OPENS[item.kind];
  if (own) acts.append(button(`Open in ${own[1]}`, () => openApp(own[0]), { cls: 'btn go', icon: own[0] === 'sheets' ? 'sheet' : own[0] === 'presentation' ? 'presentation' : 'file-text' }));
  acts.append(button('Download', () => void download(place, dir, item).catch(fail), { icon: 'download' }));
  const fail = (e) => {
    if (shut) return;
    show.removeAttribute('aria-busy');
    if (e.code === 'gone') {
      show.replaceChildren(make('p', { className: 'pv-none', textContent: 'This file is not there any more.' }));
      acts.replaceChildren();
      onGone?.();
    } else note.textContent = e.message || 'This file can’t be read.';
  };
  const blobUrl = (b) => {
    const u = URL.createObjectURL(b);
    urls.push(u);
    return u;
  };
  const none = (t) => show.replaceChildren(make('p', { className: 'pv-none', textContent: t }));
  const big = item.size > SHOW_MAX;
  const e = ext(item.name);

  (async () => {
    if (own) return none(`This ${kindWord(item.kind).toLowerCase()} opens in ${own[1]}.`);
    if (big && ['picture', 'pdf', 'sound', 'video'].includes(item.kind)) return none('This file is too big to show here. Download it to look at it.');
    if (item.kind === 'picture') {
      const img = make('img', { alt: item.name, className: 'pv-img', decoding: 'async' });
      img.src = blobUrl(await bytes(place, dir, item.name, TYPES[e] ?? 'image/png'));
      img.onerror = () => none('This picture can’t be shown.');
      return show.replaceChildren(img);
    }
    if (item.kind === 'pdf') {
      const f = make('iframe', { className: 'pv-pdf', title: item.name });
      f.src = pdfViewer(blobUrl(await bytes(place, dir, item.name, 'application/pdf')), item.name) + '&download=0';
      return show.replaceChildren(f);
    }
    if (item.kind === 'sound' || item.kind === 'video') {
      const m = make(item.kind === 'sound' ? 'audio' : 'video', { controls: true, preload: 'metadata', className: `pv-${item.kind}` });
      m.setAttribute('aria-label', item.name);
      m.src = blobUrl(await bytes(place, dir, item.name, TYPES[e] ?? (item.kind === 'sound' ? 'audio/mpeg' : 'video/mp4')));
      m.onerror = () => none(`This ${item.kind} can’t be played here. Download it to play it.`);
      return show.replaceChildren(m);
    }
    if (item.kind === 'text') {
      if (item.size > TEXT_MAX) return none('This text is too long to show here. Download it to read it.');
      const text = await (await bytes(place, dir, item.name)).text();
      const pre = make('pre', { className: 'pv-text', textContent: text, tabIndex: 0 });
      pre.setAttribute('aria-label', `The text of ${item.name}`);
      if (e !== 'html' && e !== 'htm') return show.replaceChildren(pre);
      // A web page: its source, or how it looks (with nothing in it running).
      const page = inertPage(text, item.name);
      const seg = make('div', { className: 'osp-seg', attrs: { role: 'group', 'aria-label': 'Show' } });
      const pick = (which) => {
        for (const b of seg.children) b.setAttribute('aria-pressed', String(b.dataset.v === which));
        pre.hidden = which !== 'source';
        page.hidden = which !== 'page';
      };
      for (const [v, t] of [['page', 'As a page'], ['source', 'Its text']]) seg.append(make('button', { type: 'button', textContent: t, onclick: () => pick(v), attrs: { 'data-v': v } }));
      show.replaceChildren(seg, page, pre);
      return pick('page');
    }
    none('This kind of file can’t be opened here yet.');
  })().then(() => show.removeAttribute('aria-busy'), fail);

  return {
    close() {
      shut = true;
      for (const u of urls) URL.revokeObjectURL(u);
      for (const m of box.querySelectorAll('audio, video')) m.pause();
    },
  };
}
