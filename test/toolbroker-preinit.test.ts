import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// 0.5.13: a client that speaks the newer MCP protocol (2026-07-28) asks `server/discover` BEFORE `initialize`, and falls
// back to `initialize` when the server doesn't know it. The lazy tool broker (server/toolbroker.ts) started the tool
// without a handshake for that request, and then refused the `initialize` that followed ("initialize returned no
// result"). With no valid entry in state/tool-mcp-cache.json (a new install, every update) no built-in tool connected,
// and the entry, written only after a good start, never came.

const ROOT = tmpDir('kriya-preinit-');
process.env.UPA_HOME = path.join(ROOT, 'agent');
process.env.UPA_TOOLS = 'none';
delete process.env.UPA_SESSION_USER;
delete process.env.KRIYA_TOOL_LAZY;

const TOKEN = 'preinit-tok';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function gone(pids: number[], ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end && pids.some(pidAlive); ) await sleep(25);
  return pids.filter(pidAlive);
}

// A strict server: it logs what it is asked, knows no `server/discover`, and runs no tool before the whole handshake.
const toolDir = path.join(ROOT, 'strict-tool');
fs.mkdirSync(toolDir, { recursive: true });
const script = path.join(toolDir, 'mcp.mjs');
fs.writeFileSync(
  script,
  `import fs from 'node:fs';
const log = (s) => fs.appendFileSync(process.env.STRICT_LOG, process.pid + ' ' + s + '\\n');
log('start');
let init = 0, ready = false, buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    log(m.method ?? 'answer');
    const say = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...o }) + '\\n');
    if (m.method === 'initialize') {
      init++;
      setTimeout(() => say({ result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'strict', version: '1' } } }), 80);
    } else if (m.method === 'notifications/initialized') ready = init === 1;
    else if (m.id === undefined) continue;
    else if (m.method === 'ping') say({ result: {} });
    else if (m.method === 'tools/list') say({ result: { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] } });
    else if (m.method === 'tools/call') say({ result: ready ? { content: [{ type: 'text', text: 'echo:' + m.params.arguments.v }] } : { content: [{ type: 'text', text: 'not initialized' }], isError: true } });
    else say({ error: { code: -32601, message: 'Method not found' } });
  }
});
process.stdin.on('end', () => process.exit(0));
`,
);

const DISCOVER = { id: 'server-discover-probe-1', method: 'server/discover', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } };
const INIT = { id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'preinit-test', version: '1' } } };
const INITED = { method: 'notifications/initialized' };
const LIST = { id: 1, method: 'tools/list', params: {} };
const call = (id: number, v = 'hi') => ({ id, method: 'tools/call', params: { name: 'echo', arguments: { v } } });

type Conn = { send: (...m: object[]) => void; next: (id: unknown) => Promise<any>; close: () => void };

describe('a request before initialize, through the tool broker', () => {
  let srv: http.Server;
  let port = 0;
  let n = 0;

  before(async () => {
    const tb = await import('../server/toolbroker.ts');
    port = await freePort(1);
    srv = http.createServer((_q, r) => r.writeHead(404).end());
    // The slug names the case: every case has its own home, so its own cache file.
    srv.on('upgrade', (req, sock, head) =>
      tb.upgrade(req, sock, head, (_t, slug) => ({
        command: process.execPath,
        args: [script],
        env: { UPA_HOME: path.join(ROOT, slug), UPA_TOOL_DIR: toolDir, STRICT_LOG: path.join(ROOT, `${slug}.log`), ...(slug.endsWith('-ro') ? { UPA_UNTRUSTED: '1' } : {}) },
        cwd: toolDir,
      })),
    );
    await new Promise<void>((r) => srv.listen(port, '127.0.0.1', () => r()));
  });
  after(() => {
    srv?.closeAllConnections?.();
    srv?.close();
  });

  const fresh = (suffix = '') => `case${++n}${suffix}`;
  const cacheFile = (slug: string) => path.join(ROOT, slug, 'state', 'tool-mcp-cache.json');
  const log = (slug: string) => {
    try {
      return fs
        .readFileSync(path.join(ROOT, `${slug}.log`), 'utf8')
        .trim()
        .split('\n')
        .map((l) => ({ pid: Number(l.split(' ')[0]), what: l.split(' ')[1]! }));
    } catch {
      return [];
    }
  };
  const starts = (slug: string) => log(slug).filter((l) => l.what === 'start').map((l) => l.pid);

  const connect = (slug: string) =>
    new Promise<Conn>((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1');
      const got: any[] = [];
      let look = () => {};
      let up = false;
      let buf = '';
      sock.setEncoding('utf8');
      sock.on('error', reject);
      sock.on('data', (d) => {
        buf += d;
        if (!up) {
          const at = buf.indexOf('\r\n\r\n');
          if (at < 0) return;
          if (!buf.startsWith('HTTP/1.1 101')) return reject(new Error(buf));
          up = true;
          buf = buf.slice(at + 4);
          resolve({
            send: (...m) => void sock.write(m.map((x) => JSON.stringify({ jsonrpc: '2.0', ...x }) + '\n').join('')),
            next: (id) =>
              new Promise((res, rej) => {
                const t = setTimeout(() => rej(new Error(`no answer to ${JSON.stringify(id)}`)), 10_000);
                look = () => {
                  const i = got.findIndex((x) => x.id === id);
                  if (i < 0) return;
                  clearTimeout(t);
                  look = () => {};
                  res(got.splice(i, 1)[0]);
                };
                look();
              }),
            close: () => sock.destroy(),
          });
        }
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (line) got.push(JSON.parse(line));
        }
        look();
      });
      sock.write(`GET /api/tool-mcp/${slug} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: kriya-mcp-stdio\r\nAuthorization: Bearer ${TOKEN}\r\n\r\n`);
    });

  /** What a session does: (probe,) initialize, initialized, tools/list. */
  async function session(c: Conn, first: object[], oneChunk: boolean) {
    const ids = first.map((m) => (m as { id: unknown }).id);
    const early: any[] = [];
    if (oneChunk) c.send(...first, INIT);
    else
      for (const [i, m] of first.entries()) {
        c.send(m);
        early.push(await c.next(ids[i]));
      }
    if (oneChunk) for (const id of ids) early.push(await c.next(id));
    else c.send(INIT);
    const init = await c.next(0);
    assert.equal(init.error, undefined, `initialize was refused: ${JSON.stringify(init.error)}`);
    assert.equal(init.result?.serverInfo?.name, 'strict');
    c.send(INITED, LIST);
    assert.deepEqual((await c.next(1)).result?.tools?.map((t: any) => t.name), ['echo']);
    return early;
  }

  /** A valid cache entry, made as a session of an older client makes it (initialize first). */
  async function fillCache(slug: string) {
    const c = await connect(slug);
    await session(c, [], false);
    c.close();
    assert.deepEqual(await gone(starts(slug)), []);
    assert.ok(fs.existsSync(cacheFile(slug)));
  }

  for (const oneChunk of [false, true])
    for (const cache of ['empty', 'outdated', 'valid'] as const)
      test(`server/discover, then initialize, tools/list and a call; ${cache} cache; ${oneChunk ? 'in one chunk' : 'separately'}`, async () => {
        const slug = fresh();
        if (cache === 'valid') await fillCache(slug);
        if (cache === 'outdated') {
          fs.mkdirSync(path.dirname(cacheFile(slug)), { recursive: true });
          fs.writeFileSync(
            cacheFile(slug),
            JSON.stringify({ [`${slug}:rw`]: { fp: 'the version before', init: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'old', version: '0' } }, tools: { tools: [{ name: 'old' }] }, at: 1 } }),
          );
        }
        const before = starts(slug).length;
        const c = await connect(slug);
        try {
          const [probe] = await session(c, [DISCOVER], oneChunk);
          assert.equal(probe.error?.code, -32601, `server/discover: "method not found" makes the client fall back to initialize, got ${JSON.stringify(probe)}`);
          assert.equal(starts(slug).length - before, cache === 'valid' ? 0 : 1, 'server/discover itself starts no tool');
          // Lazy: connected, and no tool process stays without a call.
          assert.deepEqual(await gone(starts(slug)), [], 'no tool process stays after connecting without a call');
          const saved = JSON.parse(fs.readFileSync(cacheFile(slug), 'utf8'))[`${slug}:rw`];
          assert.equal(saved.init.serverInfo.name, 'strict', 'the cache heals');
          c.send(call(2));
          assert.equal((await c.next(2)).result?.content?.[0]?.text, 'echo:hi');
        } finally {
          c.close();
        }
        assert.deepEqual(await gone(starts(slug)), []);
      });

  test('the untrusted (read-only) copy of a tool: the same', async () => {
    const slug = fresh('-ro');
    const c = await connect(slug);
    try {
      const [probe] = await session(c, [DISCOVER], false);
      assert.equal(probe.error?.code, -32601);
      assert.ok(JSON.parse(fs.readFileSync(cacheFile(slug), 'utf8'))[`${slug}:ro`]);
    } finally {
      c.close();
    }
  });

  test('an unknown request and a ping before initialize start no tool; ping is answered', async () => {
    const slug = fresh();
    const c = await connect(slug);
    try {
      c.send({ id: 'p', method: 'ping' });
      assert.deepEqual((await c.next('p')).result, {});
      c.send({ id: 'x', method: 'no/such/method', params: {} });
      assert.equal((await c.next('x')).error?.code, -32601);
      await sleep(200);
      assert.deepEqual(starts(slug), []);
      await session(c, [], false);
    } finally {
      c.close();
    }
  });

  for (const cache of ['empty', 'valid'] as const)
    test(`a tool that already runs without a handshake gets it with the client's initialize; ${cache} cache`, async () => {
      const slug = fresh();
      if (cache === 'valid') await fillCache(slug);
      const before = starts(slug).length;
      const c = await connect(slug);
      try {
        // MCP's own methods are not "unknown": the tool answers them itself (here: it wants the handshake first).
        c.send(call(7));
        assert.equal((await c.next(7)).result?.content?.[0]?.text, 'not initialized');
        await session(c, [], false);
        c.send(call(8));
        assert.equal((await c.next(8)).result?.content?.[0]?.text, 'echo:hi');
        assert.equal(starts(slug).length - before, 1, 'the same process, not a second one');
        const pid = starts(slug).at(-1);
        assert.equal(log(slug).filter((l) => l.pid === pid && l.what === 'initialize').length, 1, 'one handshake');
      } finally {
        c.close();
      }
    });

  test('tools/list before initialize, both in one chunk: both are answered', async () => {
    const slug = fresh();
    const c = await connect(slug);
    try {
      c.send({ ...LIST, id: 'early' }, INIT);
      assert.equal((await c.next('early')).result?.tools?.[0]?.name, 'echo');
      assert.equal((await c.next(0)).result?.serverInfo?.name, 'strict');
      c.send(INITED, LIST);
      assert.equal((await c.next(1)).result?.tools?.[0]?.name, 'echo');
      assert.deepEqual(await gone(starts(slug)), [], 'retired after the list, as in any other session');
      c.send(call(2));
      assert.equal((await c.next(2)).result?.content?.[0]?.text, 'echo:hi');
    } finally {
      c.close();
    }
  });

  test('eager (KRIYA_TOOL_LAZY=0), for comparison: the tool itself answers, and the session is the same', async () => {
    process.env.KRIYA_TOOL_LAZY = '0';
    try {
      for (const oneChunk of [false, true]) {
        const slug = fresh();
        const c = await connect(slug);
        const [probe] = await session(c, [DISCOVER], oneChunk);
        assert.equal(probe.error?.code, -32601);
        c.send(call(2));
        assert.equal((await c.next(2)).result?.content?.[0]?.text, 'echo:hi');
        c.close();
      }
    } finally {
      delete process.env.KRIYA_TOOL_LAZY;
    }
  });
});
