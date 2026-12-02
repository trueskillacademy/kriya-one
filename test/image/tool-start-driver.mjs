// Runs inside the agent image as the agent user (test/image/tools-start.image.ts mounts it): starts every builtin
// tool (/opt/upa/tools/*) the way upa does, with only the environment upa gives it (server/tools.ts stdioEntry,
// server/apps.ts ensureApp) and none of the tests' overrides (no *_STATE, no fake adb or helper): each MCP server
// must answer `initialize` and `tools/list`, and each app.start backend must listen on $PORT. Prints one JSON line.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const ROOT = process.argv[2] || '/opt/upa/tools';
const HOME = process.env.UPA_HOME || '/agent';
const TIMEOUT = 25_000;
const base = { PATH: process.env.PATH, HOME: process.env.HOME || '/home/agent', UPA_HOME: HOME, UPA_API: 'http://127.0.0.1:9', UPA_TOKEN: 'image-test' };

function kill(c) {
  try { process.kill(-c.pid, 'SIGKILL'); } catch { try { c.kill('SIGKILL'); } catch {} }
}

function mcp(dir, m) {
  return new Promise((resolve) => {
    const args = (m.mcp.args ?? []).map((a) => (fs.existsSync(path.join(dir, a)) ? path.join(dir, a) : a));
    const c = spawn(m.mcp.command, args, { cwd: HOME, env: { ...base, UPA_TOOL_DIR: dir }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let out = '', err = '', init = null;
    const done = (r) => { clearTimeout(t); kill(c); resolve({ ...r, stderr: err.slice(-800) }); };
    const t = setTimeout(() => done({ ok: false, why: `no answer within ${TIMEOUT / 1000}s` }), TIMEOUT);
    c.on('error', (e) => done({ ok: false, why: e.message }));
    c.on('exit', (code, sig) => done({ ok: false, why: `exited (${code ?? sig}) before answering` }));
    c.stderr.on('data', (d) => { err += d; });
    c.stdout.on('data', (d) => {
      out += d;
      let i;
      while ((i = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, i);
        out = out.slice(i + 1);
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) {
          if (!msg.result?.serverInfo) return done({ ok: false, why: `initialize: ${JSON.stringify(msg.error ?? msg).slice(0, 300)}` });
          init = msg.result.serverInfo;
          c.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
          c.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
        } else if (msg.id === 2) {
          const tools = (msg.result?.tools ?? []).map((x) => x.name);
          return done(tools.length ? { ok: true, server: init, tools } : { ok: false, why: 'tools/list empty' });
        }
      }
    });
    c.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'image-test', version: '1' } } })}\n`);
  });
}

const free = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const listening = (port) => new Promise((r) => { const s = net.connect(port, '127.0.0.1', () => (s.end(), r(true))); s.on('error', () => r(false)); });

async function app(dir, m) {
  const port = await free();
  const c = spawn('bash', [path.join(dir, m.app.start)], { cwd: dir, env: { ...base, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let err = '', exited = null;
  c.stdout.on('data', () => {});
  c.stderr.on('data', (d) => { err += d; });
  c.on('exit', (code, sig) => { exited = code ?? sig; });
  const until = Date.now() + TIMEOUT;
  let ok = false;
  while (Date.now() < until && exited === null && !(ok = await listening(port))) await new Promise((r) => setTimeout(r, 200));
  kill(c);
  return ok ? { ok: true, port } : { ok: false, why: exited !== null ? `exited (${exited}) on start` : `did not listen on $PORT within ${TIMEOUT / 1000}s`, stderr: err.slice(-800) };
}

const results = {};
for (const slug of fs.readdirSync(ROOT).sort()) {
  const dir = path.join(ROOT, slug);
  let m;
  try { m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch { continue; }
  const r = (results[slug] = {});
  if (m.mcp) r.mcp = await mcp(dir, m);
  if (m.app?.start) r.app = await app(dir, m);
}
console.log(JSON.stringify(results));
process.exit(0);
