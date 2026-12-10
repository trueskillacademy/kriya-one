// 0.4.17 (narrow ~/.claude, the founder 9 Dec): the master's commands may use its Claude Code home's plain data (its
// memory index, transcripts, todos, plans) but never the sign-in, the account file, settings, hooks or plugins; a
// worker (DT3: auto-memory off) gets nothing new. The server's half: who gets the grant (KRIYA_JAIL_ENGINE_HOME), the
// matching deny rules for Claude Code's own file tools, and the refusal wording read from the same policy.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-jcn-'));
process.env.UPA_HOME = HOME;
process.env.KRIYA_JAIL_POLICY = path.resolve(import.meta.dirname, '..', 'docker', 'jail', 'policy.json');
const jail = await import('../server/jail.ts');
const { whyProtected, protectedSet } = await import('../server/jaildeny.ts');
const { paths } = await import('../server/config.ts');

const ON = { wanted: true, on: true, abi: 6, network: true, reason: '' } as const;

test('the grant: a session that keeps Claude Code memory names its Claude Code home; a worker (DT3) and apps none', () => {
  const master = jail.jailEnv({ cwd: paths.master, addDirs: [], engineHome: '/home/agent/.claude' }, ON);
  assert.equal(master.KRIYA_JAIL_ENGINE_HOME, '/home/agent/.claude');
  const local = jail.jailEnv({ cwd: paths.master, addDirs: [], engineHome: path.join(HOME, 'state/sessions/master/claude-local') }, ON);
  assert.equal(local.KRIYA_JAIL_ENGINE_HOME, path.join(HOME, 'state/sessions/master/claude-local'));
  // A worker: auto-memory off, so no grant even if a home is named.
  const worker = jail.jailEnv({ cwd: path.join(paths.workspaces, 'w-1'), addDirs: [], autoMemory: false, engineHome: '/home/agent/.claude' }, ON);
  assert.ok(!('KRIYA_JAIL_ENGINE_HOME' in worker));
  // The other engines, VS Code's terminal, app backends: no home named, no grant.
  assert.ok(!('KRIYA_JAIL_ENGINE_HOME' in jail.jailEnv({ cwd: paths.master, addDirs: [] }, ON)));
  assert.ok(!('KRIYA_JAIL_ENGINE_HOME' in jail.jailEnv({ cwd: paths.master, addDirs: [], engineHome: 'relative/.claude' }, ON)));
});

test('Claude Code’s own file tools: the same protected entries denied, memory left alone for the master', () => {
  const deny = jail.claudeDenyRules('/home/agent', '/agent');
  for (const p of ['/home/agent/.claude/.credentials.json', '/home/agent/.claude.json', '/home/agent/.claude/ide/**', '/home/agent/.claude/backups/**']) {
    for (const v of ['Read', 'Edit', 'Write']) assert.ok(deny.includes(`${v}(/${p})`), `${v}(${p})`);
  }
  for (const p of ['settings.json', 'settings.local.json', 'hooks/**', 'plugins/**', 'agents/**', 'commands/**', 'skills/**', 'output-styles/**', 'CLAUDE.md', 'rules/**']) {
    for (const v of ['Edit', 'Write']) assert.ok(deny.includes(`${v}(//home/agent/.claude/${p})`), `${v}(${p})`);
  }
  assert.ok(!deny.some((r) => r.includes('/.claude/projects')), 'the master may edit its memory');
  // DT3: a worker's file tools can't write any session's memory or transcripts (the jail hides them from its commands).
  const w = jail.claudeDenyRules('/home/agent', '/agent', { worker: true });
  for (const v of ['Edit', 'Write']) assert.ok(w.includes(`${v}(//home/agent/.claude/projects/**)`), v);
});

test('the refusal wording, from the policy (the server explains an app log line the same way kriya-jail does)', () => {
  const h = process.env.HOME || os.homedir();
  assert.match(whyProtected(`${h}/.claude/settings.json`), /Claude Code's settings/);
  assert.match(whyProtected(`${h}/.claude/hooks/x.sh`), /hooks: they run outside the jail/);
  assert.match(whyProtected(`${h}/.claude/plugins/x`), /plugins/);
  assert.match(whyProtected(`${h}/.claude/.credentials.json`), /sign-in/);
  assert.match(whyProtected(`${h}/.claude.json`), /MCP servers/);
  // An app (no grant): ~/.claude is still hidden whole, and the line says only the assistant's own commands use it.
  assert.match(whyProtected(`${h}/.claude/projects/-agent-master/memory/MEMORY.md`), /only the assistant's own commands/);
  const set = protectedSet();
  for (const [p, kind] of [['${CLAUDE_HOME}/settings.json', 'hidden'], ['${CLAUDE_HOME}/hooks', 'hidden'], ['${CLAUDE_HOME}/plugins', 'hidden'], ['${CLAUDE_HOME}/agents', 'write-protected']] as const) {
    const e = set.find((x) => x.path === p);
    assert.ok(e && e.kind === kind && e.why, `${p} ${kind}`);
  }
});
