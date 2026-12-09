import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { checkFirestoreRules } from './publishrules.ts';

// PUB1 "Put it online" — Firebase & Google Cloud provider client.
// Runs ONLY inside the Kriya One server process (`upa`), never as the agent user (`agent`).
// Two supported headless auth methods:
//   1. `firebase login --no-localhost` (firebase-tools v15 two-step PKCE link + code; isolated XDG_CONFIG_HOME in .one/publish/)
//   2. Least-privilege Service Account JSON key (RS256 JWT assertion → Google OAuth2 token endpoint, zero npm deps)
// Hosting deploys use Firebase Hosting REST API v1beta1 (versions, :populateFiles, upload, finalize, channels/releases, rollback).
// T2 security rules deploys use Firebase Rules REST API v1, gated by checkFirestoreRules().
// Local dry-runs use `firebase emulators:start --only hosting` in an isolated temp folder and always shut down cleanly.

export class PublishFirebaseError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface ApiBases {
  hosting: string;
  rules: string;
  firebase: string;
  oauth: string;
}

export const DEFAULT_API_BASES: ApiBases = {
  hosting: 'https://firebasehosting.googleapis.com',
  rules: 'https://firebaserules.googleapis.com',
  firebase: 'https://firebase.googleapis.com',
  oauth: 'https://oauth2.googleapis.com/token',
};

const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/firebase',
  'https://www.googleapis.com/auth/firebase.hosting',
  'https://www.googleapis.com/auth/cloud-platform',
].join(' ');

export interface ServiceAccountJson {
  type: 'service_account';
  project_id: string;
  private_key_id?: string;
  private_key: string;
  client_email: string;
  client_id?: string;
  token_uri: string;
}

export interface ParsedLoginPrompt {
  sessionId: string | null;
  url: string | null;
}

const LOGIN_URL_RE = /https:\/\/(?:auth\.firebase\.tools\/login|accounts\.google\.com\/o\/oauth2\/\S+)\S*/;
const SESSION_ID_RE = /session ID:\s*\n+\s*([A-Z0-9]{4,12})\b/i;
const AUTH_CODE_RE = /^[A-Za-z0-9/_\-.~=+]{6,512}$/;

/** Parse `firebase login --no-localhost` output (v15 two-step PKCE session ID + URL, or wrapped URL). */
export function parseFirebaseLoginOutput(raw: string): ParsedLoginPrompt {
  const clean = String(raw ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n/g, '\n');
  const sessionId = clean.match(SESSION_ID_RE)?.[1]?.toUpperCase() ?? null;
  const lines = clean.split('\n');
  let url: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(LOGIN_URL_RE);
    if (!m) continue;
    let u = m[0];
    const atEnd = lines[i]!.trimEnd().endsWith(u);
    for (let j = i + 1; atEnd && j < lines.length && /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/.test(lines[j]!.trim()); j++) {
      u += lines[j]!.trim();
    }
    url = u;
    break;
  }
  return { sessionId, url };
}

function runFirebaseCli(
  args: string[],
  opts: { firebaseHome: string; firebaseBin?: string; timeoutMs?: number },
): Promise<{ code: number; stdout: string; stderr: string }> {
  const bin = opts.firebaseBin || process.env.UPA_FIREBASE_BIN || 'firebase';
  const cfgDir = path.join(opts.firebaseHome, '.config');
  fs.mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: opts.firebaseHome,
    XDG_CONFIG_HOME: cfgDir,
    XDG_CACHE_HOME: path.join(opts.firebaseHome, '.cache'),
    BROWSER: '/bin/false',
    NO_COLOR: '1',
    CI: '',
    FIREBASE_SKIP_UPDATE_CHECK: '1',
  };
  return new Promise((resolve) => {
    const p = execFile(bin, args, { env, timeout: opts.timeoutMs ?? 30_000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : (err as any).code === 'ENOENT' ? 127 : 1) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
    p.stdin?.end();
  });
}

export function checkFirebaseCli(firebaseBin?: string): Promise<{ available: boolean; version: string | null }> {
  const bin = firebaseBin || process.env.UPA_FIREBASE_BIN || 'firebase';
  return new Promise((resolve) => {
    const p = execFile(bin, ['--version'], { env: { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin' }, timeout: 5000 }, (err, stdout) => {
      if (err) return resolve({ available: false, version: null });
      const v = String(stdout ?? '').trim().split('\n')[0]?.trim() || null;
      resolve({ available: !!v, version: v });
    });
    p.stdin?.end();
  });
}

export const firebaseConfigFile = (firebaseHome: string) =>
  path.join(firebaseHome, '.config', 'configstore', 'firebase-tools.json');

export interface FirebaseConfigStore {
  user?: { email?: string };
  tokens?: { access_token?: string; refresh_token?: string; expires_at?: number };
  tempLoginState?: { sessionId?: string; codeVerifier?: string };
}

export function readFirebaseConfigStore(firebaseHome: string): FirebaseConfigStore | null {
  try {
    const f = firebaseConfigFile(firebaseHome);
    const st = fs.lstatSync(f);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8')) as FirebaseConfigStore;
  } catch {
    return null;
  }
}

/** Step 1 of `firebase login --no-localhost` (v15 two-step PKCE): returns session ID + sign-in URL, exits immediately. */
export async function startFirebaseLogin(opts: { firebaseHome: string; firebaseBin?: string }): Promise<{ sessionId: string | null; url: string }> {
  fs.mkdirSync(opts.firebaseHome, { recursive: true, mode: 0o700 });
  const r = await runFirebaseCli(['login', '--no-localhost'], opts);
  if (r.code === 127) {
    throw new PublishFirebaseError('The Firebase CLI (`firebase`) is not installed on this machine. Use a least-privilege service account key below, or install firebase-tools.', 503);
  }
  const parsed = parseFirebaseLoginOutput(`${r.stdout}\n${r.stderr}`);
  if (!parsed.url) {
    const snippet = (r.stderr || r.stdout).trim().split('\n').slice(-4).join(' ').slice(0, 220);
    throw new PublishFirebaseError(`Could not start Firebase sign-in${snippet ? `: ${snippet}` : '.'}`, 502);
  }
  try {
    const f = firebaseConfigFile(opts.firebaseHome);
    if (fs.existsSync(f)) fs.chmodSync(f, 0o600);
  } catch {}
  return { sessionId: parsed.sessionId, url: parsed.url };
}

/** Step 2 of `firebase login --no-localhost`: exchanges the single-use PKCE authorization code in the isolated server-only configstore. */
export async function finishFirebaseLogin(
  rawCode: string,
  opts: { firebaseHome: string; firebaseBin?: string },
): Promise<{ account: string; accessToken: string; refreshToken: string | null; expiresAt: number }> {
  const code = String(rawCode ?? '').trim();
  if (!AUTH_CODE_RE.test(code)) {
    throw new PublishFirebaseError('That does not look like the authorization code Firebase showed. Copy the full code and paste it again.');
  }
  const r = await runFirebaseCli(['login', '--no-localhost', code], { ...opts, timeoutMs: 45_000 });
  const cfg = readFirebaseConfigStore(opts.firebaseHome);
  try {
    const f = firebaseConfigFile(opts.firebaseHome);
    if (fs.existsSync(f)) fs.chmodSync(f, 0o600);
  } catch {}
  if (r.code !== 0 || !cfg?.tokens?.access_token) {
    // Scrub the code from any CLI error output before returning
    const rawErr = (r.stderr || r.stdout).split(code).join('[code]').trim().split('\n').slice(-3).join(' ').slice(0, 220);
    throw new PublishFirebaseError(`Firebase sign-in did not complete${rawErr ? `: ${rawErr}` : '. Start a new link and try again.'}`, 400);
  }
  return {
    account: cfg.user?.email || 'Google account',
    accessToken: cfg.tokens.access_token,
    refreshToken: cfg.tokens.refresh_token ?? null,
    expiresAt: typeof cfg.tokens.expires_at === 'number' ? cfg.tokens.expires_at : Date.now() + 3000_000,
  };
}

// ---------------------------------------------------------------- Service Account JWT OAuth2 (zero external deps)

const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,30}$/;
const SITE_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const CHANNEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,35}$/;

export function validProjectId(id: string): boolean {
  return PROJECT_ID_RE.test(id);
}
export function validSiteId(id: string): boolean {
  return SITE_ID_RE.test(id);
}
export function validChannelId(id: string): boolean {
  return CHANNEL_ID_RE.test(id) && id.toLowerCase() !== 'live';
}

/** Validate a pasted/uploaded Google Cloud Service Account JSON key. */
export function validateServiceAccount(raw: string | Record<string, unknown>): ServiceAccountJson {
  let obj: any;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      throw new PublishFirebaseError('That is not valid JSON. Download a JSON key from Google Cloud Console → IAM & Admin → Service Accounts.');
    }
  } else {
    obj = raw;
  }
  if (!obj || typeof obj !== 'object') throw new PublishFirebaseError('Service account key must be a JSON object.');
  if (obj.type !== 'service_account') throw new PublishFirebaseError('Expected `"type": "service_account"` in the JSON key file.');
  const project_id = String(obj.project_id ?? '').trim();
  const client_email = String(obj.client_email ?? '').trim();
  const private_key = String(obj.private_key ?? '').trim();
  const token_uri = String(obj.token_uri ?? DEFAULT_API_BASES.oauth).trim();
  if (!project_id || !validProjectId(project_id)) throw new PublishFirebaseError('Service account JSON has an invalid or missing `project_id`.');
  if (!client_email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(client_email)) throw new PublishFirebaseError('Service account JSON has an invalid or missing `client_email`.');
  if (!private_key.includes('BEGIN') || !private_key.includes('PRIVATE KEY')) throw new PublishFirebaseError('Service account JSON is missing a valid PEM `private_key`.');
  try {
    crypto.createPrivateKey(private_key);
  } catch {
    throw new PublishFirebaseError('The `private_key` in the service account JSON could not be parsed as an RSA private key.');
  }
  try {
    const u = new URL(token_uri);
    if (!['https:', 'http:'].includes(u.protocol)) throw new Error('scheme');
  } catch {
    throw new PublishFirebaseError('Service account JSON has an invalid `token_uri`.');
  }
  return {
    type: 'service_account',
    project_id,
    private_key_id: typeof obj.private_key_id === 'string' ? obj.private_key_id : undefined,
    private_key,
    client_email,
    client_id: typeof obj.client_id === 'string' ? obj.client_id : undefined,
    token_uri,
  };
}

const b64url = (v: Buffer | string) => Buffer.from(v).toString('base64url');

/** Mint a short-lived Google OAuth2 Bearer access token using an RS256 signed JWT assertion. */
export async function mintServiceAccountToken(
  sa: ServiceAccountJson,
  opts: { oauthUrl?: string; fetchImpl?: typeof fetch; scopes?: string } = {},
): Promise<{ accessToken: string; expiresAt: number }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const tokenEndpoint = opts.oauthUrl || sa.token_uri || DEFAULT_API_BASES.oauth;
  const header = { alg: 'RS256', typ: 'JWT', ...(sa.private_key_id ? { kid: sa.private_key_id } : {}) };
  const claim = {
    iss: sa.client_email,
    sub: sa.client_email,
    scope: opts.scopes || OAUTH_SCOPES,
    aud: tokenEndpoint,
    iat: nowSec,
    exp: nowSec + 3600,
  };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claim))}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const sig = signer.sign(sa.private_key).toString('base64url');
  const assertion = `${unsigned}.${sig}`;

  const doFetch = opts.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });
  let res: Response;
  try {
    res = await doFetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new PublishFirebaseError(`Could not reach Google OAuth token server: ${(e as Error).message}`, 502);
  }
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || !j?.access_token) {
    throw new PublishFirebaseError(`Service account authentication failed: ${j?.error_description || j?.error || `HTTP ${res.status}`}`, 401);
  }
  const expiresIn = typeof j.expires_in === 'number' ? j.expires_in : 3600;
  return { accessToken: String(j.access_token), expiresAt: Date.now() + expiresIn * 1000 };
}

// ---------------------------------------------------------------- Firebase REST API helpers

async function apiReq(
  url: string,
  token: string,
  opts: { method?: string; body?: unknown; rawBody?: Buffer; contentType?: string; fetchImpl?: typeof fetch } = {},
): Promise<any> {
  const doFetch = opts.fetchImpl ?? fetch;
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  let body: BodyInit | undefined;
  if (opts.rawBody !== undefined) {
    headers['content-type'] = opts.contentType || 'application/octet-stream';
    body = new Uint8Array(opts.rawBody);
  } else if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await doFetch(url, {
      method: opts.method || (body !== undefined ? 'POST' : 'GET'),
      headers,
      body,
      signal: AbortSignal.timeout(45_000),
    });
  } catch (e) {
    throw new PublishFirebaseError(`Firebase API request failed: ${(e as Error).message}`, 502);
  }
  const text = await res.text();
  let parsed: any = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text.slice(0, 300) };
  }
  if (!res.ok) {
    const msg = parsed?.error?.message || parsed?.message || `HTTP ${res.status}`;
    const err = new PublishFirebaseError(`Firebase API error (${res.status}): ${msg}`, res.status === 401 || res.status === 403 ? res.status : 502);
    throw err;
  }
  return parsed;
}

export async function listProjects(token: string, bases: Partial<ApiBases> = {}, fetchImpl?: typeof fetch) {
  const b = { ...DEFAULT_API_BASES, ...bases };
  const r = await apiReq(`${b.firebase}/v1beta1/projects?pageSize=50`, token, { fetchImpl });
  return Array.isArray(r.results) ? r.results.map((p: any) => ({ projectId: String(p.projectId), displayName: String(p.displayName || p.projectId) })) : [];
}

export async function listSites(token: string, projectId: string, bases: Partial<ApiBases> = {}, fetchImpl?: typeof fetch) {
  const b = { ...DEFAULT_API_BASES, ...bases };
  const r = await apiReq(`${b.hosting}/v1beta1/projects/${encodeURIComponent(projectId)}/sites`, token, { fetchImpl });
  return Array.isArray(r.sites)
    ? r.sites.map((s: any) => ({
        siteId: String(s.name || '').split('/').pop() || projectId,
        defaultUrl: String(s.defaultUrl || `https://${projectId}.web.app`),
        type: String(s.type || 'DEFAULT_SITE'),
      }))
    : [];
}

export interface DeployFileEntry {
  /** Leading-slash URL path, e.g. `/index.html`, `/assets/app.js` */
  webPath: string;
  /** Absolute file path on disk */
  absPath: string;
}

export interface HostingDeployResult {
  siteId: string;
  channelId: string;
  versionName: string;
  releaseName: string;
  url: string;
  expireTime: string | null;
  uploadedCount: number;
  totalFiles: number;
  releaseTime: string;
}

/**
 * Deploy files to Firebase Hosting (`live` or a preview channel) via Hosting REST API v1beta1:
 *   1. (Preview) Create/ensure channel with TTL (default 7d)
 *   2. Create version
 *   3. Gzip each file + SHA-256 hash → :populateFiles
 *   4. Upload only uploadRequiredHashes
 *   5. Finalize version (PATCH status=FINALIZED)
 *   6. Create release on the target channel
 */
export async function deployHosting(opts: {
  token: string;
  siteId: string;
  channelId: string;
  files: DeployFileEntry[];
  expiresTtl?: string;
  message?: string;
  hostingConfig?: Record<string, unknown>;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
}): Promise<HostingDeployResult> {
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };
  const { token, siteId, channelId, files, fetchImpl } = opts;
  if (!validSiteId(siteId)) throw new PublishFirebaseError(`Invalid Firebase Hosting site ID "${siteId}".`);
  const isLive = channelId === 'live';
  if (!isLive && !validChannelId(channelId)) {
    throw new PublishFirebaseError(`Invalid preview channel ID "${channelId}" (use letters, digits, hyphens, underscores).`);
  }

  let channelUrl = `https://${siteId}.web.app`;
  let expireTime: string | null = null;
  if (!isLive) {
    const ttl = opts.expiresTtl || '604800s'; // 7 days default
    try {
      const ch = await apiReq(
        `${b.hosting}/v1beta1/sites/${encodeURIComponent(siteId)}/channels?channelId=${encodeURIComponent(channelId)}`,
        token,
        { method: 'POST', body: { ttl }, fetchImpl },
      );
      if (ch.url) channelUrl = String(ch.url);
      if (ch.expireTime) expireTime = String(ch.expireTime);
    } catch (e) {
      // If the preview channel already exists (409), refresh its TTL and fetch URL
      if (e instanceof PublishFirebaseError && e.message.includes('409')) {
        const ch = await apiReq(
          `${b.hosting}/v1beta1/sites/${encodeURIComponent(siteId)}/channels/${encodeURIComponent(channelId)}?updateMask=ttl`,
          token,
          { method: 'PATCH', body: { ttl }, fetchImpl },
        );
        if (ch.url) channelUrl = String(ch.url);
        if (ch.expireTime) expireTime = String(ch.expireTime);
      } else {
        throw e;
      }
    }
  }

  // 1. Create version
  const ver = await apiReq(`${b.hosting}/v1beta1/sites/${encodeURIComponent(siteId)}/versions`, token, {
    method: 'POST',
    body: {
      config: opts.hostingConfig ?? {
        headers: [
          {
            glob: '**',
            headers: {
              'X-Content-Type-Options': 'nosniff',
              'X-Frame-Options': 'SAMEORIGIN',
              'Referrer-Policy': 'strict-origin-when-cross-origin',
            },
          },
        ],
      },
    },
    fetchImpl,
  });
  const versionName = String(ver.name || '');
  if (!versionName) throw new PublishFirebaseError('Firebase Hosting did not return a version name.', 502);

  // 2. Gzip + SHA-256 every file (exact Firebase Hosting v1beta1 content addressing)
  const fileMap: Record<string, string> = {};
  const blobsByHash = new Map<string, Buffer>();
  for (const f of files) {
    const raw = fs.readFileSync(f.absPath);
    const gz = zlib.gzipSync(raw, { level: 9 });
    const hash = crypto.createHash('sha256').update(gz).digest('hex');
    fileMap[f.webPath] = hash;
    blobsByHash.set(hash, gz);
  }

  // 3. Populate files
  const pop = await apiReq(`${b.hosting}/v1beta1/${versionName}:populateFiles`, token, {
    method: 'POST',
    body: { files: fileMap },
    fetchImpl,
  });
  const required: string[] = Array.isArray(pop.uploadRequiredHashes) ? pop.uploadRequiredHashes : [];
  const uploadBase = String(pop.uploadUrl || '');
  if (required.length && !uploadBase) {
    throw new PublishFirebaseError('Firebase Hosting returned uploadRequiredHashes without an uploadUrl.', 502);
  }

  // 4. Upload missing blobs
  for (const hash of required) {
    const gz = blobsByHash.get(hash);
    if (!gz) continue;
    await apiReq(`${uploadBase.replace(/\/+$/, '')}/${hash}`, token, {
      method: 'POST',
      rawBody: gz,
      contentType: 'application/octet-stream',
      fetchImpl,
    });
  }

  // 5. Finalize version
  await apiReq(`${b.hosting}/v1beta1/${versionName}?updateMask=status`, token, {
    method: 'PATCH',
    body: { status: 'FINALIZED' },
    fetchImpl,
  });

  // 6. Release on target channel
  const rel = await apiReq(
    `${b.hosting}/v1beta1/sites/${encodeURIComponent(siteId)}/channels/${encodeURIComponent(channelId)}/releases?versionName=${encodeURIComponent(versionName)}`,
    token,
    { method: 'POST', body: { type: 'DEPLOY', message: opts.message || 'Published from Kriya One' }, fetchImpl },
  );

  return {
    siteId,
    channelId,
    versionName,
    releaseName: String(rel.name || ''),
    url: channelUrl,
    expireTime,
    uploadedCount: required.length,
    totalFiles: files.length,
    releaseTime: String(rel.releaseTime || new Date().toISOString()),
  };
}

export interface HostingReleaseSummary {
  releaseName: string;
  versionName: string;
  type: string;
  message: string;
  releaseTime: string;
  fileCount: number | null;
}

/** List release history for a Hosting channel (default `live`) for status cards & one-click rollback. */
export async function listHostingReleases(opts: {
  token: string;
  siteId: string;
  channelId?: string;
  pageSize?: number;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
}): Promise<HostingReleaseSummary[]> {
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };
  const ch = opts.channelId || 'live';
  const size = Math.max(1, Math.min(opts.pageSize ?? 10, 50));
  const r = await apiReq(
    `${b.hosting}/v1beta1/sites/${encodeURIComponent(opts.siteId)}/channels/${encodeURIComponent(ch)}/releases?pageSize=${size}`,
    opts.token,
    { fetchImpl: opts.fetchImpl },
  );
  const list = Array.isArray(r.releases) ? r.releases : [];
  return list.map((rel: any) => ({
    releaseName: String(rel.name || ''),
    versionName: String(rel.version?.name || ''),
    type: String(rel.type || 'DEPLOY'),
    message: String(rel.message || ''),
    releaseTime: String(rel.releaseTime || ''),
    fileCount: rel.version?.fileCount !== undefined ? Number(rel.version.fileCount) : null,
  }));
}

/** Roll back the `live` Hosting channel to a previously finalized `versionName`. */
export async function rollbackHosting(opts: {
  token: string;
  siteId: string;
  versionName: string;
  message?: string;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
}): Promise<HostingReleaseSummary> {
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };
  if (!opts.versionName.startsWith(`sites/${opts.siteId}/versions/`)) {
    throw new PublishFirebaseError(`Version "${opts.versionName}" does not belong to site "${opts.siteId}".`);
  }
  const rel = await apiReq(
    `${b.hosting}/v1beta1/sites/${encodeURIComponent(opts.siteId)}/channels/live/releases?versionName=${encodeURIComponent(opts.versionName)}`,
    opts.token,
    { method: 'POST', body: { type: 'ROLLBACK', message: opts.message || 'Rolled back from Kriya One' }, fetchImpl: opts.fetchImpl },
  );
  return {
    releaseName: String(rel.name || ''),
    versionName: String(rel.version?.name || opts.versionName),
    type: String(rel.type || 'ROLLBACK'),
    message: String(rel.message || ''),
    releaseTime: String(rel.releaseTime || new Date().toISOString()),
    fileCount: rel.version?.fileCount !== undefined ? Number(rel.version.fileCount) : null,
  };
}

/** Publish validated Cloud Firestore security rules via Firebase Rules REST API v1. Refuses unsafe rules before any network call. */
export async function deployFirestoreRules(opts: {
  token: string;
  projectId: string;
  rulesSource: string;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
}): Promise<{ rulesetName: string; releaseName: string }> {
  const check = checkFirestoreRules(opts.rulesSource);
  if (!check.ok) {
    throw new PublishFirebaseError(`Refused to deploy Firestore security rules: ${check.summary}`, 400);
  }
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };
  const rs = await apiReq(`${b.rules}/v1/projects/${encodeURIComponent(opts.projectId)}/rulesets`, opts.token, {
    method: 'POST',
    body: { source: { files: [{ name: 'firestore.rules', content: opts.rulesSource }] } },
    fetchImpl: opts.fetchImpl,
  });
  const rulesetName = String(rs.name || '');
  if (!rulesetName) throw new PublishFirebaseError('Firebase Rules API did not return a ruleset name.', 502);

  const releaseName = `projects/${opts.projectId}/releases/cloud.firestore`;
  try {
    await apiReq(`${b.rules}/v1/${releaseName}`, opts.token, {
      method: 'PATCH',
      body: { release: { name: releaseName, rulesetName }, updateMask: 'rulesetName' },
      fetchImpl: opts.fetchImpl,
    });
  } catch (e) {
    if (e instanceof PublishFirebaseError && e.message.includes('404')) {
      await apiReq(`${b.rules}/v1/projects/${encodeURIComponent(opts.projectId)}/releases`, opts.token, {
        method: 'POST',
        body: { name: releaseName, rulesetName },
        fetchImpl: opts.fetchImpl,
      });
    } else {
      throw e;
    }
  }
  return { rulesetName, releaseName };
}

// ---------------------------------------------------------------- Local Firebase Hosting Emulator Dry-Run

export interface EmulatorDryRunResult {
  ok: boolean;
  url: string;
  status: number;
  contentType: string;
  bytes: number;
  bodySnippet: string;
  checks: { path: string; status: number; bytes: number; contentType: string }[];
  error?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Dry-run a static app folder against the local Firebase Hosting emulator (`firebase emulators:start --only hosting`)
 * with completely isolated HOME/XDG_CONFIG_HOME. Probes `/` and top web assets, then shuts the emulator down cleanly.
 */
export async function dryRunHostingEmulator(opts: {
  folder: string;
  projectId?: string;
  port: number;
  firebaseBin?: string;
  timeoutMs?: number;
}): Promise<EmulatorDryRunResult> {
  const bin = opts.firebaseBin || process.env.UPA_FIREBASE_BIN || 'firebase';
  const projectId = opts.projectId && opts.projectId.startsWith('demo-') ? opts.projectId : `demo-${(opts.projectId || 'kriya-dryrun').replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'kriya-dryrun'}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-hosting-emu-'));
  const cfgDir = path.join(tmp, 'cfg');
  const pubDir = path.join(tmp, 'public');
  fs.mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
  fs.cpSync(path.resolve(opts.folder), pubDir, { recursive: true });

  const firebaseJson = path.join(tmp, 'firebase.json');
  fs.writeFileSync(
    firebaseJson,
    JSON.stringify({
      hosting: { public: 'public', ignore: ['firebase.json', '**/.*', '**/node_modules/**'] },
      emulators: {
        hosting: { host: '127.0.0.1', port: opts.port },
        ui: { enabled: false },
      },
    }),
  );

  const url = `http://127.0.0.1:${opts.port}`;
  let child: ChildProcess | null = null;
  let logs = '';

  try {
    child = spawn(bin, ['emulators:start', '--only', 'hosting', '--project', projectId, '--config', firebaseJson], {
      cwd: tmp,
      env: {
        PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
        HOME: tmp,
        XDG_CONFIG_HOME: cfgDir,
        XDG_CACHE_HOME: path.join(tmp, 'cache'),
        BROWSER: '/bin/false',
        NO_COLOR: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d) => (logs += String(d)));
    child.stderr?.on('data', (d) => (logs += String(d)));

    let exited: number | null = null;
    child.once('exit', (c) => (exited = c ?? 1));

    const deadline = Date.now() + (opts.timeoutMs ?? 25_000);
    let rootRes: Response | null = null;
    while (Date.now() < deadline && exited === null) {
      try {
        const r = await fetch(`${url}/`, { signal: AbortSignal.timeout(1500) });
        if (r.status > 0) {
          rootRes = r;
          break;
        }
      } catch {}
      await sleep(150);
    }

    if (!rootRes) {
      return {
        ok: false,
        url,
        status: 0,
        contentType: '',
        bytes: 0,
        bodySnippet: '',
        checks: [],
        error: `Hosting emulator did not answer on ${url}${exited !== null ? ` (exit ${exited})` : ''}: ${logs.slice(-300).trim()}`,
      };
    }

    const rootBuf = Buffer.from(await rootRes.arrayBuffer());
    const rootCt = rootRes.headers.get('content-type') || '';

    // Probe up to 5 top-level static files in the folder
    const probeNames = fs
      .readdirSync(opts.folder, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.(html|css|js|mjs|json|svg)$/i.test(e.name))
      .map((e) => `/${e.name}`)
      .sort()
      .slice(0, 5);
    const checks: EmulatorDryRunResult['checks'] = [];
    for (const p of probeNames) {
      const r = await fetch(`${url}${p}`, { signal: AbortSignal.timeout(5000) });
      const b = Buffer.from(await r.arrayBuffer());
      checks.push({ path: p, status: r.status, bytes: b.length, contentType: r.headers.get('content-type') || '' });
    }

    return {
      ok: rootRes.status === 200 && checks.every((c) => c.status === 200),
      url,
      status: rootRes.status,
      contentType: rootCt,
      bytes: rootBuf.length,
      bodySnippet: rootBuf.toString('utf8').slice(0, 240),
      checks,
    };
  } catch (e) {
    return {
      ok: false,
      url,
      status: 0,
      contentType: '',
      bytes: 0,
      bodySnippet: '',
      checks: [],
      error: (e as Error).message,
    };
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([
        new Promise<void>((r) => child!.once('exit', () => r())),
        sleep(3000).then(() => {
          if (child && child.exitCode === null) child.kill('SIGKILL');
        }),
      ]);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
