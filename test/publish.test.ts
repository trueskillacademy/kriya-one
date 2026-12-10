import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { AppWizardAnswers, StackId, WizardQuestionKey } from '../server/publishrules.ts';
import { freePort, tmpDir } from './harness.ts';

// PUB1 "Put it online" (per-app rework): test-first suite covering
//   1. Merged built-in skills: `canvas-app` (single wizard flow replacing "tool or page") & `put-it-online` (Accounts + per-app verbs)
//   2. 5-question New App Wizard mapping (founder's calorie counter → browser-only on Firebase Hosting + Kriya tool option; T1/T2 ready; T4/T5 coming)
//   3. Firestore security rules checker (blocks open read/write, test-mode expiry traps, allows safe Google sign-in rules)
//   4. Headless Firebase CLI link+code login & AES-256-GCM sealed Service Account JWT auth (Accounts view only, tokens never leaked)
//   5. Safe folder scanning (workspace bounds, secret-file refusal, symlinks, app.json excluded from hosted upload)
//   6. Per-app records (app.json) & mocked Firebase Hosting v1beta1 + Firebase Rules v1 deploy lifecycle using app_id
//   7. Founder's calorie-counter E2E on the real local Firebase Hosting EMULATOR + second app as Kriya tool (no publish panel)

const ROOT = tmpDir('upa-pub1-');
const HOME = path.join(ROOT, 'home');
const REPO = path.resolve(import.meta.dirname, '..');
fs.mkdirSync(HOME, { recursive: true });
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';

const skills = await import('../server/skills.ts');
const { store } = await import('../server/store.ts');
const canvas = await import('../server/canvas.ts');
const tools = await import('../server/tools.ts');
const rules = await import('../server/publishrules.ts');
const fb = await import('../server/publishfirebase.ts');
const publish = await import('../server/publish.ts');
const { callVerb } = await import('../server/verbs.ts');

store.load();

// ---- Mock Google OAuth2 + Firebase Hosting v1beta1 + Firebase Rules v1 server ----
interface MockState {
  oauthRequests: number;
  channels: Map<string, { name: string; url: string; expireTime: string }>;
  versions: Map<string, { name: string; status: string; files: Record<string, string>; uploaded: Set<string>; config?: unknown }>;
  releases: Map<string, Array<{ name: string; version: { name: string; status: string; fileCount?: string }; type: string; message?: string; releaseTime: string }>>;
  rulesets: Array<{ name: string; content: string }>;
  rulesRelease: { name: string; rulesetName: string } | null;
}

function createMockFirebaseServer() {
  const m: MockState = {
    oauthRequests: 0,
    channels: new Map(),
    versions: new Map(),
    releases: new Map(),
    rulesets: [],
    rulesRelease: null,
  };
  let verSeq = 0;
  let relSeq = 0;
  let ruleSeq = 0;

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
      m.oauthRequests++;
      return json(res, 200, { access_token: `mock-access-token-${m.oauthRequests}`, expires_in: 3600, token_type: 'Bearer' });
    }
    if (!String(req.headers.authorization || '').startsWith('Bearer ')) {
      return json(res, 401, { error: { code: 401, message: 'missing bearer token' } });
    }
    if (p === '/firebase/v1beta1/projects' && method === 'GET') {
      return json(res, 200, { results: [{ projectId: 'demo-bakery-app', displayName: 'Demo Bakery' }] });
    }
    if (p === '/hosting/v1beta1/projects/demo-bakery-app/sites' && method === 'GET') {
      return json(res, 200, { sites: [{ name: 'projects/demo-bakery-app/sites/demo-bakery-app', defaultUrl: 'https://demo-bakery-app.web.app', type: 'DEFAULT_SITE' }] });
    }

    const chCreate = p.match(/^\/hosting\/v1beta1\/sites\/([^/]+)\/channels$/);
    if (chCreate && method === 'POST') {
      const siteId = chCreate[1]!;
      const channelId = u.searchParams.get('channelId') || 'preview';
      const name = `sites/${siteId}/channels/${channelId}`;
      const ch = { name, url: `https://${siteId}--${channelId}-abc123.web.app`, expireTime: new Date(Date.now() + 7 * 86400_000).toISOString() };
      m.channels.set(name, ch);
      return json(res, 200, ch);
    }

    const verCreate = p.match(/^\/hosting\/v1beta1\/sites\/([^/]+)\/versions$/);
    if (verCreate && method === 'POST') {
      const siteId = verCreate[1]!;
      const body = JSON.parse(raw.toString('utf8') || '{}');
      const vid = `v${++verSeq}000`;
      const name = `sites/${siteId}/versions/${vid}`;
      m.versions.set(name, { name, status: 'CREATED', files: {}, uploaded: new Set(), config: body.config });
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
      const vName = decodeURIComponent(upMatch[1]!);
      const hash = upMatch[2]!;
      const v = m.versions.get(vName);
      if (!v) return json(res, 404, { error: { message: 'version not found' } });
      const actual = crypto.createHash('sha256').update(raw).digest('hex');
      if (actual !== hash) return json(res, 400, { error: { message: `hash mismatch: expected ${hash}, got ${actual}` } });
      v.uploaded.add(hash);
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

    const relMatch = p.match(/^\/hosting\/v1beta1\/sites\/([^/]+)\/channels\/([^/]+)\/releases$/);
    if (relMatch) {
      const siteId = relMatch[1]!;
      const channelId = relMatch[2]!;
      const key = `${siteId}:${channelId}`;
      if (method === 'GET') {
        return json(res, 200, { releases: m.releases.get(key) ?? [] });
      }
      if (method === 'POST') {
        const versionName = u.searchParams.get('versionName') || '';
        const body = JSON.parse(raw.toString('utf8') || '{}');
        // Real Firebase Hosting v1beta1 rule (PUB-PREV1): `type` MUST be unspecified when `versionName` is provided.
        if (versionName && body.type !== undefined) {
          return json(res, 400, { error: { code: 400, message: 'Release type should be unspecified when you provide a version name', status: 'INVALID_ARGUMENT' } });
        }
        const v = m.versions.get(versionName);
        if (!v || v.status !== 'FINALIZED') return json(res, 400, { error: { message: `version ${versionName} not finalized` } });
        const list = m.releases.get(key) ?? [];
        const inferredType = body.type || (list.some((r) => r.version.name === v.name) ? 'ROLLBACK' : 'DEPLOY');
        const rel = {
          name: `sites/${siteId}/channels/${channelId}/releases/r${++relSeq}`,
          version: { name: v.name, status: v.status, fileCount: String(Object.keys(v.files).length) },
          type: inferredType,
          message: body.message || '',
          releaseTime: new Date().toISOString(),
        };
        list.unshift(rel);
        m.releases.set(key, list);
        return json(res, 200, rel);
      }
    }

    const rsCreate = p.match(/^\/rules\/v1\/projects\/([^/]+)\/rulesets$/);
    if (rsCreate && method === 'POST') {
      const body = JSON.parse(raw.toString('utf8') || '{}');
      const content = body?.source?.files?.[0]?.content || '';
      const name = `projects/${rsCreate[1]}/rulesets/rs-${++ruleSeq}`;
      m.rulesets.push({ name, content });
      return json(res, 200, { name });
    }

    const rsRel = p.match(/^\/rules\/v1\/projects\/([^/]+)\/releases\/cloud\.firestore$/);
    if (rsRel && method === 'PATCH') {
      const body = JSON.parse(raw.toString('utf8') || '{}');
      const rel = { name: `projects/${rsRel[1]}/releases/cloud.firestore`, rulesetName: body?.release?.rulesetName || body?.rulesetName };
      m.rulesRelease = rel;
      return json(res, 200, rel);
    }

    return json(res, 404, { error: { message: `unhandled mock ${method} ${p}` } });
  });

  return { server, state: m };
}

function makeTestServiceAccount(tokenUri: string) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    type: 'service_account',
    project_id: 'demo-bakery-app',
    private_key_id: 'test-key-id-1',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    client_email: 'kriya-deploy@demo-bakery-app.iam.gserviceaccount.com',
    client_id: '1234567890',
    token_uri: tokenUri,
  };
}

function makeSampleSite(name: string, extraFiles: Record<string, string> = {}) {
  const dir = path.join(HOME, 'workspaces', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>Sample App</title></head><body><h1>Hello online</h1><script src="app.js"></script></body></html>');
  fs.writeFileSync(path.join(dir, 'app.js'), 'console.log("ready");\n');
  for (const [rel, content] of Object.entries(extraFiles)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

let mock: ReturnType<typeof createMockFirebaseServer>;
let mockPort = 0;
let mockBases: { hosting: string; rules: string; firebase: string; oauth: string };

before(async () => {
  mock = createMockFirebaseServer();
  await new Promise<void>((r) => mock.server.listen(0, '127.0.0.1', () => r()));
  mockPort = (mock.server.address() as { port: number }).port;
  mockBases = {
    hosting: `http://127.0.0.1:${mockPort}/hosting`,
    rules: `http://127.0.0.1:${mockPort}/rules`,
    firebase: `http://127.0.0.1:${mockPort}/firebase`,
    oauth: `http://127.0.0.1:${mockPort}/oauth/token`,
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
});

after(async () => {
  await new Promise<void>((r) => mock.server.close(() => r()));
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('1. Merged built-in skills (canvas-app + put-it-online)', () => {
  test('canvas-app uses the single app_wizard flow on the canvas, and put-it-online uses Accounts + per-app verbs (not Settings → Work)', () => {
    const canvasMd = fs.readFileSync(path.join(REPO, 'templates', 'skills', 'canvas-app', 'SKILL.md'), 'utf8');
    assert.match(canvasMd, /app_wizard/);
    assert.match(canvasMd, /localStorage|IndexedDB/i);
    assert.match(canvasMd, /tool or a page/);
    assert.match(canvasMd, /no server instance cost|serverless/i, 'skill must state Firestore is serverless with no server instance cost');
    assert.match(canvasMd, /Postgres/i, 'skill must include relational SQL → Postgres rule');
    assert.match(canvasMd, /always-on instance/i, 'skill must state honest always-on cost for Cloud SQL / T5');
    assert.match(canvasMd, /PWA/i, 'canvas-app Build path A must cover PWA guidance');
    assert.match(canvasMd, /manifest\.webmanifest/i, 'canvas-app Build path A must guide using manifest.webmanifest');
    assert.match(canvasMd, /service worker/i, 'canvas-app Build path A must guide adding a service worker for offline use');

    const pubMd = fs.readFileSync(path.join(REPO, 'templates', 'skills', 'put-it-online', 'SKILL.md'), 'utf8');
    assert.match(pubMd, /^---\nname: put-it-online\n/);
    assert.match(pubMd, /kriya-source:\s*bundled/);
    assert.match(pubMd, /Settings → Accounts → Firebase \/ Google Cloud/);
    assert.doesNotMatch(pubMd, /Settings → Work → Put it online/, 'must not reference removed Settings → Work → Put it online card');
    assert.match(pubMd, /app_wizard/);
    assert.match(pubMd, /app_id/);
    assert.match(pubMd, /app\.json/);
    assert.match(pubMd, /Spark/i);
    assert.match(pubMd, /Blaze/i);
    assert.match(pubMd, /publish_plan/);
    assert.match(pubMd, /publish_preview/);
    assert.match(pubMd, /publish_deploy/);
    assert.match(pubMd, /rollback/i);
    assert.match(pubMd, /firestore\.rules/i);

    skills._reset();
    const installed = skills.installBundled(() => {});
    assert.ok(installed.includes('canvas-app'));
    assert.ok(installed.includes('put-it-online'));
    assert.equal(skills.checkSkill('canvas-app').ok, true);
    assert.equal(skills.checkSkill('put-it-online').ok, true);
  });
});

describe('2. New-app wizard 5-question stack mapping, costs, and minimal IAM roles', () => {
  test('founder calorie-counter example (only me, browser data, no sign-in, phone) proposes browser-only app on Firebase Hosting with Kriya tool alternative', () => {
    const rec = rules.recommendAppStack({
      audience: 'only-me',
      data: 'browser',
      signIn: 'no',
      offlineKriya: false,
      device: 'phone',
    });
    assert.equal(rec.recommended.id, 'browser-only-hosting');
    assert.equal(rec.recommended.tier, 'T1');
    assert.equal(rec.recommended.publishable, true);
    assert.equal(rec.recommended.status, 'ready');
    assert.match(rec.recommended.summary, /localStorage|IndexedDB/i);
    assert.match(rec.recommended.whereItRuns, /Firebase Hosting/i);
    assert.ok(rec.alternatives.some((s) => s.id === 'kriya-tool'), 'must offer "keep it as a Kriya tool" option');
    assert.ok(rec.iamRoles.includes('roles/firebasehosting.admin'));
    assert.ok(!rec.iamRoles.includes('roles/owner'));
    assert.ok(!rec.iamRoles.includes('roles/editor'));
    assert.ok(!rec.iamRoles.includes('roles/datastore.owner'));
  });

  test('maps personal desktop tool, public static, public + Firestore + Google sign-in, team (T4 coming), and multi-user roles (T5 coming)', () => {
    // Personal on computer while Kriya One is on → Kriya tool (personal, inside Kriya One)
    const personal = rules.recommendAppStack({
      audience: 'only-me',
      data: 'shared',
      signIn: 'no',
      offlineKriya: false,
      device: 'computer',
    });
    assert.equal(personal.recommended.id, 'kriya-tool');
    assert.equal(personal.recommended.publishable, false);
    assert.equal(personal.recommended.status, 'ready');

    // Anyone with a link, no saved data → static web app on Firebase Hosting (T1)
    const staticPub = rules.recommendAppStack({
      audience: 'anyone',
      data: 'none',
      signIn: 'no',
      offlineKriya: true,
      device: 'phone',
    });
    assert.equal(staticPub.recommended.id, 'static-hosting');
    assert.equal(staticPub.recommended.tier, 'T1');
    assert.equal(staticPub.recommended.publishable, true);

    // Anyone with a link, shared/synced data + Google sign-in → web app + Firestore + Google sign-in (T2)
    const t2 = rules.recommendAppStack({
      audience: 'anyone',
      data: 'shared',
      signIn: 'google',
      offlineKriya: true,
      device: 'phone',
    });
    assert.equal(t2.recommended.id, 'web-firestore-auth');
    assert.equal(t2.recommended.tier, 'T2');
    assert.equal(t2.recommended.publishable, true);
    assert.equal(t2.recommended.status, 'ready');
    assert.ok(t2.iamRoles.includes('roles/firebaserules.admin'));
    assert.ok(!t2.iamRoles.includes('roles/datastore.owner'));

    // Private team → T4 coming soon
    const t4 = rules.recommendAppStack({
      audience: 'my-team',
      data: 'shared',
      signIn: 'no',
      offlineKriya: false,
      device: 'computer',
    });
    assert.equal(t4.recommended.id, 'kriya-host-team');
    assert.equal(t4.recommended.tier, 'T4');
    assert.equal(t4.recommended.status, 'coming');
    assert.equal(t4.ready, false);

    // Public multi-user roles → T5 coming soon
    const t5 = rules.recommendAppStack({
      audience: 'anyone',
      data: 'shared',
      signIn: 'roles',
      offlineKriya: true,
      device: 'computer',
    });
    assert.equal(t5.recommended.id, 'cloud-run-sql');
    assert.equal(t5.recommended.tier, 'T5');
    assert.equal(t5.recommended.status, 'coming');
    assert.equal(t5.ready, false);
  });

  test('cost summary names Spark free quotas and warns Blaze is required for Functions/Cloud Run/Cloud SQL', () => {
    assert.match(rules.SPARK_QUOTAS.hosting.storage, /10 GB/i);
    assert.match(rules.SPARK_QUOTAS.hosting.transfer, /360 MB/i);
    assert.match(rules.SPARK_QUOTAS.firestore.reads, /50,000/);
    assert.match(rules.SPARK_QUOTAS.auth.mau, /50,000/);
    assert.match(rules.BLAZE_NOTE, /Blaze/i);
    assert.match(rules.BLAZE_NOTE, /Cloud Functions/i);
    assert.match(rules.BLAZE_NOTE, /Cloud Run/i);
    assert.match(rules.BLAZE_NOTE, /budget/i);
  });

  test('description-first analysis: multi-user flatmates expense list → Firestore + Google sign-in, serverless, no server cost, skips inferred questions', () => {
    const analysis = rules.analyzeAppDescription('a shared expense list for my flatmates');
    assert.equal(analysis.dataLayer, 'firestore');
    assert.equal(analysis.inferred.data, 'shared');
    assert.equal(analysis.inferred.audience, 'anyone');
    assert.equal(analysis.inferred.signIn, 'google');
    assert.equal(analysis.inferred.offlineKriya, true);
    // Only asks what it couldn't infer (e.g. device), NOT audience/data/signIn/offlineKriya!
    assert.ok(!analysis.remainingQuestions.includes('data'), 'data was inferred from description');
    assert.ok(!analysis.remainingQuestions.includes('audience'), 'audience was inferred from description');
    assert.ok(!analysis.remainingQuestions.includes('signIn'), 'signIn was inferred from description');
    assert.match(analysis.dataLayerWhy, /serverless/i);
    assert.match(analysis.dataLayerWhy, /no server instance cost|no server cost/i);

    const rec = rules.recommendAppStack({ ...analysis.inferred, device: 'phone' }, { description: 'a shared expense list for my flatmates' });
    assert.equal(rec.recommended.id, 'web-firestore-auth');
    assert.equal(rec.recommended.tier, 'T2');
    assert.equal(rec.recommended.status, 'ready');
    assert.equal(rec.dataLayer, 'firestore');
    assert.match(rec.reason, /serverless/i);
    assert.match(rec.reason, /no server/i);
    assert.match(rec.cost.freeTier, /Spark/i);
    assert.match(rec.cost.paid, /Blaze/i);

    // Group/per-user starter Firestore rules pass the rules checker
    const groupRules = rules.starterFirestoreRules('group-shared');
    const check = rules.checkFirestoreRules(groupRules);
    assert.equal(check.ok, true, `group rules failed: ${check.errors.map((e) => e.message).join('; ')}`);
    assert.match(groupRules, /request\.auth != null/);
    assert.match(groupRules, /members/);
  });

  test('description-first analysis: relational SQL ("inventory with suppliers, orders, invoices and monthly reports") → Postgres variant (personal T3 vs public T5 coming with honest always-on cost)', () => {
    const desc = 'inventory with suppliers, orders, invoices and monthly reports';
    const analysis = rules.analyzeAppDescription(desc);
    assert.equal(analysis.dataLayer, 'postgres');
    assert.equal(analysis.inferred.data, 'relational');
    assert.match(analysis.dataLayerWhy, /Postgres|relational|SQL/i);
    assert.ok(!analysis.remainingQuestions.includes('data'), 'data layer was inferred');
    assert.ok(analysis.remainingQuestions.includes('audience'), 'must still ask who uses it when not stated');

    // Personal (inside Kriya One) → Kriya tool with its own Postgres (T3)
    const personalPg = rules.recommendAppStack({ ...analysis.inferred, audience: 'only-me', signIn: 'no', offlineKriya: false, device: 'computer' }, { description: desc });
    assert.equal(personalPg.recommended.id, 'kriya-tool-postgres');
    assert.equal(personalPg.recommended.tier, 'T3');
    assert.equal(personalPg.dataLayer, 'postgres');
    assert.match(personalPg.recommended.name, /Postgres/i);
    assert.match(personalPg.cost.freeTier, /\$0|no cloud bill/i);
    assert.ok(personalPg.alternatives.some((s) => s.id === 'kriya-tool' && s.status === 'ready'), 'offers ready-today Kriya tool alternative');

    // Public (online) → Cloud Run + Cloud SQL (Postgres) = T5 coming, with honest cost that always-on instance costs money
    const publicPg = rules.recommendAppStack({ ...analysis.inferred, audience: 'anyone', signIn: 'google', offlineKriya: true, device: 'computer' }, { description: desc });
    assert.equal(publicPg.recommended.id, 'cloud-run-sql');
    assert.equal(publicPg.recommended.tier, 'T5');
    assert.equal(publicPg.recommended.status, 'coming');
    assert.equal(publicPg.dataLayer, 'postgres');
    assert.match(publicPg.cost.paid, /always-on|costs money|Blaze/i);
    assert.ok(publicPg.alternatives.some((s) => s.status === 'ready'), 'offers ready-today alternatives');
  });

  test('description-first analysis: calorie counter infers personal + browser storage + no sign-in and only asks remaining questions', () => {
    const desc = "build me an app to track my calories and see if I'm within today's limit";
    const analysis = rules.analyzeAppDescription(desc);
    assert.equal(analysis.dataLayer, 'browser');
    assert.equal(analysis.inferred.audience, 'only-me');
    assert.equal(analysis.inferred.data, 'browser');
    assert.equal(analysis.inferred.signIn, 'no');
    assert.ok(analysis.remainingQuestions.includes('device'), 'asks phone vs computer');
    assert.ok(analysis.remainingQuestions.includes('offlineKriya'), 'asks whether it must work when Kriya One is off');
    assert.ok(!analysis.remainingQuestions.includes('data'), 'skips data question since inferred');
  });

  test('table-driven description analysis (19 cases): founder cases, negations, personal scope, browser/PWA/offline, shared hints, explicit-over-loose, and conflicts', async (t) => {
    type Case = {
      name: string;
      description: string;
      dataLayer?: 'browser' | 'firestore' | 'postgres';
      inferred?: Partial<AppWizardAnswers>;
      notInferred?: WizardQuestionKey[];
      mustAsk?: WizardQuestionKey[];
      mustSkip?: WizardQuestionKey[];
      expectConflicts?: WizardQuestionKey[];
      pwa?: boolean;
      offlineCapable?: boolean;
      extraAnswers?: Partial<AppWizardAnswers>;
      expectedStack?: StackId;
      expectPwaNote?: boolean;
    };

    const cases: Case[] = [
      {
        name: '1. Founder case (9 Dec 14:50): personal browser-only PWA to-do with "(no sign-in)"',
        description:
          'A to-do app just for one person, tasks stored in their own browser (no sign-in), installable on the phone home screen as a PWA and working offline.',
        dataLayer: 'browser',
        inferred: { audience: 'only-me', data: 'browser', signIn: 'no', device: 'phone', offlineKriya: true },
        mustSkip: ['audience', 'data', 'signIn', 'device'],
        pwa: true,
        offlineCapable: true,
        expectedStack: 'browser-only-hosting',
        expectPwaNote: true,
      },
      {
        name: '2. Founder case (9 Dec): multi-user to-do with Gmail / Google sign-in',
        description:
          'A to-do application where people sign in through Gmail (Google sign-in) and then add their own to-do tasks.',
        dataLayer: 'firestore',
        inferred: { audience: 'anyone', data: 'shared', signIn: 'google', offlineKriya: true },
        mustAsk: ['device'],
        mustSkip: ['audience', 'data', 'signIn'],
        pwa: false,
        expectedStack: 'web-firestore-auth',
        expectPwaNote: false,
      },
      {
        name: '3. Earlier founder case: daily calorie counter',
        description: "build me an app to track my calories and see if I'm within today's limit",
        dataLayer: 'browser',
        inferred: { audience: 'only-me', data: 'browser', signIn: 'no' },
        mustAsk: ['device', 'offlineKriya'],
        mustSkip: ['audience', 'data', 'signIn'],
        extraAnswers: { device: 'phone' },
        expectedStack: 'browser-only-hosting',
        expectPwaNote: false,
      },
      {
        name: '4. Earlier founder case: flatmates shared expense list',
        description: 'a shared expense list for my flatmates',
        dataLayer: 'firestore',
        inferred: { audience: 'anyone', data: 'shared', signIn: 'google', offlineKriya: true },
        mustAsk: ['device'],
        mustSkip: ['audience', 'data', 'signIn'],
        expectedStack: 'web-firestore-auth',
      },
      {
        name: '5. Earlier founder case: relational inventory with suppliers, orders, invoices and monthly reports',
        description: 'inventory with suppliers, orders, invoices and monthly reports',
        dataLayer: 'postgres',
        inferred: { data: 'relational' },
        mustAsk: ['audience', 'device'],
        mustSkip: ['data'],
        extraAnswers: { audience: 'only-me', offlineKriya: false, device: 'computer' },
        expectedStack: 'kriya-tool-postgres',
      },
      {
        name: '6. Negation: "without login" + "just for me" + "local storage" on phone',
        description: 'A habit tracker just for me saved in local storage without login on my phone',
        dataLayer: 'browser',
        inferred: { audience: 'only-me', data: 'browser', signIn: 'no', device: 'phone' },
        mustSkip: ['audience', 'data', 'signIn', 'device'],
        expectedStack: 'browser-only-hosting',
      },
      {
        name: '7. Negation: "no account" + "on the device" + "personal"',
        description: 'Personal journal stored on the device with no account needed',
        dataLayer: 'browser',
        inferred: { audience: 'only-me', data: 'browser', signIn: 'no' },
        mustAsk: ['device', 'offlineKriya'],
        mustSkip: ['audience', 'data', 'signIn'],
        extraAnswers: { device: 'computer', offlineKriya: false },
        expectedStack: 'kriya-tool',
      },
      {
        name: '8. Negation: "doesn\'t need to log in" + "my own" + "in the browser"',
        description: "My own daily scratchpad in the browser that doesn't need to log in",
        dataLayer: 'browser',
        inferred: { audience: 'only-me', data: 'browser', signIn: 'no' },
        mustAsk: ['device', 'offlineKriya'],
        mustSkip: ['audience', 'data', 'signIn'],
        extraAnswers: { device: 'phone' },
        expectedStack: 'browser-only-hosting',
      },
      {
        name: '9. Negated sharing: "not shared with anyone" + "for one person"',
        description: 'A private budget sheet for one person, not shared with anyone, kept on the device',
        dataLayer: 'browser',
        inferred: { audience: 'only-me', data: 'browser', signIn: 'no' },
        mustSkip: ['audience', 'data', 'signIn'],
      },
      {
        name: '10. PWA + offline without naming "phone": install on home screen',
        description: 'A personal flashcards app in the browser, install on home screen as a PWA and works offline',
        dataLayer: 'browser',
        inferred: { audience: 'only-me', data: 'browser', signIn: 'no', offlineKriya: true },
        mustSkip: ['audience', 'data', 'signIn', 'offlineKriya'],
        pwa: true,
        offlineCapable: true,
        expectedStack: 'browser-only-hosting',
        expectPwaNote: true,
      },
      {
        name: '11. Shared hint: "my team"',
        description: 'A bug tracker for my team with shared statuses',
        dataLayer: 'firestore',
        inferred: { audience: 'my-team', data: 'shared', signIn: 'google' },
        mustSkip: ['audience', 'data', 'signIn'],
        expectedStack: 'kriya-host-team',
      },
      {
        name: '12. Shared hint: "share with" + "everyone" + "sign in with Google"',
        description: 'A reading list to share with everyone where people sign in with Google',
        dataLayer: 'firestore',
        inferred: { audience: 'anyone', data: 'shared', signIn: 'google', offlineKriya: true },
        mustSkip: ['audience', 'data', 'signIn'],
        expectedStack: 'web-firestore-auth',
      },
      {
        name: '13. Public browser-only: "everyone" + "stored in the browser" + "no sign-in"',
        description: 'A public Pomodoro timer everyone can open, settings stored in the browser with no sign-in',
        dataLayer: 'browser',
        inferred: { audience: 'anyone', data: 'browser', signIn: 'no', offlineKriya: true },
        mustSkip: ['audience', 'data', 'signIn'],
        expectedStack: 'browser-only-hosting',
      },
      {
        name: '14. Explicit over loose: loose personal ("track my calories") + explicit shared ("share with my friends")',
        description: 'Track my calories and share with my friends on a shared leaderboard',
        dataLayer: 'firestore',
        inferred: { audience: 'anyone', data: 'shared', signIn: 'google', offlineKriya: true },
        mustSkip: ['audience', 'data', 'signIn'],
        expectedStack: 'web-firestore-auth',
      },
      {
        name: '15. Static / no data: tip calculator for everyone with no saved data and no sign-in',
        description: 'A tip calculator landing page for everyone with no saved data and no sign-in',
        dataLayer: 'browser',
        inferred: { audience: 'anyone', data: 'none', signIn: 'no', offlineKriya: true },
        mustSkip: ['audience', 'data', 'signIn'],
        expectedStack: 'static-hosting',
      },
      {
        name: '16. Conflict (signIn): "no sign-in" vs "sign in with Google"',
        description: 'A to-do app with no sign-in where users sign in with Google',
        notInferred: ['signIn'],
        mustAsk: ['signIn'],
        expectConflicts: ['signIn'],
      },
      {
        name: '17. Conflict (audience): "just for me" vs "shared with everyone"',
        description: 'A notes app just for me that is shared with everyone',
        notInferred: ['audience'],
        mustAsk: ['audience'],
        expectConflicts: ['audience'],
      },
      {
        name: '18. Conflict (data): "local storage" vs "shared list synced across flatmates"',
        description: 'A shared expense list synced across my flatmates, stored in local storage',
        notInferred: ['data'],
        mustAsk: ['data'],
        expectConflicts: ['data'],
      },
      {
        name: '19. Conflict (signIn): shared flatmates cloud list vs explicit "no sign-in"',
        description: 'A shared shopping list for my flatmates with no sign-in',
        dataLayer: 'firestore',
        inferred: { audience: 'anyone', data: 'shared' },
        notInferred: ['signIn'],
        mustAsk: ['signIn'],
        expectConflicts: ['signIn'],
      },
    ];

    for (const c of cases) {
      await t.test(c.name, () => {
        const a = rules.analyzeAppDescription(c.description);
        if (c.dataLayer !== undefined) assert.equal(a.dataLayer, c.dataLayer, `${c.name}: dataLayer`);
        if (c.inferred) {
          for (const [k, v] of Object.entries(c.inferred)) {
            assert.equal((a.inferred as any)[k], v, `${c.name}: inferred.${k}`);
          }
        }
        for (const k of c.notInferred ?? []) {
          assert.equal(a.inferred[k], undefined, `${c.name}: inferred.${k} must be undefined (ask instead of guessing)`);
        }
        for (const k of c.mustAsk ?? []) {
          assert.ok(a.remainingQuestions.includes(k), `${c.name}: remainingQuestions must include ${k}`);
        }
        for (const k of c.mustSkip ?? []) {
          assert.ok(!a.remainingQuestions.includes(k), `${c.name}: remainingQuestions must exclude ${k}`);
        }
        for (const k of c.expectConflicts ?? []) {
          assert.ok(a.conflicts?.[k], `${c.name}: conflicts.${k} should explain why it asks`);
        }
        if (c.pwa !== undefined) assert.equal(a.pwa, c.pwa, `${c.name}: pwa`);
        if (c.offlineCapable !== undefined) assert.equal(a.offlineCapable, c.offlineCapable, `${c.name}: offlineCapable`);
        if (c.expectedStack) {
          const prop = rules.recommendAppStack({ ...a.inferred, ...(c.extraAnswers ?? {}) }, { description: c.description });
          assert.equal(prop.recommended.id, c.expectedStack, `${c.name}: recommended stack`);
          if (c.expectPwaNote === true) {
            assert.match(prop.pwaNote || '', /installable \(PWA\) \+ works offline/i, `${c.name}: pwaNote must surface installable (PWA) + works offline`);
            assert.match(prop.reason, /installable \(PWA\) \+ works offline/i, `${c.name}: proposal reason must surface installable (PWA) + works offline`);
          } else if (c.expectPwaNote === false) {
            assert.equal(prop.pwaNote, undefined, `${c.name}: pwaNote must be omitted when not mentioned`);
          }
        }
      });
    }
  });

  test('app_wizard surfaces "Installable (PWA) + works offline" in proposal & canvas HTML for founder PWA to-do description', async () => {
    const desc =
      'A to-do app just for one person, tasks stored in their own browser (no sign-in), installable on the phone home screen as a PWA and working offline.';
    const wiz = publish.openAppWizard({
      title: 'Personal PWA To-Do',
      app_id: 'personal-pwa-todo',
      description: desc,
    });
    assert.equal(wiz.ok, true);
    assert.equal(wiz.analysis.dataLayer, 'browser');
    assert.equal(wiz.analysis.inferred.audience, 'only-me');
    assert.equal(wiz.analysis.inferred.data, 'browser');
    assert.equal(wiz.analysis.inferred.signIn, 'no');
    assert.equal(wiz.analysis.inferred.device, 'phone');
    assert.equal(wiz.analysis.pwa, true);
    assert.equal(wiz.analysis.offlineCapable, true);
    assert.equal(wiz.proposal.recommended.id, 'browser-only-hosting');
    assert.equal(wiz.proposal.recommended.tier, 'T1');
    assert.match(wiz.proposal.pwaNote || '', /installable \(PWA\) \+ works offline/i);

    const { renderAppWizardHtml } = await import('../server/publishwizard.ts');
    const html = renderAppWizardHtml({
      appId: 'personal-pwa-todo',
      title: 'Personal PWA To-Do',
      description: desc,
      defaults: wiz.analysis.inferred,
      analysis: wiz.analysis,
      providerConnected: false,
    });
    assert.match(html, /Installable \(PWA\) \+ works offline/i);
    assert.match(html, /manifest\.webmanifest/i);
    assert.match(html, /service worker/i);
  });
});

describe('3. Firestore security rules checker', () => {
  test('blocks open read/write, open write, unconditional allow, wildcard open read, and test-mode timestamp traps', () => {
    const openBoth = `rules_version = '2';\nservice cloud.firestore { match /databases/{database}/documents { match /{document=**} { allow read, write: if true; } } }`;
    assert.equal(rules.checkFirestoreRules(openBoth).ok, false);

    const openWrite = `rules_version = '2';\nservice cloud.firestore { match /databases/{database}/documents { match /notes/{id} { allow read: if request.auth != null; allow write: if true; } } }`;
    assert.equal(rules.checkFirestoreRules(openWrite).ok, false);

    const unconditional = `rules_version = '2';\nservice cloud.firestore { match /databases/{database}/documents { match /notes/{id} { allow read, write; } } }`;
    assert.equal(rules.checkFirestoreRules(unconditional).ok, false);

    const testModeTrap = `rules_version = '2';\nservice cloud.firestore { match /databases/{database}/documents { match /{document=**} { allow read, write: if request.time < timestamp.date(2027, 1, 1); } } }`;
    assert.equal(rules.checkFirestoreRules(testModeTrap).ok, false);

    const wildcardRead = `rules_version = '2';\nservice cloud.firestore { match /databases/{database}/documents { match /{document=**} { allow read: if true; } } }`;
    assert.equal(rules.checkFirestoreRules(wildcardRead).ok, false);

    const commentBypass = `rules_version = '2';\nservice cloud.firestore { match /databases/{database}/documents { match /items/{id} { allow write: /* sneaky */ if true; } } }`;
    assert.equal(rules.checkFirestoreRules(commentBypass).ok, false);
  });

  test('accepts starter Google sign-in rules and ignores comments mentioning allow read, write', () => {
    const starter = rules.starterFirestoreRules('personal-docs');
    const res = rules.checkFirestoreRules(starter);
    assert.equal(res.ok, true, `unexpected errors: ${res.errors.map((e) => e.message).join('; ')}`);
    assert.equal(res.errors.length, 0);

    const withComment = `// Never do allow read, write: if true;\n${starter}`;
    assert.equal(rules.checkFirestoreRules(withComment).ok, true);
  });
});

describe('4. Headless provider auth in Settings → Accounts (link+code and sealed service account)', () => {
  test('parses firebase-tools v15 --no-localhost session ID and PKCE URL, runs link+code flow, and never exposes tokens', async () => {
    const sampleOut = `
To sign in to the Firebase CLI:

1. Take note of your session ID:

   74A43

2. Visit the URL below on any device and follow the instructions to get your code:

   https://auth.firebase.tools/login?code_challenge=abc123&session=74a43088-6ff2-4255-acce-e8a738ee206b&attest=xyz

3. Complete the login by running:

   firebase login <authorizationCode>
`;
    const parsed = fb.parseFirebaseLoginOutput(sampleOut);
    assert.equal(parsed.sessionId, '74A43');
    assert.match(parsed.url || '', /^https:\/\/auth\.firebase\.tools\/login\?/);

    const fakeBin = path.join(ROOT, 'fake-firebase.mjs');
    fs.writeFileSync(
      fakeBin,
      `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const cfgDir = path.join(process.env.XDG_CONFIG_HOME, 'configstore');
fs.mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
const cfgFile = path.join(cfgDir, 'firebase-tools.json');
const args = process.argv.slice(2);
if (args[0] === 'login' && args.includes('--no-localhost') && args.length === 2) {
  fs.writeFileSync(cfgFile, JSON.stringify({ tempLoginState: { sessionId: 'ab123-uuid', codeVerifier: 'secret-verifier' } }), { mode: 0o600 });
  console.log('To sign in to the Firebase CLI:\\n\\n1. Take note of your session ID:\\n\\n   AB123\\n\\n2. Visit the URL below on any device and follow the instructions to get your code:\\n\\n   https://auth.firebase.tools/login?code_challenge=test&session=ab123-uuid&attest=sig\\n\\n3. Complete the login by running:\\n\\n   firebase login <authorizationCode>');
  process.exit(0);
}
if (args[0] === 'login' && args.length >= 2) {
  const code = args[args.length - 1];
  if (code !== 'VALID-AUTH-CODE-99') {
    console.error('Error: Invalid authorization code');
    process.exit(1);
  }
  fs.writeFileSync(cfgFile, JSON.stringify({
    user: { email: 'maker@example.test' },
    tokens: { access_token: 'super-secret-oauth-access', refresh_token: 'super-secret-oauth-refresh', expires_at: Date.now() + 3600_000 }
  }), { mode: 0o600 });
  console.log('Success! Logged in as maker@example.test');
  process.exit(0);
}
if (args[0] === '--version') { console.log('15.31.0'); process.exit(0); }
process.exit(1);
`,
      { mode: 0o755 },
    );

    const started = await publish.startAuth({ firebaseBin: fakeBin });
    assert.equal(started.loginFlow?.status, 'waiting-code');
    assert.equal(started.loginFlow?.sessionId, 'AB123');
    assert.match(started.loginFlow?.url || '', /^https:\/\/auth\.firebase\.tools\/login\?/);

    const done = await publish.finishAuth('VALID-AUTH-CODE-99', { firebaseBin: fakeBin });
    assert.equal(done.connected, true);
    assert.equal(done.mode, 'oauth');
    assert.equal(done.account, 'maker@example.test');
    const serialized = JSON.stringify(done);
    assert.ok(!serialized.includes('super-secret-oauth-access'), 'access token must never be exposed');
    assert.ok(!serialized.includes('super-secret-oauth-refresh'), 'refresh token must never be exposed');

    const cleared = publish.disconnectAuth();
    assert.equal(cleared.connected, false);
  });

  test('validates, seals service account at rest (AES-256-GCM), mints JWT token, and never leaks private key', async () => {
    const sa = makeTestServiceAccount(mockBases.oauth);
    const v = await publish.saveServiceAccount(JSON.stringify(sa));
    assert.equal(v.connected, true);
    assert.equal(v.mode, 'service-account');
    assert.equal(v.account, sa.client_email);
    assert.equal(v.defaultProjectId, 'demo-bakery-app');
    assert.ok(!JSON.stringify(v).includes('PRIVATE KEY'), 'private key must never appear in account view');

    const secretsPath = path.join(HOME, '.one', 'publish-secrets.json');
    const rawDisk = fs.readFileSync(secretsPath, 'utf8');
    assert.ok(!rawDisk.includes('BEGIN PRIVATE KEY'), 'private key must be encrypted on disk');
    assert.ok(mock.state.oauthRequests >= 1, 'must verify service account by minting a token');
  });
});

describe('5. Safe folder scanning & app.json exclusion', () => {
  test('refuses protected paths, traversal, missing index.html, secret files, and excludes app.json from hosted files', () => {
    assert.throws(() => publish.scanDeployFolder(path.join(HOME, '.one')), /outside|protected/i);
    assert.throws(() => publish.scanDeployFolder(`${HOME}/workspaces/../.one`), /\.\./);

    const noIndex = path.join(HOME, 'workspaces', 'no-index');
    fs.mkdirSync(noIndex, { recursive: true });
    fs.writeFileSync(path.join(noIndex, 'readme.txt'), 'hi');
    assert.throws(() => publish.scanDeployFolder(noIndex), /index\.html/i);

    const leaky = makeSampleSite('leaky-app', { '.env': 'SECRET=123\n' });
    assert.throws(() => publish.scanDeployFolder(leaky), /\.env|secret/i);

    const withMeta = makeSampleSite('meta-app', { 'app.json': JSON.stringify({ id: 'meta-app', stack: 'static-hosting' }) });
    const scanned = publish.scanDeployFolder(withMeta);
    assert.ok(!scanned.files.some((f) => f.webPath === '/app.json'), 'app.json metadata must NEVER be uploaded publicly to Hosting');
    assert.equal(scanned.fileCount, 2);
  });
});

describe('6. Per-app records (app.json) & mocked Firebase Hosting + Rules deploy lifecycle using app_id', () => {
  const masterCaller = { session: 'master', role: 'master' as const, workerId: null };

  test('T1 per-app deploy: app_id → app.json → plan → preview → approval naming app+project+site+files → deploy → rollback', async () => {
    const appDir = makeSampleSite('bakery-calc');
    publish.acceptAppWizard({
      app_id: 'bakery-calc',
      title: 'Bakery Cost Calculator',
      folder: appDir,
      answers: { audience: 'anyone', data: 'none', signIn: 'no', offlineKriya: true, device: 'computer' },
      project_id: 'demo-bakery-app',
      site_id: 'demo-bakery-app',
    });
    const metaPath = path.join(appDir, 'app.json');
    assert.ok(fs.existsSync(metaPath), 'app.json must be written inside the app folder');

    const plan = await callVerb('publish_plan', { app_id: 'bakery-calc' }, masterCaller, 'mcp') as any;
    assert.equal(plan.ok, true);
    assert.equal(plan.app_id, 'bakery-calc');
    assert.equal(plan.tier, 'T1');
    assert.equal(plan.project_id, 'demo-bakery-app');
    assert.equal(plan.site_id, 'demo-bakery-app');
    assert.equal(plan.file_count, 2);

    // Live deploy before preview MUST be refused!
    await assert.rejects(() => callVerb('publish_deploy', { app_id: 'bakery-calc', plan_id: plan.plan_id }, masterCaller, 'mcp'), /preview/i);

    const prev = await callVerb('publish_preview', { app_id: 'bakery-calc', plan_id: plan.plan_id, channel_id: 'check-1' }, masterCaller, 'mcp') as any;
    assert.equal(prev.ok, true);
    assert.match(prev.preview_url, /^https:\/\/demo-bakery-app--check-1-.*\.web\.app$/);

    const asked = await callVerb('publish_deploy', { app_id: 'bakery-calc', plan_id: plan.plan_id }, masterCaller, 'mcp') as any;
    assert.equal(asked.ok, true);
    assert.equal(asked.status, 'pending');
    const ap = canvas.getApproval(asked.approval_id);
    assert.match(ap.title, /Bakery Cost Calculator/);
    assert.match(ap.details, /bakery-calc/);
    assert.match(ap.details, /demo-bakery-app/);
    assert.match(ap.details, /index\.html/);
    assert.match(ap.details, /app\.js/);
    assert.doesNotMatch(ap.details, /Settings → Work/, 'must point to per-app Publish / Status panel, not Settings → Work');
    assert.equal((mock.state.releases.get('demo-bakery-app:live') ?? []).length, 0);

    canvas.decide(asked.approval_id, 'approve', 'Looks good');
    const deployed = await callVerb('publish_deploy', { app_id: 'bakery-calc', plan_id: plan.plan_id, approval_id: asked.approval_id }, masterCaller, 'mcp') as any;
    assert.equal(deployed.ok, true);
    assert.equal(deployed.status, 'deployed');
    assert.equal(deployed.live_url, 'https://demo-bakery-app.web.app');
    const v1Name = deployed.version_name;

    // Verify per-app app.json updated with live URL, version, release history
    const saved = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.equal(saved.id, 'bakery-calc');
    assert.equal(saved.liveUrl, 'https://demo-bakery-app.web.app');
    assert.equal(saved.currentVersion, v1Name);
    assert.equal(saved.releases.length, 1);

    // Second deploy (v2) then rollback via app_id
    fs.writeFileSync(path.join(appDir, 'index.html'), '<!doctype html><html><body><h1>Version 2</h1></body></html>');
    const plan2 = await callVerb('publish_plan', { app_id: 'bakery-calc' }, masterCaller, 'mcp') as any;
    await callVerb('publish_preview', { app_id: 'bakery-calc', plan_id: plan2.plan_id, channel_id: 'check-2' }, masterCaller, 'mcp');
    const asked2 = await callVerb('publish_deploy', { app_id: 'bakery-calc', plan_id: plan2.plan_id }, masterCaller, 'mcp') as any;
    canvas.decide(asked2.approval_id, 'approve', null);
    const deployed2 = await callVerb('publish_deploy', { app_id: 'bakery-calc', plan_id: plan2.plan_id, approval_id: asked2.approval_id }, masterCaller, 'mcp') as any;
    assert.equal(deployed2.ok, true);
    assert.notEqual(deployed2.version_name, v1Name);

    const status = await callVerb('publish_status', { app_id: 'bakery-calc' }, masterCaller, 'mcp') as any;
    assert.equal(status.app.id, 'bakery-calc');
    assert.equal(status.app.liveUrl, 'https://demo-bakery-app.web.app');
    assert.ok(status.app.releases.length >= 2);

    // One-click rollback from per-app panel restores v1 and updates app.json!
    const afterRb = await publish.rollbackApp('bakery-calc');
    assert.equal(afterRb.currentVersion, v1Name);
    const liveRels = mock.state.releases.get('demo-bakery-app:live') ?? [];
    assert.equal(liveRels[0]!.type, 'ROLLBACK');
    assert.equal(liveRels[0]!.version.name, v1Name);
  });

  test('T2 per-app deploy blocks open firestore.rules, allows safe rules, tests rejection/tamper/approval rollback', async () => {
    const unsafeDir = makeSampleSite('t2-unsafe', {
      'firestore.rules': `rules_version = '2';\nservice cloud.firestore { match /databases/{database}/documents { match /{document=**} { allow read, write: if true; } } }`,
    });
    publish.acceptAppWizard({
      app_id: 't2-unsafe',
      title: 'Unsafe Form',
      folder: unsafeDir,
      answers: { audience: 'anyone', data: 'shared', signIn: 'google', offlineKriya: true, device: 'phone' },
      project_id: 'demo-bakery-app',
      site_id: 'demo-bakery-app',
    });
    await assert.rejects(() => callVerb('publish_plan', { app_id: 't2-unsafe' }, masterCaller, 'mcp'), /security rules|open|allow read, write/i);

    const safeDir = makeSampleSite('t2-safe', {
      'firestore.rules': rules.starterFirestoreRules('shared-list'),
    });
    publish.acceptAppWizard({
      app_id: 't2-safe',
      title: 'Team Feedback Form',
      folder: safeDir,
      answers: { audience: 'anyone', data: 'shared', signIn: 'google', offlineKriya: true, device: 'phone' },
      project_id: 'demo-bakery-app',
      site_id: 'demo-bakery-app',
    });
    const plan = await callVerb('publish_plan', { app_id: 't2-safe' }, masterCaller, 'mcp') as any;
    assert.equal(plan.ok, true);
    assert.equal(plan.tier, 'T2');
    assert.equal(plan.rules_check.ok, true);

    await callVerb('publish_preview', { app_id: 't2-safe', plan_id: plan.plan_id, channel_id: 't2-prev' }, masterCaller, 'mcp');
    const beforeCount = (mock.state.releases.get('demo-bakery-app:live') ?? []).length;

    // Rejection leaves live untouched
    const askReject = await callVerb('publish_deploy', { app_id: 't2-safe', plan_id: plan.plan_id }, masterCaller, 'mcp') as any;
    canvas.decide(askReject.approval_id, 'changes', 'Wait, fix copy');
    const rejected = await callVerb('publish_deploy', { app_id: 't2-safe', plan_id: plan.plan_id, approval_id: askReject.approval_id }, masterCaller, 'mcp') as any;
    assert.equal(rejected.ok, false);
    assert.equal(rejected.status, 'changes');
    assert.equal((mock.state.releases.get('demo-bakery-app:live') ?? []).length, beforeCount);

    // Approve real T2 deploy
    const asked = await callVerb('publish_deploy', { app_id: 't2-safe', plan_id: plan.plan_id }, masterCaller, 'mcp') as any;
    canvas.decide(asked.approval_id, 'approve', null);
    const deployed = await callVerb('publish_deploy', { app_id: 't2-safe', plan_id: plan.plan_id, approval_id: asked.approval_id }, masterCaller, 'mcp') as any;
    assert.equal(deployed.ok, true);
    assert.ok(deployed.rules_release?.rulesetName);

    // File modified after approval card opened → live deploy aborts
    const tamperDir = makeSampleSite('tamper-app');
    publish.acceptAppWizard({
      app_id: 'tamper-app',
      title: 'Tamper App',
      folder: tamperDir,
      answers: { audience: 'anyone', data: 'none', signIn: 'no', offlineKriya: true, device: 'computer' },
      project_id: 'demo-bakery-app',
      site_id: 'demo-bakery-app',
    });
    const tPlan = await callVerb('publish_plan', { app_id: 'tamper-app' }, masterCaller, 'mcp') as any;
    await callVerb('publish_preview', { app_id: 'tamper-app', plan_id: tPlan.plan_id, channel_id: 'tamper-prev' }, masterCaller, 'mcp');
    const askTamper = await callVerb('publish_deploy', { app_id: 'tamper-app', plan_id: tPlan.plan_id }, masterCaller, 'mcp') as any;
    fs.writeFileSync(path.join(tamperDir, 'index.html'), '<!doctype html><html><body><h1>Tampered!</h1></body></html>');
    canvas.decide(askTamper.approval_id, 'approve', null);
    const tampered = await callVerb('publish_deploy', { app_id: 'tamper-app', plan_id: tPlan.plan_id, approval_id: askTamper.approval_id }, masterCaller, 'mcp') as any;
    assert.equal(tampered.ok, false);
    assert.match(tampered.error || '', /changed/i);

    // Assistant publish_rollback takes app_id and requires approval first
    const askRb = await callVerb('publish_rollback', { app_id: 'bakery-calc' }, masterCaller, 'mcp') as any;
    assert.equal(askRb.ok, true);
    assert.equal(askRb.status, 'pending');
    canvas.decide(askRb.approval_id, 'approve', null);
    const doneRb = await callVerb('publish_rollback', { app_id: 'bakery-calc', approval_id: askRb.approval_id }, masterCaller, 'mcp') as any;
    assert.equal(doneRb.ok, true);
    assert.equal(doneRb.status, 'rolled-back');
  });

  test('multi-user flatmates shared expense list: description → app_wizard infers Firestore + Google sign-in → group rules verified → deploy with no server cost', async () => {
    const wiz = await callVerb('app_wizard', {
      title: 'Flatmates Shared Expenses',
      app_id: 'flatmate-expenses',
      description: 'a shared expense list for my flatmates',
    }, masterCaller, 'mcp') as any;
    assert.equal(wiz.ok, true);
    assert.equal(wiz.analysis.dataLayer, 'firestore');
    assert.equal(wiz.proposal.recommended.id, 'web-firestore-auth');
    assert.ok(!wiz.analysis.remainingQuestions.includes('data'));
    assert.match(wiz.proposal.reason, /serverless/i);
    assert.match(wiz.proposal.cost.freeTier, /no server/i);

    const dir = makeSampleSite('flatmate-expenses', {
      'firestore.rules': rules.starterFirestoreRules('group-shared'),
    });
    publish.acceptAppWizard({
      app_id: 'flatmate-expenses',
      title: 'Flatmates Shared Expenses',
      folder: dir,
      answers: { ...wiz.analysis.inferred, device: 'phone' },
      chosen_stack: 'web-firestore-auth',
      project_id: 'demo-bakery-app',
      site_id: 'demo-bakery-app',
    });
    const plan = await callVerb('publish_plan', { app_id: 'flatmate-expenses' }, masterCaller, 'mcp') as any;
    assert.equal(plan.ok, true);
    assert.equal(plan.tier, 'T2');
    assert.equal(plan.rules_check.ok, true);
    await callVerb('publish_preview', { app_id: 'flatmate-expenses', plan_id: plan.plan_id, channel_id: 'flatmates' }, masterCaller, 'mcp');
    const ask = await callVerb('publish_deploy', { app_id: 'flatmate-expenses', plan_id: plan.plan_id }, masterCaller, 'mcp') as any;
    canvas.decide(ask.approval_id, 'approve', null);
    const done = await callVerb('publish_deploy', { app_id: 'flatmate-expenses', plan_id: plan.plan_id, approval_id: ask.approval_id }, masterCaller, 'mcp') as any;
    assert.equal(done.ok, true);
    assert.ok(done.rules_release?.rulesetName);
  });
});

describe('7. Founder E2E: Daily Calorie Counter on real Hosting EMULATOR + second app as Kriya tool', () => {
  const masterCaller = { session: 'master', role: 'master' as const, workerId: null };

  test('calorie counter: app_wizard → answers → proposal → accept → build → plan → preview → approval → deploy to Hosting EMULATOR → per-app status; plus second app as Kriya tool', { timeout: 60_000 }, async () => {
    // --- App 1: "build me an app to track my calories and see if I'm within today's limit" ---
    const wiz = await callVerb('app_wizard', {
      title: 'Daily Calorie Counter',
      app_id: 'calorie-counter',
      description: "Track my calories and see if I'm within today's limit",
    }, masterCaller, 'mcp') as any;
    assert.equal(wiz.ok, true);
    assert.equal(wiz.app_id, 'calorie-counter');
    assert.ok(wiz.item_id, 'wizard must open a canvas item');

    // User answers: only me, data in this browser, no sign-in, phone
    const proposal = rules.recommendAppStack({
      audience: 'only-me',
      data: 'browser',
      signIn: 'no',
      offlineKriya: false,
      device: 'phone',
    });
    assert.equal(proposal.recommended.id, 'browser-only-hosting');
    assert.ok(proposal.alternatives.some((a) => a.id === 'kriya-tool'));

    // User accepts the proposal on the canvas (persists app record & app.json)
    const appDir = path.join(HOME, 'workspaces', 'calorie-counter');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(
      path.join(appDir, 'index.html'),
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Daily Calorie Counter</title><link rel="stylesheet" href="style.css"></head><body><main><h1>Daily Calorie Counter</h1><p id="status">0 / 2000 kcal today</p><form id="f"><input id="meal" placeholder="Meal"><input id="kcal" type="number" placeholder="kcal"><button type="submit">Add</button></form><ul id="log"></ul></main><script src="app.js"></script></body></html>`,
    );
    fs.writeFileSync(
      path.join(appDir, 'app.js'),
      `const KEY='calorie-log-v1';const LIMIT=2000;const items=JSON.parse(localStorage.getItem(KEY)||'[]');const total=items.reduce((s,x)=>s+x.kcal,0);document.getElementById('status').textContent=total+' / '+LIMIT+' kcal today ('+(total<=LIMIT?'within limit':'over limit')+')';\n`,
    );
    fs.writeFileSync(path.join(appDir, 'style.css'), `:root{color-scheme:light dark}body{font-family:system-ui;margin:0;padding:16px}\n`);

    const accepted = publish.acceptAppWizard({
      app_id: 'calorie-counter',
      title: 'Daily Calorie Counter',
      folder: appDir,
      answers: { audience: 'only-me', data: 'browser', signIn: 'no', offlineKriya: false, device: 'phone' },
      chosen_stack: 'browser-only-hosting',
      project_id: 'demo-calorie-counter',
      site_id: 'calorie-counter',
    });
    assert.equal(accepted.stack, 'browser-only-hosting');
    assert.equal(accepted.tier, 'T1');
    assert.equal(accepted.publishable, true);
    assert.ok(fs.existsSync(path.join(appDir, 'app.json')));

    // Show sample app on canvas so the app has a canvas item
    const shown = canvas.showPage({ title: 'Daily Calorie Counter', folder: appDir });
    assert.ok(shown.item_id);

    // Plan → Preview (emulator dry-run) → Approval → Deploy to REAL Firebase Hosting EMULATOR
    const emuPort1 = await freePort(1);
    const emuPort2 = await freePort(1);
    const plan = await callVerb('publish_plan', {
      app_id: 'calorie-counter',
      item_id: shown.item_id,
      target: 'emulator',
    }, masterCaller, 'mcp') as any;
    assert.equal(plan.ok, true);
    assert.equal(plan.app_id, 'calorie-counter');
    assert.equal(plan.file_count, 3, 'index.html, app.js, style.css — app.json excluded');

    const prev = await callVerb('publish_preview', {
      app_id: 'calorie-counter',
      plan_id: plan.plan_id,
      dry_run: true,
      emulator_port: emuPort1,
    }, masterCaller, 'mcp') as any;
    assert.equal(prev.ok, true);
    assert.equal(prev.status, 200);
    assert.ok(prev.checks.some((c: any) => c.path === '/index.html' && c.status === 200));

    const ask = await callVerb('publish_deploy', {
      app_id: 'calorie-counter',
      plan_id: plan.plan_id,
      target: 'emulator',
      emulator_port: emuPort2,
    }, masterCaller, 'mcp') as any;
    assert.equal(ask.ok, true);
    assert.equal(ask.status, 'pending');
    const ap = canvas.getApproval(ask.approval_id);
    assert.match(ap.title, /Daily Calorie Counter/);
    assert.match(ap.details, /calorie-counter/);
    assert.match(ap.details, /demo-calorie-counter/);
    assert.match(ap.details, /index\.html/);
    assert.match(ap.details, /app\.js/);

    // Approve → deploys and verifies on real Hosting emulator → updates app.json & per-app status
    canvas.decide(ask.approval_id, 'approve', 'Ship it to the emulator');
    const deployed = await callVerb('publish_deploy', {
      app_id: 'calorie-counter',
      plan_id: plan.plan_id,
      approval_id: ask.approval_id,
    }, masterCaller, 'mcp') as any;
    assert.equal(deployed.ok, true, `emulator deploy failed: ${deployed.error}`);
    assert.equal(deployed.status, 'deployed');
    assert.equal(deployed.deploy_target, 'emulator');
    assert.match(deployed.live_url || '', /^http:\/\/127\.0\.0\.1:/);

    const status = await callVerb('publish_status', { app_id: 'calorie-counter' }, masterCaller, 'mcp') as any;
    assert.equal(status.app.id, 'calorie-counter');
    assert.equal(status.app.publishable, true);
    assert.equal(status.app.deployTarget, 'emulator');
    assert.ok(status.app.lastDeployAt);
    assert.equal(status.app.releases.length, 1);

    const onDisk = JSON.parse(fs.readFileSync(path.join(appDir, 'app.json'), 'utf8'));
    assert.equal(onDisk.deployTarget, 'emulator');
    assert.equal(onDisk.liveUrl, deployed.live_url);
    assert.equal(onDisk.releases.length, 1);

    // Per-app canvas lookup resolves the Calorie Counter item as publishable!
    const canvasApp = publish.appForCanvasItem(canvas.getItem(shown.item_id));
    assert.equal(canvasApp?.id, 'calorie-counter');
    assert.equal(canvasApp?.publishable, true);

    // --- App 2: Second app chosen as "Kriya tool" (personal, inside Kriya One) — NO publish panel! ---
    const toolDir = path.join(HOME, 'tools', 'habit-log');
    fs.mkdirSync(path.join(toolDir, 'app'), { recursive: true });
    fs.writeFileSync(
      path.join(toolDir, 'manifest.json'),
      JSON.stringify({ slug: 'habit-log', name: 'Habit Log', description: 'Personal habit checklist', app: { static: 'app' } }, null, 2),
    );
    fs.writeFileSync(path.join(toolDir, 'app', 'index.html'), '<!doctype html><html><body><h1>Habit Log</h1></body></html>');
    tools.loadTools();

    const acceptedTool = publish.acceptAppWizard({
      app_id: 'habit-log',
      title: 'Habit Log',
      folder: toolDir,
      tool_slug: 'habit-log',
      answers: { audience: 'only-me', data: 'shared', signIn: 'no', offlineKriya: false, device: 'computer' },
      chosen_stack: 'kriya-tool',
    });
    assert.equal(acceptedTool.stack, 'kriya-tool');
    assert.equal(acceptedTool.publishable, false);

    // Tool manifest records the non-publishable choice, and publish_plan refuses it
    const manifest = JSON.parse(fs.readFileSync(path.join(toolDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.publish?.stack, 'kriya-tool');
    assert.equal(manifest.publish?.publishable, false);
    await assert.rejects(() => callVerb('publish_plan', { app_id: 'habit-log' }, masterCaller, 'mcp'), /Kriya tool|not publishable/i);

    const toolItem = canvas.openTool({ tool: 'habit-log', title: 'Habit Log' });
    const canvasToolApp = publish.appForCanvasItem(canvas.getItem(toolItem.item_id));
    assert.equal(canvasToolApp?.publishable, false, 'Kriya tool must NOT have a publish panel');
  });
});
