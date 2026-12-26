import type http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { callVerb, inputOf, verbsFor, type Caller } from './verbs.ts';

// The `upa` MCP server: stateless streamable HTTP, one server per request, scoped to the caller's role.

function buildServer(caller: Caller) {
  const server = new McpServer({ name: 'upa', version: '0.1.0' });
  for (const [name, v] of verbsFor(caller.role, caller)) {
    server.registerTool(name, { description: v.description, inputSchema: inputOf(v), ...(v.readOnly ? { annotations: { readOnlyHint: true } } : {}), ...(v.alwaysLoad ? { _meta: { 'anthropic/alwaysLoad': true } } : {}) }, async (args: unknown) => {
      try {
        const result = await callVerb(name, args, caller, 'mcp');
        return { content: [{ type: 'text' as const, text: JSON.stringify(result ?? { ok: true }, null, 2) }] };
      } catch (e) {
        return { content: [{ type: 'text' as const, text: `Error: ${(e as Error).message}` }], isError: true };
      }
    });
  }
  return server;
}

export async function handleMcp(req: http.IncomingMessage, res: http.ServerResponse, body: unknown, caller: Caller) {
  const server = buildServer(caller);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
