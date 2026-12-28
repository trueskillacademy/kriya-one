import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { clientChecks, conformance } from './conformance.mjs';
import { createFakeKriya } from './fake-kriya.mjs';
import { Kriya, KriyaError } from './kriya.mjs';

/** Build a minimal valid 16 kHz mono 16-bit PCM WAV buffer with a short tone. */
function makeWav(seconds = 0.25, freq = 440, rate = 16000) {
  const n = Math.floor(seconds * rate);
  const dataBytes = n * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const dv = new DataView(buf);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  dv.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  writeStr(36, 'data');
  dv.setUint32(40, dataBytes, true);
  for (let i = 0; i < n; i++) {
    const v = Math.sin((2 * Math.PI * freq * i) / rate) * 0.4;
    dv.setInt16(44 + i * 2, Math.round(v * 0x7fff), true);
  }
  return new Uint8Array(buf);
}

describe('Kriya SDK JS client against fake Kriya', () => {
  let fake;
  let validKey;

  before(async () => {
    fake = await createFakeKriya({
      port: 0,
      streamDeltas: true,
      listenTranscripts: ['Hello everyone, my name is Asha.', 'Welcome to the session.'],
    });
    validKey = fake.addKey({ id: 'testapp001', name: 'Test App', permissions: ['listen', 'speak', 'worker'] });
  });

  after(async () => {
    await fake.close();
  });

  it('fetches status, engines, and saves last engine choice with Bearer key', async () => {
    const client = new Kriya({ url: fake.url, key: validKey, reconnect: false });
    const st = await client.status();
    assert.equal(st.sdk, 1);
    assert.deepEqual(st.app, { id: 'testapp001', name: 'Test App' });
    assert.deepEqual(st.permissions, ['listen', 'speak', 'worker']);
    assert.deepEqual(st.speech, { listen: true, speak: true });

    const eng = await client.engines();
    assert.ok(Array.isArray(eng.engines));
    assert.ok(eng.engines.some((e) => e.ready));
    assert.ok(eng.engines.some((e) => !e.ready && typeof e.why === 'string'));
    assert.equal(eng.last, null);

    await client.saveLastEngine({ engine: 'local', model: 'gemma-local', effort: 'low', auto: true });
    const eng2 = await client.engines();
    assert.deepEqual(eng2.last, { engine: 'local', model: 'gemma-local', effort: 'low', auto: true });

    // Key is never leaked in serialization or object keys.
    assert.equal(JSON.stringify(client).includes(validKey), false);
    assert.equal(Object.values(client).join(' ').includes(validKey), false);
  });

  it('rejects missing/bad keys and never leaks the key in errors or URLs', async () => {
    const noKey = new Kriya({ url: fake.url, key: '', reconnect: false });
    await assert.rejects(
      () => noKey.status(),
      (err) => err instanceof KriyaError && err.code === 'no_key',
    );

    const badSecret = 'ksk_bad1000000_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const bad = new Kriya({ url: fake.url, key: badSecret, reconnect: false });
    await assert.rejects(
      () => bad.status(),
      (err) => err instanceof KriyaError && err.code === 'bad_key' && !err.message.includes(badSecret),
    );

    // Ensure no recorded HTTP request URL on the fake server ever contained a key.
    for (const reqUrl of fake.seenUrls) {
      assert.equal(reqUrl.includes('ksk_'), false, `key leaked in URL: ${reqUrl}`);
    }
  });

  it('sends WAV to listen and audio bytes from speak with language honoured', async () => {
    const client = new Kriya({ url: fake.url, key: validKey, reconnect: false });
    const wav = makeWav(0.3);
    const heard = await client.listen(wav, { lang: 'en' });
    assert.equal(heard.lang, 'en');
    assert.equal(heard.text, 'Hello everyone, my name is Asha.');
    assert.equal(typeof heard.ms, 'number');

    const spoken = await client.speak('नमस्ते दुनिया', { lang: 'hi', voice: 'default' });
    assert.ok(spoken.audio instanceof ArrayBuffer);
    assert.ok(spoken.audio.byteLength > 44);
    assert.match(spoken.contentType, /^audio\//);
    assert.equal(fake.lastSpeakRequest.lang, 'hi');
    assert.equal(fake.lastSpeakRequest.text, 'नमस्ते दुनिया');
  });

  it('connects over WS, starts worker, streams deltas, preserves queued order, and stops worker', async () => {
    const client = new Kriya({ url: fake.url, key: validKey, reconnect: false });
    const states = [];
    client.on('worker.state', (s) => states.push(s.state));

    const welcome = await client.connect();
    assert.equal(welcome.sdk, 1);
    assert.equal(welcome.app.id, 'testapp001');

    await client.worker.start({
      engine: 'local',
      model: 'gemma-local',
      effort: 'low',
      instructions: 'Translate English to Hindi only.',
    });
    assert.equal(client.worker.state, 'ready');
    assert.ok(states.includes('starting'));
    assert.ok(states.includes('ready'));

    const deltas = [];
    const p1 = client.worker.send('Hello everyone, my name is Asha.', {
      onDelta: (d) => deltas.push(d),
    });
    const p2 = client.worker.send('Welcome to the session.');
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.ok(r1.text.length > 0);
    assert.ok(r2.text.length > 0);
    assert.ok(deltas.length > 0, 'should receive streaming deltas when fake streams');
    assert.notEqual(r1.id, r2.id);

    await client.worker.stop();
    assert.equal(client.worker.state, 'off');
    client.close();
  });

  it('declares tools, handles tool calls, validates tool names, and enforces confirm: true', async () => {
    const client = new Kriya({
      url: fake.url,
      key: validKey,
      reconnect: false,
      onConfirm: async ({ name }) => name === 'clear_captions',
    });

    assert.throws(() => {
      client.registerTool({
        name: 'Bad-Name!',
        description: 'Invalid',
        inputSchema: { type: 'object' },
        handler: async () => ({}),
      });
    }, /tool name/i);

    const savedCalls = [];
    let cleared = 0;
    client.registerTool({
      name: 'save_notes',
      description: 'Save the current transcript as a notes file',
      inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
      handler: async (args) => {
        savedCalls.push(args);
        return { saved: true, filename: 'notes-1.md' };
      },
    });
    client.registerTool({
      name: 'clear_captions',
      description: 'Clear captions',
      inputSchema: { type: 'object', properties: {} },
      confirm: true,
      handler: async () => {
        cleared += 1;
        return { cleared: true };
      },
    });
    client.registerTool({
      name: 'delete_all',
      description: 'Declined action',
      inputSchema: { type: 'object', properties: {} },
      confirm: true,
      handler: async () => {
        throw new Error('must never run when declined');
      },
    });

    await client.connect();
    await client.worker.start({
      engine: 'local',
      model: 'gemma-local',
      effort: 'low',
      instructions: 'Translate English to Hindi.',
    });

    const saveRes = await client.worker.send('save as notes');
    assert.equal(savedCalls.length, 1);
    assert.ok(saveRes.text.length > 0);

    const clearRes = await client.worker.send('clear captions');
    assert.equal(cleared, 1);
    assert.ok(clearRes.text.length > 0);

    // Direct tool call test for confirm refusal
    const refused = await fake.triggerToolCall('testapp001', 'delete_all', {});
    assert.equal(refused.ok, false);
    assert.match(refused.text, /confirm|declined/i);

    client.close();
  });

  it('reconnects automatically after unexpected drop, re-declares tools, and keeps worker context', async () => {
    const client = new Kriya({
      url: fake.url,
      key: validKey,
      reconnect: true,
      reconnectBaseMs: 40,
      reconnectMaxMs: 120,
    });
    client.registerTool({
      name: 'save_notes',
      description: 'Save notes',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => ({ saved: true }),
    });

    await client.connect();
    await client.worker.start({
      engine: 'local',
      model: 'gemma-local',
      effort: 'low',
      instructions: 'Translate English to Hindi.',
    });

    const reconnected = new Promise((resolve) => client.once('reconnected', resolve));
    fake.dropSockets('testapp001');
    // Fake marks worker sleeping on disconnect
    await reconnected;

    // Tools were re-declared automatically on reconnect
    assert.ok(fake.getDeclaredTools('testapp001').some((t) => t.name === 'save_notes'));
    // Worker wakes and still responds
    const reply = await client.worker.send('Thank you.');
    assert.ok(reply.text.length > 0);

    client.close();
  });

  it('stops reconnecting when a key is revoked', async () => {
    const tempKey = fake.addKey({ id: 'tempapp001', name: 'Temp App', permissions: ['listen', 'worker'] });
    const client = new Kriya({
      url: fake.url,
      key: tempKey,
      reconnect: true,
      reconnectBaseMs: 30,
      reconnectMaxMs: 60,
    });
    const errors = [];
    const closes = [];
    client.on('error', (e) => errors.push(e));
    client.on('close', (c) => closes.push(c));

    await client.connect();
    fake.revokeKey('tempapp001');

    await new Promise((r) => setTimeout(r, 180));
    assert.ok(errors.some((e) => e.code === 'bad_key'));
    assert.equal(closes.at(-1)?.willReconnect, false);
    client.close();
  });

  it('enforces permissions on listen/speak/worker', async () => {
    const listenOnlyKey = fake.addKey({ id: 'listenonly', name: 'Listen Only', permissions: ['listen'] });
    const client = new Kriya({ url: fake.url, key: listenOnlyKey, reconnect: false });

    const st = await client.status();
    assert.deepEqual(st.permissions, ['listen']);
    assert.deepEqual(st.speech, { listen: true, speak: false });

    await assert.rejects(
      () => client.speak('hello', { lang: 'en' }),
      (e) => e instanceof KriyaError && e.code === 'not_allowed',
    );
  });

  it('rejects invalid WAV, enforces max 32 tools, and exposes startSource', async () => {
    const client = new Kriya({ url: fake.url, key: validKey, reconnect: false });

    await assert.rejects(
      () => client.listen(new Uint8Array([1, 2, 3, 4]), { lang: 'en' }),
      (e) => e instanceof KriyaError && e.code === 'bad_request',
    );

    const tooMany = Array.from({ length: 33 }, (_, i) => ({
      name: `tool_${i}`,
      description: 'demo',
      inputSchema: { type: 'object' },
      handler: async () => ({}),
    }));
    assert.throws(() => client.declareTools(tooMany), /32/);

    const src = client.startSource({ instructions: 'Translate only.' });
    const eng = await src.engines();
    assert.ok(eng.engines.length >= 2);
    await src.save({ engine: 'local', model: 'gemma-local', effort: 'low', auto: true });
    await src.start({ engine: 'local', model: 'gemma-local', effort: 'low', auto: true });
    assert.equal(client.worker.state, 'ready');
    client.close();
  });
});

describe('a thinking model that streams', () => {
  it('its thoughts are in no piece, no event and no answer', async () => {
    const fake = await createFakeKriya({ streamDeltas: true, answer: async () => '<think>Which word is right here?</think>\n\nनमस्ते दोस्तों' });
    const client = new Kriya({ url: fake.url, key: fake.addKey({ name: 'T', permissions: ['worker'] }) });
    await client.worker.start({ engine: 'local', model: 'gemma-local', effort: 'low' });
    const pieces = [];
    const heard = [];
    client.on('worker.text', (m) => heard.push(m.delta));
    const r = await client.worker.send('Hello', { onDelta: (d) => pieces.push(d) });
    assert.equal(r.text, 'नमस्ते दोस्तों');
    assert.equal(pieces.join('').trim(), 'नमस्ते दोस्तों');
    assert.deepEqual(heard, pieces);
    client.close();
    await fake.close();
  });
});

// The fake against the same list the real server passes (test/sdkclient.test.ts).
describe('the fake Kriya is like the real one', { concurrency: 12 }, () => {
  let fake;
  const apps = { graceMs: 1200, toolMs: 1200 };
  before(async () => {
    fake = await createFakeKriya({
      ...apps,
      toolTimeoutMs: apps.toolMs,
      listenDelayMs: () => 200,
      answer: async (text, { call }) => {
        const [cmd, rest] = [text.split(' ')[0], text.slice(text.indexOf(' ') + 1)];
        if (cmd === 'slow') return await new Promise((r) => setTimeout(r, Number(rest))), 'slow is done';
        if (cmd !== 'call') return rest;
        const name = rest.split(' ')[0];
        const r = await call(name, JSON.parse(rest.slice(name.length)));
        return JSON.stringify({ error: !r.ok, text: r.text });
      },
    });
  });
  after(() => fake.close());
  const k = () => ({
    ...apps,
    url: fake.url,
    choice: { engine: 'local', model: 'gemma-local', effort: 'low' },
    other: { engine: 'local', model: 'qwen-local', effort: 'low' },
    makeKey: async (name, permissions) => {
      const key = fake.addKey({ name, permissions });
      return { key, id: key.split('_')[1] };
    },
    removeKey: async (id) => fake.revokeKey(id),
  });
  for (const [name, f] of Object.entries({ ...conformance(k), ...clientChecks(k) })) it(name, { timeout: 20_000 }, f);
});
