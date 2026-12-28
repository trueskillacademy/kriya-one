// Dev only: a fake Companion server for building the window (web/companion/) without an engine. It plays the states of
// server/companion.ts over the same routes and socket, with no sign-in. Not part of any package; never run it on a
// port others can reach (it listens on 127.0.0.1).
//   node test/companion-fake.mjs [port]     COMPANION_WEB=<a web folder> serves that one instead of this worktree's
//   POST or GET /fake/<name> jumps to a state (names: GET /fake)
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as ws from '../server/linkws.ts';

const WEB = path.resolve(process.env.COMPANION_WEB || path.join(import.meta.dirname, '..', 'web'));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const MODELS = [
  { id: 'claude/sonnet', label: 'Sonnet', engine: 'claude', engineLabel: 'Claude Code', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { id: 'claude/opus', label: 'Opus', engine: 'claude', engineLabel: 'Claude Code', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { id: 'local/qwen', label: 'Qwen', engine: 'local', engineLabel: 'Local model', efforts: ['low', 'medium', 'high'] },
];
const SPOKEN_YES = /^(kriya )?(approve|yes approve|yes send it)( please)?$/i;

export function fake({ stepMs = 1200 } = {}) {
  const boot = crypto.randomBytes(4).toString('hex');
  const conns = new Set();
  const seen = new Set();
  let timers = [];
  let last = { model: 'claude/sonnet', label: 'Sonnet', effort: 'medium', available: true };
  let desktop = { ready: true };
  let n = 0;
  const id = (p) => `${p}${++n}`;
  const blank = () => ({ boot, rev: 0, phase: 'notready', sessionId: null, model: null, modelLabel: null, effort: null, steps: [], lastRequest: null, waiting: [], result: null, ask: null, error: null, pausedBy: null, fresh: false });
  let st = blank();
  const push = (p = {}) => {
    st = { ...st, ...p, rev: st.rev + 1 };
    for (const c of conns) c.send(JSON.stringify({ type: 'state', ...st }));
    return st;
  };
  const clear = () => (timers.forEach(clearTimeout), (timers = []));
  const later = (k, f) => timers.push(setTimeout(f, k * stepMs));
  const on = () => ({ sessionId: st.sessionId ?? id('w'), model: st.model ?? 'claude/sonnet', modelLabel: st.modelLabel ?? 'Sonnet', effort: st.effort ?? 'medium' });
  const step = (text, state = 'running') => ({ id: id('t'), text, state });
  const ASKS = {
    send: { question: 'Send the mail to Asha?', detail: 'Subject: Budget. One file: Budget.xlsx', action: 'mail.send', target: 'Mail', recipients: ['asha@example.com'], voiceAllowed: true },
    delete: { question: 'Delete Old budget.xlsx?', detail: 'It is 24 KB, last changed in March.', action: 'files.delete', target: 'Old budget.xlsx', recipients: [], voiceAllowed: false },
    pay: { question: 'Pay 1,200 to City Power?', detail: 'From the account ending in 42.', action: 'desktop.pay', target: 'Bank', recipients: ['City Power'], voiceAllowed: false },
  };
  const ask = (k) => ({ id: id('a'), warnings: [], ...ASKS[k] });

  function run(req) {
    clear();
    push({ phase: 'working', lastRequest: req, result: null, error: null, ask: null, pausedBy: null, steps: [step('Reading Budget.xlsx'), step('Looking up last month’s bills')] });
    const t = req.text.toLowerCase();
    if (/chat/.test(t)) return later(1, () => finish({ steps: [], result: null }));
    later(1, () => push({ steps: st.steps.map((s) => ({ ...s, state: 'done' })).concat(step('Changing Budget.xlsx')) }));
    if (/fail/.test(t)) return later(2, () => push({ phase: 'error', error: 'Budget.xlsx is open in another program and can’t be changed.', steps: st.steps.map((s) => (s.state === 'running' ? { ...s, state: 'failed' } : s)) }));
    const kind = ['send', 'delete', 'pay'].find((k) => t.includes(k));
    if (kind) return later(2, () => push({ phase: 'asking', ask: ask(kind), steps: st.steps.map((s) => ({ ...s, state: 'done' })) }));
    later(3, () => push({ steps: st.steps.map((s) => ({ ...s, state: 'done' })).concat(step('Opening Budget.xlsx')) }));
    later(4, () => finish());
  }
  function finish(p = {}) {
    push({ phase: 'idle', steps: st.steps.map((s) => ({ ...s, state: 'done' })), result: { text: 'Done. Rent is in the sheet, and the total is 2,450.', file: 'Budget.xlsx', at: new Date().toISOString() }, ...p });
    const next = st.waiting.find((w) => !w.held);
    if (next) {
      push({ waiting: st.waiting.filter((w) => w !== next) });
      run({ id: next.id, text: next.text, via: 'typed', at: new Date().toISOString() });
    }
  }
  function halt(phase, pausedBy = null) {
    const busy = ['working', 'asking'].includes(st.phase);
    clear();
    const left = st.waiting.map((w) => ({ ...w, held: true }));
    if (busy && st.lastRequest) left.unshift({ id: st.lastRequest.id, text: st.lastRequest.text, kind: 'unfinished', held: true });
    if (busy || (left.length && pausedBy)) push({ phase, pausedBy, waiting: left, ask: null, steps: st.steps.map((s) => (s.state === 'running' ? { ...s, state: 'failed' } : s)) });
    return busy;
  }
  const setup = (state, o = {}) => ({ ready: state === 'ready', state, why: null, percent: null, platform: 'darwin', permission: { entry: 'node', path: '/Applications/Kriya One.app/Contents/Resources/node/bin/node' }, ...o });
  let after = 'permission';
  const JUMPS = {
    notready: () => push({ ...blank(), rev: st.rev }),
    'first-time': () => ((last = null), JUMPS.notready()),
    'model-gone': () => ((last = { model: 'claude/old', label: 'An older model', effort: 'high', available: false, why: 'This model is no longer offered. Choose another one.' }), JUMPS.notready()),
    'no-desktop': () => ((desktop = setup('new')), JUMPS.notready()),
    'desktop-off': () => ((desktop = setup('off')), JUMPS.notready()),
    'no-permission': () => ((desktop = setup('permission')), JUMPS.notready()),
    // The next click on "Set it up" fails; or it works, and the system must allow it, as on a Mac.
    'setup-fails': () => ((desktop = setup('new')), (after = 'failed'), JUMPS.notready()),
    idle: () => push({ ...on(), phase: 'idle', steps: [], result: null, ask: null, error: null, waiting: [], pausedBy: null }),
    working: () => push({ ...on(), phase: 'working', ask: null, error: null, result: null, lastRequest: req('Add the rent to my budget'), steps: [step('Reading Budget.xlsx', 'done'), step('Changing Budget.xlsx')] }),
    parallel: () => push({ ...on(), phase: 'working', ask: null, error: null, result: null, lastRequest: req('Compare the three offers'), steps: [step('Reading Offer A.pdf'), step('Reading Offer B.pdf'), step('Looking up the third company')] }),
    waiting: () => (JUMPS.working(), push({ waiting: [{ id: id('m'), text: 'Then mail it to Asha', kind: 'next', held: false }] })),
    'asking-send': () => push({ ...on(), phase: 'asking', ask: ask('send') }),
    'asking-delete': () => push({ ...on(), phase: 'asking', ask: ask('delete') }),
    'asking-pay': () => push({ ...on(), phase: 'asking', ask: ask('pay') }),
    'paused-restart': () => (JUMPS.working(), halt('paused', 'restart')),
    'paused-locked': () => (JUMPS.working(), halt('paused', 'locked')),
    stopped: () => (JUMPS.working(), halt('stopped')),
    result: () => push({ ...on(), phase: 'idle', ask: null, error: null, steps: [], result: { text: 'Done. Rent is in the sheet, and the total is 2,450.', file: 'Budget.xlsx', at: new Date().toISOString() } }),
    error: () => push({ ...on(), phase: 'error', ask: null, steps: [], result: null, error: 'Budget.xlsx is open in another program and can’t be changed.' }),
  };
  const req = (text, via = 'voice') => ({ id: id('m'), text, via, at: new Date().toISOString() });

  const no = (status, code, error) => Object.assign(new Error(error), { status, code });
  const CALLS = {
    auto: (b) => ((last &&= { ...last, auto: b.auto }), { ok: true }),
    start(b) {
      const m = MODELS.find((x) => x.id === b.model);
      if (!m) throw no(409, 'model_gone', 'This model is no longer offered. Choose another one.');
      const other = st.model && st.model.split('/')[0] !== m.engine;
      last = { model: m.id, label: m.label, effort: b.effort, available: true, ...(b.auto === false ? { auto: false } : {}) };
      push({ sessionId: st.sessionId ?? id('w'), model: m.id, modelLabel: m.label, effort: b.effort, fresh: !!other, ...(st.phase === 'notready' ? { phase: 'idle' } : {}) });
      return { sessionId: st.sessionId };
    },
    say(b) {
      const text = String(b.text ?? '').trim();
      if (!text || !/^[\w-]{1,64}$/.test(b.id ?? '')) throw no(400, 'bad_request', 'Give text and a message id.');
      if (!st.sessionId) throw no(409, 'not_started', 'Press Start first.');
      if (seen.has(b.id)) return { accepted: true, how: 'next', duplicate: true };
      seen.add(b.id);
      if (/^(kriya,? )?stop[.!]?$/i.test(text)) return halt('stopped'), { accepted: true, how: 'stopped' };
      if (/^(kriya,? )?carry on[.!]?$/i.test(text)) return CALLS['carry-on'](), { accepted: true, how: 'carried-on' };
      const r = { id: b.id, text, via: b.via, at: new Date().toISOString() };
      if (st.phase === 'working') return push({ waiting: [...st.waiting, { id: b.id, text, kind: 'next', held: false }] }), { accepted: true, how: 'next' };
      if (st.phase === 'stopped') push({ waiting: st.waiting.filter((w) => w.kind !== 'unfinished') });
      run(r);
      return { accepted: true, how: 'started' };
    },
    answer(b) {
      if (!st.ask || st.ask.id !== b.id) throw no(409, 'stale', 'That question is not the one showing any more.');
      if (b.yes && b.via !== 'click' && !st.ask.voiceAllowed) throw no(403, 'click_needed', 'This one needs a click.');
      if (b.yes && b.via !== 'click' && !SPOKEN_YES.test(String(b.said ?? '').replace(/[^a-z]+/gi, ' ').trim())) throw no(400, 'not_a_yes', 'Say “approve” or “yes, send it”, or click.');
      push({ ask: null, phase: 'working' });
      later(1, () => finish(b.yes ? {} : { result: { text: 'All right, I left it.', file: null, at: new Date().toISOString() } }));
      return { done: true };
    },
    stop: () => ({ stopped: halt('stopped') }),
    'carry-on'() {
      const [first, ...rest] = st.waiting;
      if (!first) return { carriedOn: false };
      push({ waiting: rest.map((w) => ({ ...w, held: false })) });
      run({ id: first.id, text: first.text, via: 'typed', at: new Date().toISOString() });
      return { carriedOn: true };
    },
    remove(b) {
      if (!st.waiting.some((w) => w.id === b.id)) throw no(404, 'not_found', 'That request is not waiting any more.');
      const waiting = st.waiting.filter((w) => w.id !== b.id);
      push({ waiting, ...(st.phase === 'paused' && !waiting.length ? { phase: 'idle', pausedBy: null } : {}) });
      return { removed: true };
    },
    pause: (b) => (halt('paused', b.reason), {}),
    close: (b) => (b.work === 'stop' && halt('paused', 'closed'), {}),
  };

  const json = (res, s, b) => res.writeHead(s, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(b));
  const file = (res, f) => (f.startsWith(WEB + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile() ? res.writeHead(200, { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(fs.readFileSync(f)) : json(res, 404, { error: 'not found' }));
  const server = http.createServer(async (q, res) => {
    const p = decodeURIComponent(new URL(q.url, 'http://local').pathname);
    let body = '';
    for await (const d of q) body += d;
    if (p === '/companion') return file(res, path.join(WEB, 'companion', 'index.html'));
    if (p.startsWith('/ui/')) return file(res, path.join(WEB, p.slice(4)));
    if (p === '/fake') return json(res, 200, { states: Object.keys(JUMPS) });
    if (p.startsWith('/fake/')) {
      const j = JUMPS[p.slice(6)];
      if (!j) return json(res, 404, { error: 'no such state', states: Object.keys(JUMPS) });
      clear();
      st = { ...st, waiting: [], pausedBy: null, lastRequest: null, steps: [], error: null, result: null, ask: null };
      j();
      return json(res, 200, { state: st });
    }
    if (p === '/api/one/desktop-beta') {
      if (q.method === 'POST') {
        desktop = setup('downloading', { percent: 40 });
        await new Promise((r) => setTimeout(r, 1200));
        desktop = setup(after, after === 'failed' ? { why: 'Kriya could not reach the internet.' } : {});
        after = 'permission';
      }
      return json(res, 200, { setup: desktop });
    }
    if (p === '/api/one/desktop-beta/check') return json(res, 200, { setup: (desktop = setup('ready')) });
    if (p === '/api/one/companion') return json(res, 200, { on: true });
    if (p === '/api/companion/options') return json(res, 200, { models: MODELS, checking: false, last, desktop, session: st.sessionId ? { id: st.sessionId, phase: st.phase } : null });
    const call = p.startsWith('/api/companion/') && Object.hasOwn(CALLS, p.slice(15)) ? CALLS[p.slice(15)] : null;
    if (!call || q.method !== 'POST') return json(res, 404, { error: 'not found', code: 'not_found' });
    try {
      const r = call(body ? JSON.parse(body) : {});
      json(res, 200, { ...r, state: st });
    } catch (e) {
      json(res, e.status ?? 400, { error: e.message, code: e.code ?? 'bad_request' });
    }
  });
  server.on('upgrade', (q, socket, head) => {
    if (new URL(q.url, 'http://local').pathname !== '/api/companion/ws') return ws.refuse(socket, 404, 'no WebSocket here');
    const c = ws.accept(q, socket, head, { maxText: 4096 });
    if (!c) return;
    conns.add(c);
    c.on('close', () => conns.delete(c));
    c.on('text', (t) => t.includes('"ping"') && c.send('{"type":"pong"}'));
    c.send(JSON.stringify({ type: 'state', ...st }));
  });
  server.on('close', clear);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2]) || 19730;
  fake().listen(port, '127.0.0.1', () => console.log(`fake Companion server: http://127.0.0.1:${port}/companion (web files: ${WEB}); states: /fake`));
}
