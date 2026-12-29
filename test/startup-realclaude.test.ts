import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// MEMCAP1 on the real Claude Code program: KRIYA_REAL_CLAUDE=<its path>, skipped without. No sign-in and no real model: a
// stand-in answers. A Kriya One starts, its assistant gets a chat message, opens a reference file and answers; read from
// what the program sends: the tools that are off are gone, the instructions and the memory index are there.

const CLAUDE = process.env.KRIYA_REAL_CLAUDE ?? '';
const REPO = path.join(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-startup-real-');
const AGENT = path.join(ROOT, 'agent');
const REF = path.join(AGENT, 'master', 'reference', 'memory.md');
const seen: any[] = [];
const model = http.createServer(async (req, res) => {
  let raw = '';
  for await (const d of req) raw += d;
  if (!req.url!.startsWith('/v1/messages') || req.url!.includes('count_tokens')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":10,"data":[]}');
  const b = JSON.parse(raw);
  const main = b.tools?.length && JSON.stringify(b.messages).includes('Which fields mark an old fact');
  if (main) seen.push(b);
  const read = main && !JSON.stringify(b.messages).includes('tool_result');
  const block = read ? { type: 'tool_use', id: `toolu_${seen.length}`, name: 'Read', input: {} } : { type: 'text', text: '' };
  const delta = read ? { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: REF }) } : { type: 'text_delta', text: main ? 'superseded_by and valid_until.' : 'OK' };
  const usage = { input_tokens: 10, cache_creation_input_tokens: 20_000, output_tokens: 5 };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of [
    { type: 'message_start', message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: b.model, content: [], stop_reason: null, stop_sequence: null, usage } },
    { type: 'content_block_start', index: 0, content_block: block }, { type: 'content_block_delta', index: 0, delta }, { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: read ? 'tool_use' : 'end_turn', stop_sequence: null }, usage }, { type: 'message_stop' },
  ]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  res.end();
});

let BASE = '';
let SOCKET = '';
let server: ChildProcess | null = null;
let out = '';
let cookie = '';
const nav = (p: string): Promise<string> => new Promise((ok, no) => http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
  let s = '';
  r.setEncoding('utf8').on('data', (c) => (s += c)).on('end', () => ok(s));
}).on('error', no));
async function owner(p: string, body?: unknown) {
  const panel = (await nav('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': panel, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  return (await r.json()) as any;
}

before(async () => {
  if (!CLAUDE) return;
  await new Promise<void>((r) => model.listen(0, '127.0.0.1', r));
  const cfg = path.join(ROOT, 'claude');
  for (const d of [cfg, path.join(ROOT, 'home'), path.join(ROOT, 'tmux'), path.join(AGENT, 'memory'), path.join(AGENT, 'master')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(cfg, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark' }));
  fs.writeFileSync(path.join(cfg, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-oat01-made-up-for-a-test', refreshToken: 'made-up', expiresAt: Date.now() + 86_400_000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' } }));
  const bin = path.join(ROOT, 'claude-bin');
  fs.writeFileSync(bin, `#!/bin/sh\nexport ANTHROPIC_BASE_URL=http://127.0.0.1:${(model.address() as AddressInfo).port} CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1\nexec '${CLAUDE}' "$@"\n`, { mode: 0o755 });
  const PORT = await freePort(2);
  BASE = `http://127.0.0.1:${PORT}`;
  SOCKET = `upa-test-startreal-${PORT}`;
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: path.join(ROOT, 'home'), TMUX_TMPDIR: path.join(ROOT, 'tmux'), KRIYA_HOST_HOME: path.join(ROOT, 'hosthome'), KRIYA_LAUNCH_AGENTS_DIR: path.join(ROOT, 'la'), KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_NATIVE_GUARD: 'unguarded', KRIYA_VOICE_MOCK: '1', KRIYA_VOICE_AUTOSETUP: '0', KRIYA_DIR: path.join(ROOT, 'Kriya'), KRIYA_ONE_CLI: '0', UPA_HOME: AGENT, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_TOOLS: 'none', UPA_WATCHDOG_MIN: '0', UPA_CLAUDE_BIN: bin, CLAUDE_CONFIG_DIR: cfg, UPA_TMUX_SOCKET: SOCKET };
  for (const k of ['UPA_NO_AGENTS', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((ok, no) => {
    server!.stdout!.on('data', (d) => ((out += d), out.includes('upa: http') && ok()));
    server!.once('exit', (c) => no(new Error(`server exited ${c}: ${out}`)));
  });
  await owner('/api/one/setup/password', { code: out.match(/setup code: ([\w-]+)/)?.[1], password: 'startup real claude password' });
  await owner('/api/one/setup/finish', {});
});
after(async () => {
  if (server && server.exitCode === null) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  if (SOCKET) spawnSync('tmux', ['-L', SOCKET, 'kill-server'], { env: { ...process.env, TMUX_TMPDIR: path.join(ROOT, 'tmux') } });
  model.closeAllConnections();
  model.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('the real Claude Code program: the assistant starts with the smaller context, opens a reference file and answers', { skip: CLAUDE ? false : 'needs KRIYA_REAL_CLAUDE', timeout: 90_000 }, async () => {
  const index = path.join(AGENT, 'master', 'memory', 'MEMORY.md');
  fs.mkdirSync(path.dirname(index), { recursive: true });
  const text = `# Memory index\n\n${Array.from({ length: 260 }, (_, i) => `- [fact ${i}](fact-${i}.md): the paper we picked for order number ${i} in spring`).join('\n')}\n`;
  fs.writeFileSync(index, text); // as another program would write it
  await owner('/api/chat', { text: 'Which fields mark an old fact?' });
  let chat = '';
  for (let i = 0; i < 300 && !chat.includes('superseded_by and valid_until.'); i++, await new Promise((r) => setTimeout(r, 200))) chat = JSON.stringify((await owner('/api/state')).chat ?? '');
  const pane = () => spawnSync('tmux', ['-L', SOCKET, 'capture-pane', '-p', '-t', 'upa-master'], { env: { ...process.env, TMUX_TMPDIR: path.join(ROOT, 'tmux') } }).stdout?.toString();
  assert.ok(chat.includes('superseded_by and valid_until.'), `no answer in the chat; ${seen.length} requests\n${pane()}\n${out.slice(-1500)}`);

  const names = seen[0].tools.map((t: any) => t.name);
  for (const off of ['Artifact', 'Workflow', 'ReportFindings', 'ListAgents', 'ScheduleWakeup']) assert.ok(!names.includes(off), off);
  for (const on of ['Agent', 'Bash', 'Edit', 'Read', 'Skill', 'ToolSearch', 'Write']) assert.ok(names.includes(on), on);
  const first = JSON.stringify(seen[0]);
  assert.ok(first.includes('without an approved approval for exactly that thing'), 'the approval rule');
  assert.ok(first.includes('[fact 12](fact-12.md)'), 'the memory index');
  assert.ok(first.includes('[memory index] memory/MEMORY.md is over its limit'), 'told about the index');
  assert.ok(first.includes('kriya:audio-summary'), 'Claude Code lists the skills');
  assert.ok(!first.includes('mcp__gmail__'), 'nothing of a tool that is not set up');
  assert.ok(JSON.stringify(seen.at(-1).messages).includes('superseded_by'), 'the reference file was read');
  assert.equal(fs.readFileSync(index, 'utf8'), text, 'the index is as it was written');
  assert.equal((await owner('/api/one/startup')).measured?.tokens, 20_010, 'the count of the first answer');
  // Kept for the next conversation's estimate: what the engine brought itself.
  const last = Object.values(JSON.parse(fs.readFileSync(path.join(AGENT, 'state', 'startup-engine.json'), 'utf8'))) as { tokens: number }[];
  assert.equal(last.length, 1);
  assert.ok(last[0]!.tokens > 0 && last[0]!.tokens < 20_010, JSON.stringify(last));
});
