import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agyProbe, type ProbeLaunch } from './agy.ts';
import { AGY_AUTH_ENV, AGY_KEYRING, AGY_VERSION, agyAuthDir, agyAuthEnvLine, agyHomeEnv, isAgyTokenFile, osStoreName, parseAgyModels, parseAgyUsage, geminiLimits, type AgyModel, type AgyUsage } from './agyproto.ts';
import * as claudeLogin from './claudelogin.ts';
import { claudeProblem } from './claudeplan.ts';
import * as cli from './engineinstall.ts';
import { CODEX_VERSION, codexLimits, RATE_LIMITS_ASK, RATE_LIMITS_SAID } from './codexproto.ts';
import * as engineUsage from './engineusage.ts';
import { config, paths, readSecretsFile } from './config.ts';
import { engineGuard } from './engineguard.ts';
import { placeSignInFile, syncFileBack } from './nolinks.ts';
import { scrubbedEnv } from './safeenv.ts';

// Kriya One's engines (server/one.ts, "Choose your agent engine"): the sign-in of each harness the master can run on,
// inside the container, each with its CLI's own login, the agent-side twin of the launchpad's Settings → Providers
// (launchpad/server/providers.ts) without `docker exec`. Everything runs as the session user (`agent`), whose home
// keeps the credential in the CLI's own store (the volume /home/agent, never /agent/.one); Kriya never reads it.
//   claude  `claude auth login` (claudelogin.ts): a URL, then the code claude.ai shows pasted back
//   codex   `codex login --device-auth`: a URL and a one-time code the user enters at OpenAI; or an OpenAI API key on
//           stdin to `codex login --with-api-key`. Signed in = $CODEX_HOME/auth.json exists. Out: `codex logout`.
//   agy     `agy login --no-browser` (1.5.28+; NAT-WIN5: agy opens no browser itself, the page opens the link), else
//           agy's own terminal UI (Google OAuth: Enter): a link, the code Google shows pasted back. Signed in = `agy
//           models` answers, asked the way a session runs agy (agy.ts agyProbe: its HOME, AGY_AUTH_ENV's file store,
//           the native guard; at most once a minute). Out: `agy logout` (1.5.28+; both stores), or agy's sign-in
//           file removed on a build with no `agy logout` (1.5.16); one left behind: Force sign out removes it. On
//           Windows a sign-in agy keeps only in Credential Manager can be copied into its file store on the user's
//           click, kept only when the guarded agy takes it (NAT-WIN5: agyImport), and checked with a test reply.
//   local   Claude Code on a local model (local.ts, the `local` harness): an llm service of Kriya One's registry
//           (oneservices.ts) that speaks Anthropic's Messages API. No sign-in; always offered: the Engine step adds one.
// A code or key goes in through `tmux load-buffer -` or stdin: never an argv, a log or a file of ours.

export type EngineId = 'claude' | 'codex' | 'agy' | 'local';
export const ENGINES: EngineId[] = ['claude', 'codex', 'agy', 'local'];
export type Status = 'signed-in' | 'idle' | 'starting' | 'waiting-code' | 'waiting-user' | 'checking' | 'finished';
/** waiting-code: paste the code the page shows back here; waiting-user: enter `code` at `url` (Codex's device code). */
export type Flow = {
  engine: EngineId;
  status: Status;
  url: string | null;
  code: string | null;
  signedIn: boolean;
  screen: string;
  error?: string;
  cli?: cli.CliStatus;
  /** NAT-AGY2: why "not signed in" though the CLI has a sign-in Kriya's engines can't use (e.g. only in the macOS Keychain). */
  note?: string;
  /** NAT-AGY3: a sign-out left a sign-in behind: Force sign out (POST …/force-logout) removes its saved sign-in. */
  forceable?: boolean;
  /** NAT-AGY5: where that sign-in is (the confirm names it): "file", or the OS store (e.g. Windows Credential Manager). */
  forceStore?: string;
  /** NAT-WIN5: agy has a sign-in of its own in Windows Credential Manager: "Use the Antigravity sign-in on this PC" (POST …/import). */
  importable?: boolean;
  /** NAT-AGY-MAC1: the button's word for this computer ("Use the Antigravity sign-in on this Mac" / "… this PC"). */
  importWhere?: 'Mac' | 'PC';
  /** NAT-WIN5: the last guarded test reply (POST …/test, and after an import): a sign-in that really answers. */
  checked?: AgyCheck;
  /** NAT-WIN5: agy prints the link and never opens a browser itself (`agy login --no-browser`): the page opens it. */
  openHere?: boolean;
};
/** One short guarded test reply on the smallest model (NAT-WIN5). */
export type AgyCheck = { ok: boolean; at: number; model: string | null; ms: number; said?: string };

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

/** Is Codex's sign-in file there (cheap, no Codex run: the worker gate; Settings asks codexStatus)? */
export function codexSignedIn(): boolean {
  try {
    return fs.statSync(path.join(codexHome(), 'auth.json')).size > 0;
  } catch {
    return false;
  }
}

/**
 * NAT-CDX2 (C6) · Codex 0.154+ can keep its sign-in in the OS keyring (`cli_auth_credentials_store` keyring or auto:
 * the macOS Keychain, Windows Credential Manager), which the guarded sessions can't read (the codex engine plan has no
 * Keychain) and never see (a session's CODEX_HOME has Kriya's config.toml and auth.json linked in). So every Codex run
 * Kriya starts keeps it in the file: these args on sign-in, sign-out and the probe, and `cli_auth_credentials_store =
 * "file"` in each session's config.toml (codexproto.ts configToml).
 */
export const CODEX_FILE_STORE = ['-c', 'cli_auth_credentials_store="file"'];

/** `codex login status`: signed in or not (exit 1 "Not logged in"), and how (the key's tail never kept). */
export function readCodexStatus(code: number, out: string): { signedIn: boolean | null; account: string | null } {
  const l = out.split('\n').find((x) => /logged in/i.test(x)) ?? '';
  if (/not logged in/i.test(l)) return { signedIn: false, account: null };
  if (code === 0 && /logged in using/i.test(l)) return { signedIn: true, account: /chatgpt/i.test(l) ? 'ChatGPT account' : /api key/i.test(l) ? 'OpenAI API key' : /access token/i.test(l) ? 'access token' : 'signed in' };
  if (code === 127 || /command not found|No such file/i.test(out)) return { signedIn: false, account: null };
  return { signedIn: null, account: null };
}

/**
 * NAT-CDX2 · How Kriya asks Codex about its sign-in: as a session runs it. A probe CODEX_HOME in the state folder with
 * the sign-in linked in the way a session's is (codex.ts), the file store forced, the codex engine plan's guard. A
 * guard that can't start refuses the probe (as agyProbe: no answer from outside the guard).
 */
export function codexProbe(bin: string, args: string[], authDir = codexHome(), guardOf: typeof engineGuard = engineGuard): ProbeLaunch {
  const dir = paths.session('.codex-probe');
  // As a session: state + HOME under state/sessions/, the cwd a work folder outside state/ (the guard refuses a cwd there).
  const cwd = paths.probeCwd('codex');
  fs.mkdirSync(cwd, { recursive: true });
  const home = path.join(dir, 'codex');
  fs.mkdirSync(home, { recursive: true });
  // As a session places it (NAT-WIN4: a copy on Windows, where the guarded Codex can't cross a link).
  placeSignInFile(path.join(authDir, 'auth.json'), path.join(home, 'auth.json'));
  const env = { CODEX_HOME: home };
  try {
    const guard = guardOf({ engine: 'codex', name: 'codex-probe', cwd, addDirs: [], stateDir: dir, engineDirs: [home], bin });
    const argv = guard.wrapArgv([bin, ...args, ...CODEX_FILE_STORE]);
    // A sign-in Codex refreshed beside the link (or in the copy: Windows) goes back.
    const after = () => void syncFileBack(path.join(home, 'auth.json'), path.join(authDir, 'auth.json'));
    return { file: argv[0]!, args: argv.slice(1), env: { ...guard.env, ...env }, guarded: guard.engineWrapped, cwd, after };
  } catch (e) {
    const why = (e as Error).message.split('\n')[0]!;
    console.log(`codex probe: the native guard is not usable (${why}): not asking Codex outside it`);
    return { file: bin, args: [...args, ...CODEX_FILE_STORE], env, guarded: false, refused: why };
  }
}
let codexProbeLaunch: (bin: string, args: string[]) => ProbeLaunch = (bin, args) => codexProbe(bin, args);
export const setCodexProbeLaunch = (f: typeof codexProbeLaunch | null) => {
  codexProbeLaunch = f ?? ((bin, args) => codexProbe(bin, args));
  codexLast = null;
  codexOutsideAt = 0;
};
type CodexState = { at: number; signedIn: boolean | null; account: string | null; note?: string };
let codexLast: CodexState | null = null;
let codexAsking: Promise<CodexState> | null = null;
let codexOutsideAt = 0;
let codexOutside = false;
/** C3 for Codex: its own sign-in is in the OS keyring, which a session can't read. */
export const codexKeyringNote = (platform: NodeJS.Platform = osStore.platform) =>
  `Codex’s own sign-in is in ${osStoreName(platform)}, which Kriya’s sandbox can’t read: sign in once from Kriya. Kriya keeps its Codex sign-in in Codex’s own file, which the assistant and its workers can use; this note then goes away.`;
// NAT-PRB1: only what is known: the check could not run in the sandbox. Whether sessions start is not known from
// here (on the founder's Mac they did, while this said they couldn't).
const canNotCheck = (who: string, why: string) => `Kriya can’t check the ${who} sign-in: the check couldn’t start in Kriya’s sandbox here (${why}).`;

/**
 * Codex signed in for Kriya's sessions: `codex login status` asked as a session runs Codex (no model turn), at most
 * once a minute. Its "Logged in using ChatGPT / an API key" is the account. Not signed in, though a Codex with the
 * user's own config is (the keyring): the note says why (asked fresh, else at most every 10 minutes).
 */
export async function codexStatus(fresh = false): Promise<CodexState> {
  if (!fresh && codexLast && Date.now() - codexLast.at < 60_000) return codexLast;
  codexAsking ??= (async (): Promise<CodexState> => {
    let s: CodexState;
    if (!codexSignedIn()) s = { at: Date.now(), signedIn: false, account: null };
    else {
      fs.mkdirSync(paths.master, { recursive: true });
      const l = codexProbeLaunch(resolveEngineBin('codex'), ['login', 'status']);
      if (l.refused) s = { at: Date.now(), signedIn: null, account: null, note: canNotCheck(LABEL.codex, l.refused) };
      else {
        // NAT-PRB2: in the probe's own cwd (its plan's), never paths.master, which that plan doesn't grant.
        const r = await run(l.file, l.args, { timeoutMs: 20_000, env: l.env, cwd: l.cwd });
        s = { at: Date.now(), ...readCodexStatus(r.code, r.out) };
      }
    }
    if (s.signedIn === false) {
      if (fresh || Date.now() - codexOutsideAt > 10 * 60_000) {
        codexOutsideAt = Date.now();
        // Codex as a terminal runs it: the user's own CODEX_HOME and config (its store), unguarded. Names no secret.
        const r = await run(resolveEngineBin('codex'), ['login', 'status'], { timeoutMs: 20_000, env: { CODEX_HOME: codexHome() } }).catch(() => ({ code: 1, out: '' }));
        codexOutside = !codexSignedIn() && readCodexStatus(r.code, r.out).signedIn === true;
      }
      if (codexOutside) s.note = codexKeyringNote();
    } else codexOutside = false;
    return (codexLast = s);
  })().finally(() => (codexAsking = null));
  return codexAsking;
}
let codexUsing: Promise<string | null> | null = null;
/** Codex's plan limits (codexproto.ts RATE_LIMITS_ASK: no model turn), as a session runs Codex; they go to engineusage.ts. null, or why there are none. */
export const codexUsage = (): Promise<string | null> =>
  (codexUsing ??= (async () => {
    fs.mkdirSync(paths.master, { recursive: true });
    const l = codexProbeLaunch(resolveEngineBin('codex'), ['app-server']);
    if (l.refused) return canNotCheck(LABEL.codex, l.refused);
    try {
      const r = await run(l.file, l.args, { timeoutMs: 30_000, env: l.env, cwd: l.cwd, stdin: RATE_LIMITS_ASK, until: RATE_LIMITS_SAID });
      const u = codexLimits(r.out);
      engineUsage.got('codex', u.limits);
      return u.why;
    } finally {
      l.after?.();
    }
  })().finally(() => (codexUsing = null)));
/** The last answer only (never waits for Codex). */
export const codexKnown = () => codexLast;

/**
 * Can this engine run on this machine? A
 * bare name not on PATH is installed on first use, which only agy can't do off x86_64 and arm64.
 */
export function available(e: EngineId, arch = process.arch): { ok: boolean; why?: string } {
  if (e === 'agy' && !['x64', 'arm64'].includes(arch)) return { ok: false, why: `Antigravity has no build for ${arch} (Google ships linux x86_64 and arm64)` };
  return { ok: true };
}

// ---------------------------------------------------------------- tmux and processes as the session user

function run(file: string, args: string[], opts: { stdin?: string; /** Its input stays open until it said this. */ until?: RegExp; timeoutMs?: number; env?: Record<string, string>; cwd?: string } = {}): Promise<{ code: number; out: string }> {
  const resolved = (cli.CLIS as readonly string[]).includes(file) ? (cli.resolveBin(file as cli.CliId) ?? file) : file;
  const c = { file: resolved, args: args, env: { ...sessionEnv(), ...(opts.env ?? {}) } };
  return new Promise((resolve) => {
    const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(c.file);
    const execTarget = isWinCmd ? process.env.ComSpec || 'cmd.exe' : c.file;
    const execArgs = isWinCmd ? ['/d', '/s', '/c', `"${claudeLogin.quoteWinCmd(c.file, c.args)}"`] : c.args;
    const p = execFile(
      execTarget,
      execArgs,
      { env: c.env, timeout: opts.timeoutMs ?? 15_000, cwd: opts.cwd ?? paths.master, maxBuffer: 1 << 20, ...(isWinCmd ? { windowsVerbatimArguments: true } : {}) },
      (err, stdout, stderr) =>
        resolve({ code: err ? (typeof (err as any).code === 'number' ? (err as any).code : (err as any).code === 'ENOENT' ? 127 : 1) : 0, out: String(stdout ?? '') + String(stderr ?? '') }),
    );
    p.stdin?.on('error', () => {}); // a CLI that ends without reading it: its exit code says so
    if (opts.until) {
      let said = '';
      p.stdout?.on('data', (d) => opts.until!.test((said += d)) && p.stdin!.end());
      p.stdin!.write(opts.stdin ?? '');
    } else if (opts.stdin !== undefined) p.stdin!.end(opts.stdin);
    else p.stdin?.end();
  });
}
/** A CLI as the session user, with its sign-in's env (the engine registry's version and account checks, claudemodels.ts). */
export const runCli = (file: string, args: string[], timeoutMs = 15_000, env?: Record<string, string>, stdin?: string) => run(file, args, { timeoutMs, env, stdin });
const tmux = (args: string[], stdin?: string) => run('tmux', ['-L', socket(), ...args], { stdin });
const live = async (s: string) => (await tmux(['has-session', '-t', `=${s}`])).code === 0;
const capture = async (s: string, back = 60) => (await tmux(['capture-pane', '-p', '-J', '-t', `=${s}:`, '-S', `-${back}`])).out;
async function newSession(s: string, cmd: string, w = 200) {
  fs.mkdirSync(paths.master, { recursive: true });
  await tmux(['kill-session', '-t', `=${s}`]);
  const args = ['new-session', '-d', '-s', s, '-x', String(w), '-y', '60', 'bash', '-c', cmd];
  let r = await tmux(args);
  // NAT-TMUXV1: an old server of another tmux on the sign-in socket: end it, try once more.
  if (r.code !== 0 && (await claudeLogin.endForeignSigninTmux(r.out))) r = await tmux(args);
  if (r.code !== 0) throw new EngineError(claudeLogin.plainStartError(s === CODEX_SESSION ? LABEL.codex : LABEL.agy, r.out), 500);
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
  `export PATH=${q(pathEnv)}; ${q(bin)} login --device-auth ${CODEX_FILE_STORE.map(q).join(' ')}; echo; echo "[sign-in finished: exit $?]"; sleep 600`;

/** Build the shell command for tmux-backed Antigravity sign-in with resolved binary and exported enriched PATH. */
export const buildAgyStartCmd = (bin = resolveEngineBin('agy'), pathEnv = loginPath(), args: string[] = []) =>
  `export PATH=${q(pathEnv)}; HOME=${q(config.agyHome)} ${agyAuthEnvLine()} ${[bin, ...args].map(q).join(' ')}; echo; echo "[sign-in finished: exit $?]"; sleep 600`;
/**
 * NAT-WIN5 (BUG A) · How Kriya starts agy's sign-in. agy's TUI opens the browser by itself on "Continue with Google"
 * (the OS launcher: rundll32 url.dll,FileProtocolHandler on Windows, where it came up with no page; BROWSER is
 * ignored), from Kriya's hidden, console-less process. agy 1.5.28+ has `agy login --no-browser`: it prints the link and
 * reads the code, and Kriya opens the link itself (the page: the desktop shell, or POST /api/one/open-external). An agy
 * without `agy login` (the pinned 1.5.16) runs its TUI as before. `help`: what `agy --help` printed.
 */
export const agyLoginArgs = (help: string): string[] => (/^\s+login\s/m.test(help) ? ['login', '--no-browser'] : []);

// ---------------------------------------------------------------- Codex

/** What `codex login --device-auth` says: the URL and the one-time code to enter there. */
export function readCodex(screen: string, signedIn: boolean, isLive: boolean): Flow {
  const flat = screen.replace(/\n\s*/g, ' ');
  const url = flat.match(CODEX_URL_RE)?.[0] ?? null;
  const code = url ? (screen.split(/one-time code/i)[1]?.match(CODEX_CODE_RE)?.[0] ?? null) : null;
  const status: Status = signedIn ? 'signed-in' : !isLive ? 'idle' : /\[sign-in finished/.test(screen) ? 'finished' : url && code ? 'waiting-user' : 'starting';
  return { engine: 'codex', status, url: status === 'waiting-user' ? url : null, code: status === 'waiting-user' ? code : null, signedIn, screen: signedIn ? '' : tail(screen) };
}

async function codexPoll(fresh = false): Promise<Flow> {
  const direct = codexProc.isLive() || claudeLogin.useDirectSpawn();
  const l = direct ? codexProc.isLive() : await live(CODEX_SESSION);
  // While a sign-in goes on, its file is the answer; else the probe (NAT-CDX2): signed in = a session can use it.
  const st = l ? null : await codexStatus(fresh);
  const f = readCodex(l ? (direct ? codexProc.screen(60) : await capture(CODEX_SESSION)) : '', st ? st.signedIn === true : codexSignedIn(), l);
  lastCodexUrl = f.status === 'waiting-user' ? f.url : null;
  if (f.signedIn && l) {
    if (direct) codexProc.kill();
    else await tmux(['kill-session', '-t', `=${CODEX_SESSION}`]);
    codexLast = null;
  }
  return st?.note && !f.signedIn ? { ...f, note: st.note } : f;
}

async function codexStart(): Promise<Flow> {
  lastCodexUrl = null;
  fs.mkdirSync(paths.master, { recursive: true });
  const bin = resolveEngineBin('codex');
  if (claudeLogin.useDirectSpawn()) {
    codexProc.start(bin, ['login', '--device-auth', ...CODEX_FILE_STORE], sessionEnv(), paths.master);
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
  const r = await run(resolveEngineBin('codex'), ['login', '--with-api-key', ...CODEX_FILE_STORE], { stdin: key + '\n', timeoutMs: 60_000 });
  if (!codexSignedIn()) throw new EngineError(`Codex didn't take the key: ${r.out.split(key).join('[key]').trim().split('\n').pop()?.slice(0, 200) || `exit ${r.code}`}`);
  codexProc.kill();
  if (!claudeLogin.useDirectSpawn()) await tmux(['kill-session', '-t', `=${CODEX_SESSION}`]);
  return codexPoll(true);
}

/** NAT-AGY3: `codex logout`; a sign-in left over offers Force sign out, which removes $CODEX_HOME/auth.json. */
async function codexLogout(force = false): Promise<Flow> {
  lastCodexUrl = null;
  codexProc.kill();
  if (!claudeLogin.useDirectSpawn()) await tmux(['kill-session', '-t', `=${CODEX_SESSION}`]);
  // Kriya's store (the file), then on Force Codex's own default store too: a keyring sign-in made in a terminal is
  // Codex's to remove (its logout clears only its own keyring entry).
  const r = await run(resolveEngineBin('codex'), ['logout', ...CODEX_FILE_STORE], { timeoutMs: 30_000 });
  if (force) {
    fs.rmSync(path.join(codexHome(), 'auth.json'), { force: true });
    await run(resolveEngineBin('codex'), ['logout'], { timeoutMs: 30_000 });
  }
  const flow = await codexPoll(true);
  if (!codexSignedIn()) {
    if (!flow.note) return flow;
    // NAT-CDX2: signed out for Kriya; a keyring sign-in (a terminal's Codex) is left: Force removes it, asked first.
    const store = osStoreName(osStore.platform);
    return force
      ? { ...flow, error: `Codex still has a sign-in in ${store}: sign out in a terminal with \`codex logout\`.` }
      : { ...flow, note: `Signed out of Codex in Kriya. Codex still has a sign-in in ${store} (Codex in a terminal is signed in): Force sign out removes it too.`, forceable: true, forceStore: store };
  }
  const said = r.out.trim().split('\n').slice(-1)[0]?.slice(0, 200);
  return { ...flow, error: force ? `Codex is still signed in: ${path.join(codexHome(), 'auth.json')} could not be removed` : `Codex still has a saved sign-in${said ? ` (it said: ${said})` : ''}. Force sign out removes it from this computer.`, forceable: !force };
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
  if (code === 127 || /sign in|not signed in|not logged in|authentication required|command not found|No such file/i.test(out)) return false;
  return null;
}

// The probe is `agy models`, so its answer also holds the models this sign-in offers (the engine's Model list), and
// (NAT-AGY7) `agy --version` of the very binary it ran: the version Settings shows (agy updates itself outside Kriya).
let agyLast: { at: number; signedIn: boolean | null; models: AgyModel[]; why?: string; version?: string | null } | null = null;
let agyProbing: Promise<void> | null = null;
let agyCodeSent = false;
let agyPicked = false;
/** The interactive sign-in's and sign-out's env: the real home (USERPROFILE too on Windows: C5), agy's file store (NAT-AGY2), no self-update. */
export const AGY_ENV = (): Record<string, string> => ({ ...agyHomeEnv(config.agyHome), ...AGY_AUTH_ENV });
/** agy as a terminal runs it (its default store: the OS keyring first), in the real home, never updating itself. */
const AGY_OUTSIDE_ENV = (): Record<string, string> => ({ ...agyHomeEnv(config.agyHome), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
/** agy as a session runs it (agy.ts agyProbe); a test may put its own here. */
let probeLaunch: (bin: string, args: string[]) => ProbeLaunch = (bin, args) => agyProbe(bin, args);
export const setAgyProbeLaunch = (f: typeof probeLaunch | null) => {
  probeLaunch = f ?? ((bin, args) => agyProbe(bin, args));
  agyLast = null;
  agyUsageCache = null;
  agyKeychainOnly = false;
  agyChecked = null;
  keychainAt = 0;
  keychainAt = 0;
};
/** C7: a probe refused (the guard can't start) answers exit -2 with why; it never runs agy outside the guard. */
const asSession = async (args: string[], timeoutMs: number): Promise<{ code: number; out: string; refused?: string }> => {
  fs.mkdirSync(paths.master, { recursive: true }); // run()'s cwd
  const l = probeLaunch(resolveEngineBin('agy'), args);
  if (l.refused) return { code: -2, out: '', refused: l.refused };
  try {
    return await run(l.file, l.args, { timeoutMs, env: l.env, cwd: l.cwd }); // NAT-PRB2: the probe's own cwd
  } finally {
    l.after?.(); // NAT-WIN4: a sign-in agy refreshed in the probe's copy goes back (Windows)
  }
};

// ---------------------------------------------------------------- NAT-AGY5: the OS credential store (names only)

/** Where the OS store's tools are (a test puts fakes and another platform here). */
type OsStore = { platform: NodeJS.Platform; bins: { cmdkey: string; security: string; secretTool: string; powershell: string } };
const osStoreDefault = (): OsStore => ({
  platform: process.platform,
  bins: {
    cmdkey: process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmdkey.exe') : 'cmdkey',
    security: '/usr/bin/security',
    secretTool: 'secret-tool',
    powershell: process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'pwsh',
  },
});
let osStore: OsStore = osStoreDefault();
export const setOsStore = (s: { platform?: NodeJS.Platform; bins?: Partial<OsStore['bins']> } | null) => {
  const d = osStoreDefault();
  osStore = s ? { platform: s.platform ?? d.platform, bins: { ...d.bins, ...(s.bins ?? {}) } } : d;
};
type Cmd = { file: string; args: string[] };
/**
 * The exact commands for agy's own item in the OS store, and only it (AGY_KEYRING): `has` lists it by name (never
 * its secret: no `-w`, the secret line of secret-tool dropped unread), `del` removes it.
 */
export function agyOsStoreCmds(platform: NodeJS.Platform = osStore.platform, bins: Omit<OsStore['bins'], 'powershell'> = osStore.bins): { store: string; item: string; has: Cmd; del: Cmd[] } {
  const { service, user } = AGY_KEYRING;
  const store = osStoreName(platform);
  if (platform === 'win32') {
    const t = `${service}:${user}`;
    // cmdkey lists it as "LegacyGeneric:target=gemini:antigravity": the plain target first, that spelling second.
    return { store, item: t, has: { file: bins.cmdkey, args: [`/list:${t}`] }, del: [{ file: bins.cmdkey, args: [`/delete:${t}`] }, { file: bins.cmdkey, args: [`/delete:LegacyGeneric:target=${t}`] }] };
  }
  if (platform === 'darwin') return { store, item: `${service} (${user})`, has: { file: bins.security, args: ['find-generic-password', '-s', service, '-a', user] }, del: [{ file: bins.security, args: ['delete-generic-password', '-s', service, '-a', user] }] };
  return { store, item: `service=${service} username=${user}`, has: { file: bins.secretTool, args: ['search', 'service', service, 'username', user] }, del: [{ file: bins.secretTool, args: ['clear', 'service', service, 'username', user] }] };
}
/** Is agy's item in the OS store (null: the store's tool isn't here or said nothing clear)? */
export async function agyOsStoreHas(platform: NodeJS.Platform = osStore.platform): Promise<boolean | null> {
  const c = agyOsStoreCmds(platform);
  const r = await run(c.has.file, c.has.args, { timeoutMs: 10_000 });
  if (r.code === 127) return null;
  if (platform === 'win32') return new RegExp(`target=${AGY_KEYRING.service}:${AGY_KEYRING.user}\\s*$`, 'im').test(r.out) ? true : /NONE|\* *none *\*/i.test(r.out) || r.code === 0 ? false : null;
  if (platform === 'darwin') return r.code === 0 ? true : r.code === 44 || /could not be found/i.test(r.out) ? false : null;
  // secret-tool: only its attribute lines are looked at; the secret line is never read into anything kept.
  return r.out.split('\n').some((l) => /^attribute\.username = antigravity$/.test(l.trim())) ? true : r.code === 0 || r.code === 1 ? false : null;
}
/** Remove agy's item from the OS store (only it); true when it is gone afterwards. */
async function agyOsStoreDelete(): Promise<boolean> {
  const c = agyOsStoreCmds();
  for (const d of c.del) {
    await run(d.file, d.args, { timeoutMs: 15_000 });
    if ((await agyOsStoreHas()) !== true) {
      console.log(`agy sign-out: removed Antigravity’s own entry (${c.item}) from ${c.store} (force)`);
      return true;
    }
  }
  return false;
}

/**
 * NAT-AGY2/AGY6 (C2, C3): not signed in for Kriya's engines, yet agy answers outside them (its own store: the OS
 * keyring, which the engine sandbox never opens): say so, naming the store of this platform, rather than only "not
 * signed in". Shown until the user signs in once from Kriya (then the file store answers and the note goes away).
 */
let agyKeychainOnly = false;
export const agyKeychainNote = (platform: NodeJS.Platform = osStore.platform) =>
  agyImportable(platform)
    ? `Antigravity is signed in on this ${agyImportWhere(platform)}, in ${osStoreName(platform)}, which Kriya’s sandbox can’t read. Use the Antigravity sign-in on this ${agyImportWhere(platform)} copies it into Antigravity’s own sign-in file, which the assistant and its workers can use (Kriya checks it first${platform === 'darwin' ? '; macOS may ask you to allow it' : ''}), or sign in with Google here.`
    : `Antigravity’s own sign-in is in ${osStoreName(platform)}, which Kriya’s sandbox can’t read: sign in once from Kriya. Kriya keeps its Antigravity sign-in in Antigravity’s own file, which the assistant and its workers can use; this note then goes away.`;
let keychainAt = 0;
async function agyOutsideSignedIn(): Promise<boolean> {
  // agy with its default store (the keyring first), unguarded, in the real home: what a terminal's `agy` sees.
  const r = await run(resolveEngineBin('agy'), ['models'], { timeoutMs: 20_000, env: AGY_OUTSIDE_ENV() });
  return readProbe(r.code, r.out) === true;
}
/** The note a "not signed in" (NAT-AGY2) or a "can't check" (C7) carries. */
export const agyNote = (): string | undefined => (agyLast?.why ? agyLast.why : agyLast?.signedIn === false && agyKeychainOnly ? agyKeychainNote() : undefined);
/** NAT-AGY7: the version of the agy binary the probe ran (`agy --version`), null when not known. */
export const agyKnownVersion = (): string | null => agyLast?.version ?? null;
export const readAgyVersion = (out: string): string | null => /\b(\d+\.\d+\.\d+)\b/.exec(out)?.[1] ?? null;
async function agySignedIn(fresh = false): Promise<boolean | null> {
  if (!fresh && agyLast && Date.now() - agyLast.at < 60_000) return agyLast.signedIn;
  const askVersion = fresh || !agyLast?.version;
  agyProbing ??= Promise.all([asSession(['models'], 30_000), askVersion ? asSession(['--version'], 15_000) : null])
    .then(([r, v]) => {
      const version = v ? (v.code === 0 ? readAgyVersion(v.out) : null) : (agyLast?.version ?? null);
      if (r.refused) {
        // C7: no answer from outside the guard; the models of the last good answer stay.
        agyLast = { at: Date.now(), signedIn: null, models: agyLast?.models ?? [], why: canNotCheck(LABEL.agy, r.refused), version };
        agyKeychainOnly = false;
        return;
      }
      const signedIn = readProbe(r.code, r.out);
      // Unknown (agy hung or broke): keep the models of the last good answer.
      agyLast = { at: Date.now(), signedIn, models: signedIn === true ? parseAgyModels(r.out) : signedIn === false ? [] : (agyLast?.models ?? []), version };
      if (signedIn !== true) (agyUsageCache = null), (agyChecked = null);
      if (signedIn !== false) agyKeychainOnly = false;
    })
    .then(async () => {
      // Signed out for the engines: is there a sign-in they can't read (asked fresh, else at most every 10 minutes)?
      if (agyLast?.signedIn !== false || (!fresh && Date.now() - keychainAt < 10 * 60_000)) return;
      keychainAt = Date.now();
      agyKeychainOnly = await agyOutsideSignedIn().catch(() => false);
      if (agyKeychainOnly) console.log(`agy: signed in only in ${osStoreName(osStore.platform)}, which the engine sandbox does not open: sign in again from Kriya (agy file store)`);
    })
    .finally(() => (agyProbing = null));
  await agyProbing;
  return agyLast?.signedIn ?? null;
}
/** The last answer only (the state view must not wait for agy). */
export const agyKnown = () => agyLast?.signedIn ?? null;
/** For a page's view: asked when it is not known yet, but a slow agy doesn't hold the page up (null: not known yet). */
export async function agySoon(ms = 2500): Promise<boolean | null> {
  if (agyKnown() === null) await Promise.race([agySignedIn().catch(() => null), new Promise<void>((ok) => setTimeout(ok, ms))]);
  return agyKnown();
}
/** The models of the last `agy models` (empty: not asked yet, or not signed in). */
export const agyKnownModels = (): AgyModel[] => agyLast?.models ?? [];

/** The models agy offers now (`agy models`; fresh: ask again, else the answer of the last minute). */
export async function agyModels(fresh = false): Promise<{ signedIn: boolean | null; models: AgyModel[]; at: number | null }> {
  const signedIn = await agySignedIn(fresh);
  return { signedIn, models: agyKnownModels(), at: agyLast?.at ?? null };
}

// The quota: agy's /usage slash command in print mode (answered by agy itself: no model turn, no tokens). Asked only
// when signed in: signed out, agy starts its sign-in and waits for a code instead.
const USAGE_MS = 60_000;
let agyUsageCache: { at: number; usage: AgyUsage | null; why: string | null } | null = null;
let agyUsing: Promise<void> | null = null;
/** The last answer only (agyUsage asks). */
export const agyUsageKnown = () => agyUsageCache;
export const AGY_USAGE_NONE = 'usage not available from Antigravity';
export async function agyUsage(fresh = false): Promise<{ usage: AgyUsage | null; why: string | null; at: number | null }> {
  if (!fresh && agyUsageCache && Date.now() - agyUsageCache.at < USAGE_MS) return agyUsageCache;
  // Known signed in: ask /usage alongside a fresh `agy models` (each takes seconds) rather than after it.
  const signedOut = { usage: null, why: 'Sign in to Antigravity to see its usage limits.', at: null };
  const signedIn = agyLast?.signedIn === true ? true : await agySignedIn(fresh);
  if (signedIn !== true) return signedIn === false ? signedOut : { usage: null, why: `${AGY_USAGE_NONE}: agy did not answer`, at: null };
  agyUsing ??= asSession(['-p', '/usage', '--output-format', 'json'], 25_000)
    .then((r) => {
      const usage = parseAgyUsage(r.out);
      agyUsageCache = { at: Date.now(), usage, why: usage ? null : `${AGY_USAGE_NONE}: its /usage gave no quota${r.code ? ` (exit ${r.code})` : ''}` };
      engineUsage.got('agy', geminiLimits(usage));
    })
    .finally(() => (agyUsing = null));
  await agyUsing;
  // No quota: was it the sign-in going away (the `agy models` asked alongside says)?
  if (!agyUsageCache?.usage) {
    await agyProbing;
    if (agyLast?.signedIn === false) return (agyUsageCache = null), signedOut;
  }
  return agyUsageCache ?? { usage: null, why: AGY_USAGE_NONE, at: null };
}

// ---------------------------------------------------------------- NAT-WIN5 (BUG B): the sign-in agy keeps on this PC

/**
 * NAT-WIN5 · agy in a terminal on Windows keeps its sign-in in Windows Credential Manager (zalando/go-keyring: a
 * generic credential, target gemini:antigravity, whose secret is the bytes agy stored), and Kriya's agy reads only
 * agy's file store (NAT-AGY2: the guarded sessions can open nothing else), so a PC where agy is signed in read "not
 * signed in". When the guarded probe says no and the user's own agy (`agy models`, its default store) says yes, Settings
 * offers "Use the Antigravity sign-in on this PC" (importable): the user's click copies that entry into agy's file
 * store, then the guarded agy is asked again (the probe, as a session runs agy) and it is kept only when that says
 * signed in; otherwise everything is put back as it was. Then one short guarded test reply confirms it (agyTestReply).
 * Windows only: there the user's own Credential Manager entries read without a prompt. The macOS Keychain asks the
 * user for agy's item (its access list trusts agy) and the Secret Service may be locked: there Kriya keeps "sign in
 * once from Kriya" (NAT-AGY2), which is also what Windows offers next to it.
 * NAT-AGY6 holds: what agy says outside the guard only makes the offer; the sign-in is always the guarded probe's.
 */
export const agyImportable = (platform: NodeJS.Platform = osStore.platform) => platform === 'win32' || platform === 'darwin';
/** NAT-AGY-MAC1: what the user calls this computer on the import button. */
export const agyImportWhere = (platform: NodeJS.Platform = osStore.platform): 'Mac' | 'PC' => (platform === 'darwin' ? 'Mac' : 'PC');
/** Writes agy's own entry, as stored, to `dest`: ok, none (there is no entry), denied (macOS: not allowed), error. A test puts its own here. */
export type AgyStoreReader = (dest: string) => Promise<'ok' | 'none' | 'denied' | 'error'>;
let storeReader: AgyStoreReader | null = null;
export const setAgyStoreReader = (f: AgyStoreReader | null) => void (storeReader = f);
/** Where the reader writes agy's entry (an env var: the path is never on a command line either). */
export const AGY_IMPORT_ENV = 'KRIYA_AGY_IMPORT_TO';
/**
 * Windows PowerShell 5.1, one line: CredReadW of agy's generic credential (type 1), its blob written to $env:KRIYA_AGY_IMPORT_TO
 * as it is (never printed). Exit 0 written, 3 no such entry (ERROR_NOT_FOUND 1168), 2 no destination, 4 any other error.
 */
export const AGY_CRED_READ_PS =
  "$ErrorActionPreference = 'Stop'; " +
  `$dest = $env:${AGY_IMPORT_ENV}; if (-not $dest) { exit 2 }; ` +
  "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; namespace KriyaWin5 { public static class Cred { " +
  '[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct CREDENTIAL { public int Flags; public int Type; public string TargetName; public string Comment; public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist; public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName; } ' +
  '[DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool CredRead(string target, int type, int flags, out IntPtr credential); ' +
  "[DllImport(\"advapi32.dll\")] public static extern void CredFree(IntPtr credential); } }'; " +
  '$p = [IntPtr]::Zero; ' +
  `if (-not [KriyaWin5.Cred]::CredRead('${AGY_KEYRING.service}:${AGY_KEYRING.user}', 1, 0, [ref]$p)) { if ([Runtime.InteropServices.Marshal]::GetLastWin32Error() -eq 1168) { exit 3 }; exit 4 }; ` +
  'try { $c = [Runtime.InteropServices.Marshal]::PtrToStructure($p, [type][KriyaWin5.Cred+CREDENTIAL]); if ($c.CredentialBlobSize -le 0) { exit 3 }; ' +
  '$b = New-Object byte[] $c.CredentialBlobSize; [Runtime.InteropServices.Marshal]::Copy($c.CredentialBlob, $b, 0, $c.CredentialBlobSize); [IO.File]::WriteAllBytes($dest, $b) } ' +
  'finally { [KriyaWin5.Cred]::CredFree($p) }; exit 0';
const credManReader: AgyStoreReader = async (dest) => {
  const r = await run(osStore.bins.powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', AGY_CRED_READ_PS], { timeoutMs: 90_000, env: { [AGY_IMPORT_ENV]: dest } });
  if (r.code !== 0 && r.code !== 3) console.log(`agy import: reading Antigravity’s entry from ${osStoreName(osStore.platform)} failed (exit ${r.code}): ${r.out.trim().split('\n')[0]?.slice(0, 200) ?? ''}`);
  return r.code === 0 ? 'ok' : r.code === 3 ? 'none' : 'error';
};
/**
 * NAT-AGY-MAC1 · macOS: agy's own Keychain item (service gemini, account antigravity: AGY_KEYRING, nothing else), its
 * secret read by /usr/bin/security into memory and written to `dest` (0600): never printed, logged or on a command
 * line. The item's access list trusts agy, so macOS asks the user to allow it (the user's click started this).
 * security exits 44 when there is no such item, 51/128/36 when it was not allowed (denied, cancelled, locked).
 */
const keychainReader: AgyStoreReader = (dest) =>
  new Promise((resolve) => {
    execFile(osStore.bins.security, ['find-generic-password', '-s', AGY_KEYRING.service, '-a', AGY_KEYRING.user, '-w'], { encoding: 'buffer', timeout: 120_000, maxBuffer: 1 << 20 }, (err, stdout) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? ((err as unknown as { code: number }).code) : -1) : 0;
      if (code === 0 && stdout.length) {
        let b = Buffer.from(stdout);
        while (b.length && (b[b.length - 1] === 0x0a || b[b.length - 1] === 0x0d)) b = b.subarray(0, b.length - 1);
        try {
          fs.writeFileSync(dest, b, { mode: 0o600 });
          return resolve('ok');
        } catch {
          return resolve('error');
        }
      }
      if (code === 44) return resolve('none');
      console.log(`agy import: reading Antigravity’s item from the macOS Keychain did not work (security exit ${code})`);
      resolve(code === 51 || code === 128 || code === 36 || code === 25 ? 'denied' : 'error');
    });
  });
/** go-keyring's own encodings (macOS: base64/hex with a prefix) and a wide-char blob, to the bytes agy stored. */
export function keyringBlobBytes(b: Buffer): Buffer {
  if (b.length >= 4 && b.length % 2 === 0 && b[0] !== 0 && b[1] === 0 && b[3] === 0) b = Buffer.from(b.toString('utf16le'), 'utf8');
  const s = b.toString('utf8');
  if (s.startsWith('go-keyring-base64:')) return Buffer.from(s.slice('go-keyring-base64:'.length), 'base64');
  if (s.startsWith('go-keyring-encoded:')) return Buffer.from(s.slice('go-keyring-encoded:'.length), 'hex');
  return b;
}
/** The name of agy's sign-in file for a build (1.5.16: jetski-standalone-oauth-token; 1.5.28+: antigravity-oauth-token). */
export const agyTokenName = (version: string | null) => (version && /^1\.(?:[0-4]\.\d+|5\.1?\d)$/.test(version) ? 'jetski-standalone-oauth-token' : 'antigravity-oauth-token');

async function agyImport(): Promise<Flow> {
  const store = osStoreName(osStore.platform);
  if (!agyImportable()) throw new EngineError(`Using Antigravity’s own sign-in is for Windows and macOS; here, sign in with Google (Kriya keeps it in Antigravity’s own file)`, 409);
  const where = agyImportWhere();
  const before = await agySignedIn(true);
  if (before === true) throw new EngineError('Antigravity is already signed in for Kriya: nothing to copy', 409);
  if (before === null) return { ...(await agyPoll()), error: `Kriya can’t check Antigravity the way the assistant runs it${agyLast?.why ? ` (${agyLast.why})` : ''}, so it copied nothing.` };
  const dir = agyAuthDir(config.agyHome);
  fs.mkdirSync(dir, { recursive: true });
  const target = agyTokenFiles()[0] ?? path.join(dir, agyTokenName(agyKnownVersion()));
  const tmp = `${target}.kriya-import`;
  const backup = `${target}.before-import`;
  fs.rmSync(tmp, { force: true });
  const read = await (storeReader ?? (osStore.platform === 'darwin' ? keychainReader : credManReader))(tmp).catch(() => 'error' as const);
  if (read !== 'ok' || !fs.existsSync(tmp) || fs.statSync(tmp).size === 0) {
    fs.rmSync(tmp, { force: true });
    return {
      ...(await agyPoll()),
      error:
        read === 'none'
          ? `There is no Antigravity sign-in in ${store} on this ${where}: Sign in with Google here instead.`
          : read === 'denied'
            ? `macOS didn’t let Kriya read Antigravity’s sign-in from ${store}. Try again and choose Allow when macOS asks, or Sign in with Google here instead.`
            : `Kriya couldn’t read Antigravity’s sign-in from ${store}: Sign in with Google here instead.`,
    };
  }
  fs.writeFileSync(tmp, keyringBlobBytes(fs.readFileSync(tmp)), { mode: 0o600 });
  const had = fs.existsSync(target);
  if (had) fs.renameSync(target, backup);
  fs.renameSync(tmp, target);
  fs.chmodSync(target, 0o600);
  console.log(`agy: copied Antigravity’s own sign-in from ${store} into its sign-in file (${target}); asking agy the way the sessions run it`);
  if ((await agySignedIn(true)) !== true) {
    // Put back what was there, with the time of now, so the probe HOME's copy of the rejected one is older and never
    // goes back over it (nolinks.ts syncFileBack copies a newer copy only).
    fs.rmSync(target, { force: true });
    if (had) {
      fs.renameSync(backup, target);
      const now = new Date();
      fs.utimesSync(target, now, now);
    }
    agyLast = null;
    console.log(`agy: the copied sign-in did not work for the guarded agy: put back as it was`);
    return { ...(await agyPoll(true)), error: `Kriya couldn’t use Antigravity’s sign-in from ${store}: Antigravity, run the way the assistant runs it, did not accept it, so nothing was changed. Sign in with Google here instead.` };
  }
  fs.rmSync(backup, { force: true });
  await agyTestReply();
  return agyPoll();
}

/** NAT-WIN5: the prompt of the test reply, and the word that proves it (no tools, a few tokens). */
export const AGY_TEST_PROMPT = 'Reply with exactly: KRIYA-OK';
let agyChecked: AgyCheck | null = null;
/** The smallest model agy offers: one that carries low effort in its id, on a light family first; none: agy's default. */
export function pickTestModel(models: AgyModel[]): string | null {
  const rank = (id: string) => (/-(?:low|minimal|none)$/i.test(id) ? 0 : 2) + (/(?:^|-)(?:hydrogen|flash-lite|lite|nano|mini|haiku)(?:-|$)/i.test(id) ? 0 : 1);
  const best = [...models].sort((a, b) => rank(a.id) - rank(b.id))[0];
  return best && rank(best.id) < 3 ? best.id : null;
}
/**
 * One short reply from agy run exactly as a session runs it (the guarded probe: asSession), on the smallest model, at
 * most 90 s: "Signed in · checked with a test reply". Never outside the guard (C7: a refused guard is no check), and
 * only on the user's click (import, Check with a test reply): it spends a little of the account's quota.
 */
async function agyTestReply(): Promise<AgyCheck | null> {
  if ((await agySignedIn()) !== true) return null;
  const model = pickTestModel(agyKnownModels());
  const t0 = Date.now();
  const r = await asSession(['-p', AGY_TEST_PROMPT, ...(model ? ['--model', model] : [])], 90_000);
  if (r.refused) return null;
  const ok = r.code === 0 && /KRIYA-OK/.test(r.out);
  const said = r.out.split('\n').map((l) => l.trim()).filter((l) => l && !/^[WIE]\d{4} /.test(l)).slice(-3).join(' ').slice(0, 200);
  agyChecked = { ok, at: Date.now(), model, ms: Date.now() - t0, ...(!ok && said ? { said } : {}) };
  console.log(`agy: test reply ${ok ? 'ok' : `failed (exit ${r.code})`} on ${model ?? 'its default model'} in ${agyChecked.ms} ms`);
  return agyChecked;
}
async function agyTest(): Promise<Flow> {
  const signed = await agySignedIn(true);
  if (signed !== true) return { ...(await agyPoll()), error: signed === null ? `Kriya can’t check Antigravity the way the assistant runs it${agyLast?.why ? ` (${agyLast.why})` : ''}.` : 'Antigravity is not signed in for Kriya: sign in first.' };
  await agyTestReply();
  return agyPoll();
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
  const note = ok ? undefined : agyNote();
  return {
    ...flow,
    ...(note ? { note } : {}),
    ...(agyNoBrowser && flow.status === 'waiting-code' && flow.url ? { openHere: true } : {}),
    ...(!ok && agyKeychainOnly && agyImportable() && agyLast?.signedIn === false ? { importable: true, importWhere: agyImportWhere() } : {}),
    ...(ok && agyChecked ? { checked: agyChecked } : {}),
  };
}

/**
 * NAT-AGY-MAC1 · On macOS the sign-in runs inside the engine sandbox, exactly as the sessions and the probe run agy
 * (agyProbe: the probe HOME linking the real ~/.gemini, AGY_AUTH_ENV, the Seatbelt profile with no Keychain): agy can't
 * reach securityd, so its composite storage writes its own file (~/.gemini/antigravity-cli/…), the one the sessions
 * read, whatever env a build honours. Elsewhere the file-store env is enough (Linux: no Seatbelt; Windows: NAT-WIN5).
 */
export const agyLoginSandboxed = (platform: NodeJS.Platform = osStore.platform) => platform === 'darwin';
/** The tmux line of a sandboxed sign-in: the probe launch (its env and cwd) as a shell command. */
export const buildAgyGuardedStartCmd = (l: { file: string; args: string[]; env: Record<string, string>; cwd?: string }, pathEnv = loginPath()) =>
  `export PATH=${q(pathEnv)}; ${l.cwd ? `cd ${q(l.cwd)} && ` : ''}env ${Object.entries(l.env).map(([k, v]) => q(`${k}=${v}`)).join(' ')} ${[l.file, ...l.args].map(q).join(' ')}; echo; echo "[sign-in finished: exit $?]"; sleep 600`;

/** NAT-WIN5: the sign-in going on is `agy login --no-browser` (agy prints the link; the page opens it). */
let agyNoBrowser = false;
async function agyStart(): Promise<Flow> {
  lastAgyUrl = null;
  agyCodeSent = false;
  agyPicked = false;
  fs.mkdirSync(paths.master, { recursive: true });
  const bin = resolveEngineBin('agy');
  const args = agyLoginArgs((await run(bin, ['--help'], { timeoutMs: 15_000, env: AGY_ENV() })).out);
  agyNoBrowser = args.length > 0;
  const sandboxed = agyLoginSandboxed() ? probeLaunch(bin, args) : null;
  if (sandboxed?.refused) console.log(`agy sign-in: the engine sandbox is not usable (${sandboxed.refused}): signing in with agy’s file-store setting only`);
  if (sandboxed && !sandboxed.refused) {
    console.log('agy sign-in: inside the engine sandbox (no Keychain), so Antigravity keeps it in its own file');
    if (claudeLogin.useDirectSpawn()) agyProc.start(sandboxed.file, sandboxed.args, { ...sessionEnv(), ...sandboxed.env }, sandboxed.cwd ?? paths.master);
    else {
      agyProc.kill();
      await newSession(AGY_SESSION, buildAgyGuardedStartCmd(sandboxed), 400);
    }
  } else if (claudeLogin.useDirectSpawn()) {
    agyProc.start(bin, args, { ...sessionEnv(), ...AGY_ENV() }, paths.master);
  } else {
    agyProc.kill();
    // Wide, so the link wraps as little as possible.
    await newSession(AGY_SESSION, buildAgyStartCmd(bin, loginPath(), args), 400);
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

/** Does this agy have `agy logout` (1.5.28 yes; the pinned 1.5.16 no: its sign-out was the TUI's /logout)? */
async function agyHasLogout(bin: string): Promise<boolean> {
  const r = await run(bin, ['--help'], { timeoutMs: 15_000, env: AGY_ENV() });
  return /^\s+logout\s/m.test(r.out);
}

/** agy's saved sign-in files in a home (its file store, AGY_AUTH_ENV): never another file of its folder. */
export function agyTokenFiles(realHome = config.agyHome): string[] {
  const dir = agyAuthDir(realHome);
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => (d.isFile() || d.isSymbolicLink()) && isAgyTokenFile(d.name)).map((d) => path.join(dir, d.name));
  } catch {
    return [];
  }
}

/** The ways agy can be signed in that no sign-out of its own removes: the env Kriya passes it (names only). */
export function agyEnvAuth(env: Record<string, string | undefined> = { ...process.env, ...readSecretsSafe() }): string[] {
  return ['AGY_ADC_AUTH', 'GOOGLE_APPLICATION_CREDENTIALS', 'AGY_LLM_GATEWAY_API_KEY', 'AGY_LLM_GATEWAY_URL', 'GOOGLE_API_KEY', 'GEMINI_API_KEY'].filter((k) => !!env[k]);
}
function readSecretsSafe(): Record<string, string> {
  try {
    return readSecretsFile();
  } catch {
    return {};
  }
}

/**
 * NAT-AGY3 · Sign out of Antigravity, from Kriya alone (never "run /logout in agy"): a sign-in going on is stopped;
 * `agy logout` (when this build has it) clears agy's file store (AGY_AUTH_ENV) and then its default store (the OS
 * keyring, e.g. a macOS Keychain sign-in made in a terminal); a build without it has the file store removed (it is
 * where Kriya's sign-in lives). Then agy is asked again the way the sessions run it. A sign-in left over is not an
 * error page: the answer says so and offers Force sign out (`force`), which removes agy's saved sign-in files
 * whatever agy's own logout did.
 * NAT-AGY5 (C1) · agy 1.5.26 for Windows has no `agy logout` and keeps a terminal's sign-in in Windows Credential
 * Manager: removing the file signed Kriya out but left that entry, and the file-store probe said "signed out", so
 * Force was never offered. Now a sign-in left in the OS store (agy outside Kriya still answers) is said and offers
 * Force sign out, which (confirmed first in the page) removes agy's own entry there and nothing else (agyOsStoreCmds).
 */
export async function agyLogout(force = false): Promise<Flow> {
  lastAgyUrl = null;
  agyChecked = null;
  agyCodeSent = false;
  agyPicked = false;
  agyProc.kill();
  if (!claudeLogin.useDirectSpawn()) await tmux(['kill-session', '-t', `=${AGY_SESSION}`]);
  fs.mkdirSync(paths.master, { recursive: true });
  const bin = resolveEngineBin('agy');
  const said: string[] = [];
  const hasLogout = await agyHasLogout(bin);
  if (hasLogout) {
    for (const env of [AGY_ENV(), AGY_OUTSIDE_ENV()]) {
      const r = await run(bin, ['logout'], { timeoutMs: 30_000, env });
      const out = r.out.split('\n').filter((l) => l.trim() && !/^[WIE]\d{4} /.test(l)).slice(-1)[0]?.trim();
      if (out) said.push(out.slice(0, 200));
    }
  }
  const left = agyTokenFiles();
  // No `agy logout` (1.5.16, 1.5.26 for Windows): Kriya's own store is agy's file, removed here. Force: removed whatever agy said.
  if (force || !hasLogout) {
    for (const f of left) fs.rmSync(f, { force: true });
    if (left.length) console.log(`agy sign-out: removed ${left.length} saved sign-in file(s) in ${agyAuthDir(config.agyHome)}${force ? ' (force)' : ''}`);
  }
  const envAuth = agyEnvAuth();
  const store = agyOsStoreCmds();
  // Force: agy's own entry in the OS store too, when agy outside Kriya still answers or the store lists it.
  let osLeft = false;
  if (force && !envAuth.length && ((await agyOutsideSignedIn().catch(() => false)) || (await agyOsStoreHas()) === true)) osLeft = !(await agyOsStoreDelete());
  agyUsageCache = null;
  keychainAt = 0;
  const still = await agySignedIn(true);
  const flow = await agyPoll();
  if (still !== true) {
    if (!agyKeychainOnly || envAuth.length) return flow;
    // Signed out for Kriya; agy outside it (a terminal) is still signed in through the OS store.
    return force
      ? { ...flow, note: undefined, error: `Antigravity still has a sign-in in ${store.store}${osLeft ? ` (its entry ${store.item} could not be removed)` : ''}. Remove it there, or run \`agy logout\` in a terminal.` }
      : { ...flow, note: `Signed out of Antigravity in Kriya. Antigravity in a terminal is still signed in: its sign-in is in ${store.store}. Force sign out removes that too (only Antigravity’s own entry, ${store.item}).`, forceable: true, forceStore: store.store };
  }
  const told = [...new Set(said)].join('; ');
  const why = envAuth.length
    ? `Antigravity is still signed in through ${envAuth.join(', ')} (Kriya’s secrets or the environment): remove ${envAuth.length > 1 ? 'them' : 'it'} to sign out.`
    : force
      ? `Antigravity is still signed in after its saved sign-in was removed${told ? ` (it said: ${told})` : ''}. Check ${agyAuthDir(config.agyHome)}.`
      : `Antigravity still has a saved sign-in${told ? ` (its sign-out said: ${told})` : ''}. Force sign out removes it from this computer.`;
  return { ...flow, error: why, forceable: !force && !envAuth.length, ...(!force && !envAuth.length ? { forceStore: 'file' } : {}) };
}

// ---------------------------------------------------------------- Claude (claudelogin.ts), in the same shape

// NAT-PLAN1: signed in, but the plan has no Claude Code / no access to the model: the box says so (note).
const fromClaude = (l: claudeLogin.Login): Flow => {
  const plan = claudeProblem();
  return { engine: 'claude', status: l.status, url: l.url, code: null, signedIn: l.signedIn, screen: l.screen, ...(plan ? { note: plan } : {}) };
};

/**
 * NAT-AGY3: `claude auth logout`; a sign-in left over is an answer with Force sign out, which also removes Claude
 * Code's credentials file (Linux/Windows; on macOS its Keychain item is `claude auth logout`'s to remove).
 */
async function claudeLogout(force = false): Promise<Flow> {
  await claudeLogin.cancel();
  const r = await run(resolveEngineBin('claude'), ['auth', 'logout'], { timeoutMs: 30_000 });
  if (force) fs.rmSync(path.join(claudeLogin.claudeDir(), '.credentials.json'), { force: true });
  claudeLogin.invalidateSignedInCache();
  const flow = fromClaude(await claudeLogin.poll(true));
  if (!claudeLogin.signedIn(true)) return flow;
  const said = r.out.trim().split('\n').slice(-1)[0]?.slice(0, 200);
  return { ...flow, error: force ? `Claude Code is still signed in${process.platform === 'darwin' ? ' (its sign-in in the macOS Keychain: run `claude auth logout` in a terminal)' : ''}${said ? ` (it said: ${said})` : ''}` : `Claude Code still has a saved sign-in${said ? ` (it said: ${said})` : ''}. Force sign out removes it from this computer.`, forceable: !force };
}

// ---------------------------------------------------------------- one door for all three

export const isEngine = (v: unknown): v is EngineId => ENGINES.includes(v as EngineId);

/** Signed in or not, without starting anything (agy: its last answer, asked again when older than a minute). */
export async function signedIn(e: EngineId): Promise<boolean | null> {
  return e === 'local' ? true : e === 'claude' ? claudeLogin.signedIn() : e === 'codex' ? (await codexStatus()).signedIn : agySignedIn();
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

/** start (method: claude 'claudeai' | 'console'), code (claude, agy), key (codex: an API key; claude: a menu key), cancel, logout, force-logout. */
export async function act(e: EngineId, what: string, b: { method?: unknown; code?: unknown; key?: unknown }): Promise<Flow> {
  if (!available(e).ok) throw new EngineError(available(e).why!, 409);
  // Install (Retry, or Update to the pinned version): it goes on in the background; the box polls its progress.
  if (what === 'install') {
    const id = cli.cliFor(e);
    if (config.mode !== 'one' || !id || !cli.enabled()) throw new EngineError(`${LABEL[e]} is not installed by Kriya One here`, 404);
    const s = await cli.check(id, true);
    void cli.install(id, s.state === 'outdated' ? `update from ${s.version}` : s.state === 'installed' ? 'Update to the latest' : 'Retry', { update: true }); // NAT-AGY-VER1
    return poll(e);
  }
  if (e === 'local') throw new EngineError('a local model needs no sign-in');
  if (what === 'start' || what === 'code' || what === 'key') await needCli(e);
  if (e === 'claude') {
    if (what === 'start') return fromClaude(await claudeLogin.start(b.method));
    if (what === 'code') return fromClaude(await claudeLogin.sendCode(b.code));
    if (what === 'key') return fromClaude(await claudeLogin.key(b.key));
    if (what === 'cancel') return fromClaude(await claudeLogin.cancel());
    if (what === 'logout' || what === 'force-logout') return claudeLogout(what === 'force-logout');
  } else if (e === 'codex') {
    if (what === 'start') return codexStart();
    if (what === 'key') return codexKey(b.key);
    if (what === 'cancel') {
      lastCodexUrl = null;
      codexProc.kill();
      if (!claudeLogin.useDirectSpawn()) await tmux(['kill-session', '-t', `=${CODEX_SESSION}`]);
      return codexPoll();
    }
    if (what === 'logout' || what === 'force-logout') return codexLogout(what === 'force-logout');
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
    if (what === 'logout' || what === 'force-logout') return agyLogout(what === 'force-logout');
    if (what === 'import') return agyImport();
    if (what === 'test') return agyTest();
  }
  throw new EngineError(`${LABEL[e]} has no ${what}`, 404);
}
