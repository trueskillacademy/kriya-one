import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// 0.4.5 N4, after the merge of feat/045-ui (oneservices.checkAll no longer notifies) and feat/045-voice (the title-bar
// voice chip, N4b): the founder wants NO agent notification for service health, from any path.
//   1. A static scan: no inbox writer (enqueue / postInbox / notify) in the files that check service health, and no
//      enqueue() anywhere in server/ whose source names services or health.
//   2. A real Kriya One server on "Voice servers" whose default speech-to-text is down from the start, an extra service
//      that is down, then the text-to-speech going down and coming back, over many health cycles (300 ms): the chip's
//      route sees each state, and the assistant's inbox gets nothing about any of it. A tool's notify (a positive
//      control) proves the scan reads the real inbox.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-svchealth-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-svchealth-${PORT}`;
const MASTER = 'svchealth-master-token';
let server: ChildProcess;
let out = '';
let cookie = '';
let panelToken = '';
let tts: http.Server | null = null;
let ttsPort = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}\n--- server ---\n${out.slice(-2000)}`);
}
const api = async (p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
  const r = await fetch(BASE + p, { method, headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
};
const inbox = (): { from: string; text: string }[] => {
  const f = path.join(HOME, 'state', 'state.json');
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')).inbox ?? []) : [];
};
const startTts = async (port = 0) => {
  tts = http.createServer((req, res) => (req.url === '/health' ? res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}') : res.writeHead(404).end()));
  await new Promise<void>((r) => tts!.listen(port, '127.0.0.1', () => r()));
  ttsPort = (tts.address() as { port: number }).port;
};
const stopTts = async () => {
  const s = tts;
  tts = null;
  if (!s) return;
  await new Promise<void>((r) => s.close(() => r()));
  s.closeAllConnections?.();
};

test('static: nothing that checks service health writes to the inbox', () => {
  const read = (f: string) => fs.readFileSync(path.join(REPO, f), 'utf8');
  for (const f of ['server/oneservices.ts', 'server/voicewarn.ts', 'web/voicechip.js']) {
    const s = read(f);
    assert.doesNotMatch(s, /from ['"]\.\/inbox(\.ts)?['"]|import\(['"]\.\/inbox/, `${f} imports the inbox`);
    assert.doesNotMatch(s, /\benqueue\s*\(|\bnotify\s*[:(]|NOTIFY_MS|\bnotified\b/, `${f} has a notify path`);
  }
  // Every enqueue() in the server: its source (first argument) never names services or health.
  const files = fs.readdirSync(path.join(REPO, 'server')).filter((f) => f.endsWith('.ts')).map((f) => `server/${f}`);
  const calls: string[] = [];
  for (const f of files) for (const m of read(f).matchAll(/\benqueue\(\s*([^,]+),/g)) calls.push(`${f}: ${m[1]}`);
  assert.ok(calls.length > 20, `the scan finds the server's inbox writers (${calls.length})`);
  const bad = calls.filter((c) => /servic|health|voice ?warn|speech|asr|tts/i.test(c.slice(c.indexOf(':') + 1)));
  assert.deepEqual(bad, [], 'no enqueue() whose source is a service or its health');
});

before(async () => {
  await startTts();
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_SHARED_DIR: path.join(ROOT, 'shared'), KRIYA_ONE_HEALTH_MS: '300' });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const html = await new Promise<string>((resolve, reject) =>
    http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (t += c));
      res.on('end', () => resolve(t));
    }).on('error', reject));
  panelToken = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await api('/api/one/setup/password', { code, password: 'kriya service health password' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
});

after(async () => {
  if (server) await new Promise<void>((r) => (server.exitCode !== null ? r() : (server.once('exit', () => r()), server.kill())));
  await stopTts();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('real server: services going down and up never reach the assistant’s inbox (N4), while the voice chip sees them (N4b)', { timeout: 120_000 }, async () => {
  // The chip's plain words (with the browser fallback on, 0.4.7 U11, it says "Using this browser's voice: …" instead:
  // test/onecli.test.ts).
  assert.equal((await api('/api/one/voice/fallback', { on: false })).status, 200);
  // Voice servers: speech-to-text nowhere (port 1), text-to-speech up. An extra image service, also down.
  const set = await api('/api/one/voice', { mode: 'servers', asr: { url: 'http://127.0.0.1:1' }, tts: { url: `http://127.0.0.1:${ttsPort}` } });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const add = await api('/api/one/services', { url: 'http://127.0.0.1:2', kind: 'image', label: 'Dead Images', probe: false });
  assert.equal(add.status, 200, JSON.stringify(add.body));
  assert.equal((await until('ASR down', async () => (await api('/api/one/voice/warn')).body.warn)).text, 'Speech recognition down');
  // The text-to-speech goes down: both; then back up on the same port: ASR only again.
  const port = ttsPort;
  await stopTts();
  await until('both down', async () => (await api('/api/one/voice/warn')).body.warn?.text === 'Voice servers down');
  await sleep(1500); // several more cycles while down
  await startTts(port);
  await until('TTS back', async () => (await api('/api/one/voice/warn')).body.warn?.text === 'Speech recognition down');
  const view = (await api('/api/one/services')).body.services as any[];
  assert.equal(view.find((s) => s.label === 'Dead Images')?.lastCheck?.ok, false, 'the extra service was checked and is down');
  // Positive control: a tool's notify lands in the very inbox this test reads.
  const n = await fetch(`${BASE}/api/agent/notify`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' }, body: JSON.stringify({ tool: 'control', text: 'control line' }) });
  assert.equal(n.status, 200, await n.text());
  const items = await until('the control in the inbox', () => (inbox().some((i) => i.text === 'control line') ? inbox() : null), 5000);
  const about = items.filter((i) => i.text !== 'control line').filter((i) => /servic|health|down|speech|voice|Dead Images|127\.0\.0\.1:[12]\b|firewall/i.test(`${i.from} ${i.text}`));
  assert.deepEqual(about, [], 'no inbox line about a service or its health');
  assert.doesNotMatch(out, /services: .*(notif|inbox)/i, 'the server log shows no service notification');
});
