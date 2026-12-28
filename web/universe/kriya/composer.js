// The message box of Kriya's window: a field that grows, the files that go along, Stop, and Send. It works as Classic's
// (web/app/composer.js) and is made of the same parts; a page has one, wherever it stands.
import { attachments } from '/ui/app/attachments.js';
import { h } from '/ui/app/dom.js';
import { keepDraft } from '/ui/app/keepdraft.js';
import { enterSends, growBox } from '/ui/app/growbox.js';
import { icon } from '/ui/icons.js';
import { trusted } from '/ui/panelauth.js';

/** win: files dropped anywhere on this element are attached. tools: what stands in the row below the field. here: this screen shows it. */
export function createComposer(talk, win, { tools = [], orb = null, here = true } = {}) {
  const S = { attachments: [], queued: false, note: null };
  const input = h('textarea', { rows: '1', 'aria-label': 'Tell Kriya what to do', placeholder: 'Type to Kriya', autocomplete: 'off', enterkeyhint: 'send' });
  const file = h('input', { type: 'file', multiple: true, hidden: true, tabindex: '-1', 'aria-hidden': 'true' });
  const clip = h('button', { type: 'button', class: 'k-ib k-clip', 'aria-label': 'Attach files', title: 'Attach files', onclick: () => file.click() }, icon('paperclip'));
  const stop = h('button', { type: 'button', class: 'k-btn stop', title: 'Kriya stops at once', onclick: (e) => trusted(e) && talk.stop() }, icon('circle-stop'), 'Stop');
  const send = h('button', { class: 'k-ib k-send', 'aria-label': 'Send', title: 'Send' }, icon('send'));
  const chips = h('div', { class: 'attachments', role: 'group', 'aria-label': 'Files that go along' });
  const line = h('div', { class: 'compose-note', role: 'status', hidden: true });
  const el = h('form', { class: 'k-ask' }, chips, line, input, h('div', { class: 'k-ctl' }, clip, ...tools, h('span', { class: 'k-sp' }), stop, orb, send), file);
  const A = attachments({ S, h, chips, render: () => draw(), send: () => void go() });
  const fit = growBox(input);
  enterSends(input, el);

  /** The files and what Send does with them now. */
  function draw() {
    chips.replaceChildren(...S.attachments.map(A.chipFor));
    const busy = S.attachments.filter((a) => a.status === 'uploading' || a.status === 'waiting').length;
    const n = along && (input.value.trim() || S.attachments.length) ? { kind: 'busy', text: 'It goes with what you said, in a moment.' } : S.queued ? { kind: 'queued', text: 'It goes by itself when the files are there.', undo: true } : S.note ?? (busy ? { kind: 'busy', text: `Uploading ${busy === 1 ? 'a file' : `${busy} files`}…` } : null);
    line.hidden = !n;
    line.className = `compose-note ${n?.kind ?? ''}`;
    line.replaceChildren(...(n ? [h('span', {}, n.text), n.undo ? h('button', { type: 'button', class: 'linkish', onclick: () => ((S.queued = false), draw()) }, 'Don’t send yet') : null].filter(Boolean) : []));
    send.disabled = S.queued || along;
  }
  // Send ended a recording: what is in the box waits for its words, and goes in the same message (talk.js spoken).
  let along = false;
  async function go() {
    S.queued = false;
    const [said, files] = [input.value.trim(), S.attachments];
    if (!said && !files.length) return draw();
    input.value = '';
    S.attachments = [];
    A.note('');
    fit();
    if (await talk.say(said, 'typed', { files })) return;
    // Refused, or it did not get there: nothing is lost.
    if (!input.value) input.value = said;
    S.attachments = [...files, ...S.attachments];
    draw();
    fit();
  }
  el.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!trusted(e) || S.queued || along) return;
    if (talk.finish((nothing) => {
      const was = along; // still here: no message has taken it
      along = false;
      draw();
      if (was && nothing) sendBox();
    })) return (along = true), draw();
    sendBox();
  });
  function sendBox() {
    if (S.attachments.some((a) => a.status === 'error')) return A.note('A file did not get there: try it again or remove it, then send.', 'warn');
    if (S.attachments.some((a) => a.status !== 'done')) return (S.queued = true), draw();
    void go();
  }
  file.addEventListener('change', () => {
    const files = [...file.files];
    file.value = ''; // the same file can be picked again after it was removed
    A.addFiles(files);
    input.focus({ preventScroll: true });
  });
  input.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.items ?? [])].filter((it) => it.kind === 'file').map((it) => it.getAsFile());
    if (files.length) e.preventDefault(), A.addFiles(files);
  });
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  win.addEventListener('dragover', (e) => hasFiles(e) && (e.preventDefault(), win.classList.add('dropping')));
  win.addEventListener('dragleave', (e) => !win.contains(e.relatedTarget) && win.classList.remove('dropping'));
  win.addEventListener('drop', (e) => {
    win.classList.remove('dropping');
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    A.addFiles([...e.dataTransfer.files]);
  });
  // What is said takes the files along too, as in Classic.
  talk.staged({
    async take() {
      const files = await A.takeAttachments();
      const text = along ? input.value.trim() : '';
      along = false;
      if (text) (input.value = ''), fit();
      draw();
      return { files, text };
    },
    back({ files, text }) {
      if (text) input.value = [text, input.value].filter(Boolean).join('\n');
      S.attachments = [...files, ...S.attachments];
      draw();
      fit();
    },
  });

  keepDraft({
    input, here,
    files: () => S.attachments,
    put({ text, files }) {
      if (!input.value) input.value = text;
      A.restoreFiles(files);
      fit();
    },
  });

  return { el, input, focus: () => input.focus(), draw() {
    stop.hidden = !talk.busy();
    const says = talk.recording() ? 'Send the recording' : 'Send';
    if (send.title !== says) (send.title = says), send.setAttribute('aria-label', says);
  } };
}
