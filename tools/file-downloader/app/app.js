// File downloader app. State (shared with the tool's MCP):
//   { title, note, files: [{id, path, serve_path, name, title, note, kind, ext, size, mtime, duration_s, width, height, preview, poster, zip?}],
//     request: {id, kind: 'zip', ids, name}, request_ack: {id, state: 'building'|'done'|'error', file_id, error} }
// Downloads go through upa's /files?path=…&download, which answers with Content-Disposition: attachment, from a real
// <a download> click, so the browser saves the file (with its name) instead of opening it, in the canvas iframe too.
const $ = (id) => document.getElementById(id);
let S = { files: [] };
const selected = new Set();
const cards = new Map(); // id -> { el, key }
let pendingZip = null; // request id we sent and still wait for
let pendingRevoke = null; // the same, for a link revocation
let lastAck = null;

const pad2 = (n) => String(n).padStart(2, '0');
const fmtSize = (b) => {
  if (!Number.isFinite(b)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (b >= 1000 && i < u.length - 1) (b /= 1000), i++;
  return `${b >= 100 || i === 0 ? Math.round(b) : b.toFixed(1)} ${u[i]}`;
};
const fmtDur = (s) => {
  if (!Number.isFinite(s)) return '';
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h}:${pad2(m)}:${pad2(x)}` : `${m}:${pad2(x)}`;
};
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const fmtDate = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? '' : `${pad2(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()} · ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const fileUrl = (p) => (window.UPA ? UPA.fileUrl(p) : `/files?path=${encodeURIComponent(p)}`);
const dlUrl = (f) => `${fileUrl(f.serve_path || f.path)}&download`;
const viewUrl = (f) => fileUrl(f.serve_path || f.path);
const KIND_LABEL = { audio: 'AUDIO', video: 'VIDEO', image: 'IMAGE', doc: 'DOC', archive: 'ARCHIVE', other: 'FILE' };

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c);
  return el;
}
const icon = (name, cls) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  if (cls) s.setAttribute('class', cls);
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', `#i-${name}`);
  s.append(u);
  return s;
};

let toastT = null;
function toast(text, err = false) {
  const t = $('toast');
  t.textContent = text;
  t.classList.toggle('err', err);
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2600);
}

function setStatus(text, cls = '') {
  $('stateText').textContent = text;
  $('state').className = `chip state ${cls}`;
}

// ---------------------------------------------------------------- downloads

/** Save one file through a real anchor click (the server sends it as an attachment, named after the file). */
function download(f) {
  const a = h('a', { href: dlUrl(f), download: f.name, style: 'display:none' });
  document.body.append(a);
  a.click();
  setTimeout(() => a.remove(), 1000);
}

async function downloadMany(list) {
  if (list.length > 1) toast(`SAVING ${list.length} FILES · ALLOW MULTIPLE DOWNLOADS IF ASKED`);
  for (let i = 0; i < list.length; i++) {
    download(list[i]);
    if (i < list.length - 1) await new Promise((r) => setTimeout(r, 700));
  }
}

// Copy link: the file's stable link (upa's /dl/<id>.<sig>/<name>, filelinks.ts) on the control panel's own origin,
// good for anyone signed in to the panel until it expires (7 days by default) or is revoked. Without one (an older
// upa, or the user revoked it) the /files URL under this page's canvas token, which lasts only while the token does.
const linkLive = (f) => f.link?.url && Date.parse(f.link.expires) > Date.now();
const fmtDay = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? '' : `${pad2(d.getDate())} ${MONTHS[d.getMonth()]}`;
};
function linkUrl(f) {
  if (!linkLive(f)) return new URL(dlUrl(f), location.href).href;
  return window.UPA?.panelUrl ? UPA.panelUrl(f.link.url) : new URL(f.link.url, location.href).href;
}

async function copyLink(f) {
  const url = linkUrl(f);
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    const ta = h('textarea', { style: 'position:fixed;opacity:0' });
    ta.value = url;
    document.body.append(ta);
    ta.select();
    const okCopy = document.execCommand('copy');
    ta.remove();
    if (!okCopy) return toast('COULD NOT COPY THE LINK', true);
  }
  toast(linkLive(f) ? `LINK COPIED · VALID UNTIL ${fmtDay(f.link.expires)}` : f.link_revoked ? 'LINK REVOKED · COPIED A TEMPORARY ONE' : 'LINK COPIED · TEMPORARY');
}

/** Revoke the file's stable link: the tool asks upa to forget it (every link to that file), and the list drops it. */
function revokeLink(f) {
  if (!window.UPA?.itemId) return toast('REVOKE NEEDS THE ASSISTANT (OPEN FROM THE CANVAS)', true);
  if (pendingZip || pendingRevoke) return toast('ONE MOMENT · STILL WORKING', true);
  pendingRevoke = `r${Date.now().toString(36)}`;
  UPA.setState({ request: { id: pendingRevoke, kind: 'revoke', ids: [f.id] } }).catch((e) => {
    pendingRevoke = null;
    toast(`REVOKE FAILED: ${e.message}`, true);
  });
}

function requestZip() {
  const zipable = (S.files ?? []).filter((f) => !f.zip);
  const ids = selected.size ? zipable.filter((f) => selected.has(f.id)).map((f) => f.id) : zipable.map((f) => f.id);
  if (!ids.length) return toast('NOTHING TO ZIP', true);
  if (!window.UPA?.itemId) return toast('ZIP NEEDS THE ASSISTANT (OPEN FROM THE CANVAS)', true);
  if (pendingRevoke) return toast('ONE MOMENT · STILL WORKING', true);
  pendingZip = `z${Date.now().toString(36)}`;
  setStatus(`ZIPPING ${ids.length}`, 'busy');
  $('zip').disabled = true;
  UPA.setState({ request: { id: pendingZip, kind: 'zip', ids } }).catch((e) => {
    pendingZip = null;
    $('zip').disabled = false;
    setStatus('ERROR', 'err');
    toast(`ZIP FAILED: ${e.message}`, true);
  });
}

function onAck(ack) {
  if (!ack?.id || ack.id === lastAck?.id && ack.state === lastAck?.state) return;
  lastAck = ack;
  if (ack.id === pendingRevoke && ack.state !== 'building') {
    pendingRevoke = null;
    return ack.state === 'error' ? toast(`REVOKE FAILED: ${ack.error ?? 'unknown error'}`, true) : toast('LINK REVOKED');
  }
  if (ack.id !== pendingZip) return; // an old request, or another device's
  if (ack.state === 'building') return setStatus('BUILDING ZIP', 'busy');
  pendingZip = null;
  $('zip').disabled = false;
  if (ack.state === 'error') {
    setStatus('ZIP ERROR', 'err');
    return toast(`ZIP FAILED: ${ack.error ?? 'unknown error'}`, true);
  }
  const f = S.files.find((x) => x.id === ack.file_id);
  setStatus('READY');
  if (!f) return;
  toast(`ZIP READY · ${fmtSize(f.size)}`);
  download(f);
  const c = cards.get(f.id)?.el;
  if (c) {
    c.classList.remove('flash');
    void c.offsetWidth;
    c.classList.add('flash');
    c.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

// ---------------------------------------------------------------- previews

let playing = null; // the <audio>/<video> element playing now
function exclusive(media) {
  media.addEventListener('play', () => {
    if (playing && playing !== media) playing.pause();
    playing = media;
  });
}

function seededBars(id, n) {
  let x = [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  return Array.from({ length: n }, (_, i) => {
    x = (x * 1103515245 + 12345) >>> 0;
    const env = 0.45 + 0.55 * Math.sin((i / n) * Math.PI);
    return Math.round((18 + (x % 82)) * env);
  });
}

function audioMedia(f) {
  const bars = h('div', { class: 'bars', 'aria-hidden': 'true' }, seededBars(f.id, 40).map((v) => h('i', { style: `height:${v}%` })));
  const fill = h('b');
  const track = h('div', { class: 'track', role: 'slider', tabindex: '0', 'aria-label': `Seek ${f.title}`, 'aria-valuemin': '0', 'aria-valuemax': String(Math.round(f.duration_s ?? 0)), 'aria-valuenow': '0' }, fill);
  const time = h('span', { class: 't' }, `0:00 / ${fmtDur(f.duration_s) || '–:––'}`);
  const btn = h('button', { 'aria-label': `Play ${f.title}`, title: 'Play / pause' }, icon('play', 'ic-play'), icon('pause', 'ic-pause'));
  const box = h('div', { class: 'media audio' }, bars, h('div', { class: 'mini' }, btn, track, time), h('span', { class: 'badge' }, f.ext.toUpperCase()));
  let audio = null;
  const ensure = () => {
    if (audio) return audio;
    audio = h('audio', { preload: 'metadata', src: viewUrl(f) });
    box.append(audio);
    exclusive(audio);
    const sync = () => {
      const d = audio.duration || f.duration_s || 0, p = d ? audio.currentTime / d : 0;
      fill.style.setProperty('--p', `${p * 100}%`);
      time.textContent = `${fmtDur(audio.currentTime)} / ${fmtDur(d) || '–:––'}`;
      track.setAttribute('aria-valuenow', String(Math.round(audio.currentTime)));
      const lit = Math.round(p * bars.children.length);
      [...bars.children].forEach((b, i) => b.classList.toggle('done', i < lit));
    };
    audio.addEventListener('timeupdate', sync);
    audio.addEventListener('play', () => btn.classList.add('on'));
    audio.addEventListener('pause', () => btn.classList.remove('on'));
    audio.addEventListener('ended', () => btn.classList.remove('on'));
    audio.addEventListener('error', () => toast(`CAN'T PLAY ${f.name.toUpperCase()} HERE · DOWNLOAD IT`, true));
    return audio;
  };
  btn.onclick = () => {
    const a = ensure();
    a.paused ? a.play().catch(() => {}) : a.pause();
  };
  const seekTo = (clientX) => {
    const a = ensure(), r = track.getBoundingClientRect(), d = a.duration || f.duration_s;
    if (d) a.currentTime = Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * d;
  };
  track.addEventListener('pointerdown', (e) => {
    seekTo(e.clientX);
    track.setPointerCapture(e.pointerId);
    const move = (ev) => seekTo(ev.clientX);
    track.addEventListener('pointermove', move);
    track.addEventListener('pointerup', () => track.removeEventListener('pointermove', move), { once: true });
  });
  track.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const a = ensure();
    a.currentTime = Math.max(0, a.currentTime + (e.key === 'ArrowLeft' ? -5 : 5));
    e.preventDefault();
  });
  return box;
}

function videoMedia(f) {
  const box = h('div', { class: 'media video' });
  const start = () => {
    const v = h('video', { src: viewUrl(f), controls: true, playsinline: true, preload: 'auto', poster: f.poster ? fileUrl(f.poster) : null });
    exclusive(v);
    v.addEventListener('error', () => toast(`CAN'T PLAY ${f.name.toUpperCase()} HERE · DOWNLOAD IT`, true));
    box.replaceChildren(v);
    v.play().catch(() => {});
  };
  if (f.poster) box.append(h('img', { src: fileUrl(f.poster), alt: '', loading: 'lazy' }));
  else box.append(h('video', { src: `${viewUrl(f)}#t=0.5`, preload: 'metadata', muted: true, playsinline: true, 'aria-hidden': 'true' }));
  box.append(h('button', { class: 'playover', 'aria-label': `Play ${f.title}`, onclick: start }, h('span', {}, icon('play'))));
  if (f.duration_s) box.append(h('span', { class: 'badge' }, fmtDur(f.duration_s)));
  return box;
}

function media(f) {
  if (f.preview === 'audio') return audioMedia(f);
  if (f.preview === 'video') return videoMedia(f);
  if (f.preview === 'image') return h('div', { class: 'media image' }, h('img', { src: viewUrl(f), alt: f.title, loading: 'lazy', decoding: 'async' }));
  if (f.zip) return h('div', { class: 'media zip' }, h('ul', { class: 'entries' }, (f.zip.entries ?? []).slice(0, 7).map((e) => h('li', {}, e)), (f.zip.entries?.length ?? 0) > 7 ? h('li', {}, `+${f.zip.entries.length - 7} more`) : null),
    h('span', { class: 'big' }, icon('archive')), h('span', { class: 'ext' }, `.ZIP · ${f.zip.count} FILES`));
  return h('div', { class: 'media' }, h('span', { class: 'big' }, icon(f.kind === 'other' ? 'other' : f.kind)), h('span', { class: 'ext' }, f.zip ? `.ZIP · ${f.zip.count} FILES` : f.ext ? `.${f.ext}` : 'FILE'));
}

// ---------------------------------------------------------------- render

function card(f, i) {
  const cb = h('input', { type: 'checkbox', 'aria-label': `Select ${f.title}` });
  cb.checked = selected.has(f.id);
  cb.onchange = () => {
    cb.checked ? selected.add(f.id) : selected.delete(f.id);
    renderSelection();
  };
  const meta = [
    h('span', { class: 'kind' }, icon(f.kind === 'other' ? 'other' : f.kind), KIND_LABEL[f.kind] ?? 'FILE'),
    h('span', {}, h('b', {}, fmtSize(f.size))),
    f.duration_s ? h('span', {}, fmtDur(f.duration_s)) : null,
    f.width && f.height ? h('span', {}, `${f.width}×${f.height}`) : null,
    h('span', {}, fmtDate(f.mtime)),
  ];
  const el = h('article', { class: 'card', 'data-kind': f.kind, 'data-id': f.id, style: `animation-delay:${Math.min(i, 12) * 30}ms` },
    media(f),
    h('div', { class: 'body' },
      h('div', { class: 'head' },
        h('label', {}, cb, h('span', { class: 'box', 'aria-hidden': 'true' }, icon('check'))),
        h('div', {}, h('div', { class: 'ttl' }, f.title), h('div', { class: 'fname', title: f.path }, f.name))),
      h('div', { class: 'meta' }, meta),
      f.note ? h('div', { class: 'note' }, f.note) : null,
      h('div', { class: 'acts' },
        // A real link too, so long-press "Download linked file" works on phones.
        h('a', { class: 'btn primary dl', href: dlUrl(f), download: f.name, 'data-id': f.id }, icon('down'), 'DOWNLOAD'),
        h('button', { class: 'btn ghost icon copy', title: linkLive(f) ? `Copy download link (valid until ${fmtDay(f.link.expires)}, for anyone signed in to the panel)` : 'Copy download link (temporary)', 'aria-label': `Copy link to ${f.name}`, onclick: () => copyLink(f) }, icon('link')),
        linkLive(f) ? h('button', { class: 'btn ghost icon revoke', title: 'Revoke the download link', 'aria-label': `Revoke the link to ${f.name}`, onclick: () => revokeLink(f) }, icon('unlink')) : null)));
  return el;
}

function renderSelection() {
  const files = S.files ?? [];
  for (const id of [...selected]) if (!files.some((f) => f.id === id)) selected.delete(id);
  const n = selected.size, size = files.filter((f) => selected.has(f.id)).reduce((a, f) => a + (f.size || 0), 0);
  $('selAll').checked = n > 0 && n === files.length;
  $('selAll').indeterminate = n > 0 && n < files.length;
  const total = files.reduce((a, f) => a + (f.size || 0), 0);
  $('selText').textContent = n ? `${pad2(n)} SELECTED · ${fmtSize(size)}` : `SELECT ALL · ${pad2(files.length)} · ${fmtSize(total)}`;
  $('dlSel').disabled = !n;
  const zipN = files.filter((f) => !f.zip && (!n || selected.has(f.id))).length;
  $('zipText').textContent = n ? `${zipN} AS .ZIP` : 'ALL AS .ZIP';
  $('zip').disabled = !!pendingZip || !zipN;
  for (const [id, c] of cards) {
    c.el.classList.toggle('sel', selected.has(id));
    const cb = c.el.querySelector('input[type=checkbox]');
    if (cb) cb.checked = selected.has(id);
  }
}

function render() {
  const files = S.files ?? [];
  const title = S.title || 'Downloads';
  $('title').textContent = title;
  document.title = `${title} · File Downloader`;
  $('note').textContent = S.note ?? '';
  $('count').textContent = `${pad2(files.length)} FILE${files.length === 1 ? '' : 'S'}`;
  $('total').textContent = fmtSize(files.reduce((a, f) => a + (f.size || 0), 0));
  $('empty').hidden = files.length > 0;
  $('grid').hidden = !files.length;
  // Keep cards whose file didn't change, so a playing preview isn't interrupted by a state update.
  const grid = $('grid');
  const keep = new Set();
  files.forEach((f, i) => {
    const key = JSON.stringify([f.serve_path, f.size, f.mtime, f.title, f.note, f.poster, f.duration_s, f.link?.url ?? null, f.link?.expires ?? null, !!f.link_revoked]);
    let c = cards.get(f.id);
    if (!c || c.key !== key) {
      if (c) c.el.remove();
      c = { el: card(f, i), key };
      cards.set(f.id, c);
    }
    keep.add(f.id);
    if (grid.children[i] !== c.el) grid.insertBefore(c.el, grid.children[i] ?? null);
  });
  for (const [id, c] of cards) if (!keep.has(id)) (c.el.remove(), cards.delete(id));
  renderSelection();
}

$('selAll').onchange = (e) => {
  if (e.target.checked) for (const f of S.files ?? []) selected.add(f.id);
  else selected.clear();
  renderSelection();
};
$('dlSel').onclick = () => downloadMany((S.files ?? []).filter((f) => selected.has(f.id)));
$('zip').onclick = requestZip;

render();
if (window.UPA) {
  UPA.onState((st) => {
    S = { ...st, files: Array.isArray(st?.files) ? st.files : [] };
    render();
    onAck(st?.request_ack);
  });
}
