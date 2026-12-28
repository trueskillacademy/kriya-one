// The files that go with the next message: picked, pasted, dropped or handed over. Classic's composer and Kriya's window
// in the OS view both use it, each with its own place for the chips.
import { icon } from '/ui/icons.js';

/** S: holds attachments, queued and note. render(): draws the chips and the note. chips: their element. send(): the queued message goes. */
export function attachments({ S, h, render, chips, send }) {
  // Attachments upload as soon as they're picked, pasted or dropped, two at a time, each with its own progress, cancel and
  // retry. S.attachments: { id, key, file, name, size, status: 'waiting' | 'uploading' | 'done' | 'error', loaded, path, error, xhr }.
  const UPLOADS_AT_ONCE = 2;
  let attSeq = 0;
  let noteT = null;

  /** A one-line note under the chips (duplicates, send errors); empty clears it. */
  function note(text, kind = '', ms = 0) {
    S.note = text ? { text, kind } : null;
    clearTimeout(noteT);
    if (text && ms) noteT = setTimeout(() => note(''), ms);
    render();
  }

  function addFiles(files) {
    const skipped = [];
    for (const file of files) {
      if (!file) continue;
      const name = file.name || 'pasted.png';
      // The server may rename the file (odd characters), so compare by the name it was picked with.
      const key = `${name}\n${file.size}`;
      if (S.attachments.some((a) => a.key === key)) {
        skipped.push(name);
        continue;
      }
      S.attachments.push({ id: ++attSeq, key, file, name, size: file.size, status: 'waiting', loaded: 0 });
    }
    if (skipped.length) note(`Already attached, skipped: ${skipped.join(', ')}`, 'info', 6000);
    pumpUploads();
  }

  function pumpUploads() {
    let running = S.attachments.filter((a) => a.status === 'uploading').length;
    for (const a of S.attachments) {
      if (running >= UPLOADS_AT_ONCE) break;
      if (a.status === 'waiting') (upload(a), running++);
    }
    if (S.queued) {
      if (S.attachments.some((a) => a.status === 'error')) {
        S.queued = false;
        note('A file failed to upload, so the message wasn\'t sent: retry it or remove it, then send.', 'warn');
      } else if (S.attachments.every((a) => a.status === 'done')) return void send();
    }
    render();
  }

  // XHR rather than fetch: fetch can't report upload progress.
  function upload(a) {
    const xhr = new XMLHttpRequest();
    Object.assign(a, { status: 'uploading', loaded: 0, error: null, xhr });
    xhr.open('POST', '/api/upload');
    xhr.setRequestHeader('x-filename', encodeURIComponent(a.name));
    xhr.upload.onprogress = (e) => {
      a.loaded = e.loaded;
      renderChip(a);
    };
    const fail = (msg) => {
      if (a.xhr !== xhr) return;
      Object.assign(a, { status: 'error', error: msg, xhr: null });
      pumpUploads();
    };
    xhr.onload = () => {
      if (a.xhr !== xhr) return;
      let j = {};
      try { j = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status === 401) location.href = '/login?expired=1'; // item 88: web/login.html asks the launchpad to sign in again
      if (xhr.status < 200 || xhr.status >= 300 || !j.path) return fail(j.error ?? `upload failed (HTTP ${xhr.status})`);
      Object.assign(a, { status: 'done', path: j.path, name: j.name ?? a.name, loaded: a.size, xhr: null, file: null });
      pumpUploads();
    };
    xhr.onerror = () => fail('network error');
    xhr.send(a.file);
  }

  function removeAttachment(a) {
    if (a.xhr) {
      const x = a.xhr;
      a.xhr = null;
      x.abort();
    }
    S.attachments = S.attachments.filter((x) => x !== a);
    pumpUploads();
  }

  /**
   * The files staged for a voice take: once their uploads are done (at most 30 s), taken out of the composer. Failed
   * ones stay there.
   */
  async function takeAttachments() {
    const end = Date.now() + 30_000;
    while (S.attachments.some((a) => a.status === 'uploading' || a.status === 'waiting') && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
    const done = S.attachments.filter((a) => a.status === 'done');
    if (done.length) {
      S.attachments = S.attachments.filter((a) => !done.includes(a));
      render();
    }
    return done;
  }

  function retryAttachment(a) {
    Object.assign(a, { status: 'waiting', loaded: 0, error: null });
    if (!S.attachments.some((x) => x.status === 'error')) note('');
    pumpUploads();
  }

  const mb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

  function chipFor(a) {
    const pct = a.size ? Math.min(100, Math.round((a.loaded / a.size) * 100)) : 100;
    const state = a.status === 'uploading' ? (pct >= 100 ? 'saving…' : `${pct}% · ${mb(a.loaded)} of ${mb(a.size)}`)
      : a.status === 'waiting' ? `waiting · ${mb(a.size)}`
      : a.status === 'error' ? a.error
      : mb(a.size);
    return h('span', { class: `chip att-${a.status}`, 'data-att': a.id, title: a.name, style: `--p:${a.status === 'done' ? 100 : pct}%` },
      icon(a.status === 'error' ? 'triangle-alert' : 'paperclip'),
      h('span', { class: 'att-name' }, a.name),
      h('span', { class: 'att-state' }, state),
      a.status === 'error' ? h('button', { type: 'button', class: 'att-retry', title: `Retry ${a.name}`, onclick: () => retryAttachment(a) }, icon('rotate-ccw'), 'Retry') : null,
      h('button', { type: 'button', class: 'att-x', title: a.status === 'uploading' || a.status === 'waiting' ? `Cancel ${a.name}` : `Remove ${a.name}`, 'aria-label': `${a.status === 'done' || a.status === 'error' ? 'Remove' : 'Cancel'} ${a.name}`, onclick: () => removeAttachment(a) }, '×'),
      a.status === 'uploading' || a.status === 'waiting' ? h('span', { class: 'att-bar', role: 'progressbar', 'aria-label': `Uploading ${a.name}`, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }) : null,
    );
  }

  /** Only the one chip: progress events come many times a second. */
  function renderChip(a) {
    const el = chips.querySelector(`[data-att="${a.id}"]`);
    if (el) el.replaceWith(chipFor(a));
  }
  /** Files that were uploaded before this page was loaded (web/app/keepdraft.js). */
  function restoreFiles(files) {
    for (const f of files) S.attachments.push({ ...f, id: ++attSeq, status: 'done', loaded: f.size });
    render();
  }
  return { note, addFiles, removeAttachment, takeAttachments, chipFor, restoreFiles };
}
