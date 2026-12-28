import fs from 'node:fs';
import path from 'node:path';
import { agyVersionOf } from './agylock.ts';
import { APP_ROOT, paths } from './config.ts';

// Codex in a locked session (enginesafety.ts says for which uses; docs/HARNESSES.md). CODEX_PROVEN says what
// test/live/codex-live-test showed on the real program; what is not in there runs nowhere outside the tests.
//
//   companion  `codex app-server` behind bin/kriya-codex-bridge.mjs. Codex calls a folder "untrusted" when every command
//              and every file change there must be approved; the bridge answers, after Kriya's own check. No answer means
//              it doesn't run. (config.toml no longer takes approval_policy = "untrusted", and Codex's hooks fail open.)
//              The bridge first reads back that this is really on, and ends the turn when something ran without its yes.
//   none       `codex exec` as before, with the shell, the terminal, pictures, sub-agents, apps, plugins and web search
//              switched off, a read-only sandbox, and only the session's own MCP servers. Every event is watched.

export type CodexUse = 'companion' | 'none';
export interface CodexLock {
  use: CodexUse;
  servers: string[];
}
export interface CodexTried {
  /** The exact versions codex-live-test passed on: Codex changes its switches from one version to the next. */
  versions: string[];
  platforms: NodeJS.Platform[];
}
/** Filled in, use by use, from codex-live-test's result. It also switches the protection on. */
export const CODEX_PROVEN: Record<'companion' | 'meeting' | 'sdk-app', CodexTried | null> = { companion: { versions: ['0.166.0'], platforms: ['linux'] }, meeting: { versions: ['0.166.0'], platforms: ['linux'] }, 'sdk-app': { versions: ['0.166.0'], platforms: ['linux'] } };

let seen: string | null = null;
/** The version the installed program itself named (engineregistry.ts asks it); null: not asked yet, or no answer. */
export const codexSeen = (v: string | null) => void (seen = v);
export const codexKnownVersion = () => seen;

export function codexProven(use: keyof typeof CODEX_PROVEN, version: string | null | undefined, platform: NodeJS.Platform = process.platform): { ok: boolean; why?: string; unknown?: boolean } {
  const p = CODEX_PROVEN[use];
  if (!p) return { ok: false, why: 'its protection still has to be tested' };
  if (!p.platforms.includes(platform)) return { ok: false, why: 'its protection was not tested on this kind of computer' };
  if (!version) return { ok: false, unknown: true, why: 'Kriya does not know yet which version is here. Try again in a moment' };
  if (!p.versions.includes(version)) return { ok: false, why: `its protection was tested with version ${p.versions.at(-1)}, and here is ${version}` };
  return { ok: true };
}

/** Tests and codex-live-test: the lock without the proof, and a bridge of their own. */
export const _test: { force: boolean; bridge: string } = { force: false, bridge: path.join(APP_ROOT, 'bin', 'kriya-codex-bridge.mjs') };

/**
 * The lock of a session, or null (it runs as every other Codex). Companion never gets null: without the proof its turn is
 * refused. A session without tools is locked once its use was proven. An app's worker (spec.app) has only `upa`, whatever
 * else its spec names: at Kriya's MCP address its token gets the app's own tools and nothing else (http.ts, sdkworker.ts).
 */
export function codexLock(spec: { companion?: boolean; noTools?: boolean; app?: string; mcpServers: Record<string, unknown> }): CodexLock | null {
  if (spec.app !== undefined) return { use: 'none', servers: ['upa'] };
  const servers = Object.keys(spec.mcpServers).filter((n) => /^[A-Za-z0-9_-]+$/.test(n) && n !== 'upa');
  if (spec.companion) return { use: 'companion', servers: ['upa', ...servers] };
  if (spec.noTools && (_test.force || CODEX_PROVEN.meeting || CODEX_PROVEN['sdk-app'])) return { use: 'none', servers };
  return null;
}
/** Asked of the program that is about to run. */
export function lockReady(l: CodexLock, bin: string): { ok: boolean; why?: string } {
  if (_test.force) return { ok: true };
  const uses = l.use === 'companion' ? (['companion'] as const) : (['meeting', 'sdk-app'] as const).filter((u) => CODEX_PROVEN[u]);
  for (const u of uses) {
    const p = codexProven(u, agyVersionOf(bin));
    if (!p.ok) return { ok: false, why: `Codex can’t be used here: ${p.why}.` };
  }
  return { ok: uses.length > 0 };
}

/** What may be seen in a session without tools. */
export const itemOk = (l: CodexLock, item: { type?: string; server?: string; status?: string }): boolean => {
  if (['agent_message', 'reasoning', 'todo_list', 'error'].includes(String(item.type))) return true;
  if (item.type === 'mcp_tool_call') return l.servers.includes(String(item.server));
  // Tried and refused by Codex itself.
  return ['failed', 'declined', 'in_progress'].includes(String(item.status)) && item.type === 'file_change' || item.status === 'declined';
};

/** The bridge's arguments: what `codex exec` is replaced by. */
export function bridgeArgs(l: CodexLock, o: { bin: string; home: string; cwd: string; threadId: string | null }): string[] {
  const rules = { bin: o.bin, cwd: o.cwd, thread: o.threadId, servers: l.servers, closed: [path.join(paths.home, 'state'), path.dirname(o.home)] };
  return [_test.bridge, Buffer.from(JSON.stringify(rules)).toString('base64url')];
}

/** Before every locked turn: nothing in Codex's folder that could allow a command, add a tool or change the rules. */
export function cleanHome(home: string) {
  for (const n of ['rules', 'hooks.json', 'hooks', 'plugins', 'skills', 'prompts', 'agents', 'AGENTS.override.md', 'requirements.toml', 'managed_config.toml']) fs.rmSync(path.join(home, n), { recursive: true, force: true });
}
