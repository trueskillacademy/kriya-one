#!/usr/bin/env node
// The upa MCP server over stdio, for an engine that can only take a session's token from a file (JAIL2, 0.4.14):
// Antigravity's mcp_config.json doesn't expand ${VAR} in headers, but agy starts a stdio server with its own
// environment, which carries the session's UPA_TOKEN (the jail clears it for the engine's commands; this is not one of
// them). So the config names this command and holds no token:
//   node upa-mcp-stdio.mjs <upa MCP url>        (UPA_TOKEN in the environment)
// It relays JSON-RPC messages as they are: stdin → POST <url> with "Authorization: Bearer $UPA_TOKEN", the answers →
// stdout. No token, no start: it never calls upa without one.
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const url = process.argv[2];
const token = process.env.UPA_TOKEN;
if (!url || !/^https?:\/\//.test(url)) {
  console.error('usage: UPA_TOKEN=… node upa-mcp-stdio.mjs <upa MCP url>');
  process.exit(2);
}
if (!token) {
  console.error('upa-mcp-stdio: no UPA_TOKEN in the environment: the session\'s token is needed to reach upa');
  process.exit(2);
}

const upa = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
const stdio = new StdioServerTransport();
const fail = (where, e) => console.error(`upa-mcp-stdio: ${where}: ${e?.message ?? e}`);

// A request upa couldn't answer still gets an answer (an error), so the engine doesn't wait for one forever.
stdio.onmessage = (m) =>
  upa.send(m).catch((e) => {
    fail('upa', e);
    if (m && typeof m === 'object' && 'id' in m && 'method' in m) stdio.send({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: `upa: ${e?.message ?? e}` } }).catch(() => {});
  });
upa.onmessage = (m) => stdio.send(m).catch((e) => fail('stdout', e));
upa.onerror = (e) => fail('upa', e);
stdio.onerror = (e) => fail('stdin', e);
stdio.onclose = () => {
  upa.close().catch(() => {});
  process.exit(0);
};
await upa.start();
await stdio.start();
