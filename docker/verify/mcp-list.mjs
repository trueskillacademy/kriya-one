// Start every MCP server in the master session's mcp.json the way Claude would (stdio, the entry's command, args and
// env) and list its tools. Run inside an agent container as the agent:
//   node /opt/upa/docker/verify/mcp-list.mjs
// Prints "<server>: <n> tools (<names>)" per server; exit 1 if any server fails to start or list.
import fs from 'node:fs';
import path from 'node:path';

const SDK = process.env.UPA_NODE_MODULES || new URL('../../node_modules', import.meta.url).pathname;
const { Client } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
const { StdioClientTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);

const mcp = JSON.parse(fs.readFileSync(path.join(process.env.UPA_HOME || '/agent', 'state', 'sessions', 'master', 'mcp.json'), 'utf8'));
let fails = 0;
for (const [name, entry] of Object.entries(mcp.mcpServers)) {
  if (!entry.command) { console.log(`${name}: skipped (${entry.type ?? 'not stdio'})`); continue; }
  const client = new Client({ name: 'verify', version: '1' });
  const started = Date.now();
  try {
    await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...entry.env } }));
    const { tools } = await client.listTools();
    console.log(`${name}: ${tools.length} tools in ${Date.now() - started} ms (${tools.map((t) => t.name).join(', ')})`);
  } catch (e) {
    fails++;
    console.log(`${name}: FAILED ${e.message}`);
  } finally {
    await client.close().catch(() => {});
  }
}
process.exit(fails ? 1 : 0);
