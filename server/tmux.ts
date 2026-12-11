import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.ts';
import { jailWanted } from './jail.ts';
import { asSessionUser, inheritable, scrubbedEnv } from './safeenv.ts';
import { getSessionHost, registerTmuxHostFactory, type DirectLaunchSpec, type PaneInfo, type SessionHost } from './sessionhost.ts';

// All agent sessions live on one tmux server with its own socket: `tmux -L upa attach -t upa-master`.
// Every tmux client runs with a scrubbed environment (safeenv.ts), so a tmux server this module starts has no platform
// secret in its global environment, and sessions get only that allow-list plus what newSession passes explicitly.
// X1: On Windows or clean macOS/Linux without tmux, session operations transparently delegate to DirectSessionHost
// via server/sessionhost.ts (zero tmux/bash dependency).

const execFileP = promisify(execFile);

export async function tmux(args: string[], timeoutMs = 10_000): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    // SEC1: tmux runs a pane's command with SHELL: plain bash, never the jail's (agent's login shell in the image),
    // so the engines themselves are not jailed; their own commands are (session env SHELL, jail.ts).
    const c = asSessionUser('tmux', ['-L', config.tmuxSocket, ...args], { ...scrubbedEnv(), ...(jailWanted() ? { SHELL: '/bin/bash' } : {}) });
    const r = await execFileP(c.file, c.args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: c.env });
    return { code: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (e: any) {
    return { code: typeof e.code === 'number' ? e.code : 1, stdout: e.stdout ?? '', stderr: e.stderr ?? String(e.message) };
  }
}

async function tmuxHasSession(name: string) {
  return (await tmux(['has-session', '-t', `=${name}`])).code === 0;
}

async function tmuxCapturePane(name: string, lines = 300, ansi = false): Promise<string> {
  const r = await tmux(['capture-pane', '-p', '-J', ...(ansi ? ['-e'] : []), '-t', `=${name}:`, '-S', `-${lines}`]);
  return r.code === 0 ? r.stdout : '';
}

/** Pane pid and the command in the foreground of the session's pane. */
async function tmuxPaneInfo(name: string): Promise<PaneInfo | null> {
  const r = await tmux(['display-message', '-p', '-t', `=${name}:`, '#{pane_pid} #{pane_current_command}']);
  if (r.code !== 0) return null;
  const [pid, ...cmd] = r.stdout.trim().split(' ');
  return { pid: Number(pid), command: cmd.join(' ') };
}

/** Paste text as one bracketed paste (so newlines don't submit early), then press Enter. */
async function tmuxPasteAndSubmit(name: string, text: string) {
  const buf = `upa-${name}`;
  await tmux(['set-buffer', '-b', buf, '--', text]);
  await tmux(['paste-buffer', '-p', '-d', '-b', buf, '-t', `=${name}:`]);
  await new Promise((r) => setTimeout(r, 500));
  await tmux(['send-keys', '-t', `=${name}:`, 'Enter']);
}

async function tmuxSendKeys(name: string, ...keys: string[]) {
  await tmux(['send-keys', '-t', `=${name}:`, ...keys]);
}

/** Type literal text (no key-name interpretation). */
async function tmuxSendText(name: string, text: string) {
  await tmux(['send-keys', '-l', '-t', `=${name}:`, text]);
}

async function tmuxKillSession(name: string) {
  await tmux(['kill-session', '-t', `=${name}`]);
}

async function serverRunning() {
  return (await tmux(['list-sessions'])).code === 0;
}

/**
 * Start the tmux server in its own systemd user scope, holding a keep-alive session, so agent
 * sessions outlive this server and its service cgroup (e.g. a service manager restart). Real sessions are then
 * created in that server as usual, which keeps their command lines (and tokens) out of the scope's unit name.
 */
async function ensureServer() {
  if (await serverRunning()) return;
  try {
    await execFileP('systemd-run', ['--user', '--scope', '--quiet', '--collect', `--unit=upa-tmux-${Date.now()}`, 'tmux', '-L', config.tmuxSocket, 'new-session', '-d', '-s', 'upa-keepalive', 'tail -f /dev/null'], {
      timeout: 10_000,
      env: { ...scrubbedEnv(), XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 1000}` },
    });
  } catch {
    /* no systemd user session: the first new-session starts the server directly */
  }
}

/**
 * A tmux server started before (by an older server, or by hand from a full shell) may still carry other variables in
 * its global environment, which every new session would inherit: drop everything that isn't on the allow-list.
 */
export async function scrubServerEnv() {
  const r = await tmux(['show-environment', '-g']);
  if (r.code !== 0) return;
  for (const line of r.stdout.split('\n')) {
    const name = line.startsWith('-') ? '' : line.split('=')[0];
    if (name && !inheritable(name)) await tmux(['set-environment', '-g', '-u', name]);
  }
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Start a session running `cmd`. Its `env` (user secrets, its token) goes in `envFile` (0640: the server writes it,
 * the session user in its group reads it), which the session's shell reads and removes before `cmd`: never on tmux's
 * command line (`-e K=V`), which `ps` shows to every process in the container.
 */
async function tmuxNewSession(name: string, cwd: string, env: Record<string, string>, cmd: string, envFile: string) {
  // In run/ (group agent may delete in it), not beside it: a Claude session's folder is sticky (SEC1: session.ts
  // writeClaudeConf), where the session's shell couldn't remove the server's file once it has read it.
  const run = path.join(path.dirname(envFile), 'run');
  fs.mkdirSync(run, { recursive: true });
  try {
    fs.chmodSync(run, 0o770);
  } catch {
    /* not ours (an older folder): it is group-writable already */
  }
  envFile = path.join(run, path.basename(envFile));
  const tmp = `${envFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, Object.entries(env).map(([k, v]) => `export ${k}=${shQuote(v)}\n`).join(''), { mode: 0o640 });
  fs.chmodSync(tmp, 0o640);
  fs.renameSync(tmp, envFile);
  const f = shQuote(envFile);
  await ensureServer();
  await scrubServerEnv();
  const r = await tmux(['new-session', '-d', '-s', name, '-x', '200', '-y', '50', '-c', cwd, 'bash', '-lc', `. ${f}; rm -f ${f}; ${cmd}`]);
  if (r.code !== 0) throw new Error(`could not start tmux session ${name}: ${r.stderr.trim()}`);
  // Keep plenty of scrollback for the Terminal view.
  await tmux(['set-option', '-t', `=${name}`, 'history-limit', '20000']);
}

export const tmuxSessionHost: SessionHost = {
  kind: 'tmux',
  hasSession: tmuxHasSession,
  capturePane: tmuxCapturePane,
  paneInfo: tmuxPaneInfo,
  pasteAndSubmit: tmuxPasteAndSubmit,
  sendKeys: tmuxSendKeys,
  sendText: tmuxSendText,
  killSession: tmuxKillSession,
  newSession: tmuxNewSession,
  async startDirect(name: string, spec: DirectLaunchSpec) {
    const argv = [spec.file, ...spec.args].map(shQuote).join(' ');
    const redir = [
      spec.stdinFile ? `< ${shQuote(spec.stdinFile)}` : '',
      spec.stdoutFile ? `> ${shQuote(spec.stdoutFile)}` : '',
      spec.stderrFile ? `2> ${shQuote(spec.stderrFile)}` : '',
    ].filter(Boolean).join(' ');
    const cmd = spec.exitFile
      ? `${argv} ${redir}; rc=$?; echo "$rc" > ${shQuote(`${spec.exitFile}.tmp`)} && mv -f ${shQuote(`${spec.exitFile}.tmp`)} ${shQuote(spec.exitFile)}`
      : `${argv} ${redir}`.trim();
    const envFile = path.join(path.dirname(spec.exitFile || spec.cwd), 'env');
    await tmuxNewSession(name, spec.cwd, spec.env, cmd, envFile);
  },
};

registerTmuxHostFactory(() => tmuxSessionHost);

export const hasSession = (name: string) => getSessionHost().hasSession(name);
export const capturePane = (name: string, lines = 300, ansi = false) => getSessionHost().capturePane(name, lines, ansi);
export const paneInfo = (name: string) => getSessionHost().paneInfo(name);
export const pasteAndSubmit = (name: string, text: string) => getSessionHost().pasteAndSubmit(name, text);
export const sendKeys = (name: string, ...keys: string[]) => getSessionHost().sendKeys(name, ...keys);
export const sendText = (name: string, text: string) => getSessionHost().sendText(name, text);
export const killSession = (name: string) => getSessionHost().killSession(name);
export const newSession = (name: string, cwd: string, env: Record<string, string>, cmd: string, envFile: string) =>
  getSessionHost().newSession(name, cwd, env, cmd, envFile);
