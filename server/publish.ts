import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { bus } from './bus.ts';
import * as canvas from './canvas.ts';
import { paths, REPO } from './config.ts';
import * as guard from './guard.ts';
import { enqueue } from './inbox.ts';
import { trustedOwner } from './ownfile.ts';
import { suggestWindow, windowRule } from './oswindow.ts';
import * as agentServer from './publishagents.ts';
import * as fb from './publishfirebase.ts';
import * as rules from './publishrules.ts';
import { renderAppWizardHtml } from './publishwizard.ts';
import { setupChanged } from './setupevents.ts';
import { newId, now, store, type CanvasItem } from './store.ts';
import { getTool } from './tools.ts';

// PUB1 "Put it online" (per-app rework):
// - Settings → Accounts → Firebase / Google Cloud holds ONLY the server-side provider sign-in
//   (AES-256-GCM sealed in $UPA_HOME/.one/publish-secrets.json + isolated .one/publish/firebase-home/).
//   No token, private key, or refresh token is EVER returned by views, verbs, or HTTP routes.
// - Each app/tool keeps its own wizard choices + publish state in its own `app.json` (workspace web apps)
//   or `manifest.json` `"publish"` field (Kriya tools), indexed in `.one/publish.json` for fast lookup.
// - Personal Kriya tools (`publishable: false`) have NO Publish / Status panel and refuse publish_plan.
// - Publishable apps (`T1`/`T2`) expose a per-app Publish / Status panel on the app itself and go through:
//   app_wizard (on canvas) → publish_plan(app_id) → publish_preview(app_id) → publish_deploy(app_id, APPROVAL card)
//   → live Firebase Hosting (or local Hosting emulator) → publish_status(app_id) / publish_rollback(app_id).

export class PublishError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

type JsonFn = (res: http.ServerResponse, status: number, body: unknown) => void;
type RouteCtx = { json: JsonFn; readJson: (req: http.IncomingMessage, limit?: number) => Promise<any> };
export interface PublishFiles {
  read: <T>(name: string) => T | null;
  write: (name: string, data: unknown) => void;
  dir: () => string;
}

export interface AppWizardRecord {
  answers: rules.AppWizardAnswers;
  proposedStack: rules.StackId;
  chosenStack: rules.StackId;
  acceptedAt: string;
}

export interface PreviewErrorRecord {
  message: string;
  code?: string;
  hint?: string;
  at: string;
}

export interface ProvisionIntent {
  projectMode: 'existing' | 'create';
  projectId: string;
  displayName?: string;
  siteId?: string;
  createSite?: boolean;
  enableFirestore?: boolean;
  firestoreLocation?: string;
  createWebApp?: boolean;
  enableAuth?: boolean;
  authProviders?: fb.AuthProviderName[];
  status: 'pending' | 'provisioned';
}

export interface ProvisionStep {
  step: 'create_project' | 'hosting_site' | 'web_app' | 'firestore' | 'auth' | 'agents';
  status: 'done' | 'skipped' | 'failed';
  detail?: string;
  error?: string;
  code?: string;
  consoleUrl?: string;
  suggestions?: string[];
}

export interface ProvisionProgressRecord {
  projectId: string;
  displayName: string;
  siteId: string;
  projectCreated: boolean;
  firebaseAdded: boolean;
  siteReady: boolean;
  webAppId?: string;
  webConfig?: fb.FirebaseWebConfig | null;
  firestoreDatabase?: fb.EnsureFirestoreResult | null;
  auth?: fb.EnsureAuthResult | null;
  manualSteps: string[];
  steps: ProvisionStep[];
  status: 'partial' | 'ready';
  updatedAt: string;
}

export interface ProvisionSpec {
  appId?: string;
  projectId: string;
  displayName: string;
  siteId: string;
  createProject: boolean;
  createSite: boolean;
  enableFirestore: boolean;
  firestoreLocation: string;
  createWebApp: boolean;
  enableAuth: boolean;
  authProviders: fb.AuthProviderName[];
  enableAgents?: boolean;
  parent?: string;
}

export interface ProvisionExecResult {
  ok: boolean;
  status: 'provisioned' | 'failed' | 'changes' | 'cancelled' | 'running';
  app_id?: string;
  projectId?: string;
  siteId?: string;
  publicUrl?: string;
  webConfig?: fb.FirebaseWebConfig | null;
  firestoreDatabase?: fb.EnsureFirestoreResult | null;
  auth?: fb.EnsureAuthResult | null;
  manualSteps?: string[];
  steps?: ProvisionStep[];
  resumable?: boolean;
  error?: string;
  code?: string;
  consoleUrl?: string;
  suggestions?: string[];
}

export interface AppRecord {
  schema: 1;
  id: string;
  title: string;
  folder: string;
  toolSlug: string | null;
  itemId: string | null;
  wizard: AppWizardRecord | null;
  stack: rules.StackId;
  tier: rules.TierId | null;
  publishable: boolean;
  provider: 'firebase-gcp' | 'kriya-one' | 'kriya-host' | null;
  projectId: string;
  siteId: string;
  firebaseConfig?: fb.FirebaseWebConfig | null;
  provisionIntent?: ProvisionIntent | null;
  provision?: ProvisionProgressRecord | null;
  liveUrl: string | null;
  previewUrl: string | null;
  lastPreviewError?: PreviewErrorRecord | null;
  lastDeployAt: string | null;
  currentVersion: string | null;
  fileCount: number;
  totalBytes: number;
  rulesChecked: boolean;
  rulesSummary: string | null;
  rulesRelease: { rulesetName: string; releaseName: string } | null;
  releases: fb.HostingReleaseSummary[];
  deployTarget: 'firebase' | 'emulator' | null;
  /** AI agents can use this app (publishagents.ts). */
  agents?: agentServer.AgentsRecord;
  createdAt: string;
  updatedAt: string;
}

export interface PublishPlan {
  id: string;
  appId: string;
  title: string;
  folder: string;
  stack: rules.StackId;
  tier: 'T1' | 'T2';
  target: 'firebase' | 'emulator';
  projectId: string;
  siteId: string;
  itemId: string | null;
  fingerprint: string;
  fileCount: number;
  totalBytes: number;
  sampleFiles: string[];
  moreFiles: boolean;
  rulesPath: string | null;
  rulesCheck: rules.RulesCheckResult | null;
  /** The server for AI agents, as it was built for the preview. */
  agents?: agentServer.AgentServer;
  preview: {
    channelId: string;
    url: string;
    versionName: string | null;
    expiresAt: string | null;
    dryRun: boolean;
    at: string;
  } | null;
  createdAt: string;
}

interface PendingApproval {
  approvalId: string;
  kind: 'deploy' | 'rollback' | 'provision';
  appId: string;
  /** Rollback: the site and project the card named (dev.6 review, P7); the rollback runs only on those. */
  siteId?: string;
  projectId?: string;
  planId?: string;
  fingerprint?: string;
  target?: 'firebase' | 'emulator';
  emulatorPort?: number;
  createSite?: boolean;
  provisionSpec?: ProvisionSpec;
  /** WS-PUB1: container worker waiting on this approval card (woken via messageWorker when decided). */
  workerId?: string | null;
  targetVersion?: string;
  at: string;
  done?: DeployExecResult | RollbackExecResult | ProvisionExecResult;
}

export interface DeployExecResult {
  ok: boolean;
  status: 'deployed' | 'failed' | 'changes' | 'cancelled' | 'running';
  app_id?: string;
  deploy_target?: 'firebase' | 'emulator';
  site_id?: string;
  project_id?: string;
  live_url?: string;
  version_name?: string;
  release_name?: string;
  rules_release?: { rulesetName: string; releaseName: string } | null;
  checks?: fb.EmulatorDryRunResult['checks'];
  error?: string;
}

export interface RollbackExecResult {
  ok: boolean;
  status: 'rolled-back' | 'failed' | 'changes' | 'cancelled' | 'running';
  app_id?: string;
  site_id?: string;
  version_name?: string;
  release_name?: string;
  error?: string;
}

export interface AccountView {
  id: 'firebase-gcp';
  connected: boolean;
  mode: 'oauth' | 'service-account' | null;
  account: string | null;
  defaultProjectId: string;
  connectedAt: string | null;
  loginFlow: {
    status: 'waiting-code';
    sessionId: string | null;
    url: string;
    startedAt: string;
  } | null;
}

interface WizardSession {
  appId: string;
  agents?: boolean;
  title: string;
  folder: string;
  createdAt: string;
}

interface PublishState {
  version: 2;
  provider: AccountView;
  apps: Record<string, AppRecord>;
  wizards: Record<string, WizardSession>;
  plans: PublishPlan[];
  pending: PendingApproval[];
  provisionProgress: Record<string, ProvisionProgressRecord>;
}

interface SealedBlob {
  iv: string;
  tag: string;
  ct: string;
}

type StoredSecret =
  | { kind: 'service-account'; sa: fb.ServiceAccountJson }
  | { kind: 'oauth'; account: string; accessToken: string; refreshToken: string | null; expiresAt: number };

const DEFAULT_STATE = (): PublishState => ({
  version: 2,
  provider: {
    id: 'firebase-gcp',
    connected: false,
    mode: null,
    account: null,
    defaultProjectId: '',
    connectedAt: null,
    loginFlow: null,
  },
  apps: {},
  wizards: {},
  plans: [],
  pending: [],
  provisionProgress: {},
});

let storeFiles: PublishFiles | null = null;
let apiBasesOverride: Partial<fb.ApiBases> | null = null;
let tokenCache: { key: string; token: string; expiresAt: number } | null = null;
const inFlight = new Map<string, Promise<unknown>>();

export interface WorkerBridge {
  awaitAnswer: (workerId: string) => void | Promise<void>;
  messageWorker: (workerId: string, text: string, from?: string) => unknown | Promise<unknown>;
  workerName: (workerId: string) => string | null;
}

const defaultWorkerBridge: WorkerBridge = {
  awaitAnswer: async (workerId) => {
    (await import('./workers.ts')).awaitAnswer(workerId);
  },
  messageWorker: async (workerId, text, from = 'publish') => {
    (await import('./workers.ts')).messageWorker(workerId, text, from);
  },
  workerName: (workerId) => store.state.workers.find((w) => w.id === workerId)?.name ?? null,
};

let workerBridge: WorkerBridge = defaultWorkerBridge;
/** Tests: swap the worker notification bridge (awaitAnswer / messageWorker). */
export function _setWorkerBridge(b: Partial<WorkerBridge> | null) {
  workerBridge = b ? { ...defaultWorkerBridge, ...b } : defaultWorkerBridge;
}

function fallbackDir() {
  const d = path.join(paths.home, '.one');
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

function files(): PublishFiles {
  if (storeFiles) return storeFiles;
  return {
    read: <T>(name: string): T | null => {
      try {
        const p = path.join(fallbackDir(), name);
        const s = fs.lstatSync(p);
        if (!s.isFile() || !trustedOwner(s)) return null;
        return JSON.parse(fs.readFileSync(p, 'utf8')) as T;
      } catch {
        return null;
      }
    },
    write: (name: string, data: unknown) => {
      const d = fallbackDir();
      const p = path.join(d, name);
      const tmp = `${p}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, p);
    },
    dir: fallbackDir,
  };
}

export function init(f: PublishFiles, opts: { bases?: Partial<fb.ApiBases> } = {}) {
  storeFiles = f;
  apiBasesOverride = opts.bases ?? null;
  tokenCache = null;
}

function apiBases(): Partial<fb.ApiBases> {
  if (apiBasesOverride) return apiBasesOverride;
  if (process.env.UPA_PUBLISH_MOCK_API) {
    try {
      return JSON.parse(process.env.UPA_PUBLISH_MOCK_API) as Partial<fb.ApiBases>;
    } catch {}
  }
  return {};
}

export function slugifyAppId(raw: string): string {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return s || 'my-app';
}

const APP_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
function cleanAppId(raw: string): string {
  const id = String(raw ?? '').trim().toLowerCase();
  if (!APP_ID_RE.test(id)) {
    throw new PublishError(`Invalid app_id "${raw}": use lowercase letters, digits, and hyphens.`);
  }
  return id;
}

function readState(): PublishState {
  const raw = files().read<any>('publish.json');
  const d = DEFAULT_STATE();
  if (!raw || typeof raw !== 'object') return d;
  const prov = raw.provider ?? {};
  return {
    version: 2,
    provider: {
      id: 'firebase-gcp',
      connected: Boolean(prov.connected),
      mode: prov.mode === 'oauth' || prov.mode === 'service-account' ? prov.mode : null,
      account: typeof prov.account === 'string' ? prov.account : null,
      defaultProjectId: typeof prov.defaultProjectId === 'string' ? prov.defaultProjectId : typeof prov.projectId === 'string' ? prov.projectId : '',
      connectedAt: typeof prov.connectedAt === 'string' ? prov.connectedAt : null,
      loginFlow: prov.loginFlow?.status === 'waiting-code' ? prov.loginFlow : null,
    },
    apps: raw.apps && typeof raw.apps === 'object' ? raw.apps : {},
    wizards: raw.wizards && typeof raw.wizards === 'object' ? raw.wizards : {},
    plans: Array.isArray(raw.plans) ? raw.plans : [],
    pending: Array.isArray(raw.pending) ? raw.pending : [],
    provisionProgress: raw.provisionProgress && typeof raw.provisionProgress === 'object' ? raw.provisionProgress : {},
  };
}

function writeState(s: PublishState) {
  s.plans = s.plans.slice(-40);
  s.pending = s.pending.slice(-100);
  const wizKeys = Object.keys(s.wizards);
  if (wizKeys.length > 40) {
    for (const k of wizKeys.slice(0, wizKeys.length - 40)) delete s.wizards[k];
  }
  files().write('publish.json', s);
  setupChanged('publish');
  bus.publish({ type: 'publish' });
}

// ---------------------------------------------------------------- encrypted server-only secrets (.one/publish-secrets.json)

const publishDir = () => path.join(files().dir(), 'publish');
const firebaseHomeDir = () => path.join(publishDir(), 'firebase-home');
const secretsPath = () => path.join(files().dir(), 'publish-secrets.json');
/** The key of the first PUB1 builds (dev branch only, never released): removed wherever it is found. */
const legacyKeyPath = () => path.join(files().dir(), 'publish.key');
const SEAL_ENTRY = 'publish';
const SEAL_LABEL = 'firebase-gcp';

// dev.6 review (P5): sealed with the vault's key (onevault.ts seal/open: AES-256-GCM, entry and label bound in as AAD),
// which SEC1 keeps apart from the data folder (install.sh --vault-key-dir: KRIYA_ONE_VAULT_KEY_FILE), not with a key of
// its own lying next to the sealed file in .one/ (a copy of the data folder opened it). Imported when used: onevault.ts
// imports one.ts, which imports this file.
const vault = () => import('./onevault.ts');

async function writeSecret(secret: StoredSecret) {
  const field = (await vault()).seal(SEAL_ENTRY, SEAL_LABEL, JSON.stringify(secret));
  files().write('publish-secrets.json', { schema: 2, field });
  try {
    fs.rmSync(legacyKeyPath(), { force: true });
  } catch {}
}

async function readSecret(): Promise<StoredSecret | null> {
  const raw = files().read<{ schema?: number; field?: { label: string; iv: string; tag: string; ct: string } }>('publish-secrets.json');
  if (!raw?.field || raw.field.label !== SEAL_LABEL) return null;
  try {
    return JSON.parse((await vault()).open(SEAL_ENTRY, raw.field)) as StoredSecret;
  } catch {
    throw new PublishError('Saved Firebase credentials could not be opened (the vault key changed?). Sign in again in Settings → Accounts → Firebase / Google Cloud.', 500);
  }
}

function clearSecrets() {
  tokenCache = null;
  for (const f of [secretsPath(), legacyKeyPath()]) {
    try {
      fs.rmSync(f, { force: true });
    } catch {}
  }
  try {
    fs.rmSync(firebaseHomeDir(), { recursive: true, force: true });
  } catch {}
}

async function getAccessToken(): Promise<string> {
  const secret = await readSecret();
  if (!secret) {
    throw new PublishError('Not signed in to Firebase yet. Sign in under Settings → Accounts → Firebase / Google Cloud.', 401);
  }
  const cacheKey = secret.kind === 'service-account' ? `sa:${secret.sa.client_email}` : `oauth:${secret.account}`;
  if (tokenCache && tokenCache.key === cacheKey && tokenCache.expiresAt - Date.now() > 60_000) {
    return tokenCache.token;
  }
  if (secret.kind === 'service-account') {
    const minted = await fb.mintServiceAccountToken(secret.sa, { oauthUrl: apiBases().oauth });
    tokenCache = { key: cacheKey, token: minted.accessToken, expiresAt: minted.expiresAt };
    return minted.accessToken;
  }
  if (secret.accessToken && secret.expiresAt - Date.now() > 60_000) {
    tokenCache = { key: cacheKey, token: secret.accessToken, expiresAt: secret.expiresAt };
    return secret.accessToken;
  }
  // dev.6 review (P6): an hour after the sign-in its access token is spent; the sealed refresh token gets a new one
  // (before, "sign in again" every hour).
  if (secret.refreshToken) {
    const r = await fb.refreshOAuthToken(secret.refreshToken, { oauthUrl: apiBases().oauth });
    await writeSecret({ kind: 'oauth', account: secret.account, accessToken: r.accessToken, refreshToken: r.refreshToken ?? secret.refreshToken, expiresAt: r.expiresAt });
    tokenCache = { key: cacheKey, token: r.accessToken, expiresAt: r.expiresAt };
    return r.accessToken;
  }
  throw new PublishError('Your Firebase sign-in expired. Sign in again under Settings → Accounts → Firebase / Google Cloud.', 401);
}

/** Tests: the access token the next Firebase call would use. */
export const _accessToken = () => getAccessToken();

// ---------------------------------------------------------------- safe deploy folder scanner

const SKIP_DIRS = new Set(['.git', 'node_modules', '.firebase', '__pycache__', '.venv', 'venv', 'dist-tmp']);
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db', 'firebase-debug.log', 'firestore-debug.log', 'ui-debug.log']);
const CONFIG_NOT_HOSTED = new Set(['app.json', 'manifest.json', 'firestore.rules', 'firestore.indexes.json', 'firebase.json', '.firebaserc']);
const SECRET_FILE_RE = /(?:^\.env(?:\..+)?$|\.(?:pem|key|p12|pfx)$|service[-_]?account.*\.json$|credentials.*\.json$|^id_(?:rsa|ed25519)$)/i;
const MAX_FILES = 2000;
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;

const inside = (child: string, parent: string) =>
  child !== parent && child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

const realOr = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    const abs = path.resolve(p);
    const tail: string[] = [];
    let cur = abs;
    while (cur !== path.dirname(cur)) {
      tail.unshift(path.basename(cur));
      cur = path.dirname(cur);
      try {
        return path.join(fs.realpathSync(cur), ...tail);
      } catch {}
    }
    return abs;
  }
};

/** Where an open descriptor really is (Linux), or null where that can't be asked. */
function fdPath(fd: number): string | null {
  try {
    return fs.readlinkSync(`/proc/self/fd/${fd}`);
  } catch {
    return null;
  }
}

/**
 * dev.6 review (P2, P4): read a file of the agent's folder as the server without following a link at its last step,
 * and only if what was opened really is inside `root` (its descriptor's own path), so a file or a folder above it
 * swapped for a link between the listing and the read is refused, never read (the server can read every secret).
 */
function readInside(abs: string, root: string): Buffer {
  const rel = path.relative(root, abs) || path.basename(abs);
  let fd: number;
  try {
    fd = fs.openSync(abs, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (e) {
    throw new PublishError(`Refused: "${rel}" could not be read safely (${(e as NodeJS.ErrnoException).code ?? 'error'}: a symlink?).`, 403);
  }
  try {
    if (!fs.fstatSync(fd).isFile()) throw new PublishError(`Refused: "${rel}" is not a regular file.`, 403);
    const where = fdPath(fd) ?? realOr(abs);
    if (!inside(where, root)) throw new PublishError(`Refused: "${rel}" is outside the app folder.`, 403);
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** A JSON file of the agent's folder, read as readInside does; null when it isn't there or isn't JSON. */
export function readJsonInside(folder: string, name: string): any {
  const f = path.join(folder, name);
  try {
    if (!fs.lstatSync(f).isFile()) return null;
    return JSON.parse(readInside(f, folder).toString('utf8'));
  } catch {
    return null;
  }
}

/** A text file of the agent's folder, read as readInside does. null: it isn't there. Too large, a link, not a file: refused. */
export function readTextInside(folder: string, name: string, max: number): string | null {
  const f = path.join(folder, name);
  const st = fs.lstatSync(f, { throwIfNoEntry: false });
  if (!st) return null;
  if (!st.isFile() || st.size > max) throw new PublishError(`Refused: "${name}" is ${st.isFile() ? 'too large' : 'not a regular file'}.`, 403);
  const b = readInside(f, realOr(folder));
  if (b.length > max) throw new PublishError(`Refused: "${name}" is too large.`, 403);
  return b.toString('utf8');
}

/**
 * dev.6 review (P4): write <folder>/<name> as the server through a fresh temp file of a random name (O_EXCL, no
 * link followed, checked to be in that very folder), then rename. Before: `<name>.<pid>.tmp`, a name the agent could
 * plant a link at, and writeFileSync followed it onto any file of the server's.
 */
export function writeInFolder(folder: string, name: string, text: string | Buffer): boolean {
  const real = realOr(folder);
  if (!isAllowedFolder(real)) return false;
  const tmp = path.join(real, `.${name}.${crypto.randomBytes(8).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
  let ok = false;
  try {
    const where = fdPath(fd);
    if (where !== null && path.dirname(where) !== real) throw new PublishError('The app folder moved while Kriya wrote to it: refused.', 409);
    fs.writeFileSync(fd, text);
    ok = true;
  } finally {
    fs.closeSync(fd);
    if (!ok) fs.rmSync(tmp, { force: true });
  }
  fs.renameSync(tmp, path.join(real, name));
  return true;
}

const httpUrl = (v: unknown): string | null => (typeof v === 'string' && /^https?:\/\/[^\s]+$/i.test(v) ? v : null);

function allowedRoots(): string[] {
  return [
    path.join(paths.master, 'drafts'),
    paths.workspaces,
    paths.uploads,
    paths.public,
    paths.userTools,
    paths.canvas,
  ].map((p) => path.resolve(p));
}

function protectedRoots(): string[] {
  const home = os.homedir();
  return [
    path.join(paths.home, '.one'),
    paths.state,
    paths.memory,
    paths.skills,
    paths.skillsPlugin,
    path.join(paths.home, 'tool-data'),
    REPO,
    path.join(home, '.ssh'),
    path.join(home, '.claude'),
    path.join(home, '.codex'),
    path.join(home, '.gemini'),
    path.join(home, '.kriya-host'),
    path.join(home, '.config'),
  ].map((p) => path.resolve(p));
}

/**
 * Is `real` a protected folder, in one, or around one? The top of a drive itself is refused, but is no entry in the list:
 * on Windows '/' resolves to C:\\, and then every folder there counted as protected.
 */
export function inProtected(real: string, roots: string[], pm: path.PlatformPath = path): boolean {
  const under = (child: string, parent: string) => child.startsWith(parent.endsWith(pm.sep) ? parent : parent + pm.sep);
  return pm.parse(real).root === real || roots.some((r) => real === r || under(real, r) || under(r, real));
}

export function isAllowedFolder(dir: string): boolean {
  if (!dir || !path.isAbsolute(dir) || dir.split(/[\\/]+/).includes('..')) return false;
  const real = realOr(dir);
  if (inProtected(real, protectedRoots().map(realOr))) return false;
  return allowedRoots().some((r) => {
    const rReal = realOr(r);
    return inside(real, rReal) || real === rReal;
  });
}

export interface ScannedFolder {
  folder: string;
  files: fb.DeployFileEntry[];
  fileCount: number;
  totalBytes: number;
  sampleFiles: string[];
  moreFiles: boolean;
  fingerprint: string;
  rulesPath: string | null;
  rulesSource: string | null;
  /** The server for AI agents, when the app has one. */
  agents: agentServer.AgentSource | null;
}

export const fmtBytes = (b: number) =>
  b < 1024 ? `${b} B` : b < 1024 ** 2 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 ** 2).toFixed(2)} MB`;

/** appdesk.ts: what a web app needs to be put on a desktop is added to what goes online, not to the folder. */
export const deployHooks: { files?: (folder: string, files: fb.DeployFileEntry[]) => fb.DeployFileEntry[] } = {};

/** Validate and scan an app folder before planning or deploying. Refuses traversal, protected paths, symlinks out, secret files, and excludes app.json metadata. */
export function scanDeployFolder(rawFolder: string, rulesOverride?: string, withAgents = false): ScannedFolder {
  if (typeof rawFolder !== 'string' || !rawFolder.trim() || rawFolder.includes('\0')) {
    throw new PublishError('Give the absolute path of the app folder to publish.');
  }
  if (!path.isAbsolute(rawFolder)) throw new PublishError(`${rawFolder}: give an absolute path.`);
  if (rawFolder.split(/[\\/]+/).includes('..')) {
    throw new PublishError(`${rawFolder}: paths with ".." are refused.`);
  }
  const lex = path.resolve(rawFolder);
  let st: fs.Stats;
  try {
    st = fs.lstatSync(lex);
  } catch {
    throw new PublishError(`${rawFolder}: folder not found.`, 404);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new PublishError(`${rawFolder}: must be a real folder (not a symlink or file).`);
  }
  const real = realOr(lex);
  if (path.parse(real).root === real) throw new PublishError(`${rawFolder}: root folder is refused.`, 403);
  if (inProtected(real, protectedRoots().map(realOr))) {
    throw new PublishError(`${rawFolder}: protected folder is refused (secrets, state, memory, skills, and system folders are never published).`, 403);
  }
  const inAllowed = allowedRoots().some((r) => {
    const rReal = realOr(r);
    return inside(real, rReal) || real === rReal;
  });
  if (!inAllowed) {
    throw new PublishError(`${rawFolder}: outside the assistant workspace (publish from workspaces/, drafts/, public/, or tools/).`, 403);
  }

  let entries: fb.DeployFileEntry[] = [];
  let totalBytes = 0;
  const hash = crypto.createHash('sha256');
  const queue = [''];

  while (queue.length) {
    const rel = queue.shift()!;
    const cur = rel ? path.join(real, rel) : real;
    const dirents = fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      const childRel = rel ? `${rel}/${d.name}` : d.name;
      const childAbs = path.join(real, childRel);
      const cst = fs.lstatSync(childAbs);
      if (cst.isSymbolicLink()) {
        const dest = realOr(childAbs);
        if (!inside(dest, real)) {
          throw new PublishError(`Refused: "${childRel}" is a symlink pointing outside the app folder.`, 403);
        }
        continue;
      }
      if (cst.isDirectory()) {
        if (SKIP_DIRS.has(d.name) || (withAgents && childRel === 'agents')) continue;
        queue.push(childRel);
        continue;
      }
      if (!cst.isFile()) continue;
      if (SKIP_FILES.has(d.name)) continue;
      if (SECRET_FILE_RE.test(d.name)) {
        throw new PublishError(`Refused: "${childRel}" looks like a secret or private key file. Remove it from the publish folder before deploying.`, 400);
      }
      if (CONFIG_NOT_HOSTED.has(childRel)) continue;

      if (entries.length >= MAX_FILES) {
        throw new PublishError(`Too many files to publish (limit is ${MAX_FILES} files).`);
      }
      if (totalBytes + cst.size > MAX_TOTAL_BYTES) {
        throw new PublishError(`App folder is larger than ${fmtBytes(MAX_TOTAL_BYTES)}. Remove large unused assets first.`);
      }
      // Read once, without following a link, and kept: the deploy uploads these very bytes (dev.6 review, P2).
      const data = readInside(childAbs, real);
      totalBytes += data.length;
      if (totalBytes > MAX_TOTAL_BYTES) {
        throw new PublishError(`App folder is larger than ${fmtBytes(MAX_TOTAL_BYTES)}. Remove large unused assets first.`);
      }
      const webPath = `/${childRel.split(path.sep).join('/')}`;
      const fileHash = crypto.createHash('sha256').update(data).digest('hex');
      hash.update(`${webPath}:${fileHash}\n`);
      entries.push({ webPath, absPath: childAbs, data });
    }
  }

  if (!entries.some((e) => e.webPath === '/index.html')) {
    throw new PublishError(`No index.html found in ${real}. Firebase Hosting needs an index.html at the root of the publish folder.`);
  }

  const read = entries;
  entries = deployHooks.files?.(real, read) ?? read;
  for (const e of entries) {
    if (read.includes(e)) continue;
    const data = e.data!;
    totalBytes += data.length - (read.find((x) => x.webPath === e.webPath)?.data?.length ?? 0);
    hash.update(`${e.webPath}:${crypto.createHash('sha256').update(data).digest('hex')}\n`);
  }

  let rulesPath: string | null = null;
  let rulesSource: string | null = null;
  if (rulesOverride) {
    if (!path.isAbsolute(rulesOverride) || rulesOverride.split(/[\\/]+/).includes('..')) {
      throw new PublishError('rules_file must be a clean absolute path inside the app folder.');
    }
    const rReal = realOr(rulesOverride);
    if (!inside(rReal, real)) throw new PublishError('rules_file must live inside the app folder.', 403);
    if (!fs.existsSync(rReal)) throw new PublishError(`Rules file not found: ${rulesOverride}`, 404);
    rulesPath = rReal;
    rulesSource = readInside(rReal, real).toString('utf8');
  } else {
    const candidate = path.join(real, 'firestore.rules');
    if (fs.existsSync(candidate) && fs.lstatSync(candidate).isFile()) {
      rulesPath = candidate;
      rulesSource = readInside(candidate, real).toString('utf8');
    }
  }
  if (rulesSource !== null) {
    hash.update(`__firestore_rules__:${crypto.createHash('sha256').update(rulesSource).digest('hex')}\n`);
  }

  const agents = withAgents ? agentServer.source(readTextInside(real, agentServer.VERBS, 200_000), entries.map((e) => e.webPath)) : null;
  if (agents) hash.update(`__agents__:${agents.digest}\n`);

  const sampleFiles = entries.slice(0, 12).map((e) => e.webPath.replace(/^\//, ''));
  return {
    folder: real,
    files: entries,
    fileCount: entries.length,
    totalBytes,
    sampleFiles,
    moreFiles: entries.length > sampleFiles.length,
    fingerprint: hash.digest('hex'),
    rulesPath,
    rulesSource,
    agents,
  };
}

/** The rules of a project belong to all its apps: once one of them lets AI agents in, none may open what people allowed. */
const checkRules = (s: PublishState, projectId: string, src: string) =>
  rules.checkFirestoreRules(src, Object.values(s.apps).some((x) => x.agents && x.projectId === projectId) ? agentServer.COLLECTION : undefined);

// ---------------------------------------------------------------- per-app record storage (app.json / tool manifest.json)

function persistAppToFolder(app: AppRecord) {
  if (!app.folder || !isAllowedFolder(app.folder)) return;
  try {
    const real = realOr(app.folder);
    if (!fs.statSync(real).isDirectory()) return;
    const m = readJsonInside(real, 'manifest.json');
    if (m && typeof m === 'object' && !Array.isArray(m)) {
      // Kriya tool: store choices/publish state cleanly inside manifest.json under "publish"
      m.publish = {
        id: app.id,
        stack: app.stack,
        tier: app.tier,
        publishable: app.publishable,
        provider: app.provider,
        wizard: app.wizard,
        ...agentServer.keep(app),
        projectId: app.projectId || undefined,
        siteId: app.siteId || undefined,
        liveUrl: app.liveUrl || undefined,
        lastDeployAt: app.lastDeployAt || undefined,
        updatedAt: app.updatedAt,
      };
      writeInFolder(real, 'manifest.json', JSON.stringify(m, null, 2) + '\n');
      return;
    }
    writeInFolder(real, 'app.json', JSON.stringify(app, null, 2) + '\n');
  } catch {
    // Non-fatal when the app folder is read-only to the server user (still mirrored in .one/publish.json)
  }
}

function readAppFromFolder(folder: string): AppRecord | null {
  if (!folder || !isAllowedFolder(folder)) return null;
  try {
    const real = realOr(folder);
    const raw = readJsonInside(real, 'app.json');
    if (raw && typeof raw === 'object' && typeof raw.id === 'string' && APP_ID_RE.test(raw.id) && typeof raw.stack === 'string') {
        const stack = rules.stackById(raw.stack);
        return {
          schema: 1,
          id: raw.id,
          title: String(raw.title || raw.id).slice(0, 80),
          folder: real,
          toolSlug: typeof raw.toolSlug === 'string' ? raw.toolSlug : null,
          itemId: typeof raw.itemId === 'string' ? raw.itemId : null,
          wizard: raw.wizard ?? null,
          stack: stack?.id ?? 'static-hosting',
          tier: raw.tier ?? stack?.tier ?? null,
          publishable: typeof raw.publishable === 'boolean' ? raw.publishable : Boolean(stack?.publishable),
          provider: raw.provider ?? stack?.provider ?? null,
          projectId: String(raw.projectId ?? ''),
          siteId: String(raw.siteId ?? ''),
          firebaseConfig: raw.firebaseConfig ?? null,
          provisionIntent: raw.provisionIntent ?? null,
          provision: raw.provision ?? null,
          liveUrl: httpUrl(raw.liveUrl),
          previewUrl: httpUrl(raw.previewUrl),
          lastPreviewError: raw.lastPreviewError ?? null,
          lastDeployAt: typeof raw.lastDeployAt === 'string' ? raw.lastDeployAt : null,
          currentVersion: typeof raw.currentVersion === 'string' ? raw.currentVersion : null,
          fileCount: Number(raw.fileCount ?? 0),
          totalBytes: Number(raw.totalBytes ?? 0),
          rulesChecked: Boolean(raw.rulesChecked),
          rulesSummary: typeof raw.rulesSummary === 'string' ? raw.rulesSummary : null,
          rulesRelease: raw.rulesRelease ?? null,
          releases: Array.isArray(raw.releases) ? raw.releases : [],
          deployTarget: raw.deployTarget === 'firebase' || raw.deployTarget === 'emulator' ? raw.deployTarget : null,
          ...agentServer.keep({ agents: agentServer.readRecord(raw.agents) }),
          createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now(),
          updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now(),
        };
    }
    const m = readJsonInside(real, 'manifest.json');
    {
      const p = m?.publish;
      if (p && typeof p === 'object' && typeof p.stack === 'string') {
        const stack = rules.stackById(p.stack);
        return {
          schema: 1,
          id: String(p.id || m.slug || path.basename(real)),
          title: String(m.name || m.slug || path.basename(real)).slice(0, 80),
          folder: real,
          toolSlug: String(m.slug || path.basename(real)),
          itemId: null,
          wizard: p.wizard ?? null,
          stack: stack?.id ?? 'kriya-tool',
          tier: p.tier ?? stack?.tier ?? 'T3',
          publishable: typeof p.publishable === 'boolean' ? p.publishable : Boolean(stack?.publishable),
          provider: p.provider ?? stack?.provider ?? 'kriya-one',
          projectId: String(p.projectId ?? ''),
          siteId: String(p.siteId ?? ''),
          liveUrl: httpUrl(p.liveUrl),
          previewUrl: null,
          lastDeployAt: typeof p.lastDeployAt === 'string' ? p.lastDeployAt : null,
          currentVersion: null,
          fileCount: 0,
          totalBytes: 0,
          rulesChecked: false,
          rulesSummary: null,
          rulesRelease: null,
          releases: [],
          deployTarget: null,
          ...agentServer.keep({ agents: agentServer.readRecord(p.agents) }),
          createdAt: typeof p.updatedAt === 'string' ? p.updatedAt : now(),
          updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : now(),
        };
      }
    }
  } catch {}
  return null;
}

function saveApp(s: PublishState, app: AppRecord) {
  app.updatedAt = now();
  s.apps[app.id] = app;
  persistAppToFolder(app);
  writeState(s);
}

/** Find an app record by app_id (reading live app.json/manifest.json if newer or not yet indexed). */
export function getApp(appId: string): AppRecord | null {
  const s = readState();
  const id = String(appId ?? '').trim().toLowerCase();
  if (!APP_ID_RE.test(id)) return null;
  const indexed = s.apps[id] ?? null;
  if (indexed) {
    if (indexed.folder) {
      const disk = readAppFromFolder(indexed.folder);
      if (disk && disk.updatedAt > indexed.updatedAt) return { ...indexed, ...disk };
    }
    return indexed;
  }
  // Check if a workspace folder or user tool matches by slug
  for (const cand of [path.join(paths.workspaces, id), path.join(paths.master, 'drafts', id), path.join(paths.userTools, id)]) {
    const disk = readAppFromFolder(cand);
    if (disk && disk.id === id) return disk;
  }
  return null;
}

/** Resolve the per-app record belonging to a canvas item (returns null for wizard pages or unrelated canvas pages). */
export function appForCanvasItem(item: CanvasItem): AppRecord | null {
  const s = readState();
  if (s.wizards[item.id] || item.state?.kind === 'app-wizard') return null;

  if (item.kind === 'tool' && item.tool) {
    const byTool = Object.values(s.apps).find((a) => a.toolSlug === item.tool || a.id === item.tool);
    if (byTool) return byTool;
    const t = getTool(item.tool);
    if (t) {
      const fromDisk = readAppFromFolder(t.dir);
      if (fromDisk) return fromDisk;
    }
    return null;
  }

  // Match canvas page by linked itemId or current version source folder
  const byItem = Object.values(s.apps).find((a) => a.itemId === item.id);
  if (byItem) return byItem;

  const ver = item.versions.find((v) => v.n === item.current) ?? item.versions.at(-1);
  if (ver?.source) {
    const srcReal = realOr(ver.source);
    const byFolder = Object.values(s.apps).find((a) => a.folder && realOr(a.folder) === srcReal);
    if (byFolder) return byFolder;
    const fromDisk = readAppFromFolder(srcReal);
    if (fromDisk) return fromDisk;
  }
  return null;
}

// ---------------------------------------------------------------- New App Wizard (on the canvas)

export interface WizardCloudProject {
  projectId: string;
  displayName: string;
  sites: Array<{ siteId: string; defaultUrl: string; type: string }>;
}

export function openAppWizard(
  a: {
    title: string;
    app_id?: string;
    description?: string;
    folder?: string;
    defaults?: Partial<rules.AppWizardAnswers>;
    agents?: boolean;
  },
  cloudProjects?: WizardCloudProject[],
) {
  const title = String(a.title ?? '').trim().slice(0, 80);
  if (!title) throw new PublishError('Give a short title for the new app (for example "Daily Calorie Counter").');
  if (a.folder && !isAllowedFolder(a.folder)) {
    throw new PublishError(`${a.folder}: an app folder must be inside the assistant workspace (workspaces/, drafts/, public/ or tools/).`, 403);
  }
  const appId = a.app_id ? cleanAppId(a.app_id) : slugifyAppId(title);
  const s = readState();

  const desc = String(a.description ?? '').trim();
  const analysis = rules.analyzeAppDescription(desc || title);
  const mergedDefaults: Partial<rules.AppWizardAnswers> = { ...analysis.inferred, ...(a.defaults ?? {}) };
  const proposal = rules.recommendAppStack(mergedDefaults, { description: desc || title, agents: a.agents });

  const projects: WizardCloudProject[] = Array.isArray(cloudProjects)
    ? cloudProjects
    : s.provider.defaultProjectId
      ? [{ projectId: s.provider.defaultProjectId, displayName: s.provider.defaultProjectId, sites: [] }]
      : [];

  const html = renderAppWizardHtml({
    appId,
    title,
    description: desc || undefined,
    defaults: mergedDefaults,
    analysis,
    agents: a.agents,
    providerConnected: s.provider.connected,
    providerMode: s.provider.mode,
    providerAccount: s.provider.account,
    defaultProjectId: s.provider.defaultProjectId,
    projects,
  });

  const shown = canvas.showPage({ title: `New app: ${title}`, html, focus: true });
  canvas.setState(shown.item_id, { kind: 'app-wizard', phase: 'questions', appId, title }, 'agent', false);

  s.wizards[shown.item_id] = {
    appId,
    title,
    folder: a.folder ? path.resolve(a.folder) : '',
    ...(a.agents ? { agents: true } : {}),
    createdAt: now(),
  };
  writeState(s);

  return {
    ok: true,
    app_id: appId,
    item_id: shown.item_id,
    url: shown.url,
    title,
    analysis,
    proposal,
    /** If it becomes a Kriya tool: its manifest's `window`, a first guess. */
    window: suggestWindow(`${title} ${desc}`),
    live_note: 'Required: the open app follows what you change and you can work it (UPA.onData, UPA.onState, UPA.setState: the canvas-app skill, "Live both ways"). canvas_check checks it.',
    window_note: `If it is built as a Kriya tool, put this into its manifest.json. ${windowRule(suggestWindow(`${title} ${desc}`))}`,
    projects: projects.map((p) => ({ projectId: p.projectId, displayName: p.displayName, sites: p.sites.map((x) => x.siteId) })),
    note:
      analysis.remainingQuestions.length > 0
        ? `The New App Wizard is open on the canvas. Kriya inferred ${Object.keys(analysis.inferred).length} answer(s) from the description and asks only the remaining ${analysis.remainingQuestions.length} (${analysis.remainingQuestions.join(', ')}). End your turn and let the user accept or adjust the proposal.`
        : 'The New App Wizard is open on the canvas with all choices inferred from the description and the proposal ready to accept or adjust. End your turn and wait for their click.',
  };
}

/** Async wrapper used by the `app_wizard` MCP verb: best-effort fetches connected Firebase projects & Hosting sites before rendering the wizard. */
export async function openAppWizardWithCloud(a: {
  title: string;
  app_id?: string;
  description?: string;
  folder?: string;
  defaults?: Partial<rules.AppWizardAnswers>;
  agents?: boolean;
}) {
  const s = readState();
  const cloudProjects: WizardCloudProject[] = [];
  if (s.provider.connected) {
    try {
      const token = await getAccessToken();
      const bases = apiBases();
      let listed: Array<{ projectId: string; displayName: string }> = [];
      try {
        listed = await fb.listProjects(token, bases);
      } catch {
        // Service accounts often lack firebase.projects.list; fall back to defaultProjectId
      }
      if (s.provider.defaultProjectId && !listed.some((p) => p.projectId === s.provider.defaultProjectId)) {
        listed.unshift({ projectId: s.provider.defaultProjectId, displayName: s.provider.defaultProjectId });
      }
      const top = listed.slice(0, 6);
      await Promise.all(
        top.map(async (proj) => {
          let sites: Array<{ siteId: string; defaultUrl: string; type: string }> = [];
          try {
            sites = await fb.listSites(token, proj.projectId, bases);
          } catch {}
          cloudProjects.push({ projectId: proj.projectId, displayName: proj.displayName, sites });
        }),
      );
      // Preserve order: defaultProjectId first
      cloudProjects.sort((x, y) => {
        if (x.projectId === s.provider.defaultProjectId) return -1;
        if (y.projectId === s.provider.defaultProjectId) return 1;
        return x.projectId.localeCompare(y.projectId);
      });
    } catch {
      if (s.provider.defaultProjectId) {
        cloudProjects.push({ projectId: s.provider.defaultProjectId, displayName: s.provider.defaultProjectId, sites: [] });
      }
    }
  }
  return openAppWizard(a, cloudProjects);
}

export function acceptAppWizard(a: {
  app_id: string;
  title?: string;
  answers: Partial<rules.AppWizardAnswers>;
  chosen_stack?: rules.StackId;
  folder?: string;
  project_id?: string;
  site_id?: string;
  project_mode?: 'existing' | 'create';
  display_name?: string;
  create_site?: boolean;
  enable_firestore?: boolean;
  firestore_location?: string;
  create_web_app?: boolean;
  enable_auth?: boolean;
  auth_providers?: fb.AuthProviderName[];
  item_id?: string;
  tool_slug?: string;
  /** The tick "AI agents can use this app". Left out: as it was. */
  agents?: boolean;
}): AppRecord {
  const id = cleanAppId(a.app_id);
  const proposal = rules.recommendAppStack(a.answers, { agents: a.agents });
  const chosenId = a.chosen_stack || proposal.recommended.id;
  const chosen = rules.stackById(chosenId);
  if (!chosen) throw new PublishError(`Unknown stack "${chosenId}".`);
  if (chosen.status !== 'ready') {
    throw new PublishError(`${chosen.name} is coming soon. Pick one of the ready options (e.g. Web app + Firestore + Google sign-in, Browser-only web app, or Kriya tool) to start building today.`);
  }

  if (a.agents && chosen.id !== 'web-firestore-auth') throw new PublishError(`AI agents can use an app only when it keeps its data in Firestore with Google sign-in, not as ${chosen.name}.`);

  // dev.6 review: an app's folder is one the assistant may publish from (workspaces, drafts, tools…), never .one/ or /.
  if (a.folder && !isAllowedFolder(a.folder)) {
    throw new PublishError(`${a.folder}: an app folder must be inside the assistant workspace (workspaces/, drafts/, public/ or tools/), never a protected folder.`, 403);
  }
  const s = readState();
  const existing = s.apps[id];
  const folder = a.folder ? realOr(a.folder) : existing?.folder || (chosen.id === 'kriya-tool' ? path.join(paths.userTools, id) : path.join(paths.workspaces, id));
  const projectId = chosen.publishable ? String(a.project_id ?? existing?.projectId ?? s.provider.defaultProjectId ?? '').trim() : '';
  // Ashwin 2a: never silently default siteId to an unrelated non-existent app slug when projectId is set.
  const rawSite = a.site_id !== undefined ? String(a.site_id).trim() : '';
  const siteId = chosen.publishable ? (rawSite || existing?.siteId || projectId || id) : '';
  if (projectId && !fb.validProjectId(projectId)) {
    throw new PublishError(`Invalid Firebase project_id "${projectId}".`);
  }
  if (siteId && !fb.validSiteId(siteId)) {
    throw new PublishError(`Invalid Firebase Hosting site_id "${siteId}".`);
  }

  // Ashwin 2b: create the app workspace folder immediately on wizard accept so /agent/workspaces/<slug> + app.json exist on disk right away.
  if (isAllowedFolder(folder)) {
    try {
      fs.mkdirSync(folder, { recursive: true, mode: 0o775 });
      if (fb.splitUser()) {
        try {
          fs.chmodSync(folder, 0o775);
        } catch {}
      }
    } catch {}
  }

  if (a.agents && isAllowedFolder(folder)) agentServer.place(realOr(folder), writeInFolder);

  const projectMode: 'existing' | 'create' = a.project_mode === 'create' ? 'create' : 'existing';
  const isT2 = chosen.tier === 'T2';
  const wantsProvision =
    chosen.publishable &&
    Boolean(projectId) &&
    (projectMode === 'create' || Boolean(a.create_site) || Boolean(a.enable_firestore) || Boolean(a.create_web_app) || Boolean(a.enable_auth));
  const rawFirestoreLocation = String(a.firestore_location || 'asia-south1').trim().toLowerCase();
  const safeFirestoreLocation = fb.validFirestoreLocation(rawFirestoreLocation) ? rawFirestoreLocation : 'asia-south1';
  const validAuthProvider = (v: unknown): v is fb.AuthProviderName =>
    v === 'email' || v === 'password' || v === 'email-password' || v === 'anonymous' || v === 'google';
  const cleanAuthProviders = Array.isArray(a.auth_providers) ? a.auth_providers.filter(validAuthProvider) : [];
  const provisionIntent: ProvisionIntent | null = wantsProvision
    ? {
        projectMode,
        projectId,
        displayName: String(a.display_name || a.title || existing?.title || id).trim().slice(0, 30),
        siteId: siteId || projectId,
        createSite: projectMode === 'create' ? a.create_site !== false : Boolean(a.create_site),
        enableFirestore: a.enable_firestore !== undefined ? Boolean(a.enable_firestore) : projectMode === 'create' && isT2,
        firestoreLocation: safeFirestoreLocation,
        createWebApp: a.create_web_app !== undefined ? Boolean(a.create_web_app) : projectMode === 'create' || isT2,
        enableAuth: a.enable_auth !== undefined ? Boolean(a.enable_auth) : projectMode === 'create' && isT2,
        authProviders: cleanAuthProviders.length ? cleanAuthProviders : isT2 ? ['google'] : [],
        status: 'pending',
      }
    : existing?.provisionIntent ?? null;

  const ts = now();
  const app: AppRecord = {
    schema: 1,
    id,
    title: String(a.title || existing?.title || id).trim().slice(0, 80),
    folder: realOr(folder),
    toolSlug: a.tool_slug ?? existing?.toolSlug ?? (chosen.id === 'kriya-tool' ? id : null),
    itemId: a.item_id ?? existing?.itemId ?? null,
    wizard: {
      answers: proposal.answers,
      proposedStack: proposal.recommended.id,
      chosenStack: chosen.id,
      acceptedAt: ts,
    },
    stack: chosen.id,
    tier: chosen.tier,
    publishable: chosen.publishable,
    provider: chosen.provider,
    projectId,
    siteId,
    firebaseConfig: existing?.firebaseConfig ?? null,
    provisionIntent,
    provision: existing?.provision ?? null,
    liveUrl: existing?.liveUrl ?? null,
    previewUrl: existing?.previewUrl ?? null,
    lastPreviewError: existing?.lastPreviewError ?? null,
    lastDeployAt: existing?.lastDeployAt ?? null,
    currentVersion: existing?.currentVersion ?? null,
    fileCount: existing?.fileCount ?? 0,
    totalBytes: existing?.totalBytes ?? 0,
    rulesChecked: existing?.rulesChecked ?? false,
    rulesSummary: existing?.rulesSummary ?? null,
    rulesRelease: existing?.rulesRelease ?? null,
    releases: existing?.releases ?? [],
    deployTarget: existing?.deployTarget ?? null,
    ...(a.agents === false ? {} : agentServer.keep(a.agents ? { agents: existing?.agents ?? {} } : existing)),
    createdAt: existing?.createdAt ?? ts,
    updatedAt: ts,
  };

  saveApp(s, app);
  return app;
}

export function updateAppConfig(appId: string, b: { projectId?: unknown; siteId?: unknown; title?: unknown; folder?: unknown }): AppRecord {
  const s = readState();
  const id = cleanAppId(appId);
  const app = s.apps[id] ?? getApp(id);
  if (!app) throw new PublishError(`Unknown app "${appId}".`, 404);

  const projectId = b.projectId !== undefined ? String(b.projectId).trim() : app.projectId;
  const siteId = b.siteId !== undefined ? String(b.siteId).trim() || projectId : app.siteId;
  if (projectId && !fb.validProjectId(projectId)) {
    throw new PublishError('Project ID must be 6–30 lowercase letters, digits, or hyphens, starting with a letter and ending with a letter or digit.');
  }
  if (siteId && !fb.validSiteId(siteId)) {
    throw new PublishError('Site ID must be lowercase letters, digits, or hyphens.');
  }
  app.projectId = projectId;
  app.siteId = siteId;
  if (typeof b.title === 'string' && b.title.trim()) app.title = b.title.trim().slice(0, 80);
  if (typeof b.folder === 'string' && b.folder.trim() && isAllowedFolder(b.folder)) app.folder = realOr(b.folder);
  saveApp(s, app);
  return app;
}

// ---------------------------------------------------------------- Settings → Accounts → Firebase / Google Cloud auth

export function accountView(): AccountView {
  const s = readState();
  return { ...s.provider };
}

export async function startAuth(opts: { firebaseBin?: string } = {}): Promise<AccountView> {
  const s = readState();
  try {
    const started = await fb.startFirebaseLogin({ firebaseHome: firebaseHomeDir(), firebaseBin: opts.firebaseBin });
    s.provider.loginFlow = {
      status: 'waiting-code',
      sessionId: started.sessionId,
      url: started.url,
      startedAt: now(),
    };
    writeState(s);
    return accountView();
  } catch (e) {
    if (e instanceof fb.PublishFirebaseError) throw new PublishError(e.message, e.status);
    throw e;
  }
}

export async function finishAuth(code: string, opts: { firebaseBin?: string } = {}): Promise<AccountView> {
  const s = readState();
  try {
    const res = await fb.finishFirebaseLogin(code, { firebaseHome: firebaseHomeDir(), firebaseBin: opts.firebaseBin });
    await writeSecret({
      kind: 'oauth',
      account: res.account,
      accessToken: res.accessToken,
      refreshToken: res.refreshToken,
      expiresAt: res.expiresAt,
    });
    tokenCache = { key: `oauth:${res.account}`, token: res.accessToken, expiresAt: res.expiresAt };
    s.provider.connected = true;
    s.provider.mode = 'oauth';
    s.provider.account = res.account;
    s.provider.connectedAt = now();
    s.provider.loginFlow = null;
    writeState(s);
    return accountView();
  } catch (e) {
    if (e instanceof fb.PublishFirebaseError) throw new PublishError(e.message, e.status);
    throw e;
  }
}

export function cancelAuth(): AccountView {
  fb.cancelFirebaseLogin();
  const s = readState();
  s.provider.loginFlow = null;
  writeState(s);
  return accountView();
}

export async function saveServiceAccount(rawJson: string): Promise<AccountView> {
  let sa: fb.ServiceAccountJson;
  try {
    sa = fb.validateServiceAccount(rawJson);
  } catch (e) {
    throw new PublishError((e as Error).message, e instanceof fb.PublishFirebaseError ? e.status : 400);
  }
  let minted: { accessToken: string; expiresAt: number };
  try {
    minted = await fb.mintServiceAccountToken(sa, { oauthUrl: apiBases().oauth });
  } catch (e) {
    throw new PublishError((e as Error).message, e instanceof fb.PublishFirebaseError ? e.status : 401);
  }
  await writeSecret({ kind: 'service-account', sa });
  tokenCache = { key: `sa:${sa.client_email}`, token: minted.accessToken, expiresAt: minted.expiresAt };
  const s = readState();
  s.provider.connected = true;
  s.provider.mode = 'service-account';
  s.provider.account = sa.client_email;
  s.provider.defaultProjectId = sa.project_id;
  s.provider.connectedAt = now();
  s.provider.loginFlow = null;
  writeState(s);
  return accountView();
}

export function disconnectAuth(): AccountView {
  clearSecrets();
  const s = readState();
  s.provider.connected = false;
  s.provider.mode = null;
  s.provider.account = null;
  s.provider.defaultProjectId = '';
  s.provider.connectedAt = null;
  s.provider.loginFlow = null;
  writeState(s);
  return accountView();
}

// ---------------------------------------------------------------- per-app plan → preview → approval → live/emulator → rollback

export function createPlan(a: {
  app_id?: string;
  folder?: string;
  tier?: string;
  project_id?: string;
  site_id?: string;
  title?: string;
  rules_file?: string;
  item_id?: string;
  target?: 'firebase' | 'emulator';
}) {
  const s = readState();
  let app: AppRecord | null = null;
  if (a.app_id) {
    app = getApp(cleanAppId(a.app_id));
  } else if (a.folder) {
    const fReal = realOr(a.folder);
    app = Object.values(s.apps).find((x) => x.folder && realOr(x.folder) === fReal) ?? readAppFromFolder(fReal);
  }

  if (app && !app.publishable) {
    const stackName = rules.stackById(app.stack)?.name || app.stack;
    throw new PublishError(
      `App "${app.id}" is set up as ${stackName} and is not publishable. Run app_wizard if you want to switch it to a Firebase Hosting web app.`,
      400,
    );
  }

  const folder = a.folder || app?.folder || '';
  if (!folder) {
    throw new PublishError('Give either app_id (for an app configured with app_wizard) or the absolute folder path.');
  }

  const tierId = (a.tier || app?.tier || 'T1').toUpperCase();
  const tierSpec = rules.tierById(tierId);
  if (!tierSpec) throw new PublishError(`Unknown tier "${a.tier}". Supported right now: T1 (Firebase Hosting) and T2 (Hosting + Firestore + Google sign-in).`);
  if (tierSpec.status !== 'ready') {
    throw new PublishError(`${tierSpec.short} is coming in a future update. Right now you can publish with T1 (Firebase Hosting) or T2 (Hosting + Firestore + Google sign-in).`, 400);
  }

  const target: 'firebase' | 'emulator' = a.target === 'emulator' ? 'emulator' : 'firebase';
  const appId = app?.id ?? (a.app_id ? cleanAppId(a.app_id) : slugifyAppId(a.title || path.basename(folder)));
  const projectId = (a.project_id || app?.projectId || s.provider.defaultProjectId || (target === 'emulator' ? `demo-${appId}` : '')).trim();
  const siteId = (a.site_id || app?.siteId || (target === 'emulator' ? appId : projectId)).trim();

  if (!projectId) {
    throw new PublishError(`No Firebase project ID set for "${appId}". Set it in this app’s Publish / Status panel (or pass project_id).`);
  }
  if (!fb.validProjectId(projectId)) throw new PublishError(`Invalid Firebase project_id "${projectId}".`);
  if (!fb.validSiteId(siteId)) throw new PublishError(`Invalid Firebase Hosting site_id "${siteId}".`);

  if (app?.agents && tierId !== 'T2') throw new PublishError('AI agents can use an app only when it keeps its data in Firestore with Google sign-in (T2): without that there is nothing they could reach.');
  const scanned = scanDeployFolder(folder, a.rules_file, Boolean(app?.agents));
  let rulesCheck: rules.RulesCheckResult | null = null;
  if (tierId === 'T2') {
    if (!scanned.rulesSource) {
      throw new PublishError(
        'T2 (Hosting + Firestore + Google sign-in) requires a firestore.rules file in the app folder so Kriya can verify there is no open read/write before deploy. ' +
          "Generate safe Google sign-in rules (rules_version = '2'; require request.auth != null) and re-run publish_plan.",
      );
    }
    rulesCheck = checkRules({ ...s, apps: { ...s.apps, ...(app ? { [appId]: { ...app, projectId } } : {}) } }, projectId, scanned.rulesSource);
    if (!rulesCheck.ok) {
      throw new PublishError(`Firestore security rules check failed — deploy blocked:\n${rulesCheck.errors.map((e) => `  · line ${e.line}: ${e.message}`).join('\n')}`);
    }
  }

  const title = String(a.title || app?.title || path.basename(scanned.folder)).trim().slice(0, 80);
  const stack: rules.StackId = app?.stack ?? (tierId === 'T2' ? 'web-firestore-auth' : 'static-hosting');
  const ts = now();

  // Ensure a per-app record exists & is persisted in <folder>/app.json
  const record: AppRecord = {
    schema: 1,
    id: appId,
    title,
    folder: scanned.folder,
    toolSlug: app?.toolSlug ?? null,
    itemId: a.item_id ?? app?.itemId ?? null,
    wizard: app?.wizard ?? null,
    stack,
    tier: tierId as 'T1' | 'T2',
    publishable: true,
    provider: 'firebase-gcp',
    projectId,
    siteId,
    firebaseConfig: app?.firebaseConfig ?? null,
    provisionIntent: app?.provisionIntent ?? null,
    provision: app?.provision ?? null,
    liveUrl: app?.liveUrl ?? null,
    previewUrl: app?.previewUrl ?? null,
    lastPreviewError: app?.lastPreviewError ?? null,
    lastDeployAt: app?.lastDeployAt ?? null,
    currentVersion: app?.currentVersion ?? null,
    fileCount: scanned.fileCount,
    totalBytes: scanned.totalBytes,
    rulesChecked: tierId === 'T2',
    rulesSummary: rulesCheck?.summary ?? app?.rulesSummary ?? null,
    rulesRelease: app?.rulesRelease ?? null,
    releases: app?.releases ?? [],
    deployTarget: app?.deployTarget ?? null,
    ...agentServer.keep(app),
    createdAt: app?.createdAt ?? ts,
    updatedAt: ts,
  };

  const plan: PublishPlan = {
    id: newId('pub'),
    appId,
    title,
    folder: scanned.folder,
    stack,
    tier: tierId as 'T1' | 'T2',
    target,
    projectId,
    siteId,
    itemId: record.itemId,
    fingerprint: scanned.fingerprint,
    fileCount: scanned.fileCount,
    totalBytes: scanned.totalBytes,
    sampleFiles: scanned.sampleFiles,
    moreFiles: scanned.moreFiles,
    rulesPath: scanned.rulesPath,
    rulesCheck,
    preview: null,
    createdAt: ts,
  };

  s.apps[appId] = record;
  s.plans.push(plan);
  persistAppToFolder(record);
  writeState(s);

  return {
    ok: true,
    app_id: appId,
    plan_id: plan.id,
    title: plan.title,
    stack: plan.stack,
    tier: plan.tier,
    target: plan.target,
    provider: 'firebase-gcp',
    project_id: plan.projectId,
    site_id: plan.siteId,
    live_url: target === 'emulator' ? '(local Firebase Hosting emulator)' : `https://${plan.siteId}.web.app`,
    file_count: plan.fileCount,
    total_bytes: plan.totalBytes,
    size: fmtBytes(plan.totalBytes),
    files: plan.sampleFiles,
    more_files: plan.moreFiles,
    rules_check: plan.rulesCheck,
    cost_note: tierSpec.costNote,
    blaze_warning: rules.BLAZE_NOTE,
    next_step: `Run publish_preview({ app_id: "${appId}", plan_id: "${plan.id}"${target === 'emulator' ? ', dry_run: true' : ''} }) to preview first, then publish_deploy({ app_id: "${appId}", plan_id: "${plan.id}" }) to open the approval card.`,
  };
}

/**
 * PUB-PREV1 + WS-PUB1 (c): create a missing Firebase Hosting site in `project_id` (`projects.sites.create`).
 * Handles globally-taken site IDs cleanly by returning a 409 error with free-suffix suggestions.
 */
export async function createSite(a: { project_id?: string; site_id: string; app_id?: string }) {
  const s = readState();
  const app = a.app_id ? getApp(cleanAppId(a.app_id)) : null;
  const projectId = String(a.project_id || app?.projectId || s.provider.defaultProjectId || '').trim();
  const siteId = String(a.site_id || app?.siteId || '').trim();
  if (!projectId) {
    throw new PublishError('No Firebase project_id provided or configured. Pass project_id to create a Hosting site.');
  }
  if (!fb.validProjectId(projectId)) throw new PublishError(`Invalid Firebase project_id "${projectId}".`);
  if (!fb.validSiteId(siteId)) throw new PublishError(`Invalid Firebase Hosting site_id "${siteId}".`);

  const token = await getAccessToken();
  let res: fb.CreateHostingSiteResult;
  try {
    res = await fb.createHostingSite({ token, projectId, siteId, bases: apiBases() });
  } catch (e) {
    if (e instanceof fb.PublishFirebaseError) throw new PublishError(e.message, e.status);
    throw e;
  }

  if (app) {
    app.projectId = projectId;
    app.siteId = res.siteId;
    saveApp(s, app);
  }

  return {
    ok: true,
    project_id: projectId,
    site_id: res.siteId,
    default_url: res.defaultUrl,
    type: res.type,
    created: res.created,
    note: res.created
      ? `Created Firebase Hosting site "${res.siteId}" in project "${projectId}" (${res.defaultUrl}).`
      : `Firebase Hosting site "${res.siteId}" already exists in project "${projectId}" (${res.defaultUrl}).`,
  };
}

function previewErrorHint(err: unknown, plan: PublishPlan): { code?: string; hint: string } {
  if (err instanceof fb.PublishFirebaseError) {
    if (err.code === 'SITE_NOT_FOUND') {
      return {
        code: 'SITE_NOT_FOUND',
        hint: `Hosting site "${plan.siteId}" does not exist in project "${plan.projectId}". Run publish_create_site or re-run publish_preview with create_site: true, or pick an existing site ID in Target config.`,
      };
    }
    if (err.code === 'SITE_ID_TAKEN') {
      return {
        code: 'SITE_ID_TAKEN',
        hint: err.suggestedSiteIds?.length
          ? `Site ID "${plan.siteId}" is globally taken. Pick a free site ID such as "${err.suggestedSiteIds[0]}" in Target config.`
          : 'Site ID is globally taken in Firebase. Pick another site ID in Target config.',
      };
    }
    if (err.status === 402) return { code: 'PLAN_NEEDED', hint: 'The part “AI agents” below shows where to switch the plan.' };
    if (err.status === 401 || err.status === 403) {
      return {
        code: err.status === 401 ? 'AUTH_EXPIRED' : 'PERMISSION_DENIED',
        hint: 'Sign in again under Settings → Accounts → Firebase / Google Cloud, or verify your account has Firebase Hosting permissions on this project.',
      };
    }
  }
  const msg = (err as Error)?.message || '';
  if (/changed after publish_plan/i.test(msg)) {
    return { code: 'FILES_CHANGED', hint: 'App files changed after planning. Run publish_plan again, then retry publish_preview.' };
  }
  if (/firestore.*rules/i.test(msg)) {
    return { code: 'RULES_INVALID', hint: 'Fix firestore.rules (no open read/write, require request.auth != null) and re-run publish_plan.' };
  }
  if (/emulator/i.test(msg)) {
    return { code: 'EMULATOR_FAILED', hint: 'Check that the local Firebase Hosting emulator port is free and index.html is valid, then retry.' };
  }
  return { hint: 'Check project/site target settings and Firebase sign-in, then retry publish_preview.' };
}

function recordPreviewError(s: PublishState, plan: PublishPlan, err: unknown, overrideMessage?: string) {
  const app = s.apps[plan.appId];
  if (!app) return;
  const info = previewErrorHint(err, plan);
  app.lastPreviewError = {
    message: overrideMessage || (err as Error)?.message || String(err),
    ...(info.code ? { code: info.code } : {}),
    hint: info.hint,
    at: now(),
  };
  app.updatedAt = now();
  persistAppToFolder(app);
  writeState(s);
}

export async function runPreview(a: {
  plan_id: string;
  app_id?: string;
  channel_id?: string;
  expires?: string;
  dry_run?: boolean;
  emulator_port?: number;
  create_site?: boolean;
}) {
  const s = readState();
  const plan = s.plans.find((p) => p.id === a.plan_id);
  if (!plan) throw new PublishError(`Unknown publish plan "${a.plan_id}". Run publish_plan first.`, 404);
  if (a.app_id && cleanAppId(a.app_id) !== plan.appId) {
    throw new PublishError(`Plan "${plan.id}" belongs to app "${plan.appId}", not "${a.app_id}".`, 409);
  }

  let scanned: ScannedFolder;
  try {
    scanned = scanDeployFolder(plan.folder, plan.rulesPath ?? undefined, Boolean(s.apps[plan.appId]?.agents));
    if (scanned.fingerprint !== plan.fingerprint) {
      throw new PublishError('Files in the app folder changed after publish_plan. Run publish_plan again before previewing.', 409);
    }
    if (plan.tier === 'T2') {
      const check = checkRules(s, plan.projectId, scanned.rulesSource ?? '');
      if (!check.ok) throw new PublishError(`Firestore security rules check failed: ${check.summary}`);
    }
  } catch (e) {
    recordPreviewError(s, plan, e);
    throw e;
  }

  if (a.dry_run || plan.target === 'emulator') {
    const port = a.emulator_port || 18995;
    const emu = await fb.dryRunHostingEmulator({ files: scanned.files, projectId: plan.projectId, port });
    if (!emu.ok) {
      const err = new PublishError(`Local Hosting emulator dry-run failed: ${emu.error || `HTTP ${emu.status}`}`, 502);
      recordPreviewError(s, plan, err);
      throw err;
    }
    plan.preview = {
      channelId: 'emulator-dry-run',
      url: emu.url,
      versionName: null,
      expiresAt: null,
      dryRun: true,
      at: now(),
    };
    const app = s.apps[plan.appId];
    if (app) {
      app.previewUrl = emu.url;
      app.lastPreviewError = null;
      app.updatedAt = now();
      persistAppToFolder(app);
    }
    writeState(s);
    return {
      ok: true,
      dry_run: true,
      app_id: plan.appId,
      plan_id: plan.id,
      preview_url: emu.url,
      status: emu.status,
      checks: emu.checks,
      note: `Verified locally against the Firebase Hosting emulator (nothing was uploaded to the cloud).${scanned.agents ? ' The server for AI agents is not part of this local try-out.' : ''}`,
    };
  }

  const channelId = (a.channel_id || `preview-${plan.id.slice(-6)}`).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32);
  if (!fb.validChannelId(channelId)) throw new PublishError(`Invalid preview channel_id "${channelId}".`);

  let expiresTtl = '604800s';
  if (a.expires) {
    const m = String(a.expires).trim().match(/^(\d+)([mhd])$/i);
    if (!m) throw new PublishError('expires must look like "12h", "7d", or "30d" (max 30d).');
    const n = Number(m[1]);
    const mult = m[2]!.toLowerCase() === 'm' ? 60 : m[2]!.toLowerCase() === 'h' ? 3600 : 86400;
    const sec = Math.min(30 * 86400, Math.max(300, n * mult));
    expiresTtl = `${sec}s`;
  }

  let token: string;
  try {
    token = await getAccessToken();
  } catch (e) {
    recordPreviewError(s, plan, e);
    throw e;
  }

  let res: fb.HostingDeployResult;
  try {
    if (scanned.agents) {
      const app = s.apps[plan.appId]!;
      const c = { token, projectId: plan.projectId, bases: apiBases() };
      await agentServer.needPlan(c);
      if (app.agents?.project !== plan.projectId || !app.agents.region || !app.firebaseConfig)
        throw new PublishError(`The server for AI agents is not set up in "${plan.projectId}" yet, and nothing was changed. Call publish_provision({ app_id: "${plan.appId}", project_id: "${plan.projectId}", enable_agents: true }): the user approves it once.`, 409);
      // The preview's server uses the database of the live app, and the rules that are online there now.
      const online = await fb.currentFirestoreRules(c);
      if (online && !checkRules(s, plan.projectId, online).ok)
        throw new PublishError(`The Firestore rules that are online in "${plan.projectId}" now are too open for a server that people sign in to. Replace them with the app's firestore.rules (Firebase console, Firestore, Rules), then preview again. Nothing was changed.`, 409);
      try {
        plan.agents = await agentServer.putOnline({ ...c, siteId: plan.siteId, title: plan.title, config: app.firebaseConfig, region: app.agents.region, source: scanned.agents });
      } finally {
        // That took minutes: what others wrote meanwhile stays.
        Object.assign(s, readState());
        s.plans = s.plans.map((x) => (x.id === plan.id ? plan : x));
      }
    }
    res = await fb.deployHosting({
      hostingConfig: agentServer.hostingConfig(plan.agents),
      token,
      projectId: plan.projectId,
      siteId: plan.siteId,
      channelId,
      files: scanned.files,
      expiresTtl,
      message: `Preview: ${plan.title}`,
      createSiteIfMissing: Boolean(a.create_site),
      bases: apiBases(),
    });
  } catch (e) {
    if (e instanceof fb.PublishFirebaseError && e.code === 'SITE_NOT_FOUND') {
      const msg =
        `site ${plan.siteId} doesn't exist in project ${plan.projectId}; create it? ` +
        `Re-run publish_preview with create_site: true (or call publish_create_site({ project_id: "${plan.projectId}", site_id: "${plan.siteId}", app_id: "${plan.appId}" })) to create it.`;
      recordPreviewError(s, plan, e, msg);
      throw new PublishError(msg, 404, 'SITE_NOT_FOUND');
    }
    const msg = (e as Error).message;
    recordPreviewError(s, plan, e, msg);
    throw new PublishError(msg, e instanceof fb.PublishFirebaseError ? e.status : 502);
  }

  plan.preview = {
    channelId,
    url: res.url,
    versionName: res.versionName,
    expiresAt: res.expireTime,
    dryRun: false,
    at: now(),
  };
  const app = s.apps[plan.appId];
  if (app) {
    app.previewUrl = res.url;
    app.lastPreviewError = null;
    app.updatedAt = now();
    persistAppToFolder(app);
  }
  writeState(s);

  return {
    ok: true,
    app_id: plan.appId,
    plan_id: plan.id,
    project_id: plan.projectId,
    site_id: plan.siteId,
    channel_id: channelId,
    preview_url: res.url,
    version_name: res.versionName,
    expires_at: res.expireTime,
    uploaded_files: res.uploadedCount,
    total_files: res.totalFiles,
    next_step: `Share the preview link (${res.url}) with the user. When they are happy, call publish_deploy({ app_id: "${plan.appId}", plan_id: "${plan.id}" }) to open the live-publish approval card.`,
  };
}

// ---------------------------------------------------------------- PUB-PROJ1: Approval-Gated End-to-End Provisioning Orchestrator

const ASKED_PROVISION =
  'Nothing is created in Firebase / Google Cloud until the user clicks Approve on the card. Explain the resources listed on the approval card and end your turn; once approved, call publish_create_project / publish_provision again with the same project_id and approval_id.';
const ASKED_PROVISION_WORKER =
  'Provisioning approval card shown to the owner. End your turn now without calling finish; when the owner approves or declines, Kriya will provision the resources and wake you with the result (never exposing tokens).';

export interface ProvisionRequestArgs {
  app_id?: string;
  project_id: string;
  display_name?: string;
  site_id?: string;
  parent?: string;
  create_project?: boolean;
  create_site?: boolean;
  enable_firestore?: boolean;
  firestore_location?: string;
  create_web_app?: boolean;
  enable_auth?: boolean;
  auth_providers?: fb.AuthProviderName[];
  enable_agents?: boolean;
  approval_id?: string;
}

/**
 * Approval-gated end-to-end Firebase / GCP project & resource provisioning (`publish_create_project` / `publish_provision`).
 * Available to both master and trusted container workers via the same owner approval card & zero-token bridge.
 */
export async function requestProvision(
  a: ProvisionRequestArgs,
  callerSession = 'master',
  callerWorkerId: string | null = null,
) {
  const s = readState();
  const appId = a.app_id ? cleanAppId(a.app_id) : undefined;
  const app = appId ? getApp(appId) : null;
  const projectId = String(a.project_id || app?.projectId || '').trim().toLowerCase();
  if (!projectId) {
    throw new PublishError('Provide project_id (6–30 lowercase letters, digits, or hyphens, starting with a letter).', 400);
  }
  if (!fb.validProjectId(projectId)) {
    throw new PublishError(
      `Invalid Firebase project_id "${projectId}": use 6–30 lowercase letters, digits, or hyphens, starting with a letter and ending with a letter or digit.`,
      400,
    );
  }

  if (a.approval_id) {
    return followUpProvision(a.approval_id, projectId);
  }

  const createProject = a.create_project !== false;
  if (!s.provider.connected) {
    throw new PublishError('Not signed in to Firebase yet. Sign in with Google under Settings → Accounts → Firebase / Google Cloud.', 401);
  }
  if (createProject && s.provider.mode !== 'oauth') {
    throw new PublishError(
      'Creating a new Firebase / Google Cloud project requires Google OAuth ("Sign in with Google" in Settings → Accounts → Firebase / Google Cloud), not a single-project Service Account key. Sign in with Google or choose an existing project.',
      403,
      'SERVICE_ACCOUNT_ONLY',
    );
  }

  const displayName = String(a.display_name || app?.title || projectId).trim().slice(0, 30) || projectId;
  const siteId = String(a.site_id || (createProject ? projectId : app?.siteId || projectId)).trim().toLowerCase();
  if (!fb.validSiteId(siteId)) {
    throw new PublishError(`Invalid Firebase Hosting site_id "${siteId}".`, 400);
  }

  const enableAgents = Boolean(a.enable_agents);
  let plan: agentServer.Plan = 'on';
  if (enableAgents) {
    if (!app?.agents) throw new PublishError('enable_agents needs app_id of an app that was made for AI agents too.', 400);
    if (createProject) throw new PublishError(`${agentServer.PLAN_NEEDED}, and a new project never is. Create the project first, without enable_agents; then the user switches its plan (${agentServer.planLink(projectId)}) and sets a budget alert; then set the server up.`, 409);
    plan = await agentServer.billing({ token: await getAccessToken(), projectId, bases: apiBases() });
    if (plan === 'off') throw new PublishError(agentServer.planOff(projectId), 402);
  }
  const enableFirestore = Boolean(a.enable_firestore) || enableAgents;
  const firestoreLocation = String(a.firestore_location || 'asia-south1').trim().toLowerCase();
  if (enableFirestore && !fb.validFirestoreLocation(firestoreLocation)) {
    throw new PublishError(`Invalid Firestore location "${firestoreLocation}": use a region ID such as "asia-south1" or "us-central1".`, 400);
  }
  const parent = a.parent !== undefined ? String(a.parent).trim() : undefined;
  if (parent && !fb.validGcpParent(parent)) {
    throw new PublishError(`Invalid GCP parent "${parent}": expected "organizations/<id>" or "folders/<id>".`, 400);
  }
  const enableAuth = Boolean(a.enable_auth) || enableAgents;
  const authProviders: fb.AuthProviderName[] =
    Array.isArray(a.auth_providers) && a.auth_providers.length
      ? a.auth_providers
      : enableAuth
        ? ['google']
        : [];
  const createWebApp = a.create_web_app !== undefined ? Boolean(a.create_web_app) : createProject || enableFirestore || enableAuth;
  const createSite = a.create_site !== undefined ? Boolean(a.create_site) : true;

  const spec: ProvisionSpec = {
    ...(appId ? { appId } : {}),
    projectId,
    displayName,
    siteId,
    createProject,
    createSite,
    enableFirestore,
    firestoreLocation,
    createWebApp,
    enableAuth,
    authProviders,
    ...(enableAgents ? { enableAgents } : {}),
    ...(parent ? { parent } : {}),
  };

  const workerLabel = callerWorkerId ? workerBridge.workerName(callerWorkerId) || callerWorkerId : null;
  const resources: string[] = [];
  if (createProject) resources.push(`  · New GCP & Firebase project: ${projectId} ("${displayName}")`);
  else resources.push(`  · Existing Firebase project: ${projectId}`);
  if (createSite) resources.push(`  · Firebase Hosting site: ${siteId} (https://${siteId}.web.app)`);
  if (createWebApp) resources.push(`  · Firebase Web App + public SDK config ("${displayName}")`);
  if (enableFirestore) resources.push(`  · Cloud Firestore database: (default) in ${firestoreLocation} (Native mode)`);
  if (enableAuth) {
    const provList = authProviders.length ? authProviders.join(', ') : 'default';
    resources.push(
      `  · Firebase Authentication: initialize (${provList}${authProviders.includes('google') ? '; Google Sign-In has a 1-click Console toggle after' : ''})`,
    );
  }

  if (enableAgents) resources.push(...agentServer.setUpLines(projectId, `the region of its database (${agentServer.regionFor(firestoreLocation)} for a new one)`, plan));

  const summary =
    `${createProject ? 'Create Firebase project' : 'Provision Firebase resources'} "${projectId}"` +
    (createSite ? `, Hosting site https://${siteId}.web.app` : '') +
    (createWebApp ? ', Web App config' : '') +
    (enableFirestore ? `, Firestore (${firestoreLocation})` : '') +
    (enableAuth ? `, Auth (${authProviders.join(', ') || 'init'})` : '') +
    (enableAgents ? ', server for AI agents · pay-as-you-go plan (Blaze)' : ' · Free Spark tier ($0/mo)');

  const details = [
    createProject
      ? `Create a new Firebase / Google Cloud project and provision cloud resources for “${displayName}”.`
      : `Provision Firebase resources in project “${projectId}” for “${displayName}”.`,
    '',
    ...(workerLabel ? [`Requested by: worker "${workerLabel}"`] : []),
    ...(appId ? [`App:           ${app?.title || displayName} (${appId})`] : []),
    `Project ID:    ${projectId}`,
    `Display Name:  ${displayName}`,
    ...(createSite ? [`Hosting Site:  ${siteId} (https://${siteId}.web.app)`] : []),
    ...(enableFirestore ? [`Firestore:     (default) · region ${firestoreLocation}`] : []),
    ...(enableAuth ? [`Auth:          ${authProviders.join(', ') || 'initialize'}`] : []),
    '',
    'Resources to create / ensure:',
    ...resources,
    '',
    enableAgents ? `Cost: ${agentServer.COST}` : 'Estimated cost: Free Spark tier ($0/month — no credit card required; Hosting 10 GB / 360 MB/day, Firestore 1 GiB / 50k reads/day, Auth 50k MAUs/month).',
    'Safety: Kriya runs this server-side using your signed-in Google account; tokens are never exposed to the assistant or workers.',
  ].join('\n');

  const title = createProject
    ? `Create Firebase project “${projectId}” (${siteId}.web.app)`
    : `Provision Firebase resources in “${projectId}”`;
  const extras = guard.approvalExtras(callerSession, { action: 'publish-provision', target: `${appId || projectId}:${projectId}/${siteId}` });
  const req = canvas.requestApproval({
    title,
    details,
    ...(app?.itemId ? { item_id: app.itemId } : {}),
    ...extras,
  });

  const s2 = readState();
  s2.pending.push({
    approvalId: req.approval_id,
    kind: 'provision',
    appId: appId || projectId,
    projectId,
    siteId,
    provisionSpec: spec,
    ...(callerWorkerId ? { workerId: callerWorkerId } : {}),
    at: now(),
  });
  writeState(s2);

  if (callerWorkerId) {
    await workerBridge.awaitAnswer(callerWorkerId);
  }

  return {
    ok: true,
    status: 'needs_approval' as const,
    approval_id: req.approval_id,
    project_id: projectId,
    site_id: siteId,
    summary,
    note: callerWorkerId ? ASKED_PROVISION_WORKER : ASKED_PROVISION,
  };
}

async function followUpProvision(approvalId: string, projectId: string) {
  const running = inFlight.get(approvalId);
  if (running) await running;

  const s = readState();
  const pend = s.pending.find((x) => x.approvalId === approvalId && x.kind === 'provision');
  if (!pend) {
    throw new PublishError(`No provisioning request waits on approval ${approvalId}. Call publish_create_project without approval_id to ask the user.`, 404);
  }
  if (pend.projectId && pend.projectId !== projectId) {
    throw new PublishError(`Approval ${approvalId} is for project "${pend.projectId}", not "${projectId}".`, 409);
  }
  if (pend.done && pend.done.status !== 'running') return pend.done;

  const ap = canvas.getApproval(approvalId);
  if (ap.status === 'pending') {
    return { ok: false, status: 'needs_approval', approval_id: approvalId, note: 'The user has not approved yet. End your turn and wait for their click.' };
  }
  return executePending(ap);
}

async function notifyWorkerProvisionResult(
  workerId: string | null | undefined,
  approval: { id: string; status: string; comment?: string | null },
  done: ProvisionExecResult,
) {
  if (!workerId) return;
  let text: string;
  if (done.ok && done.status === 'provisioned') {
    text =
      `Approval ${approval.id} approved and Firebase provisioning succeeded for project "${done.projectId}" (site: ${done.publicUrl}).` +
      (done.webConfig ? ` Public webConfig: ${JSON.stringify(done.webConfig)}.` : '') +
      (done.manualSteps?.length ? ` Manual note: ${done.manualSteps.join(' ')}` : '') +
      ' You can now build the app with this config, run publish_plan, publish_preview, and publish_deploy.';
  } else if (done.status === 'cancelled') {
    text = `Approval ${approval.id} was cancelled by the owner for provisioning "${done.projectId || done.app_id}". Do not provision; report back with finish.`;
  } else if (done.status === 'changes') {
    text = `Approval ${approval.id}: the owner requested changes for provisioning "${done.projectId || done.app_id}"${approval.comment ? `: ${approval.comment}` : ''}.`;
  } else {
    text = `Approval ${approval.id} was approved, but Firebase provisioning failed for "${done.projectId || done.app_id}": ${done.error || 'unknown error'}${done.resumable ? ' (progress saved — re-running will resume idempotently)' : ''}`;
  }
  try {
    await workerBridge.messageWorker(workerId, text, 'publish');
  } catch (err) {
    console.error(`publish: notify worker ${workerId}: ${(err as Error).message}`);
  }
}

async function performProvision(spec: ProvisionSpec): Promise<ProvisionExecResult> {
  const sInit = readState();
  const prior = sInit.provisionProgress[spec.projectId] ?? (spec.appId ? sInit.apps[spec.appId]?.provision ?? null : null);
  const steps: ProvisionStep[] = [];
  const manualSteps: string[] = [];

  const progress: ProvisionProgressRecord = {
    projectId: spec.projectId,
    displayName: spec.displayName,
    siteId: spec.siteId,
    projectCreated: Boolean(prior?.projectCreated),
    firebaseAdded: Boolean(prior?.firebaseAdded),
    siteReady: Boolean(prior?.siteReady),
    webAppId: prior?.webAppId,
    webConfig: prior?.webConfig ?? null,
    firestoreDatabase: prior?.firestoreDatabase ?? null,
    auth: prior?.auth ?? null,
    manualSteps: [],
    steps,
    status: 'partial',
    updatedAt: now(),
  };

  const persistProgress = (finalStatus: 'partial' | 'ready') => {
    progress.status = finalStatus;
    progress.manualSteps = [...manualSteps];
    progress.steps = [...steps];
    progress.updatedAt = now();
    const sNow = readState();
    sNow.provisionProgress[spec.projectId] = progress;
    if (finalStatus === 'ready' && !sNow.provider.defaultProjectId) {
      sNow.provider.defaultProjectId = spec.projectId;
    }
    if (spec.appId && sNow.apps[spec.appId]) {
      const app = sNow.apps[spec.appId]!;
      app.projectId = spec.projectId;
      app.siteId = spec.siteId;
      if (progress.webConfig) app.firebaseConfig = progress.webConfig;
      app.provision = progress;
      if (app.provisionIntent && finalStatus === 'ready') {
        app.provisionIntent = { ...app.provisionIntent, status: 'provisioned' };
      }
      app.updatedAt = now();
      persistAppToFolder(app);
    }
    writeState(sNow);
  };

  const failAt = (step: ProvisionStep['step'], err: unknown): ProvisionExecResult => {
    const fbErr = err instanceof fb.PublishFirebaseError ? err : null;
    if (fbErr?.partialProgress?.projectCreated) progress.projectCreated = true;
    if (fbErr?.partialProgress?.firebaseAdded) progress.firebaseAdded = true;
    const message = fbErr?.message || (err as Error)?.message || String(err);
    const code = fbErr?.code || (err instanceof PublishError ? err.code : undefined);
    steps.push({
      step,
      status: 'failed',
      error: message,
      ...(code ? { code } : {}),
      ...(fbErr?.consoleUrl ? { consoleUrl: fbErr.consoleUrl } : {}),
      ...(fbErr?.suggestions ? { suggestions: fbErr.suggestions } : {}),
    });
    persistProgress('partial');
    return {
      ok: false,
      status: 'failed',
      ...(spec.appId ? { app_id: spec.appId } : {}),
      projectId: spec.projectId,
      siteId: spec.siteId,
      webConfig: progress.webConfig ?? null,
      firestoreDatabase: progress.firestoreDatabase ?? null,
      auth: progress.auth ?? null,
      manualSteps,
      steps,
      resumable: true,
      error: message,
      ...(code ? { code } : {}),
      ...(fbErr?.consoleUrl ? { consoleUrl: fbErr.consoleUrl } : {}),
      ...(fbErr?.suggestions ? { suggestions: fbErr.suggestions } : {}),
    };
  };

  if (spec.createProject && sInit.provider.mode !== 'oauth') {
    return failAt(
      'create_project',
      new PublishError(
        'Creating a new Firebase / Google Cloud project requires Google OAuth ("Sign in with Google" in Settings → Accounts → Firebase / Google Cloud), not a single-project Service Account key. Sign in with Google or choose an existing project.',
        403,
        'SERVICE_ACCOUNT_ONLY',
      ),
    );
  }

  let token: string;
  try {
    token = await getAccessToken();
  } catch (e) {
    return failAt('create_project', e);
  }
  const bases = apiBases();
  if (spec.enableAgents) {
    const plan = await agentServer.billing({ token, projectId: spec.projectId, bases }).catch(() => 'unknown' as const);
    if (plan === 'off') return failAt('agents', new PublishError(agentServer.planOff(spec.projectId), 402));
  }

  // Step 1: Create GCP Project + Add Firebase (idempotent resume if already created in an earlier attempt)
  if (spec.createProject) {
    if (progress.projectCreated && progress.firebaseAdded) {
      steps.push({ step: 'create_project', status: 'skipped', detail: `Project "${spec.projectId}" already has Firebase enabled.` });
    } else {
      try {
        const proj = await fb.createFirebaseProject({
          token,
          projectId: spec.projectId,
          displayName: spec.displayName,
          parent: spec.parent,
          reuseIfOwned: progress.projectCreated,
          bases,
        });
        progress.projectCreated = true;
        progress.firebaseAdded = true;
        steps.push({
          step: 'create_project',
          status: 'done',
          detail: proj.projectCreated
            ? `Created GCP project "${spec.projectId}" and enabled Firebase.`
            : `Reused GCP project "${spec.projectId}" and ensured Firebase is enabled.`,
        });
        persistProgress('partial');
      } catch (e) {
        return failAt('create_project', e);
      }
    }
  } else {
    steps.push({ step: 'create_project', status: 'skipped', detail: `Using existing project "${spec.projectId}".` });
  }

  // Step 2: Ensure Hosting Site
  if (spec.createSite) {
    try {
      const site = await fb.createHostingSite({
        token,
        projectId: spec.projectId,
        siteId: spec.siteId,
        bases,
      });
      progress.siteId = site.siteId;
      progress.siteReady = true;
      steps.push({
        step: 'hosting_site',
        status: 'done',
        detail: site.created ? `Created Hosting site ${site.defaultUrl}.` : `Hosting site ${site.defaultUrl} already exists.`,
      });
      persistProgress('partial');
    } catch (e) {
      return failAt('hosting_site', e);
    }
  }

  // Step 3: Ensure Web App + Public SDK Config
  if (spec.createWebApp) {
    try {
      const webApp = await fb.createWebAppAndConfig({
        token,
        projectId: spec.projectId,
        displayName: spec.displayName,
        bases,
      });
      progress.webAppId = webApp.appId;
      progress.webConfig = webApp.config;
      steps.push({
        step: 'web_app',
        status: 'done',
        detail: webApp.created ? `Created Web App "${webApp.displayName}" (${webApp.appId}).` : `Reused Web App "${webApp.displayName}" (${webApp.appId}).`,
      });
      persistProgress('partial');
    } catch (e) {
      return failAt('web_app', e);
    }
  }

  // Step 4: Ensure Cloud Firestore Database
  if (spec.enableFirestore) {
    try {
      const db = await fb.ensureFirestoreDatabase({
        token,
        projectId: spec.projectId,
        locationId: spec.firestoreLocation,
        bases,
      });
      progress.firestoreDatabase = db;
      steps.push({
        step: 'firestore',
        status: 'done',
        detail: db.created
          ? `Created Firestore (default) database in ${db.locationId}.`
          : `Firestore (default) database already exists in ${db.locationId}.`,
      });
      persistProgress('partial');
    } catch (e) {
      return failAt('firestore', e);
    }
  }

  // Step 5: Ensure Firebase Authentication
  if (spec.enableAuth) {
    try {
      const authRes = await fb.ensureAuthConfig({
        token,
        projectId: spec.projectId,
        providers: spec.authProviders,
        bases,
      });
      progress.auth = authRes;
      if (authRes.manualSteps.length) manualSteps.push(...authRes.manualSteps);
      steps.push({
        step: 'auth',
        status: 'done',
        detail:
          `Firebase Auth initialized` +
          (authRes.enabledProviders.length ? ` (enabled: ${authRes.enabledProviders.join(', ')})` : '') +
          (authRes.manualSteps.length ? ' (Google Sign-In 1-click Console note returned)' : '') +
          '.',
      });
    } catch (e) {
      return failAt('auth', e);
    }
  }

  // Step 6: the server for AI agents (asks for the plan again before it changes anything of its own)
  if (spec.enableAgents) {
    try {
      const { region } = await agentServer.setUp({ token, projectId: spec.projectId, bases, firestoreLocation: progress.firestoreDatabase?.locationId ?? spec.firestoreLocation });
      const sNow = readState();
      const app = sNow.apps[spec.appId ?? ''];
      if (app?.agents) app.agents = { ...app.agents, project: spec.projectId, region };
      writeState(sNow);
      steps.push({ step: 'agents', status: 'done', detail: `Ready for the server for AI agents in ${region}. publish_preview builds it.` });
    } catch (e) {
      return failAt('agents', e);
    }
  }

  persistProgress('ready');
  return {
    ok: true,
    status: 'provisioned',
    ...(spec.appId ? { app_id: spec.appId } : {}),
    projectId: spec.projectId,
    siteId: progress.siteId,
    publicUrl: `https://${progress.siteId}.web.app`,
    webConfig: progress.webConfig ?? null,
    firestoreDatabase: progress.firestoreDatabase ?? null,
    auth: progress.auth ?? null,
    manualSteps,
    steps,
  };
}

const ASKED_DEPLOY =
  'Nothing goes live until the user clicks Approve on the card. Tell the user the preview link and what the approval card asks, then end your turn; once approved, call publish_deploy again with the same plan_id and approval_id (or check publish_status).';
const ASKED_DEPLOY_WORKER =
  'Approval card shown to the owner. End your turn now without calling finish; when the owner approves or declines, Kriya will run the deploy and wake you with the result.';

export async function requestLiveDeploy(
  a: { plan_id: string; app_id?: string; target?: 'firebase' | 'emulator'; emulator_port?: number; create_site?: boolean; approval_id?: string },
  callerSession = 'master',
  callerWorkerId: string | null = null,
) {
  const s = readState();
  const plan = s.plans.find((p) => p.id === a.plan_id);
  if (!plan) throw new PublishError(`Unknown publish plan "${a.plan_id}". Run publish_plan first.`, 404);
  if (a.app_id && cleanAppId(a.app_id) !== plan.appId) {
    throw new PublishError(`Plan "${plan.id}" belongs to app "${plan.appId}", not "${a.app_id}".`, 409);
  }

  if (a.approval_id) {
    return followUpDeploy(a.approval_id, plan.id);
  }

  if (!plan.preview) {
    throw new PublishError(
      `Deploy a preview first with publish_preview({ app_id: "${plan.appId}", plan_id: "${plan.id}" }) so the user can check the app before going live.`,
    );
  }

  const scanned = scanDeployFolder(plan.folder, plan.rulesPath ?? undefined, Boolean(s.apps[plan.appId]?.agents));
  if (scanned.fingerprint !== plan.fingerprint) {
    throw new PublishError('Files changed after publish_plan. Re-run publish_plan and publish_preview so the user approves the exact files going live.', 409);
  }
  if (plan.tier === 'T2') {
    const check = checkRules(s, plan.projectId, scanned.rulesSource ?? '');
    if (!check.ok) throw new PublishError(`Firestore security rules check failed: ${check.summary}`);
  }

  const target: 'firebase' | 'emulator' = a.target === 'emulator' || plan.target === 'emulator' ? 'emulator' : 'firebase';
  const tierSpec = rules.tierById(plan.tier)!;
  const stackSpec = rules.stackById(plan.stack);
  const live = scanned.agents && target === 'firebase';
  if (live) {
    if (!plan.agents) throw new PublishError('Run publish_preview (not dry_run) first: it builds the server for AI agents that goes live with the app.');
    await agentServer.needPlan({ token: await getAccessToken(), projectId: plan.projectId, bases: apiBases() });
  }
  const liveUrl = target === 'emulator' ? `http://127.0.0.1:${a.emulator_port || 18996}` : `https://${plan.siteId}.web.app`;
  const workerLabel = callerWorkerId ? workerBridge.workerName(callerWorkerId) || callerWorkerId : null;
  const fileLines = [
    ...plan.sampleFiles.slice(0, 10).map((f) => `  · ${f}`),
    ...(plan.fileCount > 10 ? [`  · … and ${plan.fileCount - 10} more file${plan.fileCount - 10 === 1 ? '' : 's'}`] : []),
  ];
  const details = [
    `Publish “${plan.title}” (${stackSpec?.name ?? tierSpec.short})${target === 'emulator' ? ' to the local Firebase Hosting emulator' : ' live on Firebase Hosting'}.`,
    '',
    ...(workerLabel ? [`Requested by: worker "${workerLabel}"`] : []),
    `App:      ${plan.title} (${plan.appId})`,
    `Project:  ${plan.projectId}`,
    `Site:     ${plan.siteId} (${target === 'emulator' ? 'Firebase Hosting emulator' : liveUrl})`,
    ...(a.create_site && target === 'firebase' ? [`Create site: yes (will create Hosting site "${plan.siteId}" in project "${plan.projectId}" if missing)`] : []),
    `Preview:  ${plan.preview.url}${plan.preview.dryRun ? ' (local emulator dry-run)' : ''}`,
    `Files:    ${plan.fileCount} file${plan.fileCount === 1 ? '' : 's'} (${fmtBytes(plan.totalBytes)})`,
    ...fileLines,
    ...(plan.tier === 'T2'
      ? ['', `Firestore rules: ${plan.rulesCheck?.summary || 'Checked — no open read/write'}`]
      : []),
    ...(live ? ['', `Server for AI agents: ${plan.agents!.service} in ${plan.agents!.region}, version ${plan.agents!.tag}`, `  Agents use ${liveUrl}/mcp. Each person signs in and agrees first; an agent can do only what that person can.`] : []),
    '',
    `Cost: ${live ? agentServer.COST : tierSpec.costNote}`,
    'Rollback: open Publish / Status on this app to view release history or roll back in one click.',
  ].join('\n');

  const title =
    target === 'emulator'
      ? `Publish “${plan.title.slice(0, 44)}” to Hosting emulator (${plan.siteId})`
      : `Publish “${plan.title.slice(0, 48)}” to ${plan.siteId}.web.app`;
  const extras = guard.approvalExtras(callerSession, { action: 'publish', target: `${plan.appId}:${plan.projectId}/${plan.siteId}` });
  const req = canvas.requestApproval({
    title,
    details,
    ...(plan.itemId ? { item_id: plan.itemId } : {}),
    ...extras,
  });

  const s2 = readState();
  s2.pending.push({
    approvalId: req.approval_id,
    kind: 'deploy',
    appId: plan.appId,
    planId: plan.id,
    fingerprint: plan.fingerprint,
    target,
    emulatorPort: a.emulator_port,
    ...(a.create_site ? { createSite: true } : {}),
    ...(callerWorkerId ? { workerId: callerWorkerId } : {}),
    at: now(),
  });
  writeState(s2);

  if (callerWorkerId) {
    await workerBridge.awaitAnswer(callerWorkerId);
  }

  return {
    ok: true,
    status: 'pending',
    approval_id: req.approval_id,
    app_id: plan.appId,
    plan_id: plan.id,
    project_id: plan.projectId,
    site_id: plan.siteId,
    live_url: liveUrl,
    preview_url: plan.preview.url,
    file_count: plan.fileCount,
    files: plan.sampleFiles,
    note: callerWorkerId ? ASKED_DEPLOY_WORKER : ASKED_DEPLOY,
  };
}

async function followUpDeploy(approvalId: string, planId: string) {
  const running = inFlight.get(approvalId);
  if (running) await running;

  const s = readState();
  const pend = s.pending.find((x) => x.approvalId === approvalId && x.kind === 'deploy');
  if (!pend) throw new PublishError(`No live publish waits on approval ${approvalId}. Call publish_deploy without approval_id to ask the user.`, 404);
  if (pend.planId !== planId) throw new PublishError(`Approval ${approvalId} is for another publish plan.`, 409);
  if (pend.done && pend.done.status !== 'running') return pend.done;

  const ap = canvas.getApproval(approvalId);
  if (ap.status === 'pending') return { ok: false, status: 'pending', note: 'The user has not approved yet. End your turn and wait for their click.' };
  return executePending(ap);
}

async function notifyWorkerDeployResult(
  workerId: string | null | undefined,
  approval: { id: string; status: string; comment?: string | null },
  done: DeployExecResult,
) {
  if (!workerId) return;
  let text: string;
  if (done.ok && done.status === 'deployed') {
    text = `Approval ${approval.id} approved and live deploy succeeded for "${done.app_id}": ${done.live_url} (version ${done.version_name ?? 'live'}). You can verify and call finish.`;
  } else if (done.status === 'cancelled') {
    text = `Approval ${approval.id} was cancelled by the owner for "${done.app_id}". Do not deploy; report back with finish.`;
  } else if (done.status === 'changes') {
    text = `Approval ${approval.id}: the owner requested changes for "${done.app_id}"${approval.comment ? `: ${approval.comment}` : ''}.`;
  } else {
    text = `Approval ${approval.id} was approved, but live deploy failed for "${done.app_id}": ${done.error || 'unknown error'}`;
  }
  try {
    await workerBridge.messageWorker(workerId, text, 'publish');
  } catch (err) {
    console.error(`publish: notify worker ${workerId}: ${(err as Error).message}`);
  }
}

async function executePending(approval: { id: string; status: string; comment?: string | null }): Promise<DeployExecResult | RollbackExecResult | ProvisionExecResult> {
  const existing = inFlight.get(approval.id);
  if (existing) return existing as Promise<DeployExecResult | RollbackExecResult | ProvisionExecResult>;

  const s = readState();
  const pend = s.pending.find((x) => x.approvalId === approval.id);
  if (!pend) return { ok: false, status: 'failed', error: 'no pending action' };
  if (pend.done && pend.done.status !== 'running') return pend.done;

  const task = (async (): Promise<DeployExecResult | RollbackExecResult | ProvisionExecResult> => {
    pend.done = { ok: false, status: 'running' };
    writeState(s);

    if (approval.status !== 'approved') {
      const done: DeployExecResult | ProvisionExecResult =
        pend.kind === 'provision'
          ? { ok: false, status: approval.status === 'cancelled' ? 'cancelled' : 'changes', app_id: pend.appId, projectId: pend.projectId, siteId: pend.siteId }
          : { ok: false, status: approval.status === 'cancelled' ? 'cancelled' : 'changes', app_id: pend.appId };
      const s2 = readState();
      const p2 = s2.pending.find((x) => x.approvalId === approval.id);
      if (p2) p2.done = done;
      writeState(s2);
      if (pend.kind === 'deploy') await notifyWorkerDeployResult(pend.workerId, approval, done as DeployExecResult);
      if (pend.kind === 'provision') await notifyWorkerProvisionResult(pend.workerId, approval, done as ProvisionExecResult);
      return done;
    }

    if (pend.kind === 'provision') {
      if (!pend.provisionSpec) {
        const done: ProvisionExecResult = { ok: false, status: 'failed', app_id: pend.appId, error: 'missing provisioning specification' };
        const s2 = readState();
        const p2 = s2.pending.find((x) => x.approvalId === approval.id);
        if (p2) p2.done = done;
        writeState(s2);
        await notifyWorkerProvisionResult(pend.workerId, approval, done);
        return done;
      }
      const done = await performProvision(pend.provisionSpec);
      const s2 = readState();
      const p2 = s2.pending.find((x) => x.approvalId === approval.id);
      if (p2) p2.done = done;
      writeState(s2);
      if (done.ok) {
        store.postChat('event', `Provisioned Firebase project “${done.projectId}” (${done.publicUrl}).`, { kind: 'publish', appId: pend.appId, projectId: done.projectId, siteId: done.siteId, url: done.publicUrl });
        enqueue('publish', `Firebase provisioning succeeded for "${done.projectId}" after approval ${approval.id}: ${done.publicUrl}.`);
      } else {
        enqueue('publish', `Firebase provisioning failed for "${done.projectId}" after approval ${approval.id}: ${done.error}`);
      }
      await notifyWorkerProvisionResult(pend.workerId, approval, done);
      return done;
    }

    if (pend.kind === 'rollback') {
      try {
        const res = await performRollback(pend.appId, pend.targetVersion, pend.siteId !== undefined ? { siteId: pend.siteId, projectId: pend.projectId ?? '' } : undefined);
        const done: RollbackExecResult = {
          ok: true,
          status: 'rolled-back',
          app_id: pend.appId,
          site_id: res.siteId,
          version_name: res.versionName,
          release_name: res.releaseName,
        };
        const s2 = readState();
        const p2 = s2.pending.find((x) => x.approvalId === approval.id);
        if (p2) p2.done = done;
        writeState(s2);
        enqueue('publish', `Rollback complete for app "${pend.appId}" after approval ${approval.id}: ${res.siteId}.web.app is back on ${res.versionName.split('/').pop()}.`);
        return done;
      } catch (e) {
        const done: RollbackExecResult = { ok: false, status: 'failed', app_id: pend.appId, error: (e as Error).message };
        const s2 = readState();
        const p2 = s2.pending.find((x) => x.approvalId === approval.id);
        if (p2) p2.done = done;
        writeState(s2);
        return done;
      }
    }

    // Live (or local Hosting emulator) deploy execution
    const sCur = readState();
    const plan = sCur.plans.find((p) => p.id === pend.planId);
    if (!plan) {
      const done: DeployExecResult = { ok: false, status: 'failed', app_id: pend.appId, error: 'publish plan no longer exists' };
      const p2 = sCur.pending.find((x) => x.approvalId === approval.id);
      if (p2) p2.done = done;
      writeState(sCur);
      await notifyWorkerDeployResult(pend.workerId, approval, done);
      return done;
    }

    try {
      const scanned = scanDeployFolder(plan.folder, plan.rulesPath ?? undefined, Boolean(sCur.apps[plan.appId]?.agents));
      if (scanned.fingerprint !== pend.fingerprint) {
        throw new PublishError('Files changed after the approval card was shown — aborted for safety. Re-plan and ask again.');
      }

      const target = pend.target === 'emulator' || plan.target === 'emulator' ? 'emulator' : 'firebase';

      if (target === 'emulator') {
        const port = pend.emulatorPort || 18996;
        const emu = await fb.dryRunHostingEmulator({ files: scanned.files, projectId: plan.projectId, port });
        if (!emu.ok) throw new PublishError(`Hosting emulator deploy failed: ${emu.error || `HTTP ${emu.status}`}`, 502);

        const releaseTime = now();
        const verTag = `emu-${Date.now().toString(36)}`;
        // Kept (server-only, .one/publish/emulator/) so a rollback can serve this very version again.
        saveEmulatorSnapshot(plan.siteId, verTag, scanned.files);
        const versionName = `sites/${plan.siteId}/versions/${verTag}`;
        const releaseName = `sites/${plan.siteId}/channels/live/releases/${verTag}`;
        const relEntry: fb.HostingReleaseSummary = {
          releaseName,
          versionName,
          type: 'DEPLOY',
          message: `${plan.title} (${plan.tier}, Hosting emulator)`,
          releaseTime,
          fileCount: scanned.fileCount,
        };

        const sDone = readState();
        const prevApp = sDone.apps[plan.appId];
        const record: AppRecord = {
          schema: 1,
          id: plan.appId,
          title: plan.title,
          folder: plan.folder,
          toolSlug: prevApp?.toolSlug ?? null,
          itemId: plan.itemId ?? prevApp?.itemId ?? null,
          wizard: prevApp?.wizard ?? null,
          stack: plan.stack,
          tier: plan.tier,
          publishable: true,
          provider: 'firebase-gcp',
          projectId: plan.projectId,
          siteId: plan.siteId,
          firebaseConfig: prevApp?.firebaseConfig ?? null,
          provisionIntent: prevApp?.provisionIntent ?? null,
          provision: prevApp?.provision ?? null,
          liveUrl: emu.url,
          previewUrl: plan.preview?.url ?? prevApp?.previewUrl ?? null,
          lastPreviewError: null,
          lastDeployAt: releaseTime,
          currentVersion: versionName,
          fileCount: scanned.fileCount,
          totalBytes: scanned.totalBytes,
          rulesChecked: plan.tier === 'T2',
          rulesSummary: plan.rulesCheck?.summary ?? prevApp?.rulesSummary ?? null,
          rulesRelease: null,
          releases: [relEntry, ...(prevApp?.releases ?? [])].slice(0, 10),
          deployTarget: 'emulator',
          ...agentServer.keep(prevApp),
          createdAt: prevApp?.createdAt ?? releaseTime,
          updatedAt: releaseTime,
        };
        sDone.apps[plan.appId] = record;
        persistAppToFolder(record);

        const done: DeployExecResult = {
          ok: true,
          status: 'deployed',
          app_id: plan.appId,
          deploy_target: 'emulator',
          site_id: plan.siteId,
          project_id: plan.projectId,
          live_url: emu.url,
          version_name: versionName,
          release_name: releaseName,
          checks: emu.checks,
        };
        const pDone = sDone.pending.find((x) => x.approvalId === approval.id);
        if (pDone) pDone.done = done;
        writeState(sDone);

        store.postChat('event', `Published “${plan.title}” to the Firebase Hosting emulator at ${emu.url} (${plan.tier}, ${scanned.fileCount} files verified).`, { kind: 'publish', appId: plan.appId, url: emu.url, siteId: plan.siteId });
        enqueue('publish', `Hosting emulator deploy succeeded for "${plan.appId}" after approval ${approval.id}: ${emu.url} (${scanned.fileCount} files verified).`);
        await notifyWorkerDeployResult(pend.workerId, approval, done);
        return done;
      }

      const token = await getAccessToken();
      const server = scanned.agents ? plan.agents : undefined;
      if (scanned.agents) {
        if (!server) throw new PublishError('The server for AI agents was not built. Run publish_preview again.');
        await agentServer.needPlan({ token, projectId: plan.projectId, bases: apiBases() });
      }

      let rulesRelease: { rulesetName: string; releaseName: string } | null = null;
      if (plan.tier === 'T2') {
        const check = checkRules(sCur, plan.projectId, scanned.rulesSource ?? '');
        if (!check.ok) throw new PublishError(`Firestore rules check failed: ${check.summary}`);
        rulesRelease = await fb.deployFirestoreRules({
          token,
          projectId: plan.projectId,
          rulesSource: scanned.rulesSource!,
          bases: apiBases(),
        });
      }

      const deployed = await fb.deployHosting({
        token,
        projectId: plan.projectId,
        siteId: plan.siteId,
        channelId: 'live',
        files: scanned.files,
        message: `${plan.title} (${plan.tier})`,
        createSiteIfMissing: Boolean(pend.createSite),
        hostingConfig: agentServer.hostingConfig(server),
        bases: apiBases(),
      });
      const problem = server ? await agentServer.after.look(deployed.url) : null;
      const releases = await fb.listHostingReleases({ token, siteId: plan.siteId, channelId: 'live', pageSize: 10, bases: apiBases() }).catch(() => [
        {
          releaseName: deployed.releaseName,
          versionName: deployed.versionName,
          type: 'DEPLOY',
          message: `${plan.title} (${plan.tier})`,
          releaseTime: deployed.releaseTime,
          fileCount: deployed.totalFiles,
        },
      ]);

      const sDone = readState();
      const prevApp = sDone.apps[plan.appId];
      const record: AppRecord = {
        schema: 1,
        id: plan.appId,
        title: plan.title,
        folder: plan.folder,
        toolSlug: prevApp?.toolSlug ?? null,
        itemId: plan.itemId ?? prevApp?.itemId ?? null,
        wizard: prevApp?.wizard ?? null,
        stack: plan.stack,
        tier: plan.tier,
        publishable: true,
        provider: 'firebase-gcp',
        projectId: plan.projectId,
        siteId: plan.siteId,
        firebaseConfig: prevApp?.firebaseConfig ?? null,
        provisionIntent: prevApp?.provisionIntent ?? null,
        provision: prevApp?.provision ?? null,
        liveUrl: deployed.url,
        previewUrl: plan.preview?.url ?? prevApp?.previewUrl ?? null,
        lastPreviewError: null,
        lastDeployAt: deployed.releaseTime,
        currentVersion: deployed.versionName,
        fileCount: deployed.totalFiles,
        totalBytes: scanned.totalBytes,
        rulesChecked: plan.tier === 'T2',
        rulesSummary: plan.rulesCheck?.summary ?? prevApp?.rulesSummary ?? null,
        rulesRelease,
        releases,
        deployTarget: 'firebase',
        ...agentServer.keep(server && prevApp?.agents ? { agents: agentServer.wentLive(prevApp.agents, deployed.versionName, problem) } : prevApp),
        createdAt: prevApp?.createdAt ?? deployed.releaseTime,
        updatedAt: now(),
      };
      sDone.apps[plan.appId] = record;
      persistAppToFolder(record);

      const done: DeployExecResult = {
        ok: true,
        status: 'deployed',
        app_id: plan.appId,
        deploy_target: 'firebase',
        site_id: plan.siteId,
        project_id: plan.projectId,
        live_url: deployed.url,
        version_name: deployed.versionName,
        release_name: deployed.releaseName,
        rules_release: rulesRelease,
      };
      const pDone = sDone.pending.find((x) => x.approvalId === approval.id);
      if (pDone) pDone.done = done;
      writeState(sDone);

      store.postChat('event', `Published “${plan.title}” live at ${deployed.url} (${plan.tier}, ${deployed.totalFiles} files).`, { kind: 'publish', appId: plan.appId, url: deployed.url, siteId: plan.siteId });
      enqueue('publish', `Live deploy succeeded for "${plan.appId}" after approval ${approval.id}: ${deployed.url} (version ${deployed.versionName.split('/').pop()}).`);
      await notifyWorkerDeployResult(pend.workerId, approval, done);
      return done;
    } catch (e) {
      const done: DeployExecResult = { ok: false, status: 'failed', app_id: plan.appId, error: (e as Error).message };
      const sErr = readState();
      const pErr = sErr.pending.find((x) => x.approvalId === approval.id);
      if (pErr) pErr.done = done;
      writeState(sErr);
      enqueue('publish', `Live deploy failed for "${plan.appId}" after approval ${approval.id}: ${(e as Error).message}`);
      await notifyWorkerDeployResult(pend.workerId, approval, done);
      return done;
    }
  })();

  inFlight.set(approval.id, task);
  try {
    return await task;
  } finally {
    inFlight.delete(approval.id);
  }
}

bus.on('event', (e: any) => {
  // 1. Live deploy / rollback approvals
  if (e?.type === 'approval' && e.approval && e.approval.status !== 'pending') {
    const s = readState();
    if (s.pending.some((x) => x.approvalId === e.approval.id && !x.done)) {
      void executePending(e.approval).catch((err) => console.error(`publish: approval ${e.approval?.id}: ${(err as Error).message}`));
    }
    return;
  }
  // 2. New App Wizard accepted on the canvas (via UPA.setState)
  if (e?.type === 'canvas.state' && e.from === 'ui' && e.state?.kind === 'app-wizard' && e.state?.phase === 'accepted') {
    const s = readState();
    // dev.6 review (P9): only a wizard Kriya opened (app_wizard), for the app it was opened for; any other canvas page
    // saying "accepted" is not the user's click on that wizard.
    const wiz = s.wizards[e.itemId];
    if (!wiz || (typeof e.state.appId === 'string' && e.state.appId !== wiz.appId)) return;
    const appId = wiz.appId;
    try {
      acceptAppWizard({
        app_id: appId,
        title: typeof e.state.title === 'string' ? e.state.title : wiz.title,
        answers: e.state.answers ?? {},
        chosen_stack: e.state.chosenStack,
        folder: wiz.folder || undefined,
        project_id: typeof e.state.projectId === 'string' ? e.state.projectId : undefined,
        site_id: typeof e.state.siteId === 'string' ? e.state.siteId : undefined,
        project_mode: e.state.projectMode === 'create' ? 'create' : 'existing',
        display_name: typeof e.state.displayName === 'string' ? e.state.displayName : undefined,
        create_site: typeof e.state.createSite === 'boolean' ? e.state.createSite : undefined,
        enable_firestore: typeof e.state.enableFirestore === 'boolean' ? e.state.enableFirestore : undefined,
        firestore_location: typeof e.state.firestoreLocation === 'string' ? e.state.firestoreLocation : undefined,
        create_web_app: typeof e.state.createWebApp === 'boolean' ? e.state.createWebApp : undefined,
        enable_auth: typeof e.state.enableAuth === 'boolean' ? e.state.enableAuth : undefined,
        auth_providers: Array.isArray(e.state.authProviders) ? e.state.authProviders : undefined,
        ...(wiz.agents ? { agents: true } : {}), // as it was opened; the page can't change it
      });
    } catch (err) {
      console.error(`publish: wizard accept ${appId}: ${(err as Error).message}`);
    }
  }
});

// ---------------------------------------------------------------- per-app rollback & release history

function findAppByIdOrSite(s: PublishState, idOrSite: string): AppRecord | null {
  const key = String(idOrSite ?? '').trim();
  const byId = s.apps[key.toLowerCase()];
  if (byId) return byId;
  return Object.values(s.apps).find((a) => a.siteId === key || `${a.projectId}/${a.siteId}` === key) ?? null;
}

// ---------------------------------------------------------------- Hosting emulator versions (local only, for rollback)

const EMU_TAG_RE = /^emu-[a-z0-9]+$/;
const emulatorDir = (siteId: string) => path.join(publishDir(), 'emulator', siteId);

function saveEmulatorSnapshot(siteId: string, verTag: string, entries: fb.DeployFileEntry[]) {
  if (!fb.validSiteId(siteId) || !EMU_TAG_RE.test(verTag)) return;
  const d = path.join(emulatorDir(siteId), verTag);
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  const list = entries.map((f) => {
    const sha = crypto.createHash('sha256').update(f.data!).digest('hex');
    try {
      fs.writeFileSync(path.join(d, sha), f.data!, { mode: 0o600, flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    return { webPath: f.webPath, sha };
  });
  fs.writeFileSync(path.join(d, 'files.json'), JSON.stringify(list), { mode: 0o600 });
  // The five newest versions of a site are kept.
  const all = fs.readdirSync(emulatorDir(siteId)).filter((n) => EMU_TAG_RE.test(n)).sort((a, b) => parseInt(b.slice(4), 36) - parseInt(a.slice(4), 36));
  for (const old of all.slice(5)) fs.rmSync(path.join(emulatorDir(siteId), old), { recursive: true, force: true });
}

function loadEmulatorSnapshot(siteId: string, verTag: string): fb.DeployFileEntry[] | null {
  if (!fb.validSiteId(siteId) || !EMU_TAG_RE.test(verTag)) return null;
  const d = path.join(emulatorDir(siteId), verTag);
  try {
    const list = JSON.parse(fs.readFileSync(path.join(d, 'files.json'), 'utf8')) as { webPath: string; sha: string }[];
    return list.map((f) => {
      if (!/^[a-f0-9]{64}$/.test(f.sha)) throw new Error('bad entry');
      return { webPath: f.webPath, absPath: path.join(d, f.sha), data: fs.readFileSync(path.join(d, f.sha)) };
    });
  } catch {
    return null;
  }
}

function freeLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

/** A version name of this site's (sites/<site>/versions/<id>), or a refusal naming why. */
function checkVersionOfSite(versionName: string, siteId: string) {
  if (!new RegExp(`^sites/${siteId}/versions/[A-Za-z0-9_-]{1,80}$`).test(versionName)) {
    throw new PublishError(`"${versionName}" is not a version of this app's site (${siteId}): it does not belong to it. Use a version from publish_status.`, 400);
  }
}

async function performRollback(
  appIdOrSite: string,
  requestedVersion?: string,
  approved?: { siteId: string; projectId: string },
): Promise<{ app: AppRecord; siteId: string; versionName: string; releaseName: string }> {
  const s = readState();
  const app = findAppByIdOrSite(s, appIdOrSite);
  if (!app || !app.siteId) throw new PublishError(`No deployed app matching "${appIdOrSite}".`, 404);
  // dev.6 review (P7): what the approval card named is what is rolled back, or nothing.
  if (approved && (app.siteId !== approved.siteId || app.projectId !== approved.projectId)) {
    throw new PublishError(
      `App "${app.id}" now points at ${app.projectId}/${app.siteId}, not ${approved.projectId}/${approved.siteId} that the rollback was approved for: it changed after the approval, so nothing was rolled back. Ask again.`,
      409,
    );
  }
  if (requestedVersion) checkVersionOfSite(requestedVersion, app.siteId);

  if (app.deployTarget === 'emulator') {
    // The local Hosting emulator has no release history of its own: Kriya kept each version it served there.
    const target = requestedVersion || app.releases.find((r) => r.versionName && r.versionName !== app.currentVersion)?.versionName;
    if (!target) throw new PublishError(`App "${app.id}" (${app.siteId}) has no earlier emulator version to roll back to yet.`, 409);
    checkVersionOfSite(target, app.siteId);
    const snap = loadEmulatorSnapshot(app.siteId, target.split('/').pop()!);
    if (!snap) throw new PublishError(`The emulator version ${target.split('/').pop()} is no longer kept (the five newest are).`, 409);
    const emu = await fb.dryRunHostingEmulator({ files: snap, projectId: app.projectId, port: await freeLocalPort() });
    if (!emu.ok) throw new PublishError(`Hosting emulator rollback failed: ${emu.error || `HTTP ${emu.status}`}`, 502);
    const releaseTime = now();
    const rel: fb.HostingReleaseSummary = {
      releaseName: `sites/${app.siteId}/channels/live/releases/emu-rb-${Date.now().toString(36)}`,
      versionName: target,
      type: 'ROLLBACK',
      message: `Rollback ${app.title} to ${target.split('/').pop()} (Hosting emulator)`,
      releaseTime,
      fileCount: snap.length,
    };
    const s2 = readState();
    const cur = s2.apps[app.id] ?? app;
    cur.currentVersion = target;
    cur.lastDeployAt = releaseTime;
    cur.liveUrl = emu.url;
    cur.fileCount = snap.length;
    cur.releases = [rel, ...(cur.releases ?? [])].slice(0, 10);
    saveApp(s2, cur);
    return { app: cur, siteId: cur.siteId, versionName: target, releaseName: rel.releaseName };
  }

  const token = await getAccessToken();
  const releases = await fb.listHostingReleases({ token, siteId: app.siteId, channelId: 'live', pageSize: 15, bases: apiBases() });
  const target =
    requestedVersion ||
    releases.find((r) => r.versionName && r.versionName !== app.currentVersion)?.versionName;
  if (!target) {
    throw new PublishError(`App "${app.id}" (${app.siteId}) has no earlier Hosting release to roll back to yet.`, 409);
  }

  const rb = await fb.rollbackHosting({
    token,
    siteId: app.siteId,
    versionName: target,
    message: `Rollback ${app.title} to ${target.split('/').pop()}`,
    bases: apiBases(),
  });
  const updatedReleases = await fb.listHostingReleases({ token, siteId: app.siteId, channelId: 'live', pageSize: 10, bases: apiBases() }).catch(() => [rb, ...releases]);

  const s2 = readState();
  const targetApp = s2.apps[app.id];
  if (targetApp) {
    targetApp.currentVersion = rb.versionName;
    targetApp.lastDeployAt = rb.releaseTime;
    targetApp.releases = updatedReleases;
    saveApp(s2, targetApp);
    return { app: targetApp, siteId: targetApp.siteId, versionName: rb.versionName, releaseName: rb.releaseName };
  }
  return { app, siteId: app.siteId, versionName: rb.versionName, releaseName: rb.releaseName };
}

/** One-click rollback from the per-app Publish / Status panel (panel-token authenticated user click IS the approval). */
export async function rollbackApp(appIdOrSite: string, versionName?: string): Promise<AppRecord> {
  const res = await performRollback(appIdOrSite, versionName);
  return res.app;
}

/** Refresh an app's Hosting release history from Firebase. */
export async function refreshAppReleases(appIdOrSite: string): Promise<AppRecord> {
  const s = readState();
  const app = findAppByIdOrSite(s, appIdOrSite);
  if (!app || !app.siteId) throw new PublishError(`No deployed app matching "${appIdOrSite}".`, 404);
  if (app.deployTarget === 'emulator') return app;
  const token = await getAccessToken();
  const releases = await fb.listHostingReleases({ token, siteId: app.siteId, channelId: 'live', pageSize: 10, bases: apiBases() });
  app.releases = releases;
  if (releases[0]?.versionName) app.currentVersion = releases[0].versionName;
  saveApp(s, app);
  return app;
}

/** Assistant verb rollback: takes app_id (or site_id), asks for an approval card first, then rolls back on approval. */
export async function requestRollback(a: { app_id?: string; site_id?: string; version_name?: string; approval_id?: string }, callerSession = 'master') {
  const lookup = a.app_id || a.site_id || '';
  if (!lookup) throw new PublishError('Give app_id (from publish_status) to roll back.');
  const s = readState();
  const app = findAppByIdOrSite(s, lookup);
  if (!app || !app.siteId) throw new PublishError(`No deployed app matching "${lookup}".`, 404);

  if (a.approval_id) {
    const running = inFlight.get(a.approval_id);
    if (running) await running;
    const cur = readState();
    const pend = cur.pending.find((x) => x.approvalId === a.approval_id && x.kind === 'rollback');
    if (!pend) throw new PublishError(`No rollback waits on approval ${a.approval_id}.`, 404);
    if (pend.appId !== app.id) throw new PublishError(`Approval ${a.approval_id} is for another app.`, 409);
    if (pend.done && pend.done.status !== 'running') return pend.done;
    const ap = canvas.getApproval(a.approval_id);
    if (ap.status === 'pending') return { ok: false, status: 'pending', note: 'Waiting for the user to approve the rollback.' };
    return executePending(ap);
  }

  const target = a.version_name || app.releases.find((r) => r.versionName && r.versionName !== app.currentVersion)?.versionName;
  if (!target) throw new PublishError(`No previous version found in release history for "${app.id}" (${app.siteId}).`, 409);
  checkVersionOfSite(target, app.siteId);

  const title = `Roll back “${app.title.slice(0, 44)}” (${app.siteId}.web.app) to ${target.split('/').pop()}`;
  const details = [
    `Restore “${app.title}” (${app.liveUrl || `https://${app.siteId}.web.app`}) to an earlier Firebase Hosting release.`,
    '',
    `App:              ${app.title} (${app.id})`,
    `Project:          ${app.projectId}`,
    `Site:             ${app.siteId}`,
    `Current version:  ${(app.currentVersion || '—').split('/').pop()}`,
    `Restore version:  ${target.split('/').pop()}`,
  ].join('\n');
  const extras = guard.approvalExtras(callerSession, { action: 'publish-rollback', target: `${app.id}:${app.projectId}/${app.siteId}` });
  const req = canvas.requestApproval({ title, details, ...(app.itemId ? { item_id: app.itemId } : {}), ...extras });

  s.pending.push({
    approvalId: req.approval_id,
    kind: 'rollback',
    appId: app.id,
    siteId: app.siteId,
    projectId: app.projectId,
    targetVersion: target,
    at: now(),
  });
  writeState(s);

  return {
    ok: true,
    status: 'pending',
    approval_id: req.approval_id,
    app_id: app.id,
    site_id: app.siteId,
    target_version: target,
    note: 'Nothing changes until the user approves the rollback card.',
  };
}

// ---------------------------------------------------------------- sanitized views & HTTP routes

/** Compact summary for /api/one/state (Settings → Accounts tile hint ONLY). */
export function summary() {
  const s = readState();
  return {
    connected: s.provider.connected,
    mode: s.provider.mode,
    account: s.provider.account,
    defaultProjectId: s.provider.defaultProjectId || null,
  };
}

/** Per-app records & canvas item resolution for the main panel (NEVER returns tokens). */
export function panelAppsView() {
  const s = readState();
  const appsMap = new Map<string, AppRecord>();
  for (const app of Object.values(s.apps)) appsMap.set(app.id, app);

  const itemApps: Record<string, AppRecord> = {};
  for (const item of store.state.canvas.items) {
    if (item.closed) continue;
    const found = appForCanvasItem(item);
    if (found) {
      itemApps[item.id] = found;
      if (!appsMap.has(found.id)) appsMap.set(found.id, found);
    }
  }

  return {
    provider: accountView(),
    apps: [...appsMap.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    itemApps,
    stacks: rules.STACKS,
    quotas: rules.SPARK_QUOTAS,
    blazeWarning: rules.BLAZE_NOTE,
  };
}

/** Settings → Accounts → Firebase / Google Cloud routes (/api/one/accounts/firebase*). */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: RouteCtx): Promise<boolean> {
  try {
    if ((p === '/api/one/accounts/firebase' || p === '/api/one/publish/auth') && method === 'GET') {
      const cli = await fb.checkFirebaseCli();
      // NAT-FB1: with no firebase yet, the card says Kriya sets it up on the first sign-in (and while it does).
      return ctx.json(res, 200, { ...accountView(), cli: { ...cli, ...fb.firebaseInstallStatus() } }), true;
    }
    if ((p === '/api/one/accounts/firebase/start' || p === '/api/one/publish/auth/start') && method === 'POST') {
      return ctx.json(res, 200, await startAuth()), true;
    }
    if ((p === '/api/one/accounts/firebase/code' || p === '/api/one/publish/auth/code') && method === 'POST') {
      const b = await ctx.readJson(req);
      return ctx.json(res, 200, await finishAuth(String(b.code ?? ''))), true;
    }
    if ((p === '/api/one/accounts/firebase/cancel' || p === '/api/one/publish/auth/cancel') && method === 'POST') {
      return ctx.json(res, 200, cancelAuth()), true;
    }
    if ((p === '/api/one/accounts/firebase/service-account' || p === '/api/one/publish/auth/service-account') && method === 'POST') {
      const b = await ctx.readJson(req, 128 * 1024);
      const raw = typeof b.json === 'string' ? b.json : JSON.stringify(b.json ?? '');
      return ctx.json(res, 200, await saveServiceAccount(raw)), true;
    }
    if (
      ((p === '/api/one/accounts/firebase' || p === '/api/one/publish/auth') && method === 'DELETE') ||
      (p === '/api/one/accounts/firebase/signout' && method === 'POST')
    ) {
      return ctx.json(res, 200, disconnectAuth()), true;
    }
    return false;
  } catch (e) {
    if (e instanceof PublishError || e instanceof fb.PublishFirebaseError) {
      return ctx.json(res, e.status, { error: e.message }), true;
    }
    throw e;
  }
}

/** Main panel per-app routes (/api/publish/apps*). Caller ensures auth + panel token for POSTs. */
export async function panelRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: RouteCtx): Promise<boolean> {
  try {
    if (p === '/api/publish/apps' && method === 'GET') {
      return ctx.json(res, 200, panelAppsView()), true;
    }
    const oneApp = p.match(/^\/api\/publish\/apps\/([^/]+)$/);
    if (oneApp && method === 'GET') {
      const app = getApp(decodeURIComponent(oneApp[1]!));
      if (!app) return ctx.json(res, 404, { error: 'app not found' }), true;
      return ctx.json(res, 200, { app, provider: accountView() }), true;
    }
    const act = p.match(/^\/api\/publish\/apps\/([^/]+)\/(config|refresh|rollback|plan)$/);
    if (act && method === 'POST') {
      const appId = decodeURIComponent(act[1]!);
      const kind = act[2]!;
      if (kind === 'config') {
        const b = await ctx.readJson(req);
        const app = updateAppConfig(appId, b);
        return ctx.json(res, 200, { app, ...panelAppsView() }), true;
      }
      if (kind === 'plan') {
        const app = getApp(appId);
        if (!app?.agents || !app.projectId) throw new PublishError('This app has no server for AI agents.', 404);
        return ctx.json(res, 200, { plan: await agentServer.billing({ token: await getAccessToken(), projectId: app.projectId, bases: apiBases() }) }), true;
      }
      if (kind === 'refresh') {
        const app = await refreshAppReleases(appId);
        return ctx.json(res, 200, { app, ...panelAppsView() }), true;
      }
      if (kind === 'rollback') {
        const b = await ctx.readJson(req);
        const app = await rollbackApp(appId, typeof b.versionName === 'string' && b.versionName ? b.versionName : undefined);
        return ctx.json(res, 200, { app, ...panelAppsView() }), true;
      }
    }
    return false;
  } catch (e) {
    if (e instanceof PublishError || e instanceof fb.PublishFirebaseError) {
      return ctx.json(res, e.status, { error: e.message }), true;
    }
    throw e;
  }
}
