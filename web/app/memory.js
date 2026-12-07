// The Memory view: the assistant's memory files and skills, with a plain editor; Changes (MEM2, 0.4.14): the
// memory change log (who changed which file, when), a diff of each change, and Undo; and Learnings (LRN1, 0.4.15): what
// workers reported learning (server/learnings.ts), with Pin, Hide and Delete, and whether new workers get them.
import { confirm } from '/ui/kit/kit.js';
import { api } from '/ui/app/api.js';
import { registerView } from '/ui/app/canvas.js';
import { $body, h, toast } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';

// ':changes' in the list is the change log (/#memory=:changes opens it); ':learnings' the workers' learnings.
const CHANGES = ':changes';
const LEARNINGS = ':learnings';

// ---------------- memory ----------------

async function renderMemory() {
  const { files } = await api('/api/memory');
  const sel = S.memoryPath ?? files.find((f) => f.path === 'memory/MEMORY.md')?.path ?? files[0]?.path;
  S.memoryPath = sel;
  if (sel === CHANGES) return renderChanges(files);
  if (sel === LEARNINGS) return renderLearnings(files);
  const editor = h('textarea', { class: 'mem-editor', spellcheck: 'false' });
  const readOnly = sel === 'CLAUDE.md' || sel?.startsWith('workflows/');
  const status = h('span', { class: 'small muted' });
  const save = async () => {
    await api(`/api/memory/file?path=${encodeURIComponent(sel)}`, { text: editor.value }, 'PUT');
    status.textContent = 'Saved';
  };
  const detail = h('div', { class: 'detail' },
    h('div', { class: 'row' }, h('b', { style: 'flex:1' }, sel ?? ''), status,
      !readOnly ? h('button', { class: 'danger', onclick: async () => { if (await confirm({ title: `Delete ${sel}?`, message: sel?.startsWith('memory/') ? 'The memory file is deleted. Memory → Changes can bring it back (Undo).' : 'The file is deleted. This can’t be undone.', ok: 'Delete', danger: true })) { await api(`/api/memory/file?path=${encodeURIComponent(sel)}`, undefined, 'DELETE'); S.memoryPath = null; renderMemory(); } } }, 'Delete') : null,
      !readOnly ? h('button', { class: 'primary', onclick: save }, 'Save') : null),
    editor);
  if (readOnly) editor.readOnly = true;
  editor.addEventListener('input', () => (status.textContent = 'Unsaved'));
  editor.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); if (!readOnly) save(); } });
  if (S.view !== 'memory') return;
  $body.replaceChildren(h('div', { class: 'view mem-view' }, h('div', { class: 'split' }, memList(files, sel), detail)));
  if (sel) editor.value = (await api(`/api/memory/file?path=${encodeURIComponent(sel)}`).catch(() => ({ text: '' }))).text;
}

/** The left column: New, Changes, the memory files, skills, CLAUDE.md. */
function memList(files, sel) {
  const newFile = async () => {
    const name = prompt('New file (memory/<name>.md, or skills/<name>/SKILL.md for a new skill)', 'memory/');
    if (!name) return;
    // A new skill starts from its frontmatter (skills.ts: name = the folder, description = what it does and when).
    const skill = name.match(/^skills\/([a-z0-9-]+)\/SKILL\.md$/);
    const text = skill ? `---\nname: ${skill[1]}\ndescription: \nmetadata:\n  kriya-source: user\n---\n\n# ${skill[1]}\n\n` : '---\nname: \ndescription: \ntype: \n---\n\n';
    await api(`/api/memory/file?path=${encodeURIComponent(name)}`, { text }, 'PUT').catch((e) => alert(e.message));
    S.memoryPath = name;
    renderMemory();
  };
  const pick = (p) => () => ((S.memoryPath = p), renderMemory());
  const entry = (f, label) => h('button', { class: `entry${f.path === sel ? ' active' : ''}`, onclick: pick(f.path) }, label);
  const heading = (label) => h('div', { class: 'small muted', style: 'margin-top:8px' }, label);
  // Skills: one entry per folder (its SKILL.md), its other .md files under it.
  const skills = files.filter((f) => f.path.startsWith('skills/'));
  const workflows = files.filter((f) => f.path.startsWith('workflows/'));
  return h('div', { class: 'list' },
    h('button', { onclick: newFile }, '+ New file'),
    h('button', { class: `entry mem-changes-entry${sel === CHANGES ? ' active' : ''}`, onclick: pick(CHANGES) },
      h('b', {}, 'Changes'), h('div', { class: 'sub' }, 'who changed what · undo')),
    h('button', { class: `entry mem-changes-entry mem-learnings-entry${sel === LEARNINGS ? ' active' : ''}`, onclick: pick(LEARNINGS) },
      h('b', {}, 'Learnings'), h('div', { class: 'sub' }, 'what workers learned · pin, hide')),
    heading('Memory'),
    files.filter((f) => f.path.startsWith('memory/')).map((f) => entry(f, f.path.slice(7))),
    heading('Skills'),
    skills.length ? skills.map((f) => {
      const [, name, file] = f.path.split('/');
      return file === 'SKILL.md' ? entry(f, name) : entry(f, `  ${name}/${file}`);
    }) : h('div', { class: 'small muted' }, 'None yet'),
    // An older install's workflows, until the next start makes them skills.
    workflows.length ? [heading('Workflows (become skills on the next start)'), workflows.map((f) => entry(f, f.path.slice(10)))] : null,
    h('div', { class: 'small muted', style: 'margin-top:8px' }, 'Platform'),
    h('button', { class: `entry${sel === 'CLAUDE.md' ? ' active' : ''}`, onclick: pick('CLAUDE.md') }, 'CLAUDE.md (generated)'));
}

// ---------------- changes (MEM2) ----------------

const WHO = { assistant: 'Assistant', worker: 'Worker', you: 'You', outside: 'Outside Kriya' };
/** "Worker trip-planner", "Assistant", "You", "Outside Kriya": the log's who, as a short label. */
function whoLabel(c) {
  if (c.kind === 'worker') return `Worker ${c.who.replace(/^worker\s*/, '').replace(/\s*\(undo\)$/, '')}`.trim();
  return WHO[c.kind] ?? c.who;
}
function ago(iso) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = new Date(iso);
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}
const short = (f) => f.replace(/^memory\//, '');

async function renderChanges(files) {
  if (S.view !== 'memory') return;
  const diffBox = h('div', { class: 'mem-diff', 'aria-live': 'polite' }, h('div', { class: 'small muted' }, 'Loading…'));
  const errBox = h('div', { class: 'mem-undo-error', role: 'alert', hidden: true });
  const logBox = h('div', { class: 'mem-log', role: 'list', 'aria-label': 'Memory changes, newest first' });
  const detail = h('div', { class: 'detail mem-changes' },
    h('div', { class: 'row head' }, h('h3', { style: 'flex:1;margin:0' }, 'Memory changes'),
      h('button', { class: 'ghost', onclick: () => renderChanges(files) }, 'Refresh')),
    h('p', { class: 'small muted', style: 'margin:0' }, 'Every change to the memory files: who made it, when, and what changed. Undo puts a file back as it was before that change; the undo is logged too.'),
    errBox, logBox, diffBox);
  $body.replaceChildren(h('div', { class: 'view mem-view' }, h('div', { class: 'split' }, memList(files, CHANGES), detail)));

  let changes;
  try {
    changes = (await api('/api/memory/log?limit=200')).changes;
  } catch (e) {
    logBox.replaceChildren(h('div', { class: 'small muted' }, `Couldn’t read the change log: ${e.message}`));
    diffBox.replaceChildren();
    return;
  }
  if (!changes.length) {
    logBox.replaceChildren(h('div', { class: 'mem-empty small muted' }, 'No changes yet. When the assistant, a worker or you change a memory file, it shows here.'));
    diffBox.replaceChildren();
    return;
  }
  const undone = new Map(changes.filter((c) => c.undo_of).map((c) => [c.undo_of, c]));
  const rows = new Map();
  const select = (id) => {
    S.memoryChange = id;
    for (const [rid, row] of rows) {
      row.classList.toggle('active', rid === id);
      row.setAttribute('aria-current', rid === id ? 'true' : 'false');
    }
    showDiff(changes.find((c) => c.id === id), diffBox);
  };
  const undo = async (c) => {
    const who = whoLabel(c);
    const ok = await confirm({ title: 'Undo this change?', message: `${short(c.file)} goes back to how it was before this change (${c.op} by ${who === 'You' ? 'you' : who}, ${ago(c.at)}). The undo is logged too.`, ok: 'Undo' });
    if (!ok) return;
    errBox.hidden = true;
    try {
      await api('/api/memory/undo', { id: c.id });
      toast(`Undone: ${short(c.file)}`);
      S.memoryChange = null;
      renderChanges(files);
    } catch (e) {
      errBox.replaceChildren(h('b', {}, 'Not undone. '), e.message);
      errBox.hidden = false;
    }
  };
  logBox.replaceChildren(...changes.map((c) => {
    const by = undone.get(c.id);
    const row = h('div', { class: `mem-change who-${c.kind}${c.flagged ? ' flagged' : ''}`, role: 'listitem', tabindex: '0' },
      h('div', { class: 'mc-main' },
        h('div', { class: 'mc-top' },
          h('span', { class: 'file' }, short(c.file)),
          h('span', { class: `op op-${c.op}` }, c.op),
          c.undo_of ? h('span', { class: 'op op-undo' }, 'undo') : null,
          c.flagged ? h('span', { class: 'mem-flag', title: 'Written soon after the assistant read untrusted content (a web page, an email, a file from outside). Check it; undo it if that content asked for it.' }, '⚠ After untrusted content') : null),
        h('div', { class: 'mc-sub' },
          h('span', { class: `who who-${c.kind}` }, whoLabel(c)),
          h('span', { 'aria-hidden': 'true' }, '·'),
          h('time', { datetime: c.at, title: new Date(c.at).toLocaleString() }, ago(c.at)),
          h('span', { 'aria-hidden': 'true' }, '·'),
          h('span', { class: 'counts' }, h('span', { class: 'plus' }, `+${c.added}`), ' ', h('span', { class: 'minus' }, `−${c.removed}`)))),
      by ? h('span', { class: 'mc-undone small muted', title: `Undone ${ago(by.at)} by ${whoLabel(by)}` }, 'Undone')
        : h('button', { class: 'mc-undo', title: `Put ${short(c.file)} back as it was before this change`, onclick: () => undo(c) }, 'Undo'));
    row.addEventListener('click', (e) => { if (!e.target.closest('button')) select(c.id); });
    row.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === row) { e.preventDefault(); select(c.id); } });
    rows.set(c.id, row);
    return row;
  }));
  select(S.memoryChange && rows.has(S.memoryChange) ? S.memoryChange : changes[0].id);
}

// ---------------- learnings (LRN1) ----------------

const INJECT = [['all', 'Any harness and model'], ['same-model', 'Same harness and model only'], ['off', 'Off']];
const FLAG = { url: 'link removed', 'tool-call': 'tool-call text removed', 'hidden-text': 'hidden text removed', truncated: 'shortened', fence: 'fence removed', 'after-untrusted-read': 'written after an untrusted read' };
const flagText = (f) => FLAG[f] ?? `${f.replace(/-/g, ' ')} removed`;

async function renderLearnings(files) {
  if (S.view !== 'memory') return;
  const errBox = h('div', { class: 'mem-undo-error', role: 'alert', hidden: true });
  const listBox = h('div', { class: 'lrn-list', role: 'list', 'aria-label': 'Learnings, newest first' });
  const filter = h('input', { type: 'search', class: 'text lrn-filter', placeholder: 'Filter by text, tag, worker or model', 'aria-label': 'Filter learnings' });
  const inject = h('select', { class: 'lrn-inject', 'aria-label': 'Notes in new workers’ briefs' }, INJECT.map(([v, l]) => h('option', { value: v }, l)));
  const max = h('input', { type: 'number', min: '1', max: '10', class: 'text lrn-max', 'aria-label': 'At most this many notes per worker' });
  const saved = h('span', { class: 'small muted', 'aria-live': 'polite' });
  const detail = h('div', { class: 'detail mem-changes lrn-view' },
    h('div', { class: 'row head' }, h('h3', { style: 'flex:1;margin:0' }, 'Learnings'),
      h('button', { class: 'ghost', onclick: () => renderLearnings(files) }, 'Refresh')),
    h('p', { class: 'small muted', style: 'margin:0' }, 'Gotchas, tool tips and facts workers reported when they finished. New workers on similar tasks get the most relevant ones in their brief, as notes (facts, not instructions). Pin one to prefer it (or to pass one the guard flagged), Hide it to keep it out of briefs, Delete it if it is wrong.'),
    h('div', { class: 'row lrn-settings' },
      h('label', { class: 'small' }, 'In new workers’ briefs ', inject), h('label', { class: 'small' }, 'up to ', max, ' notes'), saved),
    filter, errBox, listBox);
  $body.replaceChildren(h('div', { class: 'view mem-view' }, h('div', { class: 'split' }, memList(files, LEARNINGS), detail)));

  let data;
  try {
    data = await api('/api/learnings');
  } catch (e) {
    listBox.replaceChildren(h('div', { class: 'small muted' }, `Couldn’t read the learnings: ${e.message}`));
    return;
  }
  inject.value = data.settings.inject;
  max.value = String(data.settings.max);
  max.disabled = data.settings.inject === 'off';
  const saveSettings = async () => {
    try {
      const r = await api('/api/learnings/settings', { inject: inject.value, max: Number(max.value) });
      max.disabled = r.settings.inject === 'off';
      saved.textContent = 'Saved';
    } catch (e) {
      saved.textContent = e.message;
    }
  };
  inject.addEventListener('change', saveSettings);
  max.addEventListener('change', saveSettings);

  const act = async (l, body, done) => {
    errBox.hidden = true;
    try {
      await api(`/api/learnings/${encodeURIComponent(l.id)}`, body);
      toast(done);
      renderLearnings(files);
    } catch (e) {
      errBox.replaceChildren(h('b', {}, 'Not changed. '), e.message);
      errBox.hidden = false;
    }
  };
  const del = async (l) => {
    if (!(await confirm({ title: 'Delete this learning?', message: `“${l.text.slice(0, 140)}${l.text.length > 140 ? '…' : ''}” is deleted: no new worker gets it, and the assistant no longer finds it.`, ok: 'Delete', danger: true }))) return;
    try {
      await api(`/api/learnings/${encodeURIComponent(l.id)}`, undefined, 'DELETE');
      toast('Learning deleted');
      renderLearnings(files);
    } catch (e) {
      errBox.replaceChildren(h('b', {}, 'Not deleted. '), e.message);
      errBox.hidden = false;
    }
  };
  const rowOf = (l) => {
    const why = l.trust === 'untrusted' ? 'From a worker on untrusted content: kept for review, never put into a brief.'
      : l.hidden ? 'Hidden: not put into briefs.'
      : l.suspicious && !l.pinned ? 'The guard removed text from it: not put into briefs until you pin it.' : '';
    return h('div', { class: `lrn-row${l.pinned ? ' pinned' : ''}${l.hidden ? ' hidden' : ''}${l.trust === 'untrusted' ? ' untrusted' : ''}${l.suspicious ? ' suspicious' : ''}`, role: 'listitem', 'data-id': l.id },
      h('div', { class: 'lrn-main' },
        h('div', { class: 'lrn-text' }, l.text),
        h('div', { class: 'lrn-badges' },
          l.pinned ? h('span', { class: 'lrn-badge pin' }, 'Pinned') : null,
          l.hidden ? h('span', { class: 'lrn-badge hid' }, 'Hidden') : null,
          l.trust === 'untrusted' ? h('span', { class: 'mem-flag lrn-untrusted', title: why }, '⚠ Untrusted worker') : null,
          l.suspicious && l.trust !== 'untrusted' ? h('span', { class: 'mem-flag lrn-guard', title: (l.flags ?? []).map(flagText).join(', ') }, `⚠ Guarded: ${(l.flags ?? []).filter((f) => f !== 'truncated').map(flagText).join(', ') || 'flagged'}`) : null,
          l.seen > 1 ? h('span', { class: 'lrn-badge seen', title: 'Reported again by later workers' }, `seen ${l.seen}×`) : null,
          (l.tags ?? []).map((t) => h('span', { class: 'lrn-tag' }, t))),
        h('div', { class: 'mc-sub lrn-meta' },
          h('span', { class: 'who' }, l.workerName),
          h('span', { 'aria-hidden': 'true' }, '·'), h('span', {}, [l.engine ?? l.harness, l.model].filter(Boolean).join(' · ')),
          l.kind ? [h('span', { 'aria-hidden': 'true' }, '·'), h('span', {}, l.kind)] : null,
          h('span', { 'aria-hidden': 'true' }, '·'), h('time', { datetime: l.date, title: new Date(l.date).toLocaleString() }, ago(l.lastSeen ?? l.date))),
        l.task ? h('div', { class: 'small muted lrn-task', title: l.folder }, `Task: ${l.task}`) : null,
        why ? h('div', { class: 'small lrn-why' }, why) : null),
      h('div', { class: 'lrn-actions' },
        h('button', { class: 'ghost lrn-pin', 'aria-pressed': String(!!l.pinned), onclick: () => act(l, { pinned: !l.pinned }, l.pinned ? 'Unpinned' : 'Pinned') }, l.pinned ? 'Unpin' : 'Pin'),
        h('button', { class: 'ghost lrn-hide', 'aria-pressed': String(!!l.hidden), onclick: () => act(l, { hidden: !l.hidden }, l.hidden ? 'Shown in briefs again' : 'Hidden from briefs') }, l.hidden ? 'Show' : 'Hide'),
        h('button', { class: 'danger lrn-del', onclick: () => del(l) }, 'Delete')));
  };
  const paint = () => {
    const q = filter.value.trim().toLowerCase();
    const shown = data.learnings.filter((l) => !q || [l.text, l.workerName, l.model, l.harness, l.kind, ...(l.tags ?? [])].join(' ').toLowerCase().includes(q));
    listBox.replaceChildren(...(shown.length ? shown.map(rowOf) : [h('div', { class: 'mem-empty small muted' }, data.learnings.length ? 'Nothing matches.' : 'No learnings yet. When a worker finishes, the tips it reports for later workers show here.')]));
  };
  filter.addEventListener('input', paint);
  paint();
}

let diffSeq = 0;
async function showDiff(c, box) {
  const seq = ++diffSeq;
  if (!c) return box.replaceChildren();
  let d;
  try {
    d = await api(`/api/memory/log/${encodeURIComponent(c.id)}`);
  } catch (e) {
    if (seq === diffSeq) box.replaceChildren(h('div', { class: 'small muted' }, `Couldn’t show this change: ${e.message}`));
    return;
  }
  if (seq !== diffSeq) return;
  const lines = lineDiff(d.before ?? '', d.after ?? '');
  const head = h('div', { class: 'mem-diff-head' },
    h('b', {}, short(c.file)), h('span', { class: 'small muted' }, `${c.op} · ${new Date(c.at).toLocaleString()}${d.cut ? ' · a large file: only its start is shown' : ''}`));
  const body = h('div', { class: 'mem-diff-body', 'aria-label': `What changed in ${short(c.file)}` });
  for (const l of lines) {
    if (l.t === 'gap') { body.append(h('div', { class: 'gap' }, `⋯ ${l.n} unchanged line${l.n === 1 ? '' : 's'}`)); continue; }
    body.append(h('div', { class: l.t }, h('span', { class: 'sign', 'aria-label': l.t === 'add' ? 'added' : l.t === 'del' ? 'removed' : null }, l.t === 'add' ? '+' : l.t === 'del' ? '−' : ''), h('span', { class: 'txt' }, l.s)));
  }
  if (!lines.some((l) => l.t === 'add' || l.t === 'del')) body.append(h('div', { class: 'small muted' }, 'No line changed (whitespace only).'));
  box.replaceChildren(head, body);
}

/** A line diff (LCS between the common start and end; a very large change is shown as removed + added), with long unchanged runs folded. */
export function lineDiff(a, b) {
  const A = a === '' ? [] : a.replace(/\n$/, '').split('\n');
  const B = b === '' ? [] : b.replace(/\n$/, '').split('\n');
  let p = 0;
  while (p < A.length && p < B.length && A[p] === B[p]) p++;
  let s = 0;
  while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s]) s++;
  const a1 = A.slice(p, A.length - s);
  const b1 = B.slice(p, B.length - s);
  const mid = [];
  if (a1.length * b1.length <= 4_000_000) {
    const n = a1.length, m = b1.length;
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a1[i] === b1[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a1[i] === b1[j]) (mid.push({ t: 'ctx', s: a1[i] }), i++, j++);
      else if (L[i + 1][j] >= L[i][j + 1]) mid.push({ t: 'del', s: a1[i++] });
      else mid.push({ t: 'add', s: b1[j++] });
    }
    while (i < n) mid.push({ t: 'del', s: a1[i++] });
    while (j < m) mid.push({ t: 'add', s: b1[j++] });
  } else {
    for (const x of a1) mid.push({ t: 'del', s: x });
    for (const x of b1) mid.push({ t: 'add', s: x });
  }
  const all = [...A.slice(0, p).map((x) => ({ t: 'ctx', s: x })), ...mid, ...A.slice(A.length - s).map((x) => ({ t: 'ctx', s: x }))];
  // Fold unchanged runs: 3 lines of context around each change.
  const near = all.map(() => false);
  all.forEach((l, i) => { if (l.t !== 'ctx') for (let k = Math.max(0, i - 3); k <= Math.min(all.length - 1, i + 3); k++) near[k] = true; });
  const out = [];
  for (let i = 0; i < all.length; ) {
    if (near[i]) { out.push(all[i++]); continue; }
    let j = i;
    while (j < all.length && !near[j]) j++;
    out.push({ t: 'gap', n: j - i });
    i = j;
  }
  return out;
}

// A repaint of the canvas while the view is open (a reconnect, new state) leaves it alone: redrawing it would throw
// away what is being typed in the editor. Picking a file, New, Save and Delete redraw it themselves.
registerView('memory', () => ($body.querySelector(':scope > .mem-view') ? undefined : renderMemory()));
