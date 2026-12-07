import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { agentPorts, freePort, panelToken, tmpDir } from './harness.ts';

// Boots the real server (agents off) on a temp home and drives it the way the master, the UI and tools do.

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-test-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TTS = (process.env.UPA_TTS_URL ?? 'http://127.0.0.1:8160').replace(/\/$/, '');
const TOKEN = 'test-master-token';
const PASSWORD = `pw-${Math.random().toString(36).slice(2)}`; // no default password: a random one per run
let server: ChildProcess;
let COOKIE = '';
// The UI's requests carry the login cookie.
let PANEL = ''; // the panel token (server/panelauth.ts), once signed in
const f = (u: string, init: RequestInit = {}) => fetch(u, { ...init, headers: { ...(init.headers as Record<string, string>), cookie: COOKIE, ...(PANEL ? { 'x-upa-panel': PANEL } : {}) } });

const agent = async (verb: string, args: unknown = {}, token = TOKEN) => {
  const r = await f(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};
const ui = async (p: string, body?: unknown) => {
  const r = await f(BASE + p, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};


/**
 * The saved inbox (state/state.json) once it has an item `has` accepts. The store saves a moment after a change (a
 * debounce), whole file renamed into place: polled for, not slept for.
 */
async function savedInbox(has: (i: any) => boolean): Promise<any[]> {
  let inbox: any[] = [];
  for (const end = Date.now() + 10_000; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) {
    inbox = JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8')).inbox ?? [];
    if (inbox.some(has)) break;
  }
  return inbox;
}

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: PASSWORD, UPA_TMUX_SOCKET: `upa-test-${PORT}` }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const r = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
  COOKIE = (r.headers.get('set-cookie') ?? '').split(';')[0];
  PANEL = await panelToken(BASE, COOKIE);
});

after(() => {
  server?.kill();
  spawnSync('tmux', ['-L', `upa-test-${PORT}`, 'kill-server']);
});

test('the password protects the UI; health, public files and agent tokens bypass it', async () => {
  assert.match(COOKIE, /^kriya_auth=/);
  assert.equal((await fetch(`${BASE}/api/state`)).status, 401);
  assert.equal((await fetch(`${BASE}/`, { redirect: 'manual' })).status, 303);
  const bad = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: 'nope' }), redirect: 'manual' });
  assert.equal(bad.headers.get('set-cookie'), null);
  const health = await fetch(`${BASE}/healthz`);
  assert.equal(health.status, 200);
  const hz = (await health.json()) as any;
  assert.deepEqual({ ok: hz.ok, agent: hz.agent, version: hz.version, master: hz.master }, { ok: true, agent: null, version: '0.4.15-dev.2', master: 'stopped' });
  // 0.4.14: the event-loop lag, the jobs process and the state file's last write, from memory.
  assert.equal(typeof hz.lag.p99Ms, 'number');
  assert.equal(hz.stateWrite, 'ok');
  assert.equal(typeof hz.jobs.up, 'boolean');
  assert.equal((await agent('canvas_list')).status, 200);
  // WebAssembly is served as application/wasm (0.4.7: octet-stream made the browser voice compile it without streaming).
  const wasm = await f(`${BASE}/ui/vendor/voice/ort-wasm/ort-wasm-simd-threaded.wasm`);
  assert.equal(wasm.status, 200);
  assert.equal(wasm.headers.get('content-type'), 'application/wasm');
  await wasm.body?.cancel();
});

test('UI state and CLAUDE.md', async () => {
  const { status, body } = await ui('/api/state');
  assert.equal(status, 200);
  assert.deepEqual(body.tools.map((t: any) => t.slug).sort(), ['android-device', 'desktop', 'file-downloader', 'file-search', 'gmail', 'music-player', 'vscode', 'web-browser']);
  const md = fs.readFileSync(path.join(HOME, 'master', 'CLAUDE.md'), 'utf8');
  assert.match(md, /@memory\/MEMORY\.md/);
  assert.match(md, /file-downloader/);
  assert.match(md, /SAY:/);
});

test('agent API needs a known token, and roles are enforced', async () => {
  assert.equal((await agent('canvas_list', {}, 'nope')).status, 401);
  assert.equal((await agent('finish', { status: 'done', summary: 'x', verification: 'y' })).status, 403);
  assert.equal((await agent('canvas_show', { title: 'x' })).status, 400);
});

test('tools can notify the master: the message lands in the inbox, and the verb is not in MCP', async () => {
  const r = await agent('notify', { tool: 'batch-render', subject: 'job 42', text: 'Video ready: /x/y.mp4' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal((await agent('notify', { tool: 'Bad Slug', text: 'x' })).status, 400);
  assert.equal((await agent('notify', { tool: 'x', text: 'hi' }, 'nope')).status, 401);
  const inbox = await savedInbox((i) => i.id === r.body.inbox_id);
  assert.ok(inbox.some((i: any) => i.id === r.body.inbox_id && i.from === 'tool "batch-render" · job 42' && i.text === 'Video ready: /x/y.mp4'), JSON.stringify(inbox));
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
  assert.ok(!(await c.listTools()).tools.some((t) => t.name === 'notify'));
  await c.close();
});

test('canvas pages: html with the bridge injected, markdown, versions', async () => {
  const v1 = (await agent('canvas_show', { title: 'Plan', html: '<html><head></head><body><h1>v1</h1></body></html>' })).body;
  assert.equal(v1.version, 1);
  const page = await (await f(BASE + v1.url)).text();
  assert.match(page, /\/_upa\/bridge\.js/);
  assert.match(page, /<h1>v1<\/h1>/);
  const v2 = (await agent('canvas_show', { title: 'Plan', item_id: v1.item_id, markdown: '# Plan\n\n- one\n- two', note: 'as markdown' })).body;
  assert.equal(v2.version, 2);
  assert.match(await (await f(BASE + v2.url)).text(), /<li>one<\/li>/);
  assert.match(await (await f(`${BASE}/canvas/${v1.item_id}/v1/`)).text(), /v1/);
  // Paths can't escape the version folder.
  assert.equal((await f(`${BASE}/canvas/${v1.item_id}/v1/..%2F..%2F..%2Fstate%2Fstate.json`)).status, 404);
  const list = (await agent('canvas_list')).body;
  assert.equal(list.items.find((i: any) => i.id === v1.item_id).versions.length, 2);
});

test('approvals: request, decide from the UI, the decision lands in the inbox', async () => {
  const item = (await agent('canvas_show', { title: 'Draft', html: '<p>hi</p>' })).body;
  const { approval_id } = (await agent('request_approval', { title: 'Send the draft', item_id: item.item_id })).body;
  assert.equal((await agent('get_approval', { approval_id })).body.status, 'pending');
  assert.equal((await ui(`/api/approvals/${approval_id}`, { decision: 'changes', comment: 'shorter' })).status, 200);
  const a = (await agent('get_approval', { approval_id })).body;
  assert.equal(a.status, 'changes');
  assert.equal(a.comment, 'shorter');
  assert.equal((await ui(`/api/approvals/${approval_id}`, { decision: 'approve' })).status, 400);
  // UI messages and canvas messages go to the inbox too.
  await ui('/api/chat', { text: 'hello' });
  await ui(`/api/canvas/${item.item_id}/send`, { text: 'bigger logo', data: { slide: 2 } });
  // (The canvas message is the last one sent: saved with it, the others are too.)
  const inbox = (await savedInbox((i) => String(i.text).includes('bigger logo'))).map((i: any) => i.from + ': ' + i.text);
  assert.ok(inbox.some((t: string) => t.startsWith('approval: ') && t.includes('CHANGES REQUESTED') && t.includes('shorter')), inbox.join('\n'));
  assert.ok(inbox.some((t: string) => t === 'you: hello'));
  assert.ok(inbox.some((t: string) => t.includes('bigger logo') && t.includes('"slide":2')));
});

test('the upa MCP server lists the master verbs and runs them', async () => {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
  const names = (await c.listTools()).tools.map((t) => t.name);
  for (const n of ['say', 'canvas_show', 'request_approval', 'spawn_worker', 'message_worker']) assert.ok(names.includes(n), n);
  assert.ok(!names.includes('finish'));
  const r: any = await c.callTool({ name: 'canvas_list', arguments: {} });
  assert.ok(JSON.parse(r.content[0].text).items.length >= 2);
  const bad: any = await c.callTool({ name: 'canvas_close', arguments: { item_id: 'nope' } });
  assert.equal(bad.isError, true);
  await c.close();
});

test('memory files can be read and written from the UI', async () => {
  const put = await f(`${BASE}/api/memory/file?path=memory/user.md`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi' }) });
  assert.equal(put.status, 200);
  assert.equal((await ui('/api/memory/file?path=memory/user.md')).body.text, 'hi');
  assert.equal((await f(`${BASE}/api/memory/file?path=../state/x.md`, { method: 'PUT', body: '{}' })).status, 400);
});

test('voice: spoken messages are tagged for the master; speech round trip through Magpie and Granite', { timeout: 120_000 }, async (t) => {
  await ui('/api/chat', { text: 'what is on my plate today', voice: true });
  const inbox = await savedInbox((i) => i.from === 'you (spoken)');
  assert.ok(inbox.some((i: any) => i.from === 'you (spoken)' && i.text === 'what is on my plate today'));

  const st = (await ui('/api/voice/status')).body;
  if (!st.asr || !st.tts) return t.skip('Granite Speech or Magpie TTS is not running');
  const mp3 = await f(`${BASE}/api/voice/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'The **post** is ready. See `/tmp/x/y.png`.' }) });
  assert.equal(mp3.status, 200);
  assert.ok((await mp3.arrayBuffer()).byteLength > 2000);
  // Make a WAV of a spoken approval with Magpie, then recognise it through upa.
  const wav = await fetch(`${TTS}/v1/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Approve the weekend batch post.', format: 'wav', language: 'en' }) });
  assert.equal(wav.status, 200);
  const r = await f(`${BASE}/api/voice/transcribe`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: await wav.arrayBuffer() });
  const j = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(j));
  assert.match(j.text.toLowerCase(), /approve the weekend batch post/);
});

test('voice: unknown audio types are refused, compressed uploads have a smaller size limit', async () => {
  const r = await f(`${BASE}/api/voice/transcribe`, { method: 'POST', headers: { 'content-type': 'audio/flac' }, body: new Uint8Array(100) });
  assert.equal(r.status, 415);
  assert.match(((await r.json()) as any).error, /audio\/webm/);
  // 24 MB compressed (20 minutes at up to 160 kbps), 48 MB of WAV.
  const big = await f(`${BASE}/api/voice/transcribe`, { method: 'POST', headers: { 'content-type': 'audio/webm;codecs=opus' }, body: new Uint8Array(25_000_000) });
  assert.equal(big.status, 413);
});

// The same spoken clip, uploaded the way each browser records it: WAV, WebM/Opus (Chrome, Edge, Firefox),
// Ogg/Opus and MP4/AAC (Safari, fragmented as MediaRecorder writes it).
const ENCODINGS: [string, string[]][] = [
  ['audio/wav', ['-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', '-f', 'wav']],
  ['audio/webm;codecs=opus', ['-ar', '48000', '-ac', '1', '-c:a', 'libopus', '-b:a', '24k', '-f', 'webm']],
  ['audio/ogg;codecs=opus', ['-ar', '48000', '-ac', '1', '-c:a', 'libopus', '-b:a', '24k', '-f', 'ogg']],
  ['audio/mp4', ['-ar', '48000', '-ac', '1', '-c:a', 'aac', '-b:a', '32k', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4']],
];
for (const [type, args] of ENCODINGS) {
  test(`voice: transcribes ${type}`, { timeout: 120_000 }, async (t) => {
    const st = (await ui('/api/voice/status')).body;
    if (!st.asr) return t.skip('Granite Speech is not running');
    const src = await fetch(`${TTS}/v1/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Approve the weekend batch post.', format: 'wav', language: 'en' }) }).catch(() => null);
    if (!src?.ok) return t.skip('Magpie TTS is not running');
    const enc = spawnSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', ...args, 'pipe:1'], { input: Buffer.from(await src.arrayBuffer()), maxBuffer: 32 * 1024 * 1024 });
    if (enc.error) return t.skip('ffmpeg is not installed');
    assert.equal(enc.status, 0, String(enc.stderr));
    const r = await f(`${BASE}/api/voice/transcribe`, { method: 'POST', headers: { 'content-type': type }, body: enc.stdout });
    const j = (await r.json()) as any;
    assert.equal(r.status, 200, JSON.stringify(j));
    assert.match(j.text.toLowerCase(), /approve the weekend batch post/);
  });
}

test('voice: spoken replies in parts, as Opus when asked and as MP3 otherwise', { timeout: 120_000 }, async (t) => {
  const st = (await ui('/api/voice/status')).body;
  if (!st.tts) return t.skip('Magpie TTS is not running');
  const text = 'The post is ready for review. I fixed the date on the second slide and shortened the caption. The booking link is at the end.';
  const say = (b: object) => f(`${BASE}/api/voice/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, ...b }) });
  const first = await say({ part: 0, format: 'opus' });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('x-tts-parts'), '2');
  const webm = Buffer.from(await first.arrayBuffer());
  if (first.headers.get('content-type') === 'audio/webm') assert.equal(webm.readUInt32BE(0), 0x1a45dfa3); // EBML
  else assert.match(first.headers.get('content-type') ?? '', /mpeg/); // no ffmpeg here
  const second = await say({ part: 1, format: 'mp3' });
  assert.equal(second.status, 200);
  assert.match(second.headers.get('content-type') ?? '', /mpeg/);
  assert.equal((await say({ part: 2 })).status, 400);
  // No part: the whole reply in one file, as before.
  const whole = await say({});
  assert.equal(whole.headers.get('x-tts-parts'), '1');
  assert.ok((await whole.arrayBuffer()).byteLength > webm.length);
});

test('blind clear empties the chat and gives the master a new conversation; compaction needs agents', async () => {
  const before = JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8')).sessions.master.sessionId;
  await ui('/api/chat', { text: 'one more message' });
  assert.ok((await ui('/api/state')).body.chat.length > 3);
  assert.equal((await ui('/api/master/clear', {})).body.ok, true);
  await new Promise((r) => setTimeout(r, 500));
  const chat = (await ui('/api/state')).body.chat;
  assert.equal(chat.length, 1);
  assert.equal(chat[0].meta.kind, 'clear');
  // The chat log on disk was rewritten too.
  assert.equal(fs.readFileSync(path.join(HOME, 'state', 'chat.jsonl'), 'utf8').trim().split('\n').length, 1);
  const state = JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8'));
  assert.notEqual(state.sessions.master.sessionId, before);
  assert.equal(state.sessions.master.token, TOKEN); // tools and agents keep working
  assert.equal(state.carryOver, null);
  // Memory files survive a blind clear.
  assert.equal((await ui('/api/memory/file?path=memory/user.md')).body.text, 'hi');
  await ui('/api/master/compact', {});
  await new Promise((r) => setTimeout(r, 300));
  assert.match((await ui('/api/state')).body.chat.at(-1).text, /Agents are off/);
});
