import crypto from 'node:crypto';
import type http from 'node:http';
import { platformSecret } from './config.ts';
import { WorkError } from './localwork.ts';

// MAIL1 · The mail tool's accounts (docs/kriya-one/MAIL.md): which there are, and signing in to Microsoft.
//
//   gmail       the Gmail (or IMAP mailbox) that was set up before there were several: found by mailbox.ts in the vault or
//               the secrets as ever, with no record here and nothing to do after an upgrade. Its message ids are bare.
//   gmail-2 …   a Gmail added in Settings: its app password is a vault entry (onevault.ts), the record names the entry.
//   outlook-1 … a personal Microsoft account, m365-1 … a work or school one: OAuth, the refresh token in the record.
//
// The records are .one/mail.json (0600, where the GitHub sign-in is; the jail hides .one, the portable backup leaves it
// out). An access token is only ever in memory. No view, result, log or error holds a token. A number is never used
// twice, so an approval for an account that was removed fits no later one.
//
// Microsoft (the app's registration is one setting, MICROSOFT_CLIENT_ID; without it: "not set up yet"):
//   redirect    the panel is open on this computer: the authorization code flow with PKCE, back to http://localhost:<port>
//   code        otherwise: a device code, typed at Microsoft on any device
// Both are a public client's: there is no client secret. The permissions are the four in SCOPES.

export class MailError extends WorkError {}

export type Provider = 'gmail' | 'outlook' | 'm365';
export type MsProvider = 'outlook' | 'm365';
type Saved = {
  id: string;
  provider: Provider;
  address: string;
  addedAt: string;
  /** Gmail: the vault entry's id. */
  entry?: string;
  /** Microsoft: whose mailbox (Graph's user id), the refresh token, and whether Microsoft refused it. */
  userId?: string;
  refresh?: string;
  expired?: boolean;
};
type File = { version: 1; accounts: Saved[]; /** The last number given out, per provider. */ last: Partial<Record<Provider, number>>; /** The first Gmail: its address once known; off: removed here. */ first?: { address?: string; off?: boolean } };
/** One account as the rest of the server sees it: no secret in it. */
export type Account = { id: string; provider: Provider; address: string; addedAt: string | null; first?: boolean; entry?: string; expired?: boolean };

type Io = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
const FILE = 'mail.json';
export const FIRST = 'gmail';
export const WHERE = 'Settings → Sign-ins → Email';
let io: Io | null = null;
let kept: File | null = null;

export function init(files: Io) {
  io = files;
  kept = null;
  pending = null;
  access.clear();
}
const file = (): File => {
  if (kept) return kept;
  const f = io?.read<File>(FILE);
  kept = { version: 1, accounts: Array.isArray(f?.accounts) ? f!.accounts : [], last: f?.last ?? {}, ...(f?.first ? { first: f.first } : {}) };
  return kept;
};
const save = (f: File) => {
  kept = f;
  io?.write(FILE, f);
};
const plain = ({ id, provider, address, addedAt, entry, expired }: Saved): Account => ({ id, provider, address, addedAt, ...(entry ? { entry } : {}), ...(expired ? { expired } : {}) });

/** The accounts added in Settings, in the order they were added. */
export const added = (): Account[] => file().accounts.map(plain);
export const firstOff = () => !!file().first?.off;
export const firstAddress = () => file().first?.address ?? '';
export function noteFirstAddress(address: string) {
  const f = file();
  if (io && address && f.first?.address !== address) save({ ...f, first: { ...f.first, address } });
}

function put(provider: Provider, a: Omit<Saved, 'id' | 'provider' | 'addedAt'>): Saved {
  const f = file();
  const n = (f.last[provider] ?? (provider === 'gmail' ? 1 : 0)) + 1;
  const s: Saved = { id: `${provider}-${n}`, provider, addedAt: new Date().toISOString(), ...a };
  save({ ...f, accounts: [...f.accounts, s], last: { ...f.last, [provider]: n } });
  return s;
}
function patch(id: string, p: Partial<Saved>) {
  const f = file();
  if (f.accounts.some((x) => x.id === id)) save({ ...f, accounts: f.accounts.map((x) => (x.id === id ? { ...x, ...p } : x)) });
}

// ---------------------------------------------------------------- Microsoft: the setting, the addresses

export const SCOPES = ['offline_access', 'User.Read', 'Mail.ReadWrite', 'Mail.Send'];
/** The one setting (the environment, or Settings → Secrets): the Application (client) ID of the app registered at Microsoft. Not a secret, and not in the code. */
export const clientId = () => {
  const v = platformSecret('MICROSOFT_CLIENT_ID').trim();
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v) ? v : null;
};
const LOGIN = () => (process.env.KRIYA_MICROSOFT_LOGIN_URL || 'https://login.microsoftonline.com').replace(/\/+$/, '');
export const GRAPH = () => (process.env.KRIYA_GRAPH_URL || 'https://graph.microsoft.com/v1.0').replace(/\/+$/, '');
const UNIT_MS = () => Math.max(1, Number(process.env.KRIYA_MICROSOFT_POLL_UNIT_MS) || 1000);
const TENANT: Record<MsProvider, string> = { outlook: 'consumers', m365: 'organizations' };
export const NAMES: Record<Provider, string> = { gmail: 'Gmail', outlook: 'Outlook', m365: 'Microsoft 365' };
export const isMs = (p: unknown): p is MsProvider => p === 'outlook' || p === 'm365';
const NOT_READY = 'Outlook is not set up yet in this Kriya (it needs a Microsoft client ID)';
export const CALLBACK = '/api/mail-signin/callback';
const DEVICE_PAGE = 'https://microsoft.com/devicelogin';

type Answer = Record<string, any>;
async function form(provider: MsProvider, what: 'token' | 'devicecode', body: Record<string, string>): Promise<Answer> {
  let r: Response;
  try {
    r = await fetch(`${LOGIN()}/${TENANT[provider]}/oauth2/v2.0/${what}`, { method: 'POST', redirect: 'error', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body), signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new MailError('can’t reach Microsoft’s sign-in: check the internet connection and try again', 502);
  }
  return ((await r.json().catch(() => null)) as Answer | null) ?? { error: `http_${r.status}` };
}

/** What a refusal means, in plain words: never Microsoft's own text (it carries trace ids and addresses). */
function why(provider: MsProvider, e: { error?: unknown; error_description?: unknown }): { text: string; admin?: boolean } {
  const code = String(e.error_description ?? '').match(/AADSTS(\d+)/)?.[1] ?? '';
  const id = code ? ` (AADSTS${code})` : '';
  if (provider === 'm365' && (['90094', '90095', '90008', '65001', '50105'].includes(code) || e.error === 'consent_required')) return { text: `Your company’s administrator has to allow Kriya first. Send them the text below, and sign in again once they have${id}.`, admin: true };
  if (['53000', '53001', '53002', '53003', '50158', '530003'].includes(code)) return { text: `Your company’s sign-in rules don’t allow this${id}. Ask your administrator; the text below says what Kriya needs.`, admin: true };
  if (['700016', '7000218', '50011', '500113', '900144', '70002'].includes(code) || e.error === 'unauthorized_client' || e.error === 'invalid_client') return { text: `Microsoft doesn’t accept this Kriya’s client ID or its settings${id}. Whoever registered the app checks it (docs/kriya-one/MAIL.md).` };
  if (['50020', '500200', '500202', '9002332', '9002346'].includes(code)) return { text: `That is the other kind of account${id}: choose ${provider === 'm365' ? 'Outlook.com for a personal one' : 'Microsoft 365 for a work or school one'}.` };
  if (code === '65004' || e.error === 'access_denied' || e.error === 'authorization_declined') return { text: 'The sign-in was cancelled at Microsoft: nothing was added.', ...(provider === 'm365' ? { admin: true } : {}) };
  if (e.error === 'expired_token' || e.error === 'code_expired') return { text: 'The code ran out before it was used: start again for a new one.' };
  return { text: `Microsoft refused the sign-in${id || ` (${String(e.error ?? 'no reason given').replace(/[^\w .-]/g, '').slice(0, 60)})`}. Try again.` };
}

/** What an administrator gets: who asks for what, and the page where they allow it. */
function adminText() {
  return [
    'Hello,',
    '',
    'I would like to use Kriya One, an assistant that runs on my own computer, with my work mailbox. Our Microsoft 365 asks for an administrator’s approval first.',
    '',
    `To approve it, open this page as an administrator: https://login.microsoftonline.com/organizations/adminconsent?client_id=${clientId() ?? ''}`,
    '',
    `Application (client) ID: ${clientId() ?? ''}`,
    'It asks for these delegated Microsoft Graph permissions, so it only reaches the mailbox of the person who signs in:',
    '- User.Read: my name and address',
    '- Mail.ReadWrite: read and sort my mail, save drafts',
    '- Mail.Send: send a mail after I have approved it',
    '- offline_access: stay signed in',
    '',
    'The sign-in is kept on my computer only. You can take the approval back at any time in Entra ID → Enterprise applications.',
  ].join('\n');
}

// ---------------------------------------------------------------- signing in

type Pending = { provider: MsProvider; again: string | null; expiresAt: number; timer: NodeJS.Timeout | null } & ({ how: 'redirect'; state: string; verifier: string; redirect: string; url: string } | { how: 'code'; deviceCode: string; userCode: string; verificationUri: string; interval: number });
let pending: Pending | null = null;
let last: { text: string; admin?: boolean } | null = null;

export function cancel() {
  if (pending?.timer) clearTimeout(pending.timer);
  pending = null;
  last = null;
}
const end = (p: Pending, w: typeof last) => {
  if (pending !== p) return;
  cancel();
  last = w;
};

/** Start a sign-in: with `redirect` (the panel is on this computer) by PKCE, else a device code. `again`: an account's id. */
export async function startMicrosoft(a: { provider: unknown; again?: unknown; redirect?: string }) {
  if (!isMs(a.provider)) throw new MailError('choose Outlook.com or Microsoft 365');
  const client = clientId();
  if (!client) throw new MailError(NOT_READY, 409);
  const provider = a.provider;
  const again = typeof a.again === 'string' ? a.again : null;
  const old = again ? file().accounts.find((x) => x.id === again && x.provider === provider) : null;
  if (again && !old) throw new MailError('no such account', 404);
  cancel();
  if (a.redirect) {
    const state = crypto.randomBytes(32).toString('base64url');
    const verifier = crypto.randomBytes(48).toString('base64url');
    const u = new URL(`${LOGIN()}/${TENANT[provider]}/oauth2/v2.0/authorize`);
    for (const [k, v] of Object.entries({
      client_id: client, response_type: 'code', response_mode: 'query', redirect_uri: a.redirect, scope: SCOPES.join(' '), state,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      ...(old ? { login_hint: old.address } : { prompt: 'select_account' }),
    })) u.searchParams.set(k, v);
    pending = { how: 'redirect', provider, again, state, verifier, redirect: a.redirect, url: u.href, expiresAt: Date.now() + 15 * 60_000, timer: null };
    return view();
  }
  const r = await form(provider, 'devicecode', { client_id: client, scope: SCOPES.join(' ') });
  if (!r.device_code || !r.user_code) {
    last = why(provider, r);
    return view();
  }
  const uri = String(r.verification_uri ?? '');
  const p: Pending = { how: 'code', provider, again, deviceCode: String(r.device_code), userCode: String(r.user_code), verificationUri: /^https:\/\/([\w-]+\.)*(microsoft|microsoftonline|live)\.com\//.test(uri) ? uri : DEVICE_PAGE, interval: Math.max(1, Number(r.interval) || 5), expiresAt: Date.now() + Math.max(60, Number(r.expires_in) || 900) * 1000, timer: null };
  pending = p;
  wait(p);
  return view();
}

function wait(p: Pending & { how: 'code' }) {
  p.timer = setTimeout(() => void poll(p), p.interval * UNIT_MS());
  p.timer.unref?.();
}
async function poll(p: Pending & { how: 'code' }) {
  if (pending !== p) return;
  if (Date.now() > p.expiresAt) return end(p, why(p.provider, { error: 'expired_token' }));
  let r: Answer;
  try {
    r = await form(p.provider, 'token', { client_id: clientId() ?? '', grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: p.deviceCode });
  } catch {
    return void (pending === p && wait(p)); // the network: again at the same pace
  }
  if (pending !== p) return;
  if (r.error === 'authorization_pending') return wait(p);
  if (r.error === 'slow_down') return (p.interval += 5), wait(p);
  if (!r.access_token) return end(p, why(p.provider, r));
  await finish(p, r);
}

/** Microsoft sent the browser back (GET CALLBACK, no cookie needed: the state is the proof, once). */
export async function finishRedirect(q: URLSearchParams): Promise<{ ok: boolean; text: string }> {
  const p = pending;
  const given = Buffer.from(q.get('state') ?? '');
  if (!p || p.how !== 'redirect' || given.length !== p.state.length || !crypto.timingSafeEqual(given, Buffer.from(p.state)) || Date.now() > p.expiresAt) return { ok: false, text: `This sign-in is not open any more. Start it again in Kriya: ${WHERE}.` };
  p.state = ''; // once
  if (q.get('code')) {
    let r: Answer;
    try {
      r = await form(p.provider, 'token', { client_id: clientId() ?? '', grant_type: 'authorization_code', code: q.get('code')!, redirect_uri: p.redirect, code_verifier: p.verifier, scope: SCOPES.join(' ') });
    } catch (e) {
      r = {};
      end(p, { text: (e as Error).message });
    }
    if (r.access_token) await finish(p, r);
    else end(p, why(p.provider, r));
  } else end(p, why(p.provider, { error: q.get('error'), error_description: q.get('error_description') }));
  return last ? { ok: false, text: last.text } : { ok: true, text: 'You are signed in. You can close this page and go back to Kriya.' };
}

const access = new Map<string, { token: string; until: number }>();
const remember = (id: string, r: Answer) => access.set(id, { token: String(r.access_token), until: Date.now() + Math.max(60, Number(r.expires_in) || 3600) * 1000 });

async function finish(p: Pending, r: Answer) {
  const has = String(r.scope ?? '').toLowerCase().split(/\s+/).map((s) => s.replace(/^.*\//, ''));
  const lacks = [['mail.readwrite', 'read and sort your mail'], ['mail.send', 'send mail']].filter(([s]) => !has.includes(s!)).map(([, t]) => t);
  if (lacks.length || !r.refresh_token) return end(p, { text: `Kriya didn’t get the permission to ${lacks.join(' and to ') || 'stay signed in'}: sign in again and allow everything it asks for.` });
  let me: Answer | null = null;
  try {
    const u = await fetch(`${GRAPH()}/me?$select=id,mail,userPrincipalName`, { redirect: 'error', headers: { authorization: `Bearer ${r.access_token}` }, signal: AbortSignal.timeout(20_000) });
    me = u.ok ? ((await u.json()) as Answer) : null;
  } catch {}
  if (pending !== p) return; // cancelled meanwhile
  const address = String(me?.mail || me?.userPrincipalName || '').toLowerCase();
  if (!me?.id || !/^[^\s@]+@[^\s@]+$/.test(address)) return end(p, { text: 'Microsoft signed you in but didn’t say whose mailbox it is. Try again.' });
  const got = { address, userId: String(me.id), refresh: String(r.refresh_token), expired: false };
  const all = file().accounts;
  const old = p.again ? all.find((x) => x.id === p.again) : all.find((x) => x.userId === got.userId && x.provider === p.provider);
  if (p.again && (!old || old.userId !== got.userId)) return end(p, { text: `You signed in as ${address}, not ${old?.address ?? 'the account you started with'}. To use both, add it as another account.` });
  const id = old ? (patch(old.id, got), old.id) : put(p.provider, got).id;
  remember(id, r);
  console.log(`kriya-one: mail account ${id} signed in at Microsoft`);
  end(p, null);
}

// ---------------------------------------------------------------- the access token

const renewing = new Map<string, Promise<string>>();
/** A token for Graph: the one in memory, or a new one (one request for all who wait: Microsoft changes the refresh token). */
export async function accessToken(id: string, fresh = false): Promise<string> {
  const t = access.get(id);
  if (t && !fresh && t.until - Date.now() > 2 * 60_000) return t.token;
  let p = renewing.get(id);
  if (!p) renewing.set(id, (p = renew(id).finally(() => renewing.delete(id))));
  return p;
}
async function renew(id: string): Promise<string> {
  const a = file().accounts.find((x) => x.id === id);
  const out = () => new MailError(`${a?.address ?? id} is signed out at Microsoft: the user signs in again in ${WHERE}`, 401);
  if (!a?.refresh || a.expired || !isMs(a.provider)) throw out();
  if (!clientId()) throw new MailError(NOT_READY, 409);
  const r = await form(a.provider, 'token', { client_id: clientId()!, grant_type: 'refresh_token', refresh_token: a.refresh, scope: SCOPES.join(' ') });
  if (r.access_token) {
    if (r.refresh_token) patch(id, { refresh: String(r.refresh_token) });
    remember(id, r);
    return String(r.access_token);
  }
  // Only a sign-in Microsoft no longer accepts is over; anything else (busy, down) is tried again at the next call.
  if (['invalid_grant', 'interaction_required', 'consent_required'].includes(String(r.error))) {
    patch(id, { expired: true });
    access.delete(id);
    throw out();
  }
  throw new MailError('Microsoft’s sign-in doesn’t answer properly now: try again in a few minutes', 502);
}

// ---------------------------------------------------------------- Settings → Sign-ins → Email

export type View = {
  accounts: { id: string; provider: Provider; name: string; address: string; state: 'ok' | 'signin'; how: 'vault' | 'secrets' | 'microsoft'; entry?: string; first?: true }[];
  /** The first Gmail was removed here and is still in the vault or the secrets. */
  off?: true;
  microsoft: { ready: boolean };
  pending?: { provider: MsProvider; again: string | null; url?: string; userCode?: string; verificationUri?: string; expiresAt: string };
  error?: string;
  admin?: { text: string };
};
const box = () => import('./mailbox.ts');

export async function view(): Promise<View> {
  const mb = await box();
  const first = await mb.firstAccount(true);
  const vault = new Map<string, string>(((await mb.vaultEntries()) ?? []).map((e: any) => [e.id, e.name]));
  const p = pending;
  return {
    accounts: [
      ...(first && !firstOff() ? [{ id: FIRST, provider: 'gmail' as const, name: 'Gmail', address: first.address, state: 'ok' as const, how: first.entry ? ('vault' as const) : ('secrets' as const), ...(first.entry ? { entry: first.entry } : {}), first: true as const }] : []),
      ...added().map((a) => ({ id: a.id, provider: a.provider, name: NAMES[a.provider], address: a.address, state: a.expired || (a.entry && !vault.has(a.entry)) ? ('signin' as const) : ('ok' as const), how: a.entry ? ('vault' as const) : ('microsoft' as const), ...(a.entry && vault.get(a.entry) ? { entry: vault.get(a.entry)! } : {}) })),
    ],
    ...(first && firstOff() ? { off: true as const } : {}),
    microsoft: { ready: !!clientId() },
    ...(p ? { pending: { provider: p.provider, again: p.again, expiresAt: new Date(p.expiresAt).toISOString(), ...(p.how === 'redirect' ? { url: p.url } : { userCode: p.userCode, verificationUri: p.verificationUri }) } } : {}),
    ...(last ? { error: last.text } : {}),
    // With a code, Microsoft tells only the person that an administrator has to agree: the text is there while it waits.
    ...((last?.admin || p?.provider === 'm365') && clientId() ? { admin: { text: adminText() } } : {}),
  };
}

/** Add a Gmail with an app password (or `again`: a new password for one added here). Checked at Gmail before it is kept. */
export async function addGmail(b: { email?: unknown; password?: unknown; again?: unknown }): Promise<View> {
  const vault = await import('./onevault.ts');
  const mb = await box();
  const old = typeof b.again === 'string' ? file().accounts.find((x) => x.id === b.again && x.provider === 'gmail') : null;
  if (b.again && !old) throw new MailError('no such account', 404);
  const email = old ? old.address : String(b.email ?? '').trim().toLowerCase();
  const password = String(b.password ?? '').replace(/\s+/g, '');
  if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) throw new MailError('that isn’t an email address');
  if (!password) throw new MailError('type the app password');
  const first = await mb.firstAccount(true);
  if (!old && (file().accounts.some((x) => x.address === email && x.provider === 'gmail') || (first && !firstOff() && first.address.toLowerCase() === email))) throw new MailError(`${email} is already added`, 409);
  await mb.checkGmail(email, password);
  const fields = [{ label: 'Email', value: email }, { label: 'App password', value: password }];
  if (old && vault.list().some((e) => e.id === old.entry)) vault.update(old.entry!, { fields });
  else {
    const entry = vault.create({ name: `Gmail app password (${email})`.slice(0, 60), domains: ['gmail.com'], fields }).id;
    if (old) patch(old.id, { entry });
    else put('gmail', { address: email, entry });
  }
  mb.closeMailbox(old?.id);
  return view();
}

/** Stop using an account. One added here: its sign-in is deleted. The first Gmail: only switched off (useAgain). */
export async function remove(id: unknown): Promise<View> {
  const mb = await box();
  if (id === FIRST) save({ ...file(), first: { ...file().first, off: true } });
  else {
    const a = file().accounts.find((x) => x.id === id);
    if (!a) throw new MailError('no such account', 404);
    if (pending?.again === a.id) cancel();
    if (a.entry) {
      const vault = await import('./onevault.ts');
      if (vault.list().some((e) => e.id === a.entry)) vault.remove(a.entry);
    }
    const f = file();
    save({ ...f, accounts: f.accounts.filter((x) => x.id !== a.id) });
    access.delete(a.id);
  }
  mb.closeMailbox(String(id));
  return view();
}
export async function useAgain(): Promise<View> {
  save({ ...file(), first: { ...file().first, off: false } });
  return view();
}

type Ctx = { json: (res: http.ServerResponse, status: number, body: unknown) => void; readJson: (req: http.IncomingMessage) => Promise<any> };
/** /api/one/mail…: one.ts asks only for the signed-in owner, and for a change only from the settings page itself. */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  if (p !== '/api/one/mail' && !p.startsWith('/api/one/mail/')) return false;
  try {
    if (p === '/api/one/mail' && method === 'GET') return ctx.json(res, 200, await view()), true;
    if (method !== 'POST') return ctx.json(res, 405, { error: 'POST' }), true;
    const b = (await ctx.readJson(req).catch(() => ({}))) ?? {};
    const what = p.slice('/api/one/mail/'.length);
    if (what === 'gmail') return ctx.json(res, 200, await addGmail(b)), true;
    if (what === 'microsoft') return ctx.json(res, 200, await startMicrosoft({ provider: b.provider, again: b.again, ...(b.code === true ? {} : { redirect: redirectOf(req) }) })), true;
    if (what === 'cancel') return cancel(), ctx.json(res, 200, await view()), true;
    if (what === 'remove') return ctx.json(res, 200, await remove(b.id)), true;
    if (what === 'use-again') return ctx.json(res, 200, await useAgain()), true;
    return false;
  } catch (e) {
    // (Never 401 here: to the page that means signed out of Kriya itself.)
    return ctx.json(res, e instanceof WorkError ? (e.status === 401 ? 400 : e.status) : 500, { error: (e as Error).message }), true;
  }
}

/** The redirect's address when the browser is on this computer over plain http (Microsoft lets localhost have any port). */
export function redirectOf(req: Pick<http.IncomingMessage, 'headers' | 'socket'>): string | undefined {
  const m = String(req.headers.host ?? '').match(/^(?:localhost|127\.0\.0\.1)(?::(\d+))?$/i);
  const here = /^(::1|::ffff:127\.|127\.)/.test(req.socket?.remoteAddress ?? '');
  if (!m || !here || (req.socket as any).encrypted || req.headers['x-forwarded-for'] || req.headers['x-forwarded-proto'] === 'https') return undefined;
  return `http://localhost${m[1] ? `:${m[1]}` : ''}${CALLBACK}`;
}

/** GET CALLBACK: the page Microsoft sends the browser to. Public (another site's navigation has no cookie to show). */
export async function publicRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  if (url.pathname !== CALLBACK) return false;
  if (req.method !== 'GET') return res.writeHead(405).end(), true;
  const r = await finishRedirect(url.searchParams);
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  res.writeHead(r.ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${r.ok ? 'Signed in' : 'Not signed in'} · Kriya</title><style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui,sans-serif;max-width:32rem;margin:18vh auto 0;padding:0 1.25rem}h1{font-size:1.4rem}</style></head><body><h1>${r.ok ? 'Signed in' : 'Not signed in'}</h1><p>${esc(r.text)}</p></body></html>`);
  return true;
}

/** Tests: forget what is in memory. */
export const _resetAccounts = () => (cancel(), access.clear(), (kept = null));
