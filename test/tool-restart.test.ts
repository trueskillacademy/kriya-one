import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { after, before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// TL1 · reload_tools restarts the running server of a tool whose code or manifest changed, and only that one. Before, a
// session kept the tool's old server until the session itself was started again. The session's side is played here with
// the entry the engine is configured with (mcpServersFor); one test does it inside the real Linux guard.

const HOME = tmpDir('t2-tl1-');
const TOOLS = path.join(HOME, 'tools');
for (const k of Object.keys(process.env)) if (/^(KRIYA|UPA)_/.test(k) && !k.startsWith('KRIYA_TEST')) delete process.env[k];
Object.assign(process.env, { UPA_HOME: HOME, UPA_TOOLS: 'none', UPA_TOOL_CHECK_S: '10' });
const master = { session: 'master', role: 'master' as const, workerId: null };

/** A server that says its version and process, and has a call that answers only after `ms`. */
const code = (tag: string, extra = '') => `import readline from 'node:readline';
${extra}
const say = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') say({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'x', version: '${tag}' } } });
  if (m.method === 'tools/call') setTimeout(() => say({ id: m.id, result: { content: [{ type: 'text', text: '${tag} ' + process.pid }] } }), m.params.arguments.ms ?? 0);
});
`;
const put = (slug: string, file: string, text: string) => (fs.mkdirSync(path.join(TOOLS, slug), { recursive: true }), fs.writeFileSync(path.join(TOOLS, slug, file), text));
const manifest = (slug: string, more: object = {}) => put(slug, 'manifest.json', JSON.stringify({ slug, name: slug, description: 'd', mcp: { command: process.execPath, args: ['mcp.mjs'] }, ...more }));

let verbs: typeof import('../server/verbs.ts');
let tools: typeof import('../server/tools.ts');
let store: typeof import('../server/store.ts').store;
const reload = async () => (await verbs.callVerb('reload_tools', {}, master, 'mcp')) as { changes: { slug: string; result: string; reason?: string }[] };

const open: ChildProcess[] = [];
after(() => open.forEach((c) => c.kill('SIGKILL')));
async function session(slug: string, env: Record<string, string> = {}, wrap: (argv: string[]) => string[] = (a) => a) {
  const e = tools.mcpServersFor('tok', 'all')[slug] as { command: string; args: string[]; env: Record<string, string> };
  const argv = wrap([e.command, ...e.args]);
  const c = spawn(argv[0]!, argv.slice(1), { env: { PATH: process.env.PATH!, HOME, ...e.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  open.push(c);
  let err = '';
  c.stderr!.on('data', (d) => (err += d));
  const got: any[] = [];
  const waiting = new Map<unknown, (m: any) => void>();
  readline.createInterface({ input: c.stdout! }).on('line', (l) => {
    const m = JSON.parse(l);
    got.push(m);
    waiting.get(m.id)?.(m);
  });
  let id = 0;
  const rpc = (method: string, params: object) =>
    new Promise<any>((res, rej) => {
      const t = setTimeout(() => rej(new Error(`no answer to ${method}: ${err}`)), 25_000);
      waiting.set(++id, (m) => (clearTimeout(t), res(m)));
      c.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  c.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const call = async (ms = 0) => {
    const m = await rpc('tools/call', { name: 'x', arguments: { ms } });
    return { text: m.result?.content?.[0]?.text as string | undefined, isError: !!m.result?.isError };
  };
  return { c, got, init, call, exited: new Promise<number | null>((r) => c.on('exit', (x) => r(x))) };
}

before(async () => {
  for (const s of ['one', 'two']) (manifest(s), put(s, 'mcp.mjs', code('v1')));
  verbs = await import('../server/verbs.ts');
  tools = await import('../server/tools.ts');
  store = (await import('../server/store.ts')).store;
  store.load();
  tools.loadTools();
  await reload();
});

test('changed code: that tool\'s server is new at the next call, in the same session; the other keeps running', async () => {
  const [a, b] = [await session('one'), await session('two')];
  assert.equal(a.init.result.capabilities.tools.listChanged, true);
  const [a1, b1] = [(await a.call()).text!, (await b.call()).text!];
  assert.match(a1, /^v1 /);
  put('one', 'mcp.mjs', code('v2'));
  assert.equal((await a.call()).text, a1, 'not before reload_tools');
  assert.deepEqual((await reload()).changes, [{ slug: 'one', result: 'committed' }]);
  assert.match((await a.call()).text!, /^v2 /);
  assert.equal((await b.call()).text, b1, 'the same process');
  assert.equal(a.got.filter((m) => m.id === 1).length, 1, 'the session sees one initialize answer');
  assert.ok(a.got.some((m) => m.method === 'notifications/tools/list_changed'), 'it is told to look at the list again');
  assert.ok(!b.got.some((m) => m.method));
  await reload();
  const again = (await a.call()).text!;
  assert.equal((await a.call()).text, again, 'nothing changed: no restart');
  // Without a call, too: the old process does not stay.
  put('one', 'mcp.mjs', code('v3'));
  await reload();
  const told = a.got.filter((m) => m.method).length;
  for (let i = 0; i < 60 && a.got.filter((m) => m.method).length === told; i++) await new Promise((r) => setTimeout(r, 100));
  assert.throws(() => process.kill(Number(again.split(' ')[1]), 0));
});

test('a changed manifest (another start file) counts as well', async () => {
  const a = await session('one');
  put('one', 'other.mjs', code('other'));
  manifest('one', { mcp: { command: process.execPath, args: ['other.mjs'] } });
  await reload();
  assert.match((await a.call()).text!, /^other /);
  manifest('one');
  await reload();
});

test('a call in flight ends first; one that takes too long gets a plain error; a call made meanwhile waits for the new code', async () => {
  const a = await session('two');
  put('two', 'mcp.mjs', code('w2'));
  const running = a.call(4000);
  await reload();
  const meanwhile = a.call();
  assert.match((await running).text!, /^v1 /);
  assert.match((await meanwhile).text!, /^w2 /);

  const b = await session('two', { UPA_TOOL_DRAIN_S: '1' });
  put('two', 'mcp.mjs', code('w3'));
  const long = b.call(60_000);
  await reload();
  const r = await long;
  assert.equal(r.isError, true);
  assert.match(r.text!, /"two" was changed and restarted.*again/);
  assert.match((await b.call()).text!, /^w3 /);
});

test('the new code does not start: reload_tools says so and why, and the running server goes on', async () => {
  const a = await session('two');
  const was = (await a.call()).text!;
  put('two', 'mcp.mjs', 'throw new Error("no good");\n');
  const { changes } = await reload();
  assert.equal(changes[0]!.result, 'rolled back');
  assert.match(changes[0]!.reason!, /no good/);
  assert.equal((await a.call()).text, was);
});

test('it passes the check but does not start in the session: every call says so, until a good version comes', async () => {
  const a = await session('two', { IN_SESSION: '1' });
  put('two', 'mcp.mjs', code('x', 'if (process.env.IN_SESSION) throw new Error("not here");'));
  assert.equal((await reload()).changes[0]!.result, 'committed');
  for (let i = 0; i < 2; i++) {
    const r = await a.call();
    assert.equal(r.isError, true);
    assert.match(r.text!, /"two" was changed, and its new code does not start: .*not here/s);
  }
  put('two', 'mcp.mjs', code('w4'));
  await reload();
  assert.match((await a.call()).text!, /^w4 /);
});

test('a tool that does not start at all, or ends by itself, ends for the session as before', async () => {
  manifest('bad');
  put('bad', 'mcp.mjs', 'process.exit(7);\n');
  tools.loadTools();
  const e = tools.mcpServersFor('tok', 'all').bad as { command: string; args: string[]; env: Record<string, string> };
  const c = spawn(e.command, e.args, { env: { PATH: process.env.PATH!, ...e.env }, stdio: ['pipe', 'ignore', 'ignore'] });
  assert.equal(await new Promise((r) => c.on('exit', r)), 7);
  fs.rmSync(path.join(TOOLS, 'bad'), { recursive: true });
  tools.loadTools();
  // The session closes: the tool goes with it.
  const a = await session('one');
  const pid = Number((await a.call()).text!.split(' ')[1]);
  a.c.stdin!.end();
  await a.exited;
  assert.throws(() => process.kill(pid, 0));
});
