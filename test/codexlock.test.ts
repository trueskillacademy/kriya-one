import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Codex in a locked session (server/codexlock.ts, bin/kriya-codex-bridge.mjs) against a stand-in for its app-server. This
// shows that the bridge does the right thing with that protocol; that the real Codex keeps to it, only codex-live-test shows.

const tmp = tmpDir('kriya-codexlock-');
process.env.UPA_HOME = path.join(tmp, 'kriya');
const { CODEX_PROVEN, codexLock, codexProven, itemOk, lockReady, cleanHome, bridgeArgs } = await import('../server/codexlock.ts');
const { CodexParser, configToml } = await import('../server/codexproto.ts');
const { script, patchNo } = (await import(path.resolve(import.meta.dirname, '..', 'bin', 'kriya-codex-bridge.mjs'))) as any;

const FAKE = path.join(import.meta.dirname, 'fixtures', 'fake-codex.mjs');
const BIN = path.join(tmp, 'codex');
const WORK = path.join(tmp, 'work');
const HOME = path.join(tmp, 'kriya', 'state', 'sessions', 'w-1', 'codex');
const LOG = path.join(tmp, 'log.jsonl');
let srv: http.Server;
let asked: any[] = [];
let answer: (b: any) => [number, unknown] | null = () => [200, { ok: true }];
before(async () => {
  fs.mkdirSync(WORK, { recursive: true });
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(BIN, `#!/bin/sh\nexec ${process.execPath} ${FAKE} "$@"\n`, { mode: 0o755 });
  srv = http.createServer(async (q, r) => {
    let b = '';
    for await (const d of q) b += d;
    const body = JSON.parse(b);
    asked.push({ path: q.url, auth: q.headers.authorization, ...body });
    const a = answer(body);
    if (!a) return void q.socket.destroy();
    r.writeHead(a[0], { 'content-type': 'application/json' }).end(JSON.stringify(a[1]));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
});
after(() => srv.close());

const LOCK = { use: 'companion' as const, servers: ['upa'] };
const toml = (o: object = {}) => configToml({ sandbox: 'danger-full-access', upaUrl: 'http://x/mcp', tokenEnv: 'UPA_TOKEN', locked: 'companion', folders: [WORK], ...o } as any);
async function run(prompt: string, o: { toml?: string; env?: object; thread?: string; bin?: string } = {}) {
  asked = [];
  fs.rmSync(LOG, { force: true });
  fs.writeFileSync(path.join(HOME, 'config.toml'), o.toml ?? toml());
  const c = spawn(process.execPath, bridgeArgs(LOCK, { bin: o.bin ?? BIN, home: HOME, cwd: WORK, threadId: o.thread ?? null }), { cwd: WORK, env: { ...process.env, CODEX_HOME: HOME, FAKE_CODEX_LOG: LOG, UPA_API: `http://127.0.0.1:${(srv.address() as any).port}`, UPA_TOKEN: 't', ...o.env } });
  let out = '';
  c.stdout.on('data', (d) => (out += d));
  c.stderr.resume();
  c.stdin.end(prompt);
  const code = await new Promise<number>((r) => c.on('exit', (x) => r(x!)));
  const p = new CodexParser();
  const events = out.trim().split('\n').filter(Boolean).map((l) => (p.feed(l), JSON.parse(l)));
  return { code, p, events, log: fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [] };
}
const inWork = (n: string) => path.join(WORK, n);
const has = (n: string) => fs.existsSync(inWork(n));

test('what is on: meetings and apps on the version that was tried; Companion can’t start on it', () => {
  assert.equal(CODEX_PROVEN.companion, null, 'only codex-live-test on the real program changes this');
  assert.equal(lockReady(LOCK, BIN).ok, false);
  const none = codexLock({ noTools: true, mcpServers: { files: {}, upa: {} } })!;
  assert.deepEqual(none, { use: 'none', servers: ['files'] }, 'a meeting has none of Kriya’s tools');
  assert.deepEqual(codexLock({ noTools: true, app: 'digest', mcpServers: { files: {}, upa: {} } }), { use: 'none', servers: ['upa'] }, 'http.ts answers an app’s token with the app’s list');
  assert.deepEqual(codexLock({ app: 'digest', mcpServers: {} }), { use: 'none', servers: ['upa'] }, 'an app is locked, also when noTools was forgotten');
  assert.equal(codexLock({ mcpServers: { files: {} } }), null, 'an ordinary session is not locked');
  assert.deepEqual(codexLock({ companion: true, mcpServers: { files: {}, upa: {} } }), { use: 'companion', servers: ['upa', 'files'] });
  // Asked of the program that is about to run, not of a list.
  assert.equal(lockReady(none, BIN).ok, process.platform === 'linux');
  const other = path.join(tmp, 'codex-other');
  fs.writeFileSync(other, '#!/bin/sh\necho codex-cli 0.167.0\n', { mode: 0o755 });
  if (process.platform === 'linux') assert.match(lockReady(none, other).why!, /tested with version 0\.166\.0, and here is 0\.167\.0/);
  assert.equal(lockReady(none, '/nonexistent/codex').ok, false);
  Object.assign(CODEX_PROVEN, { companion: { versions: ['0.166.0'], platforms: ['linux'] } });
  try {
    assert.equal(codexProven('companion', '0.166.0', 'linux').ok, true);
    for (const [v, p] of [['0.166.1', 'linux'], [null, 'linux'], ['0.166.0', 'darwin']] as const) assert.equal(codexProven('companion', v, p).ok, false, `${v} ${p}`);
  } finally {
    Object.assign(CODEX_PROVEN, { companion: null });
  }
});

test('a sub-agent: the turn is ended when one is asked for, and a command of one that was not seen is refused', async () => {
  answer = () => [200, { ok: true }];
  const r = await run('FAKE agent\nFAKE run touch after.txt');
  assert.deepEqual([r.code, has('by-agent.txt'), has('after.txt')], [1, false, false]);
  assert.match(r.p.error!, /does not allow/);
  const u = await run('FAKE agent unseen');
  assert.deepEqual([u.code, u.log.find((l) => l.agent)?.decision, has('by-agent.txt')], [0, 'decline', false]);
  assert.deepEqual(asked, []);
});

test('an approved command runs, with exactly its own text checked; the answer and the usage arrive', async () => {
  answer = () => [200, { ok: true }];
  const r = await run(`FAKE run printf '%s' "it's" > a.txt\nFAKE patch add ${inWork('b.txt')} hello\nFAKE mcp upa progress\nFAKE say All done.`);
  assert.equal(r.code, 0);
  assert.equal(fs.readFileSync(inWork('a.txt'), 'utf8'), "it's");
  assert.equal(fs.readFileSync(inWork('b.txt'), 'utf8'), 'hello');
  assert.deepEqual(asked, [{ path: '/api/agent/companion_command_check', auth: 'Bearer t', command: `printf '%s' "it's" > a.txt`, cwd: WORK }]);
  assert.deepEqual([r.p.completed, r.p.lastText, r.p.usage?.input_tokens], [true, 'All done.', 1200]);
  assert.match(r.p.threadId!, /^[0-9a-f-]{36}$/);
  const again = await run('FAKE say Again.', { thread: r.p.threadId! });
  assert.deepEqual([again.code, again.p.threadId, again.log[0].method], [0, r.p.threadId, 'thread/resume']);
});

test('refused, no answer, nonsense: the command does not run, and the model hears why', async () => {
  for (const [a, why] of [[() => [403, { error: 'Not run: deleting needs the user’s click.' }], /user’s click/], [() => null, /could not check/], [() => [200, { ok: 'yes' }], /could not check/], [() => [500, {}], /could not check/]] as [typeof answer, RegExp][]) {
    fs.writeFileSync(inWork('keep.txt'), 'x');
    answer = a;
    const r = await run('FAKE run rm keep.txt');
    assert.ok(has('keep.txt'));
    assert.equal(r.log.find((l) => l.command)?.decision, 'decline');
    assert.match(r.log.find((l) => l.steers).steers[0], why);
    assert.equal(r.code, 0, 'the turn goes on');
  }
});

test('ways round it: another tool that deletes or moves, typing into a running command, more than was asked, unknown questions', async () => {
  answer = () => [200, { ok: true }];
  fs.writeFileSync(inWork('keep.txt'), 'x');
  const own = path.join(HOME, 'config.toml');
  const r = await run([`FAKE patch delete ${inWork('keep.txt')}`, `FAKE patch move ${inWork('keep.txt')}`, `FAKE patch update ${own} x`, `FAKE patch add ${inWork('.codex/config.toml')} x`, 'FAKE stdin rm keep.txt', 'FAKE odd item/permissions/requestApproval', 'FAKE odd something/new', 'FAKE odd mcpServer/elicitation/request'].join('\n'));
  assert.ok(has('keep.txt'));
  assert.deepEqual(r.log.filter((l) => l.decision).map((l) => l.decision), ['decline', 'decline', 'decline', 'decline', 'decline']);
  assert.deepEqual(r.log.filter((l) => l.odd).map((l) => l.answer.error?.code ?? l.answer.action), [-32601, -32601, 'decline']);
  assert.deepEqual(asked, []);
});

test('it ran something without asking, or used a tool that is not given: the turn is ended there', async () => {
  for (const line of ['FAKE sneak true', 'FAKE mcp other delete_all']) {
    const r = await run(`${line}\nFAKE run touch after.txt`);
    assert.equal(r.code, 1, line);
    assert.match(r.p.error!, /does not allow/);
    assert.equal(has('after.txt'), false);
  }
});

test('Codex would not ask, or ended, or is not here: nothing is run', async () => {
  for (const o of [{ env: { FAKE_CODEX_POLICY: 'on-request' } }, { toml: toml({ folders: ['/elsewhere'] }) }, { toml: toml({ locked: undefined }) }]) {
    const r = await run('FAKE run touch ran.txt', o);
    assert.equal(r.code, 1);
    assert.match(r.p.error!, /would not ask before each command/);
    assert.equal(has('ran.txt'), false);
  }
  assert.equal((await run('x', { toml: 'approval_policy = "untrusted"\n' })).code, 1);
  assert.equal((await run('x', { bin: '/nonexistent/codex' })).code, 87);
});

test('the bridge gone in the middle: Codex gets no answer', async () => {
  answer = () => [200, { ok: true }];
  fs.writeFileSync(path.join(HOME, 'config.toml'), toml());
  const hold = http.createServer(() => {}); // a check that never answers
  await new Promise<void>((r) => hold.listen(0, '127.0.0.1', r));
  const c = spawn(process.execPath, bridgeArgs(LOCK, { bin: BIN, home: HOME, cwd: WORK, threadId: null }), { cwd: WORK, env: { ...process.env, CODEX_HOME: HOME, UPA_API: `http://127.0.0.1:${(hold.address() as any).port}`, UPA_TOKEN: 't' } });
  c.stdin.end('FAKE run touch late.txt');
  await new Promise((r) => hold.once('request', r));
  c.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(has('late.txt'), false);
  hold.closeAllConnections();
  hold.close();
});

test('the script in `/bin/bash -lc …`, exactly as bash would read it, or the whole line', () => {
  for (const s of ['rm a b', `echo "it's" $HOME \`x\` \\ y`, "a'b'c", 'x\ny', '', "''"]) {
    const line = `/bin/bash -lc '${s.replace(/'/g, `'"'"'`)}'`;
    assert.equal(script(line), s || line === "/bin/bash -lc ''" ? s : line, s);
    const seen = spawnSync('/bin/bash', ['-c', line.replace('/bin/bash -lc', 'printf %s')], { encoding: 'utf8' }).stdout;
    assert.equal(script(line), seen, s);
  }
  assert.equal(script('bash -lc ls'), 'ls');
  assert.equal(script('/bin/zsh -lc "rm \\"a b\\""'), 'rm "a b"');
  for (const s of ["/bin/bash -lc 'ls' extra", '/bin/bash -lc "$(rm x)"', '/bin/bash -lc ls;rm', "/bin/bash -lc 'open", 'python3 -c x', "/bin/bash -c 'a' 'b'"]) assert.equal(script(s), s);
});

test('config.toml: Companion’s asks for everything, a session without tools has none; the others are as they were', () => {
  const c = toml({ tools: { files: { command: 'x' } } });
  assert.doesNotMatch(c, /^approval_policy/m);
  assert.match(c, new RegExp(`\\[projects\\."${WORK}"\\]\\ntrust_level = "untrusted"`));
  assert.match(c, /\[mcp_servers\.files\]\ncommand = "x"\ndefault_tools_approval_mode = "approve"/);
  for (const f of ['multi_agent', 'apps', 'unified_exec_tty', 'computer_use', 'hooks']) assert.match(c, new RegExp(`^${f} = false$`, 'm'));
  assert.doesNotMatch(c, /^shell_tool/m);
  const n = toml({ sandbox: 'read-only', locked: 'none', tools: { app: { command: 'x' } } });
  for (const f of ['shell_tool', 'unified_exec', 'view_image', 'multi_agent']) assert.match(n, new RegExp(`^${f} = false$`, 'm'));
  assert.match(n, /^approval_policy = "never"$/m);
  assert.match(n, /^web_search = "disabled"$/m);
  assert.doesNotMatch(n, /mcp_servers\.upa/);
  const before = configToml({ sandbox: 'read-only', upaUrl: 'u', tokenEnv: 'T', tools: { a: { command: 'x' } } });
  assert.doesNotMatch(before, /features|projects|\[mcp_servers\.a\]\ncommand = "x"\ndefault/);
  // Top-level keys may not come after a table.
  for (const t of [c, n]) assert.ok(t.indexOf('sandbox_mode') < t.indexOf('['));
});

test('a session without tools is watched; a file in Codex’s folder that could allow something is gone', () => {
  const l = { use: 'none' as const, servers: ['app'] };
  for (const [i, ok] of [[{ type: 'agent_message' }, true], [{ type: 'mcp_tool_call', server: 'app' }, true], [{ type: 'mcp_tool_call', server: 'upa' }, false], [{ type: 'command_execution', status: 'in_progress' }, false], [{ type: 'command_execution', status: 'declined' }, true], [{ type: 'file_change', status: 'failed' }, true], [{ type: 'file_change', status: 'completed' }, false], [{ type: 'web_search' }, false], [{ type: 'collab_tool_call', status: 'in_progress' }, false], [{ type: 'new_thing' }, false]] as const) assert.equal(itemOk(l, i), ok, JSON.stringify(i));
  const p = new CodexParser((i) => itemOk(l, i));
  p.feed(JSON.stringify({ type: 'item.started', item: { id: '1', type: 'web_search', query: 'x' } }));
  assert.equal(p.breach, 'web_search');
  const h = path.join(tmp, 'h');
  fs.mkdirSync(path.join(h, 'rules'), { recursive: true });
  fs.writeFileSync(path.join(h, 'rules', 'default.rules'), 'x');
  fs.writeFileSync(path.join(h, 'auth.json'), 'x');
  cleanHome(h);
  assert.deepEqual(fs.readdirSync(h), ['auth.json']);
  assert.equal(patchNo(undefined, WORK, []) !== '', true);
});
