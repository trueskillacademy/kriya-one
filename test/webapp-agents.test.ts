import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, test } from 'node:test';

// The server that lets AI agents use a published web app (templates/webapp-agents): what can be tested without its
// packages. The whole way, with a real MCP client and Google's emulators: webapp-agents-emulator.test.ts.

const part = (f: string): Promise<any> => import(f);
const { checkClientId, isPublic, readClient, matchRedirect, createClients } = await part('../templates/webapp-agents/server/client.mjs');
const { createGrants, LIFE } = await part('../templates/webapp-agents/server/grants.mjs');
const { readStore, READS, Say } = await part('../templates/webapp-agents/server/verbs.mjs');
const { createLimiter, originFor } = await part('../templates/webapp-agents/server/http.mjs');

const ID = 'https://agent.example/oauth/client.json';
const DOC = { client_id: ID, client_name: 'Example agent', redirect_uris: ['https://agent.example/back', 'http://localhost/callback', 'http://127.0.0.1/callback'] };

describe('who asks: the client’s own description', () => {
  test('its id is an https address with a path, and nothing hidden in it', () => {
    assert.equal(checkClientId(ID).href, ID);
    for (const bad of ['', 'agent', 'http://agent.example/c.json', 'https://agent.example', 'https://agent.example/', 'https://u:p@agent.example/c', 'https://agent.example/c#x', 'https://agent.example:8443/c', 'https://127.0.0.1/c', 'https://[::1]/c', 'https://localhost/c', 'https://metadata.google.internal/c', 'https://agent.example/a/../c', `https://agent.example/${'a'.repeat(600)}`, 7, null])
      assert.throws(() => checkClientId(bad), /client/i, String(bad));
  });
  test('it is only fetched from a public address', () => {
    for (const ip of ['8.8.8.8', '2606:4700::1111']) assert.equal(isPublic(ip), true, ip);
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '64:ff9b::a9fe:a9fe', 'nonsense']) assert.equal(isPublic(ip), false, ip);
  });
  test('it must say the same id; the name is shown without hidden characters', () => {
    assert.deepEqual(readClient(DOC, ID), { id: ID, name: 'Example agent', host: 'agent.example', uris: DOC.redirect_uris });
    assert.equal(readClient({ ...DOC, client_name: ' Cl\u202Eau\u200Bde\n ' }, ID).name, 'Claude');
    for (const bad of [null, [], {}, { ...DOC, client_id: `${ID}2` }, { ...DOC, client_name: '' }, { ...DOC, client_name: 5 }, { ...DOC, redirect_uris: [] }, { ...DOC, redirect_uris: 'https://agent.example/back' }, { ...DOC, redirect_uris: [5] }]) assert.throws(() => readClient(bad, ID));
  });
  test('the address the answer goes to: exactly one it listed; only on this computer the port is free', () => {
    const ok = (u: string) => matchRedirect(DOC.redirect_uris, u);
    assert.deepEqual(ok('https://agent.example/back'), { uri: 'https://agent.example/back', host: 'agent.example', local: false });
    assert.deepEqual(ok('http://localhost:3118/callback'), { uri: 'http://localhost:3118/callback', host: 'localhost:3118', local: true });
    assert.equal(ok('http://127.0.0.1:5/callback')?.local, true);
    for (const bad of ['https://agent.example/back/', 'https://agent.example/back?x=1', 'https://agent.example/BACK', 'https://agent.example:444/back', 'https://agent.example.evil.example/back', 'https://evil.example/back', 'http://agent.example/back', 'http://localhost:3118/callback2', 'http://localhost:3118/callback?x=1', 'http://localhost:3118/callback#x', 'http://localhost.evil.example/callback', 'http://u@localhost/callback', 'https://localhost/callback', 'http://[::1]/callback', '', undefined]) assert.equal(ok(bad as string), null, bad);
    assert.equal(matchRedirect(['cursor://x/back', 'javascript:alert(1)', 'http://far.example/b'], 'cursor://x/back'), null, 'only https, or this computer');
    assert.equal(matchRedirect(['javascript:alert(1)'], 'javascript:alert(1)'), null);
    assert.equal(matchRedirect(['http://far.example/b'], 'http://far.example/b'), null);
  });
  test('it is asked for once in a while, not each time; a failure is not kept', async () => {
    let n = 0;
    let t = 0;
    let fail = true;
    const c = createClients({ now: () => t, fetchDoc: async () => { n++; if (fail) throw new Error('down'); return DOC; } });
    await assert.rejects(c.get(ID));
    fail = false;
    assert.equal((await c.get(ID)).name, 'Example agent');
    await c.get(ID);
    assert.equal(n, 2);
    t += 11 * 60_000;
    await c.get(ID);
    assert.equal(n, 3);
  });
});

/** As much of Firestore as grants.mjs uses; transactions one after the other. */
function memory() {
  const docs = new Map<string, any>();
  const copy = (v: any) => (v === undefined ? undefined : structuredClone(v));
  const ref = (id: string) => ({ id, get: async () => snap(id), set: async (v: any) => void docs.set(id, copy(v)), delete: async () => void docs.delete(id) });
  const snap = (id: string) => ({ id, ref: ref(id), exists: docs.has(id), data: () => copy(docs.get(id)) });
  let last: Promise<unknown> = Promise.resolve();
  return {
    docs,
    collection: () => ({ doc: ref, where: (k: string, _o: string, v: any) => ({ get: async () => ({ docs: [...docs].filter(([, d]) => d[k] === v).map(([id]) => snap(id)) }) }) }),
    runTransaction: (f: any) => (last = last.catch(() => {}).then(() => f({ get: (r: any) => r.get(), set: (r: any, v: any) => void docs.set(r.id, copy(v)), delete: (r: any) => void docs.delete(r.id) }))),
  };
}
const verifier = 'v'.repeat(50);
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
const ME = 'https://list.web.app/mcp';

describe('what was allowed', () => {
  const start = async (o: object = {}) => {
    let t = 1_000_000;
    const db = memory();
    const g = createGrants({ db, now: () => t });
    const allowed = { uid: 'ann', client: { id: ID, name: 'Example agent' }, redirect: 'https://agent.example/back', challenge, scopes: ['read', 'write'], resource: ME, ...o };
    const code = await g.allow(allowed);
    const redeem = (p: object = {}) => g.redeem({ code, clientId: ID, redirect: allowed.redirect, verifier, resource: ME, ...p });
    return { g, db, code, redeem, wait: (ms: number) => void (t += ms), refresh: (token: string, p: object = {}) => g.refresh({ token, clientId: ID, ...p }) };
  };
  const bad = (r: any, error = 'invalid_grant') => assert.equal(r.error, error);

  test('a code gives tokens for this person, app and client; only hashes are kept', async () => {
    const { g, db, code, redeem } = await start();
    const r: any = await redeem();
    assert.equal(r.expires_in, LIFE.access / 1000);
    assert.equal(r.scope, 'read write');
    assert.deepEqual(await g.check(r.access_token), { uid: 'ann', clientId: ID, scopes: ['read', 'write'], resource: ME, expiresAt: 1_000_000 + LIFE.access, grant: r.access_token.split('.')[1] });
    const kept = JSON.stringify([...db.docs]);
    for (const s of [code, r.access_token, r.refresh_token]) assert.ok(!kept.includes(s.split('.')[2]), 'no token in the database');
  });
  test('a code used twice ends everything it gave', async () => {
    const { g, redeem } = await start();
    const r: any = await redeem();
    bad(await redeem());
    assert.equal(await g.check(r.access_token), null);
  });
  test('two at the same moment: one gets tokens, and they are void', async () => {
    const { g, redeem } = await start();
    const both: any[] = await Promise.all([redeem(), redeem()]);
    assert.equal(both.filter((r) => r.access_token).length, 1);
    assert.equal(await g.check(both.find((r) => r.access_token).access_token), null);
  });
  for (const [name, p] of Object.entries({ 'wrong verifier': { verifier: 'w'.repeat(50) }, 'no verifier': { verifier: undefined }, 'short verifier': { verifier: 'v' }, 'another address': { redirect: 'https://agent.example/other' }, 'another client': { clientId: 'https://evil.example/c.json' } }))
    test(`${name}: refused, and the code is spent`, async () => {
      const { redeem } = await start();
      bad(await redeem(p));
      bad(await redeem());
    });
  test('another app as the target: refused', async () => bad(await (await start()).redeem({ resource: 'https://other.web.app/mcp' }), 'invalid_target'));
  test('late, made up, broken: refused', async () => {
    const { g, code, redeem, wait } = await start();
    for (const c of ['', 'x', 'kac.1.2', `${code}x`, code.replace('kac', 'krt'), null]) bad(await redeem({ code: c }));
    assert.equal(await g.check('kat.nope.nope'), null);
    wait(LIFE.code + 1);
    bad(await redeem());
  });
  test('the access token ends; the refresh token is new each time, and an old one ends everything', async () => {
    const { g, redeem, refresh, wait } = await start();
    const a: any = await redeem();
    wait(LIFE.access + 1);
    assert.equal(await g.check(a.access_token), null);
    const b: any = await refresh(a.refresh_token);
    assert.ok(b.access_token && b.refresh_token !== a.refresh_token);
    assert.equal((await g.check(b.access_token))?.uid, 'ann');
    bad(await refresh(a.refresh_token));
    assert.equal(await g.check(b.access_token), null);
    bad(await refresh(b.refresh_token));
  });
  test('refresh: less may be asked for, never more; not for another client or app; not for ever', async () => {
    const one = await start({ scopes: ['read'] });
    const a: any = await one.redeem();
    bad(await one.refresh(a.refresh_token, { scope: 'read write' }), 'invalid_scope');
    bad(await one.refresh(a.refresh_token, { resource: 'https://other.web.app/mcp' }), 'invalid_target');
    const b: any = await one.refresh(a.refresh_token);
    bad(await one.refresh(b.refresh_token, { clientId: 'https://evil.example/c.json' }));
    bad(await one.refresh(b.refresh_token));
    const two = await start();
    const c: any = await two.redeem();
    const d: any = await two.refresh(c.refresh_token, { scope: 'read' });
    assert.deepEqual((await two.g.check(d.access_token))?.scopes, ['read']);
    two.wait(LIFE.refresh + 1);
    bad(await two.refresh(d.refresh_token));
  });
  test('taking back: by the client’s own token, or by the person; nobody else’s', async () => {
    const { g, redeem } = await start();
    const a: any = await redeem();
    const [mine] = await g.list('ann');
    assert.deepEqual([mine.name, mine.scopes, Object.keys(mine).sort()], ['Example agent', ['read', 'write'], ['at', 'client', 'id', 'name', 'scopes', 'used']]);
    assert.deepEqual(await g.list('ben'), []);
    assert.equal(await g.remove('ben', mine.id), false);
    assert.ok(await g.check(a.access_token));
    assert.equal(await g.remove('ann', mine.id), true);
    assert.equal(await g.check(a.access_token), null);
    const again = await start();
    const b: any = await again.redeem();
    await again.g.revoke('krt.x.y');
    await again.g.revoke(b.refresh_token);
    assert.equal(await again.g.check(b.access_token), null);
  });
  test('what ended is cleared away when the person allows something new', async () => {
    const { g, db, wait } = await start();
    wait(LIFE.code + 1);
    await g.allow({ uid: 'ann', client: { id: ID, name: 'B' }, redirect: 'https://agent.example/back', challenge, scopes: ['read'], resource: ME });
    assert.equal(db.docs.size, 1);
  });
});

describe('a verb marked read', () => {
  // The names of firebase/firestore/lite 13.5.1; webapp-agents-emulator.test.ts looks at the library itself.
  const WRITES = ['addDoc', 'setDoc', 'updateDoc', 'deleteDoc', 'writeBatch', 'runTransaction', 'WriteBatch', 'Transaction'];
  const lib = Object.fromEntries([...WRITES, ...READS, 'terminate', 'getFirestore', 'aNewWayToWrite'].map((k) => [k, function () { return `did ${k}`; }]));
  test('can read, and nothing else: also what the library gets later is refused', () => {
    const s = readStore({ ...lib, notAFunction: 1 });
    for (const k of READS) assert.equal(s[k], lib[k], k);
    for (const k of [...WRITES, 'terminate', 'getFirestore', 'aNewWayToWrite']) {
      assert.ok(!READS.includes(k), k);
      assert.throws(() => s[k](), (e: any) => e instanceof Say && e.message === `This verb is marked 'read', so it may only read. It tried ${k}. The app has to be corrected.`, k);
    }
    assert.throws(() => new s.WriteBatch(), Say);
    assert.equal(s.notAFunction, undefined);
    assert.throws(() => void (s.addDoc = lib.addDoc), TypeError, 'and one verb can’t change it for the next');
  });
});

describe('at the door', () => {
  test('the app’s own address, or a preview of the same site; never one the caller made up', () => {
    const site = { origin: 'https://list.web.app', site: 'list' };
    const at = (h: Record<string, string>) => originFor(new Headers(h), site);
    assert.equal(at({ 'x-forwarded-host': 'list.web.app' }), 'https://list.web.app');
    assert.equal(at({ 'x-forwarded-host': 'list--preview-ab12-x9y8z7.web.app' }), 'https://list--preview-ab12-x9y8z7.web.app');
    for (const h of ['evil.example', 'list--x.web.app.evil.example', 'other--x.web.app', 'list--a/b.web.app', 'mcp-list-abc.a.run.app']) assert.equal(at({ 'x-forwarded-host': h }), 'https://list.web.app', h);
    assert.equal(at({ host: 'mcp-list.a.run.app' }), 'https://list.web.app');
  });
  test('too many from one: said, and free again after the minute; the list of callers does not grow without end', () => {
    let t = 0;
    const l = createLimiter({ now: () => t, keys: 3 });
    assert.deepEqual([1, 2, 3].map(() => l.ok('a', 2)), [true, true, false]);
    assert.equal(l.ok('b', 2), true);
    t += 60_001;
    assert.equal(l.ok('a', 2), true);
    for (const k of 'cdefgh') l.ok(k, 2);
    assert.ok(l.size() <= 3);
  });
});
