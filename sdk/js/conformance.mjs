// What an app may count on from Kriya SDK v1, said once and run against both the real server (test/sdkclient.test.ts)
// and fake-kriya.mjs (kriya.test.mjs), so the fake can't drift from the real thing. Raw HTTP and WebSocket, no client.
//
// `k`: {url, makeKey(name, permissions) → {id, key}, removeKey(id), choice, other: another model's choice, toolMs, graceMs}.
// Its worker does what the text says: "say X", "slow MS", "call TOOL JSON" (→ {error, text}); one listen takes 200 ms or more.

import assert from 'node:assert/strict';
import { Kriya, KriyaError } from './kriya.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function wav(seconds = 0.3, rate = 16000) {
  const n = Math.floor(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0), b.writeUInt32LE(36 + n * 2, 4), b.write('WAVEfmt ', 8), b.writeUInt32LE(16, 16), b.writeUInt16LE(1, 20), b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24), b.writeUInt32LE(rate * 2, 28), b.writeUInt16LE(2, 32), b.writeUInt16LE(16, 34), b.write('data', 36), b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 6) * 9000), 44 + i * 2);
  return b;
}

class Line {
  got = [];
  closed = null;
  constructor(url) {
    this.ws = new WebSocket(`${url.replace('http', 'ws')}/api/sdk/v1/connect`);
    this.ws.onmessage = (e) => this.got.push(JSON.parse(String(e.data)));
    this.ws.onclose = (e) => (this.closed = e.code);
    this.opened = new Promise((ok, no) => ((this.ws.onopen = ok), (this.ws.onerror = no)));
  }
  static async open(url, key, version = 1) {
    const c = new Line(url);
    await c.opened;
    c.send({ type: 'hello', key, version });
    await c.next((m) => m.type === 'welcome' || m.type === 'error');
    return c;
  }
  send(m) {
    this.ws.send(typeof m === 'string' ? m : JSON.stringify(m));
  }
  /** The first message like this one; it and all before it are done with. */
  async next(f, ms = 30_000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) {
      const i = this.got.findIndex(f);
      if (i >= 0) return this.got.splice(0, i + 1).at(-1);
    }
    assert.fail(`never came: ${f}; got ${JSON.stringify(this.got).slice(-800)}`);
  }
  error = () => this.next((m) => m.type === 'error');
  state = (s) => this.next((m) => m.type === 'worker.state' && m.state === s);
  answer = (id) => this.next((m) => m.id === id && /^worker\.(done|failed)$/.test(m.type));
  async code() {
    for (let i = 0; i < 1000 && this.closed === null; i++) await sleep(10);
    return this.closed;
  }
}

const TOOLS = [
  { name: 'add_note', description: 'Adds a note.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
  { name: 'erase', description: 'Erases all.', confirm: true },
];

export function conformance(get) {
  const http = async (key, path, init = {}) => {
    const r = await fetch(`${get().url}/api/sdk/v1/${path}`, { ...init, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...init.headers } });
    const type = r.headers.get('content-type') ?? '';
    return { status: r.status, type, code: undefined, ...(type.includes('json') ? await r.json().then((b) => ({ body: b, code: b.error?.code, message: b.error?.message })) : { bytes: (await r.arrayBuffer()).byteLength }) };
  };
  const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const listen = (key, body, q = '?lang=en') => http(key, `listen${q}`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body });
  const refused = (r, status, code) => {
    assert.deepEqual([r.status, r.code], [status, code], r.message);
    assert.ok(r.message.length > 8 && !/ksk_|undefined/.test(r.message), r.message);
  };
  const ready = async (name) => {
    const app = await get().makeKey(name, ['listen', 'worker']);
    const c = await Line.open(get().url, app.key);
    c.send({ type: 'tools.declare', tools: TOOLS });
    c.send({ type: 'worker.start', ...get().choice, instructions: 'Do what the text says.' });
    await c.state('ready');
    return { c, ...app };
  };

  return {
    'HTTP: keys, permissions and unknown addresses': async () => {
      const { key } = await get().makeKey('Ears', ['listen']);
      refused(await http('', 'status'), 401, 'no_key');
      refused(await http('', `status?key=${key}`), 401, 'no_key');
      refused(await http('ksk_short', 'status'), 401, 'bad_key');
      refused(await http(`ksk_aaaaaaaaaa_${'A'.repeat(43)}`, 'status'), 401, 'bad_key');
      refused(await http(key, 'nothing'), 400, 'bad_request');
      refused(await http(key, 'connect'), 400, 'bad_request');
      refused(await http(key, 'speak', json('POST', { text: 'hi' })), 403, 'not_allowed');
      refused(await http(key, 'engines'), 403, 'not_allowed');
      refused(await http(key, 'engines/last', json('PUT', get().choice)), 403, 'not_allowed');
      refused(await listen((await get().makeKey('Mute', ['worker'])).key, wav()), 403, 'not_allowed');
      const { body } = await http(key, 'status');
      assert.deepEqual([body.sdk, body.app.name, body.permissions, body.speech], [1, 'Ears', ['listen'], { listen: true, speak: false }]);
    },
    'listen: what is taken, what is refused, and four at once': async () => {
      const { key } = await get().makeKey('Listener', ['listen']);
      const ok = await listen(key, wav());
      assert.equal(ok.status, 200, ok.message);
      assert.deepEqual([typeof ok.body.text, ok.body.lang, typeof ok.body.ms], ['string', 'en', 'number']);
      refused(await listen(key, Buffer.from('no wav at all, only some text')), 400, 'bad_request');
      refused(await listen(key, Buffer.alloc(0)), 400, 'bad_request');
      refused(await listen(key, wav(), '?lang=not%20one'), 400, 'bad_request');
      refused(await listen(key, wav(62)), 413, 'too_large');
      const l = await Promise.all(Array.from({ length: 6 }, () => listen(key, wav())));
      assert.deepEqual(l.map((r) => r.code ?? 'ok').sort(), ['busy', 'busy', 'ok', 'ok', 'ok', 'ok']);
    },
    'speak: a WAV, or why not': async () => {
      const { key } = await get().makeKey('Speaker', ['speak']);
      const r = await http(key, 'speak', json('POST', { text: 'Hello', lang: 'en' }));
      assert.deepEqual([r.status, r.type.split(';')[0], r.bytes > 44], [200, 'audio/wav', true], r.message);
      refused(await http(key, 'speak', json('POST', { text: ' ' })), 400, 'bad_request');
      refused(await http(key, 'speak', { method: 'POST', body: '{' }), 400, 'bad_request');
      refused(await http(key, 'speak', json('POST', { text: 'x'.repeat(1201) })), 413, 'too_large');
    },
    'engines: the list, and the last choice checked against it': async () => {
      const { key } = await get().makeKey('Chooser', ['worker']);
      const { choice } = get();
      const { body } = await http(key, 'engines');
      assert.equal(body.last, null);
      for (const e of body.engines) assert.ok(e.id && e.label && typeof e.ready === 'boolean' && Array.isArray(e.efforts) && e.models.every((m) => typeof m.id === 'string' && m.label) && (e.ready || e.why), JSON.stringify(e));
      assert.ok(body.engines.some((e) => !e.ready));
      refused(await http(key, 'engines/last', json('PUT', { ...choice, engine: 'nobody' })), 400, 'bad_request');
      refused(await http(key, 'engines/last', json('PUT', { ...choice, model: 'nothing' })), 400, 'bad_request');
      refused(await http(key, 'engines/last', json('PUT', { ...choice, effort: 'huge' })), 400, 'bad_request');
      refused(await http(key, 'engines/last', json('PUT', { engine: body.engines.find((e) => !e.ready).id, model: '', effort: '' })), 503, 'not_ready');
      assert.equal((await http(key, 'engines/last', json('PUT', choice))).status, 200);
      assert.deepEqual((await http(key, 'engines')).body.last, { ...choice, auto: false });
      await http(key, 'engines/last', json('PUT', { ...choice, auto: true }));
      assert.deepEqual((await http(key, 'engines')).body.last, { ...choice, auto: true });
    },
    'the connection: who is let in, and the close codes': async () => {
      const { url } = get();
      const silent = new Line(url);
      const rude = new Line(url);
      await Promise.all([silent.opened, rude.opened]);
      rude.send({ type: 'worker.stop' });
      assert.deepEqual([(await rude.error()).code, await rude.code()], ['no_key', 4401]);
      const wrong = await Line.open(url, `ksk_aaaaaaaaaa_${'A'.repeat(43)}`);
      assert.equal(await wrong.code(), 4401);
      const { key, id } = await get().makeKey('Door', ['listen', 'worker']);
      const newer = await Line.open(url, key, 2);
      assert.equal(await newer.code(), 4401);
      const a = new Line(url);
      await a.opened;
      a.send({ type: 'hello', key, version: 1 });
      assert.deepEqual(await a.next((m) => m.type === 'welcome'), { type: 'welcome', app: { id, name: 'Door' }, permissions: ['listen', 'worker'], sdk: 1 });
      assert.deepEqual(await a.next(() => true), { type: 'worker.state', state: 'off' });
      const b = await Line.open(url, key); // one connection per app: the newer one stays
      assert.deepEqual([(await a.error()).code, await a.code()], ['busy', 4409]);
      for (const [m, code] of [['{', 'bad_request'], [{ type: 'hello', key }, 'bad_request'], [{ type: 'dance' }, 'bad_request']]) b.send(m), assert.equal((await b.error()).code, code);
      for (let i = 0; i < 20; i++) b.send({ type: 'dance' });
      assert.equal(await b.code(), 4400);
      assert.deepEqual([(await silent.next((m) => m.type === 'error', 8000)).code, await silent.code()], ['no_key', 4401]);
    },
    'a key without the worker: connected, told no, and no worker state': async () => {
      const c = await Line.open(get().url, (await get().makeKey('Only ears', ['listen'])).key);
      for (const m of [{ type: 'tools.declare', tools: [] }, { type: 'worker.start', ...get().choice }, { type: 'worker.send', id: 'a', text: 'say x' }]) c.send(m), assert.equal((await c.error()).code, 'not_allowed');
      assert.deepEqual([c.closed, c.got], [null, []]);
      c.ws.close();
    },
    'tools: what may be declared': async () => {
      const c = await Line.open(get().url, (await get().makeKey('Tools', ['worker'])).key);
      const t = TOOLS[0];
      for (const [tools, code] of [['x', 'bad_request'], [[{ ...t, name: 'Bad-Name' }], 'bad_request'], [[t, t], 'bad_request'], [[{ name: 'a' }], 'bad_request'], [[{ ...t, inputSchema: { type: 'string' } }], 'bad_request'], [[{ ...t, confirm: 'yes' }], 'bad_request'], [Array.from({ length: 33 }, (_, i) => ({ ...t, name: `t${i}` })), 'too_large']]) {
        c.send({ type: 'tools.declare', tools });
        assert.equal((await c.error()).code, code, JSON.stringify(tools).slice(0, 90));
      }
      c.ws.close();
    },
    'the worker: start, order, twice the same, refusals, stop': async () => {
      const c = await Line.open(get().url, (await get().makeKey('Worker', ['worker'])).key);
      const { choice, other } = get();
      c.send({ type: 'worker.send', id: 'early', text: 'say x' });
      assert.equal((await c.answer('early')).type, 'worker.failed');
      c.send({ type: 'worker.start', ...choice, model: 'nothing', instructions: '' });
      assert.equal((await c.error()).code, 'bad_request');
      c.send({ type: 'worker.start', ...choice, instructions: 'x'.repeat(8001) });
      assert.equal((await c.error()).code, 'too_large');
      assert.deepEqual(c.got, [], 'a refused start changes no state');
      const start = (more = {}) => c.send({ type: 'worker.start', ...choice, instructions: 'Hi.', ...more });
      start();
      await c.state('starting');
      await c.state('ready');
      start();
      await c.state('ready'); // the same again: only told how it is
      c.send({ type: 'worker.send', id: '1', text: 'slow 400' });
      c.send({ type: 'worker.send', id: '2', text: 'say two' });
      c.send({ type: 'worker.send', id: '2', text: 'say two' });
      c.send({ type: 'worker.send', id: '3', text: 'say three' });
      await c.state('busy');
      start({ ...other });
      assert.equal((await c.error()).code, 'busy');
      const said = [];
      for (;;) {
        const m = await c.next(() => true);
        if (m.type === 'worker.state' && m.state === 'ready') break;
        if (m.type === 'worker.done') said.push([m.id, m.text]);
      }
      assert.deepEqual(said, [['1', 'slow is done'], ['2', 'two'], ['3', 'three']]);
      for (const [id, text] of [['empty', '  '], ['long', 'x'.repeat(16_001)]]) c.send({ type: 'worker.send', id, text }), assert.equal((await c.answer(id)).type, 'worker.failed');
      c.send({ type: 'worker.send', id: 'not an id', text: 'say x' });
      assert.equal((await c.error()).code, 'bad_request');
      start({ ...other });
      await c.state('starting');
      await c.state('ready');
      c.send({ type: 'worker.send', id: '4', text: 'slow 20000' });
      c.send({ type: 'worker.send', id: '5', text: 'say five' });
      await c.state('busy');
      c.send({ type: 'worker.stop' });
      assert.equal((await c.answer('4')).type, 'worker.failed');
      assert.equal((await c.answer('5')).type, 'worker.failed');
      await c.state('off');
      c.ws.close();
    },
    'tool calls: an answer, an error, no such tool, too late': async () => {
      const { c } = await ready('Caller');
      const call = async (id, text, result) => {
        c.send({ type: 'worker.send', id, text });
        if (result) {
          const m = await c.next((x) => x.type === 'tool.call');
          assert.ok(m.callId && m.name && typeof m.args === 'object');
          c.send({ type: 'tool.result', callId: m.callId, ...result });
        }
        return JSON.parse((await c.answer(id)).text);
      };
      assert.deepEqual(await call('1', 'call add_note {"text":"milk"}', { ok: true, result: { saved: 1 } }), { error: false, text: '{"saved":1}' });
      assert.deepEqual(await call('2', 'call add_note {}', { ok: true, result: null }), { error: false, text: '{"ok":true}' });
      assert.deepEqual(await call('3', 'call erase {}', { ok: false, error: 'The user said no.' }), { error: true, text: 'The user said no.' });
      assert.equal((await call('4', 'call other {}')).error, true);
      c.send({ type: 'worker.send', id: '5', text: 'call add_note {}' });
      const late = JSON.parse((await c.answer('5')).text);
      assert.ok(late.error && /did not answer within/.test(late.text), late.text);
      c.ws.close();
    },
    'the app drops out: a late answer, then sleep, then on in the same place': async () => {
      const { c, key } = await ready('Dropper');
      c.send({ type: 'worker.send', id: 'a', text: 'slow 500' });
      await c.state('busy');
      c.ws.close();
      await sleep(get().graceMs * 0.6);
      const d = await Line.open(get().url, key);
      assert.deepEqual([await d.next(() => true), await d.next(() => true)], [{ type: 'worker.state', state: 'ready' }, { type: 'worker.done', id: 'a', text: 'slow is done' }]);
      d.send({ type: 'worker.send', id: 'b', text: 'slow 20000' });
      await d.state('busy');
      d.ws.close();
      await sleep(get().graceMs + 700);
      const e = await Line.open(get().url, key);
      assert.deepEqual(await e.next(() => true), { type: 'worker.state', state: 'sleeping' });
      assert.deepEqual([(await e.answer('b')).type], ['worker.failed']);
      e.send({ type: 'tools.declare', tools: TOOLS });
      e.send({ type: 'worker.send', id: 'c', text: 'say awake' });
      assert.equal((await e.answer('c')).text, 'awake');
      e.ws.close();
    },
    'the key is removed: told, closed with 4401, and shut out': async () => {
      const { c, key, id } = await ready('Removed');
      c.send({ type: 'worker.send', id: 'a', text: 'slow 20000' });
      await c.state('busy');
      await get().removeKey(id);
      assert.deepEqual([(await c.error()).code, await c.code()], ['bad_key', 4401]);
      refused(await http(key, 'status'), 401, 'bad_key');
      assert.equal(await (await Line.open(get().url, key)).code(), 4401);
    },
  };
}

/** What the client (kriya.mjs) makes of it, against both servers too. */
export function clientChecks(get) {
  const make = async (name, permissions = ['listen', 'worker'], opts = {}) => {
    const app = await get().makeKey(name, permissions);
    const sockets = [];
    class Tapped extends WebSocket {
      constructor(u) {
        super(u);
        sockets.push(this);
      }
    }
    const open = () => new Kriya({ url: get().url, key: app.key, WebSocket: Tapped, reconnectBaseMs: 40, reconnectMaxMs: 200, ...opts });
    return { ...app, open, sockets, drop: () => sockets.at(-1).close() };
  };
  const once = (c, event, f = () => true) => new Promise((ok) => {
    const off = c.on(event, (p) => f(p) && (off(), ok(p)));
  });
  const code = (c) => (e) => e instanceof KriyaError && e.code === c && !e.message.includes('ksk_');

  return {
    'client: the key is removed: it stops, and says why': async () => {
      const a = await make('Client removed');
      const c = a.open();
      await c.worker.start({ ...get().choice, instructions: '' });
      const waits = assert.rejects(c.worker.send('slow 20000'), code('bad_key'));
      await once(c, 'worker.state', (s) => s.state === 'busy');
      const closed = once(c, 'close');
      await get().removeKey(a.id);
      const { code: n, willReconnect } = await closed;
      assert.deepEqual([n, willReconnect, c.worker.state], [4401, false, 'off']);
      await waits;
      await assert.rejects(c.worker.send('say x'), code('bad_key'));
      await sleep(400);
      assert.equal(a.sockets.length, 1, 'it did not knock again');
    },
    'client: opened a second time: the first gives way and stays away': async () => {
      const a = await make('Client twice');
      const one = a.open();
      const two = a.open();
      await one.connect();
      const closed = once(one, 'close');
      await two.connect();
      assert.deepEqual(await closed.then((c) => [c.code, c.willReconnect]), [4409, false]);
      await assert.rejects(one.worker.send('say x'), code('replaced'));
      await sleep(400);
      assert.deepEqual([a.sockets.length, two.connected], [2, true]);
      two.close();
    },
    'client: a break in the line: the answer still comes, once': async () => {
      const a = await make('Client break');
      const c = a.open();
      await c.worker.start({ ...get().choice, instructions: '' });
      const answers = Promise.all([c.worker.send('slow 500'), c.worker.send('say two')]);
      await once(c, 'worker.state', (s) => s.state === 'busy');
      a.drop();
      assert.deepEqual((await answers).map((r) => r.text), ['slow is done', 'two']);
      assert.equal(a.sockets.length, 2);
      c.close();
    },
    'client: start again on another model, over a worker that still runs': async () => {
      const a = await make('Client again');
      const c = a.open();
      await c.worker.start({ ...get().choice, instructions: '' });
      c.close();
      const d = a.open();
      const seen = [];
      d.on('worker.state', (s) => seen.push(s.state));
      await d.worker.start({ ...get().other, instructions: '' });
      assert.deepEqual(seen, ['ready', 'starting', 'ready'], 'the old "ready" is not taken for the new one');
      await assert.rejects(d.worker.start({ ...get().choice, model: 'nothing', instructions: '' }), code('bad_request'));
      d.close();
    },
    'client: refusals come back to the caller, none is left waiting': async () => {
      const ears = (await make('Client ears', ['listen'])).open();
      await assert.rejects(ears.worker.send('say x'), code('not_allowed'));
      await assert.rejects(ears.worker.start({ ...get().choice, instructions: '' }), code('not_allowed'));
      ears.close();
      const c = (await make('Client ids')).open();
      await assert.rejects(c.worker.send('say x', { id: 'not an id' }), code('bad_request'));
      await assert.rejects(c.worker.send('say x'), code('worker_failed'));
      c.close();
    },
    'client: a tool that ends after the line broke harms nothing': async () => {
      const a = await make('Client tool');
      const c = a.open();
      let ran = 0;
      c.registerTool({ name: 'add_note', description: 'Adds a note.' }, async () => (ran++, a.drop(), await sleep(60), 'late'));
      await c.worker.start({ ...get().choice, instructions: '' });
      const r = JSON.parse((await c.worker.send('call add_note {}')).text);
      assert.deepEqual([r.error, ran], [true, 1]);
      assert.match((await c.worker.send('say still here')).text, /still here/);
      c.close();
    },
  };
}
