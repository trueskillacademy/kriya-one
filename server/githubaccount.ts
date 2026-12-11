import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO } from './config.ts';
import { killTree } from './killtree.ts';
import { installGh, managedGhDir, managedGhPath, prependPath, ToolInstallError } from './managedtools.ts';
import { defaultSystemPath, findOnPath, isNative, userHomeDir } from './runtime.ts';
import { onPath } from './safeenv.ts';

// Settings → Accounts → GitHub: what the assistant and its workers build can be pushed to GitHub without pasting a
// token into Secrets (docs/kriya-one/GITHUB.md). GH1 (0.4.17-dev.5) signed in with a GitHub App of Kriya's; GH2
// (0.4.17-dev.7) signs in with GitHub CLI's own app by default, so there is nothing to register or set up:
//
//   sign in    GitHub CLI (default, method "gh"): the server runs `gh auth login --hostname github.com --git-protocol
//              https --web --insecure-storage` itself, as its own user (never the agent user, never in the jail), on a
//              private pseudo-terminal (bin/kriya-devterm-pty), with GH_CONFIG_DIR = .one/gh (0700; the agent user
//              can't read .one, the jail hides it). It reads gh's one-time code and github.com/login/device from gh's
//              output (parseGhLogin), presses Enter when gh asks, and sees gh finish. gh asks GitHub for its minimum
//              scopes (repo, read:org, gist: it can't ask for fewer); "workflow" is an opt-in on the card.
//              An organisation's own GitHub App (method "app", optional): its Client ID in Settings (setOrgApp), then
//              GitHub's device flow as GH1 did, its tokens in .one/github.json. Never an app of TrueSkill Academy's.
//   import     A `gh auth login` the user ran in the Developer terminal (the agent user's ~/.config/gh, hidden from
//              jailed commands) is offered on the card; on a click its token is copied into .one/gh (importTerminal).
//   keep       gh's own hosts.yml in .one/gh (0600). .one/github.json holds who is signed in, never the token (method
//              "gh"); for an organisation's app it holds the tokens as GH1 did.
//   hand out   credential(): only for https://github.com, never to an untrusted worker. Asked by the command jail's
//              broker (jail/gitcred.go) and by Kriya Host for a host worker's git (hostCredential in one.ts): the
//              token comes from `GH_CONFIG_DIR=.one/gh gh auth token`, server-side. Every hand-out is audited.
//   sign out   `gh auth logout`, the token revoked at GitHub (POST /credentials/revoke: no client secret), .one/gh
//              removed; the card links github.com/settings/applications to remove GitHub CLI's grant completely.
//
// Pushes still need what they needed before (the engine's own approval of the command, the guard's outward rules): a
// sign-in gives git a credential, not a permission.

const GITHUB = () => (process.env.KRIYA_GITHUB_URL || 'https://github.com').replace(/\/+$/, '');
const API = () => (process.env.KRIYA_GITHUB_API || 'https://api.github.com').replace(/\/+$/, '');
/** How long one "interval" second is (tests make it short). */
const UNIT_MS = () => Math.max(1, Number(process.env.KRIYA_GITHUB_POLL_UNIT_MS) || 1000);
const FILE = 'github.json';
const ORG_FILE = 'github-org.json';
/** Refresh when the token has less than this left. */
const MARGIN_MS = 5 * 60_000;
const PLACEHOLDER = /^(|PLACEHOLDER.*)$/;
const UA = 'Kriya-One';
const DEVICE_PAGE = 'https://github.com/login/device';
const APPLICATIONS = 'https://github.com/settings/applications';
/** gh's device code lasts 15 minutes (GitHub's default for OAuth apps). */
const GH_CODE_MS = 15 * 60_000;
const CLIENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.]{7,63}$/;
const APP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;

export class GithubError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

type Io = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void; remove: (name: string) => void; ghDir?: string };
type Repos = { owner: string; selection: 'all' | 'selected'; count: number | null }[];
type Kind = 'gh' | 'app' | 'oauth';
type Saved = {
  version: 1;
  kind: Kind;
  login: string;
  name: string | null;
  scopes: string[];
  repos: Repos;
  /** An organisation's app only (method "app"); gh keeps its own token in .one/gh. */
  access?: string;
  expiresAt: string | null;
  refresh?: string | null;
  refreshExpiresAt: string | null;
  signedInAt: string;
  lastUsedAt: string | null;
  /** gh: signed in here ("login") or copied from the Developer terminal ("terminal"). */
  source?: 'login' | 'terminal';
  /** A refresh GitHub refused: the user signs in again. */
  expired?: boolean;
};
type OrgApp = { clientId: string; app: string | null };
type AppPending = { method: 'app'; deviceCode: string; userCode: string; verificationUri: string; expiresAt: number; interval: number; timer: NodeJS.Timeout | null; gen: number };
type GhPending = { method: 'gh'; userCode: string; verificationUri: string; expiresAt: number; child: ChildProcess; gen: number; timer: NodeJS.Timeout | null };
type Pending = AppPending | GhPending;

export type AccountView = {
  /** "gh": GitHub CLI's own app (the default); "app": the organisation's own GitHub App (its Client ID in Settings). */
  method: 'gh' | 'app';
  org: OrgApp | null;
  state: 'signed-out' | 'waiting' | 'signed-in' | 'expired';
  pending?: { userCode: string; verificationUri: string; expiresAt: string };
  /** NAT-GH1: GitHub CLI is being downloaded into Kriya's own bin folder ("Preparing GitHub sign-in…"). */
  preparing?: boolean;
  account?: { login: string; name: string | null; kind: Kind; scopes: string[]; repos: Repos; expiresAt: string | null; refreshExpiresAt: string | null; signedInAt: string; lastUsedAt: string | null; source?: 'login' | 'terminal' };
  /** Where to choose the repositories (an app's installation page) or review / revoke the access on GitHub. */
  manageUrl: string;
  /** A `gh auth login` in the Developer terminal that Kriya can use too (only its account name). */
  terminal?: { login: string };
  error?: string;
};

let io: Io | null = null;
let pending: Pending | null = null;
let lastError = '';
let gen = 0;
let refreshing: Promise<Saved> | null = null;
let terminalSeen: { login: string } | null = null;
let terminalAt = 0;

export function init(files: Io) {
  io = files;
  // NAT-GH1: a gh Kriya installed before is on the PATH from the start, for the assistant, its workers and their git.
  if (!splitUser() && fs.existsSync(managedGhPath())) prependPath(managedGhDir());
}

// ---------------------------------------------------------------- which way: GitHub CLI, or the organisation's app

/** The organisation's own GitHub App: Settings (github-org.json), else KRIYA_GITHUB_CLIENT_ID (a fork's, tests). */
export function orgApp(): OrgApp | null {
  const o = io?.read<OrgApp>(ORG_FILE);
  if (o?.clientId && CLIENT_ID_RE.test(o.clientId)) return { clientId: o.clientId, app: o.app && APP_SLUG_RE.test(o.app) ? o.app : null };
  const env = (process.env.KRIYA_GITHUB_CLIENT_ID ?? '').trim();
  if (!PLACEHOLDER.test(env) && CLIENT_ID_RE.test(env)) {
    const app = (process.env.KRIYA_GITHUB_APP ?? '').trim();
    return { clientId: env, app: APP_SLUG_RE.test(app) ? app : null };
  }
  return null;
}
const method = (): 'gh' | 'app' => (orgApp() ? 'app' : 'gh');

/** Settings: an organisation's own GitHub App ({clientId, app}), or back to GitHub CLI ({clientId: ''}). */
export function setOrgApp(b: { clientId?: unknown; app?: unknown }): AccountView {
  const clientId = String(b?.clientId ?? '').trim();
  const app = String(b?.app ?? '').trim().toLowerCase();
  if (clientId && !CLIENT_ID_RE.test(clientId)) throw new GithubError('That isn’t a GitHub App’s Client ID (it looks like Iv23li… and is on the app’s page on GitHub)', 400);
  if (app && !APP_SLUG_RE.test(app)) throw new GithubError('The app’s name is the last part of github.com/apps/<name>: lowercase letters, digits and dashes', 400);
  if (saved() || pending) throw new GithubError('Sign out of GitHub first, then change how Kriya signs in', 409);
  if (!clientId) io?.remove(ORG_FILE);
  else io!.write(ORG_FILE, { clientId, app: app || null });
  lastError = '';
  return view();
}

// ---------------------------------------------------------------- gh, run by the server itself

const SYSTEM_PATH = '/usr/local/bin:/usr/bin:/bin';
/** /usr/bin first: in the image /usr/local/bin/gh is the jail's wrapper (jail/gitcred.go), the real one is /usr/bin/gh. */
const GH_DIRS = ['/usr/bin', '/bin', '/usr/local/bin', '/opt/homebrew/bin'];

/** The session user when the server and the sessions run as different users (the container), else ''. */
function splitUser(): string {
  const u = process.env.UPA_SESSION_USER || '';
  let me = '';
  try {
    me = os.userInfo().username;
  } catch {}
  return u && u !== me ? u : '';
}

/** Owned by root and writable by no one else, the file and every folder above it (its real path). */
function rootOwnedChain(file: string): boolean {
  try {
    let p = fs.realpathSync(file);
    const st = fs.statSync(p);
    if (!st.isFile() || st.uid !== 0 || st.mode & 0o022) return false;
    while (p !== path.dirname(p)) {
      p = path.dirname(p);
      const d = fs.statSync(p);
      if (d.uid !== 0 || (d.mode & 0o022 && !(d.mode & 0o1000))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The gh the server runs: KRIYA_GH_BIN (tests), else the system's (POSIX + Windows GitHub CLI paths, X14).
 * With the server and the sessions split (the container), only a gh that root installed and no one else can change:
 * one the agent could swap would run as the server and see the sign-in.
 */
export function ghBin(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (p: string) => boolean = fs.existsSync,
): string | null {
  const wanted = env.KRIYA_GH_BIN || '';
  if (wanted) return (platform === 'win32' ? path.win32.isAbsolute(wanted) : path.isAbsolute(wanted)) && (platform === 'win32' || !splitUser() || rootOwnedChain(wanted)) ? wanted : null;
  if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = env.LOCALAPPDATA || '';
    const winCands = [
      path.win32.join(pf, 'GitHub CLI', 'gh.exe'),
      path.win32.join(pf86, 'GitHub CLI', 'gh.exe'),
      ...(local ? [path.win32.join(local, 'Programs', 'GitHub CLI', 'gh.exe')] : []),
    ];
    for (const c of winCands) if (exists(c)) return c;
    const managed = managedGhPath(env, 'win32');
    if (exists(managed)) return managed;
    const found = findOnPath('gh.exe', env.PATH || env.Path, 'win32', exists) || findOnPath('gh', env.PATH || env.Path, 'win32', exists);
    return found || null;
  }
  const split = !!splitUser();
  for (const d of GH_DIRS) {
    const f = path.join(d, 'gh');
    if (exists(f) && (!split || rootOwnedChain(f))) return f;
  }
  // NAT-GH1: one person's own computer (server and sessions the same user): also gh in Kriya's managed bin folder,
  // ~/.local/bin and the PATH. Never with the server and the sessions split: the agent could have put those there.
  if (split) return null;
  const managed = managedGhPath(env, platform);
  if (exists(managed)) return managed;
  const local = path.join(userHomeDir(env, platform), '.local', 'bin', 'gh');
  if (exists(local)) return local;
  return findOnPath('gh', env.PATH, platform, exists);
}
const NO_GH = 'GitHub CLI (gh) isn’t installed where Kriya can use it on this computer';

/**
 * NAT-GH1: may Kriya download GitHub CLI itself? In Kriya Native (or KRIYA_GH_AUTO_INSTALL=1), never with the server
 * and the sessions split (only a root-installed gh is trusted there), never when KRIYA_GH_BIN names one or
 * KRIYA_GH_AUTO_INSTALL=0.
 */
export function canInstallGh(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.KRIYA_GH_BIN || env.KRIYA_GH_AUTO_INSTALL === '0') return false;
  if (splitUser()) return false;
  return env.KRIYA_GH_AUTO_INSTALL === '1' || isNative(env);
}

let installing: Promise<string> | null = null;
/** gh's path: the one found, else (where allowed) the pinned GitHub CLI downloaded into Kriya's bin folder now. */
export async function ensureGh(o: { install?: typeof installGh; find?: () => string | null } = {}): Promise<string> {
  const have = (o.find ?? ghBin)();
  if (have) return have;
  if (!canInstallGh()) throw new GithubError(NO_GH, 503);
  installing ??= (o.install ?? installGh)()
    .then((bin) => {
      prependPath(path.dirname(bin));
      console.log(`kriya-one: installed GitHub CLI into ${path.dirname(bin)}`);
      return bin;
    })
    .finally(() => (installing = null));
  try {
    return await installing;
  } catch (e) {
    const msg = e instanceof ToolInstallError ? e.message : `GitHub CLI couldn’t be installed: ${(e as Error).message}`;
    throw new GithubError(msg, e instanceof ToolInstallError ? e.status : 502);
  }
}

/** The server's private gh folder (.one/gh), made 0700 when missing. */
function ghDir(make = false): string {
  const d = io?.ghDir;
  if (!d) throw new GithubError('GitHub sign-in isn’t ready yet (no private folder)', 503);
  if (make) {
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') fs.chmodSync(d, 0o700);
  }
  return d;
}
/** Where the Developer terminal's gh keeps its sign-in: the agent user's home (devterm.ts runs it with HOME). */
const terminalHome = () => process.env.KRIYA_TERMINAL_HOME || (process.platform === 'win32' ? process.env.USERPROFILE || process.env.HOME : process.env.HOME) || os.homedir();

/** gh's environment: cross-OS, minimal (no GH_TOKEN, no proxy or CA overrides, no editor). */
export function ghEnv(home: string, configDir: string | null, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (platform === 'win32') {
    return {
      PATH: defaultSystemPath('win32', env),
      HOME: home,
      USERPROFILE: home,
      ...(configDir ? { GH_CONFIG_DIR: configDir, APPDATA: configDir } : {}),
      GH_NO_UPDATE_NOTIFIER: '1',
      GH_SPINNER_DISABLED: '1',
      GH_BROWSER: '',
      BROWSER: '',
      GH_EDITOR: '',
      GH_PAGER: '',
    };
  }
  return {
    PATH: SYSTEM_PATH,
    HOME: home,
    ...(configDir ? { GH_CONFIG_DIR: configDir } : {}),
    LANG: 'C.UTF-8',
    TERM: 'xterm-256color',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_SPINNER_DISABLED: '1',
    GH_BROWSER: 'true',
    BROWSER: 'true',
    GH_EDITOR: 'false',
    GH_PAGER: 'cat',
  };
}

/** Run gh to the end (stdout kept in memory, never logged). */
function gh(args: string[], o: { home: string; configDir: string | null; input?: string; timeoutMs?: number; sessionUser?: boolean }): Promise<{ code: number; out: string; err: string }> {
  const bin = ghBin();
  if (!bin) return Promise.reject(new GithubError(NO_GH, 503));
  // sessionUser: the Developer terminal's own gh, run as that terminal's user (the agent user in the container), since
  // its files are that user's (0600); never the other way round (the server's private folder is never given to it).
  const run = o.sessionUser ? { file: bin, args: args, env: ghEnv(o.home, o.configDir) } : { file: bin, args, env: ghEnv(o.home, o.configDir) };
  return new Promise((resolve) => {
    const c = execFile(run.file, run.args, { env: run.env, cwd: fs.existsSync(o.configDir ?? o.home) ? (o.configDir ?? o.home) : os.tmpdir(), timeout: o.timeoutMs ?? 30_000, maxBuffer: 1024 * 1024, windowsHide: true }, (err, out, e) => {
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0;
      resolve({ code, out: String(out), err: String(e) });
    });
    c.stdin?.end(o.input ?? '');
  });
}

/**
 * What gh prints for its device flow: the one-time code, GitHub's page (github.com's own only), whether it waits for
 * Enter. gh 2.45 to a pipe: "! First copy your one-time code: XXXX-XXXX\nOpen this URL to continue in your web
 * browser: https://github.com/login/device"; on a terminal, coloured, "Press Enter to open github.com in your
 * browser..." instead of the URL. On a machine whose git doesn't name gh as its credential helper yet, gh first asks
 * "Authenticate Git with your GitHub credentials? (Y/n)" (askGit; the server answers no: Kriya hands git the sign-in
 * itself), its prompt asking the terminal where the cursor is (ESC[6n) first.
 */
export function parseGhLogin(raw: string): { code: string | null; url: string | null; pressEnter: boolean; askGit: boolean } {
  const t = String(raw ?? '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
  const code = t.match(/one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})(?![A-Z0-9-])/)?.[1] ?? null;
  const url = t.match(/(https:\/\/github\.com\/login\/device)(?![\w.-])/)?.[1] ?? null;
  return { code, url, pressEnter: /Press Enter to open/i.test(t), askGit: /Authenticate Git with your GitHub credentials\?/i.test(t) };
}

/** A pty frame for bin/kriya-devterm-pty (kind "d": keystrokes). */
const frame = (s: string) => {
  const b = Buffer.from(s);
  const h = Buffer.alloc(5);
  h.write('d', 0);
  h.writeUInt32BE(b.length, 1);
  return Buffer.concat([h, b]);
};

/** The plain words for how gh's sign-in ended. */
function ghWhy(text: string): string {
  const t = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  if (/access_denied|denied your application/i.test(t)) return WHY.access_denied!;
  if (/expired_token|token_expired|code expired/i.test(t)) return WHY.expired_token!;
  if (/could not resolve|dial tcp|timeout|network/i.test(t)) return 'GitHub couldn’t be reached from this computer: check its internet connection and try again.';
  return 'GitHub CLI stopped before the sign-in finished: try again.';
}

async function startGh(o: { workflow?: boolean }): Promise<AccountView> {
  const bin = await ensureGh();
  const dir = ghDir(true);
  const args = ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web', '--insecure-storage', ...(o.workflow ? ['--scopes', 'workflow'] : [])];
  // X14: On POSIX with python3, use the private PTY helper; on Windows (or POSIX without python3), spawn gh directly.
  const usePty = process.platform !== 'win32' && !!onPath('python3');
  const sendInput = (text: string) => (usePty ? frame(text) : text);
  const child = usePty
    ? spawn('python3', ['-I', path.join(REPO, 'bin', 'kriya-devterm-pty'), '--', bin, ...args], { env: { ...ghEnv(dir, dir), KRIYA_DEVTERM_SIZE: '120 40' }, cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], detached: true, windowsHide: true })
    : spawn(bin, args, { env: ghEnv(dir, dir), cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
  const my = ++gen;
  let out = '';
  let entered = false;
  let answeredGit = false;
  let tail = '';
  return new Promise<AccountView>((resolve, reject) => {
    let settled = false;
    const fail = (e: GithubError) => {
      if (settled) return;
      settled = true;
      reject(e);
    };
    const firstWait = setTimeout(() => {
      fail(new GithubError('GitHub CLI didn’t show a code within 30 seconds: check this computer’s internet connection and try again', 504));
      kill(child);
    }, 30_000);
    const onData = (d: Buffer) => {
      const chunk = d.toString('utf8');
      // gh's prompts ask the terminal where the cursor is (ESC[6n) and wait for the answer: a terminal's own reply.
      const asks = (tail + chunk).split('\x1b[6n').length - 1;
      for (let i = 0; i < asks; i++) child.stdin?.write(sendInput('\x1b[1;1R'));
      tail = asks ? '' : (tail + chunk).slice(-3);
      out = (out + chunk).slice(-16_384);
      const p = parseGhLogin(out);
      if (p.askGit && !answeredGit && !p.code) {
        answeredGit = true;
        child.stdin?.write(sendInput('n'));
        setTimeout(() => child.stdin?.write(sendInput('\r')), 50).unref?.();
      }
      if (p.pressEnter && !entered) {
        entered = true;
        child.stdin?.write(sendInput('\r'));
      }
      if (p.code && !settled && gen === my) {
        settled = true;
        clearTimeout(firstWait);
        const gp: GhPending = { method: 'gh', userCode: p.code, verificationUri: p.url ?? DEVICE_PAGE, expiresAt: Date.now() + GH_CODE_MS, child, gen: my, timer: null };
        gp.timer = setTimeout(() => {
          if (pending === gp) {
            endGh(gp, WHY.expired_token!);
            kill(child);
          }
        }, GH_CODE_MS);
        gp.timer.unref?.();
        pending = gp;
        resolve(view());
      }
    };
    child.stdout!.on('data', onData);
    child.stderr!.on('data', onData);
    child.on('error', () => fail(new GithubError('GitHub CLI couldn’t be started on this computer', 503)));
    child.on('close', async (code) => {
      clearTimeout(firstWait);
      if (!settled) return fail(new GithubError(ghWhy(out), 502));
      const p = pending;
      if (!p || p.method !== 'gh' || p.child !== child) return; // cancelled, or a newer sign-in
      if (code !== 0) return endGh(p, ghWhy(out));
      try {
        await keepGh('login');
        if (pending === p) {
          if (p.timer) clearTimeout(p.timer);
          pending = null;
        }
      } catch (e) {
        endGh(p, `Signed in, but GitHub didn’t say who you are: ${(e as Error).message}`);
      }
    });
  });
}

function kill(child: ChildProcess) {
  // X3: cross-OS process tree termination (taskkill /T /F on Windows, process group SIGTERM on POSIX).
  if (!killTree(child.pid, 'SIGTERM')) {
    try {
      child.kill('SIGTERM');
    } catch {}
  }
}

function endGh(p: GhPending, why: string) {
  if (pending !== p) return;
  if (p.timer) clearTimeout(p.timer);
  pending = null;
  lastError = why;
}

/** gh's scopes from `gh auth status` ("- Token scopes: 'gist', 'read:org', 'repo'"). */
const scopesOf = (status: string) =>
  (status.match(/Token scopes:\s*(.*)/)?.[1] ?? '')
    .split(',')
    .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
    .filter((s) => /^[a-z:_]+$/.test(s))
    .sort();

/** After gh signed in (or took the terminal's token): who it is, its scopes; kept without the token. */
async function keepGh(source: 'login' | 'terminal'): Promise<Saved> {
  const dir = ghDir();
  const u = await gh(['api', 'user'], { home: dir, configDir: dir });
  let who: any = null;
  try {
    who = JSON.parse(u.out);
  } catch {}
  if (u.code !== 0 || typeof who?.login !== 'string') throw new Error(`gh api user: ${u.code}`);
  const st = await gh(['auth', 'status', '--hostname', 'github.com'], { home: dir, configDir: dir });
  const s: Saved = { version: 1, kind: 'gh', login: who.login, name: typeof who.name === 'string' && who.name ? who.name : null, scopes: scopesOf(st.out + '\n' + st.err), repos: [], expiresAt: null, refreshExpiresAt: null, signedInAt: new Date().toISOString(), lastUsedAt: null, source };
  io!.write(FILE, s);
  console.log(`kriya-one: signed in to GitHub as ${s.login} (GitHub CLI${source === 'terminal' ? ', from the Developer terminal' : ''})`);
  return s;
}

/** gh's token from the server's private folder (never logged, never kept elsewhere). */
async function ghToken(): Promise<string> {
  const dir = ghDir();
  if (!fs.existsSync(dir)) return '';
  const r = await gh(['auth', 'token', '--hostname', 'github.com'], { home: dir, configDir: dir });
  const t = r.out.trim();
  return r.code === 0 && /^[A-Za-z0-9_]{20,255}$/.test(t) ? t : '';
}

// ---------------------------------------------------------------- the Developer terminal's own gh sign-in (PART 2)

/** Is there a `gh auth login` in the Developer terminal (its hosts.yml for github.com)? Only the account name is read. */
export async function probeTerminal(force = false): Promise<{ login: string } | null> {
  if (!force && Date.now() - terminalAt < 3_000) return terminalSeen;
  terminalAt = Date.now();
  terminalSeen = null;
  try {
    const winHosts = process.platform === 'win32' && process.env.APPDATA ? path.join(process.env.APPDATA, 'GitHub CLI', 'hosts.yml') : '';
    const f = winHosts && fs.existsSync(winHosts) ? winHosts : path.join(terminalHome(), '.config', 'gh', 'hosts.yml');
    let t = '';
    if (process.platform === 'win32') {
      const st = fs.lstatSync(f);
      if (!st.isFile() || st.size > 64 * 1024) return terminalSeen;
      t = fs.readFileSync(f, 'utf8');
    } else {
      // The user's own file, but still only a plain file, opened without waiting.
      const fd = fs.openSync(f, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
      try {
        if (!fs.fstatSync(fd).isFile()) return terminalSeen;
        const b = Buffer.alloc(64 * 1024);
        t = b.subarray(0, fs.readSync(fd, b, 0, b.length, 0)).toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    }
    t = t.slice(0, 64 * 1024);
    const block = t.split(/^(?=\S)/m).find((b) => /^github\.com:/.test(b)) ?? '';
    const login = block.match(/^\s{2,4}user:\s*["']?([A-Za-z0-9-]{1,39})["']?\s*$/m)?.[1];
    if (login) terminalSeen = { login };
  } catch {}
  return terminalSeen;
}

/** "Use this GitHub sign-in for Kriya's workers too": the terminal's gh token, copied into the server's gh folder. */
export async function importTerminal(): Promise<AccountView> {
  if (method() !== 'gh') throw new GithubError('Kriya signs in with your organisation’s GitHub App here: a GitHub CLI sign-in can’t be used', 409);
  if (saved() || pending) throw new GithubError('Already signed in to GitHub here: sign out first', 409);
  const t = await probeTerminal(true);
  if (!t) throw new GithubError('No GitHub CLI sign-in in the Developer terminal (run `gh auth login` there first)', 404);
  // gh reads it the way the terminal does (HOME = the terminal's home); the token goes to the server's gh on stdin.
  const r = await gh(['auth', 'token', '--hostname', 'github.com'], { home: terminalHome(), configDir: null, sessionUser: true });
  const token = r.out.trim();
  if (r.code !== 0 || !/^[A-Za-z0-9_]{20,255}$/.test(token)) throw new GithubError('The Developer terminal’s GitHub CLI sign-in couldn’t be read: sign in there again, or sign in here', 502);
  const dir = ghDir(true);
  const l = await gh(['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--insecure-storage', '--with-token'], { home: dir, configDir: dir, input: token + '\n' });
  if (l.code !== 0) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new GithubError('GitHub didn’t accept the Developer terminal’s sign-in any more: sign in here instead', 401);
  }
  try {
    await keepGh('terminal');
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new GithubError(`GitHub didn’t say who that sign-in is: ${(e as Error).message}`, 502);
  }
  lastError = '';
  terminalAt = 0;
  return view();
}

// ---------------------------------------------------------------- the view

const saved = () => io?.read<Saved>(FILE) ?? null;
const iso = (ms: number) => new Date(ms).toISOString();
const manageUrl = (m: 'gh' | 'app', org: OrgApp | null, kind?: Kind) =>
  m === 'gh' || kind === 'oauth' ? APPLICATIONS : org?.app ? `https://github.com/apps/${org.app}/installations/new` : 'https://github.com/settings/apps/authorizations';

export function view(): AccountView {
  const s = saved();
  const org = orgApp();
  const m: 'gh' | 'app' = s ? (s.kind === 'gh' ? 'gh' : 'app') : org ? 'app' : 'gh';
  const base = { method: m, org, manageUrl: manageUrl(m, org, s?.kind) };
  if (installing && !pending) return { ...base, state: 'signed-out', preparing: true };
  if (pending) return { ...base, state: 'waiting', pending: { userCode: pending.userCode, verificationUri: pending.verificationUri, expiresAt: iso(pending.expiresAt) } };
  if (s && (s.kind === 'gh' || s.access)) {
    const { login, name, kind, scopes, repos, expiresAt, refreshExpiresAt, signedInAt, lastUsedAt, source } = s;
    return { ...base, state: s.expired ? 'expired' : 'signed-in', account: { login, name, kind, scopes, repos: repos ?? [], expiresAt, refreshExpiresAt, signedInAt, lastUsedAt, ...(source ? { source } : {}) } };
  }
  const offer = m === 'gh' && terminalSeen ? { terminal: { login: terminalSeen.login } } : {};
  return { ...base, state: 'signed-out', ...offer, ...(lastError ? { error: lastError } : {}) };
}

// ---------------------------------------------------------------- an organisation's own GitHub App (GH1's device flow)

async function post(url: string, body: Record<string, string>): Promise<Record<string, any>> {
  const r = await fetch(url, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': UA }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  const t = await r.text();
  try {
    return { ...JSON.parse(t), _status: r.status };
  } catch {
    return { error: `http_${r.status}`, _status: r.status };
  }
}
async function get(p: string, token: string): Promise<{ status: number; body: any; scopes: string | null }> {
  const r = await fetch(API() + p, { headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': UA, 'x-github-api-version': '2022-11-28' }, signal: AbortSignal.timeout(20_000) });
  let body: any = null;
  try {
    body = await r.json();
  } catch {}
  return { status: r.status, body, scopes: r.headers.get('x-oauth-scopes') };
}

/** Start a sign-in: GitHub CLI's (default), or the organisation's app's device flow. The code waits on the card. */
export async function start(o: { workflow?: boolean } = {}): Promise<AccountView> {
  cancel();
  lastError = '';
  const org = orgApp();
  if (!org) return startGh({ workflow: o.workflow === true });
  const r = await post(`${GITHUB()}/login/device/code`, { client_id: org.clientId });
  if (!r.device_code || !r.user_code) throw new GithubError(r.error === 'device_flow_disabled' ? 'GitHub said sign-in with a code isn’t switched on for your organisation’s GitHub app (its settings on GitHub: Enable Device Flow)' : `GitHub didn’t give a code (${String(r.error_description ?? r.error ?? r._status).slice(0, 120)})`, 502);
  const p: AppPending = {
    method: 'app',
    deviceCode: String(r.device_code),
    userCode: String(r.user_code),
    verificationUri: /^https:\/\/github\.com\//.test(String(r.verification_uri)) ? String(r.verification_uri) : DEVICE_PAGE,
    expiresAt: Date.now() + Math.max(60, Number(r.expires_in) || 900) * 1000,
    interval: Math.max(1, Number(r.interval) || 5),
    timer: null,
    gen: ++gen,
  };
  pending = p;
  schedule(p);
  return view();
}

function schedule(p: AppPending) {
  p.timer = setTimeout(() => void poll(p), p.interval * UNIT_MS());
  p.timer.unref?.();
}

const WHY: Record<string, string> = {
  access_denied: 'You cancelled on GitHub: nothing was signed in.',
  expired_token: 'The code ran out before it was entered: start again for a new one.',
  token_expired: 'The code ran out before it was entered: start again for a new one.',
  device_flow_disabled: 'GitHub said sign-in with a code isn’t switched on for your organisation’s GitHub app.',
  incorrect_client_credentials: 'GitHub doesn’t know this Client ID: check it in Settings → Accounts → GitHub.',
};

async function poll(p: AppPending) {
  if (pending !== p || p.gen !== gen) return;
  if (Date.now() > p.expiresAt) return end(p, WHY.expired_token!);
  let r: Record<string, any>;
  try {
    r = await post(`${GITHUB()}/login/oauth/access_token`, { client_id: orgApp()?.clientId ?? '', device_code: p.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
  } catch {
    if (pending === p) schedule(p); // the network: try again at the same pace
    return;
  }
  if (pending !== p) return;
  if (r.access_token) {
    try {
      await keep(r);
      pending = null;
    } catch (e) {
      end(p, `Signed in, but GitHub didn’t say who you are: ${(e as Error).message}`);
    }
    return;
  }
  if (r.error === 'authorization_pending') return schedule(p);
  if (r.error === 'slow_down') {
    // GitHub adds 5 seconds and says the new interval; keep to it from now on.
    p.interval = Number(r.interval) > p.interval ? Number(r.interval) : p.interval + 5;
    return schedule(p);
  }
  end(p, WHY[r.error] ?? `GitHub refused the sign-in (${String(r.error ?? r._status).slice(0, 80)}).`);
}

function end(p: AppPending, why: string) {
  if (pending !== p) return;
  if (p.timer) clearTimeout(p.timer);
  pending = null;
  lastError = why;
}

const expiry = (secs: unknown) => (Number(secs) > 0 ? iso(Date.now() + Number(secs) * 1000) : null);

async function who(token: string): Promise<{ login: string; name: string | null; scopes: string[]; kind: 'app' | 'oauth'; repos: Repos }> {
  const u = await get('/user', token);
  if (u.status !== 200 || typeof u.body?.login !== 'string') throw new Error(`GET /user: ${u.status}`);
  const kind: 'app' | 'oauth' = token.startsWith('ghu_') ? 'app' : 'oauth';
  const scopes = (u.scopes ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return { login: u.body.login, name: typeof u.body.name === 'string' ? u.body.name : null, scopes, kind, repos: kind === 'app' ? await repos(token) : [] };
}

/** A GitHub App's installations the user can reach: whose, all or chosen repositories, how many. */
async function repos(token: string): Promise<Repos> {
  try {
    const r = await get('/user/installations?per_page=20', token);
    const out: Repos = [];
    for (const i of (r.body?.installations ?? []).slice(0, 20)) {
      const sel = i?.repository_selection === 'all' ? 'all' : 'selected';
      let count: number | null = null;
      if (Number.isInteger(i?.id)) {
        const c = await get(`/user/installations/${i.id}/repositories?per_page=1`, token);
        if (c.status === 200 && Number.isInteger(c.body?.total_count)) count = c.body.total_count;
      }
      out.push({ owner: String(i?.account?.login ?? ''), selection: sel, count });
    }
    return out;
  } catch {
    return [];
  }
}

async function keep(r: Record<string, any>): Promise<Saved> {
  const access = String(r.access_token);
  const w = await who(access);
  const s: Saved = {
    version: 1,
    ...w,
    access,
    expiresAt: expiry(r.expires_in),
    refresh: r.refresh_token ? String(r.refresh_token) : null,
    refreshExpiresAt: expiry(r.refresh_token_expires_in),
    signedInAt: new Date().toISOString(),
    lastUsedAt: null,
  };
  io!.write(FILE, s);
  console.log(`kriya-one: signed in to GitHub as ${w.login} (${w.kind === 'app' ? 'your organisation’s GitHub app' : 'OAuth app'})`);
  return s;
}

export function cancel(): AccountView {
  const p = pending;
  pending = null;
  gen++;
  if (p?.timer) clearTimeout(p.timer);
  if (p?.method === 'gh') kill(p.child);
  return view();
}

async function revoke(tokens: string[]): Promise<boolean> {
  if (!tokens.length) return false;
  try {
    const r = await fetch(`${API()}/credentials/revoke`, { method: 'POST', headers: { accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': UA }, body: JSON.stringify({ credentials: tokens }), signal: AbortSignal.timeout(20_000) });
    return r.status >= 200 && r.status < 300;
  } catch {
    return false;
  }
}

/**
 * Sign out. GitHub CLI: `gh auth logout`, the token revoked at GitHub (not one copied from the Developer terminal:
 * that one is still the terminal's), the private folder removed. An organisation's app: both tokens revoked.
 */
export async function signOut(): Promise<AccountView & { revoked: boolean; loggedOut?: boolean; revokeUrl: string }> {
  cancel();
  const s = saved();
  let revoked = false;
  let loggedOut: boolean | undefined;
  if (s?.kind === 'gh' || (!s && io?.ghDir && fs.existsSync(io.ghDir))) {
    const dir = ghDir();
    const token = await ghToken().catch(() => '');
    const l = await gh(['auth', 'logout', '--hostname', 'github.com'], { home: dir, configDir: dir }).catch(() => ({ code: 1 }));
    loggedOut = l.code === 0;
    if (token && s?.source !== 'terminal') revoked = await revoke([token]);
    fs.rmSync(dir, { recursive: true, force: true });
  } else if (s?.access) {
    revoked = await revoke([s.access, s.refresh].filter((x): x is string => !!x));
  }
  io?.remove(FILE);
  lastError = '';
  terminalAt = 0;
  if (s?.login) console.log(`kriya-one: signed out of GitHub (${s.login}); revoked at GitHub: ${revoked ? 'yes' : 'no'}`);
  return { ...view(), revoked, ...(loggedOut !== undefined ? { loggedOut } : {}), revokeUrl: APPLICATIONS };
}

async function refresh(s: Saved): Promise<Saved> {
  const r = await post(`${GITHUB()}/login/oauth/access_token`, { client_id: orgApp()?.clientId ?? '', grant_type: 'refresh_token', refresh_token: s.refresh! });
  if (!r.access_token) {
    io!.write(FILE, { ...s, expired: true });
    throw new GithubError('The GitHub sign-in ran out: sign in again in Settings → Accounts', 401);
  }
  const next: Saved = { ...s, access: String(r.access_token), expiresAt: expiry(r.expires_in), refresh: r.refresh_token ? String(r.refresh_token) : s.refresh, refreshExpiresAt: r.refresh_token ? expiry(r.refresh_token_expires_in) : s.refreshExpiresAt, expired: false };
  io!.write(FILE, next);
  return next;
}

export type Caller = { session: string; role: 'master' | 'worker'; untrusted?: boolean };

/**
 * The token for git or gh in a jailed command (the jail's broker, jail/gitcred.go) or a host worker's git (Kriya Host,
 * one.ts hostCredential). github.com only; never for an untrusted worker. GitHub CLI: `gh auth token` from the
 * server's private folder; an organisation's app: its token, refreshed first when it runs out within 5 minutes.
 */
export async function credential(req: { host?: unknown; purpose?: unknown }, caller: Caller): Promise<{ username: string; password: string; login: string }> {
  const host = String(req.host ?? '').toLowerCase();
  if (host !== 'github.com') throw new GithubError('Kriya’s GitHub sign-in is for github.com only', 403);
  if (caller.untrusted) throw new GithubError('an untrusted worker can’t use the GitHub sign-in', 403);
  let s = saved();
  if (s?.kind === 'gh') {
    const token = await ghToken();
    if (!token) throw new GithubError('not signed in to GitHub (Settings → Accounts): GitHub CLI has no sign-in here', 404);
    io!.write(FILE, { ...s, lastUsedAt: new Date().toISOString() });
    return { username: 'x-access-token', password: token, login: s.login };
  }
  if (!s?.access) throw new GithubError('not signed in to GitHub (Settings → Accounts)', 404);
  if (s.expired) throw new GithubError('The GitHub sign-in ran out: sign in again in Settings → Accounts', 401);
  if (s.expiresAt && Date.parse(s.expiresAt) - Date.now() < MARGIN_MS) {
    if (!s.refresh) {
      io!.write(FILE, { ...s, expired: true });
      throw new GithubError('The GitHub sign-in ran out: sign in again in Settings → Accounts', 401);
    }
    const cur = s;
    refreshing ??= refresh(cur).finally(() => (refreshing = null));
    s = await refreshing;
  }
  io!.write(FILE, { ...s, lastUsedAt: new Date().toISOString() });
  return { username: 'x-access-token', password: s.access!, login: s.login };
}

/** For tests: forget the pending sign-in, sign out locally (no GitHub call, no gh run). */
export async function reset() {
  cancel();
  lastError = '';
  io?.remove(FILE);
  if (io?.ghDir) fs.rmSync(io.ghDir, { recursive: true, force: true });
  terminalSeen = null;
  terminalAt = 0;
}
