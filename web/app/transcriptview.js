// JAIL3 (d): a worker's Transcript in ⋯ → Workers, read-only: its Claude Code session step by step (GET
// /api/workers/<id>/transcript, the server reads and redacts it: server/workertranscript.ts). Prompts, text, tool
// calls with their input, results; what was denied (Claude Code's permission rules, the jail) and what failed stand
// out. Filters: All, Tools, Problems. The last 200 steps first; "Show earlier" pages back. Refreshed while it shows.
import { segmented } from '/ui/kit/kit.js';
import { keyed } from '/ui/kit/live.js';
import { api } from '/ui/app/api.js';
import { h, time } from '/ui/app/dom.js';

const PAGE = 200;
const KIND = { user: 'prompt', text: 'says', tool: 'tool call', result: 'result', denied: 'denied', error: 'failed' };
const FILTERS = [['all', 'All'], ['tools', 'Tools'], ['problems', 'Denied & failed']];

/** The Transcript panel of one worker: { el, refresh() }. */
export function transcriptPanel(id, name) {
  let only = 'all';
  let pinned = null; // the first step shown when paged back (null: the last PAGE, following new ones)
  let lastOffset = 0;
  let busy = false;
  const counts = h('div', { class: 'wk-tx-counts small muted', role: 'status' }, 'Loading…');
  const earlier = h('button', { type: 'button', class: 'ghost small wk-tx-earlier', hidden: true, onclick: () => ((pinned = Math.max(0, (pinned ?? lastOffset) - PAGE)), refresh()) }, 'Show earlier steps');
  const latest = h('button', { type: 'button', class: 'ghost small wk-tx-latest', hidden: true, onclick: () => ((pinned = null), refresh()) }, 'Back to the latest');
  const list = h('ol', { class: 'wk-tx', 'aria-label': `${name}: transcript` });
  const note = h('div', { class: 'small muted wk-tx-note', hidden: true });
  const seg = segmented({ label: 'Show steps', value: only, size: 'sm', options: FILTERS.map(([value, label]) => ({ value, label })), onChange: (v) => ((only = v), (pinned = null), refresh()) });
  const el = h('div', { class: 'wk-tx-pane', 'data-worker': id },
    h('div', { class: 'row wk-tx-bar' }, seg, counts, h('button', { type: 'button', class: 'ghost small', onclick: () => refresh() }, 'Refresh')),
    h('div', { class: 'small muted' }, 'Read-only. Secrets are redacted.'),
    h('div', { class: 'row' }, earlier, latest), note, list);

  const row = (e) => {
    const long = e.text.length > 280 || e.text.split('\n').length > 6;
    const body = long
      ? h('details', {}, h('summary', {}, e.text.split('\n')[0].slice(0, 200) || '…'), h('pre', { class: 'wk-tx-text' }, e.text))
      : h('pre', { class: 'wk-tx-text' }, e.text);
    return h('li', { class: 'wk-tx-step', 'data-kind': e.kind, 'data-n': String(e.n) },
      h('span', { class: 'wk-tx-when' }, e.ts ? time(e.ts) : ''),
      h('span', { class: 'wk-tx-kind' }, KIND[e.kind] ?? e.kind),
      h('div', { class: 'wk-tx-body' }, e.name ? h('code', { class: 'wk-tx-name' }, e.name) : null, body));
  };

  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const q = new URLSearchParams({ limit: String(PAGE), only, full: '1', ...(pinned !== null ? { offset: String(pinned) } : {}) });
      const t = await api(`/api/workers/${encodeURIComponent(id)}/transcript?${q}`);
      const c = t.counts ?? {};
      counts.textContent = t.total ? `${t.total} steps · ${c.tools ?? 0} tool calls · ${c.denied ?? 0} denied · ${c.errors ?? 0} failed` : 'No steps yet';
      el.dataset.denied = String(c.denied ?? 0);
      lastOffset = t.offset;
      earlier.hidden = !(t.offset > 0);
      latest.hidden = pinned === null;
      note.hidden = !t.note;
      note.textContent = t.note ?? '';
      // Follow the end while the reader is there.
      const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
      keyed(list, t.entries, { key: (e) => `${only}:${e.n}`, create: row, update: () => undefined });
      if (atEnd) list.scrollTop = list.scrollHeight;
    } catch (err) {
      counts.textContent = `Couldn’t read the transcript: ${err.message}`;
    } finally {
      busy = false;
    }
  }
  return { el, refresh };
}
