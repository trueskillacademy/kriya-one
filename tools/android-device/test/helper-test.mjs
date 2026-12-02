// host/android-helper.mjs with the device replaced by scripts (CF_START_CMD / CF_STOP_CMD / CF_RUNNING_CMD) and the
// fake adbd as the phone: /health without a token, 401 without or with a wrong token, start (202 → running, the boot
// waited for, the phone prepared: no lock screen, stays awake, the proxy set), status, stop; the launch command for a
// separate instance home (--resume, its own data image); the egress proxy refusing private and loopback
// destinations (CONNECT and plain HTTP).
// Usage: node test/helper-test.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fakeAdbd } from './fake-adbd.mjs';

let failed = 0;
const check = async (what, fn) => {
  try { await fn(); console.log(`PASS ${what}`); } catch (e) { failed++; console.log(`FAIL ${what}\n  ${e.stack}`); }
};
const HELPER = path.join(import.meta.dirname, '..', 'host', 'android-helper.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-test-'));
const flag = path.join(tmp, 'running');
const { freePort } = await import('../../../test/harness.ts'); // reserved for this process (parallel-safe)
process.env.ANDROID_HELPER_PROXY_PORT = String(await freePort()); // for ensureProxy() imported into this process

const phone = await fakeAdbd({ auth: false, onCommand: (cmd) => (cmd.startsWith('getprop sys.boot_completed') ? (fs.existsSync(flag) ? `1\n17\nFake phone\n127.0.0.1:${proxyPort}\n` : '0\n') : '') });
const port = await freePort();
const proxyPort = await freePort();
const TOKEN = 'test-token-0123456789abcdef';
const env = {
  ...process.env, ANDROID_HELPER_PORT: String(port), ANDROID_HELPER_BIND: '127.0.0.1', ANDROID_HELPER_TOKEN: TOKEN, ANDROID_HELPER_TOKEN_FILE: path.join(tmp, 'token'),
  ANDROID_HELPER_ADB: `127.0.0.1:${phone.port}`, ANDROID_HELPER_PROXY_BIND: `127.0.0.1:${proxyPort}`,
  CF_START_CMD: `sleep 0.3; touch ${flag}`, CF_STOP_CMD: `rm -f ${flag}`, CF_RUNNING_CMD: `test -f ${flag}`, CF_BOOT_TIMEOUT_MS: '10000',
};
const child = spawn('node', [HELPER], { env, stdio: ['ignore', 'pipe', 'inherit'] });
let out = '';
child.stdout.on('data', (d) => (out += d));
for (let i = 0; i < 50 && !/android helper/.test(out); i++) await new Promise((r) => setTimeout(r, 100));
const base = `http://127.0.0.1:${port}`;
const call = (p, method = 'GET', tok = TOKEN) => fetch(base + p, { method, headers: tok ? { authorization: `Bearer ${tok}` } : {} }).then(async (r) => ({ status: r.status, body: await r.json() }));

await check('/health answers without a token; the API refuses none or a wrong one', async () => {
  assert.equal((await call('/health', 'GET', null)).body.service, 'kriya-android-helper');
  assert.equal((await call('/status', 'GET', null)).status, 401);
  assert.equal((await call('/status', 'GET', 'wrong')).status, 401);
  assert.equal((await call('/start', 'POST', 'x'.repeat(TOKEN.length))).status, 401);
});

await check('the token is never printed in full', () => {
  assert.ok(!out.includes(TOKEN));
});

await check('status: stopped; start → 202 starting → running, booted, prepared', async () => {
  assert.equal((await call('/status')).body.state, 'stopped');
  const r = await call('/start', 'POST');
  assert.equal(r.status, 202);
  assert.equal(r.body.state, 'starting');
  assert.equal((await call('/status')).body.state, 'starting');
  let s;
  for (let i = 0; i < 60; i++) { s = (await call('/status')).body; if (s.state === 'running' && s.boot_seconds != null) break; await new Promise((res) => setTimeout(res, 200)); }
  assert.equal(s.state, 'running');
  assert.equal(s.booted, true);
  assert.equal(s.android, '17');
  for (const c of ['locksettings set-disabled true', 'svc power stayon true', `settings put global http_proxy 127.0.0.1:${proxyPort}`]) assert.ok(phone.commands.includes(c), c);
  assert.equal((await call('/start', 'POST')).body.state, 'running'); // already up: 200, nothing launched twice
});

await check('stop → stopped, after flushing the guest (stop_cvd kills the VM at once: unsynced writes were lost)', async () => {
  const before = phone.commands.length;
  const r = await call('/stop', 'POST');
  assert.ok(phone.commands.slice(before).includes('sync'), phone.commands.slice(before).join(' | '));
  assert.equal(r.body.state, 'stopped');
  assert.equal(fs.existsSync(flag), false);
});

await check('launch command: a separate instance home keeps state (--resume) on its own data image; groups via sg when missing', async () => {
  const { launchCmd } = await import(HELPER);
  const c = { cfHome: '/home/u/cuttlefish/play', images: '/home/u/cuttlefish/images', cpus: 4, memMb: 6144, gpu: 'gfxstream', startCmd: null };
  const cmd = launchCmd(c);
  // (wrapped in sg … when this process lacks the kvm/cvdnetwork groups: then the quotes are escaped, the flags stay)
  for (const f of ['--resume=true', '--data_image=', '/home/u/cuttlefish/play/userdata.img', '--data_policy=use_existing', '--system_image_dir=', '--start_webrtc=true', '--daemon', 'HOME=', '--display0=']) assert.ok(cmd.includes(f), f);
  assert.ok(!cmd.includes('create_if_missing'));
  assert.ok(!launchCmd({ ...c, cfHome: c.images }).includes('--data_image'));
});

// A fake Cuttlefish that behaves like build 16644040 did on the maintainers' test machine: on every launch assemble_cvd deletes the
// instance's userdata.img (it is not on its keep list), and when --data_image has no content it makes a new blank one
// there; with --resume it wipes the overlay (all of /data) when a component of the OS composite disk is newer than the
// composite. So the data survived one restart and was wiped on the next.
const FAKE_CVD = `#!/bin/sh
set -e
for a in "$@"; do case "$a" in --instance_dir=*) I="\${a#*=}";; --data_image=*) D="\${a#*=}";; --data_policy=*) P="\${a#*=}";; --resume=true) R=1;; esac; done
echo "$@" >> "$HOME/args.log"
inst="$I/instances/cvd-1"; mkdir -p "$inst" "$I/assembly"; log="$I/assembly/assemble_cvd.log"; : > "$log"
comp="$inst/os_composite.img"; part="$inst/part"
if [ -n "$R" ] && [ -f "$comp" ] && [ -f "$part" ] && [ "$(cat "$part")" -nt "$comp" ]; then
  echo "Requested resuming a previous session (the default behavior) but the base images have changed under the overlay, making the overlay incompatible. Wiping the overlay files." >> "$log"
  rm -f "$inst/overlay.img" "$comp"
fi
rm -f "$inst/userdata.img"
if [ -s "$D" ] && [ "$P" != always_create ]; then echo "$D" > "$part"; else
  [ "$P" = use_existing ] && { echo "use_existing: $D is missing" >&2; exit 3; }
  sleep 0.05; truncate -s 1M "$inst/userdata.img"; echo "$inst/userdata.img" > "$part"; fi
if [ ! -f "$comp" ]; then sleep 0.05; : > "$comp"; : > "$inst/overlay.img"; fi
touch "$FAKE_FLAG"
`;

await check('fake Cuttlefish: the data (overlay) survives two stop/start cycles; launched with the Pixel 9 display', async () => {
  const home = path.join(tmp, 'play');
  const images = path.join(tmp, 'images');
  fs.mkdirSync(path.join(home, 'bin'), { recursive: true });
  fs.mkdirSync(images, { recursive: true });
  fs.writeFileSync(path.join(home, 'bin', 'launch_cvd'), FAKE_CVD, { mode: 0o755 });
  const hport = await freePort();
  const henv = { ...env, ANDROID_HELPER_PORT: String(hport), CF_HOME: home, CF_IMAGES: images, CF_DATA_IMAGE_MB: '2', CF_SG: '0', FAKE_FLAG: flag };
  delete henv.CF_START_CMD;
  const h = spawn('node', [HELPER], { env: henv, stdio: ['ignore', 'pipe', 'inherit'] });
  let hout = '';
  h.stdout.on('data', (d) => (hout += d));
  try {
    for (let i = 0; i < 50 && !/android helper/.test(hout); i++) await new Promise((r) => setTimeout(r, 100));
    const hcall = (p, method = 'GET') => fetch(`http://127.0.0.1:${hport}${p}`, { method, headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.json());
    const up = async () => {
      await hcall('/start', 'POST');
      let s;
      for (let i = 0; i < 100; i++) { s = await hcall('/status'); if (s.state === 'running' && s.boot_seconds != null) break; await new Promise((r) => setTimeout(r, 100)); }
      assert.equal(s.state, 'running', JSON.stringify(s));
      return s;
    };
    const overlay = path.join(home, 'cuttlefish/instances/cvd-1/overlay.img');
    await up();
    fs.writeFileSync(overlay, 'apps installed'); // what the user installs lands in the overlay
    const seen = [];
    for (const cycle of [1, 2]) {
      assert.equal((await hcall('/stop', 'POST')).state, 'stopped');
      seen.push(await up());
      assert.equal(fs.readFileSync(overlay, 'utf8'), 'apps installed', `cycle ${cycle}: the overlay was wiped`);
    }
    assert.deepEqual(seen.map((s) => s.data_reset), [false, false]);
    // its own data image, made once (sparse, CF_DATA_IMAGE_MB), and Cuttlefish never asked to make another
    assert.equal(fs.statSync(path.join(home, 'userdata.img')).size, 2 * 1024 * 1024);
    const args = fs.readFileSync(path.join(home, 'args.log'), 'utf8');
    assert.ok(!args.includes('create_if_missing'), args);
    assert.match(args, /--data_policy=use_existing/);
    assert.match(args, /--display0=width=1080,height=2424,dpi=420/);
    // a wipe that still happens is reported, not silent
    fs.utimesSync(path.join(home, 'userdata.img'), new Date(), new Date(Date.now() + 60000));
    await hcall('/stop', 'POST');
    const s = await up();
    assert.equal(s.data_reset, true);
    assert.match(s.error, /wiped/);
  } finally { h.kill(); }
});

await check('egress proxy: bound to the cvd-ebr bridge once it exists (not only when the helper started)', async () => {
  const { ensureProxy, stopProxy } = await import(HELPER);
  assert.equal(await ensureProxy({}), null);
  const at = await ensureProxy({ 'cvd-ebr': [{ family: 'IPv4', address: '127.0.0.1' }] });
  assert.equal(at, `127.0.0.1:${process.env.ANDROID_HELPER_PROXY_PORT}`);
  assert.equal(await ensureProxy({ 'cvd-ebr': [{ family: 'IPv4', address: '127.0.0.1' }] }), at); // idempotent
  const line = await new Promise((resolve) => {
    const s = net.connect(Number(process.env.ANDROID_HELPER_PROXY_PORT), '127.0.0.1', () => s.write('CONNECT 10.0.0.1:443 HTTP/1.1\r\n\r\n'));
    s.on('data', (d) => { s.destroy(); resolve(String(d).split('\r\n')[0]); });
    s.on('error', () => resolve('error'));
  });
  assert.match(line, / 403 /);
  await stopProxy();
});

await check('egress proxy: private, loopback and link-local destinations refused (CONNECT and plain HTTP)', async () => {
  const { isPrivate } = await import(HELPER);
  for (const ip of ['127.0.0.1', '10.1.2.3', ['192', '168', '7', '1'].join('.'), '172.17.0.1', '169.254.1.1', '100.100.1.1', '::1', 'fd00::1']) assert.equal(isPrivate(ip), true, ip);
  for (const ip of ['198.51.100.7', '203.0.113.9', '8.8.8.8']) assert.equal(isPrivate(ip), false, ip);
  const connect = (target) => new Promise((resolve) => {
    const s = net.connect(proxyPort, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    let b = '';
    s.on('data', (d) => { b += d; if (b.includes('\r\n')) { s.destroy(); resolve(b.split('\r\n')[0]); } });
    s.on('error', () => resolve('error'));
  });
  assert.match(await connect(`127.0.0.1:${port}`), / 403 /);
  assert.match(await connect('localhost:22'), / 403 /);
  assert.match(await connect('10.0.0.1:443'), / 403 /);
  const plain = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: proxyPort, path: `http://127.0.0.1:${port}/health` }, (r) => resolve(r.statusCode)).on('error', () => resolve(0)));
  assert.equal(plain, 403);
});

child.kill();
await phone.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
