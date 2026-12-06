import fs from 'node:fs';
import path from 'node:path';
import { sessionHome } from './agyproto.ts';

// JAIL2 (0.4.14): an engine must not add MCP servers to its own config. The server writes each engine's config
// (Codex's config.toml, OpenCode's opencode.json, Pi's mcp.json, Qwen Code's settings.json, Antigravity's
// mcp_config.json) as upa, 0640, into a folder of the session's. The engine runs as agent, in the same group, and
// writes its own files in that folder too (sessions, logs, caches), so the folder is group-writable: until 0.4.13 the
// engine (its own file tools, or `codex mcp add` / `agy mcp add`, which rewrite the file by renaming a new one over
// it) could replace the server's file. Sticky folders stop that: agent still adds its own files, but can't remove,
// rename or replace upa's (as session.ts does for Claude Code's session folder; Claude's conf/ is upa's 0750).
// Commands the engine runs are jailed and never see these folders at all (the jail hides ~/.codex, ~/.gemini and
// Kriya's state).

const mine = (p: string) => {
  try {
    return fs.statSync(p).uid === process.getuid?.();
  } catch {
    return false;
  }
};

/** Make (if needed) a session's engine config folder and make it sticky, 1775, when it is this server's. */
export function lockConfigDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  if (mine(dir) && (fs.statSync(dir).mode & 0o7777) !== 0o1775) fs.chmodSync(dir, 0o1775);
}

/**
 * Antigravity's session HOME (<session>/agy) and its .gemini and .gemini/config, sticky and the server's. Until 0.4.13
 * the turn script (as agent) made them, so after an upgrade they are agent's and can't be locked: the old HOME is moved
 * aside (allowed: the session folder is upa's) and made again; it holds only links to the real home and the config the
 * server writes on every turn, so nothing is lost. true when it moved one.
 */
export function lockAgyHome(sessionDir: string, o: { ours?: (p: string) => boolean } = {}): boolean {
  const ours = o.ours ?? mine;
  const H = sessionHome(sessionDir);
  const parts = [H, path.join(H, '.gemini'), path.join(H, '.gemini', 'config')];
  let moved = false;
  if (parts.some((p) => fs.existsSync(p) && !ours(p))) {
    fs.renameSync(H, `${H}.before-0.4.14-${Date.now()}`);
    moved = true;
  }
  for (const p of parts) lockConfigDir(p);
  return moved;
}
