#!/usr/bin/env node
// TL1 · Runs the MCP server of a tool the user added, and restarts it when reload_tools took in a change of its code or
// manifest (server/tools.ts mcpServersFor; server/toolguard.ts writes <tool>/.git/kriya-version after the start-up check).
//   node kriya-tool-run.mjs <tool folder>
// The session starts this instead of the tool, in the same place (a worker's sandbox) and with the same environment, so
// the tool can do no more than before. Lines pass through as they are. At a new version:
//   - a call in flight may end (UPA_TOOL_DRAIN_S, 20 s), then it gets a plain error; calls made meanwhile wait;
//   - the new server gets the session's own `initialize` again, and the session is told to look at the tools again;
//   - when the new code does not start, every call says so, until a next version starts.
// A server that ends by itself ends this too, as the session knew it before.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const dir = process.argv[2];
if (!dir) {
  process.stderr.write('usage: node kriya-tool-run.mjs <tool folder>\n');
  process.exit(2);
}
const slug = path.basename(dir);
const LOOK_MS = 1000;
const START_MS = 20_000;
const DRAIN_MS = (Number(process.env.UPA_TOOL_DRAIN_S) || 20) * 1000;

const version = () => {
  try {
    return fs.readFileSync(path.join(dir, '.git', 'kriya-version'), 'utf8');
  } catch {
    return '';
  }
};
const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');

/** The engines start a tool on Windows this way too (npx.cmd and the like). */
const start = process.platform === 'win32' ? await import('cross-spawn').then((m) => m.default, () => spawn) : spawn;

let at = version();
let child = null; // null: the new code does not start (broken says why)
let broken = '';
let closing = false;
let restarting = false;
let init = null; // the session's initialize, for the next server
const inFlight = new Map(); // id → method: asked of the running server, not answered
const waiting = []; // lines that came during a restart

function launch() {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).mcp;
  if (!m?.command) throw new Error('its manifest.json names no MCP server');
  const args = (m.args ?? []).map((a) => (fs.existsSync(path.join(dir, a)) ? path.join(dir, a) : a));
  const c = start(m.command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  c.said = '';
  c.stderr.on('data', (d) => {
    process.stderr.write(d);
    c.said = (c.said + d).slice(-2000);
  });
  c.stdin.on('error', () => {});
  c.gone = new Promise((r) => {
    c.on('error', (e) => {
      c.said += e.message;
      process.stderr.write(`the tool "${slug}" can't start: ${e.message}\n`);
      r(1);
    });
    c.on('close', (code) => r(code ?? 1));
  });
  readline.createInterface({ input: c.stdout, crlfDelay: Infinity }).on('line', (l) => (c.line ?? fromServer)(l));
  void c.gone.then((code) => c === child && !restarting && process.exit(code));
  return c;
}

function fromServer(line) {
  const m = parse(line);
  if (m && m.id != null && !m.method) {
    const method = inFlight.get(m.id);
    inFlight.delete(m.id);
    // The list of tools can change with a restart.
    if (method === 'initialize' && m.result?.capabilities) {
      m.result.capabilities.tools = { ...m.result.capabilities.tools, listChanged: true };
      return out(m);
    }
  }
  process.stdout.write(line + '\n');
}

/** An answer that is not the tool's: for a call as its result, so the assistant reads it. */
function refuse(id, method, text) {
  out(method === 'tools/call' ? { id, result: { content: [{ type: 'text', text }], isError: true } } : { id, error: { code: -32000, message: text } });
}

function fromSession(line) {
  if (!line.trim()) return;
  if (version() !== at) void restart();
  if (restarting) return void waiting.push(line);
  const m = parse(line);
  if (m?.method === 'initialize') init = m;
  if (!child) {
    if (m?.id != null && m.method) refuse(m.id, m.method, broken);
    return;
  }
  if (m?.id != null && m.method) inFlight.set(m.id, m.method);
  child.stdin.write(line + '\n');
}

async function stop(c) {
  c.line = () => {};
  c.stdin.end();
  c.kill('SIGTERM');
  const t = setTimeout(() => c.kill('SIGKILL'), 3000);
  await c.gone;
  clearTimeout(t);
}

/** The new server has answered the session's initialize; else the reason, as an error. */
async function ready(c) {
  if (!init) return;
  let t;
  const why = await Promise.race([
    new Promise((r) => {
      c.line = (l) => {
        const m = parse(l);
        if (m?.id === init.id && !m.method) r(m.error ? `it answered with an error: ${JSON.stringify(m.error).slice(0, 300)}` : '');
      };
      c.stdin.write(JSON.stringify(init) + '\n');
    }),
    c.gone.then(() => c.said.trim().slice(-600) || 'it ended at once'),
    new Promise((r) => (t = setTimeout(() => r(`no answer within ${START_MS / 1000} s`), START_MS))),
  ]);
  clearTimeout(t);
  if (why) throw new Error(why);
  c.line = null;
  c.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
}

async function restart() {
  if (restarting || closing) return;
  restarting = true;
  if (child) {
    for (const end = Date.now() + DRAIN_MS; inFlight.size && Date.now() < end; ) await Promise.race([child.gone, new Promise((r) => setTimeout(r, 50))]);
    await stop(child);
    for (const [id, method] of inFlight) refuse(id, method, `The tool "${slug}" was changed and restarted while this ran, so it has no result. It may have been done in part: check, then call it again.`);
    inFlight.clear();
    child = null;
  }
  at = version(); // the code as it is now: a change during the wait is in it
  let c = null;
  try {
    c = launch();
    await ready(c);
    child = c;
    broken = '';
  } catch (e) {
    if (c) await stop(c);
    broken = `The tool "${slug}" was changed, and its new code does not start: ${e.message}. Repair it, then call reload_tools.`;
    process.stderr.write(broken + '\n');
  }
  restarting = false;
  if (closing) return void close();
  if (child && init) out({ method: 'notifications/tools/list_changed' });
  for (const l of waiting.splice(0)) fromSession(l);
}

/** The session is over: the tool sees the end of its input, and goes. */
function close() {
  closing = true;
  if (restarting) return;
  if (!child) process.exit(0);
  child.stdin.end();
  setTimeout(() => child.kill('SIGTERM'), 5000).unref();
}

try {
  child = launch();
} catch (e) {
  process.stderr.write(`the tool "${slug}" can't start: ${e.message}\n`);
  process.exit(1);
}
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', fromSession).on('close', close);
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'])
  process.on(s, () => {
    child?.kill('SIGTERM');
    setTimeout(() => process.exit(1), child ? 3000 : 0);
  });
setInterval(() => version() !== at && void restart(), LOOK_MS).unref();
