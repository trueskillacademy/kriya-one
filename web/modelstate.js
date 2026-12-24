// NAT-MODELSAVE1: what a saved model is really doing, the same line at every model picker (Settings → Voice, How voice
// runs here, Voice models, Models & services): still downloading (with MB), ready, or failed with Try again, and which
// model is in use meanwhile. It follows the download tracker (downloads.js): the items with `change`, which
// server/modelswap.ts makes; so a reloaded page shows the same.
//   const $state = modelState({ match: (key) => key.startsWith('voice.'), call });   put it next to the Save button
//   say($m, savedText(answer), 'ok')                                                 "Saved." only when nothing is to come
import { icon } from '/ui/icons.js';
import { formatProgressStats } from '/ui/downloads-model.js';
import { onDownloads } from './downloads.js';

/** What to say at the Save button: `text`, or nothing while the line itself says "Saved · downloading …". */
export const savedText = (answer, text = 'Saved.') => (answer?.changes?.length ? '' : text);

const mk = (tag, cls, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });

function row(call) {
  const el = mk('div', 'dl-card dl-compact ms-row');
  const $ic = mk('span', 'ms-ic');
  const $head = mk('span', 'ms-head'); // announced when it changes; the counting MB beside it isn't
  $head.setAttribute('role', 'status');
  const $mb = mk('span', 'ms-mb');
  const $bar = mk('div', 'dl-track');
  const $fill = mk('span', 'dl-fill');
  $bar.setAttribute('role', 'progressbar');
  $bar.append($fill);
  const $note = mk('div', 'ms-note');
  const $again = Object.assign(mk('button', 'dl-retry', 'Try again'), { type: 'button' });
  const $act = mk('div', 'dl-actions');
  $act.append($again);
  const $line = mk('div', 'ms-line');
  $line.append($ic, $head, $mb);
  el.append($line, $bar, $note, $act);
  let item = null;
  let shown = '';
  $again.addEventListener('click', async () => {
    $again.disabled = true;
    try {
      const r = await call(item.retryTarget, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    } catch (e) {
      $note.textContent = `Couldn’t try again: ${e.message}`;
    } finally {
      $again.disabled = false;
    }
  });
  const text = ($el, t) => $el.textContent !== t && ($el.textContent = t);
  const update = (it) => {
    item = it;
    const st = it.state === 'failed' || it.state === 'done' ? it.state : 'downloading';
    const old = it.change.using;
    const asks = it.change.key.startsWith('service.');
    if (st !== shown) {
      shown = st;
      $ic.replaceChildren(icon(st === 'failed' ? 'triangle-alert' : st === 'done' ? 'check' : 'download'));
    }
    el.dataset.state = st;
    el.dataset.modelKey = it.change.key;
    text($head, st === 'done' ? `Ready: ${it.name} is in use now.` : st === 'failed' ? (asks ? `Saved, but ${it.error?.title}.` : `Saved, but ${it.name} couldn’t be downloaded.`) : asks ? `Saved · looking for ${it.name}` : `Saved · downloading ${it.name}`);
    text($mb, st === 'downloading' ? formatProgressStats({ ...it, bytesPerSec: null }).mbText : '');
    const keeps = old ? `${old} stays in use until ${st === 'failed' ? 'then' : 'it is ready'}.` : st === 'failed' ? '' : 'It is used as soon as it is ready.';
    text($note, st === 'done' ? '' : st === 'failed' ? [asks ? '' : `${it.error?.title}.`, it.error?.hint, keeps].filter(Boolean).join(' ') : keeps);
    $note.hidden = !$note.textContent;
    $bar.hidden = st !== 'downloading';
    $bar.classList.toggle('indeterminate', it.pct == null);
    $bar.setAttribute('aria-label', `${it.name} download`);
    if (it.pct == null) $bar.removeAttribute('aria-valuenow');
    else $bar.setAttribute('aria-valuenow', String(it.pct));
    $fill.style.setProperty('--dl-p', `${it.pct ?? 0}%`);
    $act.hidden = st !== 'failed';
  };
  return { el, update };
}

/** The lines of the model changes whose slot `match`es; hidden while there are none. */
export function modelState({ match, call = fetch }) {
  const $el = mk('div', 'dl-slot ms');
  $el.setAttribute('data-model-state', '');
  $el.setAttribute('data-live', '');
  $el.setAttribute('data-key', 'model-state');
  const rows = new Map();
  onDownloads((items) => {
    const mine = items.filter((x) => x.change && match(x.change.key)).sort((a, b) => a.change.key.localeCompare(b.change.key));
    for (const [k, r] of rows) if (!mine.some((x) => x.change.key === k)) r.el.remove(), rows.delete(k);
    for (const it of mine) {
      const k = it.change.key;
      if (!rows.has(k)) rows.set(k, row(call)), $el.append(rows.get(k).el);
      rows.get(k).update(it);
    }
    $el.hidden = !mine.length;
  });
  return $el;
}
