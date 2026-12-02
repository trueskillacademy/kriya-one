import type http from 'node:http';
import * as canvas from './canvas.ts';
import { WorkError, workApi, localWork } from './localwork.ts';
import { body, ApiError, send } from './apiutil.ts';
import { store } from './store.ts';

// The task board, agent side (Kriya One keeps it itself: onework.ts): the task_* verbs act on it as the user; the
// board canvas (web/board.html) reads it through /api/board (the panel's own session); a card the user assigns to
// themself arrives in the inbox as "[task t_… · assigned by you]".

type Card = Record<string, any>;

/** A card in a few fields (lists); task_get gives all of it. */
const brief = (c: Card) => ({
  id: c.id,
  title: c.title,
  status: c.statusLabel,
  owner: c.ownerName,
  assignee: c.assigneeName,
  due: c.due,
  visibility: c.visibility,
  comments: c.comments?.length ?? 0,
  updated: c.updatedAt,
});

export async function taskList(a: { scope?: 'all' | 'mine' | 'inbox'; status?: string }) {
  const q = new URLSearchParams();
  if (a.scope && a.scope !== 'all') q.set('scope', a.scope);
  if (a.status) q.set('status', a.status);
  const r = await workApi('GET', `/board${q.size ? `?${q}` : ''}`);
  return { cards: r.cards.map(brief), me: r.me?.name ?? null };
}

export const myInbox = () => taskList({ scope: 'inbox' });

export async function taskGet(id: string) {
  const c = await workApi('GET', `/board/${encodeURIComponent(id)}`);
  return { ...brief(c), description: c.description, links: c.links, people: c.peopleNames, comments: c.comments.map((k: any) => ({ by: k.agent ? `${k.byName} (through ${k.agent.name})` : k.byName, text: k.text, ts: k.ts })), delivery: c.delivery ?? null };
}

export async function taskCreate(a: Record<string, unknown>) {
  return brief(await workApi('POST', '/board', a));
}

export async function taskPatch(id: string, a: Record<string, unknown>) {
  return brief(await workApi('PATCH', `/board/${encodeURIComponent(id)}`, a));
}

export async function taskComment(id: string, text: string) {
  const c = await workApi('POST', `/board/${encodeURIComponent(id)}/comments`, { text });
  return { ...brief(c), comment: 'added' };
}

/** The board on the canvas (web/board.html, drag cards between columns). */
export function showBoard(a: { focus?: boolean } = {}) {
  const open = store.state.canvas.items.find((i) => !i.closed && i.kind === 'url' && i.title === 'Task board');
  return canvas.showPage({ title: 'Task board', url: '/ui/board.html', focus: a.focus ?? true, ...(open ? { item_id: open.id } : {}) });
}

// ---------------------------------------------------------------- the panel's /api/board (the board canvas)

/** GET /api/board, PATCH /api/board/:id, POST /api/board/:id/comments, POST /api/board (onework.ts). */
export async function panelRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  const p = url.pathname;
  if (p !== '/api/board' && !p.startsWith('/api/board/')) return false;
  const method = req.method ?? 'GET';
  const rest = p.slice('/api/board'.length);
  if (!/^(\/t_[a-f0-9]{10}(\/comments)?)?$/.test(rest) || !['GET', 'POST', 'PATCH'].includes(method)) return send(res, 404, { error: 'not found' }), true;
  try {
    const b = method === 'GET' ? undefined : await body(req);
    // Kriya One: the agent's own board, changed by the user (assigning a card to "me" hands it to the agent).
    if (!localWork()) throw new WorkError('the task board is in Kriya One only', 404);
    send(res, 200, (await import('./onework.ts')).call(method as 'GET', `/board${rest}${url.search}`, b, 'user'));
  } catch (e) {
    send(res, e instanceof WorkError || e instanceof ApiError ? e.status : 500, { error: (e as Error).message });
  }
  return true;
}
