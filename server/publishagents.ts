import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { zip } from './officemake.ts';
import * as fb from './publishfirebase.ts';

// The server that lets AI agents use a published web app (templates/webapp-agents), put online with the app. It is one
// small Cloud Function; Firebase Hosting hands it a few addresses of the app's own site. Each Hosting version names the
// very version of the server it was made with (a tag on its Cloud Run revision), so preview, live and rollback always
// move the page and its server together. The app gives only agents/verbs.mjs; everything else is Kriya's own copy.

export const TEMPLATE = path.join(import.meta.dirname, '..', 'templates', 'webapp-agents');
export const VERBS = 'agents/verbs.mjs';
/** Its documents are what people allowed. No rule of an app may reach them. */
export const COLLECTION = 'kriya_agents';
const FILES = ['package.json', 'package-lock.json', 'index.mjs', 'server/client.mjs', 'server/grants.mjs', 'server/http.mjs', 'server/mcp.mjs', 'server/oauth.mjs', 'server/person.mjs', 'server/verbs.mjs', 'server/pages/page.css', 'server/pages/page.js'];
/** The addresses of the site that the server answers. */
const PATHS = ['/mcp', '/oauth/**', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/**', '/.well-known/oauth-authorization-server'];
export const PLAN_NEEDED = 'AI agents can use this app only when its Google project is on the pay-as-you-go plan (Blaze)';

/** Kept in the app's record (app.json). Being there at all is the tick. */
export interface AgentsRecord {
  /** The project it was set up in, and where the server runs there. */
  project?: string;
  region?: string;
  /** Hosting versions that carry the server, newest first. */
  live?: string[];
  /** What the check after going live found, in plain words. */
  problem?: string | null;
}
export interface AgentServer {
  service: string;
  region: string;
  tag: string;
}
export interface AgentSource {
  digest: string;
  files: Map<string, Buffer>;
}

export function readRecord(v: unknown): AgentsRecord | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const r = v as AgentsRecord;
  return {
    ...(typeof r.project === 'string' && fb.validProjectId(r.project) ? { project: r.project } : {}),
    ...(typeof r.region === 'string' && REGIONS.has(r.region) ? { region: r.region } : {}),
    ...(Array.isArray(r.live) ? { live: r.live.filter((x) => typeof x === 'string').slice(0, 20) } : {}),
    ...(typeof r.problem === 'string' ? { problem: r.problem.slice(0, 300) } : {}),
  };
}
/** For the places that write a record anew. */
export const keep = (app: { agents?: AgentsRecord } | null | undefined) => (app?.agents ? { agents: app.agents } : {});

// ---------------------------------------------------------------- what goes up

const refuse = (m: string, status = 400) => new fb.PublishFirebaseError(m, status);

/** The code without its comments and texts. Good enough to find a word; it is a help, not a wall. */
const bare = (s: string) => s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, (m) => (m[0] === '/' ? ' ' : "''"));
const NOT_HERE = /(?<![\w$.])(import|require|process|fetch|eval|Function|globalThis|XMLHttpRequest|WebSocket|Buffer|module)\b(?!\s*:)/;

/**
 * verbs.mjs may only say what the app does. This finds mistakes (a verb that calls the internet or reads the server's
 * surroundings), not malice: like the app's own pages, the file runs with what the app may do and nothing of Kriya's.
 */
export function checkVerbs(text: string | null): string {
  if (!text?.trim()) throw refuse(`This app is meant for AI agents too, but ${VERBS} is missing. Write its verbs first.`);
  const m = bare(text).match(NOT_HERE);
  if (m) throw refuse(`${VERBS} uses "${m[1]}". A verb works only with what run() is given: the database as the signed-in person.`);
  if (!/export\s+(const|function)\s+verbs\b/.test(text)) throw refuse(`${VERBS} does not export "verbs".`);
  return text;
}

export function source(verbs: string | null, webPaths: string[]): AgentSource {
  const taken = webPaths.find((p) => /^\/(mcp|oauth)(\/|\.html$|$)|^\/\.well-known\/oauth-/.test(p));
  if (taken) throw refuse(`The app has a file at ${taken}. That address belongs to the server for AI agents; rename the file.`);
  const files = new Map<string, Buffer>(FILES.map((f) => [f, fs.readFileSync(path.join(TEMPLATE, f))]));
  files.set('verbs.mjs', Buffer.from(checkVerbs(verbs)));
  const h = crypto.createHash('sha256');
  for (const [f, b] of files) h.update(`${f}:${crypto.createHash('sha256').update(b).digest('hex')}\n`);
  return { digest: h.digest('hex'), files };
}

/**
 * The template in a new app's folder, so that its builder has something to write into. What is there of verbs.mjs stays.
 * `write` is publish.ts writeInFolder: it follows no link.
 */
export function place(folder: string, write: (folder: string, name: string, data: Buffer) => unknown) {
  for (const f of [...FILES, 'README.md', 'check.mjs', 'verbs.mjs']) {
    const to = path.join(folder, 'agents', f);
    if (f === 'verbs.mjs' && fs.existsSync(to)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    write(path.dirname(to), path.basename(to), fs.readFileSync(path.join(TEMPLATE, f)));
  }
}
/** Kriya's own look at a finished app: null, or what is wrong with its verbs. The file is read and parsed, not run. */
export async function problemIn(folder: string, verbs: string | null): Promise<string | null> {
  try {
    if (verbs === fs.readFileSync(path.join(TEMPLATE, 'verbs.mjs'), 'utf8')) throw refuse(`${VERBS} is still the example. Write the verbs of this app.`);
    source(verbs, ['mcp', 'mcp.html', 'oauth'].filter((n) => fs.existsSync(path.join(folder, n))).map((n) => `/${n}`));
  } catch (e) {
    return (e as Error).message;
  }
  return new Promise((ok) => {
    const c = execFile(process.execPath, ['--check', '--input-type=module', '-'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 20_000 }, (e, _out, err) => ok(e ? `${VERBS} can't be read: ${err.match(/^\w*Error: .*/m)?.[0] ?? 'a mistake in it'}` : null));
    c.stdin!.on('error', () => {});
    c.stdin!.end(verbs);
  });
}

/** What Hosting is told: the server's addresses, each with the version of the server it belongs to. */
export function hostingConfig(s: AgentServer | null | undefined): Record<string, unknown> | undefined {
  if (!s) return undefined;
  return {
    headers: [...fb.HOSTING_HEADERS, { glob: '/oauth/**', headers: { 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' } }],
    rewrites: PATHS.map((glob) => ({ glob, run: { serviceId: s.service, region: s.region, tag: s.tag } })),
  };
}

// ---------------------------------------------------------------- where

// Where Hosting can hand on to Cloud Run (firebase.google.com/docs/hosting/cloud-run, 18 Dec 2026).
const REGIONS = new Set('asia-east1 asia-east2 asia-northeast1 asia-northeast2 asia-northeast3 asia-south1 asia-south2 asia-southeast1 asia-southeast2 australia-southeast1 australia-southeast2 europe-central2 europe-north1 europe-southwest1 europe-west1 europe-west12 europe-west2 europe-west3 europe-west4 europe-west6 europe-west8 europe-west9 me-central1 me-central2 me-west1 northamerica-northeast1 northamerica-northeast2 southamerica-east1 southamerica-west1 us-central1 us-east1 us-east4 us-east5 us-south1 us-west1 us-west2 us-west3 us-west4'.split(' '));
/** Next to the app's data. */
export function regionFor(firestore: string): string {
  if (REGIONS.has(firestore)) return firestore;
  if (/^eur|^europe-/.test(firestore)) return 'europe-west1';
  if (/^asia-/.test(firestore)) return 'asia-southeast1';
  return 'us-central1';
}
/** Short: Cloud Run allows 46 letters for a service and its tag together. */
export const serviceFor = (siteId: string) => `agents-${siteId.slice(0, 16).replace(/-+$/, '')}-${crypto.createHash('sha256').update(siteId).digest('hex').slice(0, 6)}`;
const account = (projectId: string, who: 'agents' | 'build') => `kriya-${who}@${projectId}.iam.gserviceaccount.com`;

interface Call {
  token: string;
  projectId: string;
  bases?: Partial<fb.ApiBases>;
  pollIntervalMs?: number;
}
const base = (c: Call) => ({ ...fb.DEFAULT_API_BASES, ...(c.bases ?? {}) });
const quota = (c: Call) => ({ 'x-goog-user-project': c.projectId });
const is = (e: unknown, ...codes: number[]) => e instanceof fb.PublishFirebaseError && codes.includes(e.httpStatus ?? 0);

// ---------------------------------------------------------------- the pay-as-you-go plan

export type Plan = 'on' | 'off' | 'unknown';
export const planLink = (projectId: string) => `https://console.firebase.google.com/project/${projectId}/usage/details`;
/** Only looks. Kriya never turns billing on. 'unknown': Google doesn't say (its Billing API is still off there). */
export async function billing(c: Call): Promise<Plan> {
  try {
    const r = await fb.apiReq(`${base(c).billing}/v1/projects/${encodeURIComponent(c.projectId)}/billingInfo`, c.token, { headers: quota(c) });
    return r.billingEnabled === true ? 'on' : 'off';
  } catch (e) {
    if (is(e, 403, 404)) return 'unknown';
    throw e;
  }
}
export const planOff = (projectId: string) =>
  `${PLAN_NEEDED}. "${projectId}" is not. Nothing was changed. Switch the plan yourself at ${planLink(projectId)} and set a budget alert there (for example $5 a month); then try again. Or take the tick off: the app itself needs no paid plan.`;
export async function needPlan(c: Call) {
  const p = await billing(c);
  if (p === 'off') throw new fb.PublishFirebaseError(planOff(c.projectId), 402);
  if (p === 'unknown')
    throw new fb.PublishFirebaseError(`Kriya could not see whether "${c.projectId}" is on the pay-as-you-go plan (Blaze), so nothing was changed. Set the server up first: publish_provision with enable_agents: true.`, 402);
}

// ---------------------------------------------------------------- once for each project

const APIS = ['cloudfunctions', 'run', 'cloudbuild', 'artifactregistry', 'iam', 'iamcredentials', 'storage'];
/** For the approval card. */
export const setUpLines = (projectId: string, region: string, plan: Plan) => [
  `  · A small server for AI agents in ${region}: turns on Cloud Functions, Cloud Run, Cloud Build and what they need`,
  `  · Two accounts for it: ${account(projectId, 'agents')} (reads and writes Firestore, sees who has an account, signs in as a person who agreed) and ${account(projectId, 'build')} (builds it)`,
  ...(plan === 'unknown' ? ['  · First it turns on the Cloud Billing API, only to see the plan. If the project is not on pay-as-you-go, it stops there'] : []),
];
export const COST = 'The server for AI agents needs the pay-as-you-go plan (Blaze). Google gives 2 million calls a month free; more, and storing the built server, costs money. At most 3 run at once. Set a budget alert: Kriya never changes your billing.';

/**
 * How each API is asked for a policy with its conditions: version 3. Without it Google leaves the conditions out, and
 * what is written back is refused or loses them (docs.cloud.google.com/iam/docs/reference/rest/v1/Policy, 30 Dec 2026).
 */
const PROJECT = { query: '', body: { options: { requestedPolicyVersion: 3 } } };
const ACCOUNT = { query: '?options.requestedPolicyVersion=3' }; // its body must be empty

/** Roles for one account, added to what is there. Google's own way against two at once: the etag. */
async function allow(c: Call, url: string, get: { query: string; body?: unknown }, member: string, roles: string[]) {
  for (let i = 0; ; i++) {
    const policy = await fb.apiReq(`${url}:getIamPolicy${get.query}`, c.token, { method: 'POST', body: get.body });
    const bindings: any[] = policy.bindings ?? [];
    const missing = roles.filter((role) => !bindings.some((b) => b.role === role && !b.condition && b.members?.includes(member)));
    if (!missing.length) return;
    for (const role of missing) {
      const b = bindings.find((x) => x.role === role && !x.condition);
      if (b) b.members = [...(b.members ?? []), member];
      else bindings.push({ role, members: [member] });
    }
    try {
      return void (await fb.apiReq(`${url}:setIamPolicy`, c.token, { method: 'POST', body: { policy: { ...policy, version: 3, bindings } } }));
    } catch (e) {
      // 409: somebody else changed it. 400: a new account is not known everywhere for some seconds.
      if (i >= 5 || !is(e, 400, 409)) throw e;
      await new Promise((r) => setTimeout(r, c.pollIntervalMs ?? 3000));
    }
  }
}

export async function setUp(c: Call & { firestoreLocation: string }): Promise<{ region: string }> {
  const b = base(c);
  const enable = (s: string) => fb.enableGoogleApi({ token: c.token, projectId: c.projectId, service: `${s}.googleapis.com`, bases: c.bases, pollIntervalMs: c.pollIntervalMs });
  if ((await billing(c)) === 'unknown') await enable('cloudbilling');
  const plan = await billing(c);
  if (plan !== 'on') throw new fb.PublishFirebaseError(plan === 'off' ? planOff(c.projectId) : `Google does not say whether "${c.projectId}" is on the pay-as-you-go plan (Blaze). The account Kriya uses may not see billing: sign in with Google as the project's owner.`, 402);
  for (const s of APIS) await enable(s);
  for (const who of ['agents', 'build'] as const)
    await fb
      .apiReq(`${b.iam}/v1/projects/${c.projectId}/serviceAccounts`, c.token, { method: 'POST', body: { accountId: `kriya-${who}`, serviceAccount: { displayName: who === 'agents' ? 'AI agents (Kriya)' : 'Builds the server for AI agents (Kriya)' } } })
      .catch((e) => {
        if (!is(e, 409)) throw e;
      });
  const project = `${b.cloudresourcemanager}/v1/projects/${c.projectId}`;
  const agents = account(c.projectId, 'agents');
  await allow(c, project, PROJECT, `serviceAccount:${agents}`, ['roles/datastore.user', 'roles/firebaseauth.viewer']);
  await allow(c, project, PROJECT, `serviceAccount:${account(c.projectId, 'build')}`, ['roles/cloudbuild.builds.builder']);
  await allow(c, `${b.iam}/v1/projects/${c.projectId}/serviceAccounts/${agents}`, ACCOUNT, `serviceAccount:${agents}`, ['roles/iam.serviceAccountTokenCreator']);
  return { region: regionFor(c.firestoreLocation) };
}

// ---------------------------------------------------------------- the server itself

/**
 * Builds this version of the server, unless it is there already, and gives it a tag. What is live now is not touched:
 * its Hosting version names another tag. Called again after a break, it goes on where it was.
 */
export async function putOnline(c: Call & { siteId: string; title: string; config: fb.FirebaseWebConfig; region: string; source: AgentSource }): Promise<AgentServer> {
  const b = base(c);
  const service = serviceFor(c.siteId);
  const at = `projects/${c.projectId}/locations/${c.region}`;
  const env = {
    PUBLIC_ORIGIN: `https://${c.siteId}.web.app`,
    SITE_ID: c.siteId,
    APP_NAME: c.title,
    FIREBASE_WEB_CONFIG: JSON.stringify({ apiKey: c.config.apiKey, authDomain: c.config.authDomain, projectId: c.projectId, appId: c.config.appId }),
  };
  const digest = crypto.createHash('sha256').update(c.source.digest + JSON.stringify(env)).digest('hex');
  const fn = `${b.functions}/v2/${at}/functions/${service}`;
  const look = () => fb.apiReq(fn, c.token).catch((e) => (is(e, 404) ? null : Promise.reject(e)));
  const until = Date.now() + 12 * 60_000;
  let now = await look();
  while (now?.state === 'DEPLOYING' && Date.now() < until) {
    await new Promise((r) => setTimeout(r, c.pollIntervalMs ?? 5000));
    now = await look();
  }
  if (now?.state !== 'ACTIVE' || now.serviceConfig?.environmentVariables?.KRIYA_VERSION !== digest) {
    const up = await fb.apiReq(`${b.functions}/v2/${at}/functions:generateUploadUrl`, c.token, { method: 'POST', body: {} });
    const put = await fetch(String(up.uploadUrl), { method: 'PUT', headers: { 'content-type': 'application/zip' }, body: new Uint8Array(zip(c.source.files)), signal: AbortSignal.timeout(60_000) });
    if (!put.ok) throw refuse(`Google did not take the server's files (${put.status}).`, 502);
    const body = {
      description: `Lets AI agents use ${c.siteId}.web.app (made by Kriya)`,
      buildConfig: { runtime: 'nodejs24', entryPoint: 'app', source: { storageSource: up.storageSource }, serviceAccount: `projects/${c.projectId}/serviceAccounts/${account(c.projectId, 'build')}` },
      serviceConfig: {
        serviceAccountEmail: account(c.projectId, 'agents'),
        availableMemory: '512Mi',
        availableCpu: '1',
        timeoutSeconds: 60,
        minInstanceCount: 0,
        maxInstanceCount: 3,
        maxInstanceRequestConcurrency: 40,
        ingressSettings: 'ALLOW_ALL',
        allTrafficOnLatestRevision: true,
        environmentVariables: { ...env, KRIYA_VERSION: digest },
      },
    };
    const op = now
      ? await fb.apiReq(`${fn}?updateMask=description,buildConfig,serviceConfig`, c.token, { method: 'PATCH', body })
      : await fb.apiReq(`${b.functions}/v2/${at}/functions?functionId=${service}`, c.token, { method: 'POST', body });
    await fb.pollOperation({ baseUrl: b.functions, version: 'v2', op, token: c.token, projectId: c.projectId, context: 'building the server for AI agents', pollIntervalMs: c.pollIntervalMs, maxWaitMs: 10 * 60_000 });
  }

  const run = `${b.run}/v2/${at}/services/${service}`;
  for (let i = 0; ; i++) {
    const s = await fb.apiReq(run, c.token);
    const revision = String(s.latestReadyRevision ?? '').split('/').pop()!;
    if (!revision) throw refuse('The server for AI agents was built, but it does not start. Its log is in the Google Cloud console.', 502);
    const traffic: any[] = s.traffic?.length ? s.traffic : [{ type: 'TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST', percent: 100 }];
    const had = traffic.find((t) => t.revision === revision && t.tag);
    if (had && s.invokerIamDisabled === true) return { service, region: c.region, tag: String(had.tag) };
    const tag = had ? String(had.tag) : `k-${crypto.randomBytes(5).toString('hex')}`;
    // Google allows 1000 tags. The 200 newest are far more than the versions one can go back to here.
    const tags = [...traffic.filter((t) => t.tag), ...(had ? [] : [{ type: 'TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION', revision, tag }])].slice(-200);
    try {
      // Open to the internet: the server itself asks for a token. (Google's own check knows only Google accounts.)
      const op = await fb.apiReq(`${run}?updateMask=traffic,invokerIamDisabled`, c.token, { method: 'PATCH', body: { traffic: [...traffic.filter((t) => !t.tag), ...tags], invokerIamDisabled: true, etag: s.etag } });
      await fb.pollOperation({ baseUrl: b.run, version: 'v2', op, token: c.token, projectId: c.projectId, context: 'opening the server for AI agents', pollIntervalMs: c.pollIntervalMs });
      return { service, region: c.region, tag };
    } catch (e) {
      if (i >= 3 || !is(e, 409, 412)) throw e;
    }
  }
}

/** After going live: does the address answer as an agent expects? null: yes. */
async function look(liveUrl: string, tries = 4, wait = 3000): Promise<string | null> {
  const url = `${liveUrl.replace(/\/+$/, '')}/mcp`;
  let why = '';
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, wait));
    try {
      const o = { redirect: 'error' as const, signal: AbortSignal.timeout(20_000) };
      const d: any = await (await fetch(new URL('/.well-known/oauth-protected-resource/mcp', url), o)).json();
      const r = await fetch(url, { ...o, method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      await r.body?.cancel();
      if (d?.resource === url && r.status === 401 && r.headers.get('www-authenticate')) return null;
      why = d?.resource === url ? `it answered ${r.status} without a sign-in` : 'it names another address';
    } catch {
      why = 'it does not answer';
    }
  }
  return `The app is live, but the address for AI agents is not right yet: ${why}. Look again in a few minutes.`;
}
/** Tests put a stand-in here. */
export const after = { look };
export const wentLive = (had: AgentsRecord, version: string, problem: string | null): AgentsRecord => ({ ...had, live: [version, ...(had.live ?? []).filter((v) => v !== version)].slice(0, 20), problem });
