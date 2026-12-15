import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-TESTSAFE1 (0.5.3): on the founder's Mac a test (nat-upg2 "restart --app-root NEW") ran the real kriya-native.sh
// stop for --name assistant with --no-launchd and no test KRIYA_LAUNCH_AGENTS_DIR: cmd_stop found the computer's own
// ~/Library/LaunchAgents/in.getkriya.one.assistant.plist and booted that service out (and ended its tmux server).
// 1. Under node:test (NODE_TEST_CONTEXT), kriya-native.sh refuses install/start/restart/stop/uninstall for the real
//    default name "assistant", and on macOS without a KRIYA_LAUNCH_AGENTS_DIR of its own.
// 2. --no-launchd means no launchctl at all: cmd_stop no longer boots out the launchd job of the same name.
// Every run here: a t2-* name, temp data, a temp TMUX_TMPDIR, and a fake launchctl first on PATH (it only logs).

const REPO = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');
const ROOT = tmpDir('upa-tsafe-');
// parallel-safe: mkdtemp (a unique folder each run), under /tmp for a short tmux socket path (macOS: 104 bytes)
const TMUXDIR = fs.mkdtempSync(fs.existsSync('/tmp') ? '/tmp/tsafe-' : path.join(ROOT, 't'));
after(() => fs.rmSync(TMUXDIR, { recursive: true, force: true }));
const BIN = path.join(ROOT, 'bin');
const LOG = path.join(ROOT, 'launchctl.log');
fs.mkdirSync(BIN, { recursive: true });
fs.writeFileSync(path.join(BIN, 'launchctl'), `#!/bin/sh\necho "$*" >> ${JSON.stringify(LOG)}\nexit 0\n`, { mode: 0o755 });
const LA = path.join(ROOT, 'LaunchAgents');
fs.mkdirSync(LA, { recursive: true });
const NAME = `t2-tsafe${process.pid % 100000}`;
const KDIR = path.join(ROOT, 'Kriya');
fs.mkdirSync(path.join(KDIR, NAME), { recursive: true });

const run = (args: string[], extra: Record<string, string | undefined> = {}) => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...process.env, PATH: `${BIN}:${process.env.PATH}`, TMUX_TMPDIR: TMUXDIR, KRIYA_NO_OPEN: '1', XDG_CONFIG_HOME: path.join(ROOT, 'xdg'), ...extra })) if (v !== undefined) env[k] = v;
  fs.rmSync(LOG, { force: true });
  const r = spawnSync('sh', [SCRIPT, ...args, '--data', KDIR, '--app-root', REPO], { encoding: 'utf8', env, timeout: 60_000 });
  return { ...r, launchctl: fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '' };
};

describe('NAT-TESTSAFE1: kriya-native.sh under node:test never reaches this computer\'s own Kriya', () => {
  test('node:test sets NODE_TEST_CONTEXT for this process (what the guard keys on)', () => {
    assert.ok(process.env.NODE_TEST_CONTEXT, 'run with node --test');
  });

  test('macOS: install/start/restart/stop/uninstall refuse without a KRIYA_LAUNCH_AGENTS_DIR of their own', { skip: process.platform !== 'darwin' && 'macOS only' }, () => {
    for (const verb of ['stop', 'restart', 'uninstall']) {
      for (const la of [undefined, path.join(process.env.HOME ?? '', 'Library', 'LaunchAgents')]) {
        const r = run([verb, '--name', NAME, '--no-launchd'], { KRIYA_LAUNCH_AGENTS_DIR: la });
        assert.notEqual(r.status, 0, `${verb} with KRIYA_LAUNCH_AGENTS_DIR=${la ?? '(unset)'} must refuse`);
        assert.match(r.stderr, /refused under node:test/);
        assert.equal(r.launchctl, '', 'no launchctl call at all');
      }
    }
  });

  test('the real default name "assistant" is refused under node:test (checked on the script: never run with it)', () => {
    const src = fs.readFileSync(SCRIPT, 'utf8');
    const fn = src.slice(src.indexOf('refuse_real_instance_in_tests() {'), src.indexOf('\n}\n', src.indexOf('refuse_real_instance_in_tests() {')));
    assert.match(fn, /NODE_TEST_CONTEXT/);
    assert.match(fn, /\[ "\$NAME" = assistant \]/);
    assert.match(src, /install\|start\|restart\|stop\|uninstall\) refuse_real_instance_in_tests ;;/);
  });

  test('stop --no-launchd: no launchctl bootout, even when a plist of that name is there', () => {
    fs.writeFileSync(path.join(LA, `in.getkriya.one.${NAME}.plist`), '<plist/>');
    try {
      const r = run(['stop', '--name', NAME, '--no-launchd'], { KRIYA_LAUNCH_AGENTS_DIR: LA, KRIYA_NATIVE_OS: 'Darwin' });
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.launchctl, /bootout/, r.launchctl);
      // without --no-launchd it still stops the launchd job (to the fake launchctl)
      const r2 = run(['stop', '--name', NAME], { KRIYA_LAUNCH_AGENTS_DIR: LA, KRIYA_NATIVE_OS: 'Darwin' });
      assert.equal(r2.status, 0, r2.stderr);
      assert.match(r2.launchctl, new RegExp(`bootout gui/\\d+/in\\.getkriya\\.one\\.${NAME}`));
    } finally {
      fs.rmSync(path.join(LA, `in.getkriya.one.${NAME}.plist`), { force: true });
    }
  });
});
