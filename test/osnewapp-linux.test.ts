import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { writePng } from '../server/osnewappicon.ts';
import { appEnv, needsHere } from '../server/osshellneeds.ts';
import { tmpDir } from './harness.ts';

// A native app on Linux from the real program, through Kriya's own code, on a screen nobody sees: made, opened from the
// app menu's entry, changed while it is open, opened again with what was saved in it, removed.
//   KRIYA_SHELL_DIST=<folder with the built program> node --test test/osnewapp-linux.test.ts
// Needs Xvfb, xdotool and dbus-daemon (native-shell/build-linux.sh --try has them). APP_SHOTS=<folder> keeps pictures.

const DIST = process.env.KRIYA_SHELL_DIST;
const FILE = `kriya-app-shell-linux-${process.arch}`;
const skip = process.platform !== 'linux' || !DIST ? 'needs Linux and KRIYA_SHELL_DIST' : false;
const until = async <T>(f: () => T | null | undefined | false, what: string, ms = 15_000): Promise<T> => {
  for (const t = Date.now(); Date.now() - t < ms; await new Promise((r) => setTimeout(r, 50))) {
    const v = f();
    if (v) return v;
  }
  throw new Error(`never: ${what}`);
};

test('made, opened, changed, opened again with its data, removed', { skip, timeout: 90_000 }, async () => {
  assert.equal(needsHere(), null);
  const { fakeNewApp } = await import('./osnewapp-fake.ts');
  const { screen, saved } = await import('../native-shell/try/screen.mjs' as any);
  const f = await fakeNewApp({ home: tmpDir('newapp größe $x '), system: 'linux', real: DIST, realFile: FILE });
  const home = path.join(f.HOME, 'home');
  fs.mkdirSync(home, { recursive: true });
  const s = await screen(home);
  const running: (ChildProcess & { log: string })[] = [];
  const begin = (file: string, args: string[], env: NodeJS.ProcessEnv) => {
    const c = Object.assign(spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'] }), { log: '' });
    for (const o of [c.stdout!, c.stderr!]) o.on('data', (d) => (c.log += d));
    running.push(c);
    return c;
  };
  // As on a computer where Kriya is a service: the session's screen comes from systemd, Kriya's own keys stay out.
  const { DISPLAY, ...service } = { ...s.env, UPA_TOKEN: 'secret' } as Record<string, string>;
  const env = () => appEnv({ platform: 'linux', env: service, run: () => `DISPLAY=${DISPLAY}\n` });
  f.newapp._setDeps({ env, start: (file, args, e) => void begin(file, args, e!) });
  const shot = (name: string) => process.env.APP_SHOTS && s.shot(path.join(process.env.APP_SHOTS, `${name}.png`));
  const exit = async (c: ChildProcess) => c.exitCode ?? c.signalCode ?? (await new Promise((r) => c.once('exit', r)));
  const windows = (name: string) => { try { return s.xdo('search', '--onlyvisible', '--name', `^${name}$`); } catch { return ''; } };
  const js = (version: number) => `const n = Number(localStorage.getItem('opened') ?? 0) + 1; localStorage.setItem('opened', n); localStorage.setItem('seen', 'version ${version}, opened ' + n); document.querySelector('h1').textContent = localStorage.getItem('seen');`;
  const all = (d: string): string[] => fs.readdirSync(d, { recursive: true }).map(String).filter((x) => /glue-timer/.test(x));
  try {
    // made
    await f.call('parts/get', { id: 'base' });
    await until(() => f.parts.have(), 'the program is there');
    const png = `data:image/png;base64,${writePng({ size: 256, data: Buffer.from(Array.from({ length: 256 * 256 }, () => [40, 130, 90, 255]).flat()) }).toString('base64')}`;
    const made = await f.call('create', { kind: 'native', name: 'Glue timer', want: 'A large timer for glue and paint.', icon: { glyph: 'box', colour: 'sea', png } });
    assert.equal(made.status, 200, JSON.stringify(made));
    const id = made.app.id;
    await f.until(id, 'building');
    const folder = f.job.last().a.folder;
    fs.mkdirSync(path.join(folder, 'web'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'web', 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="a.css"><h1></h1><script src="a.js"></script>');
    fs.writeFileSync(path.join(folder, 'web', 'a.css'), 'body { font: 24px sans-serif; background: #eef6f1; padding: 30px }');
    fs.writeFileSync(path.join(folder, 'web', 'a.js'), js(1));
    fs.writeFileSync(path.join(folder, 'native.json'), '{"permissions":["files"],"window":{"width":520,"height":320}}');
    f.job.end('done');
    const a = await f.until(id, 'ready', 'failed');
    assert.deepEqual([a.state, a.why], ['ready', null]);
    const data = path.join(home, '.local/share/one.kriya.app.glue-timer');
    const program = path.join(home, '.local/share/kriya-apps/glue-timer');
    const entry = path.join(home, '.local/share/applications/one.kriya.app.glue-timer.desktop');
    const check = spawnSync('desktop-file-validate', [entry], { encoding: 'utf8' });
    if (!check.error) assert.equal(`${check.stdout}${check.stderr}`.trim(), '');

    // opened by Kriya
    assert.equal((await f.call('open', { id })).status, 200);
    const first = running[0]!;
    await until(() => windows('Glue timer'), `its window; ${first.log}`);
    await until(() => saved(data, 'seen') === 'version 1, opened 1', 'the page ran');
    assert.doesNotMatch(fs.readFileSync(`/proc/${first.pid}/environ`, 'utf8'), /UPA_TOKEN|secret/);
    await new Promise((r) => setTimeout(r, 400));
    shot('1-made');

    // changed while it is open: as the chat does it, another worker
    fs.writeFileSync(path.join(folder, 'web', 'a.js'), js(2));
    f.store.update((x: any) => void x.workers.push({ ...x.workers[0], id: 'wlater', folder, status: 'working', result: null, finishedAt: null }));
    f.workers.finish('wlater', { status: 'done', summary: 'ok' } as any);
    await until(() => fs.readFileSync(path.join(program, 'app/web/a.js'), 'utf8') === js(2), 'the change is in the program');
    assert.equal(first.exitCode, null, 'the open one goes on');
    first.kill();
    await exit(first);

    // opened again, this time as from the app menu: what was saved is there
    const gio = spawnSync('gio', ['help', 'launch']).status === 0;
    if (gio) execFileSync('gio', ['launch', entry], { env: env()!, stdio: 'ignore' });
    else await f.call('open', { id });
    await until(() => saved(data, 'seen') === 'version 2, opened 2', 'the new version with the old data');
    await new Promise((r) => setTimeout(r, 400));
    shot('2-changed');

    // removed: not while it is open
    const open = (await f.call('uninstall', { id }));
    assert.deepEqual([open.status, open.code], [409, 'running']);
    const pid = s.xdo('search', '--onlyvisible', '--name', '^Glue timer$', 'getwindowpid').split('\n')[0];
    process.kill(Number(pid));
    await until(() => !fs.existsSync(`/proc/${pid}`) || /\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')), 'it ended');
    assert.equal((await f.call('uninstall', { id, data: true })).status, 200);
    assert.deepEqual(all(home), [], 'nothing of it is left');
    assert.deepEqual([fs.existsSync(folder), (await f.call('list')).apps.length], [true, 0], 'what it was made from stays with Kriya');
    console.log(`the published file: ${f.published}; from the app menu's entry: ${gio}; entry checked: ${!check.error}; ${execFileSync('sh', ['-c', '. /etc/os-release; echo "$PRETTY_NAME"'], { encoding: 'utf8' }).trim()}`);
  } finally {
    for (const c of running) c.kill('SIGKILL');
    try { process.kill(Number(s.xdo('search', '--name', '^Glue timer$', 'getwindowpid').split('\n')[0]), 'SIGKILL'); } catch {}
    s.stop();
    f.close();
  }
});
