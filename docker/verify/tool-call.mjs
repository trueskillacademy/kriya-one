// Call one tool exactly the way the master's Claude would: the stdio server entry (command, args, env) from the
// master session's mcp.json. Run inside an agent container as the agent:
//   node /opt/upa/docker/verify/tool-call.mjs <server> <tool> '<json args>'
// Prints the tool's text result (exit 1 on a tool error).
import fs from 'node:fs';
import path from 'node:path';

const SDK = process.env.UPA_NODE_MODULES || new URL('../../node_modules', import.meta.url).pathname;
const { Client } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
const { StdioClientTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);

const [server, tool, args = '{}'] = process.argv.slice(2);
const mcp = JSON.parse(fs.readFileSync(path.join(process.env.UPA_HOME || '/agent', 'state', 'sessions', 'master', 'mcp.json'), 'utf8'));
const entry = mcp.mcpServers[server];
if (!entry) throw new Error(`no MCP server "${server}" in the master's mcp.json (have: ${Object.keys(mcp.mcpServers).join(', ')})`);
// Only PATH and HOME from this shell, the rest from the entry, so missing UPA_TOOL_ENV names would show.
const transport = new StdioClientTransport({ command: entry.command, args: entry.args, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...entry.env } });
const client = new Client({ name: 'verify', version: '1' });
await client.connect(transport);
const r = await client.callTool({ name: tool, arguments: JSON.parse(args) });
console.log(r.content.map((c) => c.text ?? `[${c.type}]`).join('\n'));
await client.close();
process.exit(r.isError ? 1 : 0);
