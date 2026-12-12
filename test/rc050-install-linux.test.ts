// 0.5.0: the Linux one-liner (deploy/one/install.sh) gets the same guarantees as install-app.sh / install-app.ps1
// (NAT-INST1): HTTPS from the pinned release hosts only (and the channel's own host), no redirect to another host, the
// SHA-256 checked against the release's SHA256SUMS (and latest.json) before anything changes, and an idempotent
// upgrade over a running instance: a reply in progress is waited for, the instance restarts from the new app through
// kriya-native.sh restart (NAT-UPG2: it reinstalls the instance from the new folder, so NAT-LNX1's sandbox-setup
// question is still asked), and the old app comes back if the new one doesn't answer. It also must not take over a
// Kriya One 0.4 (image-based) instance's folder or port (RC-CHECKLIST: native beside a running 0.4.19).
//
// Real: curl, sha256sum, tar, a local HTTPS channel (a self-signed CA in CURL_CA_BUNDLE, test/inst1-channel.ts), the
// script itself. Stand-ins: the app's kriya-native.sh (it logs how it was called and "restarts" a small /healthz server
// with the version of the --app-root it was given).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
import { channel, makeCert } from './inst1-channel.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const SH = path.join(REPO, 'deploy', 'one', 'install.sh');
const ROOT = tmpDir('kriya-rc050-linux-');
const TLS = makeCert(ROOT);
const ARCH = process.arch === 'arm64' ? 'arm64' : 'x64';

const STUB = `#!/bin/sh
# kriya-native.sh stand-in: log the call; install/restart "start" the server from --app-root (its package.json version)
echo "kriya-native $*" >>"$NATIVE_LOG"
cmd=$1; app="" name="" data=""
while [ $# -gt 0 ]; do case "$1" in --app-root) app=$2 ;; --name) name=$2 ;; --data) data=$2 ;; esac; shift; done
case "$cmd" in install|restart)
  [ -f "$app/BROKEN" ] && exit 0
  env="$data/$name/kriya-one.env"   # as save_native_env: kriya-one.env names the app it runs
  [ ! -f "$env" ] || { grep -v '^KRIYA_APP_ROOT=' "$env" >"$env.t"; echo "KRIYA_APP_ROOT=$app" >>"$env.t"; mv "$env.t" "$env"; }
  sed -n 's/.*"version": *"\\([^"]*\\)".*/\\1/p' "$app/package.json" >"$FAKE_VERSION" ;;
esac
`;

function makeRelease(dir: string, version: string, { tamper = false, omit = false, sumsSha = '', broken = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dir, 'src');
  const app = path.join(src, `kriya-one-${version}`);
  fs.mkdirSync(path.join(app, 'server'), { recursive: true });
  fs.mkdirSync(path.join(app, 'deploy', 'one'), { recursive: true });
  fs.writeFileSync(path.join(app, 'server', 'main.ts'), '// app\n');
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'kriya-one', version }));
  fs.writeFileSync(path.join(app, 'deploy', 'one', 'kriya-native.sh'), STUB);
  if (broken) fs.writeFileSync(path.join(app, 'BROKEN'), '');
  const name = `kriya-one-${version}-source.tar.gz`;
  assert.equal(spawnSync('tar', ['-czf', path.join(dir, name), '-C', src, `kriya-one-${version}`]).status, 0);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex');
  if (tamper) fs.appendFileSync(path.join(dir, name), 'x');
  return { name, sha, sumsSha: sumsSha || sha, omit };
}

/** Writes latest.json (asset URL through `route`: ch | same | other) and SHA256SUMS into the release folder. */
function publish(dir: string, base: string, version: string, rel: ReturnType<typeof makeRelease>, route = 'ch') {
  const asset = { url: `${base}/${route}/${rel.name}`, sha256: rel.sha, size: 1 };
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ version, assets: { [`linux-${ARCH}`]: asset } }, null, 2));
  const lj = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'latest.json'))).digest('hex');
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${'1'.repeat(64)}  install-app.sh\n${rel.omit ? '' : `${rel.sumsSha}  ${rel.name}\n`}${lj}  latest.json\n`);
}

let ch: Awaited<ReturnType<typeof channel>>;
let n = 0;
const servers: http.Server[] = [];
before(async () => {
  ch = await channel(path.join(ROOT, 'channel'), TLS);
});
after(() => {
  ch?.close();
  for (const s of servers) s.close();
});

/** One Linux user: HOME, ~/Kriya, a /healthz server standing in for the running instance (when `running`). */
async function machine(opts: { installed?: string; running?: boolean; master?: string; envText?: string; name?: string } = {}) {
  const dir = path.join(ROOT, `m${++n}`);
  const home = path.join(dir, 'home');
  const kdir = path.join(home, 'Kriya');
  fs.mkdirSync(kdir, { recursive: true });
  const fakeVersion = path.join(dir, 'version');
  const masterFile = path.join(dir, 'master');
  fs.writeFileSync(masterFile, opts.master ?? 'idle');
  const port = await freePort(2);
  if (opts.installed) {
    const app = path.join(kdir, 'app', opts.installed);
    fs.mkdirSync(path.join(app, 'server'), { recursive: true });
    fs.mkdirSync(path.join(app, 'deploy', 'one'), { recursive: true });
    fs.writeFileSync(path.join(app, 'server', 'main.ts'), '// old app\n');
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'kriya-one', version: opts.installed }));
    fs.writeFileSync(path.join(app, 'deploy', 'one', 'kriya-native.sh'), STUB);
    fs.symlinkSync(opts.installed, path.join(kdir, 'app', 'current'));
    fs.mkdirSync(path.join(kdir, opts.name ?? 'assistant'), { recursive: true });
    fs.writeFileSync(path.join(kdir, opts.name ?? 'assistant', 'kriya-one.env'), `KRIYA_RUNTIME=native\nKRIYA_APP_ROOT=${app}\nKRIYA_ONE_PORT=${port}\nKRIYA_ONE_BIND=127.0.0.1\n`);
  }
  if (opts.envText !== undefined) {
    fs.mkdirSync(path.join(kdir, opts.name ?? 'assistant'), { recursive: true });
    fs.writeFileSync(path.join(kdir, opts.name ?? 'assistant', 'kriya-one.env'), opts.envText.replaceAll('$PORT', String(port)));
  }
  if (opts.running) {
    fs.writeFileSync(fakeVersion, opts.installed ?? '0.4.19');
    const srv = http.createServer((q, r) => {
      if (q.url !== '/healthz') return void (r.writeHead(404), r.end());
      const master = fs.readFileSync(masterFile, 'utf8').trim();
      fs.appendFileSync(path.join(dir, 'healthz.log'), `${master}\n`);
      r.writeHead(200, { 'content-type': 'application/json' });
      r.end(JSON.stringify({ ok: true, runtime: opts.envText ? 'container' : 'native', version: fs.readFileSync(fakeVersion, 'utf8').trim(), master }));
    });
    await new Promise<void>((res) => srv.listen(port, '127.0.0.1', res));
    servers.push(srv);
  }
  return { dir, home, kdir, port, fakeVersion, masterFile, log: path.join(dir, 'native.log') };
}

function install(m: Awaited<ReturnType<typeof machine>>, args: string[] = [], env: Record<string, string> = {}): Promise<{ status: number | null; out: string; log: string; reqs: string[] }> {
  const copy = path.join(m.dir, 'install.sh'); // as `curl … | sh` runs it: no checkout next to it
  fs.copyFileSync(SH, copy);
  const from = ch.reqs.length;
  return new Promise((res) => {
    const c = spawn('sh', [copy, '--no-open', ...args], {
      env: {
        PATH: process.env.PATH!,
        HOME: m.home,
        NATIVE_LOG: m.log,
        FAKE_VERSION: m.fakeVersion,
        CURL_CA_BUNDLE: TLS.certFile,
        KRIYA_UPDATE_MANIFEST_URL: `${ch.base}/ch/latest.json`,
        KRIYA_NATIVE_OS: 'Linux',
        KRIYA_POLL_S: '0.2',
        KRIYA_HEALTH_TIMEOUT_S: '4',
        ...env,
      },
    });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    c.on('close', (status) => res({ status, out, log: fs.existsSync(m.log) ? fs.readFileSync(m.log, 'utf8') : '', reqs: ch.reqs.slice(from).map((r) => r.url) }));
  });
}

const chDir = () => path.join(ROOT, 'channel');
function release(version: string, opts: Parameters<typeof makeRelease>[2] & { route?: string } = {}) {
  fs.rmSync(chDir(), { recursive: true, force: true });
  const rel = makeRelease(chDir(), version, opts);
  publish(chDir(), ch.base, version, rel, opts.route);
  return rel;
}

test('fresh: latest.json and SHA256SUMS over pinned HTTPS, both checksums agree, unpacked, handed to kriya-native.sh install', async () => {
  const rel = release('0.5.0');
  const m = await machine();
  const r = await install(m, ['--name', 'work']);
  assert.equal(r.status, 0, r.out);
  const app = path.join(m.kdir, 'app', '0.5.0');
  assert.ok(fs.existsSync(path.join(app, 'server', 'main.ts')));
  assert.equal(fs.readlinkSync(path.join(m.kdir, 'app', 'current')), '0.5.0');
  assert.match(r.log, new RegExp(`^kriya-native install --name work --data ${m.kdir} --app-root ${app} --port \\d+ --no-open$`, 'm'));
  assert.ok(r.reqs.includes('/ch/SHA256SUMS'), 'SHA256SUMS was read');
  assert.ok(r.reqs.indexOf('/ch/SHA256SUMS') < r.reqs.indexOf(`/ch/${rel.name}`), 'SHA256SUMS is read before the app is downloaded');
  assert.match(r.out, /SHA256SUMS/);
});

test('tampered download: refused after the SHA-256 check, nothing installed, kriya-native.sh never runs', async () => {
  release('0.5.0', { tamper: true });
  const m = await machine();
  const r = await install(m);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /SHA-256 doesn't match/);
  assert.equal(r.log, '');
  assert.ok(!fs.existsSync(path.join(m.kdir, 'app', '0.5.0')));
  assert.ok(!fs.existsSync(path.join(m.kdir, 'app', 'current')));
});

test('SHA256SUMS without the app, or disagreeing with latest.json: stops before downloading the app', async () => {
  for (const opts of [{ omit: true }, { sumsSha: 'f'.repeat(64) }]) {
    const rel = release('0.5.0', opts);
    const m = await machine();
    const r = await install(m);
    assert.notEqual(r.status, 0, JSON.stringify(opts));
    assert.match(r.out, /SHA256SUMS/);
    assert.ok(!r.reqs.includes(`/ch/${rel.name}`), 'the app was never downloaded');
    assert.equal(r.log, '');
  }
});

test('redirects: one on the same host is followed; one to another (non-pinned) host is refused; plain http is refused', async () => {
  release('0.5.0', { route: 'same' });
  const ok = await install(await machine());
  assert.equal(ok.status, 0, ok.out);
  release('0.5.0', { route: 'other' });
  const m = await machine();
  const bad = await install(m);
  assert.notEqual(bad.status, 0);
  assert.match(bad.out, /refused https:\/\/localhost:\d+\/ch\/kriya-one-0\.5\.0-source\.tar\.gz/);
  assert.equal(bad.log, '');
  const http1 = await install(await machine(), [], { KRIYA_UPDATE_MANIFEST_URL: 'http://downloads.example.test/latest.json' });
  assert.notEqual(http1.status, 0);
  assert.match(http1.out, /refused http:\/\/downloads\.example\.test/);
});

test('upgrade over a running instance: waits for the reply, restarts through kriya-native.sh restart from the new app, checks the new version', async () => {
  release('0.5.0');
  const m = await machine({ installed: '0.4.20', running: true, master: 'working' });
  setTimeout(() => fs.writeFileSync(m.masterFile, 'idle'), 1500);
  const r = await install(m);
  assert.equal(r.status, 0, r.out);
  const app = path.join(m.kdir, 'app', '0.5.0');
  assert.match(r.out, /Waiting for the assistant to finish its reply/);
  assert.match(r.log, new RegExp(`^kriya-native restart --name assistant --data ${m.kdir} --app-root ${app}$`, 'm'));
  assert.doesNotMatch(r.log, /^kriya-native install/m, 'a running instance is restarted (NAT-UPG2), not left on the old build');
  assert.equal(fs.readFileSync(m.fakeVersion, 'utf8').trim(), '0.5.0');
  assert.equal(fs.readlinkSync(path.join(m.kdir, 'app', 'current')), '0.5.0');
  assert.ok(fs.existsSync(path.join(m.kdir, 'app', '0.4.20', 'server', 'main.ts')), 'the old app is kept (the backend updater rolls back to it)');
  assert.match(r.out, /Kriya One 0\.5\.0 is installed and running/);
});

test('idempotent: the same version installed and running: nothing is downloaded, nothing restarts', async () => {
  release('0.5.0');
  const m = await machine({ installed: '0.4.20', running: true });
  assert.equal((await install(m)).status, 0);
  fs.writeFileSync(m.log, '');
  const again = await install(m);
  assert.equal(again.status, 0, again.out);
  assert.match(again.out, /Kriya One 0\.5\.0 is already installed and running/);
  assert.equal(again.log, '', 'kriya-native.sh not called');
  assert.ok(!again.reqs.some((u) => u.endsWith('.tar.gz')), 'no download');
});

test('the new version does not answer: the old app comes back and is restarted, and the user is told', async () => {
  release('0.5.0', { broken: true });
  const m = await machine({ installed: '0.4.20', running: true });
  const r = await install(m);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /Kriya One 0\.5\.0 didn't start .*The previous version \(0\.4\.20\) is back; your data was not touched/s);
  assert.match(r.log, new RegExp(`^kriya-native restart --name assistant --data ${m.kdir} --app-root ${path.join(m.kdir, 'app', '0.4.20')}$`, 'm'));
  assert.equal(fs.readlinkSync(path.join(m.kdir, 'app', 'current')), '0.4.20');
  assert.equal(fs.readFileSync(m.fakeVersion, 'utf8').trim(), '0.4.20');
});

const OLD_ENV = 'KRIYA_ONE_NAME=assistant\nKRIYA_ONE_PORT=$PORT\nKRIYA_ONE_CANVAS_PORT=8910\nKRIYA_ONE_IMAGE=ghcr.io/trueskillacademy/kriya-one:0.4.19\nKRIYA_DIR=/home/u/Kriya\n';

test('a Kriya One 0.4 (image-based) instance of that name: refused before anything is downloaded or written', async () => {
  release('0.5.0');
  const m = await machine({ envText: OLD_ENV, running: true });
  const before = fs.readFileSync(path.join(m.kdir, 'assistant', 'kriya-one.env'), 'utf8');
  const r = await install(m);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /belongs to Kriya One 0\.4/);
  assert.match(r.out, /--name/);
  assert.equal(r.log, '');
  assert.deepEqual(r.reqs, [], 'nothing downloaded');
  assert.equal(fs.readFileSync(path.join(m.kdir, 'assistant', 'kriya-one.env'), 'utf8'), before, 'its kriya-one.env is untouched');
});

test('beside a Kriya One 0.4 instance, another name gets its own port, never the one the 0.4 instance saved (even when stopped)', async () => {
  release('0.5.0');
  const m = await machine({ envText: OLD_ENV.replace('$PORT', '8810') });
  const r = await install(m, ['--name', 'kriya']);
  assert.equal(r.status, 0, r.out);
  const port = Number(/--port (\d+)/.exec(r.log)![1]);
  assert.notEqual(port, 8810);
  assert.notEqual(port, 8910);
});
