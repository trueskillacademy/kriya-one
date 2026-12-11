// S10: the tool app backend's own gate. The Kriya server starts it (server/apps.ts ensureApp) with KRIYA_TOOL_TOKEN,
// a random secret per start, and its proxy adds `X-Kriya-Tool-Token: <token>` to every request and WebSocket upgrade
// it forwards; any other local program (another OS user, an unguarded engine, a page's fetch to 127.0.0.1) that
// reaches the loopback port without it gets 401. Also accepted: `Authorization: Bearer <token>`.
// KRIYA_TOOL_TOKEN unset (a standalone run: `PORT=8231 node server.mjs`, an older server): every request passes, as
// before. Self-contained (tools don't import each other): tools/android-device/server.mjs has the same few lines.
import crypto from 'node:crypto';

export const TOOL_TOKEN_HEADER = 'x-kriya-tool-token';

/** The token this backend expects ('' = none set: open, as before). */
export const toolToken = (env = process.env) => String(env.KRIYA_TOOL_TOKEN ?? '');

const same = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** Does the request carry the token (header, or a bearer)? True when no token is set. */
export function checkToolToken(req, token = toolToken()) {
  if (!token) return true;
  const h = req.headers?.[TOOL_TOKEN_HEADER];
  if (typeof h === 'string' && same(h, token)) return true;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(String(req.headers?.authorization ?? ''));
  return !!m && same(m[1], token);
}

/** An HTTP request without the token: 401, and true (the caller stops). */
export function refuseHttp(req, res, token = toolToken()) {
  if (checkToolToken(req, token)) return false;
  res.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ error: 'this tool app answers the Kriya server only' }));
  return true;
}

/** A WebSocket upgrade without the token: 401 on the raw socket, which is closed. True when refused. */
export function refuseUpgrade(req, socket, token = toolToken()) {
  if (checkToolToken(req, token)) return false;
  socket.on('error', () => {});
  try {
    socket.end('HTTP/1.1 401 Unauthorized\r\ncontent-type: text/plain\r\ncontent-length: 0\r\nconnection: close\r\n\r\n', () => socket.destroy());
  } catch {
    socket.destroy();
  }
  return true;
}

/**
 * Wrap a request handler and guard an http.Server: every request and every upgrade needs the token. A backend
 * without WebSockets of its own gets its upgrades closed after the check (a 401 without the token, else a plain close).
 */
export function guardServer(server, { token = toolToken(), onUpgrade = null } = {}) {
  server.on('upgrade', (req, socket, head) => {
    if (refuseUpgrade(req, socket, token)) return;
    if (onUpgrade) return onUpgrade(req, socket, head);
    socket.destroy();
  });
  return server;
}
