import type http from 'node:http';
import { z } from 'zod';
import { config } from './config.ts';
import * as relay from './phonerelay.ts';
import type { Caller } from './verbs.ts';

// The user's real phone, agent side (docs/PHONE-LINK.md). The android-device tool drives a phone linked to this
// Kriya One (onephones.ts, the relay in server/phonerelay.ts) through this server:
//   - the verb phone_link (tools only): list the phones, one request to a phone, a ticket for the live view;
//   - GET /api/phone-link/<id>/video and POST /api/phone-link/<id>/input with that ticket (x-phone-ticket), for the
//     tool's live-view backend (it has no session token).
// Every phone here is the one user's. Kriya One only.

const ID = z.string().regex(/^d[a-f0-9]{4,16}$/);
const isOne = () => config.mode === 'one';
const enabled = () => isOne();
const ONE: relay.Caller = { id: 'one', owner: 'one' };

/** The phone calls, answered by the relay in this process. */
async function local(method: string, p: string, body?: any): Promise<{ status: number; j: any }> {
  try {
    if (p === '/phones' && method === 'GET') return { status: 200, j: { phones: relay.phonesOf(ONE.owner!) } };
    const m = /^\/phones\/(d[a-f0-9]{4,16})\/(call|ticket)$/.exec(p);
    if (!m) return { status: 404, j: { error: 'not found' } };
    if (m[2] === 'ticket') {
      relay.phoneFor(ONE, m[1]!);
      return { status: 200, j: relay.ticketFor(ONE, m[1]!) };
    }
    return { status: 200, j: { ok: true, result: await relay.call(ONE, m[1]!, String(body?.op ?? ''), body?.args) } };
  } catch (e) {
    if (e instanceof relay.PhoneError) return { status: e.status, j: { ok: false, error: e.message, code: e.code } };
    if (e instanceof relay.RelayError) return { status: e.status, j: { ok: false, error: e.message } };
    throw e;
  }
}

async function lp(method: string, p: string, body?: unknown) {
  if (!isOne()) return { status: 503, j: { ok: false, code: 'off', error: 'phones are in Kriya One only' } };
  return local(method, p, body);
}

export const PHONE_VERBS = {
  phone_link: {
    description: 'android-device tool: the user\'s own phones linked to the launchpad, or to Kriya One (list), one request to a phone (call: op + args, PHONE-LINK v1), or a ticket for the live view (ticket).',
    input: {
      action: z.enum(['list', 'call', 'ticket']),
      phone: ID.optional(),
      op: z.string().regex(/^[a-z_]{2,30}$/).optional(),
      args: z.record(z.string(), z.unknown()).optional(),
    },
    roles: [] as Caller['role'][],
    forTools: true,
    enabled,
    run: async (a: { action: 'list' | 'call' | 'ticket'; phone?: string; op?: string; args?: Record<string, unknown> }) => {
      if (a.action === 'list') {
        const r = await lp('GET', '/phones');
        return r.status === 200 ? { ok: true, phones: r.j.phones ?? [] } : { ok: false, code: r.j.code ?? 'error', error: r.j.error ?? `HTTP ${r.status}` };
      }
      if (!a.phone) return { ok: false, code: 'bad_args', error: 'give phone (an id from action list)' };
      if (a.action === 'ticket') {
        const r = await lp('POST', `/phones/${a.phone}/ticket`, {});
        return r.status === 200 ? { ok: true, ...r.j } : { ok: false, code: r.j.code ?? 'error', error: r.j.error ?? `HTTP ${r.status}` };
      }
      if (!a.op) return { ok: false, code: 'bad_args', error: 'give op' };
      const r = await lp('POST', `/phones/${a.phone}/call`, { op: a.op, args: a.args ?? {} });
      if (r.status === 200) return { ok: true, result: r.j.result ?? {} };
      return { ok: false, code: r.j.code ?? (r.status === 404 ? 'no_such_phone' : 'error'), error: r.j.error ?? `HTTP ${r.status}`, status: r.status };
    },
  },
};

/** /api/phone-link/<id>/(video|input): the live view's backend, with its ticket. True when handled. */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  const m = /^\/api\/phone-link\/(d[a-f0-9]{4,16})\/(video|input)$/.exec(url.pathname);
  if (!m) return false;
  const send = (status: number, j: unknown) => void res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(j));
  const ticket = String(req.headers['x-phone-ticket'] ?? '');
  if (!/^plt_[\w-]{20,64}$/.test(ticket)) return send(401, { error: 'a phone ticket is required' }), true;
  if (!isOne()) return send(503, { error: 'phones are in Kriya One only' }), true;
  return oneRoute(req, res, m[1]!, m[2] as 'video' | 'input', ticket, send);
}

/** Kriya One: the live view's video and input, from the relay in this process (the ticket checked there). */
async function oneRoute(req: http.IncomingMessage, res: http.ServerResponse, id: string, what: 'video' | 'input', ticket: string, send: (status: number, j: unknown) => void): Promise<boolean> {
  try {
    relay.phoneFor(ONE, id);
    relay.checkTicket(ONE, id, ticket);
    if (what === 'video') {
      if (req.method !== 'GET') return send(405, { error: 'GET' }), true;
      relay.streamVideo(req, res, ONE, id);
      return true;
    }
    if (req.method !== 'POST') return send(405, { error: 'POST' }), true;
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of req) {
      n += (c as Buffer).length;
      if (n > 64 * 1024) return send(413, { error: 'too much input at once' }), true;
      chunks.push(c as Buffer);
    }
    let b: any;
    try {
      b = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      return send(400, { error: 'bad JSON' }), true;
    }
    return send(200, relay.input(id, b?.events)), true;
  } catch (e) {
    if (e instanceof relay.PhoneError) return send(e.status, { ok: false, error: e.message, code: e.code }), true;
    if (e instanceof relay.RelayError) return send(e.status, { error: e.message }), true;
    throw e;
  }
}
