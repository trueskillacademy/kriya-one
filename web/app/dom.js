// The panel's DOM and text helpers: h() (build an element), Markdown (marked, raw HTML shown as text), file links,
// the time of a message, the gist of a reply; the three fixed elements that more than one feature draws into; and
// the toast. Imports nothing from the panel's own modules.
import { marked } from '/vendor/marked.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// The assistant's Markdown, with raw HTML shown as text.
// Images only from this server or data: (a remote one could carry data out, server/csp.ts): others become a link.
// The href is parsed as the browser will parse it (red team 0.4.11 M1): "/\host", a tab or newline inside the URL,
// mixed case and spaces all mean another origin to the URL parser, whatever the text looks like. The panel's CSP
// (img-src, server/panelauth.ts) is the second line.
export function localImg(u, base = location.href) {
  const s = String(u ?? '');
  if (/^\s*data:image\//i.test(s)) return true;
  try {
    const url = new URL(s, base);
    if (url.protocol === 'blob:') return new URL(url.pathname).origin === new URL(base).origin;
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === new URL(base).origin;
  } catch {
    return false;
  }
}
marked.use({ renderer: { html: (t) => esc(t.text ?? t.raw ?? ''), image: (t) => (localImg(t.href) ? `<img src="${esc(t.href)}" alt="${esc(t.text)}">` : `<span class="blocked-img" title="Remote image not loaded">[image: ${esc(t.text || 'remote')}]</span>`) } });
export const md = (s) => marked.parse(String(s ?? ''), { async: false });

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

export const fileUrl = (p) => `/files?path=${encodeURIComponent(p)}`;
/** The bundled pdf.js viewer (web/pdfview/) for a PDF of this panel. */
export const pdfViewer = (url, name) => `/ui/pdfview/index.html?src=${encodeURIComponent(url)}&name=${encodeURIComponent(name)}`;
/** The image viewer (web/imageview.html, R22): a tall image at the frame's width, scrolled like a page. */
export const imageViewer = (url, name) => `/ui/imageview.html?src=${encodeURIComponent(url)}&name=${encodeURIComponent(name)}`;
/** Where a link to a file opens: a PDF in the bundled viewer, anything else as it is. */
export const fileLink = (p) => (/\.pdf$/i.test(p) ? pdfViewer(fileUrl(p), p.split('/').pop()) : fileUrl(p));
export const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const isImage = (p) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(p);

/** The first sentence or two of a Markdown reply, for when the master didn't give a SAY line. */
export function gist(text) {
  const plain = String(text).replace(/```[\s\S]*?```/g, ' ').replace(/[#*_`>|]/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();
  const sentences = plain.match(/[^.!?]+[.!?]+/g) ?? [plain];
  let out = '';
  for (const x of sentences) {
    if ((out + x).length > 280 && out) break;
    out += x;
  }
  return out.trim();
}

// The chat's message list, the message box and the canvas pane's body.
export const $messages = document.getElementById('messages');
export const $input = document.getElementById('input');
export const $body = document.getElementById('canvas-body');

// The toast (#toast): one line at the bottom for a few seconds, optionally with one button.
const $toast = document.getElementById('toast');
let toastT = null;
let toastBy = null;
/** Another page that uses these modules says it its own way (the OS view): f(text, action?). */
export const toastVia = (f) => (toastBy = f);

export function toast(text, ms = 3500) {
  if (toastBy) return void toastBy(text);
  $toast.textContent = text;
  $toast.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => ($toast.hidden = true), ms);
}

/** A toast with one button (item 78: Skip the replies that waited). */
export function toastAction(text, a, ms = 8000) {
  if (toastBy) return void toastBy(text, a);
  toast(text, ms);
  if (!a?.action) return;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'toast-act';
  b.textContent = a.action;
  b.onclick = () => (($toast.hidden = true), a.run());
  $toast.append(' ', b);
}
