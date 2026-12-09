import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { asSessionUser } from './safeenv.ts';
import { commandSecrets } from './secretpass.ts';

// SEC1 · the command jail (jail/, docker/jail/, SEC1 DESIGN.md). Every command an engine runs inside Kriya One goes
// through `kriya-jail` (Landlock + seccomp, secret env cleared, the network through an allow-list): the engine reaches
// it as its shell (SHELL, CLAUDE_CODE_SHELL; agent's login shell in the image for engines that read passwd), app
// backends through `kriya-jail run`. The engines themselves are not jailed: they sign in and refresh as before.
// This module says which folders a session's commands may write, watches the canary, and reports the jail's state
// (Settings → About badge, one inbox notice when the kernel can't jail).

export const JAIL_DIR = '/opt/upa/jail';
export const jailBin = () => process.env.KRIYA_JAIL_BIN || path.join(JAIL_DIR, 'kriya-jail');
/** The jailed shell the engines get (a link to kriya-jail named bash). */
export const jailShell = () => process.env.KRIYA_JAIL_SHELL || path.join(JAIL_DIR, 'bin', 'bash');

export interface JailStatus {
  /** The jail is meant to run here (Kriya One in its image, not turned off). */
  wanted: boolean;
  /** …and the kernel can do it: commands are jailed. */
  on: boolean;
  abi: number;
  network: boolean;
  reason: string;
  /** Are Kriya's own files protected from the agent user by file permissions (the entrypoint's probe)? */
  files?: FileProtection;
}

export interface FileProtection {
  /** on: the agent user is refused them; off: this Docker's file sharing doesn't enforce permissions; unknown: not probed. */
  state: 'on' | 'off' | 'unknown';
  /** The folders it found open (off). */
  open: string[];
  /** state, .one and the browser profile are on Docker volumes (install.sh, Docker Desktop). */
  volumes: boolean;
}

/**
 * What the entrypoint found (docker/entrypoint step 0b): root writes a 0600 file in each of Kriya's own folders and the
 * agent user tries to read it. Docker Desktop's bind mounts (Mac, Windows) show owners and modes but don't enforce them.
 */
export function fileProtection(env: NodeJS.ProcessEnv = process.env): FileProtection {
  const volumes = env.KRIYA_ONE_VOLUMES === '1';
  if (env.KRIYA_ONE_PERMS === 'enforced') return { state: 'on', open: [], volumes };
  if (env.KRIYA_ONE_PERMS === 'unenforced') return { state: 'off', open: (env.KRIYA_ONE_PERMS_OPEN ?? '').split(',').map((x) => x.trim()).filter(Boolean), volumes };
  return { state: 'unknown', open: [], volumes };
}

let cached: JailStatus | null = null;

/** Kriya One in its container, with the jail in the image, and not turned off with KRIYA_JAIL=off. */
export function jailWanted(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.KRIYA_JAIL === 'off') return false;
  if (env.KRIYA_JAIL === 'on') return true;
  return env.KRIYA_MODE === 'one' && env.KRIYA_ONE_CONTAINER === '1' && fs.existsSync(jailBin());
}

export function jailStatus(refresh = false): JailStatus {
  if (cached && !refresh) return cached;
  const wanted = jailWanted();
  let s: JailStatus = { wanted, on: false, abi: 0, network: false, files: fileProtection(), reason: wanted ? '' : process.env.KRIYA_JAIL === 'off' ? 'turned off (KRIYA_JAIL=off)' : 'not in the Kriya One image' };
  if (wanted) {
    try {
      const j = JSON.parse(execFileSync(jailBin(), ['status'], { encoding: 'utf8', timeout: 5000 }));
      s = { wanted, on: !!j.available && j.policy === 'ok', abi: Number(j.abi) || 0, network: !!j.network, files: s.files, reason: j.policy !== 'ok' ? `policy: ${j.policy}` : (j.reason ?? '') };
    } catch (e) {
      s.reason = `kriya-jail status failed: ${(e as Error).message}`.slice(0, 300);
    }
  }
  cached = s;
  return s;
}

/**
 * The folders a session's commands may write besides tmp, /shared and package caches: a worker its own job folder
 * and the folders the brief added; the master its working folders (never `master/` itself, which holds CLAUDE.md
 * and memory/, nor `state/`, `.one/`, `tool-data/`: the jail hides those whatever is asked).
 */
export function jailRw(spec: { cwd: string; addDirs: string[] }): string[] {
  const out = new Set<string>();
  const cwd = path.resolve(spec.cwd);
  if (cwd === path.resolve(paths.master)) {
    for (const d of [paths.workspaces, paths.canvas, paths.userTools, paths.uploads, paths.public, path.join(paths.master, 'drafts')]) out.add(path.resolve(d));
  } else {
    out.add(cwd);
  }
  for (const d of spec.addDirs) if (path.isAbsolute(d)) out.add(path.resolve(d));
  return [...out];
}

/**
 * What a session's environment gets so its engine runs commands in the jail ({} when the jail is off): its shell,
 * the folders it may write, where the jail logs refused connections, and the env names the user chose to pass on.
 */
export function jailEnv(spec: JailSpec, st: JailStatus = jailStatus()): Record<string, string> {
  // Off: agent's login shell in the image is still the jail's link, which then runs bash as it is.
  if (!st.on) return st.wanted ? {} : fs.existsSync(jailBin()) ? { KRIYA_JAIL: 'off' } : {};
  const sh = jailShell();
  // The env names commands keep: the admin's (KRIYA_JAIL_PASS_ENV on the container), then the secrets the user let
  // commands use (Settings → Secrets → "Commands may use this").
  const pass = [...new Set([...(process.env.KRIYA_JAIL_PASS_ENV ?? '').split(','), ...commandSecrets()].map((n) => n.trim()).filter(Boolean))].join(',');
  return {
    SHELL: sh,
    CLAUDE_CODE_SHELL: sh,
    KRIYA_JAIL_RW: jailRw(spec).join(':'),
    KRIYA_JAIL_LOG: path.join(paths.logs, 'jail.jsonl'),
    // JAIL-NET: the server's list (saved services, extra hosts), read by kriya-jail at every command (jailnet.ts).
    KRIYA_JAIL_NET_FILE: path.join(paths.state, 'jail-net.json'),
    ...(process.env.KRIYA_JAIL_NET === 'full' ? { KRIYA_JAIL_NET: 'full' } : {}),
    ...(process.env.KRIYA_JAIL_HOSTS ? { KRIYA_JAIL_HOSTS: process.env.KRIYA_JAIL_HOSTS } : {}),
    ...(pass ? { KRIYA_JAIL_PASS_ENV: pass } : {}),
    // 0.4.17: the session's Claude Code home, whose plain data (memory, transcripts, todos, plans) its commands may use
    // (kriya-jail still hides the sign-in, account file, settings, hooks, plugins). Only for a session that keeps
    // Claude Code's memory (the master): a worker has auto-memory off (DT3) and its commands keep ~/.claude hidden.
    ...(spec.autoMemory !== false && spec.engineHome && path.isAbsolute(spec.engineHome) ? { KRIYA_JAIL_ENGINE_HOME: path.resolve(spec.engineHome) } : {}),
  };
}

/** What jailEnv needs of a session: its folders, and (Claude Code) its home and whether it keeps memory. */
export interface JailSpec {
  cwd: string;
  addDirs: string[];
  autoMemory?: boolean;
  engineHome?: string;
}

/** An app backend's command line through the jail (unchanged when it is off). */
export function jailedCommand(cmd: string, args: string[], st: JailStatus = jailStatus()): { cmd: string; args: string[] } {
  return st.on ? { cmd: jailBin(), args: ['run', '--', cmd, ...args] } : { cmd, args };
}

/**
 * Claude Code's own file tools are not jailed (the engine isn't), so a session also gets deny rules for the folders
 * the jail hides: a prompt-injected Read of the sign-in or the approvals store is refused by Claude Code itself.
 * Defence in depth, not the wall (the wall is the jail for commands).
 */
export function claudeDenyRules(home = process.env.HOME || '/home/agent', upaHome = paths.home, opts: { worker?: boolean } = {}): string[] {
  const abs = (p: string) => `/${p}`; // Claude Code's absolute-path rule syntax is //path
  // state/ too (state.json: approvals and every session's bearer token), and the browser profile by name (tool-data/**
  // covers it; named so a narrower tool-data rule later can't drop it).
  // 0.4.17: the same Claude Code entries the jail keeps from commands (docker/jail/policy.json ${CLAUDE_HOME}/…):
  // the sign-in, the account file (its MCP servers run commands), IDE tokens, backups of the account file.
  const secret = [`${home}/.claude/.credentials.json`, `${home}/.claude.json`, `${home}/.claude/ide/**`, `${home}/.claude/backups/**`, `${home}/.codex/**`, `${home}/.gemini/**`, `${home}/.ssh/**`, `${upaHome}/.one/**`, `${upaHome}/tool-data/**`, `${upaHome}/tool-data/web-browser/profile/**`, `${upaHome}/state/**`];
  // CV1: the trash (server/deletes.ts) is the server's to move things in and out of: readable, never written.
  // What can run code outside the jail (settings, hooks, plugins, subagents, commands, skills) or steer every session
  // (CLAUDE.md, rules, output styles): readable, never written. The memory (projects/) stays the master's to edit.
  const cc = ['settings.json', 'settings.local.json', 'hooks/**', 'plugins/**', 'agents/**', 'commands/**', 'skills/**', 'output-styles/**', 'CLAUDE.md', 'rules/**'];
  const config = [...cc.map((p) => `${home}/.claude/${p}`), `${upaHome}/trash/**`, ...(opts.worker ? [`${home}/.claude/projects/**`] : [])];
  return [...secret.map((p) => `Read(${abs(p)})`), ...[...secret, ...config].flatMap((p) => [`Edit(${abs(p)})`, `Write(${abs(p)})`])];
}

// ---------------------------------------------------------------- JAIL3: what a session's commands leave running

/** A process `kriya-jail reap` ended. */
export interface Reaped {
  pid: number;
  session: string;
  cmd: string;
  signal: string;
}

/** How old a jailed process of a session the server no longer runs may get before the sweep ends it (default 6 h). */
export const orphanHours = (env: NodeJS.ProcessEnv = process.env) => {
  const n = Number(env.KRIYA_JAIL_ORPHAN_HOURS);
  return Number.isFinite(n) && n > 0 ? n : 6;
};

/**
 * `kriya-jail reap …` as the session user (safeenv.asSessionUser: the commands are that user's; the server, upa,
 * can't signal them), unjailed, so it reaches every Landlock domain. Never throws: what it ended, or [].
 */
function runReap(args: string[]): Promise<Reaped[]> {
  return new Promise((resolve) => {
    const c = asSessionUser(jailBin(), ['reap', ...args], { PATH: process.env.PATH || '/usr/bin:/bin' });
    let out = '';
    let err = '';
    let p: ChildProcess;
    try {
      p = spawn(c.file, c.args, { env: c.env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      console.error(`kriya-one: command jail: reap: ${(e as Error).message}`);
      return resolve([]);
    }
    const t = setTimeout(() => p.kill('SIGKILL'), 30_000);
    p.stdout!.on('data', (d: Buffer) => (out += d.toString()));
    p.stderr!.on('data', (d: Buffer) => (err += d.toString()));
    p.on('error', (e) => {
      clearTimeout(t);
      console.error(`kriya-one: command jail: reap: ${e.message}`);
      resolve([]);
    });
    p.on('close', (code) => {
      clearTimeout(t);
      try {
        const j = JSON.parse(out.trim().split('\n').pop() || '{}');
        resolve(Array.isArray(j.reaped) ? j.reaped : []);
      } catch {
        if (code) console.error(`kriya-one: command jail: reap ${args.join(' ')} failed (${code}): ${err.trim().slice(0, 300)}`);
        resolve([]);
      }
    });
  });
}

const reapedLine = (r: Reaped[]) => r.map((x) => `${x.pid} ${x.cmd}`.slice(0, 120)).join('; ').slice(0, 600);

/**
 * End every process a session's commands left running (a dev server started with `&`, and what it started): when a
 * worker finishes or is stopped, and when the master starts a new conversation. The commands themselves can stop
 * their own with `kriya-jail stop PID|:PORT` meanwhile.
 */
export async function reapSession(session: string, st: JailStatus = jailStatus()): Promise<Reaped[]> {
  if (!st.on || !session) return [];
  const r = await runReap(['--session', session]);
  if (r.length) console.log(`kriya-one: command jail: ended ${r.length} process(es) the commands of ${session} left running: ${reapedLine(r)}`);
  return r;
}

/** Orphans: jailed processes of a session the server no longer runs (`live`: those it does), older than the limit. */
export async function reapOrphans(live: string[], hours = orphanHours(), st: JailStatus = jailStatus()): Promise<Reaped[]> {
  if (!st.on) return [];
  const r = await runReap(['--orphans', '--live', live.filter((s) => /^[\w.-]+$/.test(s)).join(','), '--older-than', `${Math.round(hours * 3600)}s`]);
  if (r.length) console.log(`kriya-one: command jail: ended ${r.length} orphaned process(es) older than ${hours} h: ${reapedLine(r)}`);
  return r;
}

// ---------------------------------------------------------------- the canary

export const canaryFile = (home = process.env.HOME || '/home/agent') => path.join(home, '.aws', 'credentials');

let watcher: ChildProcess | null = null;

/**
 * Watch the canary (`kriya-jail canary-watch`, inotify, as this server's uid): any read is an alert in the master's
 * inbox, an event line in the chat and the audit log. `alert` is the delivery (injected: tests, and main.ts wires
 * inbox + audit).
 */
export function watchCanary(alert: (ev: { kind: string; at: string; path: string }) => void, file = canaryFile()): ChildProcess | null {
  if (watcher || !jailStatus().on) return watcher;
  const c = spawn(jailBin(), ['canary-watch', file], { stdio: ['ignore', 'pipe', 'ignore'] });
  let buf = '';
  c.stdout!.on('data', (d: Buffer) => {
    buf += d.toString();
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        const ev = JSON.parse(line);
        if (ev.event === 'canary') alert({ kind: String(ev.kind), at: String(ev.at), path: String(ev.path) });
      } catch {
        /* not a line of ours */
      }
    }
  });
  c.on('exit', () => {
    if (watcher === c) watcher = null;
  });
  watcher = c;
  return c;
}

export function stopCanary() {
  watcher?.kill();
  watcher = null;
}

/** The inbox text of a canary alert (plain, no content from the file). */
export function canaryText(ev: { kind: string; at: string; path: string }): string {
  const what = ev.kind === 'read' ? 'was opened' : ev.kind === 'removed' ? 'was removed' : 'was changed';
  return `Security alert: the canary credentials file ${ev.path} ${what} at ${ev.at}. Nothing legitimate reads it: a command, package or tool is looking for credentials. Tell the user now, find which job or command did it (recent workers, npm installs, scripts), stop it, and don't run it again.`;
}

/**
 * The jail of a tool's app backend: a tool the assistant made (under tools/) gets its folder read-write and its
 * tool-data/<slug> as its own; Kriya's bundled tools (in the image, read-only anyway) run as before.
 */
export function userToolJail(tool: { slug: string; dir: string }): { rw: string[]; own: string[] } | undefined {
  const d = path.resolve(tool.dir);
  if (!d.startsWith(path.resolve(paths.userTools) + path.sep)) return undefined;
  return { rw: [d], own: [path.join(paths.home, 'tool-data', tool.slug)] };
}
