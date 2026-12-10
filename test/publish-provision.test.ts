import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { ApiBases } from '../server/publishfirebase.ts';
import { tmpDir } from './harness.ts';

// PUB-PROJ1 + PUB-WIZ2 + Ashwin 2a/2b/2c/2d test suite:
//   1. End-to-end mocked REST LRO server: createFirebaseProject (CRM v3 + LRO poll -> :addFirebase + LRO poll),
//      createHostingSite, createWebAppAndConfig (idempotent lookup + LRO poll + public config),
//      ensureFirestoreDatabase (Service Usage enable + check + create LRO), ensureAuthConfig (Service Usage enable +
//      :initializeAuth + PATCH email/anonymous + Google Sign-In manualSteps note).
//   2. Error classification: invalid projectId, PROJECT_ID_TAKEN (409 + suggestions), TOS_REQUIRED (Console URL),
//      QUOTA_EXCEEDED (429), PERMISSION_DENIED (403), SERVICE_ACCOUNT_ONLY fast-fail.
//   3. Approval-gated MCP verbs (`publish_create_project` & `publish_provision`) + idempotent resume after mid-flow failure.
//   4. Container-worker approval bridge (zero token exposure) + untrusted worker block.
//   5. Ashwin field fixes:
//      - 2b: wizard accept immediately creates app workspace folder + app.json
//      - 2a: wizard defaults siteId to existing site / project default site (never silently picks non-existent slug)
//      - 2c: preview failure records `lastPreviewError` (message + code + hint) in app.json, publish_status, panelAppsView,
//            and clears it on next successful preview.

const ROOT = tmpDir('upa-pub-proj1-');
const HOME = path.join(ROOT, 'home');
const KEYDIR = path.join(ROOT, 'vault-key');
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(KEYDIR, { recursive: true, mode: 0o700 });
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
process.env.KRIYA_ONE_VAULT_KEY_FILE = path.join(KEYDIR, 'vault.key');

const { store } = await import('../server/store.ts');
const canvas = await import('../server/canvas.ts');
const fb = await import('../server/publishfirebase.ts');
const publish = await import('../server/publish.ts');
const { callVerb, verbsFor } = await import('../server/verbs.ts');

store.load();

interface ProvisionMockState {
  projects: Map<string, { projectId: string; displayName: string; projectNumber: string; hasFirebase: boolean }>;
  takenProjectIds: Set<string>;
  tosRequiredFor: Set<string>;
  quotaExceededFor: Set<string>;
  permissionDeniedFor: Set<string>;
  failFirestoreOnceFor: Set<string>;
  sitesByProject: Map<string, Set<string>>;
  webAppsByProject: Map<string, Array<{ appId: string; displayName: string }>>;
  enabledServicesByProject: Map<string, Set<string>>;
  firestoreByProject: Map<string, { name: string; locationId: string; type: string }>;
  authInitProjects: Set<string>;
  authConfigPatches: Array<{ projectId: string; updateMask: string; body: any }>;
  lroPolls: Map<string, { pollsLeft: number; response?: any; error?: any }>;
  callCounts: {
    crmCreate: number;
    addFirebase: number;
    siteCreate: number;
    webAppCreate: number;
    firestoreCreate: number;
    authInit: number;
  };
}

function createProvisionMock() {
  const m: ProvisionMockState = {
    projects: new Map([
      ['existing-proj-01', { projectId: 'existing-proj-01', displayName: 'Existing Project', projectNumber: '100001', hasFirebase: true }],
    ]),
    takenProjectIds: new Set(['already-taken-proj']),
    tosRequiredFor: new Set(['tos-blocked-proj']),
    quotaExceededFor: new Set(['quota-hit-proj']),
    permissionDeniedFor: new Set(['perm-denied-proj']),
    failFirestoreOnceFor: new Set(),
    sitesByProject: new Map([['existing-proj-01', new Set(['existing-proj-01', 'existing-blog'])]]),
    webAppsByProject: new Map(),
    enabledServicesByProject: new Map(),
    firestoreByProject: new Map(),
    authInitProjects: new Set(),
    authConfigPatches: [],
    lroPolls: new Map(),
    callCounts: {
      crmCreate: 0,
      addFirebase: 0,
      siteCreate: 0,
      webAppCreate: 0,
      firestoreCreate: 0,
      authInit: 0,
    },
  };
  let opSeq = 0;
  let projNum = 200000;
  let webAppSeq = 0;

  const readBody = (req: http.IncomingMessage): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c as Buffer));
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  const json = (res: http.ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const makeOp = (prefix: string, response: any, polls = 1, error?: any) => {
    const name = `${prefix}op-${++opSeq}`;
    m.lroPolls.set(name, { pollsLeft: polls, response, error });
    return { name, done: false };
  };

  const handleOpPoll = (opName: string, res: http.ServerResponse) => {
    const st = m.lroPolls.get(opName);
    if (!st) return json(res, 404, { error: { code: 404, message: `unknown op ${opName}` } });
    if (st.pollsLeft > 0) {
      st.pollsLeft -= 1;
      return json(res, 200, { name: opName, done: false });
    }
    if (st.error) return json(res, 200, { name: opName, done: true, error: st.error });
    return json(res, 200, { name: opName, done: true, response: st.response });
  };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const p = u.pathname;
    const method = req.method || 'GET';
    const raw = await readBody(req);
    let body: any = {};
    if (raw.length && String(req.headers['content-type'] || '').includes('json')) {
      body = JSON.parse(raw.toString('utf8'));
    }

    if (p === '/oauth/token' && method === 'POST') {
      return json(res, 200, { access_token: 'super-secret-bearer-prov-xyz', expires_in: 3600, token_type: 'Bearer' });
    }
    if (!String(req.headers.authorization || '').startsWith('Bearer ')) {
      return json(res, 401, { error: { code: 401, message: 'missing bearer token' } });
    }

    // --- Cloud Resource Manager v3 ---
    if (p === '/crm/v3/projects' && method === 'POST') {
      m.callCounts.crmCreate += 1;
      const pid = String(body.projectId || '');
      const displayName = String(body.displayName || pid);
      if (m.takenProjectIds.has(pid) || m.projects.has(pid)) {
        return json(res, 409, { error: { code: 409, status: 'ALREADY_EXISTS', message: `Requested entity already exists: ${pid}` } });
      }
      if (m.quotaExceededFor.has(pid)) {
        return json(res, 429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You have exceeded your project quota limit.' } });
      }
      if (m.permissionDeniedFor.has(pid)) {
        return json(res, 403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'The caller does not have resourcemanager.projects.create permission' } });
      }
      const num = String(++projNum);
      m.projects.set(pid, { projectId: pid, displayName, projectNumber: num, hasFirebase: false });
      return json(res, 200, makeOp('operations/', { name: `projects/${num}`, projectId: pid, displayName, state: 'ACTIVE' }, 1));
    }
    const crmGet = p.match(/^\/crm\/v3\/projects\/([^/]+)$/);
    if (crmGet && method === 'GET') {
      const pid = decodeURIComponent(crmGet[1]!);
      const proj = m.projects.get(pid);
      if (!proj) return json(res, 404, { error: { code: 404, status: 'NOT_FOUND', message: 'project not found' } });
      return json(res, 200, { name: `projects/${proj.projectNumber}`, projectId: proj.projectId, displayName: proj.displayName, state: 'ACTIVE' });
    }
    const crmOp = p.match(/^\/crm\/v3\/(operations\/.+)$/);
    if (crmOp && method === 'GET') return handleOpPoll(crmOp[1]!, res);

    // --- Firebase Management v1beta1 ---
    if (p === '/firebase/v1beta1/projects' && method === 'GET') {
      const results = [...m.projects.values()]
        .filter((x) => x.hasFirebase)
        .map((x) => ({ projectId: x.projectId, displayName: x.displayName, projectNumber: x.projectNumber }));
      return json(res, 200, { results });
    }
    const addFb = p.match(/^\/firebase\/v1beta1\/projects\/([^/:]+):addFirebase$/);
    if (addFb && method === 'POST') {
      m.callCounts.addFirebase += 1;
      const pid = decodeURIComponent(addFb[1]!);
      if (m.tosRequiredFor.has(pid)) {
        return json(res, 403, {
          error: { code: 403, status: 'FAILED_PRECONDITION', message: 'User has not accepted the Firebase Terms of Service.' },
        });
      }
      const proj = m.projects.get(pid);
      if (!proj) return json(res, 404, { error: { code: 404, message: 'project not found' } });
      if (proj.hasFirebase) {
        return json(res, 409, { error: { code: 409, status: 'ALREADY_EXISTS', message: 'Project already has Firebase enabled' } });
      }
      proj.hasFirebase = true;
      return json(res, 200, makeOp('operations/', { projectId: pid, projectNumber: proj.projectNumber, displayName: proj.displayName }, 1));
    }
    const fbOp = p.match(/^\/firebase\/v1beta1\/(operations\/.+)$/);
    if (fbOp && method === 'GET') return handleOpPoll(fbOp[1]!, res);

    const webAppsMatch = p.match(/^\/firebase\/v1beta1\/projects\/([^/]+)\/webApps$/);
    if (webAppsMatch) {
      const pid = decodeURIComponent(webAppsMatch[1]!);
      const list = m.webAppsByProject.get(pid) ?? [];
      if (method === 'GET') return json(res, 200, { apps: list });
      if (method === 'POST') {
        m.callCounts.webAppCreate += 1;
        const appId = `1:${++webAppSeq}00000:web:abcdef123456`;
        const entry = { appId, displayName: String(body.displayName || pid) };
        list.push(entry);
        m.webAppsByProject.set(pid, list);
        return json(res, 200, makeOp('operations/', { name: `projects/${pid}/webApps/${appId}`, appId, displayName: entry.displayName }, 1));
      }
    }
    const webAppCfg = p.match(/^\/firebase\/v1beta1\/projects\/([^/]+)\/webApps\/([^/]+)\/config$/);
    if (webAppCfg && method === 'GET') {
      const pid = decodeURIComponent(webAppCfg[1]!);
      const appId = decodeURIComponent(webAppCfg[2]!);
      return json(res, 200, {
        projectId: pid,
        appId,
        apiKey: `AIzaSyMockPublicWebKey_${pid}`,
        authDomain: `${pid}.firebaseapp.com`,
        storageBucket: `${pid}.firebasestorage.app`,
        messagingSenderId: '1234567890',
        unexpectedPrivateField: 'should-be-stripped',
      });
    }

    // --- Firebase Hosting v1beta1 ---
    const sitesMatch = p.match(/^\/hosting\/v1beta1\/projects\/([^/]+)\/sites$/);
    if (sitesMatch) {
      const pid = decodeURIComponent(sitesMatch[1]!);
      const set = m.sitesByProject.get(pid) ?? new Set<string>();
      if (method === 'GET') {
        return json(res, 200, {
          sites: [...set].map((sid, idx) => ({
            name: `projects/${pid}/sites/${sid}`,
            defaultUrl: `https://${sid}.web.app`,
            type: idx === 0 ? 'DEFAULT_SITE' : 'USER_SITE',
          })),
        });
      }
      if (method === 'POST') {
        const sid = u.searchParams.get('siteId') || '';
        if (set.has(sid)) {
          return json(res, 409, { error: { code: 409, status: 'ALREADY_EXISTS', message: 'Requested entity already exists' } });
        }
        m.callCounts.siteCreate += 1;
        set.add(sid);
        m.sitesByProject.set(pid, set);
        return json(res, 200, { name: `projects/${pid}/sites/${sid}`, defaultUrl: `https://${sid}.web.app`, type: 'USER_SITE' });
      }
    }
    // Hosting channel create (for preview error 2c test)
    const chCreate = p.match(/^\/hosting\/v1beta1\/sites\/([^/]+)\/channels$/);
    if (chCreate && method === 'POST') {
      const sid = decodeURIComponent(chCreate[1]!);
      const exists = [...m.sitesByProject.values()].some((set) => set.has(sid));
      if (!exists) return json(res, 403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'The caller does not have permission' } });
      const chId = u.searchParams.get('channelId') || 'prev';
      return json(res, 200, { name: `sites/${sid}/channels/${chId}`, url: `https://${sid}--${chId}-ok.web.app`, expireTime: new Date(Date.now() + 86400_000).toISOString() });
    }
    const verCreate = p.match(/^\/hosting\/v1beta1\/sites\/([^/]+)\/versions$/);
    if (verCreate && method === 'POST') {
      const sid = decodeURIComponent(verCreate[1]!);
      return json(res, 200, { name: `sites/${sid}/versions/v1`, status: 'CREATED' });
    }
    const popMatch = p.match(/^\/hosting\/v1beta1\/(sites\/[^/]+\/versions\/[^:]+):populateFiles$/);
    if (popMatch && method === 'POST') return json(res, 200, { uploadRequiredHashes: [] });
    const patchVer = p.match(/^\/hosting\/v1beta1\/(sites\/[^/]+\/versions\/[^/]+)$/);
    if (patchVer && method === 'PATCH') return json(res, 200, { name: patchVer[1], status: 'FINALIZED' });
    const relCreate = p.match(/^\/hosting\/v1beta1\/sites\/([^/]+)\/channels\/([^/]+)\/releases$/);
    if (relCreate && method === 'POST') {
      return json(res, 200, { name: `sites/${relCreate[1]}/channels/${relCreate[2]}/releases/r1`, releaseTime: new Date().toISOString() });
    }

    // --- Service Usage v1 ---
    const suEnable = p.match(/^\/serviceusage\/v1\/projects\/([^/]+)\/services\/([^/:]+):enable$/);
    if (suEnable && method === 'POST') {
      const pid = decodeURIComponent(suEnable[1]!);
      const svc = decodeURIComponent(suEnable[2]!);
      const set = m.enabledServicesByProject.get(pid) ?? new Set<string>();
      set.add(svc);
      m.enabledServicesByProject.set(pid, set);
      return json(res, 200, makeOp('operations/', { service: { name: `projects/${pid}/services/${svc}`, state: 'ENABLED' } }, 1));
    }
    const suOp = p.match(/^\/serviceusage\/v1\/(operations\/.+)$/);
    if (suOp && method === 'GET') return handleOpPoll(suOp[1]!, res);

    // --- Firestore v1 ---
    const fsGet = p.match(/^\/firestore\/v1\/projects\/([^/]+)\/databases\/\(default\)$/);
    if (fsGet && method === 'GET') {
      const pid = decodeURIComponent(fsGet[1]!);
      const db = m.firestoreByProject.get(pid);
      if (!db) return json(res, 404, { error: { code: 404, status: 'NOT_FOUND', message: 'Database (default) does not exist.' } });
      return json(res, 200, db);
    }
    const fsCreate = p.match(/^\/firestore\/v1\/projects\/([^/]+)\/databases$/);
    if (fsCreate && method === 'POST') {
      const pid = decodeURIComponent(fsCreate[1]!);
      if (m.failFirestoreOnceFor.has(pid)) {
        m.failFirestoreOnceFor.delete(pid);
        return json(res, 503, { error: { code: 503, status: 'UNAVAILABLE', message: 'Temporary backend error creating Firestore database' } });
      }
      m.callCounts.firestoreCreate += 1;
      const db = {
        name: `projects/${pid}/databases/(default)`,
        locationId: String(body.locationId || 'asia-south1'),
        type: String(body.type || 'FIRESTORE_NATIVE'),
      };
      m.firestoreByProject.set(pid, db);
      return json(res, 200, makeOp('operations/', db, 1));
    }
    const fsOp = p.match(/^\/firestore\/v1\/(operations\/.+)$/);
    if (fsOp && method === 'GET') return handleOpPoll(fsOp[1]!, res);

    // --- Identity Toolkit v2 ---
    const authInit = p.match(/^\/identitytoolkit\/v2\/projects\/([^/]+)\/identityPlatform:initializeAuth$/);
    if (authInit && method === 'POST') {
      const pid = decodeURIComponent(authInit[1]!);
      if (m.authInitProjects.has(pid)) {
        return json(res, 409, { error: { code: 409, status: 'ALREADY_EXISTS', message: 'Identity Platform is already initialized' } });
      }
      m.callCounts.authInit += 1;
      m.authInitProjects.add(pid);
      return json(res, 200, { status: 'INITIALIZED' });
    }
    const authCfg = p.match(/^\/identitytoolkit\/v2\/projects\/([^/]+)\/config$/);
    if (authCfg && method === 'PATCH') {
      const pid = decodeURIComponent(authCfg[1]!);
      m.authConfigPatches.push({ projectId: pid, updateMask: u.searchParams.get('updateMask') || '', body });
      return json(res, 200, { name: `projects/${pid}/config`, ...body });
    }

    return json(res, 404, { error: { message: `unhandled mock ${method} ${p}` } });
  });

  return { server, state: m };
}

function makeFakeOAuthBin(dir: string) {
  const bin = path.join(dir, 'fake-firebase-oauth.mjs');
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('15.38.1'); process.exit(0); }
const cfgDir = path.join(process.env.XDG_CONFIG_HOME, 'configstore');
fs.mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
const cfgFile = path.join(cfgDir, 'firebase-tools.json');
if (args[0] === 'login' && args.length === 2) {
  fs.writeFileSync(cfgFile, JSON.stringify({ tempLoginState: { sessionId: 'ab123' } }), { mode: 0o600 });
  console.log('1. Take note of your session ID:\\n\\n   AB123\\n\\n2. Visit:\\n\\n   https://auth.firebase.tools/login?session=ab123');
  process.exit(0);
}
fs.writeFileSync(cfgFile, JSON.stringify({
  user: { email: 'owner@example.test' },
  tokens: { access_token: 'super-secret-oauth-token-never-leak', refresh_token: 'super-secret-refresh-never-leak', expires_at: Date.now() + 3600_000 }
}), { mode: 0o600 });
console.log('Success!');
`,
    { mode: 0o755 },
  );
  return bin;
}

function makeTestServiceAccount(tokenUri: string) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    type: 'service_account',
    project_id: 'existing-proj-01',
    private_key_id: 'k1',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    client_email: 'bot@existing-proj-01.iam.gserviceaccount.com',
    token_uri: tokenUri,
  };
}

const masterCaller = { session: 'master', role: 'master' as const, workerId: null };

let mock: ReturnType<typeof createProvisionMock>;
let mockBases: ApiBases;
let fakeOAuthBin: string;

async function signInOAuth() {
  await publish.startAuth({ firebaseBin: fakeOAuthBin });
  await publish.finishAuth('VALID-OAUTH-CODE-123', { firebaseBin: fakeOAuthBin });
}

before(async () => {
  mock = createProvisionMock();
  await new Promise<void>((r) => mock.server.listen(0, '127.0.0.1', () => r()));
  const port = (mock.server.address() as { port: number }).port;
  mockBases = {
    hosting: `http://127.0.0.1:${port}/hosting`,
    rules: `http://127.0.0.1:${port}/rules`,
    firebase: `http://127.0.0.1:${port}/firebase`,
    oauth: `http://127.0.0.1:${port}/oauth/token`,
    cloudresourcemanager: `http://127.0.0.1:${port}/crm`,
    serviceusage: `http://127.0.0.1:${port}/serviceusage`,
    firestore: `http://127.0.0.1:${port}/firestore`,
    identitytoolkit: `http://127.0.0.1:${port}/identitytoolkit`,
  };
  fakeOAuthBin = makeFakeOAuthBin(ROOT);
  const oneDir = path.join(HOME, '.one');
  fs.mkdirSync(oneDir, { recursive: true, mode: 0o700 });
  publish.init(
    {
      read: <T>(n: string): T | null => {
        try {
          return JSON.parse(fs.readFileSync(path.join(oneDir, n), 'utf8')) as T;
        } catch {
          return null;
        }
      },
      write: (n: string, data: unknown) => {
        fs.writeFileSync(path.join(oneDir, n), JSON.stringify(data, null, 2), { mode: 0o600 });
      },
      dir: () => oneDir,
    },
    { bases: mockBases },
  );
});

after(async () => {
  publish._setWorkerBridge(null);
  await new Promise<void>((r) => mock.server.close(() => r()));
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('PUB-PROJ1 Part A: Firebase Provisioning REST APIs (LRO polling, idempotency, error classification)', () => {
  const token = 'super-secret-oauth-token-never-leak';

  test('validProjectId enforces 6-30 chars, starts with letter, ends with letter/digit; suggestFreeProjectIds returns valid suggestions', () => {
    assert.equal(fb.validProjectId('abcde'), false, 'too short (5 chars)');
    assert.equal(fb.validProjectId('1abcde'), false, 'starts with digit');
    assert.equal(fb.validProjectId('abcdef-'), false, 'ends with hyphen');
    assert.equal(fb.validProjectId('Abcdef'), false, 'uppercase');
    assert.equal(fb.validProjectId('a'.repeat(31)), false, 'too long (31 chars)');
    assert.equal(fb.validProjectId('my-app-2026'), true);
    assert.equal(fb.validProjectId('abcdef'), true);
    assert.equal(fb.validProjectId('a'.repeat(30)), true);

    const sugg = fb.suggestFreeProjectIds('my-taken-proj', 3);
    assert.equal(sugg.length, 3);
    for (const s of sugg) assert.equal(fb.validProjectId(s), true, `invalid project suggestion: ${s}`);
  });

  test('happy path: createFirebaseProject -> createHostingSite -> createWebAppAndConfig -> ensureFirestoreDatabase -> ensureAuthConfig', async () => {
    const proj = await fb.createFirebaseProject({
      token,
      projectId: 'happy-app-proj',
      displayName: 'Happy App',
      bases: mockBases,
      pollIntervalMs: 5,
    });
    assert.equal(proj.projectId, 'happy-app-proj');
    assert.equal(proj.projectCreated, true);
    assert.equal(proj.firebaseAdded, true);
    assert.ok(proj.projectNumber);

    const site = await fb.createHostingSite({ token, projectId: 'happy-app-proj', siteId: 'happy-app-proj', bases: mockBases });
    assert.equal(site.created, true);
    assert.equal(site.defaultUrl, 'https://happy-app-proj.web.app');

    const web = await fb.createWebAppAndConfig({ token, projectId: 'happy-app-proj', displayName: 'Happy App', bases: mockBases, pollIntervalMs: 5 });
    assert.equal(web.created, true);
    assert.equal(web.config.projectId, 'happy-app-proj');
    assert.match(web.config.apiKey, /^AIzaSyMockPublicWebKey_/);
    assert.equal(web.config.authDomain, 'happy-app-proj.firebaseapp.com');
    assert.equal('unexpectedPrivateField' in (web.config as any), false, 'must only return public Web SDK fields');

    // Second call reuses existing Web App idempotently
    const web2 = await fb.createWebAppAndConfig({ token, projectId: 'happy-app-proj', displayName: 'Happy App', bases: mockBases, pollIntervalMs: 5 });
    assert.equal(web2.created, false);
    assert.equal(web2.appId, web.appId);

    const db = await fb.ensureFirestoreDatabase({ token, projectId: 'happy-app-proj', locationId: 'asia-south1', bases: mockBases, pollIntervalMs: 5 });
    assert.equal(db.created, true);
    assert.equal(db.locationId, 'asia-south1');
    assert.equal(db.type, 'FIRESTORE_NATIVE');
    assert.ok(mock.state.enabledServicesByProject.get('happy-app-proj')?.has('firestore.googleapis.com'));

    // Second call is idempotent
    const db2 = await fb.ensureFirestoreDatabase({ token, projectId: 'happy-app-proj', locationId: 'asia-south1', bases: mockBases, pollIntervalMs: 5 });
    assert.equal(db2.created, false);

    const auth = await fb.ensureAuthConfig({
      token,
      projectId: 'happy-app-proj',
      providers: ['email', 'anonymous', 'google'],
      bases: mockBases,
      pollIntervalMs: 5,
    });
    assert.equal(auth.initialized, true);
    assert.equal(auth.alreadyInitialized, false);
    assert.deepEqual(auth.enabledProviders, ['email', 'anonymous']);
    assert.equal(auth.manualSteps.length, 1);
    assert.match(auth.manualSteps[0]!, /Google Sign-In/i);
    assert.match(auth.manualSteps[0]!, /console\.firebase\.google\.com\/project\/happy-app-proj\/authentication\/providers/);
    assert.ok(mock.state.authConfigPatches.some((x) => x.projectId === 'happy-app-proj' && x.updateMask.includes('signIn.email') && x.updateMask.includes('signIn.anonymous')));

    // Second call handles 409 already-initialized idempotently
    const auth2 = await fb.ensureAuthConfig({ token, projectId: 'happy-app-proj', providers: ['google'], bases: mockBases, pollIntervalMs: 5 });
    assert.equal(auth2.alreadyInitialized, true);
    assert.equal(auth2.manualSteps.length, 1);
  });

  test('typed error codes: PROJECT_ID_TAKEN (409 + suggestions), TOS_REQUIRED (Console link), QUOTA_EXCEEDED, PERMISSION_DENIED', async () => {
    await assert.rejects(
      () => fb.createFirebaseProject({ token, projectId: 'already-taken-proj', bases: mockBases, pollIntervalMs: 5 }),
      (err: any) => {
        assert.equal(err.code, 'PROJECT_ID_TAKEN');
        assert.equal(err.status, 409);
        assert.ok(Array.isArray(err.suggestions) && err.suggestions.length >= 2);
        for (const s of err.suggestions) assert.equal(fb.validProjectId(s), true);
        return true;
      },
    );

    await assert.rejects(
      () => fb.createFirebaseProject({ token, projectId: 'tos-blocked-proj', bases: mockBases, pollIntervalMs: 5 }),
      (err: any) => {
        assert.equal(err.code, 'TOS_REQUIRED');
        assert.equal(err.consoleUrl, 'https://console.firebase.google.com/');
        assert.match(err.message, /https:\/\/console\.firebase\.google\.com\//);
        assert.equal(err.partialProgress?.projectCreated, true, 'must record partial progress when GCP project succeeded before :addFirebase ToS error');
        return true;
      },
    );

    await assert.rejects(
      () => fb.createFirebaseProject({ token, projectId: 'quota-hit-proj', bases: mockBases, pollIntervalMs: 5 }),
      (err: any) => {
        assert.equal(err.code, 'QUOTA_EXCEEDED');
        assert.equal(err.status, 429);
        return true;
      },
    );

    await assert.rejects(
      () => fb.createFirebaseProject({ token, projectId: 'perm-denied-proj', bases: mockBases, pollIntervalMs: 5 }),
      (err: any) => {
        assert.equal(err.code, 'PERMISSION_DENIED');
        assert.equal(err.status, 403);
        return true;
      },
    );
  });
});

describe('PUB-PROJ1 Part B: Approval-gated MCP verbs (master + container workers) & idempotent resume', () => {
  test('SERVICE_ACCOUNT_ONLY: publish_create_project fails fast before opening an approval card when signed in with service account only', async () => {
    await publish.saveServiceAccount(JSON.stringify(makeTestServiceAccount(mockBases.oauth)));
    const beforeApprovals = store.state.approvals.length;
    await assert.rejects(
      () =>
        callVerb(
          'publish_create_project',
          { project_id: 'sa-cannot-create', display_name: 'Blocked Project' },
          masterCaller,
          'mcp',
        ),
      (err: any) => {
        assert.equal(err.status, 403);
        assert.match(err.message, /Google OAuth/i);
        assert.match(err.message, /Settings → Accounts → Firebase/i);
        return true;
      },
    );
    assert.equal(store.state.approvals.length, beforeApprovals, 'must not create an approval card when failing fast');
  });

  test('master E2E: publish_create_project opens ONE approval card, runs all steps on approve, updates app.json, and resumes idempotently after mid-flow failure', async () => {
    await signInOAuth();

    // Create an app via wizard first (also exercises Ashwin 2b!)
    const app = publish.acceptAppWizard({
      app_id: 'split-bills',
      title: 'Split Bills',
      answers: { audience: 'anyone', data: 'shared', signIn: 'google', offlineKriya: true, device: 'phone' },
      project_mode: 'create',
      project_id: 'split-bills-proj',
      site_id: 'split-bills-proj',
      enable_firestore: true,
      firestore_location: 'asia-south1',
      create_web_app: true,
      enable_auth: true,
      auth_providers: ['google'],
    });
    assert.ok(fs.existsSync(app.folder), 'wizard accept must auto-create workspace folder (Ashwin 2b)');
    assert.ok(fs.existsSync(path.join(app.folder, 'app.json')), 'wizard accept must write initial app.json');

    // Inject a one-time mid-flow failure on Firestore to test idempotent resume!
    mock.state.failFirestoreOnceFor.add('split-bills-proj');

    const ask1 = (await callVerb(
      'publish_create_project',
      {
        app_id: 'split-bills',
        project_id: 'split-bills-proj',
        display_name: 'Split Bills',
        site_id: 'split-bills-proj',
        create_site: true,
        create_web_app: true,
        enable_firestore: true,
        firestore_location: 'asia-south1',
        enable_auth: true,
        auth_providers: ['google'],
      },
      masterCaller,
      'mcp',
    )) as any;
    assert.equal(ask1.ok, true);
    assert.equal(ask1.status, 'needs_approval');
    assert.ok(ask1.approval_id);
    assert.match(ask1.summary, /split-bills-proj/);
    assert.match(ask1.summary, /Free Spark tier/i);

    const ap1 = canvas.getApproval(ask1.approval_id);
    assert.match(ap1.details, /Project ID:\s+split-bills-proj/);
    assert.match(ap1.details, /Display Name:\s+Split Bills/);
    assert.match(ap1.details, /https:\/\/split-bills-proj\.web\.app/);
    assert.match(ap1.details, /asia-south1/);
    assert.match(ap1.details, /Free Spark tier/i);

    const crmBefore = mock.state.callCounts.crmCreate;
    const webBefore = mock.state.callCounts.webAppCreate;
    canvas.decide(ask1.approval_id, 'approve', 'Go ahead');
    const run1 = (await callVerb(
      'publish_create_project',
      { app_id: 'split-bills', project_id: 'split-bills-proj', approval_id: ask1.approval_id },
      masterCaller,
      'mcp',
    )) as any;

    assert.equal(run1.ok, false);
    assert.equal(run1.status, 'failed');
    assert.equal(run1.resumable, true);
    assert.ok(run1.steps.some((s: any) => s.step === 'create_project' && s.status === 'done'));
    assert.ok(run1.steps.some((s: any) => s.step === 'hosting_site' && s.status === 'done'));
    assert.ok(run1.steps.some((s: any) => s.step === 'web_app' && s.status === 'done'));
    assert.ok(run1.steps.some((s: any) => s.step === 'firestore' && s.status === 'failed'));
    assert.equal(mock.state.callCounts.crmCreate, crmBefore + 1);
    assert.equal(mock.state.callCounts.webAppCreate, webBefore + 1);

    // Retry / resume: must skip already-created project and reuse site + Web App without duplicating!
    const ask2 = (await callVerb(
      'publish_create_project',
      {
        app_id: 'split-bills',
        project_id: 'split-bills-proj',
        display_name: 'Split Bills',
        site_id: 'split-bills-proj',
        create_site: true,
        create_web_app: true,
        enable_firestore: true,
        firestore_location: 'asia-south1',
        enable_auth: true,
        auth_providers: ['google'],
      },
      masterCaller,
      'mcp',
    )) as any;
    assert.equal(ask2.status, 'needs_approval');
    canvas.decide(ask2.approval_id, 'approve', 'Retry');
    const run2 = (await callVerb(
      'publish_create_project',
      { app_id: 'split-bills', project_id: 'split-bills-proj', approval_id: ask2.approval_id },
      masterCaller,
      'mcp',
    )) as any;

    assert.equal(run2.ok, true);
    assert.equal(run2.status, 'provisioned');
    assert.equal(run2.projectId, 'split-bills-proj');
    assert.equal(run2.siteId, 'split-bills-proj');
    assert.equal(run2.publicUrl, 'https://split-bills-proj.web.app');
    assert.equal(run2.webConfig?.projectId, 'split-bills-proj');
    assert.equal(run2.firestoreDatabase?.locationId, 'asia-south1');
    assert.equal(run2.auth?.initialized, true);
    assert.equal(run2.manualSteps?.length, 1);
    assert.equal(mock.state.callCounts.crmCreate, crmBefore + 1, 'resume must NOT recreate GCP project');
    assert.equal(mock.state.callCounts.webAppCreate, webBefore + 1, 'resume must NOT duplicate Web App');
    assert.ok(run2.steps.some((s: any) => s.step === 'create_project' && s.status === 'skipped'));

    // app.json on disk updated automatically with public firebaseConfig (and zero secret tokens)
    const diskApp = JSON.parse(fs.readFileSync(path.join(app.folder, 'app.json'), 'utf8'));
    assert.equal(diskApp.projectId, 'split-bills-proj');
    assert.equal(diskApp.siteId, 'split-bills-proj');
    assert.equal(diskApp.firebaseConfig.apiKey, 'AIzaSyMockPublicWebKey_split-bills-proj');
    assert.equal(diskApp.provisionIntent.status, 'provisioned');
    assert.ok(!JSON.stringify(diskApp).includes('super-secret-oauth-token'));
  });

  test('container worker approval bridge + untrusted worker block (zero token exposure)', async () => {
    await signInOAuth();

    const workerVerbNames = new Set(verbsFor('worker').map(([n]) => n));
    assert.ok(workerVerbNames.has('publish_create_project'), 'workers must have publish_create_project');
    assert.ok(workerVerbNames.has('publish_provision'), 'workers must have publish_provision');

    const regWorker = (id: string, name: string, untrusted: boolean) => {
      store.update((s) => {
        s.workers.push({
          id,
          name,
          task: 'Provision & deploy web app',
          approach: '',
          verification: '',
          folder: path.join(HOME, 'workspaces', name),
          model: 'sonnet',
          effort: 'medium',
          tools: [],
          ...(untrusted ? { untrusted: true } : {}),
          harness: 'claude',
          extraDirs: [],
          status: 'working',
          progress: [],
          result: null,
          pending: [],
          briefSent: true,
          nudges: 0,
          costUsd: 0,
          createdAt: new Date().toISOString(),
          finishedAt: null,
        });
      });
      return { session: `w-${id}`, role: 'worker' as const, workerId: id };
    };

    const untrustedCaller = regWorker('w-untr-prov', 'untrusted-provisioner', true);
    await assert.rejects(
      () => callVerb('publish_create_project', { project_id: 'untr-proj-01' }, untrustedCaller, 'mcp'),
      /untrusted worker/i,
    );
    await assert.rejects(
      () => callVerb('publish_provision', { project_id: 'existing-proj-01', create_site: true }, untrustedCaller, 'mcp'),
      /untrusted worker/i,
    );

    const trustedCaller = regWorker('w-tr-prov', 'firebase-builder', false);
    const awaited: string[] = [];
    const woken: Array<{ workerId: string; text: string; from?: string }> = [];
    publish._setWorkerBridge({
      awaitAnswer: (id) => {
        awaited.push(id);
      },
      messageWorker: (id, text, from) => {
        woken.push({ workerId: id, text, from });
      },
    });

    const asked = (await callVerb(
      'publish_create_project',
      {
        project_id: 'worker-proj-2026',
        display_name: 'Worker App',
        site_id: 'worker-proj-2026',
        create_site: true,
        create_web_app: true,
        enable_firestore: true,
        firestore_location: 'asia-south1',
        enable_auth: true,
        auth_providers: ['google'],
      },
      trustedCaller,
      'mcp',
    )) as any;
    assert.equal(asked.status, 'needs_approval');
    assert.deepEqual(awaited, ['w-tr-prov']);

    const ap = canvas.getApproval(asked.approval_id);
    assert.match(ap.details, /worker "firebase-builder"/);
    assert.match(ap.details, /worker-proj-2026/);

    canvas.decide(asked.approval_id, 'approve', 'Approved for worker');
    const done = (await callVerb(
      'publish_create_project',
      { project_id: 'worker-proj-2026', approval_id: asked.approval_id },
      trustedCaller,
      'mcp',
    )) as any;
    assert.equal(done.ok, true);
    assert.equal(done.publicUrl, 'https://worker-proj-2026.web.app');
    assert.equal(woken.length, 1);
    assert.equal(woken[0]!.workerId, 'w-tr-prov');
    assert.match(woken[0]!.text, /https:\/\/worker-proj-2026\.web\.app/);
    assert.match(woken[0]!.text, /AIzaSyMockPublicWebKey_worker-proj-2026/);

    const leakedCheck = JSON.stringify({ asked, done, woken });
    assert.ok(!leakedCheck.includes('super-secret-oauth-token-never-leak'), 'OAuth token must NEVER leak to worker');
    assert.ok(!leakedCheck.includes('super-secret-refresh-never-leak'), 'Refresh token must NEVER leak to worker');
  });
});

describe('PUB-WIZ2 + Ashwin field fixes (2a default siteId, 2b auto-create folder, 2c lastPreviewError)', () => {
  test('2a + 2b: openAppWizardWithCloud preloads existing projects/sites (never defaults to non-existent slug); acceptAppWizard creates workspace folder + app.json immediately', async () => {
    await signInOAuth();

    const wiz = await publish.openAppWizardWithCloud({
      title: 'Quick Notes',
      app_id: 'quick-notes',
      description: 'Personal note tracker saved in my browser on my phone',
    });
    assert.equal(wiz.ok, true);
    const existingProj = wiz.projects.find((p) => p.projectId === 'existing-proj-01');
    assert.ok(existingProj, 'wizard must receive connected Firebase projects');
    assert.ok(existingProj.sites.includes('existing-proj-01'), 'wizard must receive existing Hosting sites for connected project');

    // Accepting with project_id and omitted site_id defaults siteId to projectId (NOT non-existent app slug!)
    const app = publish.acceptAppWizard({
      app_id: 'quick-notes',
      title: 'Quick Notes',
      answers: { audience: 'only-me', data: 'browser', signIn: 'no', offlineKriya: false, device: 'phone' },
      project_id: 'existing-proj-01',
    });
    assert.equal(app.siteId, 'existing-proj-01', 'must default siteId to existing project default site, never a non-existent slug');
    assert.ok(fs.existsSync(app.folder), '2b: acceptAppWizard must immediately create app workspace folder');
    assert.ok(fs.existsSync(path.join(app.folder, 'app.json')), '2b: acceptAppWizard must write initial app.json immediately');
    const disk = JSON.parse(fs.readFileSync(path.join(app.folder, 'app.json'), 'utf8'));
    assert.equal(disk.id, 'quick-notes');
    assert.equal(disk.siteId, 'existing-proj-01');
  });

  test('2c: preview failure records lastPreviewError (with hint) in app.json, publish_status, and panelAppsView; next successful preview clears it', async () => {
    await signInOAuth();

    const app = publish.acceptAppWizard({
      app_id: 'preview-err-app',
      title: 'Preview Err App',
      answers: { audience: 'anyone', data: 'none', signIn: 'no', offlineKriya: true, device: 'computer' },
      project_id: 'existing-proj-01',
      site_id: 'nonexistent-site-2c',
    });
    fs.writeFileSync(path.join(app.folder, 'index.html'), '<!doctype html><h1>Hello 2c</h1>');

    const plan = (await callVerb('publish_plan', { app_id: 'preview-err-app' }, masterCaller, 'mcp')) as any;
    await assert.rejects(
      () => callVerb('publish_preview', { app_id: 'preview-err-app', plan_id: plan.plan_id, channel_id: 'p1' }, masterCaller, 'mcp'),
      /site nonexistent-site-2c doesn't exist/i,
    );

    // Check publish_status + panelAppsView + disk app.json all surface lastPreviewError!
    const statusFail = (await callVerb('publish_status', { app_id: 'preview-err-app' }, masterCaller, 'mcp')) as any;
    assert.ok(statusFail.app.lastPreviewError, 'publish_status must surface lastPreviewError');
    assert.equal(statusFail.app.lastPreviewError.code, 'SITE_NOT_FOUND');
    assert.match(statusFail.app.lastPreviewError.message, /nonexistent-site-2c/);
    assert.match(statusFail.app.lastPreviewError.hint, /publish_create_site|create_site/i);

    const panelView = publish.panelAppsView();
    const panelApp = panelView.apps.find((x) => x.id === 'preview-err-app');
    assert.ok(panelApp?.lastPreviewError, 'panelAppsView must include lastPreviewError');

    const diskFail = JSON.parse(fs.readFileSync(path.join(app.folder, 'app.json'), 'utf8'));
    assert.equal(diskFail.lastPreviewError.code, 'SITE_NOT_FOUND');

    // Re-running preview with create_site: true succeeds and clears lastPreviewError!
    const prevOk = (await callVerb(
      'publish_preview',
      { app_id: 'preview-err-app', plan_id: plan.plan_id, channel_id: 'p1', create_site: true },
      masterCaller,
      'mcp',
    )) as any;
    assert.equal(prevOk.ok, true);

    const statusOk = (await callVerb('publish_status', { app_id: 'preview-err-app' }, masterCaller, 'mcp')) as any;
    assert.equal(statusOk.app.lastPreviewError, null, 'successful preview must clear lastPreviewError');
  });

  test('audit hardening: invalid firestore_location and GCP parent rejected upfront before opening an approval card', async () => {
    await signInOAuth();

    await assert.rejects(
      () =>
        callVerb(
          'publish_create_project',
          { project_id: 'valid-proj-99', enable_firestore: true, firestore_location: '../bad-region!' },
          masterCaller,
          'mcp',
        ),
      /Invalid Firestore location/i,
    );

    await assert.rejects(
      () =>
        callVerb(
          'publish_create_project',
          { project_id: 'valid-proj-99', parent: 'projects/evil' },
          masterCaller,
          'mcp',
        ),
      /Invalid GCP parent/i,
    );
  });

  test('audit hardening: CV2 + PUB-WIZ2 classify New App Wizard as temporary (even for "Task Board") and created workspace app with app.json as permanent', async () => {
    await signInOAuth();
    const wiz = await publish.openAppWizardWithCloud({
      title: 'Task Board',
      app_id: 'task-board-app',
      description: 'Personal browser task board',
    });
    const wizItem = canvas.canvasView().items.find((i) => i.id === wiz.item_id);
    assert.equal(wizItem?.lifecycle, 'temporary', 'New App Wizard must stay temporary even when app title contains "Task Board"');

    const app = publish.acceptAppWizard({
      app_id: 'task-board-app',
      title: 'Task Board',
      answers: { audience: 'only-me', data: 'browser', signIn: 'no', offlineKriya: false, device: 'computer' },
      project_id: 'existing-proj-01',
    });
    fs.writeFileSync(path.join(app.folder, 'index.html'), '<!doctype html><h1>Task Board</h1>');
    const shown = canvas.showPage({ title: 'Daily Report App', folder: app.folder });
    assert.equal(shown.lifecycle, 'permanent', 'workspace folder with app.json must classify as permanent');
  });
});
