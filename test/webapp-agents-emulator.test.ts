import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { freePort, tmpDir } from './harness.ts';

// The whole way against Google's emulators, with the official MCP client: an agent asks, a person signs in and agrees,
// the agent lists and adds; and everything that must be refused. Its packages are not Kriya's, so it runs only with
//   KRIYA_AGENTS_DEPS    a folder with node_modules: those of templates/webapp-agents and @modelcontextprotocol/client
//   KRIYA_FIREBASE_BIN   firebase-tools' lib/bin/firebase.js (Java 21 on the PATH)
// A small stand-in is Firebase Hosting here: the page's files, the four rewrites, only the cookie `__session`.
// AGENTS_SHOTS=<folder> keeps pictures.

const DEPS = process.env.KRIYA_AGENTS_DEPS;
const BIN = process.env.KRIYA_FIREBASE_BIN;
const REPO = path.resolve(import.meta.dirname, '..');
const APP = path.join(REPO, 'test', 'fixtures', 'webapp-agents', 'app');
const ID = 'https://agent.example/oauth/client.json';
const OTHER = 'https://other.example/client.json';
const BACK = 'http://127.0.0.1:7777/callback';
const DOCS = {
  [ID]: { client_id: ID, client_name: 'Example agent', redirect_uris: ['http://127.0.0.1/callback', 'https://agent.example/back'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
  [OTHER]: { client_id: OTHER, client_name: 'Other agent', redirect_uris: ['https://other.example/back'] },
};
const PROJECT = 'demo-agents';
const CONFIG = { apiKey: 'demo-key', authDomain: `${PROJECT}.firebaseapp.com`, projectId: PROJECT, appId: '1:1:web:1' };

describe('AI agents use a web app', { skip: !DEPS || !BIN ? 'needs KRIYA_AGENTS_DEPS and KRIYA_FIREBASE_BIN' : false }, () => {
  const kids: ChildProcess[] = [];
  let front: http.Server;
  let origin = '';
  let ports: { auth: number; store: number; server: number };
  let sdk: any;
  let log = ''; // the server's, not the emulators'
  const people: Record<string, { uid: string; token: string }> = {};
  const dir = tmpDir('webapp-agents');

  const run = (cmd: string, args: string[], env: Record<string, string>, ready: RegExp, cwd = dir) =>
    new Promise<ChildProcess>((ok, no) => {
      const c = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, detached: true });
      kids.push(c);
      let out = '';
      const on = (d: Buffer) => ((out += d), args[0]!.endsWith('serve.mjs') && (log += d), process.env.AGENTS_LOG && fs.appendFileSync(process.env.AGENTS_LOG, `[${path.basename(args[0]!)}] ${d}`), ready.test(out) && ok(c));
      c.stdout!.on('data', on), c.stderr!.on('data', on);
      c.on('exit', () => no(new Error(`${args[0]} ended:\n${out}`)));
    });
  const store = (p: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${ports.store}/v1/projects/${PROJECT}/databases/(default)/documents/${p}`, { ...init, headers: { authorization: 'Bearer owner', 'content-type': 'application/json' } });

  before(async () => {
    ports = { auth: await freePort(), store: await freePort(), server: await freePort() };
    fs.copyFileSync(path.join(APP, 'firestore.rules'), path.join(dir, 'firestore.rules'));
    fs.writeFileSync(path.join(dir, 'firebase.json'), JSON.stringify({ firestore: { rules: 'firestore.rules' }, emulators: { auth: { port: ports.auth, host: '127.0.0.1' }, firestore: { port: ports.store, host: '127.0.0.1', websocketPort: await freePort() }, ui: { enabled: false }, hub: { port: await freePort() }, logging: { port: await freePort() }, singleProjectMode: true } }));
    const srv = path.join(dir, 'agents');
    fs.cpSync(path.join(REPO, 'templates', 'webapp-agents'), srv, { recursive: true });
    // One verb more, with a wrong label: it is marked 'read' and tries to write.
    const own = fs.readFileSync(path.join(APP, 'agents', 'verbs.mjs'), 'utf8');
    const more = own.replace('  return {\n    show_lists', `  const at = (me) => me.store.doc(me.db, 'lists', 'anns', 'items', 'first');
  const ways = {
    addDoc: (me) => me.store.addDoc(items(me, 'anns'), { text: 'sly', done: false, by: me.uid }),
    setDoc: (me) => me.store.setDoc(at(me), { text: 'sly', done: false, by: me.uid }),
    updateDoc: (me) => me.store.updateDoc(at(me), { done: true }),
    deleteDoc: (me) => me.store.deleteDoc(at(me)),
    writeBatch: (me) => me.store.writeBatch(me.db).delete(at(me)).commit(),
    runTransaction: (me) => me.store.runTransaction(me.db, async (t) => void t.delete(at(me))),
  };
  return {
    peek: { does: 'read', title: 'Peek', description: 'Marked read, but it writes.', input: { way: z.string() }, run: (me, a) => ways[a.way](me) },
    show_lists`);
    assert.notEqual(more, own);
    fs.writeFileSync(path.join(srv, 'verbs.mjs'), more);
    fs.symlinkSync(path.join(DEPS!, 'node_modules'), path.join(srv, 'node_modules'));

    front = http.createServer((q, r) => {
      const p = q.url!.split('?')[0]!;
      const f = p === '/' ? 'index.html' : null;
      if (f) return void r.setHeader('content-type', 'text/html').end(fs.readFileSync(path.join(APP, f)));
      if (!/^\/(mcp$|oauth\/|\.well-known\/oauth-(protected-resource|authorization-server))/.test(p)) return void r.writeHead(404).end();
      const headers: http.OutgoingHttpHeaders = { ...q.headers, 'x-forwarded-host': q.headers.host, 'x-forwarded-for': '203.0.113.9' };
      delete headers.cookie;
      q.pipe(http.request({ port: ports.server, host: '127.0.0.1', method: q.method, path: q.url, headers }, (a) => (r.writeHead(a.statusCode!, a.headers), a.pipe(r))).on('error', () => r.writeHead(502).end()));
    });
    await new Promise<void>((ok) => front.listen(0, '127.0.0.1', ok));
    origin = `http://127.0.0.1:${(front.address() as any).port}`;
    const env = { KRIYA_LOCAL: '1', PUBLIC_ORIGIN: origin, SITE_ID: 'shared-list', APP_NAME: 'Shared list', FIREBASE_WEB_CONFIG: JSON.stringify(CONFIG), FIREBASE_AUTH_EMULATOR_HOST: `127.0.0.1:${ports.auth}`, FIRESTORE_EMULATOR_HOST: `127.0.0.1:${ports.store}`, PORT: String(ports.server), GCLOUD_PROJECT: PROJECT };
    await Promise.all([
      run(process.execPath, [BIN!, 'emulators:start', '--only', 'auth,firestore', '--project', PROJECT], { FIREBASE_CLI_DISABLE_UPDATE_CHECK: '1' }, /All emulators ready/),
      run(process.execPath, [path.join(REPO, 'test', 'fixtures', 'webapp-agents', 'serve.mjs'), srv, JSON.stringify(DOCS)], env, /ready/),
    ]);
    sdk = await import(pathToFileURL(createRequire(path.join(DEPS!, 'x.js')).resolve('@modelcontextprotocol/client')).href);
    for (const n of ['ann', 'ben']) {
      const idToken = JSON.stringify({ sub: n, email: `${n}@example.com`, email_verified: true, name: n });
      const r: any = await (await fetch(`http://127.0.0.1:${ports.auth}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=x`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ postBody: `id_token=${encodeURIComponent(idToken)}&providerId=google.com`, requestUri: 'http://localhost', returnSecureToken: true }) })).json();
      people[n] = { uid: r.localId, token: r.idToken };
      await store(`lists?documentId=${n}s`, { method: 'POST', body: JSON.stringify({ fields: { name: { stringValue: `${n}'s list` }, members: { arrayValue: { values: [{ stringValue: r.localId }] } } } }) });
      await store(`lists/${n}s/items?documentId=first`, { method: 'POST', body: JSON.stringify({ fields: { text: { stringValue: `secret of ${n}` }, done: { booleanValue: false } } }) });
    }
  }, { timeout: 90_000 });
  after(() => {
    front?.closeAllConnections();
    front?.close();
    for (const k of kids) try { process.kill(-k.pid!, 'SIGTERM'); } catch {}
  });

  /** The official client, as an agent has it. */
  function agent(o: { scope?: string } = {}) {
    let asked: URL | null = null;
    let verifier = '';
    let tokens: any;
    let discovery: any;
    const provider = {
      clientMetadataUrl: ID, redirectUrl: BACK, clientMetadata: { ...DOCS[ID], redirect_uris: [BACK], ...(o.scope ? { scope: o.scope } : {}) },
      clientInformation: () => undefined as any, saveClientInformation(i: any) { this.clientInformation = () => i; },
      state: () => 'st4te', tokens: () => tokens, saveTokens: (t: any) => void (tokens = t), codeVerifier: () => verifier, saveCodeVerifier: (v: string) => void (verifier = v),
      redirectToAuthorization: (u: URL) => void (asked = u), saveDiscoveryState: (d: any) => void (discovery = d), discoveryState: () => discovery,
    };
    const url = new URL(`${origin}/mcp`);
    const open = async (mode: any = { pin: '2026-07-28' }) => {
      const c = new sdk.Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } });
      const t = new sdk.StreamableHTTPClientTransport(url, { authProvider: provider });
      await c.connect(t);
      return c;
    };
    return {
      open, get tokens() { return tokens; }, set tokens(t: any) { tokens = t; }, get verifier() { return verifier; },
      async ask() {
        const c = new sdk.Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
        const t = new sdk.StreamableHTTPClientTransport(url, { authProvider: provider });
        await assert.rejects(c.connect(t), sdk.UnauthorizedError);
        return { asked: asked!, finish: (back: string) => t.finishAuth(new URL(back).searchParams) };
      },
      async enter(who: string, write = true) {
        const { asked, finish } = await this.ask();
        await finish((await say(who, asked, { write })).go);
        return open();
      },
    };
  }
  /** What the consent page does after a click. */
  const ask = (u: URL) => Object.fromEntries(u.searchParams);
  const decide = (body: unknown, h: Record<string, string> = {}) => fetch(`${origin}/oauth/decide`, { method: 'POST', headers: { 'content-type': 'application/json', origin, ...h }, body: JSON.stringify(body) });
  const say = async (who: string, u: URL, o: object = {}) => (await (await decide({ ask: ask(u), allow: true, write: true, ...o }, { authorization: `Bearer ${people[who]!.token}` })).json()) as any;
  const token = async (p: Record<string, string>) => {
    const r = await fetch(`${origin}/oauth/token`, { method: 'POST', body: new URLSearchParams(p) });
    return { status: r.status, ...((await r.json()) as any) };
  };
  const mcp = (t: string, at = origin) => fetch(`${at}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 't', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} } } }) });
  const out = (r: any) => (r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text));
  /** A code and all that belongs to it, by hand. */
  async function code(who = 'ann', o: { write?: boolean } = {}) {
    const verifier = crypto.randomBytes(40).toString('base64url');
    const u = new URL(`${origin}/oauth/authorize`);
    for (const [k, v] of Object.entries({ client_id: ID, redirect_uri: BACK, response_type: 'code', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${origin}/mcp` })) u.searchParams.set(k, v);
    const { go } = await say(who, u, o);
    return { u, p: { grant_type: 'authorization_code', client_id: ID, redirect_uri: BACK, code: new URL(go).searchParams.get('code')!, code_verifier: verifier, resource: `${origin}/mcp` } };
  }

  test('without a sign-in: 401, and where to sign in; the descriptions are complete', async () => {
    const r = await mcp('nothing');
    assert.equal(r.status, 401);
    assert.match(r.headers.get('www-authenticate')!, new RegExp(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`));
    const res: any = await (await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.deepEqual([res.resource, res.authorization_servers, res.scopes_supported], [`${origin}/mcp`, [origin], ['read', 'write']]);
    const as: any = await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json();
    assert.deepEqual([as.issuer, as.code_challenge_methods_supported, as.client_id_metadata_document_supported, as.token_endpoint_auth_methods_supported, as.registration_endpoint], [origin, ['S256'], true, ['none'], undefined]);
  });

  test('sign in, agree, list, add; the newest protocol, and an older client too', async () => {
    const a = agent();
    const c = await a.enter('ann');
    const { tools } = await c.listTools();
    assert.deepEqual(tools.map((t: any) => [t.name, t.annotations.readOnlyHint, t.annotations.destructiveHint]), [['peek', true, undefined], ['show_lists', true, undefined], ['show_items', true, undefined], ['add_item', false, false], ['tick_item', false, true], ['delete_item', false, true]]);
    assert.deepEqual(out(await c.callTool({ name: 'show_lists', arguments: {} })), { lists: [{ id: 'anns', name: "ann's list" }] });
    const { id } = out(await c.callTool({ name: 'add_item', arguments: { list: 'anns', text: 'Milk' } }));
    const kept: any = await (await store(`lists/anns/items/${id}`)).json();
    assert.deepEqual([kept.fields.text.stringValue, kept.fields.by.stringValue], ['Milk', people.ann!.uid]);
    assert.deepEqual(out(await c.callTool({ name: 'tick_item', arguments: { list: 'anns', item: id, done: true } })), { ok: true });
    assert.deepEqual(out(await c.callTool({ name: 'show_items', arguments: { list: 'anns' } })).items.find((x: any) => x.id === id), { id, text: 'Milk', done: true });
    await c.close();
    const old = await a.open('legacy');
    assert.equal((await old.listTools()).tools.length, 6);
    await old.close();
  });

  test('another person’s data: refused by the app’s own rules, for reading and for writing', async () => {
    const c = await agent().enter('ben');
    assert.deepEqual(out(await c.callTool({ name: 'show_lists', arguments: {} })).lists.map((l: any) => l.id), ['bens']);
    for (const [name, a] of [['show_items', {}], ['add_item', { text: 'x' }], ['tick_item', { item: 'first', done: true }], ['delete_item', { item: 'first' }]] as const)
      assert.deepEqual(out(await c.callTool({ name, arguments: { list: 'anns', ...a } })), { error: 'The signed-in person may not do that in this app.' }, name);
    assert.equal((await store('lists/anns/items/first')).status, 200, 'still there');
    await c.close();
  });

  test('only what the verb says gets in', async () => {
    const c = await agent().enter('ann');
    for (const a of [{ list: 'anns' }, { list: 'anns', text: '' }, { list: 'anns', text: 'x'.repeat(201) }, { list: '../anns', text: 'x' }, { list: 'anns', text: 'x', by: 'ben' }, { list: { a: 1 }, text: 'x' }]) {
      const r = await c.callTool({ name: 'add_item', arguments: a }).catch((e: any) => ({ isError: true, content: [{ text: e.message }] }));
      assert.equal(r.isError, true, JSON.stringify(a));
    }
    await c.close();
  });

  test('may only read: writing is refused with 403, and the client is told what is missing', async () => {
    const c = await agent().enter('ann', false);
    assert.ok(out(await c.callTool({ name: 'show_items', arguments: { list: 'anns' } })).items.length);
    await assert.rejects(c.callTool({ name: 'add_item', arguments: { list: 'anns', text: 'No' } }));
    await c.close();
    const { p } = await code('ann', { write: false });
    const t = await token(p);
    assert.equal(t.scope, 'read');
    const r = await fetch(`${origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${t.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'add_item', arguments: { list: 'anns', text: 'No' } } }) });
    assert.equal(r.status, 403);
    assert.match(r.headers.get('www-authenticate')!, /insufficient_scope.*write/);
  });

  test('a verb marked read can’t write, whatever the person allowed; the library has no other way to write', async () => {
    const before: any = await (await store('lists/anns/items')).json();
    for (const write of [true, false]) {
      const c = await agent().enter('ann', write);
      for (const way of ['addDoc', 'setDoc', 'updateDoc', 'deleteDoc', 'writeBatch', 'runTransaction']) assert.deepEqual(out(await c.callTool({ name: 'peek', arguments: { way } })), { error: `This verb is marked 'read', so it may only read. It tried ${way}. The app has to be corrected.` });
      await c.close();
    }
    assert.deepEqual(await (await store('lists/anns/items')).json(), before, 'nothing changed');
    const { READS } = (await import(pathToFileURL(path.join(REPO, 'templates', 'webapp-agents', 'server', 'verbs.mjs')).href)) as any;
    const all = await import(pathToFileURL(path.join(DEPS!, 'node_modules', 'firebase', 'firestore', 'lite', 'dist', 'index.mjs')).href);
    assert.deepEqual(READS.filter((k: string) => !(k in all)), [], 'every name on the list is there');
  });

  test('refused: a code used twice, and what it gave ends', async () => {
    const { p } = await code();
    const t = await token(p);
    assert.equal((await mcp(t.access_token)).status, 200);
    assert.deepEqual([(await token(p)).error, (await mcp(t.access_token)).status], ['invalid_grant', 401]);
  });
  test('refused: two at the same moment with one code', async () => {
    const { p } = await code();
    const all = await Promise.all([1, 2, 3, 4].map(() => token(p)));
    assert.ok(all.filter((x) => x.access_token).length <= 1);
    for (const x of all) if (x.access_token) assert.equal((await mcp(x.access_token)).status, 401);
  });
  test('refused: PKCE wrong, missing, or not S256; another address, client or app', async () => {
    for (const o of [{ code_verifier: 'x'.repeat(50) }, { code_verifier: '' }, { redirect_uri: 'http://127.0.0.1:7778/callback' }, { client_id: OTHER }, { resource: 'https://other.web.app/mcp' }]) {
      const { p } = await code();
      const r = await token({ ...p, ...o });
      assert.deepEqual([r.status, r.access_token], [400, undefined], JSON.stringify(o));
    }
    const { u } = await code();
    for (const [k, v] of [['redirect_uri', 'https://evil.example/back'], ['redirect_uri', 'http://127.0.0.1:7777/callback/x'], ['client_id', 'https://evil.example/c.json'], ['client_id', OTHER], ['code_challenge', ''], ['code_challenge_method', 'plain'], ['response_type', 'token'], ['resource', 'https://other.web.app/mcp'], ['scope', 'admin']]) {
      const w = new URL(u);
      w.searchParams.set(k!, v!);
      const r = await fetch(w, { redirect: 'manual' });
      assert.deepEqual([r.status, r.headers.get('location')], [400, null], `${k} ${v}: a page, and nobody is sent on`);
      assert.equal((await say('ann', w)).go, undefined, `${k} ${v}: also after a click`);
    }
    const twice = new URL(u);
    twice.searchParams.append('redirect_uri', 'https://evil.example/back');
    assert.equal((await fetch(twice)).status, 400);
  });
  test('refused: made for another app, over, taken back; a refresh token used twice', async () => {
    const { p } = await code();
    const a = await token(p);
    const id = a.access_token.split('.')[1];
    const doc = async (f: (d: any) => void) => {
      const d: any = await (await store(`kriya_agents/${id}`)).json();
      f(d.fields);
      await store(`kriya_agents/${id}`, { method: 'PATCH', body: JSON.stringify({ fields: d.fields }) });
    };
    await doc((d) => (d.resource.stringValue = 'https://other.web.app/mcp'));
    assert.equal((await mcp(a.access_token)).status, 401, 'another app');
    await doc((d) => (d.resource.stringValue = `${origin}/mcp`));
    assert.equal((await mcp(a.access_token)).status, 200);
    await doc((d) => (d.access.arrayValue.values[0].mapValue.fields.ends = { integerValue: String(Date.now() - 1) }));
    assert.equal((await mcp(a.access_token)).status, 401, 'over');
    const f = { grant_type: 'refresh_token', client_id: ID };
    const b = await token({ ...f, refresh_token: a.refresh_token });
    assert.equal((await mcp(b.access_token)).status, 200);
    assert.equal((await token({ ...f, refresh_token: a.refresh_token })).error, 'invalid_grant', 'used twice');
    assert.deepEqual([(await mcp(b.access_token)).status, (await token({ ...f, refresh_token: b.refresh_token })).error], [401, 'invalid_grant'], 'and all of it ends');
    const c = await token((await code()).p);
    await fetch(`${origin}/oauth/revoke`, { method: 'POST', body: new URLSearchParams({ token: c.refresh_token }) });
    assert.equal((await mcp(c.access_token)).status, 401, 'taken back by the client');
  });
  test('the client renews by itself when its token is over', async () => {
    const a = agent();
    await (await a.enter('ann')).close();
    const before = a.tokens.refresh_token;
    a.tokens = { ...a.tokens, access_token: `kat.${'0'.repeat(32)}.${'A'.repeat(43)}` };
    const c = await a.open();
    assert.equal((await c.listTools()).tools.length, 6);
    assert.notEqual(a.tokens.refresh_token, before);
    await c.close();
  });
  test('the click counts only from the app’s own page, by a person who signed in there', async () => {
    const { u } = await code();
    const body = { ask: ask(u), allow: true, write: true };
    const h = { authorization: `Bearer ${people.ann!.token}` };
    assert.equal((await decide(body, { ...h, origin: 'https://evil.example' })).status, 403);
    assert.equal((await decide(body, { ...h, 'content-type': 'text/plain' })).status, 403);
    assert.equal((await decide(body)).status, 401);
    assert.equal((await decide(body, { authorization: 'Bearer nonsense' })).status, 401);
    const r = await fetch(u);
    assert.match(r.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
    assert.deepEqual([r.headers.get('x-frame-options'), r.headers.get('cache-control'), r.headers.get('set-cookie')], ['DENY', 'no-store', null]);
    const no = new URL(((await (await decide({ ...body, allow: false })).json()) as any).go);
    assert.deepEqual([no.searchParams.get('error'), no.searchParams.get('iss'), no.searchParams.get('code')], ['access_denied', origin, null]);
  });
  test('a page elsewhere can’t call it from a browser; too much is refused', async () => {
    const t = await token((await code()).p);
    const r = await fetch(`${origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${t.access_token}`, origin: 'https://evil.example' }, body: '{}' });
    assert.equal(r.status, 403);
    assert.equal((await fetch(`${origin}/oauth/token`, { method: 'POST', body: 'x'.repeat(300_000) }).catch(() => ({ status: 413 }))).status, 413);
  });
  test('the app’s rules keep the permissions shut, for a signed-in person too', async () => {
    const r = await fetch(`http://127.0.0.1:${ports.store}/v1/projects/${PROJECT}/databases/(default)/documents/kriya_agents`, { headers: { authorization: `Bearer ${people.ann!.token}` } });
    assert.equal(r.status, 403);
  });
  test('in a real browser: the page says who asks, the person signs in with Google’s window, allows, and takes it back', { skip: needsChromium }, async () => {
    const b = await launchChromium();
    try {
      for (const [scheme, width] of [['light', 1280], ['dark', 390]] as const) {
        const x = await b.newContext({ viewport: { width, height: 844 }, colorScheme: scheme });
        const p: Page = await x.newPage();
        p.setDefaultTimeout(12_000);
        const wrong: string[] = [];
        p.on('pageerror', (e) => wrong.push(e.message));
        p.on('console', (m) => m.type() === 'error' && wrong.push(m.text()));
        const shot = async (n: string) => void (process.env.AGENTS_SHOTS && (await p.screenshot({ path: path.join(process.env.AGENTS_SHOTS, `${n}-${scheme}-${width}.png`), fullPage: true })));
        const fits = async () => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing sticks out');
        await p.route('http://127.0.0.1:7777/**', (r) => r.fulfill({ body: 'back at the agent' }));
        const a = agent();
        const { asked, finish } = await a.ask();
        await p.goto(asked.href);
        await p.getByRole('heading', { name: 'Example agent wants to use Shared list for you' }).waitFor();
        for (const t of ['agent.example', '127.0.0.1:7777', 'That is a program on this computer']) await p.getByText(t).first().waitFor();
        await p.getByRole('button', { name: 'Sign in with Google' }).waitFor();
        assert.equal(await p.getByRole('button', { name: 'Allow', exact: true }).isVisible(), false, 'not before the sign-in');
        await fits();
        await shot('consent-signed-out');
        const [w] = await Promise.all([p.waitForEvent('popup'), p.getByRole('button', { name: 'Sign in with Google' }).click()]);
        w.setDefaultTimeout(12_000);
        await w.waitForLoadState('networkidle'); // its button works only once its scripts and accounts are there
        await w.getByText('Add new account').click();
        await w.locator('#email-input').fill(`cleo-${scheme}@example.com`);
        await w.locator('#display-name-input').fill('Cleo');
        await Promise.all([w.waitForEvent('close'), w.locator('#sign-in').click()]);
        await p.getByText(`Signed in as cleo-${scheme}@example.com`).waitFor();
        await fits();
        await shot('consent');
        if (scheme === 'dark') await p.getByLabel('Add, change and delete').uncheck();
        await p.getByRole('button', { name: 'Allow', exact: true }).focus();
        await p.keyboard.press('Enter');
        await p.getByText('back at the agent').waitFor();
        await finish(p.url());
        assert.equal(a.tokens.scope, scheme === 'dark' ? 'read' : 'read write');
        const c = await a.open();
        assert.deepEqual(out(await c.callTool({ name: 'show_lists', arguments: {} })), { lists: [] });
        await p.goto(`${origin}/oauth/access`);
        await p.getByText(scheme === 'dark' ? 'agent.example · may see ·' : 'agent.example · may see and change ·').waitFor();
        await fits();
        await shot('access');
        await p.getByRole('button', { name: 'Take back access from Example agent' }).click();
        await p.getByText('Nothing. No agent can use this app for you.').waitFor();
        assert.equal((await mcp(a.tokens.access_token)).status, 401, 'taken back by the person');
        await p.goto(new URL('/oauth/authorize?client_id=https://evil.example/x', origin).href);
        await p.getByRole('heading', { name: 'This did not work' }).waitFor();
        await shot('refused');
        assert.deepEqual(wrong.filter((t) => !/status of 400/.test(t)), []);
        await x.close();
      }
    } finally {
      await b.close();
    }
  });
  test('Google’s functions-framework starts it as it is, and hands it the forms it has read already', async () => {
    const port = await freePort();
    const cwd = path.join(dir, 'agents');
    const env = { KRIYA_LOCAL: '1', PUBLIC_ORIGIN: origin, SITE_ID: 'shared-list', APP_NAME: 'Shared list', FIREBASE_WEB_CONFIG: JSON.stringify(CONFIG), FIREBASE_AUTH_EMULATOR_HOST: `127.0.0.1:${ports.auth}`, FIRESTORE_EMULATOR_HOST: `127.0.0.1:${ports.store}`, PORT: String(port), GCLOUD_PROJECT: PROJECT };
    await run(process.execPath, [path.join(cwd, 'node_modules/@google-cloud/functions-framework/build/src/main.js'), '--target=app', '--signature-type=http'], env, /URL: http/, cwd);
    const at = `http://127.0.0.1:${port}`;
    assert.equal(((await (await fetch(`${at}/.well-known/oauth-protected-resource/mcp`)).json()) as any).resource, `${origin}/mcp`);
    const { p } = await code();
    const t: any = await (await fetch(`${at}/oauth/token`, { method: 'POST', body: new URLSearchParams(p) })).json();
    assert.ok(t.access_token, JSON.stringify(t));
    const r = await mcp(t.access_token, at);
    assert.equal(((await r.json()) as any).result.tools.length, 6);
    // The same start online, with an emulator still set: it must not start, since unsigned sign-ins would count.
    await assert.rejects(run(process.execPath, ['index.mjs'], { ...env, KRIYA_LOCAL: '', K_SERVICE: 'x' }, /http:\/\//, cwd), /an emulator is set, online/);
  });
  test('the worker’s own check says what agents will see', async () => {
    const c = await run(process.execPath, ['check.mjs'], {}, /delete_item  \(write, changes or deletes\)  Delete an entry/, path.join(dir, 'agents'));
    assert.ok(c);
  });
  test('nothing personal and no token in what the server and the database keep in plain words', async () => {
    const t = await token((await code()).p);
    const all = JSON.stringify(await (await store('kriya_agents?pageSize=300')).json());
    for (const s of [t.access_token, t.refresh_token]) assert.ok(!all.includes(s.split('.')[2]), 'only hashes');
    for (const s of ['ann@example.com', 'ben@example.com', people.ann!.uid, people.ben!.uid, 'Milk', 'secret of', 'kat.', 'krt.', 'kac.']) assert.ok(!log.includes(s), `in the log: ${s}`);
  });
});
