import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// ENGINE-CLI1 · A computer with no `claude`: Kriya installs its own into ~/Kriya/cli, where npm makes cli/bin/claude a
// link into cli/lib/node_modules. The assistant must start on it: the server runs it by its full path as soon as it is
// installed (also when setup was finished first, because the person was signed in already), and the Linux sandbox
// shows the link as well as what it points to, read-only. Here npm is a fake that lays the files out as npm does.

const ROOT = tmpDir('engine-own-cli-');
const HOME = path.join(ROOT, 'home');
const KDIR = path.join(HOME, 'Kriya');
const AGENT = path.join(KDIR, 't2-owncli', 'agent');
const WORK = path.join(AGENT, 'workspaces', 'w1');
fs.mkdirSync(path.join(AGENT, 'master'), { recursive: true });
fs.mkdirSync(WORK, { recursive: true });
fs.writeFileSync(path.join(KDIR, 'private.txt'), 'not for the sandbox\n');
Object.assign(process.env, { HOME, KRIYA_DIR: KDIR, KRIYA_RUNTIME: 'native', KRIYA_MODE: 'one', UPA_HOME: AGENT, UPA_NO_AGENTS: '1', UPA_ENGINE_INSTALL: '1', PATH: '/usr/bin:/bin', CODEX_HOME: path.join(HOME, 'codex') });
for (const v of ['UPA_CLAUDE_BIN', 'UPA_MASTER_MODEL', 'NPM_CONFIG_PREFIX', 'npm_config_prefix', 'UPA_SESSION_USER', 'CLAUDE_CONFIG_DIR']) delete process.env[v];
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const { store } = await import('../server/store.ts');
store.load();
const { config } = await import('../server/config.ts');
const { CLAUDE_CODE_VERSION } = await import('../server/claudecode.ts');
const ei = await import('../server/engineinstall.ts');
const ng = await import('../server/nativeguard.ts');
const one = await import('../server/one.ts');
one.init();
Object.assign(ei._test, { fetcher: (async () => new Response('', { status: 200 })) as unknown as typeof fetch, retryMs: 10, tries: 1 });

const LINK = path.join(KDIR, 'cli', 'bin', 'claude');
const PKG = path.join(KDIR, 'cli', 'lib', 'node_modules', '@anthropic-ai', 'claude-code', 'bin');

test('setup finished before Claude Code is there: once installed, the server runs it by its full path', async (t) => {
  if (process.platform === 'win32') return void t.skip('npm makes no link on Windows');
  one.applySavedEngineToRuntime({ id: 'claude', model: '', effort: 'high' });
  assert.equal(config.claudeBin, 'claude', 'not installed yet: only its name');
  const { masterModel, masterEffort } = config;
  assert.equal(ei.SPECS.claude.target(), LINK);
  ei.SPECS.claude.script = () => `mkdir -p '${PKG}' '${path.dirname(LINK)}' && printf '#!/bin/sh\\necho "${CLAUDE_CODE_VERSION} (Claude Code)"\\n' > '${PKG}/claude.exe' && chmod 755 '${PKG}/claude.exe' && ln -sf ../lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe '${LINK}'`;
  assert.equal((await ei.install('claude')).state, 'installed');
  assert.equal(config.claudeBin, LINK);
  assert.deepEqual([config.masterModel, config.masterEffort], [masterModel, masterEffort], 'nothing else of the engine changed');
});

test('a claude set by its path is never replaced', async (t) => {
  if (process.platform === 'win32') return void t.skip('npm makes no link on Windows');
  const mine = path.join(HOME, 'mine', 'claude');
  fs.mkdirSync(path.dirname(mine));
  fs.copyFileSync(path.join(PKG, 'claude.exe'), mine);
  config.claudeBin = mine;
  assert.equal((await ei.check('claude', true)).state, 'installed');
  one.applySavedEngineToRuntime({ id: 'claude', model: '', effort: 'high' });
  assert.equal(config.claudeBin, mine);
  config.claudeBin = LINK;
});

test('the sandbox plan has ~/Kriya/cli read-only, and nothing more of ~/Kriya', () => {
  const cli = fs.realpathSync(path.join(KDIR, 'cli'));
  for (const role of ['engine', 'shell'] as const) {
    const plan = ng.resolveNativeGuardPlan({ id: `own-${role}`, cwd: WORK, progs: [LINK] }, { role }, process.env, 'linux', AGENT);
    assert.ok(plan.ro.includes(cli), `${role}: ${plan.ro.join(', ')}`);
    assert.ok(![...plan.rw, ...plan.runtimeRw].some((p) => p === cli || p.startsWith(`${cli}/`)), `${role}: never writable`);
    assert.ok(![...plan.ro, ...plan.runtimeRo].includes(fs.realpathSync(KDIR)), `${role}: not all of ~/Kriya`);
  }
});

test('in the real sandbox: the installed claude starts, and ~/Kriya/cli can’t be written', (t) => {
  if (process.platform !== 'linux') return void t.skip('bwrap is Linux');
  const caps = ng.nativeGuardStatus(true);
  if (!caps.available || caps.backend !== 'bwrap') return void t.skip(`bwrap not usable here (${caps.backend}: ${caps.reason})`);
  const plan = ng.resolveNativeGuardPlan({ id: 'own-run', cwd: WORK, progs: [LINK] }, { role: 'engine' }, process.env, 'linux', AGENT);
  ng.ensurePlanDirs(plan);
  const bw = ng.bwrapBin(process.env);
  const run = (argv: string[]) => spawnSync(bw, ng.bwrapArgs(plan, argv), { env: ng.guardedEnv(process.env, plan), encoding: 'utf8', timeout: 15_000 });
  const v = run([LINK, '--version']);
  assert.equal(v.status, 0, v.stderr);
  assert.match(v.stdout, /Claude Code/);
  assert.notEqual(run(['/bin/sh', '-c', `echo x > '${path.join(KDIR, 'cli', 'bin', 'x')}'`]).status, 0);
  assert.notEqual(run(['/bin/sh', '-c', `echo x >> '${PKG}/claude.exe'`]).status, 0);
  assert.notEqual(run(['/bin/cat', path.join(KDIR, 'private.txt')]).status, 0, 'the rest of ~/Kriya stays hidden');
});
