import fs from 'node:fs';
import { createRequire } from 'node:module';
import { matchRedirect } from './client.mjs';

// Signing an agent in: the page where the person says yes or no, the tokens, and the page to take it back.
//   - No cookies. The page sends the person's Firebase sign-in in a header, which no other site can do for them.
//   - What the browser sends back after "Allow" is checked from the start again; nothing is kept before that.
//   - Nobody is sent on without a click, not even with an error: a link here can't be used to lead people elsewhere.

export const SCOPES = ['read', 'write'];
const PARAMS = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'scope', 'resource', 'state'];

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
const need = createRequire(import.meta.url);
const file = (f) => fs.readFileSync(new URL(f, import.meta.url));
const lib = (f) => fs.readFileSync(need.resolve('firebase/app').replace(/([\\/]firebase)[\\/]app[\\/].*$/, `$1/${f}`));

class Refused extends Error {}

export function createOauth({ name, grants, clients, auth, config, emulator }) {
  const FILES = {
    '/oauth/page.js': ['text/javascript', file('./pages/page.js')],
    '/oauth/page.css': ['text/css', file('./pages/page.css')],
    '/oauth/firebase-app.js': ['text/javascript', lib('firebase-app-compat.js')],
    '/oauth/firebase-auth.js': ['text/javascript', lib('firebase-auth-compat.js')],
  };
  const local = emulator.auth ? ` http://${emulator.auth}` : '';
  const CSP = [
    "default-src 'none'", "script-src 'self' https://apis.google.com", "style-src 'self'", "img-src 'self' data:",
    `connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com${local}`,
    `frame-src https://${config.authDomain}${local}`, "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; ');
  const page = (status, title, body, data) =>
    new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><link rel="stylesheet" href="/oauth/page.css"></head><body><main>${body}</main>${data ? `<script type="application/json" id="data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script><script src="/oauth/firebase-app.js"></script><script src="/oauth/firebase-auth.js"></script><script src="/oauth/page.js"></script>` : ''}</body></html>`, {
      status,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': CSP, 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' },
    });
  const sign = { config, emulator: emulator.auth ?? null };

  /** Everything an agent asks for, or Refused. The same before the page and after the click. */
  async function asked(p, origin) {
    const client = await clients.get(p.client_id).catch((e) => {
      throw new Refused(e.client ? e.message : 'This client could not be checked.');
    });
    const back = matchRedirect(client.uris, p.redirect_uri);
    if (!back) throw new Refused('The answer would go to an address this client did not list.');
    if (p.response_type !== 'code') throw new Refused('This client asks in a way this app does not know.');
    if (p.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(p.code_challenge ?? '')) throw new Refused('This client does not protect the sign-in (PKCE with S256 is missing).');
    if (p.resource !== undefined && p.resource !== `${origin}/mcp`) throw new Refused('This client asks for another app.');
    if ((p.state ?? '').length > 2000) throw new Refused('This client sent too much.');
    const want = p.scope === undefined ? SCOPES : SCOPES.filter((s) => p.scope.split(' ').includes(s));
    if (!want.length) throw new Refused('This client asks for something this app does not have.');
    return { client, back, scopes: [...new Set(['read', ...want])], state: p.state };
  }
  const once = (q) => {
    const p = {};
    for (const k of PARAMS) {
      const all = q.getAll(k);
      if (all.length > 1) throw new Refused('This client said something twice.');
      if (all.length) p[k] = all[0];
    }
    return p;
  };
  const answer = (a, origin, more) => {
    const u = new URL(a.back.uri);
    for (const [k, v] of Object.entries({ ...more, ...(a.state !== undefined ? { state: a.state } : {}), iss: origin })) u.searchParams.set(k, v);
    return u.href;
  };

  async function authorize(url, origin) {
    try {
      const p = once(url.searchParams);
      const a = await asked(p, origin);
      const write = a.scopes.includes('write');
      return page(200, `${a.client.name} and ${name}`, `<h1><b>${esc(a.client.name)}</b> wants to use <b>${esc(name)}</b> for you</h1>
<dl><dt>Comes from</dt><dd>${esc(a.client.host)}</dd><dt>The answer goes to</dt><dd>${esc(a.back.host)}</dd></dl>
${a.back.local ? '<p class="note">That is a program on this computer. Go on only if you started this yourself just now.</p>' : ''}
<fieldset disabled><legend>It may</legend><label><input type="checkbox" checked disabled> See what you see in ${esc(name)}</label>${write ? `<label><input type="checkbox" id="write" checked> Add, change and delete what you can</label>` : ''}</fieldset>
<p id="who" role="status">One moment …</p><p id="err" role="alert"></p>
<div class="row"><button type="button" id="no">Don’t allow</button><button type="button" id="in" class="go" hidden>Sign in with Google</button><button type="button" id="yes" class="go" hidden>Allow</button></div>
<p class="small">You can take this back at any time: <a href="/oauth/access" target="_blank">what has access</a>.</p>`, { ...sign, ask: p });
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return page(400, 'This did not work', `<h1>This did not work</h1><p>${esc(e.message)}</p><p class="small">Nothing was allowed. Close this page and start again in the program you came from.</p>`);
    }
  }

  /** The signed-in person, from the header the page sends. Not one of this server's own sign-ins for an agent. */
  async function person(req) {
    const t = req.headers.get('authorization')?.match(/^Bearer ([\w.-]+)$/)?.[1];
    const d = t ? await auth.verifyIdToken(t, true).catch(() => null) : null;
    return d && d.firebase?.sign_in_provider !== 'custom' && d.kriya_agent !== true ? d.uid : null;
  }
  const signedOut = () => json(401, { error: 'Sign in first.' });

  async function decide(req, origin) {
    const b = await req.json().catch(() => null);
    if (!b || typeof b.ask !== 'object' || !b.ask || typeof b.allow !== 'boolean') return json(400, { error: 'That did not work.' });
    try {
      const a = await asked(once(new URLSearchParams(Object.entries(b.ask).filter(([, v]) => typeof v === 'string'))), origin);
      if (!b.allow) return json(200, { go: answer(a, origin, { error: 'access_denied' }) });
      const uid = await person(req);
      if (!uid) return signedOut();
      const scopes = b.write === true ? a.scopes : ['read'];
      const code = await grants.allow({ uid, client: a.client, redirect: a.back.uri, challenge: b.ask.code_challenge, scopes, resource: `${origin}/mcp` });
      return json(200, { go: answer(a, origin, { code }) });
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return json(400, { error: e.message });
    }
  }

  async function token(req) {
    if (!/^application\/x-www-form-urlencoded\b/i.test(req.headers.get('content-type') ?? '')) return json(400, { error: 'invalid_request' });
    const q = new URLSearchParams(await req.text());
    const p = Object.fromEntries(q);
    if ([...q.keys()].length !== Object.keys(p).length || !p.client_id) return json(400, { error: 'invalid_request' });
    const r = p.grant_type === 'authorization_code' ? await grants.redeem({ code: p.code, clientId: p.client_id, redirect: p.redirect_uri, verifier: p.code_verifier, resource: p.resource })
      : p.grant_type === 'refresh_token' ? await grants.refresh({ token: p.refresh_token, clientId: p.client_id, scope: p.scope, resource: p.resource })
        : { error: 'unsupported_grant_type' };
    return json(r.error ? 400 : 200, r);
  }

  /** True: the request comes from a page of this app. A browser says so itself; no other page can say it. */
  const own = (req, origin) => req.headers.get('origin') === origin && /^application\/json\b/i.test(req.headers.get('content-type') ?? '');

  return {
    metadata: (origin) => ({
      issuer: origin, authorization_endpoint: `${origin}/oauth/authorize`, token_endpoint: `${origin}/oauth/token`, revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'], scopes_supported: SCOPES,
      client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
    }),
    async handle(req, url, origin) {
      const at = `${req.method} ${url.pathname}`;
      const f = req.method === 'GET' && Object.hasOwn(FILES, url.pathname) ? FILES[url.pathname] : null;
      if (f) return new Response(f[1], { headers: { 'content-type': `${f[0]}; charset=utf-8`, 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff' } });
      if (at === 'GET /oauth/authorize') return authorize(url, origin);
      if (at === 'GET /oauth/access') return page(200, `What has access to ${name}`, `<h1>What has access to <b>${esc(name)}</b></h1><p id="who" role="status">One moment …</p><p id="err" role="alert"></p><ul id="list"></ul><div class="row"><button type="button" id="in" class="go" hidden>Sign in with Google</button></div>`, sign);
      if (at === 'POST /oauth/token') return token(req);
      if (at === 'POST /oauth/revoke') return await grants.revoke(new URLSearchParams(await req.text()).get('token')), new Response(null, { status: 200 });
      if (['POST /oauth/decide', 'POST /oauth/list', 'POST /oauth/remove'].includes(at)) {
        if (!own(req, origin)) return json(403, { error: 'Only this app’s own page may do that.' });
        if (at === 'POST /oauth/decide') return decide(req, origin);
        const uid = await person(req);
        if (!uid) return signedOut();
        if (at === 'POST /oauth/list') return json(200, { all: await grants.list(uid) });
        const gone = await grants.remove(uid, (await req.json().catch(() => null))?.id);
        return gone ? json(200, {}) : json(404, { error: 'That is not there any more.' });
      }
      return json(404, { error: 'not found' });
    },
  };
}
