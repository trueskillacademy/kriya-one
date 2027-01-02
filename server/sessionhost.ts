import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { killTree } from './killtree.ts';
import { addCliToPath } from './kriyatool.ts';
import { winGuardBin } from './nativeguard.ts';
import { onPath, scrubbedEnv, SYSTEM_PATH } from './safeenv.ts';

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
  /**
   * NAT-NOTMUX1: run on a pseudo-terminal (`script`; on Windows kriya-win-guard's pty mode), for an interactive program such as Claude Code: without a terminal
   * it falls into `--print`, waits for stdin and exits. Its screen is then kept by a small terminal model (TermScreen)
   * and keys are sent as a terminal sends them (Enter = CR, bracketed paste).
   */
  tty?: boolean;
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

/** The size of a direct session's pseudo-terminal (as tmux's `new-session -x 200 -y 50`). */
export const PTY_COLS = 200;
export const PTY_ROWS = 50;

/**
 * NAT-NOTMUX1: the screen of a program on a pseudo-terminal, kept as lines of text (what `tmux capture-pane -p` gives):
 * printable text, CR/LF/BS/TAB, the cursor moves (CUU/CUD/CUF/CUB/CHA/CUP) and erases (EL/ED) that an inline renderer
 * (Claude Code's, with CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN) redraws with, and what Windows' pseudo-console writes
 * instead of them (ECH, VPA, ICH/DCH, IL/DL, rows counted from the top of the screen). Colours and modes are dropped.
 */
export class TermScreen {
  lines: string[] = [''];
  row = 0;
  col = 0;
  private pending = '';
  readonly cols: number;
  readonly rows: number;
  private readonly maxLines: number;
  constructor(cols = PTY_COLS, rows = PTY_ROWS, maxLines = MAX_RING_LINES) {
    this.cols = cols;
    this.rows = rows;
    this.maxLines = maxLines;
  }

  /** First line of the visible screen (CUP is relative to it): it only moves down, as lines scroll off. */
  private first = 0;
  private get top(): number {
    return (this.first = Math.max(this.first, this.lines.length - this.rows));
  }

  private ensureRow(r: number): void {
    while (this.lines.length <= r) this.lines.push('');
  }

  private put(ch: string): void {
    if (this.col >= this.cols) {
      this.row++;
      this.col = 0;
    }
    this.ensureRow(this.row);
    const chars = Array.from(this.lines[this.row]!);
    while (chars.length < this.col) chars.push(' ');
    chars[this.col] = ch;
    this.lines[this.row] = chars.join('');
    this.col++;
  }

  private csi(params: string, final: string): void {
    if (params.startsWith('?') || params.startsWith('>') || params.startsWith('=')) return; // private modes
    const nums = params.split(';').map((x) => Number.parseInt(x, 10));
    const n = (i = 0, d = 1) => (Number.isFinite(nums[i]) && nums[i]! > 0 ? nums[i]! : d);
    const line = () => Array.from(this.lines[this.row] ?? '');
    switch (final) {
      case 'A': this.row = Math.max(this.top, this.row - n()); break;
      case 'B': this.row += n(); this.ensureRow(this.row); break;
      case 'C': this.col = Math.min(this.cols - 1, this.col + n()); break;
      case 'D': this.col = Math.max(0, this.col - n()); break;
      case 'E': this.row += n(); this.col = 0; this.ensureRow(this.row); break;
      case 'F': this.row = Math.max(this.top, this.row - n()); this.col = 0; break;
      case 'G': this.col = Math.min(this.cols - 1, n() - 1); break;
      case 'H': case 'f': {
        const top = this.top;
        this.row = top + Math.min(this.rows, n(0)) - 1;
        this.col = Math.min(this.cols - 1, n(1) - 1);
        this.ensureRow(this.row);
        break;
      }
      case 'K': {
        this.ensureRow(this.row);
        const mode = Number.isFinite(nums[0]) ? nums[0] : 0;
        const l = line();
        if (mode === 0) this.lines[this.row] = l.slice(0, this.col).join('');
        else if (mode === 1) this.lines[this.row] = ' '.repeat(Math.min(this.col + 1, l.length)) + l.slice(this.col + 1).join('');
        else this.lines[this.row] = '';
        break;
      }
      case 'd': this.row = this.top + Math.min(this.rows, n()) - 1; this.ensureRow(this.row); break;
      case 'X': case 'P': case '@': {
        this.ensureRow(this.row);
        const l = line();
        while (l.length < this.col) l.push(' ');
        const k = Math.min(n(), this.cols - this.col);
        if (final === 'X') l.splice(this.col, k, ...Array(Math.min(k, Math.max(0, l.length - this.col))).fill(' '));
        else if (final === 'P') l.splice(this.col, k);
        else l.splice(this.col, 0, ...Array(k).fill(' '));
        this.lines[this.row] = l.slice(0, this.cols).join('');
        break;
      }
      case 'L': case 'M': {
        // Lines move within the screen: what goes past its last row is gone, and nothing scrolls.
        const end = this.top + this.rows;
        this.ensureRow(this.row);
        const k = Math.min(n(), end - this.row);
        if (final === 'M') this.lines.splice(this.row, k);
        else {
          this.lines.splice(this.row, 0, ...Array(k).fill(''));
          if (this.lines.length > end) this.lines.length = end;
        }
        this.ensureRow(this.row);
        break;
      }
      case 'J': {
        this.ensureRow(this.row);
        const mode = Number.isFinite(nums[0]) ? nums[0] : 0;
        if (mode === 0) {
          this.lines[this.row] = line().slice(0, this.col).join('');
          this.lines.length = this.row + 1;
        } else if (mode === 2 || mode === 3) {
          // Clear the screen: what was on it stays above, as scrollback (tmux's clear keeps history too).
          this.lines.push(...Array(this.rows).fill(''));
          this.row = this.top;
          if (mode === 3) {
            this.lines = Array(this.rows).fill('');
            this.first = 0;
            this.row = 0;
          }
        }
        break;
      }
      default: break; // SGR (m) and the rest: no change to the text
    }
  }

  write(chunk: string): void {
    const s = this.pending + chunk;
    this.pending = '';
    let i = 0;
    while (i < s.length) {
      const c = s[i]!;
      if (c === '\x1b') {
        if (i + 1 >= s.length) {
          this.pending = s.slice(i);
          break;
        }
        const k = s[i + 1]!;
        if (k === '[') {
          const m = /^\x1b\[([0-9;?>=]*)[ -/]*([@-~])/.exec(s.slice(i, i + 64));
          if (!m) {
            if (s.length - i < 64 && /^\x1b\[[0-9;?>= -/]*$/.test(s.slice(i))) this.pending = s.slice(i);
            if (this.pending) break;
            i += 2;
            continue;
          }
          this.csi(m[1]!, m[2]!);
          i += m[0].length;
        } else if (k === ']' || k === 'P' || k === '_' || k === '^') {
          // OSC / DCS / APC / PM: up to BEL or ST.
          const rest = s.slice(i + 2);
          const end = rest.search(/\x07|\x1b\\/);
          if (end < 0) {
            this.pending = s.slice(i);
            break;
          }
          i += 2 + end + (rest[end] === '\x07' ? 1 : 2);
        } else {
          i += k === '(' || k === ')' || k === '#' ? 3 : 2; // charset selection and two-byte escapes
        }
        continue;
      }
      if (c === '\r') this.col = 0;
      else if (c === '\n') {
        this.row++;
        this.ensureRow(this.row);
      } else if (c === '\b') this.col = Math.max(0, this.col - 1);
      else if (c === '\t') this.col = Math.min(this.cols - 1, (Math.floor(this.col / 8) + 1) * 8);
      else if (c >= ' ' && c !== '\x7f') {
        // A whole code point (a surrogate pair is one character on the screen).
        const cp = s.codePointAt(i)!;
        const ch = String.fromCodePoint(cp);
        this.put(ch);
        i += ch.length;
        continue;
      }
      i++;
    }
    if (this.lines.length > this.maxLines) {
      const drop = this.lines.length - this.maxLines;
      this.lines.splice(0, drop);
      this.row = Math.max(0, this.row - drop);
      this.first = Math.max(0, this.first - drop);
    }
  }

  /** The last `n` lines, trailing blanks trimmed (as capture-pane -J). */
  text(n: number): string {
    const all = this.lines.map((l) => l.replace(/\s+$/, ''));
    while (all.length > 1 && all[all.length - 1] === '') all.pop();
    return all.slice(-Math.max(1, n)).join('\n');
  }
}

const shArg = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * macOS: the shell that feeds BSD script(1) its stdin, run as `/bin/sh -c MAC_PTY_RELAY sh <script argv…>` as the leader
 * of its own process group $$ (startDirect spawns it detached; anywhere else its signals reach no group at all). BSD script calls tcgetattr on its stdin and quits
 * on a socket ("tcgetattr/ioctl: Operation not supported on socket"); a Node 'pipe' is a socketpair and a macOS FIFO is
 * socket-backed too, so cat copies Kriya's keys into a real pipe(). Nothing is left behind:
 * - the program exits: script ends, the relay stops cat and exits with script's status (no cat waiting for a key);
 * - Kriya stops the session: it signals the whole group (sh, cat, script; the program gets SIGHUP from its terminal);
 * - Kriya goes away without that (its end of stdin closes): cat ends cleanly, and the group is stopped. BSD script
 *   would only pass ^D on, which Claude Code in raw mode ignores.
 */
export const MAC_PTY_RELAY = '{ /bin/cat && kill -TERM -$$; } | { "$@"; rc=$?; /usr/bin/pkill -g $$ -x cat 2>/dev/null; exit $rc; }';

const WIN_PTY_TOOL = 'kriya-win-guard';
/** Where the program that gives a terminal is: `script` in the system's folders, on Windows Kriya's own helper. */
const findPtyTool = (bin: string, dirs?: string) => (bin === WIN_PTY_TOOL ? winGuardBin() || null : onPath(bin, dirs));

/**
 * NAT-NOTMUX1: argv that runs `argv` on a new pseudo-terminal of PTY_COLS x PTY_ROWS with the system's `script`
 * (util-linux on Linux, BSD on macOS: both always there), stdin/stdout passed through. null: no `script` here.
 * Its stdin is Node's pipe: util-linux script takes it as is; on macOS it goes through MAC_PTY_RELAY.
 * Windows has no `script`: there it is `kriya-win-guard.exe pty` (host/cmd/kriya-win-guard/pty_windows.go, ConPTY).
 */
export function ptyCommand(
  argv: string[],
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform,
  find: (bin: string, dirs?: string) => string | null = findPtyTool,
): { file: string; args: string[]; env: Record<string, string> } | null {
  if (platform === 'win32') {
    const helper = find(WIN_PTY_TOOL);
    return helper ? { file: helper, args: ['pty', '--cols', String(PTY_COLS), '--rows', String(PTY_ROWS), '--', ...argv], env } : null;
  }
  const script = find('script', SYSTEM_PATH);
  if (!script) return null;
  // The program's own SHELL back (util-linux script runs its -c command with $SHELL, so it gets /bin/sh here).
  const shell = env.SHELL ? `SHELL=${shArg(env.SHELL)} ` : '';
  const inner = `stty cols ${PTY_COLS} rows ${PTY_ROWS} 2>/dev/null; ${shell}exec ${argv.map(shArg).join(' ')}`;
  if (platform === 'darwin') return { file: '/bin/sh', args: ['-c', MAC_PTY_RELAY, 'sh', script, '-q', '/dev/null', '/bin/sh', '-c', inner], env };
  return { file: script, args: ['-q', '-e', '-c', inner, '/dev/null'], env: { ...env, SHELL: '/bin/sh' } };
}

/** The same on Windows, where the terminal comes from a program of ours. */
const NO_PTY_WINDOWS =
  "Claude Code can't start: a part of Kriya One is missing (kriya-win-guard.exe, which gives it its terminal). Security software may have removed it. Reinstall Kriya One, then open it again.";
export const noPtyMessage = (platform: NodeJS.Platform = process.platform) => (platform === 'win32' ? NO_PTY_WINDOWS : NO_PTY_MESSAGE);

/** What a direct Claude session says when it can't have a terminal (shown in the chat with "session not ready"). */
export const NO_PTY_MESSAGE =
  "Claude Code can't start: it needs a terminal, and this computer has neither tmux nor the `script` program. Reinstall Kriya One (the app bundles tmux) or install tmux, then restart Kriya.";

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
  /** On a pseudo-terminal: its screen (capturePane reads it) instead of the line ring. */
  screen?: TermScreen;
}

const stdinOf = (s: DirectEntry): Writable | null => s.proc.stdin ?? null;

function appendOutput(entry: DirectEntry, chunk: string): void {
  if (entry.screen) {
    entry.screen.write(chunk);
    return;
  }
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
  if (entry.screen) return entry.screen.text(lines);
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

  /** Finds `script` (Windows: kriya-win-guard.exe) for a pseudo-terminal (tests replace it). */
  private readonly findBin: (bin: string, dirs?: string) => string | null;

  /** The OS whose `script` runs the pseudo-terminal (tests simulate macOS's on Linux). */
  private readonly platform: NodeJS.Platform;

  constructor(opts: { maxLines?: number; findBin?: (bin: string, dirs?: string) => string | null; platform?: NodeJS.Platform } = {}) {
    this.maxLines = Math.max(100, opts.maxLines ?? MAX_RING_LINES);
    this.findBin = opts.findBin ?? findPtyTool;
    this.platform = opts.platform ?? process.platform;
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
    const input = s ? stdinOf(s) : null;
    if (!s || s.exited || !input || input.destroyed) return;
    if (s.screen) {
      // As tmux paste-buffer -p: one bracketed paste (newlines don't submit early), then Enter (CR) on its own.
      await new Promise<void>((resolve) => input.write(`\x1b[200~${text}\x1b[201~`, () => resolve()));
      await new Promise((r) => setTimeout(r, 500));
      if (!s.exited && !input.destroyed) await new Promise<void>((resolve) => input.write('\r', () => resolve()));
      return;
    }
    await new Promise<void>((resolve) => {
      input.write(`${text}\n`, () => resolve());
    });
  }

  async sendKeys(name: string, ...keys: string[]): Promise<void> {
    const s = this.sessions.get(name);
    if (!s || s.exited) return;
    for (const k of keys) {
      if (s.screen) {
        // A terminal: the line discipline turns ^C into SIGINT itself; Enter is CR.
        const mapped = k === 'Enter' ? '\r' : KEY_MAP[k] ?? k;
        const input = stdinOf(s);
        if (input && !input.destroyed) input.write(mapped);
        continue;
      }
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
    const input = s ? stdinOf(s) : null;
    if (!s || s.exited || !input || input.destroyed) return;
    await new Promise<void>((resolve) => {
      input.write(text, () => resolve());
    });
  }

  async killSession(name: string): Promise<void> {
    const s = this.sessions.get(name);
    if (!s) return;
    if (!s.exited) {
      try {
        stdinOf(s)?.end();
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

    const baseEnv: Record<string, string> = { ...scrubbedEnv(), ...spec.env };
    addCliToPath(baseEnv);
    if (!baseEnv.KRIYA_NATIVE_NODE) baseEnv.KRIYA_NATIVE_NODE = process.execPath;
    const isWin = process.platform === 'win32';
    const wrapped = spec.wrap ? spec.wrap([spec.file, ...spec.args]) : null;
    let spawnFile = wrapped ? wrapped[0]! : spec.file;
    let spawnArgs = wrapped ? wrapped.slice(1) : spec.args;
    let spawnEnv: Record<string, string> = baseEnv;

    // (On a terminal the helper runs a .cmd through cmd.exe itself.)
    if (isWin && !wrapped && !spec.tty && /\.(cmd|bat)$/i.test(spec.file)) {
      spawnFile = process.env.ComSpec || 'cmd.exe';
      spawnArgs = ['/d', '/s', '/c', `${quoteWinCmdArg(spec.file)} ${spec.args.map(quoteWinCmdArg).join(' ')}`.trim()];
    } else if (!isWin) {
      const c = { file: spawnFile, args: spawnArgs, env: baseEnv };
      spawnFile = c.file;
      spawnArgs = c.args;
      spawnEnv = c.env;
    }
    // NAT-NOTMUX1: an interactive program gets a pseudo-terminal, or doesn't start (saying why), never a bare pipe.
    if (spec.tty) {
      const pty = ptyCommand([spawnFile, ...spawnArgs], { TERM: 'xterm-256color', ...spawnEnv }, this.platform, this.findBin);
      if (!pty) return this.failStart(name, spec, noPtyMessage(this.platform));
      spawnFile = pty.file;
      spawnArgs = pty.args;
      spawnEnv = pty.env;
    }

    const outStream = spec.stdoutFile ? fs.createWriteStream(spec.stdoutFile, { flags: 'a' }) : null;
    const errStream = spec.stderrFile ? fs.createWriteStream(spec.stderrFile, { flags: 'a' }) : null;

    const proc: ChildProcess = spawn(spawnFile, spawnArgs, {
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
      ...(spec.tty ? { screen: new TermScreen(PTY_COLS, PTY_ROWS, this.maxLines) } : {}),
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

  /** A session that could not start: its pane says why, it has exited (127) and its exitFile says so. */
  private failStart(name: string, spec: DirectLaunchSpec, message: string): void {
    const entry: DirectEntry = {
      name,
      proc: { stdin: null, pid: 0 } as unknown as ChildProcess,
      pid: 0,
      command: path.basename(spec.file),
      exited: true,
      exitCode: 127,
      lines: [message],
      partial: '',
      maxLines: this.maxLines,
      closed: Promise.resolve(),
    };
    this.sessions.set(name, entry);
    if (spec.stderrFile) {
      try {
        fs.appendFileSync(spec.stderrFile, `${message}\n`, 'utf8');
      } catch {}
    }
    if (spec.exitFile) {
      try {
        writeAtomicText(spec.exitFile, '127\n');
      } catch {}
    }
    console.error(`kriya: ${name}: ${message}`);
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

/** This app's folder (server/..): KRIYA_APP_ROOT when set (native installs), else the checkout. */
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** NAT-NOTMUX1: where the Mac and Linux apps bundle tmux (scripts/build-tmux.sh), relative to the app folder. */
export const BUNDLED_TMUX_DIR = path.join('vendor', 'tmux');

export interface TmuxResolution {
  /** The tmux program. */
  bin: string;
  /** 'bundled': the app's own (vendor/tmux); 'system': one on the PATH. */
  source: 'bundled' | 'system';
  /** The bundled terminfo folder (TERMINFO_DIRS), for the bundled tmux. */
  terminfo?: string;
}

const runs = new Map<string, boolean>();
/** An executable file that runs here (`tmux -V`, asked once per path): a bundled build too new for this glibc doesn't. */
const isExecutable = (f: string) => {
  try {
    fs.accessSync(f, fs.constants.X_OK);
    if (!fs.statSync(f).isFile()) return false;
  } catch {
    return false;
  }
  if (!runs.has(f)) {
    const r = spawnSync(f, ['-V'], { timeout: 5000, encoding: 'utf8', env: { PATH: SYSTEM_PATH } });
    const ok = r.status === 0 && /^tmux /.test(r.stdout || '');
    if (!ok) console.error(`kriya: the bundled tmux ${f} does not run here (${(r.stderr || r.error?.message || `exit ${r.status}`).trim().slice(0, 200)}); using a system tmux or none`);
    runs.set(f, ok);
  }
  return runs.get(f)!;
};

/**
 * NAT-NOTMUX1: the tmux Kriya runs: the app's bundled one first (a fresh Mac has none, many Linux desktops neither),
 * then one on the PATH; null when there is none (or on Windows): sessions then run on the DirectSessionHost.
 */
export function resolveTmux(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  appRoot = env.KRIYA_APP_ROOT || APP_DIR,
  exec: (f: string) => boolean = isExecutable,
  find: (bin: string, dirs?: string) => string | null = onPath,
): TmuxResolution | null {
  if (platform === 'win32') return null;
  const dir = path.join(appRoot, BUNDLED_TMUX_DIR);
  const bundled = path.join(dir, 'bin', 'tmux');
  if (exec(bundled)) return { bin: bundled, source: 'bundled', terminfo: path.join(dir, 'share', 'terminfo') };
  const sys = find('tmux', env.PATH || SYSTEM_PATH);
  // A PATH that leads back to the bundled one (the service PATH has it first) is still the bundled one.
  return sys ? { bin: sys, source: 'system' } : null;
}

/**
 * At server start: put the bundled tmux first on this process's PATH (so every `tmux` Kriya and its sessions run is
 * it) and its terminfo first in TERMINFO_DIRS (the trailing empty entry keeps the system's own folders after it).
 * Returns what resolveTmux found, for the start-up log.
 */
export function activateBundledTmux(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): TmuxResolution | null {
  const r = resolveTmux(env, platform);
  if (r?.source !== 'bundled') return r;
  const binDir = path.dirname(r.bin);
  const parts = (env.PATH || SYSTEM_PATH).split(':').filter((p) => p && p !== binDir);
  env.PATH = [binDir, ...parts].join(':');
  const rest = (env.TERMINFO_DIRS ?? '').split(':').filter((p) => p && p !== r.terminfo);
  env.TERMINFO_DIRS = [r.terminfo!, ...rest, ''].join(':');
  return r;
}

/** The start-up log line: the session host actually used (a forced KRIYA_SESSION_HOST=direct too), and which tmux. */
export function sessionHostLine(kind: SessionHostKind, tmux: TmuxResolution | null): string {
  return kind === 'tmux' && tmux
    ? `kriya-native: session host tmux (${tmux.source}: ${tmux.bin})`
    : 'kriya-native: session host direct (KRIYA_SESSION_HOST=direct or no tmux: Claude Code runs on a pseudo-terminal)';
}

/** Decide whether to use 'tmux' (bundled, else on PATH; POSIX) or 'direct' (Windows or no tmux at all). */
export function resolveSessionHostKind(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  hasTmux: () => boolean = () => !!resolveTmux(env, platform),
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
