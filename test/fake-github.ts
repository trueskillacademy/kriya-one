// A fake GitHub for tests (server/githubaccount.ts): the OAuth device flow (POST /login/device/code, POST
// /login/oauth/access_token for the device code and for a refresh), the REST calls Kriya makes (GET /user,
// GET /user/installations, GET /user/installations/:id/repositories) and the credential revocation API
// (POST /credentials/revoke). One server plays both github.com and api.github.com. No real app, no real token: the
// tokens are made up, shaped like a GitHub App's (ghu_ / ghr_). A test scripts the next answers to the poll.
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const CLIENT_ID = 'Iv23liFakeClientId01';
export const USER_CODE = 'WDJB-MJHT';

export type Poll = 'pending' | 'slow_down' | 'expired_token' | 'access_denied' | 'token' | 'device_flow_disabled';

export async function fakeGithub(o: { kind?: 'app' | 'oauth'; expiresIn?: number } = {}) {
  const kind = o.kind ?? 'app';
  let n = 0;
  const mint = (p: string) => `${p}_${'T'.repeat(4)}${String(++n).padStart(4, '0')}FakeGithubToken${'x'.repeat(14)}`;
  const s = {
    url: '',
    /** The poll's next answers, in order; when empty, 'pending'. */
    polls: [] as Poll[],
    /** Every request: method, path, the form/json body. */
    calls: [] as { method: string; path: string; body: Record<string, string>; auth: string }[],
    /** Tokens GitHub knows (access → its refresh) and the ones revoked. */
    live: new Map<string, string>(),
    revoked: [] as string[],
    /** The last access and refresh tokens issued. */
    access: '',
    refresh: '',
    deviceCodes: 0,
    expiresIn: o.expiresIn ?? 28800,
    refreshFails: false,
    close: () => Promise.resolve(),
  };
  const issue = () => {
    s.access = mint(kind === 'app' ? 'ghu' : 'gho');
    s.refresh = kind === 'app' ? mint('ghr') : '';
    s.live.set(s.access, s.refresh);
    return kind === 'app'
      ? { access_token: s.access, expires_in: s.expiresIn, refresh_token: s.refresh, refresh_token_expires_in: 15897600, scope: '', token_type: 'bearer' }
      : { access_token: s.access, scope: 'repo,read:org', token_type: 'bearer' };
  };
  const read = (req: http.IncomingMessage) =>
    new Promise<Record<string, string>>((resolve) => {
      const c: Buffer[] = [];
      req.on('data', (d) => c.push(d));
      req.on('end', () => {
        const t = Buffer.concat(c).toString();
        if (!t) return resolve({});
        try {
          resolve(JSON.parse(t));
        } catch {
          resolve(Object.fromEntries(new URLSearchParams(t)));
        }
      });
    });
  const json = (res: http.ServerResponse, status: number, body: unknown, h: Record<string, string> = {}) => res.writeHead(status, { 'content-type': 'application/json', ...h }).end(JSON.stringify(body));
  const authed = (req: http.IncomingMessage) => {
    const t = String(req.headers.authorization ?? '').replace(/^(Bearer|token)\s+/i, '');
    return s.live.has(t) && !s.revoked.includes(t);
  };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const body = await read(req);
    s.calls.push({ method: req.method ?? 'GET', path: u.pathname, body, auth: String(req.headers.authorization ?? '') });
    if (req.method === 'POST' && u.pathname === '/login/device/code') {
      if (body.client_id !== CLIENT_ID) return json(res, 404, { error: 'Not Found' });
      s.deviceCodes++;
      return json(res, 200, { device_code: `dev${s.deviceCodes}${'d'.repeat(36)}`, user_code: USER_CODE, verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 1 });
    }
    if (req.method === 'POST' && u.pathname === '/login/oauth/access_token') {
      if (body.client_secret) return json(res, 200, { error: 'unexpected_client_secret', error_description: 'the fake refuses a client secret: Kriya has none' });
      if (body.grant_type === 'refresh_token') {
        const old = [...s.live].find(([, r]) => r && r === body.refresh_token);
        if (!old || s.refreshFails) return json(res, 200, { error: 'bad_refresh_token', error_description: 'The refresh token passed is incorrect or expired.' });
        s.live.delete(old[0]);
        return json(res, 200, issue());
      }
      if (body.grant_type !== 'urn:ietf:params:oauth:grant-type:device_code') return json(res, 200, { error: 'unsupported_grant_type' });
      const next = s.polls.shift() ?? 'pending';
      if (next === 'token') return json(res, 200, issue());
      if (next === 'pending') return json(res, 200, { error: 'authorization_pending' });
      if (next === 'slow_down') return json(res, 200, { error: 'slow_down', interval: 2 });
      return json(res, 200, { error: next, error_description: `fake: ${next}` });
    }
    if (req.method === 'GET' && u.pathname === '/user') {
      if (!authed(req)) return json(res, 401, { message: 'Bad credentials' });
      return json(res, 200, { login: 'asha-k', id: 4242, name: 'Asha K', html_url: 'https://github.com/asha-k' }, kind === 'oauth' ? { 'x-oauth-scopes': 'repo, read:org' } : {});
    }
    if (req.method === 'GET' && u.pathname === '/user/installations') {
      if (!authed(req)) return json(res, 401, { message: 'Bad credentials' });
      return json(res, 200, { total_count: 1, installations: [{ id: 77, account: { login: 'asha-k' }, repository_selection: 'selected' }] });
    }
    if (req.method === 'GET' && u.pathname === '/user/installations/77/repositories') {
      if (!authed(req)) return json(res, 401, { message: 'Bad credentials' });
      return json(res, 200, { total_count: 2, repositories: [{ full_name: 'asha-k/bakery-site' }, { full_name: 'asha-k/order-tool' }] });
    }
    if (req.method === 'POST' && u.pathname === '/credentials/revoke') {
      const list = (body as unknown as { credentials?: string[] }).credentials ?? [];
      for (const t of list) s.revoked.push(t);
      return json(res, 202, {});
    }
    json(res, 404, { message: 'Not Found' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  s.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  s.close = () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r())));
  return s;
}
