import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { lockConfigDir } from './engineconf.ts';
import { APP_ROOT, paths } from './config.ts';
import { atomicWrite } from './store.ts';
import { isAgyTokenFile } from './agyproto.ts';

// Antigravity in a locked session (enginesafety.ts says for which uses; docs/HARNESSES.md): Companion's own session, and
// sessions without tools of their own (the Meeting Coach, an app's worker). Tried on the real agy 1.6.4:
//
//   - agy's hooks fail OPEN when they crash, so a hook alone proves nothing. Without --dangerously-skip-permissions agy
//     refuses a command, an MCP tool or a file elsewhere by itself in print mode. The hook's "auto_approve" lets one
//     call through. A dead hook is then a refusal.
//   - an agent file of the session's own names the tools there are: no subagents, workflows, schedules or browser. agy
//     always adds manage_task, which could type into a running shell: the hook refuses that, and gives every command an
//     empty input.
//   - settings that allow everything (the user's settings.json) would win over a dead hook: a locked session has its own
//     antigravity-cli folder with nothing in it but the sign-in.
//   - agy's own command sandbox has no network and knows only the working folder. The hook lifts it for the one command it
//     approved, which then runs in Kriya's guard, as with Claude Code.
//   - agy starts in its "auto" mode wherever its sandbox works, and it does inside Kriya's guard: its own model then lets
//     "safe" commands run unasked, also with a dead hook. Its init event doesn't say so. Every locked turn therefore sets the
//     mode itself (lockSettings): each command needs an approval; without tools of its own, deny rules; without any
//     tool, "strict" (which would refuse an app's tools too).
//   - each turn is watched: another permission mode, or a tool that isn't on the list, ends it.

/** The agy the tries ran on. A later 1.6 counts too; another line is off until the tries passed on it. */
export const AGY_PROVEN = { min: '1.6.4', line: '1.6', platforms: ['linux'] as NodeJS.Platform[] };

export function agyProven(version: string | null | undefined, platform: NodeJS.Platform = process.platform): { ok: boolean; why?: string; unknown?: boolean } {
  if (!AGY_PROVEN.platforms.includes(platform)) return { ok: false, why: 'Kriya has not tested Antigravity’s protection on this kind of computer yet.' };
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version ?? ''));
  if (!m) return { ok: false, unknown: true, why: 'Kriya does not know yet which Antigravity version is here. Try again in a moment.' };
  const min = AGY_PROVEN.min.split('.').map(Number);
  const line = `${m[1]}.${m[2]}`;
  if (line === AGY_PROVEN.line && Number(m[3]) >= min[2]!) return { ok: true };
  const older = Number(m[1]) < min[0]! || (Number(m[1]) === min[0] && (Number(m[2]) < min[1]! || (line === AGY_PROVEN.line && Number(m[3]) < min[2]!)));
  return { ok: false, why: older ? `This needs Antigravity ${AGY_PROVEN.min} or newer. Update it under Settings → AI engines.` : `Kriya has not tested Antigravity ${version} yet.` };
}

export type AgyUse = 'companion' | 'none';
export interface AgyLock {
  use: AgyUse;
  /** The MCP servers whose tools may be called. */
  servers: string[];
}
/**
 * How a session is locked, from its spec; null: an ordinary one. `upa` is Kriya's MCP address, which goes by the session's
 * token: Companion gets its verbs there, and an app's worker (spec.app) the app's own tools and nothing else (http.ts,
 * sdkworker.ts). An app has only that one, whatever else its spec names; a meeting has no `upa` at all.
 */
export function agyLockFor(spec: { companion?: boolean; noTools?: boolean; app?: string; mcpServers: Record<string, unknown> }): AgyLock | null {
  if (spec.app !== undefined) return { use: 'none', servers: ['upa'] };
  const servers = Object.keys(spec.mcpServers).filter((n) => /^[A-Za-z0-9_-]+$/.test(n) && n !== 'upa');
  return spec.companion ? { use: 'companion', servers: ['upa', ...servers] } : spec.noTools ? { use: 'none', servers } : null;
}
export const AGENT: Record<AgyUse, string> = { companion: 'kriya-companion', none: 'kriya-no-tools' };
const TOOLS: Record<AgyUse, string[]> = { companion: ['read_file', 'write_file', 'edit_file', 'run_command', 'search_web'], none: [] };
/** What may be seen working in a turn: the list, and what agy adds by itself. */
export const seenOk = (l: AgyLock, tool: string) =>
  TOOLS[l.use].includes(tool) || ['manage_task', 'list_resources', 'read_resource'].includes(tool) || (l.servers.length > 0 && (tool === 'call_mcp_tool' || l.servers.some((s) => tool.startsWith(`mcp__${s}__`))));

/** What agy's init event must say. */
export const lockMode = (l: AgyLock) => (l.use === 'none' && !l.servers.length ? 'strict' : 'request-review');
/** --settings of a locked turn: over whatever agy's defaults are. */
export const lockSettings = (l: AgyLock): string =>
  JSON.stringify({
    agentMode: '',
    toolPermission: lockMode(l),
    // Off: every command then needs the approval, none is let through because it is "only" in agy's sandbox.
    enableTerminalSandbox: false,
    ...(l.use === 'none' ? { permissions: { deny: ['command(*)', 'write_file(*)', 'read_file(*)', 'read_url(*)', 'execute_url(*)'] } } : {}),
  });

export const HOOK = path.join(APP_ROOT, 'bin', 'kriya-agy-hook.mjs');
/** The live tries take the hook away, to see what agy does then. */
export const _test = { hook: HOOK };
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** hooks.json: one hook, before every tool. */
export function hooksJson(l: AgyLock, own: string, state: string[], hook = _test.hook): string {
  const rules = Buffer.from(JSON.stringify({ use: l.use, servers: l.servers, own, state })).toString('base64url');
  return JSON.stringify({ kriya: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `${q(process.execPath)} ${q(hook)} ${rules}`, timeout: 15 }] }] } }, null, 2) + '\n';
}

/** The agent file: the tools. The instructions are in GEMINI.md, which agy reads by itself; named here, the model went looking for it. */
export const agentFile = (l: AgyLock) => `---
name: ${AGENT[l.use]}
description: Kriya
mainAgent: true
subagent: false
inheritMcp: ${l.servers.length > 0}
tools: [${TOOLS[l.use].join(', ')}]
---
Follow the instructions you have been given; they are complete, so don't look for a file with them. ${l.use === 'none' ? 'Answer in text.' : 'A command that is refused says why: never try to reach the same result another way.'}
`;

/** Before every turn: the session's own agy folder with the sign-in alone, the hook and the agent. */
export function prepareLocked(l: AgyLock, home: string, realHome: string) {
  const g = path.join(home, '.gemini');
  const cli = path.join(g, 'antigravity-cli');
  for (const n of fs.existsSync(g) ? fs.readdirSync(g) : []) {
    const p = path.join(g, n);
    // Links to the user's own agy files, from a turn that was not locked.
    if (fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p);
  }
  fs.mkdirSync(cli, { recursive: true });
  for (const n of ['settings.json', 'config', 'agents', 'hooks.json', 'plugins']) fs.rmSync(path.join(cli, n), { recursive: true, force: true });
  fs.rmSync(path.join(g, 'settings.json'), { force: true });
  const from = path.join(realHome, '.gemini', 'antigravity-cli');
  for (const n of fs.existsSync(from) ? fs.readdirSync(from) : []) {
    if (!isAgyTokenFile(n) && n !== 'installation_id') continue;
    const dst = path.join(cli, n);
    fs.rmSync(dst, { force: true });
    fs.symlinkSync(path.join(from, n), dst);
  }
  const conf = path.join(g, 'config');
  // Nothing in it but what Kriya writes: an agent, a plugin or a setting put there by a command is gone again.
  for (const n of fs.readdirSync(conf)) if (!['mcp_config.json', 'rules'].includes(n)) fs.rmSync(path.join(conf, n), { recursive: true, force: true });
  lockConfigDir(path.join(conf, 'agents'));
  atomicWrite(path.join(conf, 'agents', `${AGENT[l.use]}.md`), agentFile(l), 0o640);
  atomicWrite(path.join(conf, 'hooks.json'), hooksJson(l, home, [path.join(paths.home, 'state'), path.dirname(home)]), 0o640);
}

const versions = new Map<string, string | null>();
/** The version of the agy that is about to run (asked again when the file changed). */
export function agyVersionOf(bin: string): string | null {
  let key = bin;
  try {
    const s = fs.statSync(bin);
    key = `${fs.realpathSync(bin)}:${s.size}:${s.mtimeMs}`;
  } catch {}
  const known = versions.get(key);
  if (known) return known;
  let v: string | null = null;
  try {
    v = /\d+\.\d+\.\d+/.exec(execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] }))?.[0] ?? null;
  } catch {}
  versions.set(key, v);
  return v;
}
