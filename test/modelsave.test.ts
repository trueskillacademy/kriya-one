import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { hub, kriya, ONBOARD_PASSWORD, plant, until } from './modelsave-rig.ts';

// NAT-MODELSAVE1: "Saved" was shown while the new model was still downloading, and voice stopped working meanwhile.
// A real server (native mode, the voice engine's mock, which answers with the model it ran) and a stand-in model host.

const setup = async (k: Awaited<ReturnType<typeof kriya>>) => {
  await k.start();
  await k.api('/api/one/setup/password', { password: ONBOARD_PASSWORD });
  await k.api('/api/one/setup/finish', {});
};
const native = (over: Record<string, unknown>) => ({ mode: 'native', native: { backend: 'onnx', asr: 'moonshine-tiny', tts: 'kitten-nano', language: 'en', ...over } });

describe('NAT-MODELSAVE1: voice on this computer', () => {
  let h: Awaited<ReturnType<typeof hub>>;
  let k: Awaited<ReturnType<typeof kriya>>;
  before(async () => {
    h = await hub();
    k = await kriya(h.url);
    plant(k.home, 'asr', 'moonshine-tiny');
    plant(k.home, 'tts', 'kitten-nano');
    await setup(k);
  });
  after(async () => {
    await k?.stop();
    h?.close();
  });

  test('a save during the download: the state is told, the old model answers, then the new one', async () => {
    h.mode = 'pause';
    const first = await k.api('/api/one/voice', native({}));
    assert.deepEqual(first.changes, [], 'both are here: plainly saved');
    const r = await k.api('/api/one/voice', native({ asr: 'whisper-base' }));
    const c = r.changes.find((x: any) => x.change.key === 'voice.asr');
    assert.equal(c?.state, 'downloading', 'the save says it is still downloading');
    assert.match(c.change.using, /Moonshine/i);
    const mid = await until('some megabytes', async () => ((await k.change('voice.asr'))?.bytesDone > 0 ? k.change('voice.asr') : null));
    assert.ok(mid.bytesTotal > mid.bytesDone, JSON.stringify(mid));
    const heard = await k.hear();
    assert.equal(heard.status, 200, JSON.stringify(heard.body));
    assert.match(heard.body.text!, /moonshine-tiny/);
    // Saving something else meanwhile changes nothing about it.
    await k.api('/api/one/voice', native({ asr: 'whisper-base', handsFree: true }));
    assert.match((await k.hear()).body.text!, /moonshine-tiny/);
    assert.equal((await k.change('voice.asr')).change.using, c.change.using);
    h.mode = 'go';
    await until('ready', async () => (await k.change('voice.asr'))?.state === 'done');
    assert.match((await k.hear()).body.text!, /whisper-base/);
  });

  test('a language that needs another model fetches that model, and a running engine uses it once it is there', async () => {
    await k.api('/api/one/voice', native({ asr: 'moonshine-tiny' }));
    assert.match((await k.hear()).body.text!, /moonshine-tiny/);
    fs.rmSync(path.join(k.home, '.one', 'voice-models', 'onnx-community'), { recursive: true, force: true });
    plant(k.home, 'asr', 'moonshine-tiny');
    h.mode = 'pause';
    h.asked.length = 0;
    const r = await k.api('/api/one/voice', native({ asr: 'auto', language: 'hi' }));
    const c = r.changes.find((x: any) => x.change.key === 'voice.asr');
    assert.match(c?.name ?? '', /Whisper/i);
    assert.match((await k.hear()).body.text!, /moonshine-tiny/);
    h.mode = 'go';
    await until('ready', async () => (await k.change('voice.asr'))?.state === 'done');
    assert.ok(h.asked.some((x) => /whisper/i.test(x)));
    assert.match((await k.hear()).body.text!, /whisper/);
  });

  test('a failed download says so and keeps the old model; Try again gets it; a restart in the middle goes on', async () => {
    await k.api('/api/one/voice', native({}));
    h.mode = 'fail';
    await k.api('/api/one/voice', native({ asr: 'moonshine-base' }));
    const f = await until('the failure', async () => ((await k.change('voice.asr'))?.state === 'failed' ? k.change('voice.asr') : null));
    assert.ok(f.error.title);
    assert.match(f.retryTarget, /model-changes\/voice\.asr\/retry/);
    assert.match((await k.hear()).body.text!, /moonshine-tiny/);
    h.mode = 'pause';
    assert.equal((await k.api(f.retryTarget, {})).ok, true);
    await until('some megabytes', async () => (await k.change('voice.asr'))?.bytesDone > 1_000_000);
    await k.stop('SIGKILL');
    await k.start();
    const again = await until('the change after the restart', () => k.change('voice.asr'));
    assert.equal(again.state, 'downloading');
    assert.match(again.change.using, /Moonshine/i);
    assert.match((await k.hear()).body.text!, /moonshine-tiny/);
    h.mode = 'go';
    await until('ready', async () => (await k.change('voice.asr'))?.state === 'done');
    assert.match(k.out, /resuming at \d+/);
    assert.match((await k.hear()).body.text!, /moonshine-base/);
  });

  test('back to the model in use: nothing is left to wait for; another choice replaces the first', async () => {
    await k.api('/api/one/voice', native({}));
    h.mode = 'pause';
    fs.rmSync(path.join(k.home, '.one', 'voice-models', 'onnx-community'), { recursive: true, force: true });
    plant(k.home, 'asr', 'moonshine-tiny');
    await k.api('/api/one/voice', native({ asr: 'whisper-base' }));
    const r = await k.api('/api/one/voice', native({ asr: 'moonshine-base' }));
    assert.match(r.changes[0].name, /Moonshine base/i);
    assert.match(r.changes[0].change.using, /tiny/i);
    const back = await k.api('/api/one/voice', native({}));
    assert.deepEqual(back.changes, []);
    assert.equal(await k.change('voice.asr'), undefined);
    assert.match((await k.hear()).body.text!, /moonshine-tiny/);
    h.mode = 'go';
  });

  test('voice in the browser: it gets the old model until this server has the new one', async () => {
    h.mode = 'go';
    await k.api('/api/one/voice', { mode: 'browser', browser: { asr: 'moonshine-tiny', tts: 'kitten-nano', device: 'wasm', language: 'en' } });
    await until('the first', async () => (await k.api('/api/one/downloads')).items.every((x: any) => x.state === 'done'), 5000);
    h.mode = 'pause';
    fs.rmSync(path.join(k.home, '.one', 'voice-models', 'onnx-community'), { recursive: true, force: true });
    plant(k.home, 'asr', 'moonshine-tiny');
    const r = await k.api('/api/one/voice', { mode: 'browser', browser: { asr: 'auto', language: 'hi' } });
    assert.equal(r.changes[0]?.change.key, 'browser.asr', JSON.stringify(r));
    let b = (await k.api('/api/voice/status')).browser;
    assert.deepEqual([b.asr, b.language], ['moonshine-tiny', 'en']);
    assert.equal((await k.api('/api/one/state')).voice.browser.language, 'hi', 'Settings shows the choice');
    h.mode = 'go';
    await until('ready', async () => (await k.change('browser.asr'))?.state === 'done');
    b = (await k.api('/api/voice/status')).browser;
    assert.deepEqual([b.asr, b.language], ['auto', 'hi']);
  });
});

test('NAT-MODELSAVE1: a service without the chosen model keeps the one before, until its server has it', async () => {
  const have = ['small:latest'];
  const llm = http.createServer((req, res) => {
    let s = '';
    req.on('data', (c) => (s += c)).on('end', () => {
      if (req.url === '/v1/models') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: have.map((id) => ({ id })) }));
      if (req.method === 'POST') return res.writeHead(have.includes(JSON.parse(s || '{}').model) ? 200 : 404, { 'content-type': 'application/json' }).end('{}');
      res.writeHead(200).end('ok');
    });
  });
  await new Promise<void>((ok) => llm.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(llm.address() as AddressInfo).port}`;
  const h = await hub();
  const k = await kriya(h.url);
  try {
    await setup(k);
    for (const kind of ['llm', 'embedding']) {
      const id = (await k.api('/api/one/services', { url, kind, label: `My ${kind}`, model: 'small', probe: false })).service.id;
      const used = () => JSON.parse(fs.readFileSync(path.join(k.home, '.one', 'services.json'), 'utf8')).services[id].model;
      const r = await k.api('/api/one/services', { id, model: 'big', probe: false });
      assert.deepEqual([r.service.model, r.service.modelInUse], ['big', 'small']);
      assert.equal(used(), 'small');
      const f = await until('the answer', async () => ((await k.change(`service.${id}`))?.state === 'failed' ? k.change(`service.${id}`) : null));
      assert.match(f.error.title, /doesn’t have big yet/);
      await k.stop();
      await k.start();
      assert.equal(used(), 'small', 'after a restart too');
      have.push('big');
      await until('Try again', async () => (await k.change(`service.${id}`))?.state !== 'downloading');
      if ((await k.change(`service.${id}`))?.state === 'failed') await k.api(f.retryTarget, {});
      await until('ready', async () => (await k.change(`service.${id}`))?.state === 'done');
      assert.equal(used(), 'big');
      have.pop();
    }
  } finally {
    await k.stop();
    h.close();
    llm.closeAllConnections();
    llm.close();
  }
});
