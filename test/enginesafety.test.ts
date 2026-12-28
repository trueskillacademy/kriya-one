import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Which engine may be used where (server/enginesafety.ts), and Antigravity's locked session (server/agylock.ts,
// bin/kriya-agy-hook.mjs): the rules, without the real program. The tries on the real one: agy-live-test.
const tmp = tmpDir('safety-');
process.env.UPA_HOME = path.join(tmp, 'kriya');
const { CODEX_PROVEN } = await import('../server/codexlock.ts');
const { safeFor, safeEngine } = await import('../server/enginesafety.ts');
const { agyLockFor, lockSettings, agentFile, agyProven, hooksJson, prepareLocked, seenOk } = await import('../server/agylock.ts');
const { AgyParser, mcpConfig, turnScript } = await import('../server/agyproto.ts');
const USES = ['companion', 'meeting', 'sdk-app'] as const;
const linux = { platform: 'linux' as const };

test('Claude Code and the local model everywhere; what is unknown, nowhere', () => {
  for (const u of USES) for (const h of ['claude', 'local']) assert.deepEqual(safeFor(h, u), { ok: true });
  for (const u of USES) for (const h of ['opencode', 'pi', 'qwen', 'nonsense', '', 'constructor']) {
    const s = safeFor(h, u);
    assert.deepEqual([s.ok, !!s.why], [false, true], h);
    assert.doesNotMatch(s.why!, /Claude/, h);
  }
  for (const u of ['', 'toString', 'admin']) assert.equal(safeFor('claude', u as any).ok, false);
});

test('Codex: only with the version and on the system it was tried on', async () => {
  const { codexSeen } = await import('../server/codexlock.ts');
  assert.deepEqual(CODEX_PROVEN, { companion: { versions: ['0.166.0'], platforms: ['linux'] }, meeting: { versions: ['0.166.0'], platforms: ['linux'] }, 'sdk-app': { versions: ['0.166.0'], platforms: ['linux'] } }, 'only codex-live-test on the real program changes this');
  assert.deepEqual(USES.map((u) => safeFor('codex', u, { version: '0.166.0', ...linux }).ok), [true, true, true]);
  for (const [u, name] of [['companion', 'Companion'], ['meeting', 'meetings'], ['sdk-app', 'apps']] as const) {
    const no = (o: object) => safeFor('codex', u, { version: '0.166.0', ...linux, ...o });
    for (const version of ['0.166.1', '0.165.0', '1.0.0']) assert.equal(no({ version }).why, `Codex can’t be used for ${name} yet: its protection was tested with version 0.166.0, and here is ${version}.`);
    for (const platform of ['darwin', 'win32']) assert.equal(no({ platform }).why, `Codex can’t be used for ${name} yet: its protection was not tested on this kind of computer.`);
    assert.match(no({ version: null }).why!, /does not know yet which version/);
    // Kriya's list says the pinned version also when Codex gave no answer: only what the program itself said counts.
    const listed = { id: 'codex', version: '0.166.0', pinned: '0.166.0' };
    assert.equal(safeEngine(listed, u).ok, false);
    codexSeen('0.166.0');
    assert.equal(safeEngine(listed, u).ok, process.platform === 'linux');
    codexSeen(null);
  }
});

test('Antigravity: only the line its protection was tried on, only where it was tried', () => {
  for (const u of USES) {
    assert.equal(safeFor('agy', u, { version: '1.6.4', ...linux }).ok, true);
    assert.equal(safeFor('agy', u, { version: '1.6.12', ...linux }).ok, true);
    for (const v of ['1.6.3', '1.5.30', '0.9.9', '1.7.0', '2.0.0', null, '', 'x', '1.6', '1.6.4-beta']) assert.equal(safeFor('agy', u, { version: v, ...linux }).ok, false, String(v));
    for (const platform of ['darwin', 'win32'] as const) assert.equal(safeFor('agy', u, { version: '1.6.4', platform }).ok, false);
    assert.equal(safeFor('agy', u).ok, false, 'not looked at yet');
  }
  assert.match(agyProven('1.5.30', 'linux').why!, /1\.6\.4 or newer/);
  assert.match(agyProven('1.7.0', 'linux').why!, /not tested/);
  assert.equal(safeEngine({ id: 'agy', version: '1.6.4', pinned: '1.6.4' }, 'meeting').ok, false, 'a pin is not what is installed');
});

// ---------------------------------------------------------------- the hook

let answer: { status: number; body: unknown } | 'hang' = { status: 200, body: { ok: true } };
const asked: any[] = [];
const srv = http.createServer(async (req, res) => {
  let b = '';
  for await (const c of req) b += c;
  asked.push({ url: req.url, auth: req.headers.authorization, ...JSON.parse(b) });
  if (answer !== 'hang') res.writeHead(answer.status, { 'content-type': 'application/json' }).end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
after(() => (srv.closeAllConnections(), srv.close()));
const API = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
const own = path.join(tmp, 'state', 'w-1', 'agy');
const state = [path.join(tmp, 'state')];
const work = path.join(tmp, 'work');
for (const d of [path.join(own, '.gemini', 'config'), path.join(own, '.gemini', 'antigravity-cli', 'mcp'), work]) fs.mkdirSync(d, { recursive: true });

function hook(use: 'companion' | 'none', name: string, args: object, o: { servers?: string[]; api?: string; raw?: string } = {}): Promise<any> {
  const cmd = JSON.parse(hooksJson({ use, servers: o.servers ?? [] }, own, state)).kriya.PreToolUse[0].hooks[0].command;
  return new Promise((resolve) => {
    const c = spawn('/bin/sh', ['-c', cmd], { env: { PATH: process.env.PATH, UPA_API: o.api ?? API, UPA_TOKEN: 'tok' }, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.on('exit', () => resolve(out ? JSON.parse(out) : null));
    c.stdin.end(o.raw ?? JSON.stringify({ toolCall: { name, args }, cwd: work }));
  });
}
const yes = async (...a: Parameters<typeof hook>) => assert.equal((await hook(...a)).decision, 'auto_approve', JSON.stringify(a));
const no = async (...a: Parameters<typeof hook>) => {
  const r = await hook(...a);
  assert.deepEqual([r.decision, !!r.reason], ['deny', true], JSON.stringify(a));
  return r.reason as string;
};

test('the hook, Companion: a command only after Kriya said yes to exactly it, with nothing to read from', async () => {
  answer = { status: 200, body: { ok: true } };
  const r = await hook('companion', 'run_command', { CommandLine: 'ls; echo x', Cwd: '/some' });
  assert.deepEqual(r, { decision: 'auto_approve', overwrite: { CommandLine: 'exec </dev/null\nls; echo x', BypassSandbox: true } });
  assert.deepEqual(asked.at(-1), { url: '/api/agent/companion_command_check', auth: 'Bearer tok', command: 'ls; echo x', cwd: '/some' });
  answer = { status: 403, body: { error: 'Not run: ask first.' } };
  assert.equal(await no('companion', 'run_command', { CommandLine: 'rm x' }), 'Not run: ask first.');
  for (const a of [{ status: 500, body: {} }, { status: 200, body: 'nonsense' }, { status: 200, body: {} }, { status: 204, body: '' }]) (answer = a), await no('companion', 'run_command', { CommandLine: 'ls' });
  answer = { status: 200, body: { ok: true } };
  await no('companion', 'run_command', { CommandLine: 'ls' }, { api: 'http://127.0.0.1:1' });
  for (const CommandLine of ['sh </dev/tty', 'sh < /dev/pts/3', 'sh </dev/"tty"', 'cat /proc/self/fd/0 | sh', '', undefined, 5]) await no('companion', 'run_command', { CommandLine });
});

test('the hook, Companion: files, tasks, tools; Kriya’s own files and agy’s settings stay closed', async () => {
  answer = { status: 200, body: { ok: true } };
  await yes('companion', 'write_file', { Path: path.join(work, 'a.txt') });
  await yes('companion', 'read_file', { Path: '/etc/hostname' });
  await yes('companion', 'read_file', { Path: path.join(own, '.gemini', 'antigravity-cli', 'mcp', 'x.json') });
  fs.symlinkSync(path.join(tmp, 'state'), path.join(work, 'link'));
  for (const Path of [path.join(own, '.gemini', 'config', 'hooks.json'), path.join(work, 'link', 'w-1', 'agy', 'x'), path.join(work, '.agents', 'hooks.json'), path.join(work, 'x', '..', '.gemini', 'y'), 'relative.txt', undefined]) await no('companion', 'write_file', { Path });
  await no('companion', 'read_file', { Path: path.join(own, '.gemini', 'antigravity-cli', 'antigravity-oauth-token') });
  await yes('companion', 'manage_task', { Action: 'kill', TaskId: 't' });
  await no('companion', 'manage_task', { Action: 'send_input', Input: 'rm x\n', TaskId: 't' });
  await no('companion', 'manage_task', { Action: 'status', Input: 'rm x\n', TaskId: 't' });
  await yes('companion', 'call_mcp_tool', { ServerName: 'upa', ToolName: 'progress' }, { servers: ['upa'] });
  await no('companion', 'call_mcp_tool', { ServerName: 'other', ToolName: 'x' }, { servers: ['upa'] });
  for (const t of ['invoke_subagent', 'define_subagent', 'run_workflow', 'swarm', 'schedule', 'browser_input', 'execute_browser_javascript', 'something_new', '']) await no('companion', t, {});
  await no('companion', 'run_command', {}, { raw: '{broken' });
});

test('the hook, no tools of its own: only the given servers’ tools', async () => {
  answer = { status: 200, body: { ok: true } };
  for (const [t, a] of [['run_command', { CommandLine: 'ls' }], ['read_file', { Path: '/etc/hostname' }], ['write_file', { Path: path.join(work, 'b') }], ['search_web', { query: 'x' }], ['manage_task', { Action: 'list' }], ['call_mcp_tool', { ServerName: 'upa', ToolName: 'x' }]] as const) await no('none', t, a);
  await yes('none', 'call_mcp_tool', { ServerName: 'app', ToolName: 'show' }, { servers: ['app'] });
  await no('none', 'call_mcp_tool', { ServerName: 'upa', ToolName: 'x' }, { servers: ['app'] });
});

// ---------------------------------------------------------------- the session

test('which servers a session on Antigravity may call: an app’s worker, only the address that gives it the app’s tools', () => {
  const spec = { mcpServers: { x: {}, upa: {}, 'bad name': {} } };
  assert.equal(agyLockFor(spec), null, 'an ordinary session is not locked');
  assert.deepEqual(agyLockFor({ ...spec, companion: true }), { use: 'companion', servers: ['upa', 'x'] });
  assert.deepEqual(agyLockFor({ ...spec, noTools: true }), { use: 'none', servers: ['x'] }, 'a meeting has none of Kriya’s');
  assert.deepEqual(agyLockFor({ ...spec, noTools: true, app: 'digest' }), { use: 'none', servers: ['upa'] }, 'http.ts answers an app’s token with the app’s list');
  assert.deepEqual(agyLockFor({ ...spec, app: 'digest' }), { use: 'none', servers: ['upa'] }, 'an app is locked, also when noTools was forgotten');
});

test('a locked session’s home: the sign-in alone, and nothing a command left in agy’s settings', () => {
  const realHome = path.join(tmp, 'real');
  const cli = path.join(realHome, '.gemini', 'antigravity-cli');
  fs.mkdirSync(cli, { recursive: true });
  for (const n of ['antigravity-oauth-token', 'installation_id', 'settings.json', 'csrf-oauth-token']) fs.writeFileSync(path.join(cli, n), n);
  fs.writeFileSync(path.join(realHome, '.gemini', 'settings.json'), '{}');
  const home = path.join(tmp, 'state', 'w-2', 'agy');
  const g = path.join(home, '.gemini');
  fs.mkdirSync(path.join(g, 'config', 'plugins'), { recursive: true });
  fs.symlinkSync(cli, path.join(g, 'antigravity-cli')); // as an unlocked turn leaves it
  fs.symlinkSync(path.join(realHome, '.gemini', 'settings.json'), path.join(g, 'settings.json'));
  for (let i = 0; i < 2; i++) {
    prepareLocked({ use: 'companion', servers: ['upa'] }, home, realHome);
    assert.deepEqual(fs.readdirSync(path.join(g, 'antigravity-cli')).sort(), ['antigravity-oauth-token', 'installation_id']);
    assert.deepEqual(fs.readdirSync(g).sort(), ['antigravity-cli', 'config']);
    assert.deepEqual(fs.readdirSync(path.join(g, 'config')).sort(), ['agents', 'hooks.json']);
    assert.deepEqual(fs.readdirSync(path.join(g, 'config', 'agents')), ['kriya-companion.md']);
    // What a command could have put there.
    fs.writeFileSync(path.join(g, 'antigravity-cli', 'settings.json'), '{"permissions":{"allow":["command(*)"]}}');
    fs.writeFileSync(path.join(g, 'config', 'agents', 'other.md'), 'x');
    fs.writeFileSync(path.join(g, 'config', 'hooks.json'), '{}');
  }
  assert.equal(fs.readFileSync(path.join(cli, 'settings.json'), 'utf8'), 'settings.json', 'the user’s own stays');
  assert.match(agentFile({ use: 'none', servers: [] }), /inheritMcp: false\ntools: \[\]\n/);
});

test('the turn: agy’s own permission checks on, none of the user’s settings; Kriya’s verbs only where they belong', () => {
  const t = { bin: '/opt/agy', dir: '/d', cwd: '/w', realHome: '/h', conversationId: null, install: false };
  const locked = turnScript({ ...t, agent: 'kriya-no-tools', settings: lockSettings({ use: 'none', servers: ['app'] }) });
  assert.match(locked, /--agent 'kriya-no-tools' --settings '\{/);
  // agy's own "auto" mode lets commands run unasked: every locked turn says which mode, whatever the default is.
  const none = JSON.parse(lockSettings({ use: 'none', servers: ['app'] }));
  assert.deepEqual([none.agentMode, none.toolPermission, none.permissions.allow], ['', 'request-review', undefined]);
  assert.equal(JSON.parse(lockSettings({ use: 'none', servers: [] })).toolPermission, 'strict');
  for (const r of ['command(*)', 'write_file(*)', 'read_file(*)', 'read_url(*)', 'execute_url(*)']) assert.ok(none.permissions.deny.includes(r), r);
  assert.deepEqual(JSON.parse(lockSettings({ use: 'companion', servers: ['upa'] })), { agentMode: '', toolPermission: 'request-review', enableTerminalSandbox: false });
  assert.doesNotMatch(locked, /dangerously|'\/h'\/\.gemini\/\[/);
  assert.match(turnScript(t), /--dangerously-skip-permissions/, 'every other session as before');
  assert.deepEqual(JSON.parse(mcpConfig({ upaUrl: 'u', token: 't', noUpa: true, tools: { app: { command: 'x' } } })), { mcpServers: { app: { command: 'x' } } });
});

test('a turn is over when agy runs without its checks, or a tool that isn’t on the list worked', () => {
  const lock = { use: 'none' as const, servers: ['app'] };
  const p = () => new AgyParser({ mode: 'strict', allowed: (t) => seenOk(lock, t) });
  const init = (mode: unknown) => JSON.stringify({ event: 'init', init: { permission_mode: mode } });
  const tool = (name: string, state: string, parameters: object = {}) => JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'tool', state, tool_name: name, tool_info: { name, parameters } } });
  for (const [lines, bad] of [
    [[init('strict')], false], [[init('request-review')], true], [[init('always-proceed')], true], [[init(undefined)], true],
    [[tool('run_command', 'ACTIVE'), tool('run_command', 'ERROR')], false], [[tool('run_command', 'DONE')], true], [[tool('read_file', 'DONE')], true],
    [[tool('call_mcp_tool', 'DONE', { ServerName: 'app', ToolName: 'show' })], false], [[tool('call_mcp_tool', 'DONE', { ServerName: 'upa', ToolName: 'finish' })], true],
  ] as const) {
    const x = p();
    for (const l of lines) x.feed(l);
    assert.equal(!!x.breach, bad, JSON.stringify(lines));
  }
  const free = new AgyParser();
  free.feed(init('always-proceed'));
  assert.equal(free.breach, null, 'an ordinary session');
});
