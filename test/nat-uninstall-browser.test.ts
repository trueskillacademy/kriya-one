import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Uninstalling a Kriya One ends the web browser tool's browser of that instance (it is detached, and stayed for ever after
// "uninstall --purge"), and no other: not a second instance's, and nothing that has its old process number by now.
// Stand-ins for browserd.mjs that only wait; no browser, no service manager.

const SH = path.join(import.meta.dirname, '..', 'deploy', 'one', 'kriya-native.sh');
const skip = process.platform === 'win32' ? 'a shell script for Linux and macOS' : false;
const kids: ChildProcess[] = [];
after(() => kids.forEach((c) => c.kill('SIGKILL')));

test('uninstall --purge ends its own tool browser and leaves the others', { skip, timeout: 60_000 }, async () => {
  const home = tmpDir('uninstall-browser');
  const data = path.join(home, 'Kriya');
  const script = path.join(home, 'browserd.mjs');
  fs.writeFileSync(script, 'setInterval(() => {}, 1000);');
  const start = (args: string[]) => {
    const c = spawn(process.execPath, args, { stdio: 'ignore' });
    kids.push(c);
    return c;
  };
  const place = (name: string) => {
    const state = path.join(data, name, 'agent', 'tool-data', 'web-browser');
    fs.mkdirSync(path.join(state, 'browserd'), { recursive: true });
    fs.writeFileSync(path.join(data, name, 'kriya-one.env'), '');
    return { state, named: (pid: number) => fs.writeFileSync(path.join(state, 'browserd', 'browserd.json'), JSON.stringify({ pid, chromePid: 1, exe: 'x' })) };
  };
  const browser = (name: string) => {
    const at = place(name);
    const c = start([script, JSON.stringify({ state: at.state })]);
    at.named(c.pid!);
    return c;
  };
  const uninstall = (name: string) => {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, TMUX_TMPDIR: home, NO_SYSTEMD: '1', NO_LAUNCHD: '1' };
    for (const k of Object.keys(env)) if (/^(UPA_|KRIYA_)/.test(k)) delete env[k];
    const r = spawnSync('sh', [SH, 'uninstall', '--purge', '--name', name, '--data', data, '--no-systemd', '--no-launchd'], { encoding: 'utf8', env, timeout: 30_000 });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(fs.existsSync(path.join(data, name)), false);
  };
  const lives = async (c: ChildProcess) => (await new Promise((r) => setTimeout(r, 100)), c.exitCode === null && c.signalCode === null);
  // `t2-one` is also the beginning of the other's name.
  const mine = browser('t2-one');
  const other = browser('t2-one-more');
  await new Promise((r) => setTimeout(r, 400));
  uninstall('t2-one');
  assert.equal(await lives(mine), false, 'its own browser is ended');
  assert.equal(await lives(other), true, 'a second instance’s browser runs on');
  // The number in the file belongs to something else by now.
  const stranger = start([script, 'something else']);
  place('t2-old').named(stranger.pid!);
  uninstall('t2-old');
  assert.equal(await lives(stranger), true);
});
