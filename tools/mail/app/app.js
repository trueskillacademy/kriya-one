// Mail app on the canvas. The mailbox comes from the agent server (POST /api/mail/<op>, as the signed-in owner; it
// cannot send). State syncs both ways through the canvas item (UPA.onState / UPA.setState), like the music player:
//   {account ('' = the first), folder, query, page, selected, compose: {draft_id?, to?, cc?, subject?, body?, reply_to?} | null, nonce}
// so the assistant sees what the user opened and can drive it (mail_show). Send asks the assistant (UPA.send), which
// asks the user to approve before mail_send. Remote images are never loaded: the body is a sandboxed iframe without
// scripts whose CSP allows only data: images; links open in a new tab.
import { addressLine, approvalFor, b64ToBytes, buildMessage, displayName, frameHtml, humanSize, parseMessage, rowOf, shortDate, trimReply } from './mail.js';

const $ = (id) => document.getElementById(id);
const PAGE = 20;
const FOLDERS = [
  ['inbox', 'Inbox', 'i-inbox'],
  ['starred', 'Starred', 'i-star'],
  ['sent', 'Sent', 'i-sent'],
  ['drafts', 'Drafts', 'i-draft'],
  ['all', 'All Mail', 'i-all'],
  ['spam', 'Spam', 'i-spam'],
  ['trash', 'Bin', 'i-bin'],
];

let S = { account: '', folder: 'inbox', query: '', page: 1, selected: null, compose: null };
let listKey = '';
let shownId = null;
let composeKey = '';
let rows = [];
let current = null; // {id, row, msg}
let labels = [];
let started = false;
let account = ''; // its address
let accountId = '';
let accounts = []; // with several

async function api(op, body = {}) {
  const at = S.account || accountId || undefined;
  const r = await fetch(`/api/mail/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: at, ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

function toast(text, ms = 3500) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), ms);
}
const fail = (e) => toast(e.message || String(e), 6000);
const svg = (id) => `<svg><use href="#${id}"/></svg>`;
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** Change the state here and tell the canvas (the assistant reads it). */
function go(patch) {
  S = { ...S, ...patch };
  UPA.setState?.(patch).catch?.(() => {});
  apply();
}

// ---------------------------------------------------------------- the rail

async function loadFolders() {
  const asked = S.account;
  let r;
  try {
    r = await api('folders', { account: asked || undefined });
  } catch (e) {
    // The account was removed in Settings: back to the first.
    if (asked && S.account === asked && /^no mail account/.test(e.message)) return switchTo('');
    throw e;
  }
  if (S.account !== asked) return;
  account = r.account;
  accountId = r.account_id;
  accounts = r.accounts ?? [];
  $('account').textContent = account;
  $('account').hidden = accounts.length > 1;
  $('accounts').hidden = accounts.length < 2;
  $('accounts').replaceChildren(...accounts.map((a) => Object.assign(el('option', '', a.address || a.id), { value: a.id, selected: a.id === accountId })));
  $('labelsHead').textContent = r.gmail === false ? 'Folders' : 'Labels';
  render();
  labels = r.folders.filter((f) => !f.role && f.path.toUpperCase() !== 'INBOX');
  renderRail();
}

/** Another account: its inbox. */
function switchTo(id) {
  accountId = '';
  labels = [];
  go({ account: id, folder: 'inbox', query: '', page: 1, selected: null, compose: null });
  return loadFolders().catch(fail);
}

function renderRail() {
  const mk = (key, name, icon) => {
    const li = el('li');
    const b = el('button');
    b.innerHTML = svg(icon);
    b.append(el('span', '', name));
    b.dataset.folder = key;
    b.setAttribute('aria-current', String(!S.query && S.folder.toLowerCase() === key.toLowerCase()));
    b.onclick = () => (closeRail(), go({ folder: key, query: '', page: 1, selected: null, compose: null }));
    li.append(b);
    return li;
  };
  $('folders').replaceChildren(...FOLDERS.map(([k, n, i]) => mk(k, n, i)));
  $('labels').replaceChildren(...labels.map((l) => mk(l.path, l.name, 'i-label')));
}

const openRail = () => (document.body.classList.add('rail-open'), $('menuBtn').setAttribute('aria-expanded', 'true'), ($('scrim').hidden = false));
const closeRail = () => (document.body.classList.remove('rail-open'), $('menuBtn').setAttribute('aria-expanded', 'false'), ($('scrim').hidden = true));

// ---------------------------------------------------------------- the list

/** An Outlook draft's id ends in what it holds (~…): the same message all the same. */
const same = (a, b) => String(a ?? '').replace(/~[0-9a-f]{20}$/, '') === String(b ?? '').replace(/~[0-9a-f]{20}$/, '');

const titleOf = () => (S.query ? `Search: ${S.query}` : FOLDERS.find(([k]) => k === S.folder)?.[1] ?? labels.find((l) => l.path === S.folder)?.name ?? S.folder);

async function loadList(force = false) {
  const key = JSON.stringify([S.account, S.folder, S.query, S.page]);
  if (key === listKey && !force) return renderList();
  listKey = key;
  $('listTitle').textContent = titleOf();
  try {
    const r = await api('rows', { folder: S.query ? (S.folder === 'inbox' ? 'all' : S.folder) : S.folder, query: S.query || undefined, page: S.page, size: PAGE });
    if (key !== listKey) return;
    rows = r.rows.map(rowOf);
    const from = r.total ? (r.page - 1) * PAGE + 1 : 0;
    $('count').textContent = `${r.total} message${r.total === 1 ? '' : 's'}`;
    $('range').textContent = r.total ? `${from}–${from + rows.length - 1} of ${r.total}` : '';
    $('prev').disabled = r.page <= 1;
    $('next').disabled = r.page >= r.pages;
    renderList();
  } catch (e) {
    rows = [];
    renderList();
    fail(e);
  }
}

function renderList() {
  $('listTitle').textContent = titleOf();
  const outgoing = ['sent', 'drafts'].includes(S.folder);
  $('list').replaceChildren(
    ...rows.map((r) => {
      const li = el('li', `row${r.unread ? ' unread' : ''}`);
      li.dataset.id = r.id;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(same(r.id, S.selected)));
      li.tabIndex = 0;
      const star = el('button', `star-t${r.starred ? ' on' : ''}`);
      star.innerHTML = svg(r.starred ? 'i-star-on' : 'i-star');
      star.setAttribute('aria-label', r.starred ? 'Unstar' : 'Star');
      star.onclick = (ev) => (ev.stopPropagation(), act([r.id], r.starred ? 'unstar' : 'star'));
      const when = el('span', 'when');
      if (r.attach) when.innerHTML = svg('i-clip');
      when.append(shortDate(r.date));
      li.append(star, el('span', 'who', outgoing ? `To: ${r.to || '-'}` : r.from), when, el('span', 'subj', r.subject));
      const open = () => (r.draft ? go({ selected: r.id, compose: { draft_id: r.id } }) : go({ selected: r.id, compose: null }));
      li.onclick = open;
      li.onkeydown = (ev) => ev.key === 'Enter' && open();
      return li;
    }),
  );
  $('empty').hidden = rows.length > 0;
  renderRail();
}

// ---------------------------------------------------------------- the reader

async function loadMessage() {
  if (!S.selected || S.compose) return;
  if (shownId === S.selected) return;
  const id = S.selected;
  shownId = id;
  try {
    const r = await api('message', { id });
    if (S.selected !== id) return;
    current = { id, row: rowOf(r), msg: parseMessage(b64ToBytes(r.body)) };
    showMessage();
    if (current.row.unread) act([id], 'read', true);
  } catch (e) {
    shownId = null;
    fail(e);
  }
}

function showMessage() {
  const { msg, row } = current;
  $('rSubject').textContent = msg.subject || '(no subject)';
  $('rFrom').textContent = displayName(msg.from) || msg.from.email;
  $('rEmail').textContent = msg.from.name ? `<${msg.from.email}>` : '';
  $('rAvatar').textContent = (displayName(msg.from) || '?').trim()[0]?.toUpperCase() ?? '?';
  $('rTo').textContent = `to ${addressLine(msg.to) || '-'}${msg.cc.length ? `, cc ${addressLine(msg.cc)}` : ''}`;
  const d = new Date(msg.date || row.date);
  $('rDate').textContent = Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  $('starBtn').setAttribute('aria-pressed', String(row.starred));
  $('starBtn').querySelector('span').textContent = row.starred ? 'Starred' : 'Star';
  $('starBtn').querySelector('use').setAttribute('href', row.starred ? '#i-star-on' : '#i-star');
  $('atts').replaceChildren(
    ...msg.attachments.filter((a) => !a.inline || !a.cid).map((a) => {
      const li = el('li');
      const b = el('button');
      b.innerHTML = svg('i-clip');
      b.append(el('span', '', a.name), el('small', 'muted', humanSize(a.size)));
      b.title = `Download ${a.name}`;
      b.onclick = () => {
        const url = URL.createObjectURL(new Blob([a.data], { type: 'application/octet-stream' }));
        const link = Object.assign(document.createElement('a'), { href: url, download: a.name });
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      };
      li.append(b);
      return li;
    }),
  );
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  if (msg.html) {
    const { html, blocked } = frameHtml(msg.html, { dark });
    $('rBody').hidden = false;
    $('rText').hidden = true;
    $('rBody').srcdoc = html;
    $('privacy').hidden = !blocked;
    $('privacyText').textContent = `Remote images are blocked to protect your privacy (${blocked}).`;
  } else {
    $('rBody').hidden = true;
    $('rText').hidden = false;
    $('rText').textContent = msg.text.trim();
    $('privacy').hidden = true;
  }
  render();
}

// Size the frame to its content (it has no scripts; the parent may read its height: same document? no, it is
// sandboxed without same-origin, so use a generous height and let it scroll).
$('rBody').addEventListener('load', () => {
  $('rBody').style.height = `${Math.max(320, Math.round(window.innerHeight * 0.62))}px`;
});

async function act(ids, action, quiet = false, label) {
  try {
    await api('act', { ids, action, label });
    for (const r of rows) {
      if (!ids.includes(r.id)) continue;
      if (action === 'read') r.unread = false;
      if (action === 'unread') r.unread = true;
      if (action === 'star') r.starred = true;
      if (action === 'unstar') r.starred = false;
    }
    if (current && ids.includes(current.id)) {
      if (action === 'star' || action === 'unstar') current.row.starred = action === 'star';
      if (action === 'star' || action === 'unstar') showMessage();
    }
    if (['archive', 'trash'].includes(action) || (action === 'unstar' && S.folder === 'starred')) {
      if (ids.includes(S.selected)) go({ selected: null });
      await loadList(true);
    } else renderList();
    if (!quiet) toast({ archive: 'Archived', trash: 'Moved to the Bin', unread: 'Marked unread', read: 'Marked read', star: 'Starred', unstar: 'Unstarred' }[action] ?? 'Done');
  } catch (e) {
    fail(e);
  }
}

// ---------------------------------------------------------------- compose

async function loadCompose() {
  const c = S.compose;
  const key = JSON.stringify(c);
  if (key === composeKey) return;
  composeKey = key;
  $('cStatus').textContent = '';
  let f = { to: c.to ?? '', cc: c.cc ?? '', subject: c.subject ?? '', body: c.body ?? '', draft_id: c.draft_id ?? null, reply_to: c.reply_to ?? null };
  if (c.draft_id) {
    try {
      const r = await api('message', { id: c.draft_id });
      const m = parseMessage(b64ToBytes(r.body));
      f = { ...f, to: addressLine(m.to), cc: addressLine(m.cc), subject: m.subject, body: m.text.replace(/\r\n/g, '\n').replace(/\n$/, ''), inReplyTo: m.inReplyTo, references: m.references };
    } catch (e) {
      fail(e);
    }
  }
  compose = f;
  $('cTitle').textContent = c.draft_id ? 'Draft' : c.reply_to ? 'Reply' : 'New message';
  $('cTo').value = f.to;
  $('cCc').value = f.cc;
  $('cSubject').value = f.subject;
  $('cBody').value = f.body;
  render();
}
let compose = null;

function newCompose(extra = {}) {
  go({ compose: { ...extra, nonce: Date.now() }, selected: S.selected });
}

function reply() {
  const { msg } = current;
  const quoted = (trimReply(msg.text || '').text || '').split('\n').map((l) => `> ${l}`).join('\n');
  const when = msg.date ? `On ${msg.date}, ${displayName(msg.from)} wrote:` : `${displayName(msg.from)} wrote:`;
  newCompose({
    reply_to: current.id,
    to: addressLine(msg.replyTo.length ? msg.replyTo : [msg.from]),
    subject: /^re:/i.test(msg.subject) ? msg.subject : `Re: ${msg.subject}`,
    body: `\n\n${when}\n${quoted}`,
    inReplyTo: msg.messageId,
    references: msg.references,
  });
}

let sender = ''; // the address an approval has to name (with several accounts)
async function saveDraft() {
  const raw = buildMessage({ to: $('cTo').value, cc: $('cCc').value, subject: $('cSubject').value, body: $('cBody').value, inReplyTo: compose?.inReplyTo ?? S.compose?.inReplyTo, references: compose?.references ?? S.compose?.references });
  const bytes = new TextEncoder().encode(raw);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const r = await api('draft', { raw: btoa(bin), replace_id: compose?.draft_id ?? undefined });
  sender = r.say_account ? r.account : '';
  compose = { ...compose, draft_id: r.id };
  const next = { draft_id: r.id };
  composeKey = JSON.stringify(next);
  S = { ...S, compose: next, selected: r.id };
  UPA.setState?.({ compose: next, selected: r.id });
  return r.id;
}

async function send() {
  $('cSend').disabled = true;
  try {
    const id = await saveDraft();
    const m = parseMessage(new TextEncoder().encode(buildMessage({ to: $('cTo').value, cc: $('cCc').value, subject: $('cSubject').value, body: $('cBody').value })));
    const ap = approvalFor(id, m, $('cBody').value, sender);
    const to = addressLine([...m.to, ...m.cc]);
    await UPA.send(`Please send my draft "${m.subject || '(no subject)'}" to ${to}${sender ? ` from ${sender}` : ''} (draft ${id}). Ask me to approve it first, then mail_send.`, { data: { gmail_send: { draft_id: id, request_approval: ap } } });
    $('cStatus').textContent = 'Asked your assistant to send it. Approve it when asked.';
    toast('Asked your assistant to send it: approve it when asked');
  } catch (e) {
    fail(e);
  } finally {
    $('cSend').disabled = false;
  }
}

// ---------------------------------------------------------------- render and wiring

function render() {
  const composing = !!S.compose;
  $('compose').hidden = !composing;
  $('cFromRow').hidden = accounts.length < 2;
  $('cFrom').textContent = account;
  $('reader').hidden = composing || !S.selected || !current || current.id !== S.selected;
  $('placeholder').hidden = composing || !!S.selected;
  document.body.classList.toggle('reading', composing || !!S.selected);
  if ($('q') !== document.activeElement) $('q').value = S.query ?? '';
  for (const li of $('list').children) li.setAttribute('aria-selected', String(same(li.dataset.id, S.selected)));
}

async function apply() {
  render();
  await loadList();
  if (S.compose) await loadCompose();
  else {
    composeKey = '';
    if (S.selected) await loadMessage();
    else shownId = null;
  }
  render();
}

UPA.onState?.((state) => {
  const next = { account: '', folder: 'inbox', query: '', page: 1, selected: null, compose: null, ...(state ?? {}) };
  const fresh = next.nonce !== S.nonce; // the assistant asked again (mail_show): reload even the same view
  const changed = !started || fresh || ['account', 'folder', 'query', 'page', 'selected'].some((k) => next[k] !== S[k]) || JSON.stringify(next.compose) !== JSON.stringify(S.compose);
  started = true;
  const moved = next.account !== S.account;
  S = next;
  if (moved) (accountId = ''), void loadFolders().catch(fail);
  if (fresh) listKey = shownId = composeKey = '';
  if (changed) apply();
});

// A message was read, archived, drafted or sent by the assistant or in another window: the list again, in place.
UPA.onData?.(({ own }) => {
  if (own || !started) return;
  void loadList(true);
  void loadFolders().catch(() => {});
});

$('accounts').onchange = (ev) => switchTo(ev.target.value);
$('menuBtn').onclick = () => (document.body.classList.contains('rail-open') ? closeRail() : openRail());
$('scrim').onclick = closeRail;
$('searchForm').onsubmit = (ev) => {
  ev.preventDefault();
  const q = $('q').value.trim();
  go({ query: q, folder: q ? 'all' : 'inbox', page: 1, selected: null, compose: null });
};
$('prev').onclick = () => go({ page: Math.max(1, S.page - 1) });
$('next').onclick = () => go({ page: S.page + 1 });
$('composeBtn').onclick = () => (closeRail(), newCompose());
$('backBtn').onclick = () => go({ selected: null });
$('cBack').onclick = () => go({ compose: null });
$('replyBtn').onclick = () => reply();
$('archiveBtn').onclick = () => act([current.id], 'archive');
$('unreadBtn').onclick = () => act([current.id], 'unread').then(() => go({ selected: null }));
$('starBtn').onclick = () => act([current.id], current.row.starred ? 'unstar' : 'star');
$('trashBtn').onclick = () => act([current.id], 'trash');
$('compose').onsubmit = (ev) => (ev.preventDefault(), send());
$('cSave').onclick = () => saveDraft().then((id) => (($('cStatus').textContent = `Saved (draft ${id})`), loadList(true)), fail);
$('cDiscard').onclick = async () => {
  if (compose?.draft_id) await act([compose.draft_id], 'trash', true);
  go({ compose: null, selected: null });
};
$('loadImages').onclick = () => toast('Remote images are never loaded here: they can track you or carry hidden content.');

loadFolders().catch(fail);
// Inside the canvas the bridge calls onState with the item's state; standalone, start on the inbox.
if (!new URLSearchParams(location.search).get('item')) apply();
