import http from 'node:http';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getOAuthProtectedResourceMetadataUrl, oauthMetadataResponse, OAuthError, OAuthErrorCode, requireBearerAuth } from '@modelcontextprotocol/server';
import { createClients } from './server/client.mjs';
import { createGrants } from './server/grants.mjs';
import { createLimiter, listener, originFor } from './server/http.mjs';
import * as z from 'zod';
import { createMcp } from './server/mcp.mjs';
import { createOauth, SCOPES } from './server/oauth.mjs';
import { createPeople } from './server/person.mjs';
import { readVerbs } from './server/verbs.mjs';

// Lets AI agents use this app, for a person who signed in and agreed. Kriya's own template (templates/webapp-agents):
// at publishing Kriya takes these files from itself, and only verbs.mjs from the app. No secret is needed or kept.

/** `app` is what Google's functions-framework starts; the tests start it with their own parts. */
export function createServer(env, { about = {}, verbs, clients = createClients() }) {
  const emulator = { auth: env.FIREBASE_AUTH_EMULATOR_HOST, firestore: env.FIRESTORE_EMULATOR_HOST };
  // Against an emulator every sign-in counts, also an unsigned one: never online.
  if (env.K_SERVICE && !env.KRIYA_LOCAL && (emulator.auth || emulator.firestore)) throw new Error('an emulator is set, online');
  const config = JSON.parse(env.FIREBASE_WEB_CONFIG);
  const site = { origin: new URL(env.PUBLIC_ORIGIN).origin, site: env.SITE_ID };
  const name = env.APP_NAME;
  const admin = getApps()[0] ?? initializeApp({ projectId: config.projectId });
  const auth = getAuth(admin);
  const grants = createGrants({ db: getFirestore(admin) });
  const oauth = createOauth({ name, grants, clients, auth, config, emulator });
  const mcp = createMcp({ name, instructions: about.instructions, verbs: readVerbs(verbs, z), people: createPeople({ auth, config, emulator }) });
  const limit = createLimiter();

  const verifier = {
    async verifyAccessToken(token) {
      const g = await grants.check(token);
      if (!g) throw new OAuthError(OAuthErrorCode.InvalidToken, 'This permission is over. Sign in again.');
      return { token, clientId: g.clientId, scopes: g.scopes, expiresAt: Math.floor(g.expiresAt / 1000), resource: new URL(g.resource), extra: { uid: g.uid, grant: g.grant } };
    },
  };
  const slow = () => new Response(null, { status: 429, headers: { 'retry-after': '60', 'cache-control': 'no-store' } });

  return async function handle(req) {
    const url = new URL(req.url);
    const origin = originFor(req.headers, site);
    const from = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim();
    if (!limit.ok('all', 6000) || !limit.ok(`ip ${from}`, 600)) return slow();
    if (url.pathname === '/mcp') {
      const by = req.headers.get('origin');
      if (by && by !== origin) return new Response(null, { status: 403 });
      const here = new URL(`${origin}/mcp`);
      const who = await requireBearerAuth({ verifier, expectedResource: here, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(here) })(req);
      if (who instanceof Response) return who;
      if (!limit.ok(`grant ${who.extra.grant}`, 120)) return slow();
      const r = await mcp.fetch(req, { authInfo: who });
      r.headers.set('cache-control', 'no-store');
      return r;
    }
    if (url.pathname.startsWith('/oauth/')) return oauth.handle(req, url, origin);
    if (url.pathname === '/.well-known/oauth-protected-resource') url.pathname += '/mcp';
    return oauthMetadataResponse(new Request(url, { method: req.method, headers: req.headers }), { oauthMetadata: oauth.metadata(origin), resourceServerUrl: new URL(`${origin}/mcp`), scopesSupported: SCOPES, resourceName: name })
      ?? new Response(null, { status: 404 });
  };
}

let handle;
const start = async () => (handle ??= createServer(process.env, await import('./verbs.mjs')));
if (process.env.PUBLIC_ORIGIN) await start(); // a wrong verbs.mjs is seen when the server starts, not at the first call
export const app = listener(async (req) => (await start())(req));

if (process.argv[1] === import.meta.filename) {
  const port = Number(process.env.PORT) || 8080;
  http.createServer(app).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`));
}
