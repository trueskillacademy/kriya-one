import fs from 'node:fs';
import path from 'node:path';
import { bus } from './bus.ts';
import * as canvas from './canvas.ts';
import { WorkError, workApi, localWork, workEnabled } from './localwork.ts';
import { paths } from './config.ts';
import { atomicWrite, store } from './store.ts';

// Site playbooks, agent side: the playbook_* verbs act on the launchpad's playbooks (/agent-api/playbooks…) as this
// agent's owner. playbook_share asks the user first: the approval shows the scrubbed text the company would get and what
// was taken out; only when it is approved is exactly that text shared (the launchpad checks the review's digest).
// playbook_hint is for the web-browser tool: browser_open names the playbooks for the site it landed on.

type Playbook = Record<string, any>;

const qs = (a: Record<string, string | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(a)) if (v) q.set(k, v);
  return q.size ? `?${q}` : '';
};

export async function playbookFind(a: { url?: string; domain?: string; query?: string; category?: string }) {
  const r = await workApi('GET', `/playbooks${qs({ url: a.url, domain: a.domain, q: a.query, category: a.category })}`);
  return { playbooks: r.playbooks, ...(r.playbooks.length ? { next: 'playbook_get(id) for the steps; follow them' } : { categories: r.categories }) };
}

export async function playbookGet(id: string) {
  const b = await workApi('GET', `/playbooks/${encodeURIComponent(id)}`);
  return { id: b.id, title: b.title, sites: b.sites, category: b.category, scope: b.scope, inputs: b.inputs, steps: b.steps, successCount: b.successCount, lastSuccess: b.lastSuccess, author: b.authorName, updated: b.updatedAt, editable: b.editable, recentNotes: (b.successes ?? []).slice(-3).map((s: any) => s.notes).filter(Boolean) };
}

const brief = (b: Playbook) => ({ id: b.id, title: b.title, scope: b.scope, sites: b.sites, category: b.category, versions: b.versions?.length ?? 0 });

export async function playbookSave(a: { id?: string; title?: string; sites?: string[]; category?: string; steps?: string; inputs?: string[] }) {
  const { id, ...fields } = a;
  if (id) return brief(await workApi('PATCH', `/playbooks/${encodeURIComponent(id)}`, fields));
  return brief(await workApi('POST', '/playbooks', fields));
}

export async function playbookRecordSuccess(id: string, notes?: string) {
  const b = await workApi('POST', `/playbooks/${encodeURIComponent(id)}/success`, { notes: notes ?? '' });
  return { id: b.id, title: b.title, successCount: b.successCount, lastSuccess: b.lastSuccess };
}

// ---------------------------------------------------------------- sharing (approved by the user)

type Pending = { approval: string; id: string; title: string; digest: string; alsoRemove: string[]; ts: string; done?: string };
const file = () => path.join(paths.state, 'playbook-shares.json');

function readPending(): Pending[] {
  try {
    const l = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return Array.isArray(l) ? l : [];
  } catch {
    return [];
  }
}
const savePending = (l: Pending[]) => atomicWrite(file(), JSON.stringify(l.slice(-100)));

/** The approval card's text: what everyone in the company would read, and what was taken out of it. */
export function review(p: { title: string; sites: string[]; category: string; steps: string; inputs: string[]; found: { kind: string; sample: string }[] }) {
  const counts = new Map<string, string[]>();
  for (const f of p.found) counts.set(f.kind, [...(counts.get(f.kind) ?? []), f.sample]);
  const removed = [...counts].map(([k, s]) => `${s.length} × ${k} (${s.slice(0, 3).join(', ')}${s.length > 3 ? ', …' : ''})`);
  return [
    `Share this playbook with everyone in the company: their agents will follow it on ${p.sites.join(', ')}.`,
    '',
    removed.length ? `Taken out as personal data: ${removed.join('; ')}.` : 'No personal data was found to take out.',
    'Check that nothing personal is left below. If something is, ask for changes and say what to remove.',
    '',
    `Title: ${p.title}`,
    `Category: ${p.category}`,
    p.inputs.length ? `Inputs: ${p.inputs.join('; ')}` : '',
    '',
    p.steps,
  ].filter((l, i, all) => l !== '' || all[i - 1] !== '').join('\n');
}

export async function playbookShare(a: { id: string; also_remove?: string[] }) {
  // Kriya One has one person: there is no one to share with. The local store says so (after checking the id).
  if (localWork())
    return workApi('POST', `/playbooks/${encodeURIComponent(a.id)}/share-preview`, {}).catch((e) => {
      if (e instanceof WorkError && e.status === 409) return { shared: false, note: e.message };
      throw e;
    });
  throw new canvas.CanvasError('playbooks are in Kriya One only');
}

/** An approval for a share was decided: share exactly the reviewed text when approved. */
export async function onDecided(approval: { id: string; status: string }) {
  const list = readPending();
  const s = list.find((x) => x.approval === approval.id && !x.done);
  if (!s) return;
  if (approval.status === 'approved') {
    try {
      await workApi('POST', `/playbooks/${encodeURIComponent(s.id)}/share`, { digest: s.digest, also_remove: s.alsoRemove, approval_id: s.approval });
      s.done = 'shared';
      store.postChat('event', `Playbook shared with the company: ${s.title}`, { kind: 'playbook-shared', playbook: s.id });
    } catch (e) {
      s.done = `failed: ${(e as Error).message}`;
      store.postChat('event', `Playbook not shared (${(e as Error).message}): ${s.title}`, { kind: 'playbook-shared', playbook: s.id, error: true });
    }
  } else s.done = approval.status;
  savePending(list);
}

bus.on('event', (e) => {
  if (e.type === 'approval') {
    const a = e.approval as { id: string; status: string };
    if (a.status !== 'pending') void onDecided(a);
  }
});

// ---------------------------------------------------------------- the browser's hint

const HINT_TTL_MS = 60_000;
const hints = new Map<string, { at: number; line: string }>();
const hostOf = (url: string) => {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
};

/** One line for browser_open: the playbooks for the site it landed on ('' when none, or off). Cached a minute per host. */
export async function playbookHint(a: { url: string }) {
  const h = hostOf(a.url);
  if (!workEnabled() || !h || !h.includes('.')) return { line: '' };
  const hit = hints.get(h);
  if (hit && Date.now() - hit.at < HINT_TTL_MS) return { line: hit.line };
  let line = '';
  try {
    const r = await workApi('GET', `/playbooks${qs({ domain: h })}`, undefined, 3000);
    const list = (r.playbooks as Playbook[]).slice(0, 4);
    if (list.length) line = `playbooks: ${list.map((b) => `${b.title} (${b.scope}, ${b.id})`).join(', ')}${r.playbooks.length > list.length ? ', …' : ''}; read one first (playbook_get)`;
  } catch {
    return { line: '' }; // a hint is never worth failing or slowing the browser for
  }
  hints.set(h, { at: Date.now(), line });
  if (hints.size > 200) hints.delete(hints.keys().next().value!);
  return { line };
}

/** `## Site playbooks` for the master's CLAUDE.md. Empty outside Kriya One. */
export function playbooksSection(): string {
  if (localWork()) return `## Site playbooks

Before a web task, \`playbook_find({url | domain | query | category})\` (browser_open names the site's own), then
\`playbook_get(id)\` and follow it; ask the user only for its inputs. After it worked, \`playbook_record_success(id,
notes)\`, or \`playbook_save\` (a fix, or a new one: title, sites, category, the browser_act steps that worked with the
gotchas, inputs). Never put passwords, PANs, account numbers, names or amounts in one: name the input instead.

`;
  return '';
}
