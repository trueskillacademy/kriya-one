import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// DT3 (0.4.15): a worker's Claude Code session has auto-memory off (autoMemoryEnabled: false in the settings Kriya
// writes, and CLAUDE_CODE_DISABLE_AUTO_MEMORY=1), so it no longer tries (and is denied) to write notes into its state
// folder. DT2: with Web DevTools on, a coding worker is told to check the pages it builds there (the web browser is for
// real sites and carries the user's logins), keeps web-browser, and the master is told to say so in briefs.

const HOME = tmpDir('upa-dt23-');
const SOCKET = `upa-dt23-${process.pid}`;
process.env.UPA_HOME = path.join(HOME, 'home');
process.env.KRIYA_MODE = 'one';
process.env.UPA_TMUX_SOCKET = SOCKET;
process.env.UPA_TOOLS = 'all';
process.env.CLAUDE_CONFIG_DIR = path.join(HOME, 'claude-config');
for (const k of ['UPA_MASTER_HARNESS', 'UPA_SECRETS_FILE']) delete process.env[k];
const FAKE = path.join(HOME, 'fake-claude.mjs');
fs.mkdirSync(HOME, { recursive: true });
fs.writeFileSync(
  FAKE,
  `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const a = process.argv.slice(2);
const settings = JSON.parse(fs.readFileSync(a[a.indexOf('--settings') + 1], 'utf8'));
fs.writeFileSync(path.join(process.env.UPA_STATE, 'auto-memory.json'), JSON.stringify({ env: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? null, setting: settings.autoMemoryEnabled ?? null }));
process.exit(1);
`,
  { mode: 0o755 },
);
process.env.UPA_CLAUDE_BIN = FAKE;

const reg = await import('../server/engineregistry.ts');
const tools = await import('../server/tools.ts');
const codeTools = await import('../server/onecodetools.ts');
const workers = await import('../server/workers.ts');
const { paths } = await import('../server/config.ts');
const files = new Map<string, unknown>();
const mem = { read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n: string, d: unknown) => void files.set(n, d), models: () => [] };
reg.init(mem as any);
codeTools.init(mem as any);
tools.loadTools();

after(async () => {
  await new Promise((r) => setTimeout(r, 1500));
  for (const w of workers.workersView()) await workers.stopWorker(w.id).catch(() => {});
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  await new Promise((r) => setTimeout(r, 500));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

const spawn = (name: string, task: string, extra: Record<string, unknown> = {}) => workers.spawnWorker({ name, task, folder: path.join(HOME, 'ws', name), ...extra } as any) as any;


test('DT3: a worker’s Claude Code session has auto-memory off (setting and env)', async () => {
  const w = spawn('mem-off', 'anything', { model: 'sonnet' });
  const f = path.join(paths.session(`w-${w.worker_id}`), 'auto-memory.json');
  for (let i = 0; i < 100 && !fs.existsSync(f); i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { env: '1', setting: false });
});

test('DT2: with Web DevTools on, a coding worker is told to check its pages there (and keeps web-browser); the master is told to say so', () => {
  codeTools.setDevtools('workers');
  tools.loadTools();
  const w = spawn('devtools-on', 'Build a landing page in the browser', { kind: 'coding' });
  const rules = workers.workerRules(workers.getWorker(w.worker_id).tools);
  assert.ok(workers.getWorker(w.worker_id).tools.includes('web-browser'), 'web-browser stays');
  assert.match(rules, /to check a web page you built, use Web DevTools' clean test browser \(console, network, screenshots\); the web browser is for real sites and carries the user's logins/);
  assert.match(codeTools.codeToolsSection(), /to check a web page you built, use Web DevTools' clean test browser/);
  codeTools.setDevtools('off');
  assert.doesNotMatch(workers.workerRules(['web-browser']), /Web DevTools' clean test browser/);
  assert.doesNotMatch(codeTools.codeToolsSection(), /Web DevTools' clean test browser/);
});
