import { setupChanged } from './setupevents.ts';
import crypto from 'node:crypto';
import { config } from './config.ts';
import { isNative } from './runtime.ts';
import { WorkError } from './localwork.ts';
import { enqueue } from './inbox.ts';
import { readOwn, writeOwn } from './one.ts';
import { store } from './store.ts';
import { mergeTerms } from './vocabfix.ts';

// Kriya One (KRIYA_MODE=one): the task board, site playbooks and the vocabulary kept by the agent itself, for its one
// person. It answers paths of one small API (/board…, /playbooks…, /vocab…), which board.ts, playbooks.ts, vocab.ts,
// autotriggers.ts and web/board.html use: localwork.ts's workApi() comes here.
//
//   one person    "me" (the user) is the only owner and assignee; assigning anyone else, notes and passing a card on
//                 are refused. Assigning a card to "me" from the board (the user, not the agent) puts
//                 "[task t_… · assigned by you]" in the agent's inbox: that is how the user hands it a task.
//   playbooks     personal only; sharing is refused
//   vocabulary    the user's own words (Kriya One settings → Vocabulary); the agent adds one only after an approval
// Kept in $UPA_HOME/.one (board.json, playbooks.json, vocab.json): the server's own files (0600), which the sessions
// can't read or plant, so a card, a playbook or a word is only ever changed through the verbs, the board and the
// settings page.

export type Via = 'agent' | 'user';
type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT';

const err = (message: string, status = 400) => new WorkError(message, status);
export const ONE_PERSON = 'Kriya One has one person, you';
const ME = { id: 'me', name: 'You', login: 'me' };
const agentName = () => process.env.UPA_AGENT_NAME || 'your assistant';
const oneLine = (raw: unknown) => String(raw ?? '').replace(/\s+/g, ' ').trim();
const nowIso = () => new Date().toISOString();

// ================================================================ the task board

export const STATUSES = ['inbox', 'todo', 'doing', 'review', 'done'] as const;
type Status = (typeof STATUSES)[number];
const STATUS_LABELS: Record<Status, string> = { inbox: 'Inbox', todo: 'To do', doing: 'Doing', review: 'Review', done: 'Done' };
// A comment by the agent shows its name (byName); `agent` stays null: there's one agent.
type Comment = { id: string; by: string; byName: string; agent: null; text: string; ts: string };
export type Card = {
  id: string;
  title: string;
  description: string;
  owner: string;
  assignee: string | null;
  status: Status;
  due: string | null;
  links: string[];
  comments: Comment[];
  visibility: 'private';
  people: string[];
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
  source?: string | null;
};
const MAX_CARDS = 5000;

const readCards = (): Card[] => {
  const raw = readOwn<{ cards?: Card[] }>('board.json');
  return Array.isArray(raw?.cards) ? raw.cards : [];
};
const saveCards = (cards: Card[]) => (writeOwn('board.json', { schema: 1, cards }), setupChanged('task board'));
/** How many cards the board holds (the master's instructions show the board's section only once it has some). */
export const cardCount = () => readCards().length;

const ONLY_YOU = `${ONE_PERSON}: a card is yours ("me") or nobody's.`;
/** The one person: "me", "you", "myself", or the agent's own name for its user. Anyone else is refused, clearly. */
function person(ref: unknown): string {
  const want = oneLine(ref).toLowerCase();
  if (['me', 'you', 'myself', 'self', 'i', 'user', 'the user', 'owner'].includes(want)) return ME.id;
  throw err(`no “${oneLine(ref)}” here: ${ONLY_YOU}`, 404);
}
function title(raw: unknown) {
  const s = oneLine(raw);
  if (!s || s.length > 200 || /[\u0000-\u001f]/.test(s)) throw err('a card needs a title (up to 200 characters)');
  return s;
}
const longText = (raw: unknown, max: number, what: string) => {
  const s = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (s.length > max) throw err(`${what} is too long (${max} characters at most)`);
  return s;
};
export function status(raw: unknown): Status {
  const s = String(raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  const hit = STATUSES.find((k) => k === s || STATUS_LABELS[k].toLowerCase().replace(/\s+/g, '') === s);
  if (!hit) throw err(`the status is one of ${STATUSES.map((k) => STATUS_LABELS[k]).join(', ')}`);
  return hit;
}
function due(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const s = String(raw).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw err('the due date looks like 2026-11-05');
  return s;
}
/** Shared folder paths: "Inbox/x.pdf" resolves under config.sharedDir (natively) or /shared (container). */
function links(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  const base = (isNative() && config.sharedDir ? config.sharedDir : '/shared').replace(/\/+$/, '');
  const list = Array.isArray(raw) ? raw : String(raw).split(/\n/);
  const out = list.map((x) => String(x ?? '').trim()).filter(Boolean).map((x) => {
    const p = (x.startsWith(`${base}/`) || x === base ? x : `${base}/${x.replace(/^\/+/, '')}`).replace(/\/+/g, '/');
    const norm = p.split('/').reduce<string[]>((a, seg) => (seg === '..' ? a.slice(0, -1) : seg === '.' ? a : [...a, seg]), []).join('/');
    if (!norm.startsWith(`${base}/`) || norm.includes('\0')) throw err(`${x}: links are files or folders in ${base}`);
    return norm;
  });
  if (out.length > 20) throw err('at most 20 links');
  return [...new Set(out)];
}
const nameOf = (id: string | null) => (id === ME.id ? ME.name : id ? 'someone' : null);

export function cardView(c: Card) {
  return { ...c, ownerName: nameOf(c.owner), assigneeName: nameOf(c.assignee), assigneeLogin: c.assignee ? ME.login : null, peopleNames: [], statusLabel: STATUS_LABELS[c.status] };
}

function findCard(id: string, all = readCards()) {
  const c = all.find((x) => x.id === id);
  if (!c) throw err('no such card', 404);
  return c;
}

function listCards(f: { scope?: string | null; status?: string | null }) {
  let cards = readCards();
  if (f.scope === 'inbox') cards = cards.filter((c) => c.assignee === ME.id && c.status !== 'done');
  if (f.status) {
    const s = status(f.status);
    cards = cards.filter((c) => c.status === s);
  }
  return cards.sort((a, b) => STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status) || (a.due ?? '9999').localeCompare(b.due ?? '9999') || b.updatedAt.localeCompare(a.updatedAt)).map(cardView);
}

/** The user gave the agent a card (assigned it to "me" on the board): "[task t_… · assigned by you]" in its inbox. */
export function inboxText(c: Card) {
  const lines = [`You assigned yourself a task on your board (your assistant does it): “${c.title}”${c.due ? `, due ${c.due}` : ''}. Status: ${STATUS_LABELS[c.status]}.`];
  if (c.description) lines.push('', c.description.length > 1500 ? `${c.description.slice(0, 1500)}…` : c.description);
  if (c.links.length) lines.push('', 'Files:', ...c.links.map((l) => `- ${l}`));
  lines.push('', `Card ${c.id}: task_get for the details and comments, task_move as you work on it, task_comment to report back.`);
  return lines.join('\n');
}
function handToAgent(c: Card) {
  store.postChat('event', `You assigned a task: ${c.title}`, { kind: 'task-in', task: c.id });
  enqueue(`task ${c.id} · assigned by you`, inboxText(c));
}

function createCard(b: any, via: Via) {
  const all = readCards();
  if (all.length >= MAX_CARDS) throw err(`the board holds at most ${MAX_CARDS} cards`);
  if (b?.visibility !== undefined && b.visibility !== 'private' && b.visibility !== 'company') throw err(`visibility: ${ONLY_YOU}`);
  if (Array.isArray(b?.people) && b.people.length) throw err(`people: ${ONLY_YOU}`);
  const ts = nowIso();
  const c: Card = {
    id: `t_${crypto.randomBytes(5).toString('hex')}`,
    title: title(b?.title),
    description: longText(b?.description, 20_000, 'the description'),
    owner: ME.id,
    assignee: b?.assignee ? person(b.assignee) : null,
    status: b?.status ? status(b.status) : 'inbox',
    due: due(b?.due),
    links: links(b?.links),
    comments: [],
    visibility: 'private',
    people: [],
    createdAt: ts,
    updatedAt: ts,
    updatedBy: via === 'agent' ? 'agent' : ME.id,
    source: via === 'agent' ? (typeof b?.source === 'string' ? b.source.slice(0, 120) : agentName()) : null,
  };
  all.push(c);
  saveCards(all);
  if (c.assignee && via === 'user') handToAgent(c);
  return cardView(c);
}

function patchCard(id: string, b: any, via: Via) {
  const all = readCards();
  const c = findCard(id, all);
  if (b?.visibility !== undefined && b.visibility !== 'private' && b.visibility !== 'company') throw err(`visibility: ${ONLY_YOU}`);
  if (Array.isArray(b?.people) && b.people.length) throw err(`people: ${ONLY_YOU}`);
  if (b?.title !== undefined) c.title = title(b.title);
  if (b?.description !== undefined) c.description = longText(b.description, 20_000, 'the description');
  if (b?.due !== undefined) c.due = due(b.due);
  if (b?.links !== undefined) c.links = links(b.links);
  if (b?.status !== undefined) c.status = status(b.status);
  let assigned = false;
  if (b?.assignee !== undefined) {
    const next = b.assignee === null || b.assignee === '' ? null : person(b.assignee);
    assigned = !!next && next !== c.assignee;
    c.assignee = next;
  }
  c.updatedAt = nowIso();
  c.updatedBy = via === 'agent' ? 'agent' : ME.id;
  saveCards(all);
  if (assigned && via === 'user') handToAgent(c);
  return cardView(c);
}

function commentCard(id: string, raw: unknown, via: Via) {
  const all = readCards();
  const c = findCard(id, all);
  const text = longText(raw, 8000, 'the comment');
  if (!text) throw err('the comment is empty');
  c.comments.push({ id: `k_${crypto.randomBytes(4).toString('hex')}`, by: via === 'agent' ? 'agent' : ME.id, byName: via === 'agent' ? agentName() : ME.name, agent: null, text, ts: nowIso() });
  if (c.comments.length > 500) c.comments.splice(0, c.comments.length - 500);
  c.updatedAt = nowIso();
  c.updatedBy = via === 'agent' ? 'agent' : ME.id;
  saveCards(all);
  return cardView(c);
}

function removeCard(id: string) {
  const all = readCards();
  findCard(id, all);
  saveCards(all.filter((x) => x.id !== id));
  return { ok: true };
}

function board(method: Method, rest: string, q: URLSearchParams, b: any, via: Via) {
  if (rest === '' && method === 'GET') return { mode: 'one', cards: listCards({ scope: q.get('scope'), status: q.get('status') }), people: [ME], me: { ...ME, admin: true }, statuses: STATUSES.map((k) => ({ id: k, label: STATUS_LABELS[k] })) };
  if (rest === '' && method === 'POST') return createCard(b, via);
  if (rest === '/people' && method === 'GET') return { people: [ME] };
  if (rest.startsWith('/notes')) throw err(`${ONE_PERSON}: there are no colleagues to send notes to.`, 409);
  const m = rest.match(/^\/(t_[a-f0-9]{10})(\/comments|\/pass)?$/);
  if (!m) throw err('not found', 404);
  if (m[2] === '/pass') throw err(`${ONE_PERSON}: there is no one to pass a card on to. Comment your result and move the card instead.`, 409);
  if (!m[2] && method === 'GET') return cardView(findCard(m[1]!));
  if (!m[2] && method === 'PATCH') return patchCard(m[1]!, b, via);
  if (!m[2] && method === 'DELETE') return removeCard(m[1]!);
  if (m[2] && method === 'POST') return commentCard(m[1]!, b?.text, via);
  throw err('not found', 404);
}

// ================================================================ site playbooks (personal)

type Content = { title: string; sites: string[]; category: string; steps: string; inputs: string[] };
type Version = Content & { at: string; by: string; byName: string; note: string };
type Success = { at: string; by: string; byName: string; agent: string | null; notes: string };
export type Playbook = Content & {
  id: string;
  scope: 'personal';
  owner: string;
  author: string;
  authorName: string;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
  lastSuccess: string | null;
  successCount: number;
  successes: Success[];
  versions: Version[];
  shared: null;
};
export const CATEGORIES = ['Income tax', 'GST', 'Email', 'Banking', 'Shopping', 'Government', 'Travel', 'Utilities', 'Insurance', 'Investments', 'Social media', 'Other'];
const MAX_VERSIONS = 5;
const MAX_PLAYBOOKS = 2000;
const MAX_SUCCESSES = 10;
export const SHARE_ONE_PERSON = `${ONE_PERSON}: your playbooks are yours; there is no one to share them with.`;

type PbStore = { schema: 1; seeded: boolean; playbooks: Playbook[] };
function readPb(): PbStore {
  const raw = readOwn<PbStore>('playbooks.json');
  return { schema: 1, seeded: !!raw?.seeded, playbooks: Array.isArray(raw?.playbooks) ? raw.playbooks : [] };
}
const savePb = (s: PbStore) => writeOwn('playbooks.json', s);
function loadPb(): PbStore {
  const s = readPb();
  if (s.seeded) return s;
  const ts = nowIso();
  for (const seed of SEEDS) s.playbooks.push(makePb(seed, ts));
  s.seeded = true;
  savePb(s);
  return s;
}

function pbTitle(raw: unknown) {
  const s = oneLine(raw);
  if (!s || s.length > 200) throw err('a playbook needs a title: the task, e.g. “Download Form 26AS” (up to 200 characters)');
  return s;
}
function category(raw: unknown) {
  const s = oneLine(raw);
  if (!s) return 'Other';
  if (s.length > 40) throw err('the category is up to 40 characters, e.g. Income tax, Email, Banking');
  return CATEGORIES.find((c) => c.toLowerCase() === s.toLowerCase()) ?? s;
}
/** A host from a domain or a URL: lower case, no scheme, port, path or leading www. */
export function host(raw: unknown): string {
  let s = String(raw ?? '').trim().toLowerCase();
  if (!s) return '';
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = new URL(s).hostname;
  } catch {
    return '';
  }
  return s.replace(/[/?#:].*$/, '').replace(/^\*\./, '').replace(/^www\./, '').replace(/\.$/, '');
}
function sites(raw: unknown): string[] {
  const list = (Array.isArray(raw) ? raw : String(raw ?? '').split(/[,\s]+/)).map(host).filter(Boolean);
  for (const s of list) if (!/^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z0-9-]{2,63}$/.test(s)) throw err(`${s}: a site is a domain, e.g. incometax.gov.in`);
  const out = [...new Set(list)];
  if (!out.length) throw err('a playbook needs at least one site (a domain, e.g. incometax.gov.in)');
  if (out.length > 10) throw err('at most 10 sites');
  return out;
}
function steps(raw: unknown) {
  const s = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!s) throw err('a playbook needs its steps (markdown: the browser_act instructions that worked, in order, with the gotchas)');
  if (s.length > 20_000) throw err('the steps are too long (20000 characters at most)');
  return s;
}
function inputs(raw: unknown): string[] {
  if (raw === undefined || raw === null || raw === '') return [];
  const list = (Array.isArray(raw) ? raw : String(raw).split('\n')).map(oneLine).filter(Boolean);
  if (list.length > 20 || list.some((x) => x.length > 200)) throw err('at most 20 inputs, each up to 200 characters');
  return [...new Set(list)];
}
const contentOf = (b: Content): Content => ({ title: b.title, sites: [...b.sites], category: b.category, steps: b.steps, inputs: [...b.inputs] });

function makePb(b: any, ts: string): Playbook {
  return { id: `pb_${crypto.randomBytes(5).toString('hex')}`, title: pbTitle(b?.title), sites: sites(b?.sites), category: category(b?.category), steps: steps(b?.steps), inputs: inputs(b?.inputs), scope: 'personal', owner: ME.id, author: ME.id, authorName: ME.name, createdAt: ts, updatedAt: ts, updatedBy: ME.id, lastSuccess: null, successCount: 0, successes: [], versions: [], shared: null };
}
const pbView = (b: Playbook) => ({ ...b, ownerName: ME.name, editable: true, shareable: false, unshareable: false });
const pbBrief = (b: Playbook) => ({ id: b.id, title: b.title, sites: b.sites, category: b.category, scope: b.scope, inputs: b.inputs, successCount: b.successCount, lastSuccess: b.lastSuccess, updatedAt: b.updatedAt, authorName: b.authorName });
const matchesHost = (b: Playbook, h: string) => b.sites.some((s) => h === s || h.endsWith(`.${s}`));

function listPb(q: URLSearchParams) {
  let all = loadPb().playbooks;
  const h = host(q.get('url') || q.get('domain'));
  if (h) all = all.filter((b) => matchesHost(b, h));
  const cat = q.get('category');
  if (cat) all = all.filter((b) => b.category.toLowerCase() === oneLine(cat).toLowerCase());
  if (q.get('scope') === 'company') all = [];
  const words = oneLine(q.get('q') ?? q.get('query')).toLowerCase().split(' ').filter(Boolean);
  if (words.length) {
    const hay = (b: Playbook) => [b.title, b.category, b.sites.join(' '), b.steps, b.inputs.join(' ')].join('\n').toLowerCase();
    all = all.filter((b) => words.every((w) => hay(b).includes(w)));
  }
  return all.sort((a, b) => b.successCount - a.successCount || b.updatedAt.localeCompare(a.updatedAt));
}

function findPb(id: string, s = loadPb()) {
  const b = s.playbooks.find((x) => x.id === id);
  if (!b) throw err('no such playbook', 404);
  return b;
}

function createPb(body: any) {
  if (body?.scope === 'company') throw err(SHARE_ONE_PERSON, 409);
  const s = loadPb();
  if (s.playbooks.length >= MAX_PLAYBOOKS) throw err(`at most ${MAX_PLAYBOOKS} playbooks`);
  const b = makePb(body, nowIso());
  s.playbooks.push(b);
  savePb(s);
  return pbView(b);
}

function patchPb(id: string, body: any, via: Via) {
  const s = loadPb();
  const b = findPb(id, s);
  const next: Content = {
    title: body?.title !== undefined ? pbTitle(body.title) : b.title,
    sites: body?.sites !== undefined ? sites(body.sites) : b.sites,
    category: body?.category !== undefined ? category(body.category) : b.category,
    steps: body?.steps !== undefined ? steps(body.steps) : b.steps,
    inputs: body?.inputs !== undefined ? inputs(body.inputs) : b.inputs,
  };
  if (JSON.stringify(next) === JSON.stringify(contentOf(b))) return pbView(b);
  b.versions.push({ ...contentOf(b), at: b.updatedAt, by: b.updatedBy, byName: b.updatedBy === 'agent' ? agentName() : ME.name, note: '' });
  if (b.versions.length > MAX_VERSIONS) b.versions.splice(0, b.versions.length - MAX_VERSIONS);
  Object.assign(b, next);
  b.updatedAt = nowIso();
  b.updatedBy = via === 'agent' ? 'agent' : ME.id;
  savePb(s);
  return pbView(b);
}

function successPb(id: string, raw: unknown, via: Via) {
  const s = loadPb();
  const b = findPb(id, s);
  const ts = nowIso();
  b.successes.push({ at: ts, by: ME.id, byName: ME.name, agent: via === 'agent' ? agentName() : null, notes: String(raw ?? '').replace(/\r\n/g, '\n').trim().slice(0, 2000) });
  if (b.successes.length > MAX_SUCCESSES) b.successes.splice(0, b.successes.length - MAX_SUCCESSES);
  b.successCount += 1;
  b.lastSuccess = ts;
  savePb(s);
  return pbView(b);
}

function removePb(id: string) {
  const s = loadPb();
  findPb(id, s);
  s.playbooks = s.playbooks.filter((x) => x.id !== id);
  savePb(s);
  return { ok: true };
}

function playbooks(method: Method, rest: string, q: URLSearchParams, b: any, via: Via) {
  if (rest === '' && method === 'GET') return { playbooks: listPb(q).map((x) => (via === 'user' ? pbView(x) : pbBrief(x))), categories: [...new Set([...CATEGORIES, ...loadPb().playbooks.map((x) => x.category)])], me: { ...ME, admin: true } };
  if (rest === '' && method === 'POST') return createPb(b);
  const m = rest.match(/^\/(pb_[a-f0-9]{10})(\/(?:success|share|share-preview|unshare))?$/);
  if (!m) throw err('not found', 404);
  const id = m[1]!;
  switch (`${method} ${m[2] ?? ''}`) {
    case 'GET ':
      return pbView(findPb(id));
    case 'PATCH ':
      return patchPb(id, b, via);
    case 'DELETE ':
      return removePb(id);
    case 'POST /success':
      return successPb(id, b?.notes, via);
    case 'POST /share-preview':
    case 'POST /share':
    case 'POST /unshare':
      findPb(id);
      throw err(SHARE_ONE_PERSON, 409);
  }
  throw err('not found', 404);
}

const SEEDS = [
  {
    title: 'Download Form 26AS (incometax.gov.in → TRACES)',
    sites: ['incometax.gov.in', 'tdscpc.gov.in'],
    category: 'Income tax',
    inputs: ['assessment year (latest: the current financial year + 1, e.g. 2026-27 in Oct 2026)', 'your Income tax portal login (PAN + password): ask the user, never store it here'],
    steps: `1. **Log in** at https://eportal.incometax.gov.in with the PAN, Continue, then the password.
   - Gotcha: before the password, compare the **secure access message** on the page with the one the user set; only if they match, tick the box and **Continue**.
2. One \`browser_act\`: **"click e-File, then Income Tax Returns, then View Form 26AS"**.
   - Gotcha: hovering does not keep the e-File menu open; do the three clicks in one browser_act.
3. **TRACES opens in a new tab** (tdscpc.gov.in): switch to it. Tick **“I agree to the usage and acceptance of Form 16 / 16A…”**, then **Proceed**.
4. Click **“View Tax Credit (Form 26AS/Annual Tax Statement)”**.
5. Choose the **Assessment Year** (the latest is the current financial year + 1), **View As: HTML**, then **“View / Download”**.
6. Click **“Export as PDF”**: the PDF downloads (named \`<PAN>-<year>.pdf\`).
7. Save it as \`/shared/Outputs/income-tax/Form-26AS-AY<year>.pdf\`.`,
  },
];

// ================================================================ the vocabulary (the user's own words)

export type Term = { term: string; sounds: string[] };
const MAX_TERMS = 500;
const MAX_SOUNDS = 12;
const TEXT_RE = /^[^\u0000-\u001f<>{}]{1,60}$/u;

const one = (raw: unknown, what: string) => {
  const s = oneLine(raw);
  if (!TEXT_RE.test(s)) throw err(`${what} is 1 to 60 characters, without < > { }`);
  return s;
};

/** A list from untrusted input: trimmed, checked, the same term once (its variants joined). */
export function validateTerms(raw: unknown): Term[] {
  if (!Array.isArray(raw)) throw err('terms must be a list');
  const out = new Map<string, Term>();
  for (const t of raw) {
    const term = one((t as any)?.term, 'a word');
    const sounds = Array.isArray((t as any)?.sounds) ? (t as any).sounds : String((t as any)?.sounds ?? '').split(',');
    const key = term.toLowerCase();
    const row = out.get(key) ?? out.set(key, { term, sounds: [] }).get(key)!;
    for (const v of sounds) {
      if (!String(v ?? '').trim()) continue;
      const s = one(v, `a "sounds like" of ${term}`);
      if (s.toLowerCase() !== key && !row.sounds.some((x) => x.toLowerCase() === s.toLowerCase())) row.sounds.push(s);
    }
    if (row.sounds.length > MAX_SOUNDS) throw err(`at most ${MAX_SOUNDS} "sounds like" per word (${term})`);
  }
  if (out.size > MAX_TERMS) throw err(`at most ${MAX_TERMS} words`);
  return [...out.values()];
}

type VocabStore = { schema: 1; terms: Term[]; updatedAt: string | null };
export function readVocab(): VocabStore {
  const raw = readOwn<VocabStore>('vocab.json');
  return { schema: 1, terms: Array.isArray(raw?.terms) ? mergeTerms(raw.terms) : [], updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null };
}
const saveVocab = (terms: Term[]) => {
  const s: VocabStore = { schema: 1, terms, updatedAt: nowIso() };
  writeOwn('vocab.json', s);
  return s;
};

/** Settings → Vocabulary: the whole list, replaced. */
export const setVocab = (raw: unknown) => saveVocab(validateTerms(raw));

/**
 * A pasted or uploaded list, parsed (R11): a Markdown table "| Word | Sounds like |" (its header and --- row skipped),
 * or one word per line "word: a, b" (or just "word"; "- " bullets and # comments allowed), or JSON ({terms} or a
 * list of {term, sounds}, as `kriya-one vocab list --json` prints it). Each word checked like
 * Settings' (an error names its line); the same word twice is joined. Nothing is saved.
 */
export function parseVocabList(text: unknown): Term[] {
  const body = String(text ?? '').replace(/^\uFEFF/, '');
  // JSON too (what `kriya-one vocab list --json` and .one/vocab.json hold): a list of {term, sounds | sounds_like}, or {terms}.
  if (/^\s*[[{]/.test(body)) {
    let j: unknown;
    try {
      j = JSON.parse(body);
    } catch (e) {
      throw err(`not valid JSON: ${(e as Error).message}`);
    }
    const l = Array.isArray(j) ? j : (j as { terms?: unknown })?.terms;
    if (!Array.isArray(l)) throw err('JSON: a list of {term, sounds}, or {terms: […]}');
    return validateTerms(l.map((t) => ({ term: (t as any)?.term, sounds: (t as any)?.sounds ?? (t as any)?.sounds_like ?? [] })));
  }
  const raw: { term: string; sounds: string[] }[] = [];
  const lines = body.split(/\r?\n/);
  let header = true;
  lines.forEach((l, i) => {
    let line = l.trim();
    if (!line || line.startsWith('#') || /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line)) return;
    line = line.replace(/^([-*+]|\d+[.)])\s+/, '');
    let term: string;
    let sounds: string;
    if (line.includes('|')) {
      const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      [term = '', sounds = ''] = cells;
      if (header && /^(word|term|words|terms)$/i.test(term)) return void (header = false);
    } else {
      const at = line.indexOf(':');
      [term, sounds] = at < 0 ? [line, ''] : [line.slice(0, at), line.slice(at + 1)];
    }
    header = false;
    try {
      const t = one(term, 'a word');
      raw.push({ term: t, sounds: sounds.split(/[,;]/).map((x) => oneLine(x)).filter(Boolean).map((x) => one(x, `a "sounds like" of ${t}`)) });
    } catch (e) {
      throw err(`line ${i + 1}: ${(e as Error).message}`);
    }
  });
  return validateTerms(raw);
}

/**
 * Settings → Vocabulary → Import a list, and the `kriya-one vocab import` CLI: the list parsed and merged into the
 * vocabulary (a word already there gets the new "sounds like" added). Saved only when the whole list is good.
 */
export function importVocabList(text: unknown): { added: number; updated: number; total: number; terms: Term[] } {
  const parsed = parseVocabList(text);
  if (!parsed.length) throw err('no words in it: paste a table "Word | Sounds like", or lines "word: a, b"');
  const had = new Map(readVocab().terms.map((t) => [t.term.toLowerCase(), t]));
  let added = 0;
  let updated = 0;
  for (const t of parsed) {
    const old = had.get(t.term.toLowerCase());
    if (!old) added++;
    else if (t.sounds.some((s) => !old.sounds.some((o) => o.toLowerCase() === s.toLowerCase()))) updated++;
  }
  const next = saveVocab(validateTerms([...readVocab().terms, ...parsed]));
  return { added, updated, total: parsed.length, terms: next.terms };
}

/** An approved vocab_suggest: added to the list (variants merged into an existing term). */
export function addTerm(b: any) {
  const s = readVocab();
  const add = validateTerms([{ term: b?.term, sounds: b?.sounds ?? [] }])[0]!;
  const next = saveVocab(validateTerms([...s.terms, add]));
  return { ok: true, term: add.term, sounds: next.terms.find((t) => t.term.toLowerCase() === add.term.toLowerCase())?.sounds ?? [] };
}

function vocab(method: Method, rest: string, b: any) {
  if (rest === '' && method === 'GET') return { company: [], personal: readVocab().terms };
  if (rest === '/add' && method === 'POST') return addTerm(b);
  throw err('not found', 404);
}

// ================================================================ the dispatcher

/** The answer, from here (localwork.ts calls it in mode one). Other paths: not here. */
export function call(method: Method, p: string, payload?: any, via: Via = 'agent'): any {
  const u = new URL(p, 'http://one.local');
  const at = (prefix: string) => u.pathname === prefix || u.pathname.startsWith(`${prefix}/`);
  if (at('/board')) return board(method, u.pathname.slice('/board'.length), u.searchParams, payload, via);
  if (at('/playbooks')) return playbooks(method, u.pathname.slice('/playbooks'.length), u.searchParams, payload, via);
  if (at('/vocab')) return vocab(method, u.pathname.slice('/vocab'.length), payload);
  throw err('not available in Kriya One', 404);
}

/** Paths this module answers. */
export const handles = (p: string) => /^\/(board|playbooks|vocab)(\/|\?|$)/.test(p);
