import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// The server for AI agents goes online with its app: plan first, set-up behind a card, preview, live, rollback.
// Google is a stand-in here that keeps projects, functions, Cloud Run traffic and Hosting versions like the real one.

const ROOT = tmpDir('publish-agents');
const HOME = path.join(ROOT, 'home');
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
fs.mkdirSync(path.join(HOME, '.one'), { recursive: true });
const { store } = await import('../server/store.ts');
const canvas = await import('../server/canvas.ts');
const rules = await import('../server/publishrules.ts');
const agents = await import('../server/publishagents.ts');
const publish = await import('../server/publish.ts');
const { unzip } = await import('../server/officemake.ts');
store.load();

const P = 'demo-list-app';
const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'webapp-agents', 'app');
const VERBS = fs.readFileSync(path.join(FIXTURE, 'agents', 'verbs.mjs'), 'utf8');
const RULES = fs.readFileSync(path.join(FIXTURE, 'firestore.rules'), 'utf8');

const g = {
  plan: false as boolean | null, // null: the Billing API is off
  calls: [] as string[],
  fn: null as any,
  builds: [] as Map<string, Buffer>[],
  run: null as any,
  accounts: new Set<string>(),
  policy: { etag: 'e0', bindings: [{ role: 'roles/owner', members: ['user:owner@example.com'] }] } as any,
  saPolicy: {} as any,
  versions: new Map<string, any>(),
  releases: [] as any[],
  rules: null as string | null,
  slow: 0,
};
/** Google's rule for conditional roles: without version 3 one gets them mangled, and may not write them back. */
const conditional = (p: any) => (p.bindings ?? []).some((b: any) => b.condition);
const policyFor = (p: any, version: unknown) =>
  !conditional(p) || Number(version) === 3 ? { ...p, version: conditional(p) ? 3 : 1 } : { ...p, version: 1, bindings: p.bindings.map(({ condition, ...b }: any) => (condition ? { ...b, role: `${b.role}_withcond_1a2b` } : b)) };
const refused = (had: any, next: any) => next.etag !== had.etag ? 409 : (conditional(had) || conditional(next)) && next.version !== 3 ? 400 : 0;
/** What changed something at Google (uploading the page's files is part of a version). */
const changes = () => g.calls.filter((c) => !c.startsWith('GET') && !/token|getIamPolicy/.test(c));

const google = http.createServer(async (q, r) => {
  const parts: Buffer[] = [];
  for await (const d of q) parts.push(d as Buffer);
  const raw = Buffer.concat(parts);
  const u = new URL(q.url!, 'http://x');
  const p = u.pathname;
  const say = (c: number, b: unknown) => void r.writeHead(c, { 'content-type': 'application/json' }).end(JSON.stringify(b));
  const no = (c: number, message = 'no') => say(c, { error: { code: c, message } });
  if (p === '/oauth') return say(200, { access_token: 'mock', expires_in: 3600 });
  g.calls.push(`${q.method} ${p}`);
  const at = `http://127.0.0.1:${(google.address() as any).port}`;
  const b = () => JSON.parse(raw.toString() || '{}');
  if (p === '/put') return g.builds.push(unzip(raw)), say(200, {});
  if (p.startsWith('/billing')) return g.plan === null ? no(403, 'Cloud Billing API has not been used') : say(200, { billingEnabled: g.plan });
  const api = p.match(/services\/(.+)\.googleapis\.com:enable$/);
  if (api) return api[1] === 'cloudbilling' && (g.plan = true), say(200, { done: true });
  if (p.startsWith('/iam')) {
    if (p.endsWith('/serviceAccounts')) return g.accounts.has(b().accountId) ? no(409) : (g.accounts.add(b().accountId), say(200, {}));
    if (p.endsWith(':setIamPolicy')) {
      if (refused(g.saPolicy, b().policy)) return no(refused(g.saPolicy, b().policy));
      g.saPolicy = { ...b().policy, etag: `s${Math.random()}` };
    } else if (raw.length) return no(400, 'The request body must be empty');
    return say(200, policyFor(g.saPolicy, u.searchParams.get('options.requestedPolicyVersion')));
  }
  if (p.startsWith('/crm')) {
    if (p.endsWith(':setIamPolicy')) {
      if (refused(g.policy, b().policy)) return no(refused(g.policy, b().policy));
      g.policy = { ...b().policy, etag: `e${Math.random()}` };
    }
    return say(200, policyFor(g.policy, b().options?.requestedPolicyVersion));
  }
  if (p.startsWith('/functions')) {
    if (p.endsWith(':generateUploadUrl')) return say(200, { uploadUrl: `${at}/put`, storageSource: { bucket: 'b', object: 'o' } });
    if (p.includes('/operations/')) return say(200, --g.slow > 0 ? { name: 'operations/x' } : ((g.fn.state = 'ACTIVE'), { done: true }));
    if (q.method === 'GET') return g.fn ? say(200, g.fn) : no(404);
    g.fn = { ...b(), id: u.searchParams.get('functionId') ?? g.fn?.id, state: 'DEPLOYING' };
    const rev = `projects/${P}/locations/x/services/s/revisions/s-0000${g.builds.length}`;
    g.run = { traffic: [{ type: 'TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST', percent: 100 }], ...g.run, latestReadyRevision: rev, etag: 'r' };
    return say(200, { name: 'operations/x' });
  }
  if (p.startsWith('/run')) {
    if (q.method === 'PATCH') Object.assign(g.run, b());
    return say(200, q.method === 'PATCH' ? { done: true } : g.run);
  }
  if (p.endsWith('/webApps')) return say(200, { apps: [{ appId: '1:1:web:1', displayName: 'Shared list' }] });
  if (p.endsWith('/config') && p.includes('/webApps/')) return say(200, { apiKey: 'public-key', authDomain: `${P}.firebaseapp.com`, projectId: P, appId: '1:1:web:1' });
  if (p.startsWith('/firestore')) return say(200, { name: 'db', locationId: 'asia-south1', type: 'FIRESTORE_NATIVE' });
  if (p.startsWith('/idt')) return say(200, {});
  if (p.startsWith('/rules')) {
    if (q.method === 'GET') return g.rules === null ? no(404) : say(200, p.includes('/releases/') ? { rulesetName: `projects/${P}/rulesets/1` } : { source: { files: [{ content: g.rules }] } });
    if (p.endsWith('/rulesets')) g.rules = b().source.files[0].content;
    return say(200, { name: `projects/${P}/rulesets/1` });
  }
  if (p.endsWith('/sites')) return say(200, { sites: [{ name: `projects/${P}/sites/${P}`, defaultUrl: `https://${P}.web.app` }] });
  if (p.endsWith('/channels')) return say(200, { url: `https://${P}--preview-1.web.app`, expireTime: '2027-01-07T00:00:00Z' });
  if (p.endsWith('/versions')) {
    const name = `sites/${P}/versions/v${g.versions.size + 1}`;
    return g.versions.set(name, { config: b().config }), say(200, { name });
  }
  if (p.endsWith(':populateFiles')) return (g.versions.get(p.slice('/hosting/v1beta1/'.length, -':populateFiles'.length)).files = Object.keys(b().files)), say(200, {});
  if (p.endsWith('/releases')) {
    if (q.method === 'GET') return say(200, { releases: g.releases });
    const rel = { name: `r${g.releases.length}`, version: { name: u.searchParams.get('versionName') }, type: 'DEPLOY', releaseTime: new Date().toISOString() };
    if (p.includes('/channels/live/')) g.releases.unshift(rel);
    return say(200, rel);
  }
  return say(200, {});
});

const seen: string[] = [];
let finds: string | null = null;
let BASES: Record<string, string> = {};
before(async () => {
  await new Promise<void>((ok) => google.listen(0, '127.0.0.1', ok));
  const at = `http://127.0.0.1:${(google.address() as any).port}`;
  const one = path.join(HOME, '.one');
  const bases = BASES = { hosting: `${at}/hosting`, rules: `${at}/rules`, firebase: `${at}/firebase`, oauth: `${at}/oauth`, cloudresourcemanager: `${at}/crm`, serviceusage: `${at}/su`, firestore: `${at}/firestore`, identitytoolkit: `${at}/idt`, functions: `${at}/functions`, run: `${at}/run`, billing: `${at}/billing`, iam: `${at}/iam` };
  publish.init({ read: (n: string) => (fs.existsSync(path.join(one, n)) ? JSON.parse(fs.readFileSync(path.join(one, n), 'utf8')) : null), write: (n: string, d: unknown) => fs.writeFileSync(path.join(one, n), JSON.stringify(d)), dir: () => one }, { bases });
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  await publish.saveServiceAccount(JSON.stringify({ type: 'service_account', project_id: P, private_key_id: 'k', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), client_email: `x@${P}.iam.gserviceaccount.com`, client_id: '1', token_uri: `${at}/oauth` }));
  agents.after.look = async (url: string) => (seen.push(url), finds);
});
after(() => google.close());

function app(id: string, ticked = true, files: Record<string, string> = {}) {
  const dir = path.join(HOME, 'workspaces', id);
  const all: Record<string, string> = { 'index.html': '<!doctype html><title>x</title>', 'firestore.rules': RULES, 'agents/verbs.mjs': VERBS, 'agents/README.md': 'x', ...files };
  for (const [f, t] of Object.entries(all)) fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), t);
  publish.acceptAppWizard({ app_id: id, title: 'Shared list', answers: {}, chosen_stack: 'web-firestore-auth', folder: dir, project_id: P, site_id: P, ...(ticked ? { agents: true } : {}) });
  return dir;
}
const plan = (id: string) => publish.createPlan({ app_id: id });
const yes = async (id: string) => {
  canvas.decide(id, 'approve', null);
  for (let i = 0; i < 200; i++) {
    const s = JSON.parse(fs.readFileSync(path.join(HOME, '.one', 'publish.json'), 'utf8'));
    const d = s.pending.find((x: any) => x.approvalId === id)?.done;
    if (d && d.status !== 'running') return d;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('not decided');
};
const card = (id: string) => store.state.approvals.find((a: any) => a.id === id) as any;

describe('without the tick', () => {
  test('nothing of it: the same upload as before, and not one new call', async () => {
    app('plain', false);
    const pl = plan('plain');
    assert.ok(pl.files.includes('agents/verbs.mjs'), 'a folder of that name is the app’s own');
    await publish.runPreview({ plan_id: pl.plan_id });
    assert.ok(!g.calls.some((c) => /billing|functions|\/run|\/iam|\/crm|rules/.test(c)), g.calls.join('\n'));
    const v = [...g.versions.values()].at(-1);
    assert.deepEqual(v.config, { headers: [{ glob: '**', headers: { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'strict-origin-when-cross-origin' } }] });
    assert.equal('agents' in publish.getApp('plain')!, false);
  });
});

describe('with the tick', () => {
  test('no paid plan: said before anything changes, for the set-up and for the preview', async () => {
    app('list');
    g.calls.length = 0;
    for (const f of [() => publish.requestProvision({ app_id: 'list', project_id: P, create_project: false, enable_agents: true }), () => publish.runPreview({ plan_id: plan('list').plan_id })])
      await assert.rejects(f(), (e: any) => /pay-as-you-go plan \(Blaze\).*Nothing was changed.*usage\/details.*budget alert/s.test(e.message));
    assert.deepEqual(changes(), []);
    assert.equal(g.versions.size, 1, 'no new version');
  });
  test('Google does not say: the card says what is done first; a new project is refused; without the tick too', async () => {
    g.plan = null;
    g.calls.length = 0;
    await assert.rejects(publish.runPreview({ plan_id: plan('list').plan_id }), /could not see.*nothing was changed.*publish_provision/s);
    await assert.rejects(publish.requestProvision({ app_id: 'plain', project_id: P, create_project: false, enable_agents: true }), /made for AI agents too/);
    assert.deepEqual(changes(), []);
  });
  test('set-up: one card with the accounts, their rights and the cost; then least rights, and what was there stays', async () => {
    const r: any = await publish.requestProvision({ app_id: 'list', project_id: P, create_project: false, enable_agents: true });
    const c = card(r.approval_id);
    for (const t of [/kriya-agents@demo-list-app/, /only to see the plan/, /pay-as-you-go/, /budget alert/, /never changes your billing/]) assert.match(c.details, t);
    assert.doesNotMatch(c.details + r.summary, /Free Spark tier/);
    g.calls.length = 0;
    const d = await yes(r.approval_id);
    assert.equal(d.ok, true, JSON.stringify(d.steps));
    const roles = Object.fromEntries(g.policy.bindings.map((b: any) => [b.role, b.members]));
    const me = `serviceAccount:kriya-agents@${P}.iam.gserviceaccount.com`;
    assert.deepEqual(roles, { 'roles/owner': ['user:owner@example.com'], 'roles/datastore.user': [me], 'roles/firebaseauth.viewer': [me], 'roles/cloudbuild.builds.builder': [me.replace('agents', 'build')] });
    assert.deepEqual(g.saPolicy.bindings, [{ role: 'roles/iam.serviceAccountTokenCreator', members: [me] }]);
    assert.deepEqual([publish.getApp('list')!.agents!.project, publish.getApp('list')!.agents!.region], [P, 'asia-south1']);
    // Once more: nothing is given twice.
    const before = JSON.stringify(g.policy);
    await yes(((await publish.requestProvision({ app_id: 'list', project_id: P, create_project: false, enable_agents: true })) as any).approval_id);
    assert.equal(JSON.stringify(g.policy), before);
  });
  test('a project with conditional roles: they stay word for word, and the server’s own rights stand beside them', async () => {
    const [had, hadSa] = [g.policy, g.saPolicy];
    const until = { title: 'Until summer', expression: 'request.time < timestamp("2027-07-01T00:00:00Z")' };
    const token = 'roles/iam.serviceAccountTokenCreator';
    const me = `serviceAccount:kriya-agents@${P}.iam.gserviceaccount.com`;
    // Also the very role Kriya gives, to the very same account, but only for a while: that is not enough.
    const [kept, keptSa] = [[{ role: 'roles/viewer', members: ['user:guest@example.com'], condition: until }, { role: 'roles/datastore.user', members: [me], condition: until }], [{ role: token, members: ['user:guest@example.com'], condition: until }]];
    g.policy = { etag: 'c0', bindings: structuredClone(kept) };
    g.saPolicy = { etag: 'c1', bindings: structuredClone(keptSa) };
    try {
      await agents.setUp({ token: 't', projectId: P, bases: BASES, pollIntervalMs: 1, firestoreLocation: 'asia-south1' });
      assert.deepEqual([g.policy.version, g.saPolicy.version], [3, 3]);
      assert.deepEqual([g.policy.bindings.filter((b: any) => b.condition), g.saPolicy.bindings.filter((b: any) => b.condition)], [kept, keptSa]);
      assert.deepEqual(g.policy.bindings.filter((b: any) => !b.condition).map((b: any) => b.role), ['roles/datastore.user', 'roles/firebaseauth.viewer', 'roles/cloudbuild.builds.builder']);
      assert.deepEqual(g.saPolicy.bindings.filter((b: any) => !b.condition), [{ role: token, members: [me] }]);
    } finally {
      [g.policy, g.saPolicy] = [had, hadSa];
    }
  });
  test('rules that are online and too open: the server is not built', async () => {
    g.rules = "rules_version = '2';\nservice cloud.firestore { match /databases/{d}/documents { match /{x=**} { allow read, write: if request.auth != null; } } }";
    g.calls.length = 0;
    await assert.rejects(publish.runPreview({ plan_id: plan('list').plan_id }), /too open.*Nothing was changed/s);
    assert.deepEqual(changes(), []);
    g.rules = null;
  });

  let first: any;
  test('preview: the server is built from Kriya’s files and the app’s verbs, and this Hosting version names it', async () => {
    g.slow = 3;
    const pl = plan('list');
    assert.ok(!pl.files.some((f: string) => f.startsWith('agents/')), 'the server’s files are not on the website');
    await publish.runPreview({ plan_id: pl.plan_id });
    const [files] = g.builds;
    assert.equal(files!.get('verbs.mjs')!.toString(), VERBS);
    assert.ok(files!.has('package-lock.json') && files!.has('server/oauth.mjs') && !files!.has('README.md'));
    const s = g.fn.serviceConfig;
    assert.deepEqual([g.fn.buildConfig.runtime, s.maxInstanceCount, s.minInstanceCount, s.serviceAccountEmail, s.environmentVariables.PUBLIC_ORIGIN], ['nodejs24', 3, 0, `kriya-agents@${P}.iam.gserviceaccount.com`, `https://${P}.web.app`]);
    assert.doesNotMatch(JSON.stringify(g.fn) + [...files!.values()].map(String).join(), /BEGIN PRIVATE|mock-access|"private_key"/, 'no secret goes up');
    assert.equal(g.run.invokerIamDisabled, true);
    const v = [...g.versions.values()].at(-1);
    assert.deepEqual(v.config.rewrites.map((x: any) => x.glob), ['/mcp', '/oauth/**', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/**', '/.well-known/oauth-authorization-server']);
    first = v.config.rewrites[0].run;
    assert.ok(`${first.serviceId}${first.tag}`.length <= 46);
    assert.deepEqual([first.region, g.run.traffic.find((t: any) => t.tag === first.tag).revision, g.run.traffic[0].percent], ['asia-south1', 's-00001', 100]);
    // The same again: nothing is built, the same tag.
    await publish.runPreview({ plan_id: plan('list').plan_id });
    assert.equal(g.builds.length, 1);
    assert.deepEqual([...g.versions.values()].at(-1).config.rewrites[0].run, first);
  });

  test('live: the card names the server; the very version of the preview goes live; the panel has the address', async () => {
    const pl = plan('list');
    await assert.rejects(publish.requestLiveDeploy({ plan_id: pl.plan_id }), /preview/);
    await publish.runPreview({ plan_id: pl.plan_id });
    const r: any = await publish.requestLiveDeploy({ plan_id: pl.plan_id });
    const c = card(r.approval_id).details;
    for (const t of [new RegExp(`Server for AI agents: ${first.serviceId} in asia-south1, version ${first.tag}`), /demo-list-app\.web\.app\/mcp/, /signs in and agrees first/, /budget alert/]) assert.match(c, t);
    assert.equal(g.releases.length, 0);
    const d = await yes(r.approval_id);
    assert.equal(d.ok, true, d.error);
    assert.deepEqual(g.versions.get(g.releases[0].version.name).config.rewrites[0].run, first);
    assert.equal(g.rules, RULES, 'the rules went first');
    assert.deepEqual(seen, [`https://${P}.web.app`], 'and it was looked at');
    const a = publish.getApp('list')!;
    assert.deepEqual([a.agents!.live, a.agents!.problem], [[a.currentVersion], null]);
    const kept = JSON.parse(fs.readFileSync(path.join(a.folder, 'app.json'), 'utf8'));
    assert.deepEqual(kept.agents, a.agents, 'in app.json too');
  });

  test('a changed verb: a new server for the preview; live keeps its own until approved; rollback takes both back', async () => {
    const dir = publish.getApp('list')!.folder;
    const old = publish.getApp('list')!.currentVersion!;
    const pl = plan('list');
    fs.writeFileSync(path.join(dir, 'agents', 'verbs.mjs'), VERBS.replace('Show a list', 'Show one list'));
    await assert.rejects(publish.runPreview({ plan_id: pl.plan_id }), /changed after publish_plan/);
    const p2 = plan('list');
    await publish.runPreview({ plan_id: p2.plan_id });
    assert.equal(g.builds.length, 2);
    const next = [...g.versions.values()].at(-1).config.rewrites[0].run;
    assert.notEqual(next.tag, first.tag);
    assert.ok(g.run.traffic.some((t: any) => t.tag === first.tag && t.revision === 's-00001'), 'the live one is still there');
    finds = 'The app is live, but …';
    const d = await yes(((await publish.requestLiveDeploy({ plan_id: p2.plan_id })) as any).approval_id);
    assert.equal(d.ok, true, 'a bad check does not undo the page');
    assert.equal(publish.getApp('list')!.agents!.problem, finds);
    await publish.rollbackApp('list', old);
    assert.deepEqual(g.versions.get(g.releases[0].version.name).config.rewrites[0].run, first);
    assert.ok(publish.getApp('list')!.agents!.live!.includes(publish.getApp('list')!.currentVersion!));
  });

  test('the plan is gone between the card and the yes: nothing goes live', async () => {
    const pl = plan('list');
    await publish.runPreview({ plan_id: pl.plan_id });
    const r: any = await publish.requestLiveDeploy({ plan_id: pl.plan_id });
    g.plan = false;
    const n = g.releases.length;
    const d = await yes(r.approval_id);
    assert.match(d.error, /pay-as-you-go/);
    assert.equal(g.releases.length, n);
    g.plan = true;
  });

  test('every app of that project must leave the permissions shut; an app elsewhere is not asked', () => {
    const wide = RULES.replace('match /lists/{list} {', 'match /{any}/{x} { allow read: if request.auth != null; }\n    match /lists/{list} {');
    app('other', false, { 'firestore.rules': wide });
    assert.throws(() => plan('other'), /kriya_agents/);
    fs.writeFileSync(path.join(HOME, 'workspaces', 'other', 'firestore.rules'), RULES);
    assert.ok(plan('other').ok);
    assert.equal(rules.checkFirestoreRules(wide).ok, true);
  });
});

describe('small parts', () => {
  test('which rules reach a collection', () => {
    const at = (...p: string[]) => rules.reachesCollection(['/databases/{db}/documents', ...p], 'kriya_agents');
    for (const p of [['/kriya_agents/{x}'], ['/{c}/{x}'], ['/{x=**}'], ['/{p=**}/kriya_agents/{x}'], ['/kriya_agents', '/{x}'], ['/kriya_agents/{x=**}']]) assert.equal(at(...p), true, p.join());
    for (const p of [['/lists/{x}'], ['/lists/{l}', '/{c}/{x}'], ['/{p=**}/items/{x}'], ['/kriya_agents_2/{x}'], ['/lists/{x=**}']]) assert.equal(at(...p), false, p.join());
    assert.equal(rules.reachesCollection(['/databases/{db}/documents/kriya_agents/{x}'], 'kriya_agents'), true);
  });
  test('verbs.mjs: only what the app does', () => {
    agents.checkVerbs(VERBS);
    agents.checkVerbs(fs.readFileSync(path.join(agents.TEMPLATE, 'verbs.mjs'), 'utf8'));
    for (const t of [null, '', 'export const x = 1', `import fs from 'fs';\n${VERBS}`, `${VERBS}\nprocess.env.X`, `${VERBS}\nfetch('https://x')`, `${VERBS}\nawait import('x')`, `${VERBS}\nnew Function('x')`, `${VERBS}\nglobalThis.x`]) assert.throws(() => agents.checkVerbs(t), /verbs\.mjs/, String(t).slice(-30));
  });
  test('a page of the app may not sit on the server’s addresses', () => {
    for (const p of ['/mcp', '/mcp.html', '/mcp/index.html', '/oauth/x.js', '/.well-known/oauth-protected-resource']) assert.throws(() => agents.source(VERBS, ['/index.html', p]), /rename/, p);
    agents.source(VERBS, ['/index.html', '/mcp-help.html', '/oauthx.html', '/.well-known/security.txt']);
  });
  test('every file of the template is known here, so none is forgotten', () => {
    const s = agents.source(VERBS, []);
    const all = fs.readdirSync(agents.TEMPLATE, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.relative(agents.TEMPLATE, path.join(d.parentPath, d.name)).split(path.sep).join('/'));
    assert.deepEqual(all.filter((f) => !f.startsWith('node_modules/') && !s.files.has(f)).sort(), ['README.md', 'check.mjs']);
  });
  test('close to the data, where Hosting can reach it', () => {
    assert.deepEqual(['asia-south1', 'nam5', 'eur3', 'asia-southeast3', 'europe-north2'].map(agents.regionFor), ['asia-south1', 'us-central1', 'europe-west1', 'asia-southeast1', 'europe-west1']);
  });
});
