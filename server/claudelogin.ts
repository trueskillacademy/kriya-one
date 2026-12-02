import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, paths } from './config.ts';
import { asSessionUser, scrubbedEnv } from './safeenv.ts';

// "Sign in to Claude" from inside the agent (Kriya One, server/one.ts): the agent-side twin of the launchpad's
// launchpad/server/claudelogin.ts, without `docker exec`. Claude Code's own `claude auth login` (the flow /login runs)
// in a tmux session of its own socket, as the session user (`agent`, whose home keeps the login). Claude Code prints a
// sign-in URL; the user opens it, signs in at claude.ai and gets a code, which goes back to Claude Code's prompt
// through `tmux load-buffer -` (stdin: never an argv, a log or a file of ours). Claude Code keeps the credential in
// its own store; this module only checks that the file exists and never reads it.
//
// Login = { status, url, signedIn, screen }: status is 'signed-in' | 'idle' (no flow) | 'starting' (no URL yet) |
// 'waiting-code' (URL shown, waiting for the code) | 'finished' (the CLI ended without a login: see screen).

export type Status = 'signed-in' | 'idle' | 'starting' | 'waiting-code' | 'finished';
export type Login = { status: Status; url: string | null; signedIn: boolean; screen: string };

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
const socket = () => `kriya-signin-${config.tmuxSocket}`;

/** Claude Code's config folder for the session user (CLAUDE_CONFIG_DIR, else ~/.claude of the agent's home). */
export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME || os.homedir(), '.claude');

export function signedIn(): boolean {
  try {
    return fs.statSync(path.join(claudeDir(), '.credentials.json')).size > 0;
  } catch {
    return false;
  }
}

function tmux(args: string[], stdin?: string): Promise<{ code: number; out: string }> {
  const env = { ...scrubbedEnv(), HOME: process.env.HOME || os.homedir(), BROWSER: '/bin/false', ...(process.env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR } : {}) };
  const c = asSessionUser('tmux', ['-L', socket(), ...args], env);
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

export async function poll(): Promise<Login> {
  const live = (await tmux(['has-session', '-t', `=${SESSION}`])).code === 0;
  const screen = live ? (await tmux(['capture-pane', '-p', '-J', '-t', `=${SESSION}:`, '-S', '-60'])).out.trimEnd().split('\n').slice(-30).join('\n') : '';
  const url = extractUrl(screen);
  const ok = signedIn();
  const status: Status = ok ? 'signed-in' : !live ? 'idle' : /\[sign-in finished/.test(screen) ? 'finished' : url ? 'waiting-code' : 'starting';
  return { status, url, signedIn: ok, screen };
}

export async function start(method: unknown = 'claudeai'): Promise<Login> {
  fs.mkdirSync(paths.master, { recursive: true });
  await tmux(['kill-session', '-t', `=${SESSION}`]);
  const cmd = `${q(config.claudeBin)} auth login${method === 'console' ? ' --console' : ''}; echo; echo "[sign-in finished: exit $?]"; sleep 600`;
  const r = await tmux(['new-session', '-d', '-s', SESSION, '-x', '200', '-y', '50', 'bash', '-c', cmd]);
  if (r.code !== 0) throw new LoginError(`couldn't start the sign-in: ${r.out.slice(-300)}`, 500);
  for (let i = 0; i < 20; i++) {
    const v = await poll();
    if (v.status !== 'starting') return v;
    await sleep(500);
  }
  return poll();
}

export async function sendCode(raw: unknown): Promise<Login> {
  const c = String(raw ?? '').trim();
  if (!CODE_RE.test(c)) throw new LoginError("that doesn't look like the code claude.ai shows");
  const load = await tmux(['load-buffer', '-b', 'kriya-code', '-'], c);
  if (load.code !== 0) throw new LoginError('the sign-in is not running any more: start it again', 409);
  await tmux(['paste-buffer', '-d', '-b', 'kriya-code', '-t', `=${SESSION}:`]);
  await tmux(['send-keys', '-t', `=${SESSION}:`, 'Enter']);
  for (let i = 0; i < 30 && !signedIn(); i++) await sleep(500);
  const v = await poll();
  if (v.signedIn) await tmux(['kill-session', '-t', `=${SESSION}`]);
  return v.signedIn ? { ...v, screen: '' } : v;
}

export async function key(k: unknown): Promise<Login> {
  if (!KEYS.has(String(k))) throw new LoginError('unknown key');
  await tmux(['send-keys', '-t', `=${SESSION}:`, String(k)]);
  await sleep(400);
  return poll();
}

export async function cancel(): Promise<Login> {
  await tmux(['kill-session', '-t', `=${SESSION}`]);
  return poll();
}
