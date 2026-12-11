import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGY_VERSION, parseAgyModels, parseAgyUsage, type AgyModel, type AgyUsage } from './agyproto.ts';
import * as claudeLogin from './claudelogin.ts';
import * as cli from './engineinstall.ts';
import { CODEX_VERSION } from './codexproto.ts';
import { config, paths } from './config.ts';
import { asSessionUser, scrubbedEnv } from './safeenv.ts';

// Kriya One's engines (server/one.ts, "Choose your agent engine"): the sign-in of each harness the master can run on,
// inside the container, each with its CLI's own login, the agent-side twin of the launchpad's Settings → Providers
// (launchpad/server/providers.ts) without `docker exec`. Everything runs as the session user (`agent`), whose home
// keeps the credential in the CLI's own store (the volume /home/agent, never /agent/.one); Kriya never reads it.
//   claude  `claude auth login` (claudelogin.ts): a URL, then the code claude.ai shows pasted back
//   codex   `codex login --device-auth`: a URL and a one-time code the user enters at OpenAI; or an OpenAI API key on
//           stdin to `codex login --with-api-key`. Signed in = $CODEX_HOME/auth.json exists. Out: `codex logout`.
//   agy     agy's own terminal UI: Google OAuth (Enter), a link, the code Google shows pasted back. Signed in = `agy
//           models` answers (asked at most once a minute). Out: agy's /logout.
//   local   Claude Code on a local model (local.ts, the `local` harness): an llm service of Kriya One's registry
//           (oneservices.ts) that speaks Anthropic's Messages API. No sign-in; always offered: the Engine step adds one.
// A code or key goes in through `tmux load-buffer -` or stdin: never an argv, a log or a file of ours.

export type EngineId = 'claude' | 'codex' | 'agy' | 'local';
export const ENGINES: EngineId[] = ['claude', 'codex', 'agy', 'local'];
export type Status = 'signed-in' | 'idle' | 'starting' | 'waiting-code' | 'waiting-user' | 'checking' | 'finished';
/** waiting-code: paste the code the page shows back here; waiting-user: enter `code` at `url` (Codex's device code). */
export type Flow = { engine: EngineId; status: Status; url: string | null; code: string | null; signedIn: boolean; screen: string; error?: string; cli?: cli.CliStatus };

export class EngineError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const LABEL: Record<EngineId, string> = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', local: 'Local model' };
export const VERSION: Record<EngineId, string> = { claude: '', codex: CODEX_VERSION, agy: AGY_VERSION, local: '' };

const CODEX_SESSION = 'codex-login';
const AGY_SESSION = 'agy-login';
const CODEX_URL_RE = /https:\/\/auth\.openai\.com\/\S+/;
const CODEX_CODE_RE = /\b[A-Z0-9]{4,5}-[A-Z0-9]{4,6}\b/;
const KEY_RE = /^sk-[A-Za-z0-9_-]{16,300}$/;
const AGY_CODE_RE = /^[A-Za-z0-9/_.~-]{8,512}$/;
const socket = () => `kriya-signin-${config.tmuxSocket}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

// ---------------------------------------------------------------- where each CLI keeps its sign-in

const home = () => (process.platform === 'win32' ? process.env.USERPROFILE || process.env.HOME : process.env.HOME) || os.homedir();
const codexHome = () => config.codexAuthDir;
const loginPath = () => cli.searchPath().join(path.delimiter);

/** Resolved full binary path for a built-in engine CLI (falls back to configured binary name/path). */
export const resolveEngineBin = (e: 'claude' | 'codex' | 'agy'): string =>
  cli.resolveBin(e) ?? (e === 'claude' ? config.claudeBin : e === 'codex' ? config.codexBin : config.agyBin);

const sessionEnv = (): Record<string, string> => ({
  ...scrubbedEnv(),
  PATH: loginPath(),
  HOME: home(),
  BROWSER: process.platform === 'win32' ? 'none' : '/bin/false',
  AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
  ...(codexHome() !== path.join(home(), '.codex') ? { CODEX_HOME: codexHome() } : {}),
  ...(process.env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR } : {}),
});

export function codexSignedIn(): boolean {
  try {
    return fs.statSync(path.join(codexHome(), 'auth.json')).size > 0;
  } catch {
    return false;
  }
}

/**
 * Can this engine run on this machine? The CLI is in the image for both architectures (docker/one.Dockerfile); a
 * bare name not on PATH is installed on first use, which only agy can't do off x86_64 and arm64.
 */
export function available(e: EngineId, arch = process.arch): { ok: boolean; why?: string } {
  if (e === 'agy' && !['x64', 'arm64'].includes(arch)) return { ok: false, why: `Antigravity has no build for ${arch} (Google ships linux x86_64 and arm64)` };
  return { ok: true };
}

// ---------------------------------------------------------------- tmux and processes as the session user

function run(file: string, args: string[], opts: { stdin?: string; timeoutMs?: number; env?: Record<string, string> } = {}): Promise<{ code: number; out: string }> {
  const resolved = (cli.CLIS as readonly string[]).includes(file) ? (cli.resolveBin(file as cli.CliId) ?? file) : file;
  const c = asSessionUser(resolved, args, { ...sessionEnv(), ...(opts.env ?? {}) });
  return new Promise((resolve) => {
    const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(c.file);
    const execTarget = isWinCmd ? process.env.ComSpec || 'cmd.exe' : c.file;
    const execArgs = isWinCmd ? ['/d', '/s', '/c', claudeLogin.quoteWinCmd(c.file, c.args)] : c.args;
    const p = execFile(
      execTarget,
      execArgs,
      { env: c.env, timeout: opts.timeoutMs ?? 15_000, cwd: paths.master, maxBuffer: 1 << 20, ...(isWinCmd ? { windowsVerbatimArguments: true } : {}) },
      (err, stdout, stderr) =>
        resolve({ code: err ? (typeof (err as any).code === 'number' ? (err as any).code : (err as any).code === 'ENOENT' ? 127 : 1) : 0, out: String(stdout ?? '') + String(stderr ?? '') }),
    );
    if (opts.stdin !== undefined) p.stdin!.end(opts.stdin);
    else p.stdin?.end();
  });
}
/** A CLI as the session user, with its sign-in's env (the engine registry's version and account checks). */
export const runCli = (file: string, args: string[], timeoutMs = 15_000, env?: Record<string, string>) => run(file, args, { timeoutMs, env });
const tmux = (args: string[], stdin?: string) => run('tmux', ['-L', socket(), ...args], { stdin });
const live = async (s: string) => (await tmux(['has-session', '-t', `=${s}`])).code === 0;
const capture = async (s: string, back = 60) => (await tmux(['capture-pane', '-p', '-J', '-t', `=${s}:`, '-S', `-${back}`])).out;
async function newSession(s: string, cmd: string, w = 200) {
  fs.mkdirSync(paths.master, { recursive: true });
  await tmux(['kill-session', '-t', `=${s}`]);
  const r = await tmux(['new-session', '-d', '-s', s, '-x', String(w), '-y', '60', 'bash', '-c', cmd]);
  if (r.code !== 0) throw new EngineError(`couldn't start the sign-in: ${r.out.slice(-300)}`, 500);
}
const tail = (screen: string, n = 20) => screen.trimEnd().split('\n').slice(-n).join('\n');
const codexProc = new claudeLogin.DirectLoginProc();
const agyProc = new claudeLogin.DirectLoginProc();
let lastCodexUrl: string | null = null;
let lastAgyUrl: string | null = null;

/** Active sign-in URLs currently shown by Claude/Codex/Antigravity login flows (for /api/one/open-external). */
export function activeLoginUrls(): string[] {
  return [claudeLogin.activeUrl(), lastCodexUrl, lastAgyUrl].filter((u): u is string => !!u);
}

/** Build the shell command for tmux-backed Codex sign-in with resolved binary and exported enriched PATH. */
export const buildCodexStartCmd = (bin = resolveEngineBin('codex'), pathEnv = loginPath()) =>
  `export PATH=${q(pathEnv)}; ${q(bin)} login --device-auth; echo; echo "[sign-in finished: exit $?]"; sleep 600`;

/** Build the shell command for tmux-backed Antigravity sign-in with resolved binary and exported enriched PATH. */
export const buildAgyStartCmd = (bin = resolveEngineBin('agy'), pathEnv = loginPath()) =>
  `export PATH=${q(pathEnv)}; HOME=${q(config.agyHome)} ${q(bin)}; echo; echo "[sign-in finished: exit $?]"; sleep 600`;

// ---------------------------------------------------------------- Codex

/** What `codex login --device-auth` says: the URL and the one-time code to enter there. */
export function readCodex(screen: string, signedIn: boolean, isLive: boolean): Flow {
  const flat = screen.replace(/\n\s*/g, ' ');
  const url = flat.match(CODEX_URL_RE)?.[0] ?? null;
  const code = url ? (screen.split(/one-time code/i)[1]?.match(CODEX_CODE_RE)?.[0] ?? null) : null;
  const status: Status = signedIn ? 'signed-in' : !isLive ? 'idle' : /\[sign-in finished/.test(screen) ? 'finished' : url && code ? 'waiting-user' : 'starting';
  return { engine: 'codex', status, url: status === 'waiting-user' ? url : null, code: status === 'waiting-user' ? code : null, signedIn, screen: signedIn ? '' : tail(screen) };
}

async function codexPoll(): Promise<Flow> {
  const direct = codexProc.isLive() || claudeLogin.useDirectSpawn();
  const l = direct ? codexProc.isLive() : await live(CODEX_SESSION);
  const f = readCodex(l ? (direct ? codexProc.screen(60) : await capture(CODEX_SESSION)) : '', codexSignedIn(), l);
  lastCodexUrl = f.status === 'waiting-user' ? f.url : null;
  if (f.signedIn && l) {
    if (direct) codexProc.kill();
    else await tmux(['kill-session', '-t', `=${CODEX_SESSION}`]);
  }
  return f;
}

async function codexStart(): Promise<Flow> {
  lastCodexUrl = null;
  fs.mkdirSync(paths.master, { recursive: true });
  const bin = resolveEngineBin('codex');
  if (claudeLogin.useDirectSpawn()) {
    codexProc.start(bin, ['login', '--device-auth'], sessionEnv(), paths.master);
  } else {
    codexProc.kill();
    await newSession(CODEX_SESSION, buildCodexStartCmd(bin));
  }
  let f = await codexPoll();
  for (let i = 0; i < 40 && f.status === 'starting'; i++) await sleep(500), (f = await codexPoll());
  return f;
}

async function codexKey(raw: unknown): Promise<Flow> {
  const key = String(raw ?? '').trim();
  if (!KEY_RE.test(key)) throw new EngineError("that doesn't look like an OpenAI API key (sk-…)");
  const r = await run(resolveEngineBin('codex'), ['login', '--with-api-key'], { stdin: key + '\n', timeoutMs: 60_000 });
  if (!codexSignedIn()) throw new EngineError(`Codex didn't take the key: ${r.out.split(key).join('[key]').trim().split('\n').pop()?.slice(0, 200) || `exit ${r.code}`}`);
  codexProc.kill();
  if (!claudeLogin.useDirectSpawn()) await tmux(['kill-session', '-t', `=${CODEX_SESSION}`]);
  return codexPoll();
}

async function codexLogout(): Promise<Flow> {
  codexProc.kill();
  if (!claudeLogin.useDirectSpawn()) await tmux(['kill-session', '-t', `=${CODEX_SESSION}`]);
  const r = await run(resolveEngineBin('codex'), ['logout'], { timeoutMs: 30_000 });
  if (codexSignedIn()) throw new EngineError(`Codex is still signed in (${r.out.trim().slice(0, 200)})`, 500);
  return codexPoll();
}

// ---------------------------------------------------------------- Antigravity

/** What agy's sign-in screen says: the link (wrapped over the lines after it, no spaces in them). */
export function readAgy(screen: string, signedIn: boolean, isLive: boolean, codeSent = false): Flow {
  const lines = screen.split('\n');
  let url: string | null = null;
  const i = lines.findIndex((l) => l.includes('https://accounts.google.com/'));
  if (i >= 0) {
    url = lines[i]!.slice(lines[i]!.indexOf('https://accounts.google.com/')).trim();
    for (let j = i + 1; j < lines.length && /^\S+$/.test(lines[j]!.trim()) && !/^https?:/.test(lines[j]!.trim()); j++) url += lines[j]!.trim();
    if (!/^https:\/\/accounts\.google\.com\/o\/oauth2\/[^\s]+$/.test(url)) url = null;
  }
  const status: Status = signedIn ? 'signed-in' : !isLive ? 'idle' : /\[sign-in finished/.test(screen) ? 'finished' : codeSent ? 'checking' : url ? 'waiting-code' : 'starting';
  return { engine: 'agy', status, url: status === 'waiting-code' || status === 'checking' ? url : null, code: null, signedIn, screen: signedIn ? '' : tail(screen) };
}

/** `agy models`: exit 0 is signed in; its "sign in" (or no agy) is not; anything else is unknown (null). */
export function readProbe(code: number, out: string): boolean | null {
  if (code === 0) return true;
  if (code === 127 || /sign in|not signed in|not logged in|command not found|No such file/i.test(out)) return false;
  return null;
}

// The probe is `agy models`, so its answer also holds the models this sign-in offers (the engine's Model list).
let agyProbe: { at: number; signedIn: boolean | null; models: AgyModel[] } | null = null;
let agyProbing: Promise<void> | null = null;
let agyCodeSent = false;
let agyPicked = false;
export const AGY_ENV = () => ({ HOME: config.agyHome, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
async function agySignedIn(fresh = false): Promise<boolean | null> {
  if (!fresh && agyProbe && Date.now() - agyProbe.at < 60_000) return agyProbe.signedIn;
  agyProbing ??= run(resolveEngineBin('agy'), ['models'], { timeoutMs: 30_000, env: AGY_ENV() })
    .then((r) => {
      const signedIn = readProbe(r.code, r.out);
      // Unknown (agy hung or broke): keep the models of the last good answer.
      agyProbe = { at: Date.now(), signedIn, models: signedIn === true ? parseAgyModels(r.out) : signedIn === false ? [] : (agyProbe?.models ?? []) };
      if (signedIn !== true) agyUsageCache = null;
    })
    .finally(() => (agyProbing = null));
  await agyProbing;
  return agyProbe?.signedIn ?? null;
}
/** The last answer only (the state view must not wait for agy). */
export const agyKnown = () => agyProbe?.signedIn ?? null;
/** The models of the last `agy models` (empty: not asked yet, or not signed in). */
export const agyKnownModels = (): AgyModel[] => agyProbe?.models ?? [];

/** The models agy offers now (`agy models`; fresh: ask again, else the answer of the last minute). */
export async function agyModels(fresh = false): Promise<{ signedIn: boolean | null; models: AgyModel[]; at: number | null }> {
  const signedIn = await agySignedIn(fresh);
  return { signedIn, models: agyKnownModels(), at: agyProbe?.at ?? null };
}

// The quota: agy's /usage slash command in print mode (answered by agy itself: no model turn, no tokens). Asked only
// when signed in: signed out, agy starts its sign-in and waits for a code instead.
const USAGE_MS = 60_000;
let agyUsageCache: { at: number; usage: AgyUsage | null; why: string | null } | null = null;
let agyUsing: Promise<void> | null = null;
export const AGY_USAGE_NONE = 'usage not available from Antigravity';
export async function agyUsage(fresh = false): Promise<{ usage: AgyUsage | null; why: string | null; at: number | null }> {
  if (!fresh && agyUsageCache && Date.now() - agyUsageCache.at < USAGE_MS) return agyUsageCache;
  // Known signed in: ask /usage alongside a fresh `agy models` (each takes seconds) rather than after it.
  const signedOut = { usage: null, why: 'Sign in to Antigravity to see its usage limits.', at: null };
  const signedIn = agyProbe?.signedIn === true ? true : await agySignedIn(fresh);
  if (signedIn !== true) return signedIn === false ? signedOut : { usage: null, why: `${AGY_USAGE_NONE}: agy did not answer`, at: null };
  agyUsing ??= run(resolveEngineBin('agy'), ['-p', '/usage', '--output-format', 'json'], { timeoutMs: 25_000, env: AGY_ENV() })
    .then((r) => {
      const usage = parseAgyUsage(r.out);
      agyUsageCache = { at: Date.now(), usage, why: usage ? null : `${AGY_USAGE_NONE}: its /usage gave no quota${r.code ? ` (exit ${r.code})` : ''}` };
    })
    .finally(() => (agyUsing = null));
  await agyUsing;
  // No quota: was it the sign-in going away (the `agy models` asked alongside says)?
  if (!agyUsageCache?.usage) {
    await agyProbing;
    if (agyProbe?.signedIn === false) return (agyUsageCache = null), signedOut;
  }
  return agyUsageCache ?? { usage: null, why: AGY_USAGE_NONE, at: null };
}

async function agyPoll(fresh = false): Promise<Flow> {
  const direct = agyProc.isLive() || claudeLogin.useDirectSpawn();
  const l = direct ? agyProc.isLive() : await live(AGY_SESSION);
  const screen = l ? (direct ? agyProc.screen(80) : await capture(AGY_SESSION, 80)) : '';
  // "Select login method: > 1. Google OAuth": Enter picks it, once per flow.
  if (l && !agyPicked && /Select login method/i.test(screen)) {
    agyPicked = true;
    if (direct) agyProc.sendKey('Enter');
    else await tmux(['send-keys', '-t', `=${AGY_SESSION}:`, 'Enter']);
  }
  const ok = (await agySignedIn(fresh || agyCodeSent)) === true;
  if (ok && l) {
    if (direct) agyProc.kill();
    else await tmux(['kill-session', '-t', `=${AGY_SESSION}`]);
    agyCodeSent = false;
  }
  const flow = readAgy(ok ? '' : screen, ok, ok ? false : l, agyCodeSent);
  lastAgyUrl = flow.status === 'waiting-code' || flow.status === 'checking' ? flow.url : null;
  return flow;
}

async function agyStart(): Promise<Flow> {
  lastAgyUrl = null;
  agyCodeSent = false;
  agyPicked = false;
  fs.mkdirSync(paths.master, { recursive: true });
  const bin = resolveEngineBin('agy');
  if (claudeLogin.useDirectSpawn()) {
    agyProc.start(bin, [], { ...sessionEnv(), ...AGY_ENV() }, paths.master);
  } else {
    agyProc.kill();
    // Wide, so the link wraps as little as possible.
    await newSession(AGY_SESSION, buildAgyStartCmd(bin), 400);
  }
  let f = await agyPoll(true);
  for (let i = 0; i < 40 && f.status === 'starting'; i++) await sleep(500), (f = await agyPoll());
  return f;
}

async function agyCode(raw: unknown): Promise<Flow> {
  const c = String(raw ?? '').trim();
  if (!AGY_CODE_RE.test(c)) throw new EngineError("that doesn't look like the code Google showed (copy all of it)");
  const direct = agyProc.isLive() || claudeLogin.useDirectSpawn();
  if (direct) {
    if (!agyProc.write(`${c}\n`)) throw new EngineError('the sign-in is not running any more: start it again', 409);
  } else {
    if (!(await live(AGY_SESSION))) throw new EngineError('the sign-in is not running any more: start it again', 409);
    const load = await tmux(['load-buffer', '-b', 'agy-code', '-'], c);
    if (load.code !== 0) throw new EngineError('the sign-in is not running any more: start it again', 409);
    await tmux(['paste-buffer', '-d', '-b', 'agy-code', '-t', `=${AGY_SESSION}:`]);
    await tmux(['send-keys', '-t', `=${AGY_SESSION}:`, 'Enter']);
  }
  agyCodeSent = true;
  let f = await agyPoll(true);
  for (let i = 0; i < 20 && !f.signedIn; i++) {
    if (/invalid|expired|error/i.test(f.screen.split('authorization code').pop() ?? '')) break;
    await sleep(1000);
    f = await agyPoll(true);
  }
  agyCodeSent = false;
  const stillLive = direct ? agyProc.isLive() : await live(AGY_SESSION);
  return f.signedIn ? f : { ...readAgy(f.screen, false, stillLive), error: 'Antigravity did not take the code: open the link again (New link) and paste the new code' };
}

async function agyLogout(): Promise<Flow> {
  fs.mkdirSync(paths.master, { recursive: true });
  const bin = resolveEngineBin('agy');
  const direct = claudeLogin.useDirectSpawn();
  if (direct) {
    agyProc.start(bin, [], { ...sessionEnv(), ...AGY_ENV() }, paths.master);
  } else {
    agyProc.kill();
    await newSession(AGY_SESSION, buildAgyStartCmd(bin));
  }
  let screen = '';
  for (let i = 0; i < 40; i++) {
    screen = direct ? agyProc.screen(40) : await capture(AGY_SESSION, 40);
    if (/Select login method/i.test(screen) || /Ask anything|>\s*$/m.test(screen)) break;
    await sleep(500);
  }
  if (!/Select login method/i.test(screen)) {
    if (direct) {
      agyProc.write('/logout\n');
    } else {
      await tmux(['send-keys', '-t', `=${AGY_SESSION}:`, '-l', '/logout']);
      await tmux(['send-keys', '-t', `=${AGY_SESSION}:`, 'Enter']);
    }
    await sleep(2000);
  }
  if (direct) agyProc.kill();
  else await tmux(['kill-session', '-t', `=${AGY_SESSION}`]);
  if ((await agySignedIn(true)) === true) throw new EngineError('Antigravity is still signed in (sign out in agy itself with /logout)', 500);
  return agyPoll();
}

// ---------------------------------------------------------------- Claude (claudelogin.ts), in the same shape

const fromClaude = (l: claudeLogin.Login): Flow => ({ engine: 'claude', status: l.status, url: l.url, code: null, signedIn: l.signedIn, screen: l.screen });

async function claudeLogout(): Promise<Flow> {
  await claudeLogin.cancel();
  const r = await run(resolveEngineBin('claude'), ['auth', 'logout'], { timeoutMs: 30_000 });
  claudeLogin.invalidateSignedInCache();
  if (claudeLogin.signedIn(true)) throw new EngineError(`Claude is still signed in (${r.out.trim().slice(0, 200)})`, 500);
  return fromClaude(await claudeLogin.poll(true));
}

// ---------------------------------------------------------------- one door for all three

export const isEngine = (v: unknown): v is EngineId => ENGINES.includes(v as EngineId);

/** Signed in or not, without starting anything (agy: its last answer, asked again when older than a minute). */
export async function signedIn(e: EngineId): Promise<boolean | null> {
  return e === 'local' ? true : e === 'claude' ? claudeLogin.signedIn() : e === 'codex' ? codexSignedIn() : agySignedIn();
}
const localFlow = (): Flow => ({ engine: 'local', status: 'signed-in', url: null, code: null, signedIn: true, screen: '' });

export async function poll(e: EngineId): Promise<Flow> {
  return withCli(e, e === 'local' ? localFlow() : e === 'claude' ? fromClaude(await claudeLogin.poll()) : e === 'codex' ? codexPoll() : agyPoll());
}

/**
 * Kriya One (0.4.8-rc.3): the engine's CLI with its sign-in (engineinstall.ts). Looking at an engine (picking it in
 * setup, opening it in Settings → Engines) installs its CLI when it isn't here: the box shows the install going on.
 */
async function withCli(e: EngineId, f: Flow | Promise<Flow>): Promise<Flow> {
  const flow = await f;
  const id = cli.cliFor(e);
  if (config.mode !== 'one' || !id || !cli.enabled()) return flow;
  let s = await cli.check(id);
  if (s.state === 'missing') {
    void cli.install(id, `${LABEL[e]} looked at`);
    s = { ...cli.status(id), state: 'installing', progress: s.progress ?? `Getting ready to install ${s.label}…` };
  }
  return { ...flow, cli: s };
}
/** Is the engine's CLI here (Kriya One)? If missing, kick off auto-install so setup UI shows progress. */
async function needCli(e: EngineId) {
  const id = cli.cliFor(e);
  if (config.mode !== 'one' || !id || !cli.enabled()) return;
  let s = cli.status(id);
  if (s.state === 'missing') s = await cli.check(id, true);
  if (s.state === 'installed' || s.state === 'outdated') return;
  if (s.state === 'missing') {
    void cli.ensure(id, `${LABEL[e]} sign-in`);
    throw new EngineError(`${s.label} is being installed: sign in when it is done`, 409);
  }
  throw new EngineError(s.state === 'installing' ? `${s.label} is still being installed: sign in when it is done` : `${s.label} is not installed yet${s.error ? `: ${s.error}` : ''}`, 409);
}

/** start (method: claude 'claudeai' | 'console'), code (claude, agy), key (codex: an API key; claude: a menu key), cancel, logout. */
export async function act(e: EngineId, what: string, b: { method?: unknown; code?: unknown; key?: unknown }): Promise<Flow> {
  if (!available(e).ok) throw new EngineError(available(e).why!, 409);
  // Install (Retry, or Update to the pinned version): it goes on in the background; the box polls its progress.
  if (what === 'install') {
    const id = cli.cliFor(e);
    if (config.mode !== 'one' || !id || !cli.enabled()) throw new EngineError(`${LABEL[e]} is not installed by Kriya One here`, 404);
    const s = await cli.check(id, true);
    if (s.state !== 'installed') void cli.install(id, s.state === 'outdated' ? `update from ${s.version}` : 'Retry');
    return poll(e);
  }
  if (e === 'local') throw new EngineError('a local model needs no sign-in');
  if (what === 'start' || what === 'code' || what === 'key') await needCli(e);
  if (e === 'claude') {
    if (what === 'start') return fromClaude(await claudeLogin.start(b.method));
    if (what === 'code') return fromClaude(await claudeLogin.sendCode(b.code));
    if (what === 'key') return fromClaude(await claudeLogin.key(b.key));
    if (what === 'cancel') return fromClaude(await claudeLogin.cancel());
    if (what === 'logout') return claudeLogout();
  } else if (e === 'codex') {
    if (what === 'start') return codexStart();
    if (what === 'key') return codexKey(b.key);
    if (what === 'cancel') {
      lastCodexUrl = null;
      codexProc.kill();
      if (!claudeLogin.useDirectSpawn()) await tmux(['kill-session', '-t', `=${CODEX_SESSION}`]);
      return codexPoll();
    }
    if (what === 'logout') {
      lastCodexUrl = null;
      return codexLogout();
    }
  } else {
    if (what === 'start') return agyStart();
    if (what === 'code') return agyCode(b.code);
    if (what === 'cancel') {
      lastAgyUrl = null;
      agyCodeSent = false;
      agyProc.kill();
      if (!claudeLogin.useDirectSpawn()) await tmux(['kill-session', '-t', `=${AGY_SESSION}`]);
      return agyPoll();
    }
    if (what === 'logout') {
      lastAgyUrl = null;
      return agyLogout();
    }
  }
  throw new EngineError(`${LABEL[e]} has no ${what}`, 404);
}
