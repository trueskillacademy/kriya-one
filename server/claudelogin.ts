import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, paths } from './config.ts';
import { killTree } from './killtree.ts';
import * as cli from './engineinstall.ts';
import { onPath, scrubbedEnv } from './safeenv.ts';
import { endForeignServer, FOREIGN_SERVER_RE, socketPath } from './tmuxforeign.ts';

// "Sign in to Claude" from inside the agent (Kriya One, server/one.ts): the agent-side twin of the launchpad's
// launchpad/server/claudelogin.ts, without `docker exec`. Claude Code's own `claude auth login` (the flow /login runs)
// in a tmux session of its own socket (or directly via child_process on Windows / native hosts without tmux), as the
// session user (`agent`, whose home keeps the login). Claude Code prints a sign-in URL; the user opens it, signs in at
// claude.ai and gets a code, which goes back to Claude Code's prompt through `tmux load-buffer -` or child stdin (never
// an argv, a log or a file of ours). Claude Code keeps the credential in its own store; this module only checks that
// the file exists and never reads it.
//
// Login = { status, url, signedIn, screen }: status is 'signed-in' | 'idle' (no flow) | 'starting' (no URL yet) |
// 'waiting-code' (URL shown, waiting for the code) | 'finished' (the CLI ended without a login: see screen).

export type Status = 'signed-in' | 'idle' | 'starting' | 'waiting-code' | 'finished';
export type Login = { status: Status; url: string | null; signedIn: boolean; screen: string };

/**
 * A sign-in that couldn't start, in plain English for the person setting Kriya up (NAT-QA2): never tmux's or the
 * socket's own words ("error connecting to /tmp/tmux-1000/…", "no server running on …"). The raw output goes to the
 * server log (Settings → System → Logs, redacted) for whoever diagnoses it.
 */
export function plainStartError(label: string, raw: string): string {
  const out = String(raw ?? '').trim();
  if (out) console.warn(`kriya-one: ${label} sign-in didn't start: ${out.slice(-300)}`);
  const why = /permission denied|EACCES|operation not permitted|EPERM/i.test(out)
    ? 'this computer refused Kriya a private connection it needs for the sign-in'
    : /no such file|ENOENT|not found/i.test(out)
      ? 'a helper Kriya uses for the sign-in is missing on this computer'
      : /no space|ENOSPC/i.test(out)
        ? 'this computer is out of disk space'
        : 'something on this computer stopped it';
  return `${label} sign-in couldn't start: ${why}. Try again in a moment; if it keeps happening, restart Kriya (Settings → System → Restart Kriya).`;
}

export class LoginError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const SESSION = 'login';
const URL_RE = /https:\/\/\S*\/oauth\/authorize\?\S+/;
const CODE_RE = /^[A-Za-z0-9_\-#.~]{8,1024}$/;
const KEYS = new Set(['Enter', 'Up', 'Down', 'Escape', '1', '2', '3']);
const KEY_BYTES: Record<string, string> = { Enter: '\n', Escape: '\x1b', Up: '\x1b[A', Down: '\x1b[B', '1': '1', '2': '2', '3': '3' };
const socket = () => `kriya-signin-${config.tmuxSocket}`;
const home = () => (process.platform === 'win32' ? process.env.USERPROFILE || process.env.HOME : process.env.HOME) || os.homedir();

/** Claude Code's config folder for the session user (CLAUDE_CONFIG_DIR, else ~/.claude of the agent's home). */
export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(home(), '.claude');

export function signedIn(fresh = false): boolean {
  return cli.hasClaudeCredentials({ fresh });
}

export const invalidateSignedInCache = cli.invalidateClaudeSignInCache;

let lastActiveUrl: string | null = null;
/** Active sign-in URL shown by the current Claude login flow, if any (used by /api/one/open-external allowlist). */
export const activeUrl = (): string | null => lastActiveUrl;

/** Resolved full path to the Claude Code CLI (falls back to config.claudeBin if not yet on PATH). */
export const claudeBin = () => cli.resolveBin('claude') ?? config.claudeBin;

/** Enriched PATH for sign-in shells (includes ~/.local/bin, ~/.npm-global/bin, ~/.claude/local, bundled node/bin). */
export const loginPath = () => cli.searchPath().join(path.delimiter);

/** Quote a Windows cmd.exe /d /s /c command line for .cmd/.bat shims. */
export const quoteWinCmd = (file: string, args: string[]) =>
  `"${file}"${args.map((a) => (/[\s"&|<>^()]/.test(a) ? ` "${a.replace(/"/g, '""')}"` : ` ${a}`)).join('')}`;

/** Strip ANSI CSI/OSC sequences and normalize CR/CRLF for direct child_process sign-in output. */
export const stripAnsi = (raw: string) =>
  raw
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

/**
 * Is the sign-in socket's whole path too long for a unix socket (107 bytes on Linux, 103 on macOS)? tmux then says
 * "File name too long". The sign-in's name is longer than the sessions' (kriya-one-<name>), so with a long TMUX_TMPDIR
 * the assistant runs and only the sign-ins could not start.
 */
export const signinSocketTooLong = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean =>
  Buffer.byteLength(socketPath(socket(), env)) > (platform === 'darwin' ? 103 : 107);

/**
 * Use direct child_process spawn instead of tmux on Windows (no tmux) or on native macOS/Linux hosts where tmux is
 * absent or its sign-in socket can't be made (path too long). Container mode always uses tmux.
 */
export function useDirectSpawn(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  findOnPath: (bin: string, dirs?: string) => string | null = onPath,
): boolean {
  if (platform === 'win32') return true;
  const native = env.KRIYA_RUNTIME !== undefined ? env.KRIYA_RUNTIME === 'native' : config.runtime === 'native';
  if (!native) return false;
  if (signinSocketTooLong(env, platform)) return true;
  const dirs = env === process.env && platform === process.platform ? loginPath() : env.PATH || '';
  return !findOnPath('tmux', dirs);
}

/** Direct child_process sign-in runner (used when tmux is unavailable: Windows or zero-dep native macOS/Linux). */
export class DirectLoginProc {
  private child: ChildProcess | null = null;
  private buf = '';
  private active = false;
  private exited = false;
  private cleanupTimer: NodeJS.Timeout | null = null;

  start(file: string, args: string[], env: Record<string, string>, cwd: string): void {
    this.kill();
    this.buf = '';
    this.active = true;
    this.exited = false;
    const isWin = process.platform === 'win32';
    const p =
      isWin && /\.(cmd|bat)$/i.test(file)
        ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${quoteWinCmd(file, args)}"`], {
            env,
            cwd,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            windowsVerbatimArguments: true,
          })
        : spawn(file, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !isWin });
    this.child = p;
    const take = (d: Buffer) => {
      if (this.child !== p) return;
      this.buf = (this.buf + stripAnsi(String(d))).slice(-65536);
    };
    p.stdout!.on('data', take);
    p.stderr!.on('data', take);
    const finish = (code: number, errMsg?: string) => {
      if (this.child !== p || this.exited) return;
      this.exited = true;
      if (errMsg) this.buf = (this.buf + `\n${errMsg}`).slice(-65536);
      this.buf = (this.buf + `\n[sign-in finished: exit ${code}]\n`).slice(-65536);
      this.cleanupTimer = setTimeout(() => {
        if (this.child === p) this.kill();
      }, 600_000);
      this.cleanupTimer.unref?.();
    };
    p.on('error', (e) => finish(127, e.message));
    p.on('close', (code) => finish(code ?? 1));
  }

  isLive(): boolean {
    return this.active;
  }

  isRunning(): boolean {
    return this.active && !this.exited && !!this.child && this.child.exitCode === null;
  }

  screen(maxLines = 30): string {
    return this.buf.trimEnd().split('\n').slice(-maxLines).join('\n');
  }

  write(data: string): boolean {
    if (!this.isRunning() || !this.child?.stdin?.writable) return false;
    try {
      this.child.stdin.write(data);
      return true;
    } catch {
      return false;
    }
  }

  sendKey(k: string): boolean {
    const seq = KEY_BYTES[k];
    return seq ? this.write(seq) : false;
  }

  kill(): void {
    if (this.cleanupTimer) {
      clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    const p = this.child;
    this.child = null;
    this.active = false;
    this.exited = false;
    this.buf = '';
    if (p) {
      p.stdout?.destroy();
      p.stderr?.destroy();
      p.stdin?.destroy();
      if (p.exitCode === null) {
        if (!killTree(p.pid, 'SIGTERM')) {
          try {
            p.kill('SIGTERM');
          } catch {}
        }
      }
      p.unref?.();
    }
  }
}

const directProc = new DirectLoginProc();

const loginEnv = (): Record<string, string> => ({
  ...scrubbedEnv(),
  PATH: loginPath(),
  HOME: home(),
  BROWSER: process.platform === 'win32' ? 'none' : '/bin/false',
  ...(process.env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR } : {}),
});

/**
 * NAT-TMUXV1: the sign-in socket's server was started by another tmux (the system's, before the bundled one), which the
 * tmux on our PATH can't talk to (`out`: "server exited unexpectedly"): end it (tmuxforeign.ts). True when ended.
 */
export async function endForeignSigninTmux(out: string): Promise<boolean> {
  if (!FOREIGN_SERVER_RE.test(out)) return false;
  const env = loginEnv();
  const ours = onPath('tmux', env.PATH) ?? 'tmux';
  const r = await endForeignServer(socket(), ours, { env });
  console.warn(`kriya-one: tmux server -L ${socket()} was started by another tmux (${r.exe ?? (r.pid ? `pid ${r.pid}` : 'unknown')}), which ${ours} can't talk to: ${r.ended ? `${r.why} (NAT-TMUXV1)` : `could not end it: ${r.why}`}`);
  return r.ended;
}

function tmux(args: string[], stdin?: string): Promise<{ code: number; out: string }> {
  const c = { file: 'tmux', args: ['-L', socket(), ...args], env: loginEnv() };
  return new Promise((resolve) => {
    const p = execFile(c.file, c.args, { env: c.env, timeout: 15_000, cwd: paths.master }, (err, stdout, stderr) =>
      resolve({ code: err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0, out: String(stdout) + String(stderr) }),
    );
    if (stdin !== undefined) p.stdin!.end(stdin);
    else p.stdin?.end();
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Build the shell command for tmux-backed Claude sign-in with resolved binary and exported enriched PATH. */
export function buildStartCommand(method: unknown = 'claudeai', bin = claudeBin(), pathEnv = loginPath()): string {
  return `export PATH=${q(pathEnv)}; ${q(bin)} auth login${method === 'console' ? ' --console' : ''}; echo; echo "[sign-in finished: exit $?]"; sleep 600`;
}

/**
 * The sign-in URL on the screen. Claude Code may wrap it over several lines itself (tmux -J only joins the terminal's
 * own wrapping): the lines after it that are one unbroken run of URL characters are its continuation; the prompt
 * after it has spaces.
 */
export function extractUrl(screen: string): string | null {
  const lines = screen.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(URL_RE);
    if (!m) continue;
    let url = m[0];
    const atEnd = lines[i]!.trimEnd().endsWith(url);
    for (let j = i + 1; atEnd && j < lines.length && /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/.test(lines[j]!.trim()); j++) url += lines[j]!.trim();
    return url;
  }
  return null;
}

export async function poll(fresh = false): Promise<Login> {
  const direct = directProc.isLive() || useDirectSpawn();
  const live = direct ? directProc.isLive() : (await tmux(['has-session', '-t', `=${SESSION}`])).code === 0;
  const screen = !live
    ? ''
    : direct
      ? directProc.screen(30)
      : (await tmux(['capture-pane', '-p', '-J', '-t', `=${SESSION}:`, '-S', '-60'])).out.trimEnd().split('\n').slice(-30).join('\n');
  const url = extractUrl(screen);
  const ok = signedIn(fresh);
  if (ok && direct && live) directProc.kill();
  const status: Status = ok ? 'signed-in' : !live ? 'idle' : /\[sign-in finished/.test(screen) ? 'finished' : url ? 'waiting-code' : 'starting';
  lastActiveUrl = status === 'waiting-code' ? url : null;
  return { status, url, signedIn: ok, screen };
}

export async function start(method: unknown = 'claudeai'): Promise<Login> {
  fs.mkdirSync(paths.master, { recursive: true });
  invalidateSignedInCache();
  lastActiveUrl = null;
  if (cli.enabled() && !cli.resolveBin('claude')) {
    const ensured = await cli.ensure('claude', 'Claude sign-in');
    if (ensured.state !== 'installed' && ensured.state !== 'outdated') {
      throw new LoginError(ensured.error || `Claude Code is not installed (${ensured.state})`, 409);
    }
  }
  const bin = claudeBin();
  if (useDirectSpawn()) {
    directProc.start(bin, ['auth', 'login', ...(method === 'console' ? ['--console'] : [])], loginEnv(), paths.master);
  } else {
    directProc.kill();
    await tmux(['kill-session', '-t', `=${SESSION}`]);
    const cmd = buildStartCommand(method, bin);
    const args = ['new-session', '-d', '-s', SESSION, '-x', '200', '-y', '50', 'bash', '-c', cmd];
    let r = await tmux(args);
    if (r.code !== 0 && (await endForeignSigninTmux(r.out))) r = await tmux(args);
    if (r.code !== 0) throw new LoginError(plainStartError('Claude', r.out), 500);
  }
  for (let i = 0; i < 20; i++) {
    const v = await poll(i === 0);
    if (v.status !== 'starting') return v;
    await sleep(500);
  }
  return poll(true);
}

export async function sendCode(raw: unknown): Promise<Login> {
  const c = String(raw ?? '').trim();
  if (!CODE_RE.test(c)) throw new LoginError("that doesn't look like the code claude.ai shows");
  invalidateSignedInCache();
  if (signedIn(true)) {
    lastActiveUrl = null;
    directProc.kill();
    if (!useDirectSpawn()) await tmux(['kill-session', '-t', `=${SESSION}`]);
    return { status: 'signed-in', url: null, signedIn: true, screen: '' };
  }
  if (directProc.isLive() || useDirectSpawn()) {
    if (!directProc.write(`${c}\n`)) {
      if (signedIn(true)) {
        lastActiveUrl = null;
        directProc.kill();
        return { status: 'signed-in', url: null, signedIn: true, screen: '' };
      }
      throw new LoginError('the sign-in is not running any more: start it again', 409);
    }
    for (let i = 0; i < 30 && !signedIn(true); i++) {
      if (!directProc.isRunning()) {
        // Process already exited (e.g. wrote macOS Keychain and exited 0, or rejected code with exit 1):
        // allow a brief Keychain commit grace window, check once more, then return promptly.
        await sleep(150);
        break;
      }
      await sleep(500);
    }
    invalidateSignedInCache();
    const v = await poll(true);
    if (v.signedIn) directProc.kill();
    return v.signedIn ? { ...v, screen: '' } : v;
  }
  const load = await tmux(['load-buffer', '-b', 'kriya-code', '-'], c);
  if (load.code !== 0) throw new LoginError('the sign-in is not running any more: start it again', 409);
  await tmux(['paste-buffer', '-d', '-b', 'kriya-code', '-t', `=${SESSION}:`]);
  await tmux(['send-keys', '-t', `=${SESSION}:`, 'Enter']);
  for (let i = 0; i < 30 && !signedIn(true); i++) await sleep(500);
  invalidateSignedInCache();
  const v = await poll(true);
  if (v.signedIn) await tmux(['kill-session', '-t', `=${SESSION}`]);
  return v.signedIn ? { ...v, screen: '' } : v;
}

export async function key(k: unknown): Promise<Login> {
  if (!KEYS.has(String(k))) throw new LoginError('unknown key');
  if (directProc.isLive() || useDirectSpawn()) {
    directProc.sendKey(String(k));
  } else {
    await tmux(['send-keys', '-t', `=${SESSION}:`, String(k)]);
  }
  await sleep(400);
  return poll();
}

export async function cancel(): Promise<Login> {
  lastActiveUrl = null;
  invalidateSignedInCache();
  directProc.kill();
  if (!useDirectSpawn()) await tmux(['kill-session', '-t', `=${SESSION}`]);
  return poll(true);
}
