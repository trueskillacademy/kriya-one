// NAT-ORPHAN1 · without a service manager (kriya-native.sh --no-systemd, or no systemd --user / launchd), "Restart
// Kriya" starts a NEW server detached from the PID kriya-native.sh recorded, so `kriya-native.sh stop` (and uninstall
// --purge) left that server running. Now the server writes <instance>/kriya-server.pid at boot when nothing supervises
// it (and the process restarting it writes the helper's / new child's PID at once), and stop ends that one too.
// Gap (b), 18 Dec: `kriya-native.sh restart` when kriya-one.env names app/current (which install.sh had already moved
// to the new app) went straight to start and skipped `npm ci`: the new app (a release tarball has no node_modules)
// started without its dependencies.
//
// Real: kriya-native.sh, scripts/native-start.mjs, the server (this checkout, --no-agents, --unguarded), its Restart
// Kriya route. Gap (b): kriya-native.sh with a stand-in app and a stand-in npm on the PATH that records `npm ci`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { installerPort, tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const NATIVE = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');
const ROOT = tmpDir('kriya-orphan1-');
const HOME = path.join(ROOT, 'home');
const KDIR = path.join(HOME, 'Kriya');
const NAME = 't2-057-orphan';
const INST = path.join(KDIR, NAME);
fs.mkdirSync(HOME, { recursive: true });

const env = (extra: Record<string, string> = {}) => ({
  PATH: process.env.PATH!,
  HOME,
  LANG: 'C.UTF-8',
  KRIYA_NODE_BIN: process.execPath,
  KRIYA_NO_BROWSER_INSTALL: '1',
  KRIYA_NO_OPEN: '1',
  ...extra,
});
const native = (args: string[], extra: Record<string, string> = {}) => spawnSync('sh', [NATIVE, ...args], { env: env(extra), encoding: 'utf8', timeout: 120_000 });
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | null | false | undefined> | T | null | false | undefined, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(250);
  }
  throw new Error(`timed out: ${what}\n${fs.existsSync(path.join(INST, 'logs', 'server.log')) ? fs.readFileSync(path.join(INST, 'logs', 'server.log'), 'utf8').slice(-3000) : ''}`);
}

let port = 0;
const leftovers: number[] = [];
after(() => {
  if (port) native(['stop', '--no-systemd', '--name', NAME, '--data', KDIR, '--app-root', REPO]);
  for (const p of leftovers) if (alive(p)) process.kill(p, 'SIGKILL');
});

describe('NAT-ORPHAN1: a server that restarted itself is stopped by kriya-native.sh stop', () => {
  test('--no-systemd: start, Restart Kriya (a new detached server), stop: no Kriya server is left', async () => {
    port = await installerPort();
    const inst = native(['install', '--no-systemd', '--name', NAME, '--data', KDIR, '--app-root', REPO, '--port', String(port), '--no-agents', '--unguarded', '--no-open']);
    assert.equal(inst.status, 0, inst.stdout + inst.stderr);
    const base = `http://127.0.0.1:${port}`;
    const hz = async () => (await fetch(`${base}/healthz`).then((r) => r.json()).catch(() => null)) as any;
    await until('healthz', hz);
    // Setup (the first-run code from the log), as the panel does: a session cookie and the panel token.
    const code = await until('setup code', () => /setup code: ([A-Z0-9-]+)/.exec(fs.readFileSync(path.join(INST, 'logs', 'server.log'), 'utf8'))?.[1]);
    // (node:http: fetch sets its own Sec-Fetch-Mode, and only a navigation gets the panel token; one per server)
    const panelToken = (page = '/setup', cookie = '') =>
      new Promise<string>((res, rej) =>
        http.get(`${base}${page}`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
          let b = '';
          r.setEncoding('utf8').on('data', (d) => (b += d)).on('end', () => res(/<meta name="upa-panel" content="([\w-]+)">/.exec(b)?.[1] ?? ''));
        }).on('error', rej),
      );
    const token = await panelToken();
    const pw = await fetch(`${base}/api/one/setup/password`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': token }, body: JSON.stringify({ code, password: 'orphan test password' }) });
    assert.equal(pw.status, 200, await pw.text());
    const cookie = pw.headers.get('set-cookie')!.split(';')[0]!;
    const h: Record<string, string> = { cookie, 'x-upa-panel': token, 'content-type': 'application/json' };
    const before = (await (await fetch(`${base}/api/one/restart`, { headers: h })).json()) as any;
    assert.equal(before.how, 'relaunch', 'nothing supervises it: it relaunches itself');
    const launcherPid = Number(fs.readFileSync(path.join(INST, 'kriya-native.pid'), 'utf8'));
    assert.ok(alive(launcherPid));
    // Restart Kriya (Settings): a new server, not a child of the PID kriya-native.sh knows.
    assert.equal((await fetch(`${base}/api/one/restart`, { method: 'POST', headers: h, body: '{}' })).status, 200);
    const after1 = await until('the restarted server', async () => {
      const r = await fetch(`${base}/api/one/restart`, { headers: h }).then((x) => x.json()).catch(() => null);
      return r && r.pid !== before.pid ? r : null;
    });
    leftovers.push(after1.pid);
    assert.ok(!alive(before.pid), 'the first server ended');
    // 0.5.7 integration (the "old cookie got 303 → /setup after Restart Kriya" note): the cookie still signs in after
    // the restart (it is an HMAC of the password, not per process); this instance only set a password and never
    // finished the setup, so "/" sends a signed-in visitor to /setup by design (server/one.ts). Not a lost session:
    // /setup answers 200 with the old cookie, while a visitor without it is sent to /login.
    const nav = (page: string, c = '') =>
      new Promise<{ status: number; location: string }>((res, rej) =>
        http.get(`${base}${page}`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', ...(c ? { cookie: c } : {}) } }, (r) => (r.resume(), res({ status: r.statusCode ?? 0, location: String(r.headers.location ?? '') }))).on('error', rej),
      );
    assert.deepEqual(await nav('/', cookie), { status: 303, location: '/setup' }, 'signed in, setup not finished: the setup');
    assert.equal((await nav('/setup', cookie)).status, 200, 'the old cookie still signs in after Restart Kriya');
    assert.deepEqual(await nav('/setup'), { status: 303, location: '/login' }, 'without it: the sign-in page');
    assert.equal(Number(fs.readFileSync(path.join(INST, 'kriya-server.pid'), 'utf8')), after1.pid, 'the new server wrote kriya-server.pid');
    const stop = native(['stop', '--no-systemd', '--name', NAME, '--data', KDIR, '--app-root', REPO]);
    assert.equal(stop.status, 0, stop.stderr);
    await until('the restarted server stopped', () => !alive(after1.pid));
    assert.equal(await hz(), null, 'nothing answers on the port');
    assert.match(stop.stdout, new RegExp(`stopped the server Kriya restarted by itself \\(pid ${after1.pid}\\)`));
    assert.ok(!fs.existsSync(path.join(INST, 'kriya-server.pid')));
    port = 0;
  });

  test('uninstall --purge after a self-restart: the server is stopped before its folder goes', async () => {
    port = await installerPort();
    const name = 't2-057-orphan2';
    const dir = path.join(KDIR, name);
    const inst = native(['install', '--no-systemd', '--name', name, '--data', KDIR, '--app-root', REPO, '--port', String(port), '--no-agents', '--unguarded', '--no-open']);
    assert.equal(inst.status, 0, inst.stdout + inst.stderr);
    await until('healthz', () => fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.ok).catch(() => false));
    // The server as a self-restart leaves it: its own PID in kriya-server.pid, the launcher's PID gone.
    const serverPid = await until('kriya-server.pid', () => (fs.existsSync(path.join(dir, 'kriya-server.pid')) ? Number(fs.readFileSync(path.join(dir, 'kriya-server.pid'), 'utf8')) : 0));
    leftovers.push(serverPid);
    fs.writeFileSync(path.join(dir, 'kriya-native.pid'), '999999\n');
    const un = native(['uninstall', '--no-systemd', '--purge', '--name', name, '--data', KDIR, '--app-root', REPO]);
    assert.equal(un.status, 0, un.stderr);
    await until('stopped', () => !alive(serverPid), 10_000);
    assert.ok(!fs.existsSync(dir));
    port = 0;
  });
});

describe('gap (b): kriya-native.sh restart installs the new app\'s dependencies when kriya-one.env names app/current', () => {
  test('restart → start: npm ci runs in the new app (no node_modules) before it starts', async () => {
    const kdir = path.join(ROOT, 'b', 'Kriya');
    const name = 't2-057-depsb';
    const inst = path.join(kdir, name);
    const app = path.join(kdir, 'app', '0.5.7');
    fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(app, 'server'), { recursive: true });
    fs.writeFileSync(path.join(app, 'server', 'main.ts'), '// app\n');
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'kriya-one', version: '0.5.7' }));
    fs.writeFileSync(path.join(app, 'package-lock.json'), '{}');
    // native-start.mjs stand-in: answers /healthz only when node_modules is there (as the real app fails without it).
    fs.writeFileSync(path.join(app, 'scripts', 'native-start.mjs'), `import fs from 'node:fs'; import http from 'node:http';
const a = process.argv; const port = Number(a[a.indexOf('--port') + 1]);
if (!fs.existsSync(new URL('../node_modules/.ok', import.meta.url))) { console.error('Cannot find package @modelcontextprotocol/sdk'); process.exit(1); }
const s = http.createServer((q, r) => r.end('{"ok":true,"version":"0.5.7"}')).listen(port, '127.0.0.1');
process.on('SIGTERM', () => { s.close(); process.exit(0); });\n`);
    fs.symlinkSync('0.5.7', path.join(kdir, 'app', 'current'));
    const p = await installerPort();
    fs.mkdirSync(inst, { recursive: true });
    fs.writeFileSync(path.join(inst, 'kriya-one.env'), `KRIYA_RUNTIME=native\nKRIYA_APP_ROOT=${path.join(kdir, 'app', 'current')}\nKRIYA_ONE_NAME=${name}\nKRIYA_ONE_PORT=${p}\nKRIYA_ONE_BIND=127.0.0.1\nKRIYA_DIR=${kdir}\n`);
    const bin = path.join(ROOT, 'b', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    const npmLog = path.join(ROOT, 'b', 'npm.log');
    fs.symlinkSync(process.execPath, path.join(bin, 'node')); // kriya-native.sh puts KRIYA_NODE_BIN's folder first
    fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\necho "npm $* in $(pwd)" >>"${npmLog}"\n[ "$1" = ci ] && mkdir -p node_modules && touch node_modules/.ok\nexit 0\n`, { mode: 0o755 });
    const r = spawnSync('sh', [NATIVE, 'restart', '--no-systemd', '--name', name, '--data', kdir, '--app-root', app], { env: env({ PATH: `${bin}:${process.env.PATH}`, KRIYA_NODE_BIN: path.join(bin, 'node') }), encoding: 'utf8', timeout: 60_000 });
    try {
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(fs.readFileSync(npmLog, 'utf8'), new RegExp(`^npm ci --omit=dev .* in ${app}$`, 'm'));
      assert.ok(fs.existsSync(path.join(app, 'node_modules', '.ok')));
      const hz = await fetch(`http://127.0.0.1:${p}/healthz`).then((x) => x.json());
      assert.equal(hz.version, '0.5.7');
    } finally {
      spawnSync('sh', [NATIVE, 'stop', '--no-systemd', '--name', name, '--data', kdir, '--app-root', app], { env: env(), timeout: 30_000 });
    }
  });
});
