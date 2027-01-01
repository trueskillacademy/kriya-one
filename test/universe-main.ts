import os from 'node:os';
import type { InboxItem } from '../server/store.ts';

// A stand-in for the main Kriya's session and its loop (server/master.ts), for the OS view's tests: it takes the real
// inbox one turn at a time, tells the real turnEvents, and posts the reply in the real chat. No engine, no model.

export interface MainTurn {
  prompt: string;
  items: InboxItem[];
  /** What was handed over while it ran. */
  steered: string[];
  over: boolean;
  end: (text: string, r?: { ok?: boolean; sent?: boolean; reason?: string }) => void;
}
export type Verb = (name: string, args?: object) => Promise<any>;
export type MainScript = (t: MainTurn, verb: Verb) => Promise<string>;

export async function fakeMain(o: { script?: MainScript | null; steers?: boolean } = {}) {
  // The server's modules read their data folder when they load: only after the test has named a temporary one.
  if (!process.env.UPA_HOME?.startsWith(os.tmpdir())) throw new Error('Set UPA_HOME to a temporary folder first.');
  const { drain, formatInbox, inboxEvents, requeue, turnEvents } = await import('../server/inbox.ts');
  const sendnow = await import('../server/sendnow.ts');
  const { store } = await import('../server/store.ts');
  const { callVerb } = await import('../server/verbs.ts');
  const verb: Verb = (n, a = {}) => callVerb(n, a, { session: 'master', role: 'master', workerId: null }, 'mcp') as Promise<any>;
  const m = {
    turns: [] as MainTurn[], script: o.script ?? null, steers: o.steers !== false, conv: 'c1', interrupts: 0, auto: true, now: null as MainTurn | null, verb,
    /** Takes what is in the inbox, as master.ts does between turns. */
    pump() {
      if (m.now || !m.auto || !store.state.inbox.length) return;
      const items = drain();
      const t: MainTurn = {
        prompt: formatInbox(items), items, steered: [], over: false,
        end(text, r = {}) {
          if (t.over) return;
          t.over = true;
          m.now = null;
          sendnow.closeTurn();
          const e = { items, sent: true, ok: true, text, reason: 'done', ...r };
          if (e.ok && text) store.postChat('assistant', text.replace(/^\s*SAY:.*\n?/, '').trim() || text.replace(/^\s*SAY:\s*/, ''), /^\s*SAY:/.test(text) ? { say: text.match(/SAY:\s*(.*)/)![1] } : {});
          else if (e.reason === 'cancelled') store.postChat('event', 'Interrupted.');
          turnEvents.emit('end', e);
          if (!e.sent) return requeue(items);
          setImmediate(m.pump);
        },
      };
      m.now = t;
      m.turns.push(t);
      turnEvents.emit('start', items);
      if (m.steers) sendnow.openTurn({ items, takes: () => m.now === t, hand: (text) => void t.steered.push(text) });
      const s = m.script;
      if (s) {
        // A turn that was ended makes no more calls: its program is gone.
        const v: Verb = (n, a) => (t.over ? new Promise(() => {}) : verb(n, a));
        void s(t, v).then((x) => t.end(x), (e) => t.end('', { ok: false, reason: 'error' }));
      }
    },
    main: {
      conversation: () => m.conv,
      busy: () => !!m.now,
      steer: async (text: string) => (m.steers && m.now ? (m.now.steered.push(text), true) : false),
      interrupt: async () => {
        m.interrupts++;
        m.now?.end('', { ok: false, reason: 'cancelled' });
      },
    },
    reset() {
      const t = m.now;
      m.now = null;
      if (t) t.over = true;
      sendnow.closeTurn();
      Object.assign(m, { turns: [], script: null, steers: true, conv: `c${Math.random()}`, interrupts: 0, auto: true });
    },
  };
  // At once, inside enqueue, as master.ts does when it is idle.
  inboxEvents.on('item', (i: InboxItem) => {
    m.pump();
    sendnow.arrived(i);
  });
  return m;
}
