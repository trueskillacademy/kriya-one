import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { bus } from './bus.ts';
import * as canvas from './canvas.ts';
import { paths } from './config.ts';
import * as tool from './gcloudtool.ts';
import * as guard from './guard.ts';
import { enqueue } from './inbox.ts';
import { killTree } from './killtree.ts';
import { ToolInstallError } from './managedtools.ts';
import { NATIVE_TMP, reapNativeScope, spawnNativeGuarded } from './nativeguard.ts';
import { isAllowedFolder } from './publish.ts';
import { now, store } from './store.ts';

// Settings → Sign-ins → Google Cloud CLI: the sign-in, and the only place where gcloud runs signed in
// (docs/kriya-one/GOOGLE-CLOUD.md). The same standard as Firebase publishing (publish.ts):
//
//   sign in    the server runs `gcloud auth login --no-launch-browser` in its private .one/gcloud/ folder: a link for any
//              device, then the code Google shows. An existing ~/.config/gcloud is neither read nor changed.
//   keep       the refresh token leaves gcloud's own files at once and is sealed with the vault's key in
//              .one/gcloud-secrets.json (0600); .one/gcloud.json has the account, project and waiting approvals, no token.
//   run        gcloud_run only. A run gets a one-hour access token in a file of its own, in the command sandbox, with one
//              named work folder at most. Output is cleared of tokens.
//   approve    a fixed list of read commands runs at once. Every other command waits for the owner's click on a card that
//              shows it in full, and then runs exactly as shown: same account, project and files.

export class GcloudError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------- what is kept

export type RunResult = { ok: boolean; status: 'done' | 'failed' | 'cancelled' | 'changes' | 'running'; exit_code?: number | null; stdout?: string; stderr?: string; truncated?: boolean; error?: string };
type Pending = { approvalId: string; args: string[]; folder: string | null; fingerprint: string | null; account: string; project: string; workerId: string | null; at: string; done?: RunResult };
type Saved = { version: 1; account: string | null; project: string; connectedAt: string | null; pending: Pending[] };
type Files = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void; remove: (name: string) => void; dir: () => string };

const FILE = 'gcloud.json';
const SECRET_FILE = 'gcloud-secrets.json';
const SEAL_ENTRY = 'gcloud';
const SEAL_LABEL = 'google-cloud-cli';
let files: Files | null = null;
let token: { account: string; value: string; expiresAt: number } | null = null;

export function init(f: Files) {
  files = f;
  token = null;
  flow = null;
  scrubHome(); // a sign-in that a restart cut off
}
const io = () => {
  if (!files) throw new GcloudError('Google Cloud is not available here', 503);
  return files;
};
const read = (): Saved => ({ version: 1, account: null, project: '', connectedAt: null, pending: [], ...(io().read<Saved>(FILE) ?? {}) });
const write = (s: Saved) => io().write(FILE, { ...s, pending: s.pending.slice(-50) });
const vault = () => import('./onevault.ts'); // it imports one.ts, which imports this file

async function saveRefreshToken(value: string) {
  io().write(SECRET_FILE, { schema: 1, field: (await vault()).seal(SEAL_ENTRY, SEAL_LABEL, value) });
}
async function refreshToken(): Promise<string> {
  const raw = io().read<{ field?: Parameters<Awaited<ReturnType<typeof vault>>['open']>[1] }>(SECRET_FILE);
  if (!raw?.field) throw new GcloudError('Not signed in to Google Cloud. The user signs in under Settings → Sign-ins → Google Cloud CLI.', 401);
  try {
    return (await vault()).open(SEAL_ENTRY, raw.field);
  } catch {
    throw new GcloudError('The saved Google Cloud sign-in couldn’t be opened (the vault key changed?). Sign in again under Settings → Sign-ins → Google Cloud CLI.', 500);
  }
}

// ---------------------------------------------------------------- Google's token endpoint

// gcloud's own public OAuth client (an installed app's, in its core/config.py): its refresh tokens work only with it.
const CLIENT_ID = '32555940559.apps.googleusercontent.com';
const CLIENT_SECRET = 'ZmssLNjJy2998hD4CTg2ejr2';
const OAUTH = 'https://oauth2.googleapis.com';
let http_: typeof fetch = (...a) => fetch(...a);
/** Tests: another Google. */
export const _setFetch = (f: typeof fetch | null) => void (http_ = f ?? ((...a) => fetch(...a)));

async function redeem(refresh: string): Promise<{ value: string; expiresAt: number }> {
  let r: Response;
  try {
    r = await http_(`${OAUTH}/token`, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new GcloudError('Google’s sign-in server couldn’t be reached: check this computer’s internet connection and try again', 502);
  }
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
  if (!r.ok || !j.access_token) {
    if (r.status >= 500) throw new GcloudError(`Google’s sign-in server has a problem (HTTP ${r.status}): try again in a moment`, 502);
    throw new GcloudError('The Google Cloud sign-in has ended (Google or an administrator ended it). Sign in again under Settings → Sign-ins → Google Cloud CLI.', 401);
  }
  return { value: j.access_token, expiresAt: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
}

async function accessToken(account: string): Promise<string> {
  if (token && token.account === account && token.expiresAt - Date.now() > 10 * 60_000) return token.value;
  token = { account, ...(await redeem(await refreshToken())) };
  return token.value;
}

// ---------------------------------------------------------------- sign in

type Flow = { child: ChildProcess; url: string | null; out: string; startedAt: string; closed: Promise<number>; timer: NodeJS.Timeout; finishing?: boolean };
let flow: Flow | null = null;
const FLOW_MS = 15 * 60_000;
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9/_\-.~=+%]{5,1023}$/;
const PROJECT_RE = /^(?:[a-z0-9.-]{1,100}:)?[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const loginHome = () => path.join(io().dir(), 'gcloud');

function scrubHome() {
  try {
    fs.rmSync(loginHome(), { recursive: true, force: true });
  } catch {}
}

/** Built from nothing: none of the server's tokens, and no gcloud setting of the user's. */
function loginEnv(extra: Record<string, string>): Record<string, string> {
  const home = loginHome();
  const out: Record<string, string> = { ...extra, HOME: home, CLOUDSDK_CONFIG: path.join(home, 'config'), NO_COLOR: '1' };
  for (const k of ['PATH', 'Path', 'LANG', 'SystemRoot', 'windir', 'ComSpec', 'TEMP', 'TMP', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy']) if (process.env[k]) out[k] = process.env[k]!;
  // Kriya's own proxy also gets through where IPv6 is broken; gcloud alone waits minutes there.
  const proxy = process.env.KRIYA_EGRESS_PROXY_URL;
  if (proxy && !out.HTTPS_PROXY && !out.https_proxy) out.HTTPS_PROXY = proxy;
  if (process.platform === 'win32') out.USERPROFILE = home;
  return out;
}

/** The link `gcloud auth login --no-launch-browser` prints: Google's sign-in page and nothing else. */
export function parseLoginUrl(out: string): string | null {
  const m = out.match(/https:\/\/accounts\.google\.com\/o\/oauth2\/[^\s]+(?=\s)/);
  return m ? m[0] : null;
}
const lastLine = (s: string, hide = '') => {
  const t = hide ? s.split(hide).join('[code]') : s;
  const errs = t.split('\n').map((l) => l.trim()).filter((l) => /^ERROR:/.test(l) || /ERROR: /.test(l));
  return (errs.at(-1) ?? '').replace(/^.*ERROR:\s*/, '').replace(/^\(gcloud[^)]*\)\s*/, '').slice(0, 220);
};

function endFlow() {
  const f = flow;
  flow = null;
  if (f) {
    clearTimeout(f.timer);
    if (f.child.exitCode === null && !killTree(f.child.pid, 'SIGTERM')) f.child.kill('SIGTERM');
  }
  scrubHome();
}

export async function startLogin(): Promise<View> {
  if (!tool.installedVersion()) throw new GcloudError('Install the Google Cloud CLI first', 409);
  endFlow();
  fs.mkdirSync(path.join(loginHome(), 'config'), { recursive: true, mode: 0o700 });
  const c = tool.gcloudArgv(['auth', 'login', '--no-launch-browser']);
  const child = spawn(c.file, c.args, { cwd: loginHome(), env: loginEnv(c.env), stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
  const f: Flow = { child, url: null, out: '', startedAt: now(), closed: new Promise((res) => child.on('close', (code) => res(code ?? 1))), timer: setTimeout(() => flow === f && endFlow(), FLOW_MS) };
  f.timer.unref?.();
  flow = f;
  child.stdin!.on('error', () => {});
  await new Promise<void>((resolve, reject) => {
    const stop = (m: string, status: number) => {
      if (flow === f) endFlow();
      reject(new GcloudError(m, status));
    };
    const t = setTimeout(() => stop('gcloud showed no sign-in link within 60 seconds: check this computer’s internet connection and try again', 504), 60_000);
    const onData = (d: Buffer) => {
      f.out = (f.out + d.toString('utf8')).slice(-32_768);
      const url = f.url ? null : parseLoginUrl(f.out);
      if (url) {
        f.url = url;
        clearTimeout(t);
        resolve();
      }
    };
    child.stdout!.on('data', onData);
    child.stderr!.on('data', onData);
    child.on('error', (e) => (clearTimeout(t), stop(`gcloud didn’t start: ${e.message}`, 502)));
    void f.closed.then(() => {
      clearTimeout(t);
      if (!f.url) stop(`The sign-in couldn’t be started${lastLine(f.out) ? `: ${lastLine(f.out)}` : ''}`, 502);
      else if (flow === f && !f.finishing) endFlow();
    });
  });
  return view();
}

const plain = (args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    const c = tool.gcloudArgv(args);
    execFile(c.file, c.args, { cwd: loginHome(), env: loginEnv(c.env), timeout: 60_000, windowsHide: true }, (e, out) => (e ? reject(new GcloudError('The sign-in couldn’t be read back from gcloud. Start again.', 502)) : resolve(String(out).trim())));
  });

export async function finishLogin(raw: unknown): Promise<View> {
  const code = String(raw ?? '').trim();
  if (!CODE_RE.test(code)) throw new GcloudError('That doesn’t look like the code Google showed. Copy the whole code and paste it again.');
  const f = flow;
  if (!f || f.finishing) throw new GcloudError('This sign-in has ended. Press Sign in again for a new link.', 409);
  f.finishing = true;
  try {
    f.child.stdin!.write(`${code}\n`);
    let t: NodeJS.Timeout | undefined;
    const exit = await Promise.race([f.closed, new Promise<number>((r) => (t = setTimeout(() => r(124), 60_000)))]);
    clearTimeout(t);
    if (exit !== 0) {
      const why = lastLine(f.out, code);
      throw new GcloudError(/invalid_grant/.test(why) ? 'Google didn’t accept the code: it may be used already or too old. Press Sign in again for a new link.' : `The sign-in didn’t finish${why ? `: ${why}` : ''}. Press Sign in again for a new link.`);
    }
    const account = await plain(['config', 'get-value', 'account']);
    if (!/^\S+@\S+$/.test(account)) throw new GcloudError('gcloud didn’t say which account signed in. Start again.', 502);
    const refresh = (await plain(['auth', 'print-refresh-token', account])).split('\n').at(-1)!.trim();
    const first = await redeem(refresh); // works before it is kept
    const before = read();
    await saveRefreshToken(refresh);
    token = { account, ...first };
    write({ ...before, account, project: before.account === account ? before.project : '', connectedAt: now() });
  } finally {
    if (flow === f) endFlow(); // gcloud's own plain-text copy goes, whatever happened
  }
  return view();
}

export function cancelLogin(): View {
  endFlow();
  return view();
}

export async function signOut(): Promise<View & { revoked: boolean }> {
  endFlow();
  let revoked = false;
  try {
    const r = await http_(`${OAUTH}/revoke`, { method: 'POST', body: new URLSearchParams({ token: await refreshToken() }), signal: AbortSignal.timeout(10_000) });
    revoked = r.ok;
  } catch {} // offline, or the sign-in can't be opened any more: it still goes from this computer
  token = null;
  io().remove(SECRET_FILE);
  write({ ...read(), account: null, project: '', connectedAt: null });
  return { ...view(), revoked };
}

export function setProject(raw: unknown): View {
  const project = String(raw ?? '').trim();
  if (project && !PROJECT_RE.test(project)) throw new GcloudError('A project ID has 6 to 30 small letters, digits or hyphens, like my-project-123 (not the project’s name or number)');
  const s = read();
  if (!s.account) throw new GcloudError('Sign in to Google Cloud first', 409);
  write({ ...s, project });
  return view();
}

export type View = { install: tool.GcloudInstallView; connected: boolean; account: string | null; project: string; connectedAt: string | null; loginFlow: { url: string; startedAt: string } | null };
/** What the card shows. Never a token. */
export function view(): View {
  const s = read();
  return { install: tool.installView(), connected: !!s.account, account: s.account, project: s.project, connectedAt: s.connectedAt, loginFlow: flow?.url ? { url: flow.url, startedAt: flow.startedAt } : null };
}

// ---------------------------------------------------------------- which commands need an approval

/** Commands that only read, word for word. A command that is not here waits for an approval. */
const READS = new Set(
  [
    'projects list|projects describe|projects get-iam-policy|organizations list|billing accounts list|billing projects describe|services list',
    'run services list|run services describe|run revisions list|run revisions describe|run jobs list|run jobs describe|run jobs executions list|run regions list',
    'functions list|functions describe|functions logs read|app describe|app services list|app versions list|builds list|builds describe|builds log',
    'artifacts repositories list|artifacts repositories describe|artifacts docker images list|compute instances list|compute instances describe|compute zones list|compute regions list', // native-copy: allow (gcloud's own command names)
    'compute machine-types list|compute disks list|compute networks list|compute addresses list|compute firewall-rules list|compute forwarding-rules list',
    'container clusters list|container clusters describe|sql instances list|sql instances describe|sql databases list|sql backups list|storage ls|storage buckets list|storage buckets describe', // native-copy: allow (gcloud's own command names)
    'firestore databases list|firestore indexes composite list|pubsub topics list|pubsub subscriptions list|scheduler jobs list|scheduler jobs describe|tasks queues list',
    'secrets list|secrets describe|secrets versions list|iam roles list|iam roles describe|iam service-accounts list|iam service-accounts describe|logging logs list|logging read',
    'monitoring dashboards list|dns managed-zones list|dns record-sets list',
  ].flatMap((l) => l.split('|')),
);
/** The only flags a command may have to run without an approval. */
const READ_FLAGS = new Set(['--project', '--region', '--regions', '--zone', '--zones', '--location', '--format', '--filter', '--limit', '--sort-by', '--page-size', '--uri', '--platform', '--service', '--database', '--instance', '--secret', '--job', '--repository', '--managed-zone', '--freshness', '--order', '--global', '--quiet', '--enabled', '--available']);
/** Never: they print or swap the sign-in, hide what runs from the card, or need a person at a terminal. */
const NEVER = /^(auth|config|init|components|interactive|cloud-shell|emulators|feedback|survey|docker|compute (ssh|scp|start-iap-tunnel|config-ssh)|sql connect|app instances ssh|workstations ssh)( |$)/;
const NEVER_FLAGS = new Set(['--account', '--access-token-file', '--credential-file-override', '--configuration', '--flags-file', '--log-http', '--no-log-http', '--user-output-enabled', '--no-user-output-enabled']);

const flagOf = (a: string) => a.split('=')[0]!;
/** The command's own words: what comes before the first flag, without alpha, beta or preview. */
const wordsOf = (args: string[]) => {
  const i = args.findIndex((a) => a.startsWith('-'));
  const w = i < 0 ? args : args.slice(0, i);
  return /^(alpha|beta|preview)$/.test(w[0] ?? '') ? w.slice(1) : w;
};

export function classify(args: string[]): { kind: 'read' | 'change' } | { kind: 'never'; why: string } {
  const words = wordsOf(args);
  const text = words.join(' ');
  if (!words.length || !/^[a-z][a-z0-9-]*$/.test(words[0]!)) return { kind: 'never', why: 'start with the command’s own words, for example ["projects", "list"], and put flags after them' };
  if (NEVER.test(text)) return { kind: 'never', why: `“gcloud ${words.slice(0, 2).join(' ')}” doesn’t run here: the sign-in and its settings are the user’s, in Settings → Sign-ins → Google Cloud CLI, and there is no terminal` };
  const flag = args.find((a) => NEVER_FLAGS.has(flagOf(a)));
  if (flag) return { kind: 'never', why: `${flagOf(flag)} isn’t allowed: it changes or shows the sign-in, or hides what runs` };
  const isRead = [4, 3, 2].some((n) => words.length >= n && READS.has(words.slice(0, n).join(' ')));
  return { kind: isRead && args.every((a) => !a.startsWith('-') || READ_FLAGS.has(flagOf(a))) ? 'read' : 'change' };
}

const quote = (a: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
export const commandText = (args: string[]) => ['gcloud', ...args].map(quote).join(' ');

function checkArgs(args: string[]) {
  // Control and invisible characters could make the card show something else than what runs.
  for (const a of args) if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(a)) throw new GcloudError('An argument has a line break or an invisible character: the approval card couldn’t show it');
  const c = classify(args);
  if (c.kind === 'never') throw new GcloudError(c.why, 403);
  return c.kind;
}

// ---------------------------------------------------------------- the folder a command may use

const MAX_FILES = 10_000;
const MAX_BYTES = 500 * 1024 * 1024;

/** One hash over every file of the folder (names, modes, contents), so what runs is what was approved. */
export function fingerprint(folder: string): string {
  const h = crypto.createHash('sha256');
  let n = 0;
  let bytes = 0;
  const walk = (dir: string, rel: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = `${rel}/${e.name}`;
      const p = path.join(dir, e.name);
      if (++n > MAX_FILES) throw new GcloudError(`${folder} has more than ${MAX_FILES} files: name a smaller folder with only what the command needs`);
      if (e.isSymbolicLink()) h.update(`l${r}\0${fs.readlinkSync(p)}\0`);
      else if (e.isDirectory()) (h.update(`d${r}\0`), walk(p, r));
      else if (e.isFile()) {
        const st = fs.statSync(p);
        bytes += st.size;
        if (bytes > MAX_BYTES) throw new GcloudError(`${folder} is larger than ${MAX_BYTES / 1024 / 1024} MB: name a smaller folder with only what the command needs`);
        h.update(`f${r}\0${st.mode & 0o777}\0${st.size}\0`).update(fs.readFileSync(p));
      }
    }
  };
  walk(folder, '');
  return h.digest('hex');
}

// ---------------------------------------------------------------- run

const MAX_OUT = 60_000;
export const redact = (s: string, ...secrets: string[]) => secrets.filter(Boolean).reduce((t, x) => t.split(x).join('[token]'), s).replace(/\bya29\.[\w.-]+/g, '[token]').replace(/\b1\/\/0[\w-]{20,}/g, '[token]');

type Spawner = typeof spawnNativeGuarded;
let spawner: Spawner = spawnNativeGuarded;
export const _setSpawner = (s: Spawner | null) => void (spawner = s ?? spawnNativeGuarded);

async function run(args: string[], o: { account: string; project: string; folder: string | null; timeoutMs: number }): Promise<RunResult> {
  const value = await accessToken(o.account);
  const id = `gcloud-${crypto.randomBytes(6).toString('hex')}`;
  const tmp = path.join(paths.home, NATIVE_TMP, id);
  const work = o.folder ?? path.join(tmp, 'empty');
  fs.mkdirSync(path.join(tmp, 'config'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(work, { recursive: true, mode: 0o700 });
  const tokenFile = path.join(tmp, 'access');
  let scope: string | undefined;
  try {
    fs.writeFileSync(tokenFile, value, { mode: 0o600, flag: 'wx' });
    const c = tool.gcloudArgv([...args, '--quiet']);
    const env: Record<string, string> = { ...c.env, HOME: tmp, NO_COLOR: '1', CLOUDSDK_CONFIG: path.join(tmp, 'config'), CLOUDSDK_AUTH_ACCESS_TOKEN_FILE: tokenFile, ...(o.project ? { CLOUDSDK_CORE_PROJECT: o.project } : {}) };
    for (const k of ['PATH', 'Path', 'LANG', 'SystemRoot', 'windir', 'ComSpec']) if (process.env[k]) env[k] = process.env[k]!;
    // The name has TOKEN in it, which a guarded command's environment leaves out unless it is named here.
    const { child, command } = spawner({ id, cwd: work, tmpDir: tmp, runtimeRo: [fs.realpathSync(tool.gcloudDir())] }, [c.file, ...c.args], env, { role: 'shell', passEnv: ['CLOUDSDK_AUTH_ACCESS_TOKEN_FILE'] }, { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
    scope = command.scopeUnit;
    let out = '';
    let err = '';
    let cut = false;
    const keep = (s: string, d: Buffer) => {
      const t = s + d.toString('utf8');
      if (t.length > MAX_OUT) cut = true;
      return t.slice(-MAX_OUT);
    };
    child.stdout!.on('data', (d) => (out = keep(out, d)));
    child.stderr!.on('data', (d) => (err = keep(err, d)));
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      if (!killTree(child.pid, 'SIGKILL')) child.kill('SIGKILL');
    }, o.timeoutMs);
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    }).finally(() => clearTimeout(timer));
    return {
      ok: code === 0,
      status: code === 0 ? 'done' : 'failed',
      exit_code: code,
      stdout: redact(out, value),
      stderr: redact(err, value),
      ...(cut ? { truncated: true } : {}),
      ...(late ? { error: `stopped after ${Math.round(o.timeoutMs / 60_000)} min; it may have changed something already, so check before you ask again` } : {}),
    };
  } finally {
    if (scope) await reapNativeScope(scope).catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- the gcloud_run verb

export interface WorkerBridge {
  awaitAnswer: (workerId: string) => unknown;
  messageWorker: (workerId: string, text: string, from?: string) => unknown;
}
const workersBridge: WorkerBridge = {
  awaitAnswer: async (id) => (await import('./workers.ts')).awaitAnswer(id),
  messageWorker: async (id, text, from) => (await import('./workers.ts')).messageWorker(id, text, from),
};
let bridge = workersBridge;
export const _setWorkerBridge = (b: WorkerBridge | null) => void (bridge = b ?? workersBridge);

const ASKED = 'Nothing runs until the user clicks Approve on the card. Say what the card asks, then end your turn; once it is decided you get the result, or call gcloud_run again with the same args and approval_id.';
const ASKED_WORKER = 'The owner sees the approval card. End your turn now without calling finish; Kriya runs the command when it is approved and wakes you with the result.';

const audit = (session: string, args: string[], result: 'allowed' | 'refused', approvalId: string | null, project: string, reason?: string) =>
  guard.audit({ kind: 'outward', result, action: 'gcloud', tool: 'gcloud_run', session, approvalId, target: `${project || 'no project'}: ${wordsOf(args).slice(0, 4).join(' ').slice(0, 120)}`, ...(reason ? { reason } : {}), untrusted: [] });

/** The project a command names itself, which wins over the one in Settings. */
function projectIn(args: string[]): string | null {
  let p: string | null = null;
  args.forEach((a, i) => {
    if (a === '--project') p = args[i + 1] ?? null;
    else if (a.startsWith('--project=')) p = a.slice(10);
  });
  return p;
}

export async function gcloudRun(a: { args: string[]; folder?: string; reason?: string; approval_id?: string }, session: string, workerId: string | null) {
  if (a.approval_id) return followUp(a.approval_id, a.args);
  if (!tool.installedVersion()) throw new GcloudError('The Google Cloud CLI isn’t installed. The user installs it under Settings → Sign-ins → Google Cloud CLI.', 409);
  const s = read();
  if (!s.account) throw new GcloudError('Not signed in to Google Cloud. The user signs in under Settings → Sign-ins → Google Cloud CLI.', 401);
  let kind: 'read' | 'change';
  try {
    kind = checkArgs(a.args);
  } catch (e) {
    audit(session, a.args, 'refused', null, s.project, (e as Error).message);
    throw e;
  }
  let folder: string | null = null;
  if (a.folder) {
    if (!isAllowedFolder(a.folder) || !fs.statSync(a.folder, { throwIfNoEntry: false })?.isDirectory()) throw new GcloudError(`${a.folder} isn’t a work folder gcloud may use: give the absolute path of a folder in the workspace`, 403);
    folder = fs.realpathSync(a.folder);
  }
  if (kind === 'read') {
    audit(session, a.args, 'allowed', null, s.project);
    return run(a.args, { account: s.account, project: s.project, folder, timeoutMs: 90_000 });
  }

  const command = commandText(a.args);
  const project = projectIn(a.args) ?? s.project;
  const print = folder ? fingerprint(folder) : null;
  const worker = workerId ? (store.state.workers.find((w) => w.id === workerId)?.name ?? workerId) : null;
  const details = [
    'Run this in your Google Cloud:',
    '',
    `  ${command}`,
    '',
    `Account:  ${s.account}`,
    `Project:  ${project || 'none chosen'}`,
    `Files:    ${folder ? `${folder} (it can read and upload everything in this folder)` : 'none'}`,
    ...(worker ? [`Asked by: worker "${worker}"`] : []),
    ...(a.reason ? ['', `Why (the assistant’s words): ${a.reason}`] : []),
    '',
    'It can change, cost or delete things in Google Cloud, and Kriya can’t undo it.',
  ].join('\n');
  const title = `Google Cloud: ${command.slice(0, 90)}${command.length > 90 ? '…' : ''}`;
  // Its own target, so that another command never replaces this card.
  const extras = guard.approvalExtras(session, { action: 'gcloud', target: `${project || 'no project'}: ${command}`.slice(0, 2000) });
  const req = canvas.requestApproval({ title, details, ...extras });
  const s2 = read();
  s2.pending.push({ approvalId: req.approval_id, args: a.args, folder, fingerprint: print, account: s.account, project: s.project, workerId, at: now() });
  write(s2);
  if (workerId) await bridge.awaitAnswer(workerId);
  return { ok: true, status: 'pending', approval_id: req.approval_id, command, note: workerId ? ASKED_WORKER : ASKED };
}

const inFlight = new Map<string, Promise<RunResult>>();

function decided(ap: { id: string; status: string; comment?: string | null }): Promise<RunResult> {
  let p = inFlight.get(ap.id);
  if (!p) inFlight.set(ap.id, (p = execute(ap).finally(() => inFlight.delete(ap.id))));
  return p;
}

const setDone = (id: string, done: RunResult) => {
  const s = read();
  const p = s.pending.find((x) => x.approvalId === id);
  if (p) p.done = done;
  write(s);
  return done;
};
const INTERRUPTED: RunResult = { ok: false, status: 'failed', error: 'Kriya stopped while this ran. It may have changed something: check with a read command before you ask again.' };

async function execute(ap: { id: string; status: string; comment?: string | null }): Promise<RunResult> {
  const p = read().pending.find((x) => x.approvalId === ap.id);
  if (!p) throw new GcloudError(`No Google Cloud command waits on approval ${ap.id}`, 404);
  if (p.done) return p.done.status === 'running' ? setDone(ap.id, INTERRUPTED) : p.done; // never twice
  let done: RunResult;
  if (ap.status !== 'approved') done = { ok: false, status: ap.status === 'cancelled' ? 'cancelled' : 'changes', ...(ap.comment ? { error: ap.comment } : {}) };
  else {
    setDone(ap.id, { ok: false, status: 'running' });
    const session = p.workerId ? `w-${p.workerId}` : 'master';
    try {
      if (read().account !== p.account) throw new GcloudError('Another Google account is signed in now than the one on the card: ask again');
      if (p.folder && fingerprint(p.folder) !== p.fingerprint) throw new GcloudError('Files in the folder changed after the card was shown: ask again');
      audit(session, p.args, 'allowed', ap.id, p.project);
      done = await run(p.args, { account: p.account, project: p.project, folder: p.folder, timeoutMs: 30 * 60_000 });
    } catch (e) {
      audit(session, p.args, 'refused', ap.id, p.project, (e as Error).message.slice(0, 300));
      done = { ok: false, status: 'failed', error: (e as Error).message };
    }
  }
  setDone(ap.id, done);
  const head = `${commandText(p.args).slice(0, 300)} (approval ${ap.id})`;
  const tail = [done.error, done.stdout?.trim().slice(-3000), done.stderr?.trim().slice(-3000)].filter(Boolean).join('\n');
  const text =
    done.status === 'done' ? `Done: ${head}\n${tail}` : done.status === 'failed' ? `Failed: ${head}\n${tail}` : `The user ${done.status === 'cancelled' ? 'declined' : 'asked for changes to'} ${head}${done.error ? `: ${done.error}` : ''}. Don’t run it.`;
  if (p.workerId) await Promise.resolve(bridge.messageWorker(p.workerId, text, 'gcloud')).catch((e) => console.error(`gcloud: telling worker ${p.workerId}: ${(e as Error).message}`));
  else if (ap.status === 'approved') enqueue('gcloud', text);
  return done;
}

async function followUp(id: string, args: string[]) {
  const p = read().pending.find((x) => x.approvalId === id);
  if (!p) throw new GcloudError(`No Google Cloud command waits on approval ${id}`, 404);
  if (JSON.stringify(p.args) !== JSON.stringify(args)) throw new GcloudError(`Approval ${id} is for another command`, 409);
  const ap = canvas.getApproval(id);
  if (ap.status === 'pending') return { ok: false, status: 'pending', note: 'The user has not decided yet: end your turn.' };
  if (inFlight.has(id)) return { ok: true, status: 'running', note: 'It is running: you get the result when it ends. End your turn.' };
  return decided(ap);
}

bus.on('event', (e: { type?: string; approval?: { id: string; status: string; comment?: string | null } }) => {
  if (!files || e?.type !== 'approval' || !e.approval || e.approval.status === 'pending') return;
  const ap = e.approval;
  if (read().pending.some((x) => x.approvalId === ap.id && !x.done)) void decided(ap).catch((err) => console.error(`gcloud: approval ${ap.id}: ${(err as Error).message}`));
});

// ---------------------------------------------------------------- /api/one/accounts/gcloud*

type Ctx = { json: (res: http.ServerResponse, status: number, body: unknown) => void; readJson: (req: http.IncomingMessage, limit?: number) => Promise<any> };

export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  const at = p.match(/^\/api\/one\/accounts\/gcloud(?:\/(install|remove|start|code|cancel|project|projects|signout))?$/);
  if (!at) return false;
  try {
    const send = (b: unknown) => (ctx.json(res, 200, b), true);
    if (method === 'GET' && !at[1]) return send(view());
    if (method === 'GET' && at[1] === 'projects') return send({ projects: await projects() });
    if (method !== 'POST') return false;
    switch (at[1]) {
      case 'install':
        if (!tool.canInstallGcloud()) throw new GcloudError('Kriya can’t install the Google Cloud CLI on this computer', 501);
        void tool.installGcloud().catch(() => {}); // the card follows it; its error is in the view
        return send(view());
      case 'remove':
        endFlow();
        await tool.removeGcloud();
        if (read().account) await signOut();
        return send(view());
      case 'start':
        return send(await startLogin());
      case 'code':
        return send(await finishLogin((await ctx.readJson(req)).code));
      case 'cancel':
        return send(cancelLogin());
      case 'project':
        return send(setProject((await ctx.readJson(req)).project));
      case 'signout':
        return send(await signOut());
    }
    return false;
  } catch (e) {
    if (e instanceof GcloudError || e instanceof ToolInstallError) return ctx.json(res, e.status === 401 ? 409 : e.status, { error: e.message }), true;
    throw e;
  }
}

/** The account's projects, to choose from. */
async function projects(): Promise<{ id: string; name: string }[]> {
  const s = read();
  if (!s.account) return [];
  const r = await run(['projects', 'list', '--format=json', '--limit=200', '--sort-by=projectId'], { account: s.account, project: '', folder: null, timeoutMs: 60_000 });
  if (!r.ok) throw new GcloudError(`The list of projects didn’t load${lastLine(r.stderr ?? '') ? `: ${lastLine(r.stderr ?? '')}` : r.error ? ': Google didn’t answer in time' : ''}. You can still type a project ID.`, 502);
  return (JSON.parse(r.stdout || '[]') as { projectId?: string; name?: string }[]).filter((x) => x.projectId).map((x) => ({ id: x.projectId!, name: x.name ?? '' }));
}

/** Tests. */
export const _pending = () => read().pending;
