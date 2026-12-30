import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { paths } from './config.ts';
import { DESIGN_TOKENS_FILE } from './designmd.ts';

// What a session may write and what Claude Code's own file tools may never touch. Kriya One is native only
// (Workstream 4): the OS guard (nativeguard.ts: Linux Bubblewrap + seccomp, macOS Seatbelt, Windows Job Object +
// Restricted Token) fences the commands; engineguard.ts the engines; egressproxy.ts their network. This module keeps
// the rules those share: the folders a session's commands may write (jailRw), Claude Code's deny rules
// (claudeDenyRules) and a tool's own folders (userToolJail).

/**
 * The folders a session's commands may write besides tmp, the shared folder and package caches: a worker its own job folder
 * and the folders the brief added; the master its working folders (never `master/` itself, which holds CLAUDE.md
 * and memory/, nor `state/`, `.one/`, `tool-data/`: the guard hides those whatever is asked).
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

/** What a session needs of its folders (jailRw). */
export interface JailSpec {
  cwd: string;
  addDirs: string[];
  autoMemory?: boolean;
  engineHome?: string;
}

/**
 * Claude Code's own file tools get deny rules for the folders the OS guard hides from commands: a prompt-injected
 * Read of the sign-in or the approvals store is refused by Claude Code itself. Defence in depth, not the wall (the
 * wall is the native guard around the engine and its commands).
 */
export function claudeDenyRules(home = process.env.HOME || os.homedir(), upaHome = paths.home, opts: { worker?: boolean } = {}): string[] {
  const abs = (p: string) => `/${p}`; // Claude Code's absolute-path rule syntax is //path
  // state/ too (state.json: approvals and every session's bearer token), and the browser profile by name (tool-data/**
  // covers it; named so a narrower tool-data rule later can't drop it).
  // 0.4.17: the same Claude Code entries the guard keeps from commands (nativeguard.ts):
  // the sign-in, the account file (its MCP servers run commands), IDE tokens, backups of the account file.
  const secret = [`${home}/.claude/.credentials.json`, `${home}/.claude.json`, `${home}/.claude/ide/**`, `${home}/.claude/backups/**`, `${home}/.codex/**`, `${home}/.gemini/**`, `${home}/.ssh/**`, `${upaHome}/.one/**`, `${upaHome}/tool-data/**`, `${upaHome}/tool-data/web-browser/profile/**`, `${upaHome}/state/**`];
  // CV1: the trash (server/deletes.ts) is the server's to move things in and out of: readable, never written.
  // What can run code outside the guard (settings, hooks, plugins, subagents, commands, skills) or steer every session
  // (CLAUDE.md, rules, output styles): readable, never written. The memory (projects/) stays the master's to edit.
  const cc = ['settings.json', 'settings.local.json', 'hooks/**', 'plugins/**', 'agents/**', 'commands/**', 'skills/**', 'output-styles/**', 'CLAUDE.md', 'rules/**'];
  const config = [...cc.map((p) => `${home}/.claude/${p}`), `${upaHome}/trash/**`, ...(opts.worker ? [`${home}/.claude/projects/**`, `${upaHome}/${DESIGN_TOKENS_FILE}`] : [])];
  // Claude Code's Edit(...) permission rules cover all built-in file-modifying tools (Edit, Write, NotebookEdit);
  // separate Write(...) deny rules never match and trigger startup warnings in Claude Code v2.1.345+.
  return [...secret.map((p) => `Read(${abs(p)})`), ...[...secret, ...config].map((p) => `Edit(${abs(p)})`)];
}

/**
 * The guard of a tool's app backend: a tool the assistant made (under tools/) gets its folder read-write and its
 * tool-data/<slug> as its own; Kriya's bundled tools (part of the app) run as before.
 */
export function userToolJail(tool: { slug: string; dir: string }): { rw: string[]; own: string[] } | undefined {
  const d = path.resolve(tool.dir);
  if (!d.startsWith(path.resolve(paths.userTools) + path.sep)) return undefined;
  return { rw: [d], own: [path.join(paths.home, 'tool-data', tool.slug)] };
}

/** WORKERTOOL1: a tool the user added that a worker can't get: why, in plain words for the master. */
export class ToolFolderError extends Error {}

/**
 * WORKERTOOL1 · What the guard opens for one tool the user added (agent/tools/<slug>) that was given to a worker: its folder
 * and its note (reference/tools/<slug>.md) to read, its own `state/` to write, and its `data/` when it has one (never
 * made here; null without). Links are resolved: a tool folder, or its state/ or data/, that points somewhere else is
 * refused. The state/ may not be there yet (engineGuard makes it).
 */
export function userToolGrant(slug: string): { dir: string; state: string; data: string | null; note: string | null } {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new ToolFolderError(`"${slug}" is not a tool`);
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return null;
    }
  };
  const root = real(paths.userTools);
  const at = path.join(paths.userTools, slug);
  const dir = real(at);
  if (!root || !dir) throw new ToolFolderError(`the tool "${slug}" can't start: its folder ${at} is missing`);
  if (dir !== path.join(root, slug)) throw new ToolFolderError(`the tool "${slug}" can't be given to a worker: its folder ${at} is a link to another place. Put the tool itself in that folder.`);
  const state = path.join(dir, 'state');
  const st = fs.lstatSync(state, { throwIfNoEntry: false });
  if (st && !st.isDirectory()) throw new ToolFolderError(`the tool "${slug}" can't be given to a worker: its state folder ${path.join(at, 'state')} is a link or a file, not a folder`);
  const data = path.join(dir, 'data');
  const dt = fs.lstatSync(data, { throwIfNoEntry: false });
  if (dt?.isSymbolicLink()) throw new ToolFolderError(`the tool "${slug}" can't be given to a worker: its data folder ${path.join(at, 'data')} is a link, not a folder`);
  const notes = path.join(paths.master, 'reference', 'tools');
  const master = real(paths.master);
  const note = real(path.join(notes, `${slug}.md`));
  return { dir, state, data: dt?.isDirectory() ? data : null, note: note && master && note === path.join(master, 'reference', 'tools', `${slug}.md`) ? note : null };
}
