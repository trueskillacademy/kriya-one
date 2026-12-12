#!/usr/bin/env node
// NAT-TD1 · A Kriya tool's MCP server for an engine that runs in the native guard (server/toolbroker.ts).
// The engine starts this instead of the tool, in its own sandbox:
//   node kriya-tool-relay.mjs <server>/api/tool-mcp/<slug>        (UPA_TOKEN in the environment)
// It asks the Kriya server (outside the guard) to start that tool's MCP server for this session, and relays bytes as
// they are: stdin → the tool, the tool → stdout. It holds nothing but the session's token, and reads no file: the
// tool's data (<agent>/tool-data/<slug>) stays hidden from the engine; only the tool, out there, writes it.
import http from 'node:http';

const PROTOCOL = 'kriya-mcp-stdio';
const url = process.argv[2];
const token = process.env.UPA_TOKEN;
const fail = (msg) => {
  process.stderr.write(`kriya-tool-relay: ${msg}\n`);
  process.exit(2);
};
if (!url || !/^http:\/\/[^/]+\/api\/tool-mcp\/[A-Za-z0-9_-]+$/.test(url)) fail('usage: UPA_TOKEN=… node kriya-tool-relay.mjs http://127.0.0.1:<port>/api/tool-mcp/<slug>');
if (!token) fail("no UPA_TOKEN in the environment: the session's token is needed to reach the Kriya server");

const u = new URL(url);
const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, headers: { connection: 'Upgrade', upgrade: PROTOCOL, authorization: `Bearer ${token}` } });
req.on('upgrade', (_res, socket, head) => {
  socket.setNoDelay(true);
  if (head?.length) process.stdout.write(head);
  socket.pipe(process.stdout, { end: false });
  process.stdin.pipe(socket);
  // The engine closed its end: let the tool see EOF, and go when it has (or soon after, whatever it does).
  process.stdin.on('end', () => setTimeout(() => process.exit(0), 5000).unref());
  socket.on('error', (e) => fail(`the Kriya server: ${e.message}`));
  // The tool ended: flush what it said, then go.
  socket.on('close', () => process.stdout.write('', () => process.exit(0)));
});
req.on('response', (res) => {
  let body = '';
  res.setEncoding('utf8');
  res.on('data', (d) => body.length < 2000 && (body += d));
  res.on('end', () => {
    let why = body;
    try {
      why = JSON.parse(body).error ?? body;
    } catch {}
    fail(`the Kriya server refused ${u.pathname.split('/').pop()} (${res.statusCode}): ${why}`);
  });
});
req.on('error', (e) => fail(`can't reach the Kriya server at ${u.host}: ${e.message}`));
req.end();
