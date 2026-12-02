import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

// The agent side of Settings → Services (server/services.ts): the services file the launchpad writes into run/, the
// env fallback, what each tool gets (safeenv.serviceEnv), and the voice client calling the configured URL with its
// token. A fake speech service records every request.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-agent-services-'));
process.env.UPA_HOME = path.join(TMP, 'home');
delete process.env.UPA_SERVICES_FILE;
delete process.env.UPA_ASR_URL;
delete process.env.UPA_TTS_URL;
const FILE = path.join(TMP, 'services.json');

const { config } = await import('../server/config.ts');
const services = await import('../server/services.ts');
const { serviceEnv } = await import('../server/safeenv.ts');
const { toolServices } = await import('../server/tools.ts');
const voice = await import('../server/voice.ts');

const ASR_TOKEN = `asr-${Math.random().toString(36).slice(2)}`;
const VISION_TOKEN = `vision-${Math.random().toString(36).slice(2)}`;
const seen: { url: string; auth?: string }[] = [];
let fake: http.Server;
let port = 0;

/** Write the services file the way the launchpad does (a new file, renamed over the old one). */
function writeFile(svcs: Record<string, unknown>) {
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ schema: 1, services: svcs }));
  fs.renameSync(tmp, FILE);
}

before(async () => {
  fake = http.createServer(async (req, res) => {
    for await (const _ of req);
    seen.push({ url: req.url ?? '', auth: req.headers.authorization });
    const authed = !req.url?.startsWith('/asr') || req.headers.authorization === `Bearer ${ASR_TOKEN}`;
    if (!authed) return void res.writeHead(401).end();
    if (req.url?.endsWith('/ready')) return void res.writeHead(200).end('ok');
    if (req.url?.endsWith('/v1/voices')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"voices":[{"id":"aria"}],"default":"aria"}');
    if (req.url?.endsWith('/v1/info')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"limits":{"max_audio_s":600}}');
    if (req.url?.endsWith('/v1/transcribe')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"text":"hello from the configured service"}');
    if (req.url?.endsWith('/v1/tts')) return void res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(Buffer.from('ID3fake-mp3'));
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  port = (fake.address() as net.AddressInfo).port;
});

after(() => {
  fake.close();
  delete process.env.UPA_SERVICES_FILE;
  fs.rmSync(TMP, { recursive: true, force: true });
});

test('no services file: the env fallback (UPA_ASR_URL / UPA_TTS_URL), and no built-in default', () => {
  services.resetServices();
  assert.equal(config.asrUrl, '', 'no default URL');
  assert.equal(services.service('asr'), null);
  assert.equal(services.service('vision'), null);
  config.asrUrl = 'http://198.51.100.9:8150';
  try {
    assert.equal(services.service('asr')!.url, 'http://198.51.100.9:8150');
    assert.equal(services.service('vision'), null, 'only speech has an env fallback');
  } finally {
    config.asrUrl = '';
  }
});

test('the services file wins; the id named like the kind is preferred; a missing service stays off', () => {
  process.env.UPA_SERVICES_FILE = FILE;
  writeFile({
    'asr-backup': { kind: 'asr', label: 'Backup', url: 'http://203.0.113.1:1', health_path: '/health' },
    asr: { kind: 'asr', label: 'Speech in', url: `http://127.0.0.1:${port}/asr/`, health_path: '/ready', timeout_ms: 5000, token: ASR_TOKEN },
    vision: { kind: 'vision', label: 'Grounding', url: 'http://198.51.100.20:8146', health_path: '/health', token: VISION_TOKEN },
    broken: { kind: 'other', url: 'ftp://nope' },
  });
  const asr = services.service('asr')!;
  assert.equal(asr.url, `http://127.0.0.1:${port}/asr`);
  assert.equal(asr.health_path, '/ready');
  assert.equal(asr.timeout_ms, 5000);
  assert.deepEqual(services.authHeaders(asr), { authorization: `Bearer ${ASR_TOKEN}` });
  assert.equal(services.all()!.some((s) => s.id === 'broken'), false);
  config.ttsUrl = 'http://198.51.100.9:8160';
  try {
    assert.equal(services.service('tts'), null, 'with a services file, the env does not turn a service back on');
  } finally {
    config.ttsUrl = '';
  }
});

test('tools get only the services their manifest declares, through safeenv', () => {
  const env = toolServices({ slug: 'web-browser', name: 'Web Browser', description: '', services: ['vision'] });
  assert.deepEqual(env, {
    UPA_SERVICE_VISION_URL: 'http://198.51.100.20:8146',
    UPA_SERVICE_VISION_TOKEN: VISION_TOKEN,
    UPA_SERVICE_VISION_LIST: JSON.stringify([{ id: 'vision', label: 'Grounding', url: 'http://198.51.100.20:8146', token: VISION_TOKEN }]),
  });
  assert.ok(!JSON.stringify(env).includes(ASR_TOKEN), 'never another service’s token');
  assert.deepEqual(toolServices({ slug: 'x', name: 'x', description: '' }), {});
  assert.deepEqual(toolServices({ slug: 'x', name: 'x', description: '', services: ['video'] }), {}, 'not configured: nothing');
  assert.deepEqual(serviceEnv([{ kind: 'tts', url: 'http://h:1', timeout_ms: 9000 }]), { UPA_SERVICE_TTS_URL: 'http://h:1', UPA_SERVICE_TTS_TIMEOUT_MS: '9000' });
  // The web-browser manifest declares the vision service.
  const manifest = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'tools', 'web-browser', 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.services, ['vision']);
});

test('several vision services: the launchpad\'s default is the one picked, and a tool gets all of them in _LIST', () => {
  const saved = fs.readFileSync(FILE);
  try {
    // An older launchpad's file (no "default"): the id named like the kind still wins, whatever the order.
    writeFile({
      la: { kind: 'vision', label: 'LocateAnything', url: 'http://198.51.100.20:8146' },
      vision: { kind: 'vision', label: 'Holo', url: 'http://198.51.100.21:8184', token: VISION_TOKEN },
    });
    assert.equal(services.service('vision')!.id, 'vision');
    // The launchpad marks the default: it wins over the id rule, and comes first in the list.
    writeFile({
      vision: { kind: 'vision', label: 'LocateAnything', url: 'http://198.51.100.20:8146' },
      holo: { kind: 'vision', label: 'Holo', url: 'http://198.51.100.21:8184', token: VISION_TOKEN, timeout_ms: 45000, default: true },
      asr: { kind: 'asr', label: 'Speech', url: 'http://198.51.100.9:8150', token: ASR_TOKEN },
    });
    assert.equal(services.service('vision')!.id, 'holo');
    assert.deepEqual(services.ofKind('vision').map((s) => s.id), ['holo', 'vision']);
    const env = toolServices({ slug: 'web-browser', name: 'Web Browser', description: '', services: ['vision'] });
    assert.equal(env.UPA_SERVICE_VISION_URL, 'http://198.51.100.21:8184');
    assert.equal(env.UPA_SERVICE_VISION_TOKEN, VISION_TOKEN);
    assert.equal(env.UPA_SERVICE_VISION_TIMEOUT_MS, '45000');
    assert.deepEqual(JSON.parse(env.UPA_SERVICE_VISION_LIST), [
      { id: 'holo', label: 'Holo', url: 'http://198.51.100.21:8184', token: VISION_TOKEN, timeout_ms: 45000, default: true },
      { id: 'vision', label: 'LocateAnything', url: 'http://198.51.100.20:8146' },
    ]);
    assert.ok(!JSON.stringify(env).includes(ASR_TOKEN), 'the list holds the declared kind only');
  } finally {
    fs.writeFileSync(FILE, saved);
    services.resetServices();
  }
});

test('the voice client calls the configured URL with its token: status, transcribe', async () => {
  seen.length = 0;
  voice.resetAsrInfo();
  const st = await voice.voiceStatus();
  assert.equal(st.asr, true);
  assert.equal(st.tts, false);
  assert.deepEqual(st.configured, { asr: true, tts: false });
  assert.deepEqual(seen.find((s) => s.url === '/asr/ready'), { url: '/asr/ready', auth: `Bearer ${ASR_TOKEN}` });
  const r = await voice.transcribe(voice.pcmToWav(Buffer.alloc(16000 * 2), 16000), 'audio/wav');
  assert.equal(r.text, 'hello from the configured service');
  const call = seen.find((s) => s.url === '/asr/v1/transcribe');
  assert.equal(call?.auth, `Bearer ${ASR_TOKEN}`);
  assert.ok(seen.every((s) => s.url.startsWith('/asr/')), 'nothing went anywhere else');
});

test('a new address applies without a restart; no speech service gives a clear error', async () => {
  writeFile({ tts: { kind: 'tts', label: 'Speech out', url: `http://127.0.0.1:${port}/tts`, health_path: '/ready' } });
  seen.length = 0;
  const st = await voice.voiceStatus();
  assert.deepEqual([st.asr, st.tts, st.configured], [false, true, { asr: false, tts: true }]);
  assert.deepEqual(st.voices, ['aria']);
  const spoken = await voice.tts('Hello there.', undefined, { format: 'mp3' });
  assert.ok(spoken.audio.length > 0);
  assert.ok(seen.some((s) => s.url === '/tts/v1/tts'));
  await assert.rejects(voice.transcribe(voice.pcmToWav(Buffer.alloc(16000 * 2), 16000), 'audio/wav'), (e: Error) => e.message === voice.NO_ASR);
});
