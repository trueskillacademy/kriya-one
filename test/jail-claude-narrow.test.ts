// 0.4.17 (narrow ~/.claude, the founder 9 Dec): the master's commands may use its Claude Code home's plain data (its
// memory index, transcripts, todos, plans) but never the sign-in, the account file, settings, hooks or plugins; a
// worker (DT3: auto-memory off) gets nothing new. The server's half: the deny rules for Claude Code's own file tools
// (server/jail.ts claudeDenyRules; the native guard keeps the same entries from commands).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-jcn-'));
process.env.UPA_HOME = HOME;
const jail = await import('../server/jail.ts');

test('Claude Code’s own file tools: the same protected entries denied, memory left alone for the master', () => {
  const deny = jail.claudeDenyRules('/home/agent', '/agent');
  for (const p of ['/home/agent/.claude/.credentials.json', '/home/agent/.claude.json', '/home/agent/.claude/ide/**', '/home/agent/.claude/backups/**']) {
    for (const v of ['Read', 'Edit']) assert.ok(deny.includes(`${v}(/${p})`), `${v}(${p})`);
  }
  for (const p of ['settings.json', 'settings.local.json', 'hooks/**', 'plugins/**', 'agents/**', 'commands/**', 'skills/**', 'output-styles/**', 'CLAUDE.md', 'rules/**']) {
    assert.ok(deny.includes(`Edit(//home/agent/.claude/${p})`), `Edit(${p})`);
  }
  assert.ok(!deny.some((r) => r.startsWith('Write(')), 'Edit(...) already covers Write; no redundant Write(...) warnings');
  assert.ok(!deny.some((r) => r.includes('/.claude/projects')), 'the master may edit its memory');
  // DT3: a worker's file tools can't write any session's memory or transcripts (the guard hides them from its commands).
  const w = jail.claudeDenyRules('/home/agent', '/agent', { worker: true });
  assert.ok(w.includes('Edit(//home/agent/.claude/projects/**)'), 'Edit');
});
