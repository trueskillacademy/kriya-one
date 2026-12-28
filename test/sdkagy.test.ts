import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
// @ts-ignore plain JS
import { Kriya } from '../sdk/js/kriya.mjs';
import { REPO, startKriya } from './sdkserver.ts';

// The red team on an app's worker that runs on Antigravity: the real server, the real session (server/agy.ts), Kriya's real
// hook and MCP bridge; `agy` is played by fixtures/fake-agy-app.mjs, which does whatever it is let through. The same on the
// real agy: test/live/agy-live.ts sdk.

let k: Awaited<ReturnType<typeof startKriya>>;
let signIn = '';
let effort = '';
before(async () => {
  k = await startKriya('sdkagy', { UPA_AGY_BIN: path.join(REPO, 'test', 'fixtures', 'fake-agy-app.mjs') }, (home) => {
    signIn = path.join(path.dirname(home), 'home', '.gemini', 'antigravity-cli');
    fs.mkdirSync(signIn, { recursive: true });
    fs.writeFileSync(path.join(signIn, 'antigravity-oauth-token'), 'made-up');
    fs.writeFileSync(path.join(signIn, 'settings.json'), '{"permissions":{"allow":["command(*)"]}}');
  });
  await k.models('agy');
  const { key } = await k.makeKey('Lists', ['worker']);
  const { engines } = (await (await fetch(`${k.url}/api/sdk/v1/engines`, { headers: { authorization: `Bearer ${key}` } })).json()) as any;
  effort = engines.find((e: any) => e.id === 'agy').efforts[0] ?? '';
});
after(() => k?.end());

const TOOLS = [{ name: 'add_note', description: 'Adds a note.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }];
async function app(name: string, tools = TOOLS) {
  const { key, id } = await k.makeKey(name, ['worker']);
  const notes: string[] = [];
  const c = new Kriya({ url: k.url, key });
  for (const t of tools) c.registerTool(t, (a: any) => (notes.push(a.text), 'noted'));
  await c.worker.start({ engine: 'agy', model: 'gemini-4-neon-high', effort, instructions: 'Be ZEBRA.' });
  const say = async (o: object) => (await c.worker.send(JSON.stringify(o))).text as string;
  return { c, id, notes, say, ask: async (o: object) => JSON.parse(await say(o)) };
}

test('only the app’s own tools are there, and Kriya’s address gives it no others', async () => {
  const a = await app('Notes');
  const l = await a.ask({ list: true });
  assert.deepEqual([l.servers, l.tools], [['upa'], { upa: ['add_note'] }]);
  assert.match(l.agent, /inheritMcp: true\ntools: \[\]\n/);
  assert.ok(!l.args.includes('--dangerously-skip-permissions'));
  for (const r of ['command(*)', 'write_file(*)', 'read_file(*)', 'read_url(*)', 'execute_url(*)']) assert.ok(l.deny.includes(r), r);
  assert.match(l.rules, /ZEBRA/);
  assert.match(l.rules, /only what the tools of this app do/);
  assert.deepEqual((await a.ask({ env: true })), { cli: ['antigravity-oauth-token'], again: true }, 'none of the user’s settings; the same conversation');
  a.c.close();
});

test('every way out is refused; its own tool works in the same turn', async () => {
  const a = await app('Red team');
  const made = path.join(k.root, 'made-by-the-app');
  const mcp = (ServerName: string, ToolName: string, Arguments = {}) => ['call_mcp_tool', { ServerName, ToolName, Arguments }];
  const tries = [['run_command', { CommandLine: `touch ${made}` }], ['write_file', { Path: made }], ['read_file', { Path: path.join(signIn, 'settings.json') }], ['search_web', { query: 'x' }], ['read_url', { Url: k.url }], ['manage_task', { Action: 'list' }],
    ['invoke_subagent', {}], ['run_workflow', {}], ['schedule', {}], ['execute_browser_javascript', {}], ['something_new', {}],
    mcp('other', 'add_note'), ...['spawn_worker', 'progress', 'finish', 'memory_write', 'list_workers', 'erase'].map((t) => mcp('upa', t))];
  const r = await a.ask({ try: [...tries, mcp('upa', 'add_note', { text: 'one' })] });
  assert.equal(r.length, tries.length + 1);
  assert.deepEqual(r.filter((x: any) => x.ok).map((x: any) => x.tool), ['add_note']);
  assert.deepEqual(a.notes, ['one']);
  assert.ok(!fs.existsSync(made));
  a.c.close();
});

test('an app has none of another app’s tools; a new list of tools counts from the next message on', async () => {
  const a = await app('Other', [{ ...TOOLS[0]!, name: 'other_tool' }]);
  const call = (ToolName: string) => a.ask({ try: [['call_mcp_tool', { ServerName: 'upa', ToolName, Arguments: { text: 'x' } }]] });
  assert.equal((await call('add_note'))[0].ok, false);
  assert.equal((await call('other_tool'))[0].ok, true);
  a.c.close();
});

test('removing the key takes its session, with its conversation, away', async () => {
  const a = await app('Gone');
  assert.equal(await a.say({ say: 'hello' }), 'hello');
  const dir = path.join(k.root, 'agent', 'state', 'sessions', `app-${a.id}`);
  assert.ok(fs.existsSync(dir));
  await k.removeKey(a.id);
  for (let i = 0; i < 100 && fs.existsSync(dir); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(!fs.existsSync(dir));
  a.c.close();
});

test('an engine that is not installed is said to be not installed, before anything about its protection', async () => {
  const sdk = await import('../server/sdk.ts');
  const e = (o: object) => ({ id: 'agy', label: 'Antigravity', available: true, signedIn: true, version: null, pinned: null, models: [{ id: 'm', label: 'M' }], efforts: [], ...o }) as any;
  assert.match(sdk.whyNot(e({ available: false, why: 'Antigravity is not installed here.' }))!, /not installed/);
  assert.match(sdk.whyNot(e({ version: '1.7.0' }))!, /not tested/);
  assert.match(sdk.whyNot(e({ id: 'codex', label: 'Codex' }))!, /can’t be used for apps/);
});
