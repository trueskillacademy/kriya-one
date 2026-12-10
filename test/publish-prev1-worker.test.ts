import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// PUB-PREV1 + WS-PUB1 (parts b-d) test suite:
//   1. Recorded REST fixture verifying Firebase Hosting release payload has NO `type` when `versionName` is set
//      (both preview & live deploy and rollback), while keeping `type`-only form when `versionName` is omitted.
//   2. Missing Hosting site detection: bare 403 from Firebase becomes "site <X> doesn't exist in project <Y>; create it?",
//      with `sites.create` support (both `publish_create_site` and `create_site: true`) and clean free-suffix suggestions
//      for globally-taken site IDs.
//   3. Container worker E2E (WS-PUB1 b-d): worker runs publish_plan -> publish_preview (with missing site creation) ->
//      publish_deploy -> same owner approval card (naming app, project, site, files; never exposing tokens) ->
//      owner approves/cancels/requests changes -> worker woken automatically -> live deploy succeeds (both mocked REST
//      and real local Firebase Hosting emulator), while untrusted workers stay blocked.

const ROOT = tmpDir('upa-pub-prev1-ws-');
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

interface RecordedRequest {
  method: string;
  pathname: string;
  search: string;
  versionName: string | null;
  rawBody: string;
  body: Record<string, unknown> | null;
}

interface StrictMockState {
  sitesByProject: Map<string, Set<string>>;
  globallyTaken: Set<string>;
  denyListSitesForProjects: Set<string>;
  channels: Map<string, { name: string; url: string; expireTime: string }>;
  versions: Map<string, { name: string; status: string; files: Record<string, string>; uploaded: Set<string> }>;
  releases: Map<string, Array<{ name: string; version: { name: string; status: string; fileCount?: string }; type: string; message?: string; releaseTime: string }>>;
  recordedReleases: RecordedRequest[];
  createdSites: Array<{ projectId: string; siteId: string }>;
}

function createStrictFirebaseMock() {
  const m: StrictMockState = {
    sitesByProject: new Map([['proj-alpha', new Set(['existing-site'])]]),
    globallyTaken: new Set(['taken-globally']),
    denyListSitesForProjects: new Set(['proj-no-access']),
    channels: new Map(),
    versions: new Map(),
    releases: new Map(),
    recordedReleases: [],
    createdSites: [],
  };
  let verSeq = 0;
  let relSeq = 0;

  const siteExistsAnywhere = (siteId: string) => {
    for (const set of m.sitesByProject.values()) {
      if (set.has(siteId)) return true;
    }
    return false;
  };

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

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const p = u.pathname;
    const method = req.method || 'GET';
    const raw = await readBody(req);

    if (p === '/oauth/token' && method === 'POST') {
      return json(res, 200, { access_token: 'secret-mock-bearer-token-xyz', expires_in: 3600, token_type: 'Bearer' });
    }
    if (!String(req.headers.authorization || '').startsWith('Bearer ')) {
      return json(res, 401, { error: { code: 401, message: 'missing bearer token' } });
    }

    // List & Create sites: /hosting/v1beta1/projects/{projectId}/sites
    const sitesMatch = p.match(/^\/hosting\/v1beta1\/projects\/([^/]+)\/sites$/);
    if (sitesMatch) {
      const projectId = decodeURIComponent(sitesMatch[1]!);
      if (m.denyListSitesForProjects.has(projectId)) {
        return json(res, 403, { error: { code: 403, message: 'The caller does not have permission' } });
      }
      if (method === 'GET') {
        const set = m.sitesByProject.get(projectId) ?? new Set<string>();
        return json(res, 200, {
          sites: [...set].map((siteId) => ({
            name: `projects/${projectId}/sites/${siteId}`,
            defaultUrl: `https://${siteId}.web.app`,
            type: 'USER_SITE',
          })),
        });
      }
      if (method === 'POST') {
        const siteId = u.searchParams.get('siteId') || '';
        if (!siteId) return json(res, 400, { error: { code: 400, message: 'siteId is required' } });
        const set = m.sitesByProject.get(projectId) ?? new Set<string>();
        if (set.has(siteId) || m.globallyTaken.has(siteId) || siteExistsAnywhere(siteId)) {
          return json(res, 409, { error: { code: 409, message: 'Requested entity already exists', status: 'ALREADY_EXISTS' } });
        }
        set.add(siteId);
        m.sitesByProject.set(projectId, set);
        m.createdSites.push({ projectId, siteId });
        return json(res, 200, {
          name: `projects/${projectId}/sites/${siteId}`,
          defaultUrl: `https://${siteId}.web.app`,
          type: 'USER_SITE',
        });
      }
    }

    // Channels create: /hosting/v1beta1/sites/{siteId}/channels
    const chCreate = p.match(/^\/hosting\/v1beta1\/sites\/([^/]+)\/channels$/);
    if (chCreate && method === 'POST') {
      const siteId = decodeURIComponent(chCreate[1]!);
      if (!siteExistsAnywhere(siteId)) {
        // Real Firebase Hosting returns a bare 403 when the site does not exist!
        return json(res, 403, { error: { code: 403, message: 'The caller does not have permission', status: 'PERMISSION_DENIED' } });
      }
      const channelId = u.searchParams.get('channelId') || 'preview';
      const name = `sites/${siteId}/channels/${channelId}`;
      const ch = { name, url: `https://${siteId}--${channelId}-fix123.web.app`, expireTime: new Date(Date.now() + 7 * 86400_000).toISOString() };
      m.channels.set(name, ch);
      return json(res, 200, ch);
    }

    // Versions create: /hosting/v1beta1/sites/{siteId}/versions
    const verCreate = p.match(/^\/hosting\/v1beta1\/sites\/([^/]+)\/versions$/);
    if (verCreate && method === 'POST') {
      const siteId = decodeURIComponent(verCreate[1]!);
      if (!siteExistsAnywhere(siteId)) {
        return json(res, 403, { error: { code: 403, message: 'The caller does not have permission', status: 'PERMISSION_DENIED' } });
      }
      const vid = `v${++verSeq}000`;
      const name = `sites/${siteId}/versions/${vid}`;
      m.versions.set(name, { name, status: 'CREATED', files: {}, uploaded: new Set() });
      return json(res, 200, { name, status: 'CREATED' });
    }

    const popMatch = p.match(/^\/hosting\/v1beta1\/(sites\/[^/]+\/versions\/[^:]+):populateFiles$/);
    if (popMatch && method === 'POST') {
      const v = m.versions.get(popMatch[1]!);
      if (!v) return json(res, 404, { error: { message: 'version not found' } });
      const body = JSON.parse(raw.toString('utf8') || '{}');
      v.files = body.files || {};
      const hashes = [...new Set(Object.values(v.files))];
      const addr = server.address() as { port: number };
      return json(res, 200, {
        uploadRequiredHashes: hashes,
        uploadUrl: `http://127.0.0.1:${addr.port}/upload/${encodeURIComponent(v.name)}`,
      });
    }

    const upMatch = p.match(/^\/upload\/([^/]+)\/([a-f0-9]+)$/);
    if (upMatch && method === 'POST') {
      const v = m.versions.get(decodeURIComponent(upMatch[1]!));
      if (!v) return json(res, 404, { error: { message: 'version not found' } });
      v.uploaded.add(upMatch[2]!);
      return json(res, 200, { ok: true });
    }

    const patchVer = p.match(/^\/hosting\/v1beta1\/(sites\/[^/]+\/versions\/[^/]+)$/);
    if (patchVer && method === 'PATCH') {
      const v = m.versions.get(patchVer[1]!);
      if (!v) return json(res, 404, { error: { message: 'version not found' } });
      const body = JSON.parse(raw.toString('utf8') || '{}');
      v.status = body.status || 'FINALIZED';
      return json(res, 200, { name: v.name, status: v.status });
    }

    // Releases create & list: /hosting/v1beta1/sites/{siteId}/channels/{channelId}/releases
    const relMatch = p.match(/^\/hosting\/v1beta1\/sites\/([^/]+)\/channels\/([^/]+)\/releases$/);
    if (relMatch) {
      const siteId = decodeURIComponent(relMatch[1]!);
      const channelId = decodeURIComponent(relMatch[2]!);
      const key = `${siteId}:${channelId}`;
      if (method === 'GET') {
        return json(res, 200, { releases: m.releases.get(key) ?? [] });
      }
      if (method === 'POST') {
        const versionName = u.searchParams.get('versionName');
        const rawText = raw.toString('utf8');
        const body = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
        m.recordedReleases.push({
          method,
          pathname: p,
          search: u.search,
          versionName,
          rawBody: rawText,
          body,
        });
        // Real Firebase Hosting v1beta1 rule: `type` MUST NOT be provided when `versionName` is set!
        if (versionName && body.type !== undefined) {
          return json(res, 400, {
            error: {
              code: 400,
              message: 'Release type should be unspecified when you provide a version name',
              status: 'INVALID_ARGUMENT',
            },
          });
        }
        const v = versionName ? m.versions.get(versionName) : null;
        if (versionName && (!v || v.status !== 'FINALIZED')) {
          return json(res, 400, { error: { message: `version ${versionName} not finalized` } });
        }
        const list = m.releases.get(key) ?? [];
        const inferredType =
          typeof body.type === 'string'
            ? body.type
            : versionName && list.some((r) => r.version.name === versionName)
              ? 'ROLLBACK'
              : 'DEPLOY';
        const rel = {
          name: `sites/${siteId}/channels/${channelId}/releases/r${++relSeq}`,
          version: v ? { name: v.name, status: v.status, fileCount: String(Object.keys(v.files).length) } : { name: '', status: '' },
          type: inferredType,
          message: typeof body.message === 'string' ? body.message : '',
          releaseTime: new Date().toISOString(),
        };
        list.unshift(rel);
        m.releases.set(key, list);
        return json(res, 200, rel);
      }
    }

    return json(res, 404, { error: { message: `unhandled mock ${method} ${p}` } });
  });

  return { server, state: m };
}

function makeTestServiceAccount(tokenUri: string) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    type: 'service_account',
    project_id: 'proj-alpha',
    private_key_id: 'test-key-1',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    client_email: 'kriya-bot@proj-alpha.iam.gserviceaccount.com',
    client_id: '9876543210',
    token_uri: tokenUri,
  };
}

function makeStaticApp(name: string, html = '<h1>Hello</h1>') {
  const dir = path.join(HOME, 'workspaces', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><title>${name}</title></head><body>${html}<script src="app.js"></script></body></html>`);
  fs.writeFileSync(path.join(dir, 'app.js'), `console.log(${JSON.stringify(name)});\n`);
  return dir;
}

const masterCaller = { session: 'master', role: 'master' as const, workerId: null };

let mock: ReturnType<typeof createStrictFirebaseMock>;
let mockBases: { hosting: string; rules: string; firebase: string; oauth: string };

before(async () => {
  mock = createStrictFirebaseMock();
  await new Promise<void>((r) => mock.server.listen(0, '127.0.0.1', () => r()));
  const port = (mock.server.address() as { port: number }).port;
  mockBases = {
    hosting: `http://127.0.0.1:${port}/hosting`,
    rules: `http://127.0.0.1:${port}/rules`,
    firebase: `http://127.0.0.1:${port}/firebase`,
    oauth: `http://127.0.0.1:${port}/oauth/token`,
  };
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
  await publish.saveServiceAccount(JSON.stringify(makeTestServiceAccount(mockBases.oauth)));
});

after(async () => {
  publish._setWorkerBridge(null);
  await new Promise<void>((r) => mock.server.close(() => r()));
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('PUB-PREV1: Firebase Hosting release payload fixture + emulator + missing-site creation', () => {
  test('recorded REST fixture: release request JSON omits `type` whenever `versionName` is set (preview, live, rollback), and keeps `type` only when `versionName` is omitted', async () => {
    // 1. Unit-check buildHostingReleaseRequest for both forms
    const withVer = fb.buildHostingReleaseRequest({
      siteId: 'existing-site',
      channelId: 'pr-1',
      versionName: 'sites/existing-site/versions/v1',
      type: 'DEPLOY',
      message: 'Preview release',
      bases: mockBases,
    });
    assert.match(withVer.url, /\?versionName=sites%2Fexisting-site%2Fversions%2Fv1$/);
    assert.equal('type' in withVer.body, false, 'type MUST be omitted when versionName is provided');
    assert.deepEqual(withVer.body, { message: 'Preview release' });

    const disableOnly = fb.buildHostingReleaseRequest({
      siteId: 'existing-site',
      channelId: 'live',
      type: 'SITE_DISABLE',
      message: 'Disable site',
      bases: mockBases,
    });
    assert.doesNotMatch(disableOnly.url, /versionName=/);
    assert.deepEqual(disableOnly.body, { type: 'SITE_DISABLE', message: 'Disable site' });

    // 2. Recorded REST fixture over HTTP for preview deploy, live deploy, and rollback
    const dir = makeStaticApp('fixture-app');
    const scanned = publish.scanDeployFolder(dir);
    mock.state.recordedReleases.length = 0;

    const prevRes = await fb.deployHosting({
      token: 'secret-mock-bearer-token-xyz',
      projectId: 'proj-alpha',
      siteId: 'existing-site',
      channelId: 'prev-fix',
      files: scanned.files,
      message: 'Preview fixture',
      bases: mockBases,
    });
    assert.ok(prevRes.releaseName);

    const liveRes = await fb.deployHosting({
      token: 'secret-mock-bearer-token-xyz',
      projectId: 'proj-alpha',
      siteId: 'existing-site',
      channelId: 'live',
      files: scanned.files,
      message: 'Live fixture',
      bases: mockBases,
    });
    assert.ok(liveRes.releaseName);

    const rbRes = await fb.rollbackHosting({
      token: 'secret-mock-bearer-token-xyz',
      siteId: 'existing-site',
      versionName: liveRes.versionName,
      message: 'Rollback fixture',
      bases: mockBases,
    });
    assert.equal(rbRes.type, 'ROLLBACK');

    assert.equal(mock.state.recordedReleases.length, 3, 'expected 3 recorded release requests (preview, live, rollback)');
    for (const rec of mock.state.recordedReleases) {
      assert.equal(rec.method, 'POST');
      assert.ok(rec.versionName, `expected versionName query param on ${rec.pathname}${rec.search}`);
      assert.equal('type' in (rec.body ?? {}), false, `recorded REST body MUST NOT include "type" when versionName is set: ${rec.rawBody}`);
      assert.doesNotMatch(rec.rawBody, /"type"\s*:/, `raw JSON must not contain "type": ${rec.rawBody}`);
      assert.ok(typeof rec.body?.message === 'string' && rec.body.message.length > 0);
    }
  });

  test('missing site: bare 403 from Firebase becomes "site <X> doesn\'t exist in project <Y>; create it?", and create_site / publish_create_site creates it (handling globally-taken IDs)', async () => {
    const dir = makeStaticApp('brand-new-app');
    const plan = (await callVerb(
      'publish_plan',
      { app_id: 'brand-new-app', folder: dir, project_id: 'proj-alpha', site_id: 'fresh-new-site' },
      masterCaller,
      'mcp',
    )) as any;
    assert.equal(plan.ok, true);

    // Without create_site, bare 403 from Firebase is translated into clear missing-site prompt
    await assert.rejects(
      () => callVerb('publish_preview', { app_id: 'brand-new-app', plan_id: plan.plan_id, channel_id: 'p1' }, masterCaller, 'mcp'),
      (err: any) => {
        assert.equal(err.status, 404);
        assert.match(err.message, /site fresh-new-site doesn't exist in project proj-alpha; create it\?/);
        return true;
      },
    );

    // Real 403 (when listSites itself is denied) is NOT misreported as missing site
    const noAccessPlan = (await callVerb(
      'publish_plan',
      { app_id: 'no-access-app', folder: makeStaticApp('no-access-app'), project_id: 'proj-no-access', site_id: 'any-site' },
      masterCaller,
      'mcp',
    )) as any;
    await assert.rejects(
      () => callVerb('publish_preview', { app_id: 'no-access-app', plan_id: noAccessPlan.plan_id, channel_id: 'p1' }, masterCaller, 'mcp'),
      (err: any) => {
        assert.equal(err.status, 403);
        assert.match(err.message, /permission/i);
        assert.doesNotMatch(err.message, /doesn't exist/);
        return true;
      },
    );

    // Globally-taken site ID returns 409 with clean free-suffix suggestions
    await assert.rejects(
      () => callVerb('publish_create_site', { project_id: 'proj-alpha', site_id: 'taken-globally' }, masterCaller, 'mcp'),
      (err: any) => {
        assert.equal(err.status, 409);
        assert.match(err.message, /already taken globally/i);
        assert.match(err.message, /taken-globally-[a-z0-9]+/);
        return true;
      },
    );

    // Direct helper check: structured suggestedSiteIds are valid Hosting site IDs
    await assert.rejects(
      () => fb.createHostingSite({ token: 'secret-mock-bearer-token-xyz', projectId: 'proj-alpha', siteId: 'taken-globally', bases: mockBases }),
      (err: any) => {
        assert.equal(err.code, 'SITE_ID_TAKEN');
        assert.ok(Array.isArray(err.suggestedSiteIds) && err.suggestedSiteIds.length >= 2);
        for (const s of err.suggestedSiteIds) assert.equal(fb.validSiteId(s), true, `invalid suggestion: ${s}`);
        return true;
      },
    );

    // Preview with create_site: true calls sites.create and succeeds!
    const prev = (await callVerb(
      'publish_preview',
      { app_id: 'brand-new-app', plan_id: plan.plan_id, channel_id: 'p1', create_site: true },
      masterCaller,
      'mcp',
    )) as any;
    assert.equal(prev.ok, true);
    assert.match(prev.preview_url, /^https:\/\/fresh-new-site--p1-.*\.web\.app$/);
    assert.ok(mock.state.createdSites.some((s) => s.projectId === 'proj-alpha' && s.siteId === 'fresh-new-site'));

    // Calling publish_create_site on an already-created site in this project is idempotent (created: false)
    const idemp = (await callVerb(
      'publish_create_site',
      { project_id: 'proj-alpha', site_id: 'fresh-new-site', app_id: 'brand-new-app' },
      masterCaller,
      'mcp',
    )) as any;
    assert.equal(idemp.ok, true);
    assert.equal(idemp.created, false);
  });

  test('real local Firebase Hosting emulator dry-run via publish_preview', { timeout: 45_000 }, async () => {
    const dir = makeStaticApp('emu-preview-app', '<h1>Emulator Preview OK</h1>');
    const port = await freePort(1);
    const plan = (await callVerb(
      'publish_plan',
      { app_id: 'emu-preview-app', folder: dir, target: 'emulator' },
      masterCaller,
      'mcp',
    )) as any;
    const prev = (await callVerb(
      'publish_preview',
      { app_id: 'emu-preview-app', plan_id: plan.plan_id, dry_run: true, emulator_port: port },
      masterCaller,
      'mcp',
    )) as any;
    assert.equal(prev.ok, true);
    assert.equal(prev.dry_run, true);
    assert.equal(prev.status, 200);
    assert.ok(prev.checks.some((c: any) => c.path === '/index.html' && c.status === 200));
  });
});

describe('WS-PUB1 (parts b-d): Container workers can publish apps through the same owner approval card', () => {
  function registerWorker(id: string, name: string, folder: string, untrusted = false) {
    store.update((s) => {
      s.workers.push({
        id,
        name,
        task: 'Build and publish static app',
        approach: '',
        verification: '',
        folder,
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
  }

  test('worker verb roles: publish_plan, publish_create_site, publish_preview, publish_deploy, publish_status are available to container workers; untrusted workers are blocked', async () => {
    const workerVerbNames = new Set(verbsFor('worker').map(([n]) => n));
    for (const v of ['publish_plan', 'publish_create_site', 'publish_preview', 'publish_deploy', 'publish_status']) {
      assert.ok(workerVerbNames.has(v), `worker MCP verbs must include ${v}`);
    }
    assert.equal(workerVerbNames.has('app_wizard'), false, 'app_wizard stays master-only');
    assert.equal(workerVerbNames.has('publish_rollback'), false, 'publish_rollback stays master-only');

    const untrustedDir = makeStaticApp('untrusted-app');
    const untrustedCaller = registerWorker('w-untrusted-1', 'untrusted-pub', untrustedDir, true);
    await assert.rejects(
      () => callVerb('publish_plan', { app_id: 'untrusted-app', folder: untrustedDir, project_id: 'proj-alpha', site_id: 'existing-site' }, untrustedCaller, 'mcp'),
      /untrusted worker/i,
    );
    await assert.rejects(
      () => callVerb('publish_create_site', { project_id: 'proj-alpha', site_id: 'untrusted-site' }, untrustedCaller, 'mcp'),
      /untrusted worker/i,
    );
  });

  test('container worker E2E (Firebase REST): static app -> plan -> missing-site create -> preview -> same owner approval card -> approve -> worker woken -> live deploy (zero tokens leaked)', async () => {
    const appDir = makeStaticApp('worker-static-app', '<h1>Built by container worker</h1>');
    const workerCaller = registerWorker('w-pub-1', 'app-publisher', appDir, false);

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

    // 1. Plan
    const plan = (await callVerb(
      'publish_plan',
      { app_id: 'worker-static-app', folder: appDir, title: 'Worker Static App', project_id: 'proj-alpha', site_id: 'worker-new-site' },
      workerCaller,
      'mcp',
    )) as any;
    assert.equal(plan.ok, true);
    assert.equal(plan.file_count, 2);

    // 2. Preview detects missing site first
    await assert.rejects(
      () => callVerb('publish_preview', { app_id: 'worker-static-app', plan_id: plan.plan_id, channel_id: 'wk-prev' }, workerCaller, 'mcp'),
      /site worker-new-site doesn't exist in project proj-alpha; create it\?/,
    );

    // 3. Preview with create_site: true creates the Hosting site and deploys preview
    const prev = (await callVerb(
      'publish_preview',
      { app_id: 'worker-static-app', plan_id: plan.plan_id, channel_id: 'wk-prev', create_site: true },
      workerCaller,
      'mcp',
    )) as any;
    assert.equal(prev.ok, true);
    assert.match(prev.preview_url, /^https:\/\/worker-new-site--wk-prev-.*\.web\.app$/);

    // 4. Deploy opens the SAME owner approval card (app, project, site, preview, files) and pauses the worker
    const asked = (await callVerb(
      'publish_deploy',
      { app_id: 'worker-static-app', plan_id: plan.plan_id },
      workerCaller,
      'mcp',
    )) as any;
    assert.equal(asked.ok, true);
    assert.equal(asked.status, 'pending');
    assert.deepEqual(awaited, ['w-pub-1'], 'worker must enter awaitingAnswer while waiting on owner approval');

    const ap = canvas.getApproval(asked.approval_id);
    assert.match(ap.title, /Worker Static App/);
    assert.match(ap.details, /worker "app-publisher"/);
    assert.match(ap.details, /App:\s+Worker Static App \(worker-static-app\)/);
    assert.match(ap.details, /Project:\s+proj-alpha/);
    assert.match(ap.details, /Site:\s+worker-new-site/);
    assert.match(ap.details, /index\.html/);
    assert.match(ap.details, /app\.js/);
    assert.equal((mock.state.releases.get('worker-new-site:live') ?? []).length, 0, 'nothing deployed before approval');

    // 5. Owner clicks Approve -> server deploys live AND wakes the worker with the live URL
    canvas.decide(asked.approval_id, 'approve', 'Looks great!');
    const deployed = (await callVerb(
      'publish_deploy',
      { app_id: 'worker-static-app', plan_id: plan.plan_id, approval_id: asked.approval_id },
      workerCaller,
      'mcp',
    )) as any;
    assert.equal(deployed.ok, true);
    assert.equal(deployed.status, 'deployed');
    assert.equal(deployed.live_url, 'https://worker-new-site.web.app');
    assert.equal((mock.state.releases.get('worker-new-site:live') ?? []).length, 1);

    assert.equal(woken.length, 1, 'worker must be woken once with deploy result');
    assert.equal(woken[0]!.workerId, 'w-pub-1');
    assert.equal(woken[0]!.from, 'publish');
    assert.match(woken[0]!.text, /approved and live deploy succeeded/i);
    assert.match(woken[0]!.text, /https:\/\/worker-new-site\.web\.app/);

    // 6. Worker can inspect publish_status; NO Firebase token or private key ever appears in any response
    const status = (await callVerb('publish_status', { app_id: 'worker-static-app' }, workerCaller, 'mcp')) as any;
    assert.equal(status.app.liveUrl, 'https://worker-new-site.web.app');
    const allWorkerOutputs = JSON.stringify({ plan, prev, asked, deployed, status, woken });
    assert.ok(!allWorkerOutputs.includes('secret-mock-bearer-token-xyz'), 'Firebase bearer token must NEVER leak to worker');
    assert.ok(!allWorkerOutputs.includes('PRIVATE KEY'), 'Service account private key must NEVER leak to worker');

    // 7. Changes-requested wakes the worker with the owner's comment without deploying
    const askedChanges = (await callVerb('publish_deploy', { app_id: 'worker-static-app', plan_id: plan.plan_id }, workerCaller, 'mcp')) as any;
    canvas.decide(askedChanges.approval_id, 'changes', 'Fix the footer');
    await callVerb('publish_deploy', { app_id: 'worker-static-app', plan_id: plan.plan_id, approval_id: askedChanges.approval_id }, workerCaller, 'mcp');
    assert.equal((mock.state.releases.get('worker-new-site:live') ?? []).length, 1, 'changes-requested must not deploy');
    assert.match(woken[1]!.text, /requested changes/i);
    assert.match(woken[1]!.text, /Fix the footer/);
  });

  test('container worker E2E (local Firebase Hosting emulator): static app -> plan -> preview -> approval -> deploy live without any host machine', { timeout: 60_000 }, async () => {
    const appDir = makeStaticApp('worker-emu-app', '<h1>Container Worker Emulator Live</h1>');
    const workerCaller = registerWorker('w-pub-emu', 'emu-publisher', appDir, false);

    const woken: Array<{ workerId: string; text: string }> = [];
    publish._setWorkerBridge({
      awaitAnswer: () => {},
      messageWorker: (id, text) => {
        woken.push({ workerId: id, text });
      },
    });

    const p1 = await freePort(1);
    const p2 = await freePort(1);

    const plan = (await callVerb(
      'publish_plan',
      { app_id: 'worker-emu-app', folder: appDir, title: 'Worker Emulator App', target: 'emulator' },
      workerCaller,
      'mcp',
    )) as any;
    assert.equal(plan.ok, true);

    const prev = (await callVerb(
      'publish_preview',
      { app_id: 'worker-emu-app', plan_id: plan.plan_id, dry_run: true, emulator_port: p1 },
      workerCaller,
      'mcp',
    )) as any;
    assert.equal(prev.ok, true);
    assert.equal(prev.status, 200);

    const asked = (await callVerb(
      'publish_deploy',
      { app_id: 'worker-emu-app', plan_id: plan.plan_id, target: 'emulator', emulator_port: p2 },
      workerCaller,
      'mcp',
    )) as any;
    assert.equal(asked.status, 'pending');
    const ap = canvas.getApproval(asked.approval_id);
    assert.match(ap.title, /Worker Emulator App/);
    assert.match(ap.details, /worker "emu-publisher"/);
    assert.match(ap.details, /index\.html/);

    canvas.decide(asked.approval_id, 'approve', 'Go live on emulator');
    const deployed = (await callVerb(
      'publish_deploy',
      { app_id: 'worker-emu-app', plan_id: plan.plan_id, approval_id: asked.approval_id },
      workerCaller,
      'mcp',
    )) as any;
    assert.equal(deployed.ok, true, deployed.error);
    assert.equal(deployed.status, 'deployed');
    assert.equal(deployed.deploy_target, 'emulator');
    assert.match(deployed.live_url || '', /^http:\/\/127\.0\.0\.1:/);
    assert.equal(woken.length, 1);
    assert.match(woken[0]!.text, /approved and live deploy succeeded/i);
  });
});
