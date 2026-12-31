import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// The tmux server outlives an update (its sessions go on), and its global environment kept the program folder of the
// version that started it: every new session then pointed to the old folder (KRIYA_APP_ROOT, UPA_NODE_MODULES, …), and
// its tools broke once that folder was removed. Here: a real tmux server on its own socket, started by "0.5.12" with an
// open session, and this server running as "0.5.14".

const ROOT = tmpDir('kriya-tmuxver-');
const HOME = path.join(ROOT, 'home');
const KRIYA = path.join(ROOT, 'Kriya');
const OLD = path.join(KRIYA, 'app', '0.5.12');
const NEW = path.join(KRIYA, 'app', '0.5.14');
const SOCKET = `kriya-tmuxver-${process.pid}`;
const SYS = process.env.PATH!;
const TERMINFO = 'vendor/tmux/share/terminfo';
const MINE = '/opt/mine/app/0.5.12/bin'; // the user's own folder, only named alike
for (const d of [HOME, OLD, NEW]) fs.mkdirSync(d, { recursive: true });
Object.assign(process.env, {
  UPA_HOME: HOME,
  UPA_TMUX_SOCKET: SOCKET,
  KRIYA_SESSION_HOST: 'tmux',
  KRIYA_DIR: KRIYA,
  KRIYA_APP_ROOT: NEW,
  UPA_NODE_MODULES: `${NEW}/node_modules`,
  PATH: `${NEW}/vendor/tmux/bin:${SYS}`,
  TERMINFO_DIRS: `${NEW}/${TERMINFO}:`,
});
delete process.env.UPA_VERSION;

const { newSession, killSession, scrubServerEnv } = await import('../server/tmux.ts');
const runtime = await import('../server/runtime.ts');
const { launchRollback } = await import('../server/nativeupdater.ts');

const tmuxEnv = { ...process.env, KRIYA_APP_ROOT: OLD, UPA_NODE_MODULES: `${OLD}/node_modules`, UPA_VERSION: '0.5.12', PATH: `${OLD}/vendor/tmux/bin:${MINE}:${SYS}:${OLD}/gone/bin`, TERMINFO_DIRS: `${OLD}/${TERMINFO}:/opt/mine/terminfo:`, HTTPS_PROXY: 'http://mine:1', PLAYWRIGHT_BROWSERS_PATH: '/opt/mine/browsers', DISABLE_MINE: OLD };
const tmux = (...args: string[]) => spawnSync('tmux', ['-L', SOCKET, ...args], { encoding: 'utf8', env: tmuxEnv });
const parse = (text: string) => Object.fromEntries(text.split('\n').filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const globalEnv = () => parse(tmux('show-environment', '-g').stdout);
const hasTmux = process.platform !== 'win32' && spawnSync('tmux', ['-V']).status === 0;

async function sessionEnv(name: string) {
  const out = path.join(ROOT, `${name}.env`);
  await newSession(name, HOME, { UPA_TOKEN: 't' }, `env > ${out}.tmp && mv ${out}.tmp ${out}; sleep 60`, path.join(ROOT, `${name}.session-env`));
  for (const until = Date.now() + 10_000; !fs.existsSync(out) && Date.now() < until; ) await new Promise((r) => setTimeout(r, 100));
  await killSession(name);
  return parse(fs.readFileSync(out, 'utf8'));
}

describe('a tmux server started by an older Kriya', { skip: !hasTmux && 'needs tmux' }, () => {
  let pid = '';
  before(() => {
    const r = tmux('new-session', '-d', '-s', 'open', 'sleep 600');
    assert.equal(r.status, 0, r.stderr);
    tmux('set-environment', '-t', 'open', 'MY_OWN', OLD);
    pid = tmux('display-message', '-p', '-t', 'open', '#{pid} #{pane_pid}').stdout;
    assert.equal(globalEnv().KRIYA_APP_ROOT, OLD);
  });
  after(() => {
    tmux('kill-server');
  });

  test('a new session gets the running version in every version-bound value', async () => {
    const env = await sessionEnv('new');
    assert.equal(env.KRIYA_APP_ROOT, NEW);
    assert.equal(env.UPA_NODE_MODULES, `${NEW}/node_modules`);
    assert.equal(env.UPA_VERSION, undefined, 'the running server has none');
    assert.equal(env.TERMINFO_DIRS, `${NEW}/${TERMINFO}:/opt/mine/terminfo:`);
    assert.ok(!env.PATH!.includes(OLD), env.PATH);
  });

  test('the global environment (a pane opened by hand gets its PATH from there): only the old folder is exchanged, in place', () => {
    const g = globalEnv();
    assert.equal(g.PATH, `${NEW}/vendor/tmux/bin:${MINE}:${SYS}`);
    assert.equal(g.KRIYA_APP_ROOT, NEW);
  });

  test('open sessions go on, and the user’s own variables stay as they are', () => {
    assert.equal(tmux('display-message', '-p', '-t', 'open', '#{pid} #{pane_pid}').stdout, pid);
    const g = globalEnv();
    assert.equal(g.HTTPS_PROXY, 'http://mine:1');
    assert.equal(g.PLAYWRIGHT_BROWSERS_PATH, '/opt/mine/browsers');
    assert.equal(g.DISABLE_MINE, OLD);
    assert.equal(tmux('show-environment', '-t', 'open', 'MY_OWN').stdout.trim(), `MY_OWN=${OLD}`);
  });

  test('values the running server does not have are removed; missing ones are added', async () => {
    const saved = { ...process.env };
    try {
      delete process.env.UPA_NODE_MODULES;
      delete process.env.TERMINFO_DIRS;
      tmux('set-environment', '-g', 'TERMINFO_DIRS', `${OLD}/${TERMINFO}:`);
      await scrubServerEnv();
      assert.equal(globalEnv().UPA_NODE_MODULES, undefined);
      assert.equal(globalEnv().TERMINFO_DIRS, undefined);
    } finally {
      Object.assign(process.env, saved);
    }
    await scrubServerEnv();
    assert.equal(globalEnv().UPA_NODE_MODULES, `${NEW}/node_modules`);
    assert.equal(globalEnv().TERMINFO_DIRS, `${NEW}/${TERMINFO}:`);
  });

  test('an AppImage’s copied app folder (app/desktop-<id>/kriya) counts as a version too', async () => {
    tmux('set-environment', '-g', 'TERMINFO_DIRS', `${KRIYA}/app/desktop-0123456789abcdef/kriya/${TERMINFO}:`);
    await scrubServerEnv();
    assert.equal(globalEnv().TERMINFO_DIRS, `${NEW}/${TERMINFO}:`);
  });
});

// Seen on an installed Kriya: "Update now" starts the new version with the old one's PATH, so the new server itself, and
// every session, had the old version's commands before its own.
describe('the PATH handed from one version to the next', { skip: process.platform === 'win32' && 'POSIX paths' }, () => {
  const CLI = 'bin/kriya-cli';
  test('at its start a server drops the folders of other versions, and nothing else', () => {
    const drop = (PATH: string, appRoot: string) => {
      const env: NodeJS.ProcessEnv = { KRIYA_DIR: KRIYA, PATH };
      runtime.dropOtherVersions(appRoot, env);
      return env.PATH;
    };
    assert.equal(drop(`${KRIYA}/bin:${MINE}:/usr/bin:${OLD}/${CLI}:${NEW}/${CLI}`, NEW), `${KRIYA}/bin:${MINE}:/usr/bin:${NEW}/${CLI}`);
    const image = `${KRIYA}/app/desktop-0123456789abcdef`;
    assert.equal(drop(`${image}/node/bin:${image}/kriya/${CLI}:${OLD}/${CLI}:/usr/bin`, `${image}/kriya`), `${image}/node/bin:${image}/kriya/${CLI}:/usr/bin`);
    assert.equal(drop(`${OLD}/${CLI}:/opt/Kriya One/resources/kriya/${CLI}`, '/opt/Kriya One/resources/kriya'), `/opt/Kriya One/resources/kriya/${CLI}`);
    fs.symlinkSync('0.5.14', path.join(KRIYA, 'app', 'current'));
    assert.equal(drop(`${NEW}/${CLI}:${OLD}/${CLI}`, path.join(KRIYA, 'app', 'current')), `${NEW}/${CLI}`);
  });

  test('Roll back starts the older version without this version’s commands on its PATH', async () => {
    const out = path.join(ROOT, 'rollback-path');
    launchRollback({ cmd: 'sh', args: ['-c', 'echo "$PATH" > "$0.tmp"; mv "$0.tmp" "$0"', out] }, path.join(KRIYA, 'x'), { ...process.env, INVOCATION_ID: '', PATH: `${SYS}:${NEW}/${CLI}` });
    for (const until = Date.now() + 10_000; !fs.existsSync(out) && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50));
    assert.equal(fs.readFileSync(out, 'utf8').trim(), SYS);
  });
});
