import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { config, paths } from './config.ts';
import { instance, renderHelp } from './brand.ts';
import { pageCsp } from './panelauth.ts';
import { atomicWrite } from './store.ts';
import { excerpt, helpEntries, helpHighlighted, markHelpSeen, parseGuide, searchHelp } from '../web/help/helplib.js';
import { STEPS } from '../web/help/steps.js';

// Kriya One's in-app help (web/help/): the Help button's first-run highlight, per user, and the agent's help_lookup.
//   GET  /api/help        { highlight }: true until this user has opened Help once
//   POST /api/help/seen   this user opened Help (the first time is kept)
//   GET  /help            the help as a page of its own (web/help/index.html; /help#memory opens a section)
// The record is state/help-seen.json: { [user]: ISO time first opened }, the user being the staff member's uid or
// "owner" (the password login, as activitylog.ts keyOf).

const file = () => path.join(paths.state, 'help-seen.json');
export const userKey = (uid: string | null | undefined) => (uid && /^u_[a-f0-9]{4,40}$/.test(uid) ? uid : 'owner');

function read(): Record<string, string> {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

export const highlighted = (uid?: string | null) => helpHighlighted(read(), userKey(uid));

export function markSeen(uid?: string | null) {
  const before = read();
  const after = markHelpSeen(before, userKey(uid));
  if (after[userKey(uid)] !== before[userKey(uid)]) {
    fs.mkdirSync(paths.state, { recursive: true });
    atomicWrite(file(), JSON.stringify(after, null, 2));
  }
  return { highlight: false };
}

// ---------------------------------------------------------------- the content, for the agent

let cache: { at: number; sections: ReturnType<typeof parseGuide> } | null = null;
function sections() {
  const f = path.join(paths.web, 'help', 'guide.md');
  const at = fs.statSync(f).mtimeMs;
  if (!cache || cache.at !== at) cache = { at, sections: parseGuide(fs.readFileSync(f, 'utf8')) };
  return cache.sections;
}

/**
 * The help sections that answer a question ("how do I add a skill?"), best first: a title, where it is (a link the
 * panel opens in its Help: /help#<id>) and a short excerpt. Without a query: the steps and the guide's table of contents.
 */
export function lookup(query: string | undefined, limit = 3) {
  const secs = sections();
  const link = (id: string) => `/help#${id}`;
  if (!query?.trim()) {
    return {
      steps: STEPS.map((s, i) => ({ n: i + 1, title: s.title, link: link(`step-${s.id}`) })),
      guide: secs.filter((s) => s.level === 2 && s.id !== 'intro').map((s) => ({ title: s.title, link: link(s.id) })),
      hint: 'Link the section in your reply as a Markdown link, e.g. [Memory](/help#memory): the panel opens it in Help.',
    };
  }
  const instName = instance().name;
  const hits = searchHelp(helpEntries(STEPS, secs), query, limit);
  return {
    results: hits.map((h) => ({
      kind: h.kind === 'step' ? `Getting started, step ${h.n}` : 'All features guide',
      title: h.title,
      link: link(h.id),
      excerpt: excerpt(h.kind === 'step' ? h.text : (secs.find((s) => s.id === h.id)?.body ?? h.text), query).replaceAll('<instance>', instName),
    })),
    hint: hits.length ? 'Answer in a line or two and link the best section as a Markdown link, e.g. [Memory](/help#memory): the panel opens it in Help.' : 'Nothing in the help matches: answer from what you know, and link /help (Getting started) if it helps.',
  };
}

/** Kriya One: the master's lines about the in-app Help (master.ts, its CLAUDE.md). */
export function helpSection(): string {
  if (config.mode !== 'one') return '';
  const name = instance().name;
  return `
## Help (Kriya One)

Instance \`${name}\`: pass \`--name ${name}\` (not display name; no repo paths). Phone: Settings → Devices → Open Kriya from other devices, or \`curl -fsSL https://getkriya.in/install.sh | sh -s -- --name ${name} --https tailscale\`. How-tos: \`help_lookup\`, link [Topic](/help#id).
`;
}

// ---------------------------------------------------------------- routes

export async function panelRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, uid: string | undefined, json: (res: http.ServerResponse, status: number, body: unknown) => void): Promise<boolean> {
  const method = req.method ?? 'GET';
  if (p === '/help' || p === '/help/') {
    if (method !== 'GET') return json(res, 405, { error: 'GET' }), true;
    // Red team 0.4.11 (low): its CSP (its inline scripts by hash) and nosniff.
    const html = renderHelp();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': pageCsp(html) });
    res.end(html);
    return true;
  }
  if (p === '/api/help' && method === 'GET') return json(res, 200, { highlight: highlighted(uid) }), true;
  if (p === '/api/help/seen' && method === 'POST') return json(res, 200, markSeen(uid)), true;
  return false;
}
