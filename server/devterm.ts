// Kriya One's developer terminal (0.4.17 DEVTERM, docs/kriya-one/developer-terminal.md): ⋯ → Terminal, a real shell
// in the Kriya One container WITHOUT the command jail, for power users who open it themselves. (⋯ → Agent console is
// the read-only mirror of the assistant's own session: web/app/terminal.js.)
// - Who: the owner, in their own panel, only. The WebSocket (GET /api/devterm/ws) needs the panel's cookie, a panel
//   token (panelauth.ts: only a page the browser navigated to has one) and the panel's own Origin (a canvas page or
//   tool app is another origin: canvasorigin.ts), on the panel's port; a canvas page's token (/_c/…) never reaches
//   it, and a request that carries any bearer, ?token= or upa.token.* subprotocol (the assistant's, a worker's, a
//   tool's or a device's token) is refused before anything else. Kriya One only.
// - Settings → Code & files → Developer terminal: on by default (the owner is the only person who can sign in to a
//   Kriya One). It is NOT an assistant setting (onesettingsreg.ts): the assistant can neither read nor change it.
//   The first open shows a one-screen warning; "Open terminal" there records it (POST {acknowledged: true}, the panel
//   itself only). Both live in .one/devterm.json, the server's own folder (the agent user can't write it).
// - What runs: bin/kriya-devterm-pty (a pseudo-terminal in Python, no native module) running bash with
//   bin/kriya-devterm.bashrc, as the same OS user as the sessions, with the same
//   scrubbed environment as the sessions: no server secret. Not root: apt installs go through `sudo upa-install apt`
//   (the only root command that user has), which keeps them across updates. Why: see the doc.
// - Audit (guard-audit.jsonl, kind "terminal"): "developer terminal opened" / "closed" (with the reason), and
//   refusals (at most a few a minute). Idle: nothing typed or printed for UPA_DEVTERM_IDLE_MIN minutes (30) closes it.
// - The wire: the browser sends text frames {"i": keystrokes} and {"r": [cols, rows]}; the server sends the
//   terminal's output as binary frames, and {"closed": reason} / {"exit": code} as text before it closes.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import * as canvasOrigin from './canvasorigin.ts';
import { config, paths, REPO } from './config.ts';
import { audit } from './guard.ts';
import { killTree } from './killtree.ts';
import * as panelAuth from './panelauth.ts';
import { onPath, scrubbedEnv } from './safeenv.ts';
import { codeServerDir } from './vscode.ts';
import { atomicWrite } from './store.ts';
import { acceptUpgrade, refuseUpgrade, WsError, type WsSocket } from './ws.ts';

export const WS_PATH = '/api/devterm/ws';
const RELAY = path.join(REPO, 'bin', 'kriya-devterm-pty');
const RCFILE = path.join(REPO, 'bin', 'kriya-devterm.bashrc');
const MAX_OPEN = 4;
const MAX_INPUT = 512 * 1024; // a paste (bin/kriya-devterm-pty takes frames up to 1 MB)
const idleMin = () => {
  const n = Number(process.env.UPA_DEVTERM_IDLE_MIN);
  return Number.isFinite(n) && n > 0 ? n : 30;
};

export const WARNING = 'This shell is not limited: anything you run can change or break this Kriya One; your vault and sign-ins are still yours to protect.';

export class DevTermError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------- the setting

type Settings = { enabled: boolean; acknowledgedAt: string | null };
let settings: Settings | null = null;
const file = () => path.join(paths.home, '.one', 'devterm.json');

export function getSettings(): Settings {
  if (!settings) {
    try {
      const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
      settings = { enabled: j?.enabled !== false, acknowledgedAt: typeof j?.acknowledgedAt === 'string' ? j.acknowledgedAt : null };
    } catch {
      settings = { enabled: true, acknowledgedAt: null };
    }
  }
  return settings;
}

export function setSettings(p: { enabled?: unknown; acknowledged?: unknown }): Settings {
  if (p.enabled !== undefined && typeof p.enabled !== 'boolean') throw new DevTermError('enabled is true or false');
  if (p.acknowledged !== undefined && typeof p.acknowledged !== 'boolean') throw new DevTermError('acknowledged is true or false');
  const s = { ...getSettings() };
  if (typeof p.enabled === 'boolean') s.enabled = p.enabled;
  if (p.acknowledged === true) s.acknowledgedAt = new Date().toISOString();
  if (p.acknowledged === false) s.acknowledgedAt = null; // "show the warning again"
  settings = s;
  atomicWrite(file(), JSON.stringify(s, null, 2) + '\n', 0o600);
  if (!s.enabled) for (const t of open) t.end('turned off in Settings');
  return s;
}

/** Is this viewer the owner (the one person who signs in to a Kriya One)? Never a colleague, never a share. */
const isOwner = (who: { role: string } | null | undefined) => who?.role === 'owner' || who?.role === 'password';
const isOne = () => config.mode === 'one';

/** What the panel's ⋯ menu and the Settings card need. */
export function view(who: { role: string } | null, entered = false) {
  const s = getSettings();
  const available = isOne() && !entered && isOwner(who) && s.enabled;
  // NAT-TERM1: built-in lightweight ANSI terminal display is always available (no code-server dependency),
  // while xterm.js is used automatically when installed.
  return { available, enabled: s.enabled, acknowledged: !!s.acknowledgedAt, display: true, xterm: !!xtermFile('/vendor/xterm/xterm.mjs'), idleMinutes: idleMin(), open: open.size, warning: WARNING };
}

// ---------------------------------------------------------------- the screen: xterm.js

/**
 * /vendor/xterm/xterm.mjs and xterm.css: the xterm.js that VS Code's own terminal uses (code-server ships it, MIT), so
 * Kriya bundles no second copy. KRIYA_XTERM_DIR points at another @xterm/xterm folder (a dev checkout, the tests).
 */
export function xtermFile(p: string): string | null {
  const name = { '/vendor/xterm/xterm.mjs': path.join('lib', 'xterm.mjs'), '/vendor/xterm/xterm.css': path.join('css', 'xterm.css') }[p];
  if (!name) return null;
  const dirs = [process.env.KRIYA_XTERM_DIR, path.join(codeServerDir(), 'lib', 'vscode', 'node_modules', '@xterm', 'xterm')].filter((d): d is string => !!d);
  for (const d of dirs) if (fs.existsSync(path.join(d, name))) return path.join(d, name);
  return null;
}

// ---------------------------------------------------------------- REST: GET/POST /api/devterm

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;

/** The panel's calls (http.ts, after sign-in). True when it answered. */
export async function panelRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, ctx: { who: { role: string }; entered: boolean; json: Json; readJson: (r: http.IncomingMessage) => Promise<any> }): Promise<boolean> {
  if (p !== '/api/devterm') return false;
  const { json } = ctx;
  if (!isOne()) return (json(res, 404, { error: 'not found' }), true);
  if (ctx.entered || !isOwner(ctx.who)) return (json(res, 403, { error: 'the developer terminal is the owner’s, in the panel itself' }), true);
  if (req.method === 'GET') return (json(res, 200, view(ctx.who)), true);
  if (req.method !== 'POST') return (json(res, 405, { error: 'GET or POST' }), true);
  if (!panelAuth.fromPanel(req)) return (json(res, 403, { error: panelAuth.SETTINGS_REFUSED }), true);
  try {
    const b = await ctx.readJson(req);
    setSettings(b ?? {});
    return (json(res, 200, view(ctx.who)), true);
  } catch (e) {
    if (e instanceof DevTermError) return (json(res, e.status, { error: e.message }), true);
    throw e;
  }
}

// ---------------------------------------------------------------- who may open the WebSocket

/** Does the request carry any token other than the cookie (a session's, a tool's, a device's)? */
function carriesToken(req: http.IncomingMessage, url: URL): boolean {
  if (req.headers.authorization) return true;
  if (url.searchParams.has('token')) return true;
  return String(req.headers['sec-websocket-protocol'] ?? '').split(',').some((s) => s.trim().startsWith('upa.token.'));
}

/** The panel's own origin: the browser's Origin names the host (and port) this request was sent to. */
export function sameOrigin(req: http.IncomingMessage): boolean {
  const o = String(req.headers.origin ?? '');
  const host = String(req.headers.host ?? '');
  if (!o || o === 'null' || !host) return false;
  try {
    const u = new URL(o);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

type Verdict = { ok: true } | { ok: false; status: number; error: string };
/** Every check, in order; `viewer` is http.ts's cookie check. Exported for the red team's tests. */
export function admit(req: http.IncomingMessage, url: URL, viewer: (r: http.IncomingMessage) => { role: string } | null): Verdict {
  const no = (status: number, error: string): Verdict => ({ ok: false, status, error });
  if (!isOne()) return no(404, 'no WebSocket here');
  if (carriesToken(req, url)) return no(401, 'the developer terminal opens only from the owner’s own panel: no session, tool or device token opens it');
  const who = viewer(req);
  if (!who) return no(401, 'sign in');
  if (!isOwner(who)) return no(403, 'the developer terminal is the owner’s');
  if (!sameOrigin(req) || !canvasOrigin.cookieAllowed(req)) return no(403, 'only the panel itself opens the developer terminal');
  if (!panelAuth.fromPanel(req, url)) return no(403, 'only the panel itself opens the developer terminal (reload the panel)');
  const s = getSettings();
  if (!s.enabled) return no(403, 'The developer terminal is turned off in Settings → Code & files → Developer terminal.');
  if (!s.acknowledgedAt) return no(409, 'Read the warning first: open ⋯ → Terminal in the panel.');
  if (open.size >= MAX_OPEN) return no(429, `${MAX_OPEN} terminals are open already: close one first`);
  return { ok: true };
}

let refusals: number[] = [];
function auditRefusal(req: http.IncomingMessage, v: { status: number; error: string }) {
  const now = Date.now();
  refusals = refusals.filter((t) => now - t < 60_000);
  if (refusals.length >= 10) return; // a flood isn't written out line by line
  refusals.push(now);
  audit({ kind: 'terminal', result: 'refused', action: 'developer terminal refused', session: 'panel', target: String(req.headers.origin ?? '') || null, reason: `${v.status}: ${v.error}`, untrusted: [] });
}

// ---------------------------------------------------------------- the terminal

const open = new Set<Terminal>();

/**
 * The shell's PATH: system folders first, then the tools in the user's home (on macOS, Homebrew too).
 * On Windows, keep the user's system PATH intact.
 */
const shellPath = (home: string) => {
  if (process.platform === 'win32') return process.env.PATH || process.env.Path || '';
  const base = [
    ...(process.platform === 'darwin' ? ['/opt/homebrew/bin', '/opt/homebrew/sbin'] : []),
    '/usr/local/sbin',
    '/usr/local/bin',
    '/usr/sbin',
    '/usr/bin',
    '/sbin',
    '/bin',
    `${home}/.packages/bin`,
    `${home}/.local/bin`,
    `${home}/.npm-global/bin`,
  ];
  return base.join(':');
};

function resolveShellLaunch(home: string, env: Record<string, string>): { file: string; args: string[]; framed: boolean } {
  if (process.platform === 'win32') {
    const ps = onPath('powershell.exe') || 'powershell.exe';
    return { file: ps, args: ['-NoLogo', '-NoProfile'], framed: false };
  }
  const hasBash = fs.existsSync('/bin/bash');
  const shellBin = hasBash ? '/bin/bash' : process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/sh';
  const shellArgs = hasBash && fs.existsSync(RCFILE) ? ['--rcfile', RCFILE, '-i'] : ['-i'];
  const py3 = onPath('python3', env.PATH) || (fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : null);
  if (py3 && fs.existsSync(RELAY)) {
    return { file: py3, args: ['-I', RELAY, '--', shellBin, ...shellArgs], framed: true };
  }
  return { file: shellBin, args: shellArgs, framed: false };
}

class Terminal {
  private ws: WsSocket;
  private child: ChildProcess;
  private framed: boolean;
  private last = Date.now();
  private timer: NodeJS.Timeout;
  private ended = false;

  constructor(ws: WsSocket, cols: number, rows: number) {
    this.ws = ws;
    const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
    const env: Record<string, string> = {
      ...scrubbedEnv(),
      HOME: home,
      ...(process.platform === 'win32' ? { USERPROFILE: home } : { SHELL: fs.existsSync('/bin/bash') ? '/bin/bash' : process.env.SHELL || '/bin/sh' }),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      LANG: process.env.LANG || 'C.UTF-8',
      PATH: shellPath(home),
      KRIYA_DEVTERM: '1',
      KRIYA_DEVTERM_IDLE_MIN: String(idleMin()),
      KRIYA_DEVTERM_SIZE: `${cols} ${rows}`,
    };
    const s = resolveShellLaunch(home, env);
    this.framed = s.framed;
    this.child = spawn(s.file, s.args, {
      env,
      cwd: fs.existsSync(home) ? home : process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    this.child.stdout!.on('data', (d: Buffer) => {
      this.last = Date.now();
      this.ws.send(d);
      // A browser that can't keep up (a runaway `yes`): the shell waits instead of the server's memory growing.
      if (this.ws.buffered > 4 * 1024 * 1024 && !this.child.stdout!.isPaused()) {
        this.child.stdout!.pause();
        const resume = setInterval(() => {
          if (this.ended || this.ws.buffered < 512 * 1024) (clearInterval(resume), this.child.stdout!.resume());
        }, 50);
      }
    });
    this.child.stderr!.on('data', (d: Buffer) => this.ws.send(d));
    this.child.stdin!.on('error', () => {});
    this.child.on('error', (e) => this.end(`could not start the shell: ${e.message}`));
    this.child.on('exit', (code) => {
      if (!this.ended) this.ws.send({ exit: code });
      this.end('the shell ended');
    });
    ws.on('text', (t) => this.input(t));
    ws.on('close', () => this.end('closed'));
    const idleMs = idleMin() * 60_000;
    this.timer = setInterval(() => {
      if (Date.now() - this.last >= idleMs) {
        this.ws.send({ closed: 'idle', minutes: idleMin() });
        this.end(`idle for ${idleMin()} minutes`, true);
      }
    }, Math.max(500, Math.min(30_000, idleMs / 4)));
    this.timer.unref();
    open.add(this);
  }

  private frame(kind: 'd' | 'r', data: Buffer) {
    const head = Buffer.alloc(5);
    head.write(kind, 0, 'latin1');
    head.writeUInt32BE(data.length, 1);
    this.child.stdin!.write(Buffer.concat([head, data]));
  }

  private input(text: string) {
    if (this.ended || text.length > MAX_INPUT) return;
    let m: any;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof m?.i === 'string' && m.i) {
      this.last = Date.now();
      if (this.framed) {
        this.frame('d', Buffer.from(m.i, 'utf8'));
      } else {
        const chunk = process.platform === 'win32' ? m.i.replace(/\r(?!\n)/g, '\r\n') : m.i.replace(/\r/g, '\n');
        this.child.stdin!.write(chunk, 'utf8');
      }
    } else if (this.framed && Array.isArray(m?.r) && m.r.length === 2 && m.r.every((n: unknown) => Number.isInteger(n) && (n as number) > 0 && (n as number) <= 1000)) {
      this.frame('r', Buffer.from(`${m.r[0]} ${m.r[1]}`));
    }
  }

  end(reason: string, told = false) {
    if (this.ended) return;
    this.ended = true;
    open.delete(this);
    clearInterval(this.timer);
    if (!told && reason !== 'closed' && reason !== 'the shell ended') this.ws.send({ closed: reason });
    // stdin closed: the relay hangs the shell up (SIGHUP to its session), then exits; a stuck one is killed.
    this.child.stdin!.end();
    const kill = setTimeout(() => {
      killTree(this.child.pid, 'SIGKILL');
    }, 3000);
    kill.unref();
    this.child.once('exit', () => clearTimeout(kill));
    this.ws.close(1000, reason.slice(0, 100));
    audit({ kind: 'terminal', result: 'allowed', action: 'developer terminal closed', session: 'owner', reason, untrusted: [] });
  }
}

/** http.ts attachUpgrades (the panel's port only): true when the request was the developer terminal's. */
export function upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, viewer: (r: http.IncomingMessage) => { role: string } | null): boolean {
  const url = new URL(req.url ?? '/', 'http://local');
  if (url.pathname !== WS_PATH) return false;
  const v = admit(req, url, viewer);
  if (!v.ok) {
    if (v.status !== 404) auditRefusal(req, v);
    refuseUpgrade(socket, v.status, v.error);
    return true;
  }
  const n = (k: string, d: number, max: number) => {
    const x = Number(url.searchParams.get(k));
    return Number.isInteger(x) && x > 0 && x <= max ? x : d;
  };
  let ws: WsSocket;
  try {
    ws = acceptUpgrade(req, socket, head, { maxMessage: MAX_INPUT });
  } catch (e) {
    refuseUpgrade(socket, e instanceof WsError ? e.status : 400, (e as Error).message);
    return true;
  }
  audit({ kind: 'terminal', result: 'allowed', action: 'developer terminal opened', session: 'owner', target: String(req.headers.origin ?? ''), untrusted: [] });
  new Terminal(ws, n('cols', 80, 1000), n('rows', 24, 500));
  return true;
}

/** Tests: forget the cached setting (a test rewrites the file). */
export const _reset = () => void (settings = null);
