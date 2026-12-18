// NAT-TESTSAFE3 (0.5.7 RC, real-Mac run): native-macos "WIN-APP1" ran the packaged kriya-launcher with
// KRIYA_ONE_NAME=assistant and no KRIYA_LAUNCH_AGENTS_DIR. The launcher's sync_launch_agent_plist had no test guard
// (NAT-TESTSAFE1 guarded kriya-native.sh only): it rewrote the founder's real
// ~/Library/LaunchAgents/in.getkriya.one.assistant.plist to point at a temp bundle, and his real server crash-looped.
// Now the launcher refuses under node:test exactly as kriya-native.sh does: the real default name "assistant", and on
// macOS a LaunchAgents folder that is not the test's own. Here HOME is a temp folder too (with a sentinel plist), and
// launchctl is a fake first on PATH that only logs, so even the unguarded launcher touches nothing real.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-tsafe3-');
const SENTINEL = '<plist>the computer\'s own Kriya: never touched by a test</plist>\n';

describe('NAT-TESTSAFE3: the packaged kriya-launcher under node:test never reaches this computer\'s own Kriya', () => {
  const out = path.join(ROOT, 'pkg');
  const pkg = spawnSync('bash', [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', out, '--arch', 'arm64', '--no-electron', '--no-node-bundle', '--no-node-modules', '--no-tar', '--no-dmg'], { encoding: 'utf8', timeout: 60_000 });
  const launcher = path.join(out, 'Kriya One.app', 'Contents', 'Resources', 'kriya-launcher');
  const home = path.join(ROOT, 'home');
  const realLA = path.join(home, 'Library', 'LaunchAgents');
  const bin = path.join(ROOT, 'bin');
  const log = path.join(ROOT, 'launchctl.log');
  fs.mkdirSync(realLA, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'launchctl'), `#!/bin/sh\necho "$*" >> ${JSON.stringify(log)}\nexit 0\n`, { mode: 0o755 });
  const run = (name: string, args: string[], extra: Record<string, string> = {}) => {
    fs.writeFileSync(path.join(realLA, `in.getkriya.one.${name}.plist`), SENTINEL);
    fs.rmSync(log, { force: true });
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, KRIYA_DIR: path.join(ROOT, 'Kriya'), KRIYA_ONE_NAME: name, KRIYA_NO_OPEN: '1', ...extra })) if (v !== undefined) env[k] = v;
    delete env.KRIYA_LAUNCH_AGENTS_DIR;
    Object.assign(env, extra);
    const r = spawnSync('sh', [launcher, ...args], { encoding: 'utf8', env, timeout: 60_000 });
    return { ...r, plist: fs.readFileSync(path.join(realLA, `in.getkriya.one.${name}.plist`), 'utf8'), launchctl: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
  };

  test('the packager builds the bundle', () => assert.equal(pkg.status, 0, pkg.stderr));

  for (const args of [[], ['--restart']]) {
    test(`kriya-launcher ${args.join(' ') || '(start)'} with the real name "assistant": refused, its plist untouched, no launchctl`, () => {
      assert.ok(process.env.NODE_TEST_CONTEXT, 'run with node --test');
      const r = run('assistant', args);
      assert.notEqual(r.status, 0, r.stderr);
      assert.match(r.stderr, /refused under node:test/);
      assert.equal(r.plist, SENTINEL);
      assert.equal(r.launchctl, '');
    });

    test(`kriya-launcher ${args.join(' ') || '(start)'} on macOS (a t2-* name) without a KRIYA_LAUNCH_AGENTS_DIR of its own: refused, plist untouched`, () => {
      const name = 't2-tsafe3';
      for (const la of [undefined, realLA]) {
        const r = run(name, args, { KRIYA_NATIVE_OS: 'Darwin', ...(la ? { KRIYA_LAUNCH_AGENTS_DIR: la } : {}) });
        assert.notEqual(r.status, 0, `KRIYA_LAUNCH_AGENTS_DIR=${la ?? '(unset)'}: ${r.stderr}`);
        assert.match(r.stderr, /refused under node:test/);
        assert.equal(r.plist, SENTINEL);
        assert.equal(r.launchctl, '');
      }
    });
  }

  test('the guard runs before anything reads or writes a plist (the script order)', () => {
    const src = fs.readFileSync(launcher, 'utf8');
    const guard = src.indexOf('refused under node:test');
    assert.ok(guard > 0, 'the launcher has the guard');
    assert.ok(guard < src.indexOf('sync_launch_agent_plist() {'), 'before sync_launch_agent_plist');
    assert.ok(guard < src.indexOf('restart_backend() {'), 'before the restart (launchctl kickstart, kriya-native.sh)');
    assert.ok(guard < src.indexOf('--pick-port'), 'before anything runs from the bundle');
  });
});
