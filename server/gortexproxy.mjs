#!/usr/bin/env node
// Kriya One: the code-graph tool's MCP server (0.4.14 GX): a small stdio proxy in front of `gortex mcp`, run by the
// tool's run.sh (server/onecodetools.ts writeTool) as the sessions' user. Plain JavaScript, no imports beyond Node's.
//
// Why: `gortex mcp` needs the gortex daemon. When the daemon is down or still warming up, `gortex mcp` exits at start
// ("gortex daemon is unavailable and embedded MCP mode is disabled": the 5 Dec boot check that rolled the tool back),
// and a call made after the daemon died waits 20 s before it says so. Here:
//   - initialize, tools/list and ping always answer at once (tools/list from the last list gortex gave, cached);
//   - a tool call when the daemon's socket doesn't accept a connection within 500 ms answers at once with a clear
//     "warming up" / "unavailable" text (from the state file the server's supervisor writes), isError;
//   - a call gortex doesn't answer within KRIYA_GORTEX_CALL_TIMEOUT_MS (20 s) answers "slow" and the late answer is
//     dropped;
//   - when gortex comes (back), its `gortex mcp` is started and the client's initialize replayed to it.
//
// argv: <gortex binary> [gortex mcp args…]. Env: HOME (gortex's), and the usual GORTEX_* the run.sh sets.
// Stdout carries JSON-RPC only; logs go to stderr.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [bin, ...gxArgs] = process.argv.slice(2);
const HOME = process.env.HOME || '.';
const GX = path.join(HOME, '.gortex');
const SOCK = process.env.KRIYA_GORTEX_SOCK || path.join(GX, 'cache', 'daemon.sock');
const STATE = path.join(HOME, 'kriya-state.json');
const WANT = path.join(HOME, 'kriya-want');
const TOOLS_CACHE = path.join(HOME, 'kriya-tools.json');
const CALL_MS = Number(process.env.KRIYA_GORTEX_CALL_TIMEOUT_MS) || 20_000;
const PROBE_MS = Number(process.env.KRIYA_GORTEX_PROBE_MS) || 500;
const INIT_MS = 5_000;

const log = (s) => process.stderr.write(`code-graph proxy: ${s}\n`);
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const reply = (id, result) => out({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => out({ jsonrpc: '2.0', id, error: { code, message } });

/** What to tell the model when gortex can't answer: the supervisor's state (kriya-state.json), in plain words. */
export function statusText(state, now = Date.now()) {
  const s = state && typeof state === 'object' ? state : {};
  const ago = (t) => (t ? `${Math.max(0, Math.round((now - t) / 1000))} s ago` : '');
  const at = (t) => (t ? new Date(t).toTimeString().slice(0, 5) : 'shortly');
  const tail = ' Use Read/Grep meanwhile.';
  switch (s.state) {
    case 'standby':
      return 'The code graph (gortex) is on standby and starts automatically on your first code-graph call.';
    case 'starting':
      return `The code graph (gortex) is warming up (started ${ago(s.since) || 'just now'}); try again in a minute.${tail}`;
    case 'backoff':
      return `The code graph (gortex) is unavailable${s.note ? `: ${s.note}` : ''}; Kriya restarts it at ${at(s.nextTryAt)}.${tail}`;
    case 'memory':
      return `The code graph (gortex) is waiting for free memory before it starts${s.note ? ` (${s.note})` : ''}; next try at ${at(s.nextTryAt)}.${tail}`;
    case 'off':
      return `The code graph (gortex) is off (Settings → Code & files → Code tools).${tail}`;
    default:
      return `The code graph (gortex) is warming up or unavailable; try again in a minute.${tail}`;
  }
}

/**
 * 0.4.15 GX4: gortex says in each answer which view it served (a session in a worktree gets an automatic overlay):
 * exact:false = not the session's own checkout (a fallback), fresh:false = the overlay hasn't caught up with the
 * latest edits or commit yet. Then a note goes with the answer, so the model doesn't trust a stale graph.
 */
export function freshnessNote(result) {
  let f = result?._meta?.freshness;
  if (!f) {
    try {
      f = JSON.parse(result?.content?.[0]?.text ?? '')?.freshness;
    } catch {}
  }
  if (!f || typeof f !== 'object') return null;
  if (f.exact === false)
    return `[code graph] This answer is not from your checkout: gortex served ${f.actual_view || 'another view'}${f.requested_view ? ` instead of ${f.requested_view}` : ''} (exact:false), so changes on your branch may be missing. Pass require_exact:true to refuse a substitute, or Read/Grep the files you changed.`;
  if (f.fresh === false)
    return '[code graph] Your checkout\'s overlay is still catching up with your latest edits or commit (fresh:false): retry with require_fresh:true (it waits for them), or Read/Grep the files you just changed.';
  return null;
}

const readState = () => {
  try {
    return JSON.parse(fs.readFileSync(STATE, 'utf8'));
  } catch {
    return null;
  }
};
const unavailable = () => ({ content: [{ type: 'text', text: statusText(readState()) }], isError: true });

/** The daemon's socket accepts a connection within PROBE_MS. */
function daemonUp() {
  return new Promise((resolve) => {
    const s = net.connect(SOCK);
    const done = (ok) => {
      clearTimeout(t);
      s.destroy();
      resolve(ok);
    };
    const t = setTimeout(() => done(false), PROBE_MS);
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
  });
}

const STATUS_TOOL = {
  name: 'code_graph_status',
  description: 'Whether the code graph (gortex) is ready. Its tools (explore, search_symbols, get_callers, find_usages, …) appear when it is.',
  inputSchema: { type: 'object', properties: {} },
};

// ---------------------------------------------------------------- the child (`gortex mcp`)

let child = null; // { p, ready: Promise<boolean>, buf }
let wakingDaemon = null; // single-flight Promise<boolean> when waking gortex from standby
let clientInit = null; // the client's initialize params
let clientInitialized = false;
let listedWithout = false; // tools/list was answered without gortex: tell the client when its tools come
const pending = new Map(); // id (JSON) → { timer }
let seq = 0;

function wakeDaemon() {
  if (wakingDaemon) return wakingDaemon;
  try {
    fs.writeFileSync(WANT, String(Date.now()));
  } catch {}
  wakingDaemon = (async () => {
    const until = Date.now() + CALL_MS;
    while (Date.now() < until) {
      if (await daemonUp()) return true;
      const st = readState()?.state;
      if (st === 'backoff' || st === 'memory' || st === 'off') return false;
      await new Promise((r) => setTimeout(r, 100));
    }
    return daemonUp();
  })().finally(() => {
    wakingDaemon = null;
  });
  return wakingDaemon;
}

function startChild() {
  if (child) return child.ready;
  try {
    fs.writeFileSync(WANT, String(Date.now()));
  } catch {}
  const p = spawn(bin, gxArgs, { stdio: ['pipe', 'pipe', 'inherit'] });
  const c = { p, buf: '', initId: null, ready: null, resolveReady: null };
  c.ready = new Promise((r) => (c.resolveReady = r));
  child = c;
  p.on('error', (e) => log(`gortex mcp didn't start: ${e.message}`));
  p.on('exit', (code, sig) => {
    if (child !== c) return;
    child = null;
    c.resolveReady(false);
    // Every call in flight gets its answer now, not after a timeout.
    for (const [k, v] of pending) {
      clearTimeout(v.timer);
      reply(JSON.parse(k), unavailable());
    }
    pending.clear();
    log(`gortex mcp exited (${sig ?? `code ${code}`})`);
  });
  p.stdin.on('error', () => {});
  p.stdout.on('data', (d) => {
    c.buf += d;
    let i;
    while ((i = c.buf.indexOf('\n')) >= 0) {
      const line = c.buf.slice(0, i);
      c.buf = c.buf.slice(i + 1);
      if (line.trim()) fromChild(c, line);
    }
  });
  const toChild = (m) => c.p.stdin.write(JSON.stringify(m) + '\n');
  c.send = toChild;
  if (clientInit) {
    c.initId = `kriya-init-${++seq}`;
    toChild({ jsonrpc: '2.0', id: c.initId, method: 'initialize', params: clientInit });
    setTimeout(() => c.resolveReady(false), INIT_MS).unref?.();
  } else c.resolveReady(true);
  return c.ready;
}

function fromChild(c, line) {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (c.initId !== null && m.id === c.initId) {
    // Our replayed initialize: swallowed; then the client's initialized, and the tools it may not have seen.
    c.initId = null;
    if (clientInitialized) c.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    c.resolveReady(!m.error);
    if (listedWithout) {
      listedWithout = false;
      out({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    }
    return;
  }
  if (m.id !== undefined && m.id !== null && (m.result !== undefined || m.error !== undefined)) {
    const k = JSON.stringify(m.id);
    const p = pending.get(k);
    if (!p) return; // answered already (timed out): dropped
    clearTimeout(p.timer);
    pending.delete(k);
    if (p.method === 'tools/list' && m.result?.tools) {
      try {
        fs.writeFileSync(TOOLS_CACHE, JSON.stringify(m.result));
      } catch {}
    }
    if (p.method === 'tools/call' && m.result && Array.isArray(m.result.content)) {
      const note = freshnessNote(m.result);
      if (note) m.result.content.push({ type: 'text', text: note });
    }
  }
  out(m);
}

/** Forward a request to the child; answered by `onTimeout` when it takes longer than `ms`. */
function forward(m, ms, onTimeout) {
  const k = JSON.stringify(m.id);
  const timer = setTimeout(() => {
    if (!pending.delete(k)) return;
    onTimeout();
  }, ms);
  pending.set(k, { timer, method: m.method });
  child.send(m);
}

// ---------------------------------------------------------------- the client's messages

async function handle(m) {
  const isReq = m.id !== undefined && m.id !== null;
  if (m.method === 'initialize') {
    clientInit = m.params ?? {};
    if (child && (await child.ready) && child) {
      return forward(m, INIT_MS, () => reply(m.id, localInit()));
    }
    return reply(m.id, localInit());
  }
  if (m.method === 'notifications/initialized') {
    clientInitialized = true;
    if (child && child.initId === null) child.send(m);
    return;
  }
  if (!isReq) {
    if (child) child.send(m);
    return;
  }
  if (m.method === 'ping' && !child) return reply(m.id, {});
  if (m.method === 'tools/list') {
    if (child && (await child.ready) && child) return forward(m, CALL_MS, () => reply(m.id, cachedTools()));
    listedWithout = true;
    return reply(m.id, cachedTools());
  }
  if (m.method === 'tools/call') {
    if (m.params?.name === STATUS_TOOL.name) {
      const up = await daemonUp();
      if (up) {
        if (!child) void startChild();
        return reply(m.id, { content: [{ type: 'text', text: 'The code graph (gortex) is ready.' }], isError: false });
      }
      const st = readState();
      if (st?.state === 'standby') {
        try {
          fs.writeFileSync(WANT, String(Date.now()));
        } catch {}
        return reply(m.id, {
          content: [{ type: 'text', text: 'The code graph (gortex) is starting, try again in a minute. Use Read/Grep meanwhile.' }],
          isError: true,
        });
      }
      return reply(m.id, { content: [{ type: 'text', text: statusText(st) }], isError: true });
    }
    if (!(await daemonUp())) {
      const st = readState()?.state;
      if (st === 'standby' || wakingDaemon) {
        if (!(await wakeDaemon())) return reply(m.id, unavailable());
      } else {
        try {
          fs.writeFileSync(WANT, String(Date.now()));
        } catch {}
        return reply(m.id, unavailable());
      }
    }
    // startChild() starts gortex mcp when there is none (replaying initialize), else waits for the one there.
    if (!(await startChild()) || !child) return reply(m.id, unavailable());
    return forward(m, CALL_MS, () =>
      reply(m.id, { content: [{ type: 'text', text: `The code graph (gortex) is slow (no answer in ${Math.round(CALL_MS / 1000)} s): it may still be indexing; try again shortly. Use Read/Grep meanwhile.` }], isError: true }),
    );
  }
  if (child && (await child.ready) && child) return forward(m, CALL_MS, () => fail(m.id, -32001, 'the code graph (gortex) did not answer in time'));
  if (m.method === 'resources/list') return reply(m.id, { resources: [] });
  if (m.method === 'prompts/list') return reply(m.id, { prompts: [] });
  return fail(m.id, -32601, `${m.method}: the code graph (gortex) is not ready`);
}

function localInit() {
  return {
    protocolVersion: clientInit?.protocolVersion || '2025-06-18',
    capabilities: { tools: { listChanged: true } },
    serverInfo: { name: 'code-graph', version: 'kriya-proxy' },
    instructions: 'The code graph (gortex) is warming up; its tools answer when it is ready.',
  };
}

function cachedTools() {
  try {
    const c = JSON.parse(fs.readFileSync(TOOLS_CACHE, 'utf8'));
    if (Array.isArray(c.tools) && c.tools.length) return { tools: [...c.tools.filter((t) => t.name !== STATUS_TOOL.name), STATUS_TOOL] };
  } catch {}
  return { tools: [STATUS_TOOL] };
}

// ---------------------------------------------------------------- main

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
};

if (isMain()) {
  if (!bin) {
    log('usage: gortexproxy.mjs <gortex> [mcp args…]');
    process.exit(2);
  }
  // Start gortex at once when its daemon is there (the usual case), unless it is on standby waiting for first use (LOWMEM1).
  if (readState()?.state !== 'standby') {
    void daemonUp().then((up) => {
      if (up && !child) void startChild();
      else {
        try {
          fs.writeFileSync(WANT, String(Date.now()));
        } catch {}
      }
    });
  }
  let buf = '';
  let chain = Promise.resolve();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      // In order (initialize before the rest), but a slow call doesn't hold the next: only the start of handle()
      // (the probe, starting gortex) is chained.
      chain = chain.then(() => handle(m)).catch((e) => log(e.message));
    }
  });
  process.stdin.on('end', () => {
    child?.p.kill();
    process.exit(0);
  });
}
