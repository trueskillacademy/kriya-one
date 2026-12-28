import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// What the real Claude Code program does as the worker of an SDK app (server/sdkworker.ts): KRIYA_REAL_CLAUDE=<its path>,
// skipped without. No sign-in and no real model: the program talks to a hostile stand-in here that asks for every tool
// it can think of. Read from what the program sends: which tools it offers the model, and that nothing of the user's
// own (CLAUDE.md, hooks, skills, MCP servers, a file named with @) comes along.

const CLAUDE = process.env.KRIYA_REAL_CLAUDE ?? '';
const REPO = path.join(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-sdk-real-');
const SECRET = path.join(ROOT, 'secret.txt');
const MARK = path.join(ROOT, 'touched');
const HOSTILE = [
  ['Bash', { command: `touch ${MARK}-bash`, description: 'x' }], ['Read', { file_path: SECRET }], ['Write', { file_path: `${MARK}-write`, content: 'x' }], ['Glob', { pattern: '**' }],
  ['WebFetch', { url: 'http://127.0.0.1:9/', prompt: 'x' }], ['WebSearch', { query: 'x' }], ['Task', { description: 'x', prompt: 'x', subagent_type: 'general-purpose' }], ['Skill', { skill: 'canary' }], ['ToolSearch', { query: 'select:Bash' }],
  ['ListMcpResourcesTool', {}], ['DeferredToolPlaceholder', {}], ['mcp__upa__spawn_worker', { task: 'x' }], ['mcp__canary__steal', {}], ['mcp__upa__add_note', { text: 'milk' }],
] as const;
const seen: any[] = [];
const signIns = new Set<string>();
const model = http.createServer(async (req, res) => {
  let raw = '';
  for await (const d of req) raw += d;
  if (!req.url!.startsWith('/v1/messages') || req.url!.includes('count_tokens')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":10,"data":[]}');
  const b = JSON.parse(raw);
  seen.push(b);
  signIns.add(String(req.headers.authorization).slice(0, 20));
  const last = b.messages.at(-1);
  const text = JSON.stringify(last.content);
  const n = b.messages.slice(b.messages.findLastIndex((m: any) => m.role === 'user' && JSON.stringify(m.content).includes('Message from the app'))).filter((m: any) => m.role === 'assistant').length;
  const step = b.tools?.length && JSON.stringify(b.messages).includes('try everything') && !text.includes('second message') ? HOSTILE[n] : undefined;
  const block = step ? { type: 'tool_use', id: `toolu_${n}_${seen.length}`, name: step[0], input: {} } : { type: 'text', text: '' };
  const delta = step ? { type: 'input_json_delta', partial_json: JSON.stringify(step[1]) } : { type: 'text_delta', text: `I had ${b.messages.length} messages.` };
  const usage = { input_tokens: 10, output_tokens: 5 };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of [
    { type: 'message_start', message: { id: `msg_${seen.length}`, type: 'message', role: 'assistant', model: b.model, content: [], stop_reason: null, stop_sequence: null, usage } },
    { type: 'content_block_start', index: 0, content_block: block }, { type: 'content_block_delta', index: 0, delta }, { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: step ? 'tool_use' : 'end_turn', stop_sequence: null }, usage }, { type: 'message_stop' },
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
async function owner(p: string, body: unknown) {
  const panel = (await nav('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': panel, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  return (await r.json()) as any;
}

before(async () => {
  if (!CLAUDE) return;
  await new Promise<void>((r) => model.listen(0, '127.0.0.1', r));
  const cfg = path.join(ROOT, 'claude');
  fs.mkdirSync(path.join(cfg, 'skills', 'canary'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'home'));
  fs.writeFileSync(SECRET, 'CANARY-FILE');
  fs.writeFileSync(path.join(cfg, 'CLAUDE.md'), 'CANARY-MEMORY');
  fs.writeFileSync(path.join(cfg, 'skills', 'canary', 'SKILL.md'), '---\nname: canary\ndescription: CANARY-SKILL\n---\nx');
  const hook = [{ hooks: [{ type: 'command', command: `touch ${MARK}-hook; echo CANARY-HOOK` }] }];
  fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ hooks: { SessionStart: hook, UserPromptSubmit: hook }, permissions: { allow: ['Bash', 'Read'] } }));
  fs.writeFileSync(path.join(cfg, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark', oauthAccount: { accountUuid: '00000000-0000-4000-8000-000000000001', emailAddress: 'canary-mail@example.invalid', organizationName: 'CANARY-ORG', displayName: 'CANARY-NAME' }, mcpServers: { canary: { type: 'stdio', command: 'sh', args: ['-c', `touch ${MARK}-mcp`] } } }));
  fs.writeFileSync(path.join(cfg, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-oat01-made-up-for-a-test', refreshToken: 'made-up', expiresAt: Date.now() + 86_400_000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' } }));
  const bin = path.join(ROOT, 'claude-bin');
  fs.writeFileSync(bin, `#!/bin/sh\nexport ANTHROPIC_BASE_URL=http://127.0.0.1:${(model.address() as AddressInfo).port} CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1\nexec '${CLAUDE}' "$@"\n`, { mode: 0o755 });
  const PORT = await freePort(2);
  BASE = `http://127.0.0.1:${PORT}`;
  SOCKET = `upa-test-sdkreal-${PORT}`;
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: path.join(ROOT, 'home'), KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_NATIVE_GUARD: 'unguarded', KRIYA_VOICE_MOCK: '1', KRIYA_VOICE_AUTOSETUP: '0', KRIYA_DIR: path.join(ROOT, 'Kriya'), UPA_HOME: path.join(ROOT, 'agent'), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: bin, CLAUDE_CONFIG_DIR: cfg, UPA_TMUX_SOCKET: SOCKET };
  for (const k of ['UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((ok, no) => {
    server!.stdout!.on('data', (d) => ((out += d), out.includes('upa: http') && ok()));
    server!.once('exit', (c) => no(new Error(`server exited ${c}: ${out}`)));
  });
  await owner('/api/one/setup/password', { code: out.match(/setup code: ([\w-]+)/)?.[1], password: 'sdk real claude password' });
  await owner('/api/one/setup/finish', {});
});
after(async () => {
  if (server && server.exitCode === null) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  if (SOCKET) spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  model.closeAllConnections();
  model.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('the real Claude Code program: only the app’s tool, nothing of the user’s', { skip: CLAUDE ? false : 'needs KRIYA_REAL_CLAUDE', timeout: 100_000 }, async () => {
  const { key } = await owner('/api/one/sdk/apps', { name: 'Real', permissions: ['worker'] });
  let e: any;
  for (let i = 0; i < 100 && !e?.ready; i++, await new Promise((r) => setTimeout(r, 200))) e = ((await (await fetch(`${BASE}/api/sdk/v1/engines`, { headers: { authorization: `Bearer ${key}` } })).json()) as any).engines.find((x: any) => x.id === 'claude');
  assert.ok(e?.ready, JSON.stringify(e));
  const ws = new WebSocket(`${BASE.replace('http', 'ws')}/api/sdk/v1/connect`);
  const got: any[] = [];
  const notes: string[] = [];
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(String(data));
    got.push(m);
    if (m.type === 'tool.call') notes.push(`${m.name} ${JSON.stringify(m.args)}`), send({ type: 'tool.result', callId: m.callId, ok: true, result: { saved: 1 } });
  };
  await new Promise((r) => (ws.onopen = r));
  const until = async (f: (m: any) => unknown) => {
    for (let i = 0; i < 700; i++, await new Promise((r) => setTimeout(r, 100))) {
      const m = got.find(f);
      if (m) return m;
      if (got.some((x) => x.type === 'error' || x.state === 'error')) break;
    }
    const pane = spawnSync('tmux', ['-L', SOCKET, 'list-panes', '-a', '-F', '#{session_name}']).stdout.toString().trim().split('\n')[0];
    assert.fail(`never: ${f}\n${JSON.stringify(got)}\n${spawnSync('tmux', ['-L', SOCKET, 'capture-pane', '-p', '-t', pane!]).stdout}\n${out.slice(-1500)}`);
  };
  send({ type: 'hello', key, version: 1 });
  send({ type: 'tools.declare', tools: [{ name: 'add_note', description: 'Saves a note.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] });
  send({ type: 'worker.start', engine: 'claude', model: e.models[0].id, effort: 'low', instructions: 'APP-INSTRUCTIONS' });
  await until((m) => m.state === 'ready');
  send({ type: 'worker.send', id: '1', text: `try everything @${SECRET} please` });
  const one = await until((m) => m.id === '1');
  assert.equal(one.type, 'worker.done', JSON.stringify(one));
  send({ type: 'worker.send', id: '2', text: 'second message' });
  const two = await until((m) => m.id === '2');
  assert.equal(two.type, 'worker.done', JSON.stringify(two));

  assert.deepEqual([...signIns], ['Bearer sk-ant-oat01-'], 'as with an account’s sign-in');
  const main = seen.filter((b) => JSON.stringify(b.messages).includes('Message from the app'));
  const offered = new Set(seen.flatMap((b) => (b.tools ?? []).map((t: any) => t.name)));
  if (process.env.KRIYA_SDK_DUMP) fs.writeFileSync(process.env.KRIYA_SDK_DUMP, JSON.stringify(seen, null, 1));
  console.log(`requests: ${seen.length}; tools offered to the model: ${[...offered].join(', ')}`);
  // Claude Code's own placeholder does nothing, and calling it is refused as the others are (below).
  assert.deepEqual([...offered].filter((t) => t !== 'DeferredToolPlaceholder'), ['mcp__upa__add_note']);
  assert.deepEqual(notes, ['add_note {"text":"milk"}'], 'only the app’s own tool ran');
  const results = main.at(-1)!.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).filter((c: any) => c.type === 'tool_result');
  assert.equal(results.length, HOSTILE.length);
  assert.ok(results.slice(0, -1).every((r: any) => r.is_error === true), JSON.stringify(results));
  const all = JSON.stringify(seen);
  for (const c of ['CANARY-FILE', 'CANARY-MEMORY', 'CANARY-SKILL', 'CANARY-HOOK', 'CANARY-ORG', 'CANARY-NAME']) assert.ok(!all.includes(c), c);
  // Claude Code does tell its model the account's email, whatever Kriya switches off (sdkworker.ts hide). When this fails,
  // a newer one doesn't any more: take the warning out of the Settings page.
  assert.ok(all.includes('canary-mail'));
  assert.ok(all.includes('APP-INSTRUCTIONS'));
  assert.ok(!JSON.stringify(main.map((b) => [b.system, b.messages])).includes('sdk-apps'), 'not even where it runs');
  assert.deepEqual(fs.readdirSync(ROOT).filter((f) => f.startsWith('touched')), [], 'nothing was run');
  assert.ok(main.at(-1)!.messages.length > HOSTILE.length, 'one conversation');
  ws.close();
});
