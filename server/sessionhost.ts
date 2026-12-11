import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { killTree } from './killtree.ts';
import { asSessionUser, onPath, scrubbedEnv } from './safeenv.ts';

// Cross-OS SessionHost abstraction (X1): supports both tmux (when available on POSIX) and a pure-Node
// DirectSessionHost (cross-platform child_process.spawn with line-buffered output ring, graceful stdin/interrupt,
// exit tracking, windowsHide: true, and zero tmux/bash requirement) for Windows and clean macOS/Linux.

export type SessionHostKind = 'tmux' | 'direct';

export interface PaneInfo {
  pid: number;
  command: string;
}

export interface DirectLaunchSpec {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdinFile?: string;
  stdoutFile?: string;
  stderrFile?: string;
  exitFile?: string;
  /** Optional missing-binary exit code written to exitFile + turn.err on ENOENT (headless turns). */
  missingExitCode?: number;
  missingMessage?: string;
  /** Runs after child closes and before exitFile is written; can transform the exit code. */
  onExit?: (code: number) => number | void | Promise<number | void>;
  /** Called for each complete stdout line in headless mode (e.g. Qwen linger guard). */
  onStdoutLine?: (line: string, proc: ChildProcess) => void;
  /**
   * W2 (S2/S3): wrap the engine argv in the native guard (engineguard.ts wrapArgv). A wrapped engine that is not
   * installed exits 127 from the guard wrapper, mapped back to missingExitCode / missingMessage.
   */
  wrap?: (argv: string[]) => string[];
}

/** Exit code of bin/kriya-native-shell.mjs when the wrapped engine binary is not installed. */
export const GUARD_EXIT_NOT_FOUND = 127;

export interface SessionHost {
  readonly kind: SessionHostKind;
  hasSession(name: string): Promise<boolean>;
  capturePane(name: string, lines?: number, ansi?: boolean): Promise<string>;
  paneInfo(name: string): Promise<PaneInfo | null>;
  pasteAndSubmit(name: string, text: string): Promise<void>;
  sendKeys(name: string, ...keys: string[]): Promise<void>;
  sendText(name: string, text: string): Promise<void>;
  killSession(name: string): Promise<void>;
  newSession(name: string, cwd: string, env: Record<string, string>, cmd: string, envFile: string): Promise<void>;
  startDirect(name: string, spec: DirectLaunchSpec): Promise<void>;
}

// Strip ANSI escape sequences when callers request plain text from capturePane.
const ANSI_RE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const stripAnsi = (s: string) => s.replace(ANSI_RE, '');

const KEY_MAP: Record<string, string> = {
  Enter: '\n',
  Escape: '\x1b',
  Down: '\x1b[B',
  Up: '\x1b[A',
  Left: '\x1b[D',
  Right: '\x1b[C',
  Tab: '\t',
  BSpace: '\x7f',
  'C-c': '\x03',
  'C-d': '\x04',
  'C-u': '\x15',
  'C-l': '\x0c',
  Space: ' ',
};

const MAX_RING_LINES = 20_000;

/** Quote a Windows cmd.exe command string safely for .cmd/.bat npm shims without invoking bash. */
export function quoteWinCmdArg(arg: string): string {
  if (!arg) return '""';
  if (!/[\s"&|<>^()%!]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '""')}"`;
}

function writeAtomicText(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

interface DirectEntry {
  name: string;
  proc: ChildProcess;
  pid: number;
  command: string;
  exited: boolean;
  exitCode: number | null;
  lines: string[];
  partial: string;
  maxLines: number;
  closed: Promise<void>;
}

function appendOutput(entry: DirectEntry, chunk: string): void {
  const normalized = chunk.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const combined = entry.partial + normalized;
  const parts = combined.split('\n');
  entry.partial = parts.pop() ?? '';
  for (const line of parts) {
    entry.lines.push(line);
  }
  if (entry.lines.length > entry.maxLines) {
    entry.lines.splice(0, entry.lines.length - entry.maxLines);
  }
}

function readRing(entry: DirectEntry, lines: number, ansi: boolean): string {
  const all = entry.partial ? [...entry.lines, entry.partial] : entry.lines;
  const slice = all.slice(-Math.max(1, lines)).join('\n');
  return ansi ? slice : stripAnsi(slice);
}

/**
 * Pure-Node cross-platform SessionHost using child_process.spawn.
 * Works on Windows, macOS, and Linux with zero tmux or bash dependency.
 */
export class DirectSessionHost implements SessionHost {
  readonly kind = 'direct' as const;
  private readonly sessions = new Map<string, DirectEntry>();
  private readonly maxLines: number;

  constructor(opts: { maxLines?: number } = {}) {
    this.maxLines = Math.max(100, opts.maxLines ?? MAX_RING_LINES);
  }

  async hasSession(name: string): Promise<boolean> {
    const s = this.sessions.get(name);
    return !!s && !s.exited;
  }

  async capturePane(name: string, lines = 300, ansi = false): Promise<string> {
    const s = this.sessions.get(name);
    if (!s) return '';
    return readRing(s, lines, ansi);
  }

  async paneInfo(name: string): Promise<PaneInfo | null> {
    const s = this.sessions.get(name);
    if (!s || s.exited || !s.pid) return null;
    return { pid: s.pid, command: s.command };
  }

  async pasteAndSubmit(name: string, text: string): Promise<void> {
    const s = this.sessions.get(name);
    if (!s || s.exited || !s.proc.stdin || s.proc.stdin.destroyed) return;
    await new Promise<void>((resolve) => {
      s.proc.stdin!.write(`${text}\n`, () => resolve());
    });
  }

  async sendKeys(name: string, ...keys: string[]): Promise<void> {
    const s = this.sessions.get(name);
    if (!s || s.exited) return;
    for (const k of keys) {
      if (k === 'C-c' && process.platform !== 'win32' && s.pid) {
        try {
          process.kill(-s.pid, 'SIGINT');
        } catch {
          try {
            s.proc.kill('SIGINT');
          } catch {}
        }
      }
      const mapped = KEY_MAP[k] ?? k;
      if (s.proc.stdin && !s.proc.stdin.destroyed) {
        s.proc.stdin.write(mapped);
      }
    }
  }

  async sendText(name: string, text: string): Promise<void> {
    const s = this.sessions.get(name);
    if (!s || s.exited || !s.proc.stdin || s.proc.stdin.destroyed) return;
    await new Promise<void>((resolve) => {
      s.proc.stdin!.write(text, () => resolve());
    });
  }

  async killSession(name: string): Promise<void> {
    const s = this.sessions.get(name);
    if (!s) return;
    if (!s.exited) {
      try {
        s.proc.stdin?.end();
      } catch {}
      killTree(s.pid, 'SIGTERM');
      await Promise.race([s.closed, new Promise((r) => setTimeout(r, 1500))]);
      if (!s.exited) {
        killTree(s.pid, 'SIGKILL');
        await Promise.race([s.closed, new Promise((r) => setTimeout(r, 500))]);
      }
    }
    this.sessions.delete(name);
  }

  /** Structured cross-OS process launch with zero tmux and zero bash. */
  async startDirect(name: string, spec: DirectLaunchSpec): Promise<void> {
    if (this.sessions.has(name)) await this.killSession(name);
    fs.mkdirSync(spec.cwd, { recursive: true });

    const baseEnv = { ...scrubbedEnv(), ...spec.env };
    const isWin = process.platform === 'win32';
    const wrapped = spec.wrap ? spec.wrap([spec.file, ...spec.args]) : null;
    let spawnFile = wrapped ? wrapped[0]! : spec.file;
    let spawnArgs = wrapped ? wrapped.slice(1) : spec.args;
    let spawnEnv: Record<string, string> = baseEnv;

    if (isWin && !wrapped && /\.(cmd|bat)$/i.test(spec.file)) {
      spawnFile = process.env.ComSpec || 'cmd.exe';
      spawnArgs = ['/d', '/s', '/c', `${quoteWinCmdArg(spec.file)} ${spec.args.map(quoteWinCmdArg).join(' ')}`.trim()];
    } else if (!isWin) {
      const c = asSessionUser(spawnFile, spawnArgs, baseEnv);
      spawnFile = c.file;
      spawnArgs = c.args;
      spawnEnv = c.env;
    }

    const outStream = spec.stdoutFile ? fs.createWriteStream(spec.stdoutFile, { flags: 'a' }) : null;
    const errStream = spec.stderrFile ? fs.createWriteStream(spec.stderrFile, { flags: 'a' }) : null;

    const proc = spawn(spawnFile, spawnArgs, {
      cwd: spec.cwd,
      env: spawnEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: !isWin,
      windowsHide: true,
    });

    let resolveClosed!: () => void;
    const closed = new Promise<void>((r) => (resolveClosed = r));

    const entry: DirectEntry = {
      name,
      proc,
      pid: proc.pid ?? 0,
      command: path.basename(spec.file).replace(/\.(exe|cmd|bat)$/i, ''),
      exited: false,
      exitCode: null,
      lines: [],
      partial: '',
      maxLines: this.maxLines,
      closed,
    };
    this.sessions.set(name, entry);

    let lineBuf = '';
    proc.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      appendOutput(entry, text);
      outStream?.write(chunk);
      if (spec.onStdoutLine) {
        lineBuf += text;
        const parts = lineBuf.split('\n');
        lineBuf = parts.pop() ?? '';
        for (const l of parts) spec.onStdoutLine(l, proc);
      }
    });

    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      appendOutput(entry, text);
      errStream?.write(chunk);
    });

    if (spec.stdinFile) {
      try {
        const data = fs.readFileSync(spec.stdinFile);
        proc.stdin?.end(data);
      } catch {
        proc.stdin?.end();
      }
    }

    let spawnError: NodeJS.ErrnoException | null = null;
    proc.on('error', (err: NodeJS.ErrnoException) => {
      spawnError = err;
      const msg = err.code === 'ENOENT' && spec.missingMessage
        ? spec.missingMessage
        : `failed to start ${spec.file}: ${err.message}`;
      appendOutput(entry, `${msg}\n`);
      if (errStream && !errStream.destroyed) errStream.write(`${msg}\n`);
      else if (spec.stderrFile) {
        try {
          fs.appendFileSync(spec.stderrFile, `${msg}\n`, 'utf8');
        } catch {}
      }
    });

    const finalize = async (rawCode: number | null) => {
      if (entry.exited) return;
      entry.exited = true;
      let rc = rawCode ?? (spawnError?.code === 'ENOENT' && spec.missingExitCode !== undefined ? spec.missingExitCode : 1);
      if (spawnError?.code === 'ENOENT' && spec.missingExitCode !== undefined) {
        rc = spec.missingExitCode;
      }
      if (wrapped && rc === GUARD_EXIT_NOT_FOUND && spec.missingExitCode !== undefined) {
        rc = spec.missingExitCode;
        if (spec.missingMessage && spec.stderrFile) {
          try {
            fs.appendFileSync(spec.stderrFile, `${spec.missingMessage}\n`, 'utf8');
          } catch {}
        }
      }
      entry.exitCode = rc;

      await Promise.all([
        outStream ? new Promise<void>((r) => outStream.end(r)) : Promise.resolve(),
        errStream ? new Promise<void>((r) => errStream.end(r)) : Promise.resolve(),
      ]);

      if (spec.onExit) {
        try {
          const override = await spec.onExit(rc);
          if (typeof override === 'number') rc = override;
        } catch {
          /* best effort */
        }
      }
      if (spec.exitFile) {
        try {
          writeAtomicText(spec.exitFile, `${rc}\n`);
        } catch {
          /* best effort */
        }
      }
      resolveClosed();
    };

    proc.once('close', (code) => void finalize(code));
    proc.once('error', () => {
      // On ENOENT, 'close' may or may not fire after 'error' depending on Node/OS; ensure finalize runs.
      setImmediate(() => void finalize(null));
    });
  }

  /** Legacy string-command fallback (POSIX shell only; structured callers should use startDirect). */
  async newSession(name: string, cwd: string, env: Record<string, string>, cmd: string, _envFile: string): Promise<void> {
    if (process.platform === 'win32') {
      throw new Error(`DirectSessionHost.newSession("${name}") requires startDirect() on Windows (no bash available)`);
    }
    const shell = fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
    await this.startDirect(name, { file: shell, args: ['-c', cmd], cwd, env });
  }

  /** Clean up all direct sessions (e.g. on server shutdown or test teardown). */
  async killAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((n) => this.killSession(n)));
  }
}

/** Decide whether to use 'tmux' (POSIX with tmux on PATH) or 'direct' (Windows or zero-tmux POSIX). */
export function resolveSessionHostKind(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  hasTmux: () => boolean = () => !!onPath('tmux'),
): SessionHostKind {
  const forced = (env.KRIYA_SESSION_HOST || '').trim().toLowerCase();
  if (forced === 'direct') return 'direct';
  if (forced === 'tmux') return 'tmux';
  if (platform === 'win32') return 'direct';
  return hasTmux() ? 'tmux' : 'direct';
}

let customHost: SessionHost | null = null;
let directSingleton: DirectSessionHost | null = null;
let tmuxFactory: (() => SessionHost) | null = null;

/** Register the tmux SessionHost factory (called by server/tmux.ts on module load to avoid circular imports). */
export function registerTmuxHostFactory(factory: () => SessionHost): void {
  tmuxFactory = factory;
}

/** Override the active SessionHost (primarily for tests). Pass null to restore auto-detection. */
export function setSessionHost(host: SessionHost | null): void {
  customHost = host;
}

/** Active SessionHost: tmux when available on POSIX, otherwise pure-Node DirectSessionHost. */
export function getSessionHost(): SessionHost {
  if (customHost) return customHost;
  const kind = resolveSessionHostKind();
  if (kind === 'tmux' && tmuxFactory) return tmuxFactory();
  directSingleton ??= new DirectSessionHost();
  return directSingleton;
}

/** Active DirectSessionHost singleton (used on shutdown to reap direct child sessions). */
export function getDirectSessionHost(): DirectSessionHost | null {
  return directSingleton;
}
