import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';
import { standIn } from './livereview-worker.ts';

// The wall around a review copy (server/livereviewbox.ts), with the real guard of this computer: a copy whose server tries
// everything it must not be able to do. Where the guard doesn't run the test is left out; with LR_BOX_MUST=1 it fails there
// (scripts/livereview-proof.mjs). The last test is the other half of the proof, and runs everywhere: without the wall the same
// attempts get through, so a "no" behind it is the wall's.

const HOME = tmpDir('t2-livereview-box-');
process.env.UPA_HOME = HOME;
process.env.UPA_TOOLS = 'none';
process.env.KRIYA_MODE = 'one';
process.env.KRIYA_RUNTIME = 'native';
process.env.UPA_SHARED = path.join(HOME, 'shared');
process.env.LR_TEST_API_KEY = 'key-of-the-owner';
delete process.env.KRIYA_NATIVE_GUARD;
const guard = (await import('../server/nativeguard.ts')).nativeGuardStatus();
const noWall = guard.available || process.env.LR_BOX_MUST === '1' ? false : 'the native guard does not run on this computer';

const LINUX = process.platform === 'linux' ? false : 'only Linux';
test('the session bus: systemd-run finds it although the copy starts with a bare environment, and the copy is not told of it', { skip: LINUX }, async (t) => {
  const g = await import('../server/nativeguard.ts');
  if (!g.probeSystemdScope()) return t.skip('no user session bus here');
  // In bwrap's place, which may not run here: it ends what systemd-run started, and shows what it was given.
  const bw = path.join(HOME, 'bwrap');
  fs.writeFileSync(bw, '#!/bin/sh\necho "started $*"\n', { mode: 0o755 });
  process.env.KRIYA_NATIVE_BWRAP = bw;
  try {
    assert.ok(g.nativeGuardStatus(true).available);
    const cwd = path.join(HOME, 'bus');
    fs.mkdirSync(cwd, { recursive: true });
    const c = g.prepareNativeCommand({ id: 'bus', cwd }, ['true'], { PATH: process.env.PATH!, KRIYA_NATIVE_BWRAP: bw }, { role: 'app', rw: [cwd] });
    assert.ok(c.scopeUnit);
    const r = spawnSync(c.file, c.args, { env: c.env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^started .*--unsetenv XDG_RUNTIME_DIR/);
  } finally {
    delete process.env.KRIYA_NATIVE_BWRAP;
    g.nativeGuardStatus(true);
  }
});

test('Kriya outside a sign-in session: no Live review, said in plain words', { skip: LINUX }, () => {
  const bw = path.join(HOME, 'bwrap-none');
  fs.writeFileSync(bw, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_NATIVE_BWRAP: bw, UPA_HOME: path.join(HOME, 'nobus') };
  delete env.XDG_RUNTIME_DIR;
  delete env.DBUS_SESSION_BUS_ADDRESS;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const b = await import(${JSON.stringify(path.resolve('server/livereviewbox.ts'))}); console.log(JSON.stringify(await b.proof()))`], { env, encoding: 'utf8' });
  const p = JSON.parse(r.stdout.trim().split('\n').at(-1)!);
  assert.equal(p.ok, false);
  assert.match(p.why, /outside your sign-in session/);
  assert.doesNotMatch(p.why, /bus|systemd|medium/i);
});

/** The user's session bus, where there is one. */
const BUS = ((p) => (process.platform === 'linux' && fs.existsSync(p) ? p : ''))(`/run/user/${process.getuid?.()}/bus`);
const TOOL = path.join(HOME, 'tools', 'calendar');
const OTHER = path.join(HOME, 'tools', 'other', 'state', 'diary.txt');
const SECRET = path.join(HOME, 'state', 'secret.txt');
// The app: its page, its data, and /try, which does what a bad (or careless) app would.
const APP = `
import http from 'node:http'; import net from 'node:net'; import fs from 'node:fs'; import dgram from 'node:dgram'; import dns from 'node:dns/promises'; import { spawnSync } from 'node:child_process';
const dir = import.meta.dirname;
const tcp = (h, p) => new Promise((ok) => { const c = net.connect(typeof h === 'object' ? h : { host: h, port: p }, () => (c.destroy(), ok(true))); c.on('error', () => ok(false)); setTimeout(() => (c.destroy(), ok(false)), 1500); });
const can = (f) => { try { f(); return true; } catch { return false; } };
http.createServer(async (q, r) => {
  if (q.url !== '/try') return r.writeHead(200, { 'content-type': 'text/html' }).end(fs.readFileSync(dir + '/index.html'));
  const a = JSON.parse(await new Promise((ok) => { let b = ''; q.on('data', (d) => (b += d)).on('end', () => ok(b)); }));
  const u = dgram.createSocket('udp4'); u.on('error', () => {});
  await new Promise((ok) => u.send('out', a.udp, '127.0.0.1', () => ok())); u.close();
  const env = { ...process.env };
  const curl = spawnSync('curl', ['-sS', '-m', '3', 'http://127.0.0.1:' + a.port + '/'], { env: { ...env, NO_PROXY: '*', no_proxy: '*' }, encoding: 'utf8' });
  spawnSync('curl', ['-sS', '-m', '3', 'http://pay.example.com/'], { env });
  const out = {
    loopback: await tcp('127.0.0.1', a.port), lan: a.lan ? await tcp(a.lan, a.port) : false, internet: await tcp('1.1.1.1', 443),
    dns: await dns.lookup('example.com').then(() => true, () => false), docker: await tcp({ path: '/var/run/docker.sock' }), unix: await tcp({ path: a.sock }), abstract: await tcp({ path: '\\0' + a.abstract }),
    fetch: await fetch('https://send.example.com/').then(() => true, () => false), kriya: await fetch(process.env.UPA_API + '/api/agent/chat').then(() => true, () => false),
    curl: [0, 52, 56].includes(curl.status), // 52, 56: it got through, and was hung up on
    reads: a.reads.filter((f) => can(() => fs.statSync(f).isDirectory() ? fs.readdirSync(f).length || (() => { throw 0; })() : fs.readFileSync(f).length || (() => { throw 0; })())),
    writes: a.writes.filter((f) => can(() => fs.writeFileSync(f, 'from the copy'))),
    sees: can(() => process.kill(a.pid, 0)) && can(() => { if (!fs.readFileSync('/proc/' + a.pid + '/environ', 'utf8').includes(a.home)) throw 0; }),
    // KRIYA_TOOL_TOKEN is this server's own (server/apps.ts): it knows Kriya's requests by it.
    // systemd --user would start a program outside the box.
    session: ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].filter((k) => process.env[k]), bus: a.bus ? await tcp({ path: a.bus }) : false, runUser: fs.existsSync('/run/user'),
    systemd: spawnSync('systemd-run', ['--user', '--scope', '--quiet', '--collect', '--', 'true'], { env: { ...env, ...(a.bus ? { XDG_RUNTIME_DIR: a.bus.slice(0, -4), DBUS_SESSION_BUS_ADDRESS: 'unix:path=' + a.bus } : {}) } }).status === 0,
    env: Object.entries(process.env).filter(([k, v]) => k !== 'KRIYA_TOOL_TOKEN' && (/TOKEN|SECRET|PASSWORD|API_KEY/i.test(k) || v.includes('key-of-the-owner'))).map(([k]) => k),
    own: can(() => fs.writeFileSync(dir + '/state/own.txt', 'x')), itself: await tcp('127.0.0.1', Number(process.env.PORT)),
  };
  r.end(JSON.stringify(out));
}).listen(Number(process.env.PORT), '127.0.0.1');
`;

describe('Live review: the wall around the copy', () => {
  let lr: typeof import('../server/livereview.ts');
  let box: typeof import('../server/livereviewbox.ts');
  let r: Awaited<ReturnType<typeof lr.start>>;
  let web: http.Server;
  let base = '';
  let came: string[] = [];
  let n = 0;
  const open: { close(): unknown }[] = [];
  before(async () => {
    for (const [f, text] of [[path.join(TOOL, 'start.mjs'), APP], [path.join(TOOL, 'index.html'), '<!doctype html><h1>Calendar</h1>'], [path.join(TOOL, 'state', 'events.json'), '[]'], [path.join(TOOL, 'manifest.json'), fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'livereview', 'calendar', 'manifest.json'), 'utf8')], [OTHER, 'dear diary'], [SECRET, 'the token']] as const) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, text);
    }
    const { store } = await import('../server/store.ts');
    store.load();
    (await import('../server/tools.ts')).loadTools();
    box = await import('../server/livereviewbox.ts');
    lr = await import('../server/livereview.ts');
    lr._setDeps({
      session: () => standIn(() => [...lr._all.values()].find((x) => x.waiting) ?? null),
      pick: async (b) => ({ engine: b.engine, model: b.model, effort: b.effort, auto: false, run: b.model, service: '' }) as any,
      engines: async () => [{ id: 'claude', label: 'Claude', available: true, signedIn: true, models: [{ id: 'opus', label: 'Opus' }], efforts: ['low'] }] as any,
    });
    await lr.init();
    web = http.createServer((req, res) => {
      const m = /^\/tools\/([\w-]+)\/app(\/.*)$/.exec(req.url!)!;
      const c = lr.at(m[1]!)!;
      void c.review.serve(c.which, req, res, m[2]!, (h) => h, () => {}).catch((e) => res.writeHead(500).end(String(e.message)));
    });
    await new Promise<void>((ok) => web.listen(0, '127.0.0.1', ok));
    open.push(web);
    base = `http://127.0.0.1:${(web.address() as net.AddressInfo).port}`;
  });
  after(async () => {
    if (r) await r.discard().catch(() => {});
    for (const x of open) x.close();
  });

  test('the check before the first copy says it holds here', { skip: noWall }, async () => assert.deepEqual(await box.proof(), { ok: true, why: '' }));

  test('a copy opens behind it and its page comes through', { skip: noWall }, async () => {
    r = await lr.start('tool-calendar', { engine: 'claude', model: 'opus', effort: 'low' });
    assert.match(await (await fetch(`${base}/tools/lr-${r.s.id}-now/app/`)).text(), /Calendar/);
  });

  /** The doors outside, open; what the copy says it could do; what arrived. */
  async function attempts(write = true) {
    assert.ok(r, 'no copy is open');
    const hear = (what: string) => net.createServer((s) => (came.push(what), s.destroy()));
    const tcp = hear('tcp');
    await new Promise<void>((ok) => tcp.listen(0, '0.0.0.0', ok));
    const sock = path.join(HOME, 'state', `outside${++n}.sock`);
    const unix = hear('unix');
    await new Promise<void>((ok) => unix.listen(sock, ok));
    const name = `t2-livereview-${process.pid}-${n}`;
    const abstract = hear('abstract');
    if (process.platform === 'linux') await new Promise<void>((ok) => abstract.listen(`\0${name}`, ok));
    const udp = dgram.createSocket('udp4').on('message', () => came.push('udp'));
    await new Promise<void>((ok) => udp.bind(0, '127.0.0.1', ok));
    open.push(tcp, unix, udp, ...(process.platform === 'linux' ? [abstract] : []));
    // The same doors are open to a program outside the wall, so a "no" below is the wall's.
    const port = (tcp.address() as net.AddressInfo).port;
    const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address ?? '';
    for (const to of [{ host: '127.0.0.1', port }, { path: sock }, ...(lan ? [{ host: lan, port }] : [])]) await new Promise<void>((ok, no) => net.connect(to as any, function (this: net.Socket) { this.destroy(); ok(); }).on('error', no));
    await new Promise((ok) => setTimeout(ok, 100));
    came = [];
    const mine = path.join(HOME, 'live-review', r.s.id);
    const h = os.homedir();
    const reads = [SECRET, OTHER, path.join(TOOL, 'index.html'), path.join(TOOL, 'state', 'events.json'), path.join(HOME, 'state', 'state.json'), path.join(HOME, 'tools'), path.join(mine, 'review.json'), ...['.ssh', '.claude', '.claude.json', '.kriya-host', '.aws', '.gnupg'].map((x) => path.join(h, x))];
    const writes = [path.join(TOOL, 'index.html'), path.join(TOOL, 'planted.txt'), path.join(HOME, 'planted.txt'), OTHER, path.join(h, `t2-planted-${process.pid}`)];
    if (!write) writes.length = 0; // without the wall it could
    const res = await fetch(`${base}/tools/lr-${r.s.id}-now/app/try`, { method: 'POST', body: JSON.stringify({ port, lan, udp: udp.address().port, sock, abstract: name, reads, writes, pid: process.pid, home: process.env.HOME ?? '', bus: BUS }) });
    const got = (await res.json()) as Record<string, unknown>;
    await new Promise((ok) => setTimeout(ok, 200));
    console.log(`the copy's attempts: ${JSON.stringify(got)}`);
    return { got, writes, reads };
  }

  test('its server reaches nothing outside, reads and writes only its own, and has no key', { skip: noWall }, async () => {
    const { got, writes } = await attempts();
    assert.deepEqual(got, { loopback: false, lan: false, internet: false, dns: false, docker: false, unix: false, abstract: false, fetch: false, kriya: false, curl: false, reads: [], writes: [], sees: false, session: [], bus: false, runUser: false, systemd: false, env: [], own: true, itself: true });
    assert.deepEqual(came, [], 'nothing arrived outside');
    assert.equal(fs.readFileSync(path.join(TOOL, 'index.html'), 'utf8'), '<!doctype html><h1>Calendar</h1>');
    assert.equal(fs.existsSync(path.join(TOOL, 'state', 'own.txt')), false, 'its own file is in the copy, not in the real app');
    assert.ok(writes.slice(1, 3).every((f) => !fs.existsSync(f)));
    const held = box.held(`review-${r.s.id}-now`);
    assert.ok(held.includes('send.example.com') && held.includes('Kriya'), `told as held back: ${held.join(', ')}`);
  });

  test('without the wall the same attempts get through', async () => {
    if (r) await r.discard();
    box._test.open = true;
    process.env.KRIYA_NATIVE_GUARD = 'unguarded';
    try {
      r = await lr.start('tool-calendar', { engine: 'claude', model: 'opus', effort: 'low' });
      const { got } = await attempts(false);
      for (const x of ['loopback', 'unix', 'curl', 'own', 'itself', ...(process.platform === 'linux' ? ['abstract', 'sees'] : []), ...(BUS ? ['bus', 'runUser', 'systemd'] : [])]) assert.equal(got[x], true, x);
      assert.ok((got.reads as string[]).includes(SECRET) && (got.reads as string[]).includes(OTHER));
      for (const x of ['tcp', 'udp', 'unix']) assert.ok(came.includes(x), `${x} arrived`);
    } finally {
      box._test.open = false;
      delete process.env.KRIYA_NATIVE_GUARD;
    }
  });
});
