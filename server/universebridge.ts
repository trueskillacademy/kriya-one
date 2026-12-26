import crypto from 'node:crypto';

// The OS view: the way from the server to the open page and back. A call has an id, a time limit and a size limit; the
// answer comes over the page's own socket (universe.ts). One page at a time has the desk, and only a person moves it: a
// page they just opened, or "Use it here". A page that connects again by itself (a laptop or phone that woke up, a tab the
// browser loaded again) gets it back only if no other window had it since.
// An answer that comes after its time (or after Stop) is dropped, and a step it did after all is taken back.

export class UniverseError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type Method = 'need' | 'open' | 'look' | 'do' | 'undo' | 'redo' | 'stop' | 'save' | 'close';
/** Milliseconds. need: the app's frame is there (loaded, if it wasn't). */
export const TIME: Record<Method, number> = { need: 30_000, open: 30_000, look: 10_000, do: 20_000, undo: 10_000, redo: 10_000, stop: 1_500, save: 10_000, close: 5_000 };
/** Characters. */
export const SIZE = { summary: 600, guide: 1600, look: 3200, lookMax: 12_000, commands: 200_000, check: 1600, answer: 64 * 1024 };
/** How long a call waits for a page that is loading or connecting again. */
export const PAGE_WAIT = { ms: 6_000 };

const cut = (v: unknown, max: number, how = '') => {
  const s = typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v);
  return s.length <= max ? s : `${s.slice(0, max - 60).trimEnd()} … (cut: ${s.length} characters${how})`;
};
const whole = (v: unknown) => (Number.isSafeInteger(v) ? (v as number) : 0);
const step = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : null);
const count = (v: unknown) => Math.max(0, whole(v));

/** An app's answer in the shape and size the contract gives it: whatever else a page sends is left out. */
export function fit(method: Method, a: any, args: any = {}): any {
  const o = a && typeof a === 'object' ? a : {};
  if (method === 'open') return { docId: cut(o.docId, 200), rev: whole(o.rev), summary: cut(o.summary, SIZE.summary), guide: cut(o.guide, SIZE.guide) };
  if (method === 'look') {
    const max = Math.max(200, Math.min(SIZE.lookMax, whole(args?.max) || SIZE.look));
    return { rev: whole(o.rev), text: cut(o.text, max, ', ask for a smaller part'), ...(o.more ? { more: cut(o.more, 200) } : {}) };
  }
  if (method === 'do') {
    if (o.stopped) return { stopped: true };
    if (o.conflict) return { conflict: (Array.isArray(o.conflict) ? o.conflict : [o.conflict]).slice(0, 10).map((x: unknown) => cut(x, 200)), rev: whole(o.rev) };
    if (o.ask) {
      const k = o.ask;
      const recipients = (Array.isArray(k.recipients) ? k.recipients : []).slice(0, 50).map((r: unknown) => cut(r, 200)).filter(Boolean);
      return { ask: { action: cut(k.action, 60), target: cut(k.target, 300), title: cut(k.title, 200), details: cut(k.details, 2000), recipients } };
    }
    const ids = o.ids == null ? '' : cut(o.ids, SIZE.check);
    return { rev: whole(o.rev), stepId: step(o.stepId), ...(ids ? { ids: ids.length < SIZE.check - 60 ? o.ids : ids } : {}), ...(o.check ? { check: cut(o.check, SIZE.check) } : {}) };
  }
  if (method === 'undo') return { rev: whole(o.rev), undone: o.undone !== false, left: count(o.left) };
  if (method === 'redo') return { rev: whole(o.rev), done: o.done !== false, left: count(o.left) };
  if (method === 'stop') return { rolledBack: o.rolledBack === true };
  if (method === 'need') return { inst: cut(o.inst, 80), redo: o.redo === true };
  return {};
}

interface Conn {
  send(text: string): boolean | void;
  close(code: number, reason: string): void;
}
interface Pending {
  id: string;
  app: string;
  method: Method;
  args: unknown;
  ok: (v: any) => void;
  no: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export function createBridge(d: { onEvent?: (app: string, type: string, data: unknown) => void; onView?: (v: any) => void; onPage?: (there: boolean) => void } = {}) {
  let conn: Conn | null = null;
  let page = '';
  let tab = '';
  const pending = new Map<string, Pending>();
  /** Calls given up whose step, if it was done after all, is taken back. */
  const late = new Map<string, string>();
  let waiters: (() => void)[] = [];

  /** `tab`: the browser's tab, the same after a reload. `take`: the person opened it, or pressed "Use it here". */
  function attach(c: Conn, id: string, o: { tab?: string; take?: boolean } = {}): boolean {
    if (page && page !== id && !o.take && !(o.tab && o.tab === tab)) {
      c.send('{"type":"moved"}');
      c.close(4409, 'open in another window');
      return false;
    }
    const other = conn && conn !== c ? conn : null;
    if (page && page !== id) failAll('desk_closed', 'The desk was loaded again, or opened in another window.');
    conn = c;
    page = id;
    tab = o.tab ?? '';
    if (other) {
      other.send('{"type":"moved"}');
      other.close(4409, 'open in another window');
    }
    for (const f of waiters.splice(0)) f();
    // The same page, connected again: what it was asked and may not have heard. It answers an id once.
    for (const p of pending.values()) c.send(JSON.stringify({ type: 'call', id: p.id, app: p.app, method: p.method, args: p.args, ms: TIME[p.method] }));
    d.onPage?.(true);
    return true;
  }
  function detach(c: Conn) {
    if (conn !== c) return;
    conn = null;
    d.onPage?.(false);
  }
  function failAll(code: string, message: string) {
    for (const p of [...pending.values()]) settle(p, () => p.no(new UniverseError(409, code, message)), true);
  }
  function settle(p: Pending, f: () => void, given = false) {
    clearTimeout(p.timer);
    pending.delete(p.id);
    if (given && p.method === 'do') {
      late.set(p.id, p.app);
      if (late.size > 50) late.delete(late.keys().next().value!);
    }
    f();
  }
  async function there() {
    if (conn) return;
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((r) => {
      waiters.push(r);
      timer = setTimeout(r, PAGE_WAIT.ms);
    });
    clearTimeout(timer);
    if (!conn) throw new UniverseError(409, 'desk_closed', 'The desk is not open.');
  }

  async function call(app: string, method: Method, args: any = {}): Promise<any> {
    if (JSON.stringify(args ?? null).length > SIZE.commands + 2000) throw new UniverseError(413, 'too_big', `Too much in one call: ${SIZE.commands} characters at most. Send it in parts.`);
    if (!conn) await there();
    const id = crypto.randomBytes(9).toString('base64url');
    return await new Promise((ok, no) => {
      const p: Pending = { id, app, method, args, ok, no, timer: setTimeout(() => settle(p, () => no(new UniverseError(504, 'timeout', `The app did not answer within ${Math.round(TIME[method] / 100) / 10} s. Nothing was kept.`)), true), TIME[method]) };
      pending.set(id, p);
      conn!.send(JSON.stringify({ type: 'call', id, app, method, args, ms: TIME[method] }));
    });
  }

  /** A message of the page that has the desk. */
  function message(c: Conn, t: string) {
    if (c !== conn) return;
    let m: any;
    try {
      m = JSON.parse(t);
    } catch {
      return;
    }
    if (m?.type === 'event' && typeof m.app === 'string' && typeof m.event === 'string') return d.onEvent?.(m.app, m.event, m.data);
    if (m?.type === 'view') return d.onView?.(m);
    if (m?.type !== 'answer' || typeof m.id !== 'string') return;
    const p = pending.get(m.id);
    if (!p) {
      const app = late.get(m.id);
      late.delete(m.id);
      const s = app && m.ok ? step(m.result?.stepId) : null;
      if (s) void call(app!, 'undo', s).catch(() => {});
      return;
    }
    if (m.ok) return settle(p, () => p.ok(fit(p.method, m.result, p.args)));
    settle(p, () => p.no(new UniverseError(400, typeof m.error?.code === 'string' ? m.error.code.slice(0, 40) : 'bad_command', cut(m.error?.message || 'It did not work.', 600))));
  }

  return {
    attach, detach, call, message, failAll,
    /** Stop: what this app still does counts as ended now; the page rolls it back. */
    drop(app: string, why = 'The person pressed Stop. End your turn.') {
      for (const p of [...pending.values()]) if (p.app === app && p.method !== 'stop') settle(p, () => p.no(new UniverseError(409, 'stopped', why)), true);
    },
    tell: (m: unknown) => void conn?.send(JSON.stringify(m)),
    get open() {
      return !!conn;
    },
    get page() {
      return page;
    },
  };
}
export type Bridge = ReturnType<typeof createBridge>;
