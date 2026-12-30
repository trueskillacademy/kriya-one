import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { freePort, tmpDir } from './harness.ts';

// LOWMEM1:
// 1. Built-in tool MCP servers start lazily on first tools/call (complete tools/list at start without keeping servers
//    alive; first call never fails or gets lost; two concurrent first calls start ONE server; a dead server restarts).
// 2. jobsworker exits cleanly when idle and restarts seamlessly on the next call (without counting as a crash).
// 3. gortex stays on standby at boot (no daemon or gortex mcp process), answers tools/list from cache, and wakes on
//    first tools/call so concurrent first calls succeed without failing or getting lost.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELAY = path.join(REPO, 'bin', 'kriya-tool-relay.mjs');
const GX_PROXY = path.join(REPO, 'server', 'gortexproxy.mjs');

const ROOT = tmpDir('kriya-lowmem1-');
const HOME = path.join(ROOT, 'agent');
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
process.env.UPA_HOME = HOME;
process.env.UPA_TOOLS = 'none';
process.env.UPA_JOBS_IDLE_MS = '300';
delete process.env.UPA_SESSION_USER;

// ---------------------------------------------------------------- helper: JSON-RPC stdio client

type RpcClient = {
  proc: ChildProcess;
  send: (m: object) => void;
  next: (id: unknown, ms?: number) => Promise<any>;
  nextMatching: (pred: (m: any) => boolean, label: string, ms?: number) => Promise<any>;
  close: () => Promise<void>;
};

function spawnRpc(cmd: string, args: string[], env: Record<string, string>): RpcClient {
  const proc = spawn(cmd, args, { env: { PATH: process.env.PATH ?? '', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const got: any[] = [];
  const waiters: (() => void)[] = [];
  let buf = '';
  let stderr = '';
  proc.stderr!.on('data', (d) => (stderr = (stderr + d).slice(-2000)));
  proc.stdout!.setEncoding('utf8');
  proc.stdout!.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        got.push(JSON.parse(line));
        waiters.splice(0).forEach((w) => w());
      } catch {}
    }
  });
  const send = (m: object) => proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const nextMatching = (pred: (m: any) => boolean, label: string, ms = 15_000) =>
    new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting for ${label}; stderr=${stderr}`)), ms);
      const look = () => {
        const idx = got.findIndex(pred);
        if (idx >= 0) return (clearTimeout(t), resolve(got.splice(idx, 1)[0]));
        waiters.push(look);
      };
      look();
    });
  const next = (id: unknown, ms = 15_000) => nextMatching((m) => m.id === id, `id=${JSON.stringify(id)}`, ms);
  const close = () =>
    new Promise<void>((resolve) => {
      if (proc.exitCode !== null) return resolve();
      const t = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {}
        resolve();
      }, 2000);
      proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      proc.stdin!.end();
    });
  return { proc, send, next, nextMatching, close };
}

const INIT = { method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'lowmem1-test', version: '1' } } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------- 1. Lazy tool servers (toolbroker.ts)

describe('LOWMEM1 · lazy tool MCP servers in toolbroker.ts', () => {
  const toolDir = path.join(ROOT, 'fake-tool');
  const libToolDir = path.join(ROOT, 'fake-lib-tool');
  const libSpawnLog = path.join(ROOT, 'lib-tool-spawns.log');
  const spawnLog = path.join(ROOT, 'tool-spawns.log');
  const livePidFile = path.join(ROOT, 'tool-live.pid');
  fs.mkdirSync(toolDir, { recursive: true });
  fs.writeFileSync(path.join(toolDir, 'manifest.json'), JSON.stringify({ slug: 'fake-lazy', name: 'Fake Lazy', description: 'test' }));
  // Fake MCP server: logs its PID on start, takes 150ms before answering initialize (to expose concurrency races!),
  // exposes echo + die tools, and removes its PID file on exit.
  const mcpScript = path.join(toolDir, 'mcp.mjs');
  fs.writeFileSync(
    mcpScript,
    `import fs from 'node:fs';
fs.appendFileSync(${JSON.stringify(spawnLog)}, process.pid + '\\n');
fs.writeFileSync(${JSON.stringify(livePidFile)}, String(process.pid));
let inited = false;
let buf = '';
const extraTools = [];
const waitingClient = new Map();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    if (m.id !== undefined && m.method === undefined) {
      const cb = waitingClient.get(JSON.stringify(m.id));
      if (cb) {
        waitingClient.delete(JSON.stringify(m.id));
        cb(m);
      }
      continue;
    }
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
    if (m.method === 'initialize') {
      setTimeout(() => {
        inited = true;
        reply({ protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'fake-lazy', version: '1.0.0' } });
      }, 150);
    } else if (m.method === 'tools/list') {
      reply({ tools: [
        { name: 'lazy_echo', description: 'Echo text', inputSchema: { type: 'object', properties: { v: { type: 'string' } } } },
        { name: 'lazy_die', description: 'Crash server', inputSchema: { type: 'object', properties: {} } },
        ...extraTools,
      ] });
    } else if (m.method === 'tools/call') {
      if (!inited) return reply({ content: [{ type: 'text', text: 'not initialized' }], isError: true });
      if (m.params?.name === 'lazy_die') process.exit(42);
      if (m.params?.name === 'lazy_ask') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, method: 'roots/list', params: {} }) + '\\n');
        if (m.params?.arguments?.dieBeforeReply) {
          setTimeout(() => process.exit(9), 60);
          continue;
        }
        waitingClient.set(JSON.stringify(m.id), (ans) => {
          reply({ content: [{ type: 'text', text: 'roots:' + JSON.stringify(ans.result?.roots ?? []) }] });
        });
        continue;
      }
      if (m.params?.name === 'lazy_add_tool') {
        extraTools.push({ name: 'lazy_extra', description: 'Dynamic tool', inputSchema: { type: 'object', properties: {} } });
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }) + '\\n');
        reply({ content: [{ type: 'text', text: 'added' }] });
        continue;
      }
      reply({ content: [{ type: 'text', text: 'echo:' + (m.params?.arguments?.v ?? '') + ':pid=' + process.pid }] });
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`,
  );

  let srv: http.Server;
  let port = 0;
  const TOKEN = 'lowmem1-tok';
  const spawns = () => (fs.existsSync(spawnLog) ? fs.readFileSync(spawnLog, 'utf8').trim().split('\n').filter(Boolean).map(Number) : []);

  after(() => {
    srv?.closeAllConnections?.();
    srv?.close();
  });

  test('cold cache discovers complete tools/list and retires idle child; warm cache starts 0 servers; concurrent first calls start 1 server; dead server restarts', async () => {
    const tb = await import('../server/toolbroker.ts');
    const { refuseUpgrade } = await import('../server/ws.ts');
    port = await freePort(1);
    const resolve: typeof tb.upgrade extends (a: any, b: any, c: any, r: infer R) => any ? R : never = (token, slug) => {
      if (token !== TOKEN) return { status: 401, error: 'bad token' };
      if (slug === 'fake-lazy') return { command: process.execPath, args: [mcpScript], env: { UPA_HOME: HOME, UPA_TOOL_DIR: toolDir }, cwd: toolDir };
      if (slug === 'fake-lib') return { command: process.execPath, args: ['mcp.mjs'], env: { UPA_HOME: HOME, UPA_TOOL_DIR: libToolDir }, cwd: libToolDir };
      return { status: 404, error: 'no such tool' };
    };
    srv = http.createServer((_q, r) => r.writeHead(404).end());
    srv.on('upgrade', (req, sock, head) => tb.upgrade(req, sock, head, resolve) || refuseUpgrade(sock, 404, 'no'));
    await new Promise<void>((r) => srv.listen(port, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${port}/api/tool-mcp/fake-lazy`;

    // 1) Cold cache: initialize + tools/list discovers full list, caches it, and retires the idle discovery child.
    const c1 = spawnRpc(process.execPath, [RELAY, url], { UPA_TOKEN: TOKEN });
    try {
      c1.send({ id: 1, ...INIT });
      const init1 = await c1.next(1);
      assert.equal(init1.result?.serverInfo?.name, 'fake-lazy');
      c1.send({ method: 'notifications/initialized' });
      c1.send({ id: 2, method: 'tools/list', params: {} });
      const list1 = await c1.next(2);
      assert.deepEqual(
        list1.result?.tools?.map((t: any) => t.name),
        ['lazy_echo', 'lazy_die'],
      );
      // Give discovery child a moment to retire while relay c1 remains connected idle.
      await sleep(600);
      const firstSpawns = spawns();
      assert.equal(firstSpawns.length, 1, 'cold cache spawned once to discover tools');
      assert.equal(pidAlive(firstSpawns[0]!), false, 'discovery child must exit once idle with no tools/call');
    } finally {
      await c1.close();
    }

    // 2) Warm cache: initialize + tools/list answers with complete list WITHOUT spawning ANY child process!
    const beforeWarm = spawns().length;
    const c2 = spawnRpc(process.execPath, [RELAY, url], { UPA_TOKEN: TOKEN });
    try {
      c2.send({ id: 1, ...INIT });
      const init2 = await c2.next(1);
      assert.equal(init2.result?.serverInfo?.name, 'fake-lazy');
      c2.send({ method: 'notifications/initialized' });
      c2.send({ id: 2, method: 'tools/list', params: {} });
      const list2 = await c2.next(2);
      assert.deepEqual(
        list2.result?.tools?.map((t: any) => t.name),
        ['lazy_echo', 'lazy_die'],
      );
      await sleep(200);
      assert.equal(spawns().length, beforeWarm, 'warm cache must NOT spawn the tool server on initialize/tools/list');

      // 3) Two concurrent first calls at once start ONE server, and BOTH succeed without failing or getting lost.
      c2.send({ id: 10, method: 'tools/call', params: { name: 'lazy_echo', arguments: { v: 'first' } } });
      c2.send({ id: 11, method: 'tools/call', params: { name: 'lazy_echo', arguments: { v: 'second' } } });
      const [r10, r11] = await Promise.all([c2.next(10), c2.next(11)]);
      assert.equal(r10.result?.isError, undefined, JSON.stringify(r10));
      assert.equal(r11.result?.isError, undefined, JSON.stringify(r11));
      assert.match(r10.result?.content?.[0]?.text ?? '', /^echo:first:pid=(\d+)$/);
      assert.match(r11.result?.content?.[0]?.text ?? '', /^echo:second:pid=(\d+)$/);
      assert.equal(spawns().length, beforeWarm + 1, 'two concurrent first calls must start exactly ONE server');
      const pidA = spawns().at(-1)!;
      assert.ok(r10.result.content[0].text.endsWith(`pid=${pidA}`));
      assert.ok(r11.result.content[0].text.endsWith(`pid=${pidA}`));

      // 4) Server dies: the call fails cleanly (never hangs), the relay stays up, and the NEXT call restarts the server!
      c2.send({ id: 12, method: 'tools/call', params: { name: 'lazy_die', arguments: {} } });
      const r12 = await c2.next(12);
      assert.ok(r12.error || r12.result?.isError, `expected error when tool server dies, got ${JSON.stringify(r12)}`);
      c2.send({ id: 13, method: 'tools/call', params: { name: 'lazy_echo', arguments: { v: 'after-crash' } } });
      const r13 = await c2.next(13);
      assert.equal(r13.result?.isError, undefined, JSON.stringify(r13));
      assert.match(r13.result?.content?.[0]?.text ?? '', /^echo:after-crash:pid=(\d+)$/);
      assert.equal(spawns().length, beforeWarm + 2, 'dead server must be started again on next call');
      assert.notEqual(spawns().at(-1), pidA);
    } finally {
      await c2.close();
    }
  });

  test('stateful background tools (file-downloader with open items, android-device with recent phone) stay eager; empty ones are lazy', async () => {
    const tb = (await import('../server/toolbroker.ts')) as any;
    assert.equal(typeof tb.mustStartEager, 'function', 'toolbroker exports mustStartEager');
    assert.equal(tb.mustStartEager('web-browser', { UPA_HOME: HOME }), false);
    assert.equal(tb.mustStartEager('file-downloader', { UPA_HOME: HOME }), false);
    assert.equal(tb.mustStartEager('android-device', { UPA_HOME: HOME }), false);

    // Active download item -> file-downloader must start eager
    const fdDir = path.join(HOME, 'tool-data', 'file-downloader');
    fs.mkdirSync(fdDir, { recursive: true });
    fs.writeFileSync(path.join(fdDir, 'db.json'), JSON.stringify({ items: { i1: { updated: new Date().toISOString() } } }));
    assert.equal(tb.mustStartEager('file-downloader', { UPA_HOME: HOME }), true);
    fs.rmSync(fdDir, { recursive: true, force: true });

    // Recent phone live view -> android-device must start eager
    const phDir = path.join(HOME, 'tool-data', 'android-device', 'phones');
    fs.mkdirSync(phDir, { recursive: true });
    fs.writeFileSync(path.join(phDir, 'd1234.json'), JSON.stringify({ shownAt: Date.now() }));
    assert.equal(tb.mustStartEager('android-device', { UPA_HOME: HOME }), true);
    fs.rmSync(path.join(HOME, 'tool-data', 'android-device'), { recursive: true, force: true });
  });

  test('UTF-8 characters split across TCP chunks, head boundary, and >200 KB payloads match eager mode (KRIYA_TOOL_LAZY=0)', async () => {
    const rawUpgrade = (headBytes: Buffer) =>
      new Promise<{ sock: net.Socket; readMsg: (id: unknown, ms?: number) => Promise<any>; close: () => void }>((resolve, reject) => {
        const sock = net.connect(port, '127.0.0.1');
        sock.setNoDelay(true);
        let rawBuf = Buffer.alloc(0);
        let upgraded = false;
        const dec = new StringDecoder('utf8');
        let textBuf = '';
        const got: any[] = [];
        const waiters: (() => void)[] = [];
        const onText = (chunk: Buffer) => {
          textBuf += dec.write(chunk);
          let i: number;
          while ((i = textBuf.indexOf('\n')) >= 0) {
            const line = textBuf.slice(0, i).trim();
            textBuf = textBuf.slice(i + 1);
            if (!line) continue;
            try {
              got.push(JSON.parse(line));
              waiters.splice(0).forEach((w) => w());
            } catch {}
          }
        };
        const readMsg = (id: unknown, ms = 15_000) =>
          new Promise<any>((res, rej) => {
            const t = setTimeout(() => rej(new Error(`timeout waiting for id=${JSON.stringify(id)}`)), ms);
            const look = () => {
              const idx = got.findIndex((m) => m.id === id);
              if (idx >= 0) return (clearTimeout(t), res(got.splice(idx, 1)[0]));
              waiters.push(look);
            };
            look();
          });
        sock.on('error', reject);
        sock.on('data', (d) => {
          if (!upgraded) {
            rawBuf = Buffer.concat([rawBuf, d]);
            const end = rawBuf.indexOf('\r\n\r\n');
            if (end < 0) return;
            const header = rawBuf.subarray(0, end).toString('latin1');
            if (!header.startsWith('HTTP/1.1 101')) return reject(new Error(`expected 101, got ${header}`));
            upgraded = true;
            const rest = rawBuf.subarray(end + 4);
            if (rest.length) onText(rest);
            resolve({ sock, readMsg, close: () => sock.destroy() });
            return;
          }
          onText(d);
        });
        const reqHead = Buffer.from(
          `GET /api/tool-mcp/fake-lazy HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: kriya-mcp-stdio\r\nAuthorization: Bearer ${TOKEN}\r\n\r\n`,
          'latin1',
        );
        sock.write(headBytes.length ? Buffer.concat([reqHead, headBytes]) : reqHead);
      });

    const sample = 'Price ₹500 · नमस्ते · 🎉🚀';
    const bigUnit = 'Mail ₹500 नमस्ते 🎉 ';
    const bigPayload = bigUnit.repeat(Math.ceil(220_000 / Buffer.byteLength(bigUnit, 'utf8')));
    assert.ok(Buffer.byteLength(bigPayload, 'utf8') > 200_000);

    const runMode = async (lazyOff: boolean) => {
      const prev = process.env.KRIYA_TOOL_LAZY;
      if (lazyOff) process.env.KRIYA_TOOL_LAZY = '0';
      else delete process.env.KRIYA_TOOL_LAZY;
      try {
        // 1) Split inside ₹, Devanagari 'न', and emoji '🎉' across regular socket chunks.
        const conn1 = await rawUpgrade(Buffer.alloc(0));
        let res1: string;
        let resBig: string;
        try {
          conn1.sock.write(JSON.stringify({ jsonrpc: '2.0', id: 1, ...INIT }) + '\n');
          await conn1.readMsg(1);
          conn1.sock.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

          const callBuf = Buffer.from(
            JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'lazy_echo', arguments: { v: sample } } }) + '\n',
            'utf8',
          );
          const rupeeAt = callBuf.indexOf(Buffer.from('₹', 'utf8'));
          const devAt = callBuf.indexOf(Buffer.from('न', 'utf8'));
          const emojiAt = callBuf.indexOf(Buffer.from('🎉', 'utf8'));
          assert.ok(rupeeAt > 0 && devAt > rupeeAt && emojiAt > devAt);
          const cuts = [rupeeAt + 1, devAt + 1, emojiAt + 2];
          let pos = 0;
          for (const cut of cuts) {
            conn1.sock.write(callBuf.subarray(pos, cut));
            pos = cut;
            await sleep(20);
          }
          conn1.sock.write(callBuf.subarray(pos));
          const r2 = await conn1.readMsg(2);
          res1 = String(r2.result?.content?.[0]?.text ?? '').replace(/:pid=\d+$/, '');

          // 2) >200 KB payload containing ₹, Devanagari, and emoji split into odd-sized chunks.
          const bigBuf = Buffer.from(
            JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'lazy_echo', arguments: { v: bigPayload } } }) + '\n',
            'utf8',
          );
          for (let off = 0; off < bigBuf.length; off += 4093) {
            conn1.sock.write(bigBuf.subarray(off, off + 4093));
            await sleep(2);
          }
          const r3 = await conn1.readMsg(3, 20_000);
          resBig = String(r3.result?.content?.[0]?.text ?? '').replace(/:pid=\d+$/, '');
        } finally {
          conn1.close();
        }

        // 3) Split right across the HTTP Upgrade `head` boundary inside ₹, then inside Devanagari & emoji.
        const initLines =
          JSON.stringify({ jsonrpc: '2.0', id: 1, ...INIT }) +
          '\n' +
          JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) +
          '\n';
        const headCallBuf = Buffer.from(
          initLines + JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'lazy_echo', arguments: { v: sample } } }) + '\n',
          'utf8',
        );
        const hRupee = headCallBuf.indexOf(Buffer.from('₹', 'utf8'));
        const hDev = headCallBuf.indexOf(Buffer.from('न', 'utf8'));
        const hEmoji = headCallBuf.indexOf(Buffer.from('🎉', 'utf8'));
        const conn2 = await rawUpgrade(headCallBuf.subarray(0, hRupee + 1));
        let resHead: string;
        try {
          await conn2.readMsg(1);
          conn2.sock.write(headCallBuf.subarray(hRupee + 1, hDev + 1));
          await sleep(20);
          conn2.sock.write(headCallBuf.subarray(hDev + 1, hEmoji + 2));
          await sleep(20);
          conn2.sock.write(headCallBuf.subarray(hEmoji + 2));
          const r4 = await conn2.readMsg(4);
          resHead = String(r4.result?.content?.[0]?.text ?? '').replace(/:pid=\d+$/, '');
        } finally {
          conn2.close();
        }
        return { res1, resBig, resHead };
      } finally {
        if (prev === undefined) delete process.env.KRIYA_TOOL_LAZY;
        else process.env.KRIYA_TOOL_LAZY = prev;
      }
    };

    const eager = await runMode(true);
    const lazy = await runMode(false);
    assert.equal(eager.res1, `echo:${sample}`);
    assert.equal(eager.resHead, `echo:${sample}`);
    assert.equal(eager.resBig, `echo:${bigPayload}`);
    assert.deepEqual(lazy, eager, 'lazy mode must preserve split UTF-8 chunks, head boundary, and >200 KB payloads identically to KRIYA_TOOL_LAZY=0');
  });

  test('tool requests & client answers with equal ids keep inFlight intact, client answer never spawns a child, and list_changed drops cache', async () => {
    const url = `http://127.0.0.1:${port}/api/tool-mcp/fake-lazy`;
    const c = spawnRpc(process.execPath, [RELAY, url], { UPA_TOKEN: TOKEN });
    try {
      c.send({ id: 1, ...INIT });
      await c.next(1);
      c.send({ method: 'notifications/initialized' });
      c.send({ id: 2, method: 'tools/list', params: {} });
      await c.next(2);

      // 1) A client answer (id, no method) sent while idle must NEVER spawn a child.
      const beforeAns = spawns().length;
      c.send({ id: 99, result: { ok: true } });
      await sleep(300);
      assert.equal(spawns().length, beforeAns, 'client JSON-RPC answer while idle must not start a tool server');

      // 2) Tool sends a server-to-client request with the SAME id (42) as client's in-flight tools/call;
      //    client answers with id 42 (no method); both complete cleanly without colliding in inFlight.
      c.send({ id: 42, method: 'tools/call', params: { name: 'lazy_ask', arguments: {} } });
      const toolReq = await c.nextMatching((m) => m.id === 42 && m.method === 'roots/list', 'tool request id=42');
      assert.equal(toolReq.method, 'roots/list');
      c.send({ id: 42, result: { roots: ['/proj'] } });
      const callRes = await c.nextMatching((m) => m.id === 42 && m.method === undefined, 'tools/call response id=42');
      assert.equal(callRes.result?.content?.[0]?.text, 'roots:["/proj"]');

      // 3) Tool sends a server-to-client request with equal id (77) and then crashes before answering tools/call:
      //    because the tool's request must NOT delete inFlight['77'], failPendingFor must immediately fail id 77!
      c.send({ id: 77, method: 'tools/call', params: { name: 'lazy_ask', arguments: { dieBeforeReply: true } } });
      const toolReq77 = await c.nextMatching((m) => m.id === 77 && m.method === 'roots/list', 'tool request id=77');
      assert.equal(toolReq77.method, 'roots/list');
      const fail77 = await c.nextMatching((m) => m.id === 77 && m.method === undefined, 'crash error for id=77', 4000);
      assert.ok(fail77.error, `inFlight entry for id=77 must still exist and fail on child exit, got ${JSON.stringify(fail77)}`);

      // 4) notifications/tools/list_changed from the running child drops the cache entry for this key,
      //    so the next tools/list asks the running child instead of answering from the stale cache.
      c.send({ id: 80, method: 'tools/call', params: { name: 'lazy_add_tool', arguments: {} } });
      const note = await c.nextMatching((m) => m.method === 'notifications/tools/list_changed', 'list_changed notification');
      assert.equal(note.method, 'notifications/tools/list_changed');
      await c.nextMatching((m) => m.id === 80 && m.method === undefined, 'lazy_add_tool reply');
      c.send({ id: 81, method: 'tools/list', params: {} });
      const updated = await c.nextMatching((m) => m.id === 81 && m.method === undefined, 'updated tools/list');
      assert.deepEqual(
        updated.result?.tools?.map((t: any) => t.name),
        ['lazy_echo', 'lazy_die', 'lazy_extra'],
        'tools/list after list_changed must query the running child, not return the stale cached list',
      );
    } finally {
      await c.close();
    }
  });

  test('toolFingerprint tracks tool lib/ source files and ignores node_modules, state, and test', async () => {
    fs.mkdirSync(path.join(libToolDir, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(libToolDir, 'node_modules'), { recursive: true });
    fs.mkdirSync(path.join(libToolDir, 'state'), { recursive: true });
    fs.mkdirSync(path.join(libToolDir, 'test'), { recursive: true });
    fs.writeFileSync(path.join(libToolDir, 'manifest.json'), JSON.stringify({ slug: 'fake-lib', name: 'Fake Lib', description: 'test' }));
    fs.writeFileSync(path.join(libToolDir, 'node_modules', 'dep.js'), 'export const dep = 1;\n');
    fs.writeFileSync(path.join(libToolDir, 'state', 'cache.json'), '{"v":1}\n');
    fs.writeFileSync(path.join(libToolDir, 'test', 'unit.mjs'), 'export const t = 1;\n');
    const defsFile = path.join(libToolDir, 'lib', 'defs.mjs');
    fs.writeFileSync(defsFile, `export const tools = [{ name: 'v1_tool', description: 'v1', inputSchema: { type: 'object', properties: {} } }];\n`);
    fs.writeFileSync(
      path.join(libToolDir, 'mcp.mjs'),
      `import fs from 'node:fs';
import { tools } from './lib/defs.mjs';
fs.appendFileSync(${JSON.stringify(libSpawnLog)}, process.pid + '\\n');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
    if (m.method === 'initialize') reply({ protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-lib', version: '1.0.0' } });
    else if (m.method === 'tools/list') reply({ tools });
  }
});
process.stdin.on('end', () => process.exit(0));
`,
    );
    const libSpawns = () => (fs.existsSync(libSpawnLog) ? fs.readFileSync(libSpawnLog, 'utf8').trim().split('\n').filter(Boolean).length : 0);
    const url = `http://127.0.0.1:${port}/api/tool-mcp/fake-lib`;
    const listTools = async () => {
      const c = spawnRpc(process.execPath, [RELAY, url], { UPA_TOKEN: TOKEN });
      try {
        c.send({ id: 1, ...INIT });
        await c.next(1);
        c.send({ method: 'notifications/initialized' });
        c.send({ id: 2, method: 'tools/list', params: {} });
        const r = await c.next(2);
        return (r.result?.tools ?? []).map((t: any) => t.name);
      } finally {
        await c.close();
      }
    };

    // 1) Initial discovery caches v1_tool.
    assert.deepEqual(await listTools(), ['v1_tool']);
    assert.equal(libSpawns(), 1);

    // 2) Changes in node_modules/, state/, and test/ do NOT invalidate the cache.
    fs.writeFileSync(path.join(libToolDir, 'node_modules', 'dep.js'), 'export const dep = 22222;\n');
    fs.writeFileSync(path.join(libToolDir, 'state', 'cache.json'), '{"v":22222}\n');
    fs.writeFileSync(path.join(libToolDir, 'test', 'unit.mjs'), 'export const t = 22222;\n');
    assert.deepEqual(await listTools(), ['v1_tool']);
    assert.equal(libSpawns(), 1, 'node_modules/state/test edits must not bust tool cache');

    // 3) Editing a file under lib/ invalidates the cache and discovers the new tool list.
    fs.writeFileSync(
      defsFile,
      `export const tools = [\n  { name: 'v1_tool', description: 'v1', inputSchema: { type: 'object', properties: {} } },\n  { name: 'v2_tool', description: 'v2', inputSchema: { type: 'object', properties: {} } },\n];\n`,
    );
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(defsFile, future, future);
    assert.deepEqual(await listTools(), ['v1_tool', 'v2_tool'], 'editing lib/defs.mjs must invalidate cached tool list');
    assert.equal(libSpawns(), 2);

    // 4) So does code in the other languages a tool may be written in.
    let n = 2;
    for (const f of ['lib/a.cjs', 'lib/b.ts', 'lib/c.py', 'run.sh']) {
      fs.writeFileSync(path.join(libToolDir, f), 'one\n');
      await listTools();
      assert.equal(libSpawns(), ++n, `${f} is new`);
      fs.writeFileSync(path.join(libToolDir, f), 'changed\n');
      await listTools();
      assert.equal(libSpawns(), ++n, `${f} changed`);
    }
    await listTools();
    assert.equal(libSpawns(), n, 'nothing changed: from the cache');
  });

  test('a call is not repeated when the tool ends in the middle: one error, and the next call starts it again', async () => {
    const before = spawns().length;
    const c = spawnRpc(process.execPath, [RELAY, `http://127.0.0.1:${port}/api/tool-mcp/fake-lazy`], { UPA_TOKEN: TOKEN });
    try {
      c.send({ id: 1, ...INIT });
      await c.next(1);
      c.send({ method: 'notifications/initialized' });
      c.send({ id: 2, method: 'tools/call', params: { name: 'lazy_die', arguments: {} } });
      assert.match((await c.next(2)).error?.message ?? '', /exited \(code 42\)/);
      await sleep(700);
      assert.equal(spawns().length, before + 1, 'not started again by itself');
      c.send({ id: 3, method: 'tools/call', params: { name: 'lazy_echo', arguments: { v: 'x' } } });
      assert.match((await c.next(3)).result?.content?.[0]?.text ?? '', /^echo:x/);
      assert.equal(spawns().length, before + 2);
    } finally {
      await c.close();
    }
  });

  test('a tool that can not start says so although it starts late, and comes back once repaired (WORKERTOOL1)', async () => {
    const file = path.join(libToolDir, 'mcp.mjs');
    const good = fs.readFileSync(file, 'utf8');
    const start = async () => {
      const c = spawnRpc(process.execPath, [RELAY, `http://127.0.0.1:${port}/api/tool-mcp/fake-lib`], { UPA_TOKEN: TOKEN });
      try {
        c.send({ id: 1, ...INIT });
        const r = await c.next(1);
        if (r.error) return r.error.message as string;
        c.send({ method: 'notifications/initialized' });
        c.send({ id: 2, method: 'tools/list', params: {} });
        return (await c.next(2)).result.tools.map((t: any) => t.name).join();
      } finally {
        await c.close();
      }
    };
    assert.equal(await start(), 'v1_tool,v2_tool');
    fs.writeFileSync(file, 'this is not a program at all (\n');
    assert.match(await start(), /fake-lib: its MCP server exited \(code 1\)/, 'the earlier list does not hide it');
    fs.writeFileSync(file, good + '// repaired\n');
    assert.equal(await start(), 'v1_tool,v2_tool');
  });
});

// ---------------------------------------------------------------- 2. jobsworker idle exit (jobs.ts / jobsworker.ts)

describe('LOWMEM1 · jobsworker exits cleanly when idle and restarts on demand', () => {
  test('jobsworker exits after UPA_JOBS_IDLE_MS without incrementing restarts, and restarts cleanly on concurrent calls', async () => {
    const jobs = await import('../server/jobs.ts');
    jobs._reset();
    try {
      const p1 = await jobs.call<{ pid: number }>('ping');
      assert.ok(p1.pid > 0);
      assert.equal(jobs.view().up, true);
      assert.equal(jobs.view().restarts, 0);

      // Wait past UPA_JOBS_IDLE_MS (300ms) for clean idle exit
      for (let i = 0; i < 40 && (jobs.view().up || pidAlive(p1.pid)); i++) await sleep(50);
      assert.equal(jobs.view().up, false, 'jobsworker should exit when idle');
      assert.equal(jobs.view().pid, null);
      assert.equal(jobs.view().restarts, 0, 'clean idle exit must not count as a crash restart');
      assert.equal(pidAlive(p1.pid), false, 'old jobsworker PID should be gone');

      // Two concurrent calls after idle exit start ONE fresh worker and both succeed
      const [a, b] = await Promise.all([jobs.call<{ pid: number }>('ping'), jobs.call<{ pid: number }>('ping')]);
      assert.equal(a.pid, b.pid, 'concurrent calls share one jobsworker');
      assert.notEqual(a.pid, p1.pid, 'new jobsworker PID after idle exit');
    } finally {
      jobs.stop();
    }
  });
});

// ---------------------------------------------------------------- 3. gortex lazy-start (onecodetools.ts + gortexproxy.mjs)

describe('LOWMEM1 · gortex stays on standby at boot and wakes on first tool call', () => {
  const gxRoot = path.join(ROOT, 'gx');
  const callsLog = path.join(gxRoot, 'calls.log');
  const mcpSpawnsLog = path.join(gxRoot, 'mcp-spawns.log');
  fs.mkdirSync(gxRoot, { recursive: true });

  const sockdCode = `const net=require('node:net'),fs=require('node:fs');const s=process.argv[1];try{fs.rmSync(s)}catch{};net.createServer(c=>c.end()).listen(s);setInterval(()=>{},60000);`;
  const mcpCode = `const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(mcpSpawnsLog)},process.pid+'\\n');let b='';process.stdin.setEncoding('utf8');process.stdin.on('data',d=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i).trim();b=b.slice(i+1);if(!l)continue;const m=JSON.parse(l);const r=(x)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:x})+'\\n');if(m.method==='initialize')r({protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'gortex',version:'fake'}});else if(m.method==='tools/list')r({tools:[{name:'explore',inputSchema:{type:'object'}}]});else if(m.method==='tools/call')r({content:[{type:'text',text:'gx:'+m.params.name+':'+(m.params.arguments?.q??'')+':pid='+process.pid}]});}});`;

  const fakeGx = `#!/bin/sh
echo "$*" >> ${JSON.stringify(callsLog)}
C="$HOME/.gortex/cache"; mkdir -p "$C"
alive() { [ -f "$C/daemon.pid" ] && kill -0 "$(cat "$C/daemon.pid")" 2>/dev/null; }
case "$1" in
  daemon) case "$2" in
    status) alive && exit 0; exit 1 ;;
    start) alive && exit 1
      nohup "${process.execPath}" -e ${JSON.stringify(sockdCode)} "$C/daemon.sock" </dev/null >/dev/null 2>&1 &
      echo $! > "$C/daemon.pid"
      echo '[gortex daemon] detached' ;;
    stop) alive && kill "$(cat "$C/daemon.pid")" 2>/dev/null; rm -f "$C/daemon.pid" "$C/daemon.sock" ;;
  esac ;;
  mcp) [ -S "$C/daemon.sock" ] || { echo 'Error: gortex daemon is unavailable and embedded MCP mode is disabled' >&2; exit 1; }
    exec "${process.execPath}" -e ${JSON.stringify(mcpCode)} ;;
  repos) echo '[]' ;;
esac
`;

  test('boot with gortex already installed stays in standby (0 daemon starts); first concurrent proxy calls wake daemon once and succeed', async () => {
    const ct = await import('../server/onecodetools.ts');
    const pkgDir = path.join(gxRoot, 'pkg');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'gortex'), fakeGx, { mode: 0o755 });
    const tgz = path.join(gxRoot, 'g.tgz');
    execFileSync('tar', ['-czf', tgz, '-C', pkgDir, 'gortex']);
    const sha = crypto.createHash('sha256').update(fs.readFileSync(tgz)).digest('hex');

    const arch = ct.archName()!;
    ct._reset();
    ct._setRelease({ version: '0.0.1', sha256: { [arch]: sha }, url: () => 'http://127.0.0.1:9/unused' });
    // Pre-install binary & cached tools list as on a reboot of an existing install.
    const optDir = path.dirname(ct.gortexBin());
    fs.mkdirSync(optDir, { recursive: true });
    fs.writeFileSync(ct.gortexBin(), fakeGx, { mode: 0o755 });
    fs.writeFileSync(path.join(optDir, '.sha256'), sha + '\n');
    fs.mkdirSync(ct.gortexHome(), { recursive: true });
    fs.writeFileSync(path.join(ct.gortexHome(), 'kriya-tools.json'), JSON.stringify({ tools: [{ name: 'explore', inputSchema: { type: 'object' } }] }));

    const files = new Map<string, unknown>([['codetools.json', { graphviz: true, gortex: true, gortexEmbeddings: false, devtools: 'off', repos: [], excludesV: 2 }]]);
    const store = { read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n: string, d: unknown) => void files.set(n, JSON.parse(JSON.stringify(d))) };

    try {
      ct.init(store);
      await sleep(300);
      assert.equal(ct.supervisorState().state, 'standby', 'boot with installed gortex must stay on standby');
      assert.equal(await ct.daemonRunning(), false, 'gortex daemon must NOT start at boot');
      const bootCalls = fs.existsSync(callsLog) ? fs.readFileSync(callsLog, 'utf8') : '';
      assert.doesNotMatch(bootCalls, /daemon start/, 'no daemon start at boot');

      // Start gortexproxy.mjs while on standby: initialize + tools/list answer from cache without starting daemon or gortex mcp!
      const p = spawnRpc(process.execPath, [GX_PROXY, ct.gortexBin(), 'mcp', '--tools', 'nav'], { HOME: ct.gortexHome() });
      try {
        p.send({ id: 1, ...INIT });
        const initRes = await p.next(1);
        assert.equal(initRes.result?.serverInfo?.name, 'code-graph');
        p.send({ method: 'notifications/initialized' });
        p.send({ id: 2, method: 'tools/list', params: {} });
        const listRes = await p.next(2);
        const names = listRes.result?.tools?.map((t: any) => t.name) ?? [];
        assert.ok(names.includes('explore'), `cached tool list must be complete: ${JSON.stringify(names)}`);
        await sleep(300);
        assert.equal(await ct.daemonRunning(), false, 'initialize/tools/list must NOT wake gortex daemon');
        assert.equal(fs.existsSync(mcpSpawnsLog), false, 'initialize/tools/list must NOT spawn gortex mcp');

        // Two concurrent first calls wake gortex daemon once, start ONE gortex mcp, and BOTH succeed!
        p.send({ id: 20, method: 'tools/call', params: { name: 'explore', arguments: { q: 'a' } } });
        p.send({ id: 21, method: 'tools/call', params: { name: 'explore', arguments: { q: 'b' } } });
        const [r20, r21] = await Promise.all([p.next(20, 15_000), p.next(21, 15_000)]);
        assert.equal(r20.result?.isError, undefined, JSON.stringify(r20));
        assert.equal(r21.result?.isError, undefined, JSON.stringify(r21));
        assert.match(r20.result?.content?.[0]?.text ?? '', /^gx:explore:a:pid=\d+$/);
        assert.match(r21.result?.content?.[0]?.text ?? '', /^gx:explore:b:pid=\d+$/);
        const mcpPids = fs.readFileSync(mcpSpawnsLog, 'utf8').trim().split('\n').filter(Boolean);
        assert.equal(mcpPids.length, 1, `two concurrent first calls must start ONE gortex mcp, got ${mcpPids.length}`);
        assert.equal(ct.supervisorState().state, 'up');
      } finally {
        await p.close();
      }
    } finally {
      await ct.setGortex(false).catch(() => {});
      ct._stopSupervisor();
    }
  });

  test('code_graph_status in standby with no/empty kriya-tools.json wakes gortex without blocking and exposes full tools once up', async () => {
    const gxHome = path.join(ROOT, 'gx-standby-nocache');
    fs.mkdirSync(gxHome, { recursive: true });
    const fakeBin = path.join(gxRoot, 'pkg', 'gortex');
    fs.writeFileSync(path.join(gxHome, 'kriya-state.json'), JSON.stringify({ state: 'standby', since: Date.now() }));
    // Case A: no kriya-tools.json at all; Case B: empty tools list.
    for (const seed of [null, JSON.stringify({ tools: [] })]) {
      fs.rmSync(path.join(gxHome, 'kriya-want'), { force: true });
      if (seed === null) fs.rmSync(path.join(gxHome, 'kriya-tools.json'), { force: true });
      else fs.writeFileSync(path.join(gxHome, 'kriya-tools.json'), seed);

      const p = spawnRpc(process.execPath, [GX_PROXY, fakeBin, 'mcp', '--tools', 'nav'], { HOME: gxHome });
      try {
        p.send({ id: 1, ...INIT });
        await p.next(1);
        p.send({ method: 'notifications/initialized' });
        p.send({ id: 2, method: 'tools/list', params: {} });
        const list = await p.next(2);
        assert.deepEqual(
          list.result?.tools?.map((t: any) => t.name),
          ['code_graph_status'],
          'without usable cache, only code_graph_status is advertised',
        );

        const t0 = Date.now();
        p.send({ id: 3, method: 'tools/call', params: { name: 'code_graph_status', arguments: {} } });
        const statusRes = await p.next(3, 4000);
        const elapsed = Date.now() - t0;
        assert.ok(elapsed < 2000, `code_graph_status must answer at once without blocking, took ${elapsed} ms`);
        assert.equal(statusRes.result?.isError, true);
        assert.match(statusRes.result?.content?.[0]?.text ?? '', /is starting, try again in a minute/i);
        assert.equal(fs.existsSync(path.join(gxHome, 'kriya-want')), true, 'code_graph_status in standby must write kriya-want');
      } finally {
        await p.close();
      }
    }
  });

  test('boot with gortex installed but no usable kriya-tools.json brings gortex up instead of standby', async () => {
    const ct = await import('../server/onecodetools.ts');
    const tgz = path.join(gxRoot, 'g.tgz');
    const sha = crypto.createHash('sha256').update(fs.readFileSync(tgz)).digest('hex');
    const arch = ct.archName()!;

    for (const seed of [null, JSON.stringify({ tools: [] })]) {
      ct._reset();
      ct._setRelease({ version: '0.0.1', sha256: { [arch]: sha }, url: () => 'http://127.0.0.1:9/unused' });
      const optDir = path.dirname(ct.gortexBin());
      fs.mkdirSync(optDir, { recursive: true });
      fs.writeFileSync(ct.gortexBin(), fakeGx, { mode: 0o755 });
      fs.writeFileSync(path.join(optDir, '.sha256'), sha + '\n');
      fs.mkdirSync(ct.gortexHome(), { recursive: true });
      if (seed === null) fs.rmSync(path.join(ct.gortexHome(), 'kriya-tools.json'), { force: true });
      else fs.writeFileSync(path.join(ct.gortexHome(), 'kriya-tools.json'), seed);

      const files = new Map<string, unknown>([['codetools.json', { graphviz: true, gortex: true, gortexEmbeddings: false, devtools: 'off', repos: [], excludesV: 2 }]]);
      const store = { read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n: string, d: unknown) => void files.set(n, JSON.parse(JSON.stringify(d))) };
      try {
        ct.init(store);
        for (let i = 0; i < 40 && !(await ct.daemonRunning()); i++) await sleep(50);
        assert.notEqual(ct.supervisorState().state, 'standby', `boot without usable tool-list cache (${seed ?? 'missing'}) must not enter standby`);
        assert.equal(await ct.daemonRunning(), true, 'gortex daemon must come up at boot when kriya-tools.json is missing/empty');
      } finally {
        await ct.setGortex(false).catch(() => {});
        ct._stopSupervisor();
      }
    }
  });
});
