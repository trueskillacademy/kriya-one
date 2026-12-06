import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

// The code-graph tool's MCP proxy (server/gortexproxy.mjs, 0.4.14 GX): with gortex down or slow, the sessions get a
// clear answer at once (never the 20 s `gortex mcp` takes to notice a dead daemon, never a start-up failure); with
// gortex up, every call goes through to `gortex mcp`.

const PROXY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'gortexproxy.mjs');
const ROOT = tmpDir('kriya-gxproxy-');
const HOME = path.join(ROOT, 'home');
const SOCK = path.join(HOME, '.gortex', 'cache', 'daemon.sock');
fs.mkdirSync(path.dirname(SOCK), { recursive: true });

// A fake `gortex mcp`: initialize, tools/list (two tools), tools/call: "echo" answers, "hang" never does, "die" exits.
const FAKE = path.join(ROOT, 'fake-gortex.mjs');
fs.writeFileSync(
  FAKE,
  `let b='';process.stdin.setEncoding('utf8');process.stdin.on('data',d=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i);b=b.slice(i+1);if(!l.trim())continue;const m=JSON.parse(l);const r=(x)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:x})+'\\n');
if(m.method==='initialize')r({protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'gortex',version:'fake'}});
else if(m.method==='tools/list')r({tools:[{name:'explore',inputSchema:{type:'object'}},{name:'search_symbols',inputSchema:{type:'object'}}]});
else if(m.method==='tools/call'){const n=m.params.name;if(n==='hang')continue;if(n==='die')process.exit(3);r({content:[{type:'text',text:'answer from gortex: '+n}]});}}});`,
);
const GX = path.join(ROOT, 'gortex');
fs.writeFileSync(GX, `#!/bin/sh\nshift\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });

let daemon: net.Server | null = null;
const daemonUp = () => new Promise<void>((r) => ((daemon = net.createServer((s) => s.end())), daemon.listen(SOCK, () => r())));
const daemonDown = () => new Promise<void>((r) => (daemon ? daemon.close(() => ((daemon = null), r())) : r()));

type Proxy = { p: ChildProcess; send: (m: object) => void; next: (id: unknown, ms?: number) => Promise<any>; notes: any[] };
const procs: ChildProcess[] = [];
function proxy(env: Record<string, string> = {}): Proxy {
  const p = spawn(process.execPath, [PROXY, GX, 'mcp', '--tools', 'nav'], { env: { PATH: process.env.PATH!, HOME, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  procs.push(p);
  const got: any[] = [];
  const notes: any[] = [];
  let buf = '';
  const waiters: (() => void)[] = [];
  p.stdout!.setEncoding('utf8');
  p.stdout!.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      (m.id === undefined ? notes : got).push(m);
      waiters.splice(0).forEach((w) => w());
    }
  });
  const next = (id: unknown, ms = 10_000) =>
    new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no answer to ${id} in ${ms} ms`)), ms);
      const look = () => {
        const i = got.findIndex((m) => m.id === id);
        if (i >= 0) return clearTimeout(t), resolve(got.splice(i, 1)[0]);
        waiters.push(look);
      };
      look();
    });
  return { p, send: (m) => p.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n'), next, notes };
}
const init = { method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } };
const timed = async <T>(f: () => Promise<T>) => {
  const t = Date.now();
  const r = await f();
  return { r, ms: Date.now() - t };
};

after(async () => {
  for (const p of procs) p.kill('SIGKILL');
  await daemonDown();
});

test('statusText: warming up, restarting after a memory kill, waiting for memory, off', async () => {
  const { statusText } = (await import(PROXY)) as { statusText: (s: unknown, now?: number) => string };
  const now = Date.parse('2026-12-06T10:00:00Z');
  assert.match(statusText({ state: 'starting', since: now - 12_000 }, now), /warming up \(started 12 s ago\).*Read\/Grep/);
  assert.match(statusText({ state: 'backoff', note: 'it was stopped after it used 3400 MB (limit 3072 MB)', nextTryAt: now + 60_000 }, now), /unavailable: it was stopped after it used 3400 MB \(limit 3072 MB\); Kriya restarts it at/);
  assert.match(statusText({ state: 'memory', nextTryAt: now }, now), /waiting for free memory/);
  assert.match(statusText({ state: 'off' }, now), /is off/);
  assert.match(statusText(null, now), /warming up or unavailable/);
});

test('gortex down: initialize, tools/list and a tool call all answer at once; the call says why, from the supervisor\'s state', async () => {
  await daemonDown();
  fs.writeFileSync(path.join(HOME, 'kriya-state.json'), JSON.stringify({ state: 'starting', since: Date.now() - 5000 }));
  const x = proxy();
  const a = await timed(async () => (x.send({ id: 1, ...init }), x.next(1)));
  assert.equal(a.r.result.serverInfo.name, 'code-graph');
  assert.ok(a.ms < 2000, `initialize took ${a.ms} ms`);
  x.send({ method: 'notifications/initialized' });
  x.send({ id: 2, method: 'tools/list' });
  const list = (await x.next(2)).result.tools.map((t: any) => t.name);
  assert.ok(list.includes('code_graph_status'));
  const c = await timed(async () => (x.send({ id: 3, method: 'tools/call', params: { name: 'explore', arguments: {} } }), x.next(3)));
  assert.equal(c.r.result.isError, true);
  assert.match(c.r.result.content[0].text, /warming up \(started \d+ s ago\)/);
  assert.ok(c.ms < 2000, `the call took ${c.ms} ms (it must be a few seconds at most)`);
  assert.ok(fs.existsSync(path.join(HOME, 'kriya-want')), 'it asks the supervisor to start gortex');
  x.p.kill();
});

test('gortex comes up during the session: its gortex mcp is started, initialize replayed, the call goes through and the tools change', async () => {
  await daemonDown();
  const x = proxy();
  x.send({ id: 1, ...init });
  await x.next(1);
  x.send({ method: 'notifications/initialized' });
  x.send({ id: 2, method: 'tools/list' });
  await x.next(2);
  await daemonUp();
  x.send({ id: 3, method: 'tools/call', params: { name: 'explore', arguments: {} } });
  const r = await x.next(3);
  assert.equal(r.result.content[0].text, 'answer from gortex: explore');
  assert.ok(x.notes.some((n) => n.method === 'notifications/tools/list_changed'), 'the client is told its tools changed');
  x.send({ id: 4, method: 'tools/list' });
  assert.deepEqual((await x.next(4)).result.tools.map((t: any) => t.name), ['explore', 'search_symbols']);
  assert.ok(fs.existsSync(path.join(HOME, 'kriya-tools.json')), 'the list is cached for the next session that starts while gortex is down');
  x.p.kill();
});

test('gortex up at start: everything goes through; a hung call answers "slow" after the timeout; a dying gortex answers at once', async () => {
  if (!daemon) await daemonUp();
  const x = proxy({ KRIYA_GORTEX_CALL_TIMEOUT_MS: '700' });
  x.send({ id: 1, ...init });
  assert.equal((await x.next(1)).result.serverInfo.name, 'gortex');
  x.send({ method: 'notifications/initialized' });
  x.send({ id: 2, method: 'tools/call', params: { name: 'search_symbols', arguments: {} } });
  assert.equal((await x.next(2)).result.content[0].text, 'answer from gortex: search_symbols');
  const h = await timed(async () => (x.send({ id: 3, method: 'tools/call', params: { name: 'hang', arguments: {} } }), x.next(3)));
  assert.match(h.r.result.content[0].text, /slow \(no answer in 1 s\)/);
  assert.ok(h.ms >= 600 && h.ms < 3000, `${h.ms} ms`);
  // A call in flight when gortex dies: answered at once, not after the timeout.
  const x2 = proxy({ KRIYA_GORTEX_CALL_TIMEOUT_MS: '30000' });
  x2.send({ id: 1, ...init });
  await x2.next(1);
  x2.send({ id: 2, method: 'tools/call', params: { name: 'die', arguments: {} } });
  const d = await timed(() => x2.next(2));
  assert.equal(d.r.result.isError, true);
  assert.ok(d.ms < 2000, `${d.ms} ms`);
  // gortex killed with the daemon gone: the next call answers "unavailable" within a few seconds, and the proxy lives on.
  await daemonDown();
  fs.writeFileSync(path.join(HOME, 'kriya-state.json'), JSON.stringify({ state: 'backoff', note: 'it stopped (exit 137)', nextTryAt: Date.now() + 30_000 }));
  const k = await timed(async () => (x2.send({ id: 3, method: 'tools/call', params: { name: 'explore', arguments: {} } }), x2.next(3)));
  assert.match(k.r.result.content[0].text, /unavailable: it stopped \(exit 137\); Kriya restarts it at/);
  assert.ok(k.ms < 2000, `${k.ms} ms`);
  assert.equal(x2.p.exitCode, null);
  x.p.kill();
  x2.p.kill();
});
