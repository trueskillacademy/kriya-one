import { spawn } from 'node:child_process';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { apiUrl, paths } from './config.ts';
import { scrubbedEnv } from './safeenv.ts';
import { refuseUpgrade } from './ws.ts';

// NAT-TD1 · Kriya's own tools for an engine in the native guard.
//
// A tool's MCP server is a stdio child of the engine, so it inherits the engine's sandbox. Where the engine process is
// wrapped (engineguard.ts engineWrapWanted: Antigravity and Codex on macOS, every engine on Linux and Windows), that
// sandbox hides <agent>/tool-data (nativeguard.ts alwaysBlockedPaths: the browser profile, Gmail's tokens), so the tool
// could not write its own data: browser_open under Antigravity failed with "EPERM … tool-data/web-browser/browserd.log".
// Claude Code on macOS is not wrapped, so its tools ran outside the guard, and worked.
//
// The same for every engine now: the engine is given a relay (bin/kriya-tool-relay.mjs, which runs in its sandbox and
// holds nothing but the session's token) and the Kriya server starts the tool's real MCP server outside the guard,
// exactly as its start-up check does (toolguard.ts checkMcp), and joins the two: JSON-RPC lines in, lines out. The
// engine still can't read tool-data, state/ or the vault; the tool, which is part of the app, can.
//
// Only the tools Kriya ships (under the app's tools/): one the assistant wrote (agent/tools/<slug>) keeps running
// in the engine's sandbox, so code the engine can write never gets a way out of it. The server decides what runs:
// the session's token names the session, and the session's own tool list (tools.ts mcpServersFor, the same entries
// it was configured with) gives the command and its environment; nothing in the request does.

/** The upgrade's path: /api/tool-mcp/<slug>. */
export const TOOL_MCP_PATH = '/api/tool-mcp/';
/** The upgrade's protocol name (a raw byte stream after the 101, not a WebSocket). */
export const TOOL_MCP_PROTOCOL = 'kriya-mcp-stdio';

type Entry = Record<string, unknown>;

/** Is this stdio MCP entry a tool Kriya ships (its UPA_TOOL_DIR in the app's tools/), not one the assistant wrote? */
export function isKriyaToolEntry(e: Entry, repoTools: string = paths.repoTools): boolean {
  if (e.type === 'http' || e.url || typeof e.command !== 'string') return false;
  const dir = (e.env as Record<string, unknown> | undefined)?.UPA_TOOL_DIR;
  if (typeof dir !== 'string' || !dir) return false;
  const rel = path.relative(path.resolve(repoTools), path.resolve(dir));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep);
}

/** The relay the engine starts instead of the tool's own server: the app's node, the relay, the URL; only the token. */
export function relayEntry(slug: string, token: string): Entry {
  return { type: 'stdio', command: process.execPath, args: [paths.toolRelay, `${apiUrl()}${TOOL_MCP_PATH}${slug}`], env: { UPA_TOKEN: token } };
}

/** Every Kriya tool among `servers` behind the relay (the others as they are). */
export function relayedServers(servers: Record<string, Entry>): Record<string, Entry> {
  const out: Record<string, Entry> = {};
  for (const [slug, e] of Object.entries(servers ?? {})) {
    const token = (e.env as Record<string, unknown> | undefined)?.UPA_TOKEN;
    out[slug] = isKriyaToolEntry(e) && typeof token === 'string' && token ? relayEntry(slug, token) : e;
  }
  return out;
}

/** What the server starts for a relay: the tool's own entry for that session, or why not (an HTTP status). */
export type BrokerResolve = (token: string | undefined, slug: string) => { command: string; args: string[]; env: Record<string, string>; cwd: string } | { status: number; error: string };

const KILL_GRACE_MS = 3000;
/** At most this many of one session's tool servers at once out here (the guard's process cap doesn't reach them). */
export const MAX_PER_SESSION = Number(process.env.KRIYA_TOOL_MCP_MAX || 32);
const live = new Map<string, number>();

/**
 * http.ts attachUpgrades (the panel's port): GET /api/tool-mcp/<slug> with `Upgrade: kriya-mcp-stdio` and the
 * session's bearer token. True when it was that path (answered or refused).
 */
export function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, resolve: BrokerResolve): boolean {
  const p = new URL(req.url ?? '/', 'http://local').pathname;
  if (!p.startsWith(TOOL_MCP_PATH)) return false;
  const slug = decodeURIComponent(p.slice(TOOL_MCP_PATH.length));
  if (String(req.headers.upgrade ?? '').toLowerCase() !== TOOL_MCP_PROTOCOL) return (refuseUpgrade(socket, 400, `Upgrade: ${TOOL_MCP_PROTOCOL} expected`), true);
  if (!/^[A-Za-z0-9_-]+$/.test(slug)) return (refuseUpgrade(socket, 404, 'no such tool'), true);
  const token = req.headers.authorization?.match(/^Bearer\s+(\S+)/i)?.[1];
  const r = resolve(token, slug);
  if ('status' in r) return (refuseUpgrade(socket, r.status, r.error), true);
  const key = token!;
  if ((live.get(key) ?? 0) >= MAX_PER_SESSION) return (refuseUpgrade(socket, 429, `this session already has ${MAX_PER_SESSION} tool servers running`), true);
  live.set(key, (live.get(key) ?? 0) + 1);

  const child = spawn(r.command, r.args, { cwd: r.cwd, env: { ...scrubbedEnv(), ...r.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let err = '';
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    const n = (live.get(key) ?? 1) - 1;
    if (n > 0) live.set(key, n);
    else live.delete(key);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill('SIGKILL'), KILL_GRACE_MS).unref();
    }
  };
  child.on('error', (e) => {
    console.error(`tool ${slug}: its MCP server did not start for the engine: ${e.message}`);
    socket.destroy();
  });
  child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
  child.on('exit', (code, sig) => {
    if (code && !ended) console.error(`tool ${slug}: its MCP server exited (${sig ?? `code ${code}`})${err ? `: ${err.trim().split('\n').slice(-3).join(' | ')}` : ''}`);
    socket.end();
  });
  child.stdin.on('error', () => {});
  socket.on('error', () => {});
  socket.on('close', end);
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: ${TOOL_MCP_PROTOCOL}\r\nconnection: Upgrade\r\n\r\n`);
  if (head?.length) child.stdin.write(head);
  socket.pipe(child.stdin);
  child.stdout.pipe(socket);
  return true;
}
