import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// MEMCAP1: what a fresh master session loads. The built-in tools and skills it doesn't use are off for the master only
// (a denied tool leaves the context, docs/PROMPT.md), a tool that isn't set up isn't started, and the skills are listed once.

const HOME = tmpDir('upa-startctx-');
Object.assign(process.env, { KRIYA_MODE: 'one', UPA_HOME: path.join(HOME, 'agent'), UPA_SHARED_DIR: path.join(HOME, 'shared'), KRIYA_ONE_CLI: '0', UPA_NO_AGENTS: '1', UPA_AGENT_NAME: 'Test', UPA_TOOLS: 'all' });
for (const k of ['UPA_MASTER_HARNESS', 'UPA_LAUNCHPAD_URL', 'UPA_SECRETS_FILE']) delete process.env[k];
fs.mkdirSync(path.join(HOME, 'shared'), { recursive: true });
const one = await import('../server/one.ts');
one.init();
const { store } = await import('../server/store.ts');
store.load();
const { paths } = await import('../server/config.ts');
const { loadTools } = await import('../server/tools.ts');
const { Session } = await import('../server/session.ts');
const master = await import('../server/master.ts');
loadTools();

const settingsOf = (spec: any, name = 'master') => {
  const s = new Session(name) as any;
  s.writeConfig(spec, {});
  return JSON.parse(fs.readFileSync(path.join(paths.session(name), 'conf', 'settings.json'), 'utf8'));
};

test('the master: the built-in tools it has its own of are denied by bare name, and Claude Code’s own skills are off', () => {
  const s = settingsOf(master.masterSpec());
  for (const t of ['Artifact', 'Workflow', 'ReportFindings', 'ListAgents', 'ScheduleWakeup']) assert.ok(s.permissions.deny.includes(t), t);
  for (const t of ['Read', 'Write', 'Edit', 'Bash', 'Skill', 'ToolSearch', 'Agent']) assert.ok(!s.permissions.deny.includes(t), t);
  assert.equal(s.disableBundledSkills, true);
  // It can move the user's own downloaded skills to a trash folder: never set.
  assert.ok(!('syncClaudeAiSkills' in s) && !('syncClaudeAiPlugins' in s));
});

test('Claude Code’s own skills are never off while Workflow is on: its definition would carry its whole guide', () => {
  const s = settingsOf(master.masterSpec());
  assert.ok(!s.disableBundledSkills || s.permissions.deny.includes('Workflow'));
});

test('a worker keeps its tools and Claude Code’s skills', () => {
  const s = settingsOf({ label: 'w', cwd: HOME, model: 'sonnet', effort: 'low', mcpServers: {}, allowTools: [], addDirs: [], autoMemory: false }, 'w-x');
  for (const t of ['Artifact', 'Workflow', 'ReportFindings', 'ListAgents', 'ScheduleWakeup']) assert.ok(!s.permissions.deny.includes(t), t);
  assert.ok(!('disableBundledSkills' in s));
});

