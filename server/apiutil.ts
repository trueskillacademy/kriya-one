import type http from 'node:http';

// Small helpers for the server's JSON routes, and this agent's identity (UPA_AGENT_ID / UPA_AGENT_NAME).

export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

// Read at call time (not cached), so tests can set them per process.
export const env = {
  agentId: () => process.env.UPA_AGENT_ID ?? '',
  agentName: () => process.env.UPA_AGENT_NAME ?? '',
};

export function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export async function body(req: http.IncomingMessage, limit = 256 * 1024) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new ApiError('request too large', 413);
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new ApiError('invalid JSON');
  }
}
