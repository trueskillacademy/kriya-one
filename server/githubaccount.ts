import fs from 'node:fs';
import path from 'node:path';
import { REPO } from './config.ts';

// GH1 (0.4.17) · Settings → Accounts → GitHub: "Sign in to GitHub" with a link and a code, so what the assistant and
// its workers build can be pushed to GitHub without pasting a token into Secrets (docs/kriya-one/GITHUB.md).
//
//   sign in    GitHub's OAuth device flow (POST /login/device/code, then poll /login/oauth/access_token): the card shows
//              a short code and github.com/login/device; it works with no public URL, as `gh auth login --web` does.
//              Kriya's GitHub App (owned by TrueSkill Academy; its Client ID in release-identity.json, `github.clientId`)
//              is a public client: no client secret anywhere. A GitHub App's user token only reaches the repositories
//              the user chose when installing the app, lasts 8 hours and comes with a refresh token (6 months); an
//              OAuth app's (if the Client ID is one) has scopes and no expiry. Both work here.
//   keep       .one/github.json, the server's own file (upa, 0600; the agent user can't read .one): the tokens, the
//              account, when it runs out. Never in secrets.json (that one reaches the sessions' environment), never in
//              a view, an answer or a log line.
//   hand out   credential(): only for https://github.com, only to a trusted session (never an untrusted worker), asked
//              by the command jail's broker (jail/gitcred.go) when git, run by a jailed command, needs it for a push
//              or fetch; refreshed first when it runs out within 5 minutes. Every hand-out is in the guard's audit.
//   sign out   both tokens revoked at GitHub (POST /credentials/revoke: needs no client secret), the file removed.
//
// Pushes still need what they needed before (the engine's own approval of the command, the guard's outward rules):
// a sign-in gives git a credential, not a permission.

const GITHUB = () => (process.env.KRIYA_GITHUB_URL || 'https://github.com').replace(/\/+$/, '');
const API = () => (process.env.KRIYA_GITHUB_API || 'https://api.github.com').replace(/\/+$/, '');
/** How long one "interval" second is (tests make it short). */
const UNIT_MS = () => Math.max(1, Number(process.env.KRIYA_GITHUB_POLL_UNIT_MS) || 1000);
const FILE = 'github.json';
/** Refresh when the token has less than this left. */
const MARGIN_MS = 5 * 60_000;
const PLACEHOLDER = /^(|PLACEHOLDER.*)$/;
const UA = 'Kriya-One';

export class GithubError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

type Io = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void; remove: (name: string) => void };
type Repos = { owner: string; selection: 'all' | 'selected'; count: number | null }[];
type Saved = {
  version: 1;
  kind: 'app' | 'oauth';
  login: string;
  name: string | null;
  scopes: string[];
  repos: Repos;
  access: string;
  expiresAt: string | null;
  refresh: string | null;
  refreshExpiresAt: string | null;
  signedInAt: string;
  lastUsedAt: string | null;
  /** A refresh GitHub refused: the user signs in again. */
  expired?: boolean;
};
type Pending = { deviceCode: string; userCode: string; verificationUri: string; expiresAt: number; interval: number; timer: NodeJS.Timeout | null; gen: number };

export type AccountView = {
  configured: boolean;
  state: 'signed-out' | 'waiting' | 'signed-in' | 'expired';
  pending?: { userCode: string; verificationUri: string; expiresAt: string };
  account?: { login: string; name: string | null; kind: 'app' | 'oauth'; scopes: string[]; repos: Repos; expiresAt: string | null; refreshExpiresAt: string | null; signedInAt: string; lastUsedAt: string | null };
  /** Where to choose the repositories (a GitHub App's installation page) or review the access on GitHub. */
  manageUrl: string;
  error?: string;
};

let io: Io | null = null;
let pending: Pending | null = null;
let lastError = '';
let gen = 0;
let refreshing: Promise<Saved> | null = null;

export function init(files: Io) {
  io = files;
}

function identity(): { clientId: string; app: string } {
  try {
    const id = JSON.parse(fs.readFileSync(path.join(REPO, 'release-identity.json'), 'utf8'));
    return { clientId: String(id?.github?.clientId ?? ''), app: String(id?.github?.app ?? '') };
  } catch {
    return { clientId: '', app: '' };
  }
}
/** The app's Client ID: KRIYA_GITHUB_CLIENT_ID (a fork's own app, tests), else release-identity.json; '' when a placeholder. */
export function clientId(): string {
  const v = (process.env.KRIYA_GITHUB_CLIENT_ID ?? identity().clientId).trim();
  return PLACEHOLDER.test(v) ? '' : v;
}
const manageUrl = (kind?: 'app' | 'oauth') => {
  const app = (process.env.KRIYA_GITHUB_APP ?? identity().app).trim();
  return kind !== 'oauth' && app ? `https://github.com/apps/${app}/installations/new` : kind === 'oauth' ? 'https://github.com/settings/applications' : 'https://github.com/settings/apps/authorizations';
};

const saved = () => io?.read<Saved>(FILE) ?? null;
const iso = (ms: number) => new Date(ms).toISOString();

export function view(): AccountView {
  const s = saved();
  const base = { configured: !!clientId(), manageUrl: manageUrl(s?.kind) };
  if (pending) return { ...base, state: 'waiting', pending: { userCode: pending.userCode, verificationUri: pending.verificationUri, expiresAt: iso(pending.expiresAt) } };
  if (s?.access) {
    const { login, name, kind, scopes, repos, expiresAt, refreshExpiresAt, signedInAt, lastUsedAt } = s;
    return { ...base, state: s.expired ? 'expired' : 'signed-in', account: { login, name, kind, scopes, repos, expiresAt, refreshExpiresAt, signedInAt, lastUsedAt } };
  }
  return { ...base, state: 'signed-out', ...(lastError ? { error: lastError } : {}) };
}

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

/** Start a sign-in: GitHub's code for the user to type at github.com/login/device. Polls in the background. */
export async function start(): Promise<AccountView> {
  const id = clientId();
  if (!id) throw new GithubError('Sign in to GitHub is not set up in this version of Kriya One yet (no GitHub app Client ID)', 409);
  cancel();
  lastError = '';
  const r = await post(`${GITHUB()}/login/device/code`, { client_id: id });
  if (!r.device_code || !r.user_code) throw new GithubError(r.error === 'device_flow_disabled' ? 'GitHub said sign-in with a code isn’t switched on for Kriya’s GitHub app' : `GitHub didn’t give a code (${String(r.error_description ?? r.error ?? r._status).slice(0, 120)})`, 502);
  const p: Pending = {
    deviceCode: String(r.device_code),
    userCode: String(r.user_code),
    verificationUri: /^https:\/\/github\.com\//.test(String(r.verification_uri)) ? String(r.verification_uri) : 'https://github.com/login/device',
    expiresAt: Date.now() + Math.max(60, Number(r.expires_in) || 900) * 1000,
    interval: Math.max(1, Number(r.interval) || 5),
    timer: null,
    gen: ++gen,
  };
  pending = p;
  schedule(p);
  return view();
}

function schedule(p: Pending) {
  p.timer = setTimeout(() => void poll(p), p.interval * UNIT_MS());
  p.timer.unref?.();
}

const WHY: Record<string, string> = {
  access_denied: 'You cancelled on GitHub: nothing was signed in.',
  expired_token: 'The code ran out before it was entered: start again for a new one.',
  token_expired: 'The code ran out before it was entered: start again for a new one.',
  device_flow_disabled: 'GitHub said sign-in with a code isn’t switched on for Kriya’s GitHub app.',
  incorrect_client_credentials: 'GitHub doesn’t know this Kriya One’s GitHub app (its Client ID).',
};

async function poll(p: Pending) {
  if (pending !== p || p.gen !== gen) return;
  if (Date.now() > p.expiresAt) return end(p, WHY.expired_token!);
  let r: Record<string, any>;
  try {
    r = await post(`${GITHUB()}/login/oauth/access_token`, { client_id: clientId(), device_code: p.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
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

function end(p: Pending, why: string) {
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
  console.log(`kriya-one: signed in to GitHub as ${w.login} (${w.kind === 'app' ? 'Kriya’s GitHub app' : 'OAuth app'})`);
  return s;
}

export function cancel(): AccountView {
  if (pending?.timer) clearTimeout(pending.timer);
  pending = null;
  gen++;
  return view();
}

/** Sign out: revoke both tokens at GitHub (no client secret needed), forget them here. */
export async function signOut(): Promise<AccountView & { revoked: boolean }> {
  cancel();
  const s = saved();
  let revoked = false;
  if (s?.access) {
    try {
      const r = await fetch(`${API()}/credentials/revoke`, { method: 'POST', headers: { accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': UA }, body: JSON.stringify({ credentials: [s.access, s.refresh].filter(Boolean) }), signal: AbortSignal.timeout(20_000) });
      revoked = r.status >= 200 && r.status < 300;
    } catch {}
  }
  io?.remove(FILE);
  lastError = '';
  if (s?.login) console.log(`kriya-one: signed out of GitHub (${s.login}); revoked at GitHub: ${revoked ? 'yes' : 'no'}`);
  return { ...view(), revoked };
}

async function refresh(s: Saved): Promise<Saved> {
  const r = await post(`${GITHUB()}/login/oauth/access_token`, { client_id: clientId(), grant_type: 'refresh_token', refresh_token: s.refresh! });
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
 * The token for git or gh in a jailed command (asked by the jail's broker, jail/gitcred.go). github.com only; never
 * for an untrusted worker; refreshed first when it runs out within 5 minutes.
 */
export async function credential(req: { host?: unknown; purpose?: unknown }, caller: Caller): Promise<{ username: string; password: string; login: string }> {
  const host = String(req.host ?? '').toLowerCase();
  if (host !== 'github.com') throw new GithubError('Kriya’s GitHub sign-in is for github.com only', 403);
  if (caller.untrusted) throw new GithubError('an untrusted worker can’t use the GitHub sign-in', 403);
  let s = saved();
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
  return { username: 'x-access-token', password: s.access, login: s.login };
}

/** For tests: forget the pending sign-in, sign out locally (no GitHub call). */
export async function reset() {
  cancel();
  lastError = '';
  io?.remove(FILE);
}
