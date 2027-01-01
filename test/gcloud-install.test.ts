import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { sdk, tarGz, zip, type Entry } from './gcloud-archives.ts';
import { tmpDir } from './harness.ts';

// The Google Cloud CLI on demand (server/gcloudtool.ts): pinned size and SHA-256, unpacked in Node into a staging
// folder, checked, renamed into place. Whatever goes wrong, nothing half done stays and an older copy goes on working.

const ROOT = tmpDir('gcloud-install-');
process.env.KRIYA_DIR = path.join(ROOT, 'Kriya');
process.env.UPA_HOME = path.join(ROOT, 'upa');
process.env.HOME = path.join(ROOT, 'home');
process.env.KRIYA_RUNTIME = 'native';
delete process.env.UPA_SESSION_USER;
fs.mkdirSync(path.join(process.env.HOME, '.config', 'gcloud'), { recursive: true });
fs.writeFileSync(path.join(process.env.HOME, '.config', 'gcloud', 'credentials.db'), 'the user’s own');

const t = await import('../server/gcloudtool.ts');
const { sha256 } = await import('../server/managedtools.ts');
const { downloads } = await import('../server/downloads.ts');
const { sessionPath } = await import('../server/safeenv.ts');

const TOOLS = path.join(process.env.KRIYA_DIR, 'tools');
const DIR = path.join(TOOLS, 'gcloud');
const STARTER = path.join(process.env.KRIYA_DIR, 'bin', 'gcloud');
const linux = { platform: 'linux', arch: 'x64' } as const;
const skip = process.platform === 'win32' && 'POSIX stand-in';

const serve = (...bodies: (Buffer | Response | Error)[]) => {
  const asked: string[] = [];
  const f = (async (u: string | URL) => {
    asked.push(String(u));
    const b = bodies[Math.min(asked.length, bodies.length) - 1]!;
    if (b instanceof Error) throw b;
    return b instanceof Response ? b : new Response(new Uint8Array(b));
  }) as unknown as typeof fetch;
  return { f, asked };
};
const pinOf = (b: Buffer, name = 'google-cloud-cli-1.0.0-linux-x86_64.tar.gz') => ({ name, size: b.length, sha256: sha256(b) });
const install = (version: string, entries: Entry[] = sdk(version)) => {
  const b = tarGz(entries);
  return t.installGcloud({ ...linux, version, pin: pinOf(b), fetchImpl: serve(b).f });
};
/** Nothing beside the finished folder. */
const clean = () => assert.deepEqual(fs.existsSync(TOOLS) ? fs.readdirSync(TOOLS).filter((n) => n.includes('gcloud') && n !== 'gcloud') : [], []);
const version = () => t.installedVersion(process.env, 'linux');

beforeEach(async () => {
  await t.removeGcloud(process.env, 'linux');
});

test('a pinned, versioned archive for each of the five computers, and none elsewhere', () => {
  assert.deepEqual(Object.keys(t.GCLOUD_PINS).sort(), ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64']);
  for (const p of Object.values(t.GCLOUD_PINS)) {
    assert.ok(p.name.includes(`-${t.GCLOUD_VERSION}-`), p.name);
    assert.match(p.sha256, /^[0-9a-f]{64}$/);
  }
  // A Mac's archive has no Python: it gets the one Kriya pins, for its own chip.
  assert.match(t.macPythonPin('darwin-arm64')!.url, /cpython-3\.13\.\d+%2B\d+-aarch64-apple-darwin/);
  assert.match(t.macPythonPin('darwin-x64')!.url, /x86_64-apple-darwin/);
  assert.equal(t.canInstallGcloud(process.env, 'win32', 'arm64'), false);
  assert.equal(t.canInstallGcloud(process.env, 'linux', 'x64'), true);
});

test('installs into Kriya’s folder, on the PATH now and after a restart; the user’s own gcloud config is not used', { skip }, async () => {
  await install('1.0.0');
  assert.equal(version(), '1.0.0');
  assert.equal(fs.readlinkSync(path.join(DIR, 'platform/bundledpythonunix/bin/python3')), 'python3.14');
  assert.equal(fs.statSync(STARTER).mode & 0o777, 0o755);
  clean();
  assert.ok(process.env.PATH!.split(':').includes(path.dirname(STARTER)));
  assert.ok(sessionPath({ KRIYA_RUNTIME: 'native', KRIYA_DIR: process.env.KRIYA_DIR, HOME: process.env.HOME, PATH: '/usr/bin:/bin' }, 'linux').split(':').includes(path.dirname(STARTER)));
  const r = spawnSync('gcloud', ['projects', 'list', 'a b'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: ROOT } });
  assert.equal(r.stdout.trim(), `real gcloud 1.0.0 config=${ROOT}/kriya-gcloud-${process.getuid!()} usage=true args=projects list a b`);
  for (const a of [['auth', 'login'], ['init'], ['auth', 'application-default', 'login']]) {
    const s = spawnSync('gcloud', a, { encoding: 'utf8', env: { PATH: process.env.PATH, TMPDIR: ROOT } });
    assert.equal(s.status, 1);
    assert.match(s.stderr, /sign in to Google Cloud in Settings/);
  }
  assert.equal(downloads.get('tool:gcloud')?.state, 'done');
});

test('the starter refuses a config folder that is a link to somewhere else', { skip }, async () => {
  await install('1.0.0');
  const tmp = path.join(ROOT, 'linked');
  fs.mkdirSync(tmp);
  fs.symlinkSync(process.env.HOME!, path.join(tmp, `kriya-gcloud-${process.getuid!()}`));
  const r = spawnSync(STARTER, ['version'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', TMPDIR: tmp } });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
});

test('a wrong hash, a cut-off download, an HTTP error, no network: a clear reason, nothing installed', async () => {
  const b = tarGz(sdk('1.0.0'));
  const pin = pinOf(b);
  const changed = Buffer.from(b);
  changed[40]! ^= 1;
  const halfWay = new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(b.subarray(0, 50))); setTimeout(() => c.error(new TypeError('terminated')), 5); } }));
  const cases: [Buffer | Response | Error, RegExp][] = [
    [changed, /didn’t match its checksum.*nothing was installed/],
    [b.subarray(0, 100), /cut short \(100 of \d+ bytes\)/],
    [halfWay, /stopped half-way.*terminated/],
    [Buffer.concat([b, b]), /larger than expected/],
    [new Response('no', { status: 404 }), /HTTP 404/],
    [new TypeError('fetch failed'), /couldn’t be reached from this computer/],
  ];
  for (const [body, why] of cases) {
    await assert.rejects(t.installGcloud({ ...linux, version: '1.0.0', pin, fetchImpl: serve(body).f }), why);
    assert.equal(version(), null);
    assert.ok(!fs.existsSync(DIR) && !fs.existsSync(STARTER));
    assert.match(t.installView(process.env, 'linux', 'x64').error!, why);
    assert.equal(downloads.get('tool:gcloud')?.state, 'failed');
    clean();
  }
});

test('an archive that reaches outside its folder is refused, with nothing written there', async () => {
  const top = 'google-cloud-sdk';
  const evil: Entry[][] = [
    [{ name: `${top}/../../../escaped`, data: 'x' }],
    [{ name: path.join(ROOT, 'absolute', 'escaped'), data: 'x' }],
    [{ name: `${top}/out`, type: '2', link: '../../../..' }, { name: `${top}/out/escaped`, data: 'x' }],
    [{ name: `${top}/abs`, type: '2', link: '/etc' }],
    [{ name: `${top}/hard`, type: '1', link: `${top}/../../../home/.config/gcloud/credentials.db` }],
    [{ name: `${top}/dev`, type: '3' }],
  ];
  for (const e of evil) {
    await assert.rejects(install('1.0.0', [...sdk('1.0.0'), ...e]), /couldn’t be unpacked/, JSON.stringify(e));
    assert.equal(version(), null);
    clean();
  }
  for (const p of [path.join(ROOT, 'escaped'), path.join(process.env.KRIYA_DIR!, 'escaped'), path.join(TOOLS, 'escaped'), path.join(ROOT, 'absolute')]) assert.ok(!fs.existsSync(p), p);
});

test('a newer version replaces the old one; one that fails or doesn’t start leaves the old one working', { skip }, async () => {
  await install('1.0.0', sdk('1.0.0', [{ name: 'google-cloud-sdk/only-in-old', data: 'x' }]));
  await assert.rejects(install('2.0.0', sdk('1.9.0')), /isn’t the expected version/);
  await assert.rejects(install('2.0.0', [...sdk('2.0.0'), { name: '/abs', data: 'x' }]), /couldn’t be unpacked/);
  await assert.rejects(install('2.0.0', [{ name: 'google-cloud-sdk/lib/gcloud.py', data: '' }]), /doesn’t start on this computer/);
  assert.equal(version(), '1.0.0');
  assert.match(spawnSync(STARTER, ['x'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', TMPDIR: ROOT } }).stdout, /real gcloud 1\.0\.0/);
  clean();
  await install('2.0.0');
  assert.equal(version(), '2.0.0');
  assert.ok(!fs.existsSync(path.join(DIR, 'only-in-old')));
  clean();
});

test('an install that was killed half-way: its leftovers go, and an old copy set aside comes back', { skip }, async () => {
  await install('1.0.0');
  fs.renameSync(DIR, path.join(TOOLS, '.gcloud-old-abc123'));
  fs.mkdirSync(path.join(TOOLS, '.gcloud-staging-def456'));
  await assert.rejects(t.installGcloud({ ...linux, version: '2.0.0', pin: pinOf(Buffer.from('x')), fetchImpl: serve(new TypeError('offline')).f }));
  assert.equal(version(), '1.0.0');
  clean();
});

test('two installs at the same time are one', { skip }, async () => {
  const b = tarGz(sdk('1.0.0'));
  const s = serve(b);
  const o = { ...linux, version: '1.0.0', pin: pinOf(b), fetchImpl: s.f };
  await Promise.all([t.installGcloud(o), t.installGcloud(o)]);
  assert.equal(s.asked.length, 1);
});

test('remove takes Kriya’s copy and its starter, and nothing of the user’s', { skip }, async () => {
  await install('1.0.0');
  await t.removeGcloud(process.env, 'linux');
  assert.ok(!fs.existsSync(DIR) && !fs.existsSync(STARTER));
  clean();
  assert.equal(fs.readFileSync(path.join(process.env.HOME!, '.config/gcloud/credentials.db'), 'utf8'), 'the user’s own');
});

test('a Mac gets its Python with it, checked the same way', async () => {
  const b = tarGz(sdk('1.0.0'));
  const py = tarGz([{ name: 'python/bin/python3.13', data: 'mac python' }, { name: 'python/bin/python3', type: '2', link: 'python3.13' }]);
  const o = { platform: 'darwin', arch: 'arm64', version: '1.0.0', pin: pinOf(b), check: false } as const;
  const bad = { ...pinOf(py, 'cpython.tar.gz'), url: 'https://python.test/cpython.tar.gz', sha256: '0'.repeat(64) };
  await assert.rejects(t.installGcloud({ ...o, pythonPin: bad, fetchImpl: serve(b, py).f }), /Python for Google Cloud CLI download didn’t match its checksum/);
  assert.ok(!fs.existsSync(DIR));
  const s = serve(b, py);
  await t.installGcloud({ ...o, pythonPin: { ...bad, sha256: sha256(py) }, fetchImpl: s.f });
  assert.equal(s.asked[1], 'https://python.test/cpython.tar.gz');
  const a = t.gcloudArgv(['version'], DIR, 'darwin');
  assert.equal(fs.readFileSync(a.file, 'utf8'), 'mac python');
  assert.ok(fs.readFileSync(STARTER, 'utf8').includes(`CLOUDSDK_PYTHON='${DIR}/kriya-python/bin/python3'`));
});

test('the Windows zip: unpacked without its top folder; hostile or damaged ones are refused before anything is written', async () => {
  const dest = path.join(ROOT, 'unzipped');
  const ok: Entry[] = [{ name: 'google-cloud-sdk/' }, { name: 'google-cloud-sdk/bin/gcloud.cmd', data: 'cmd' }, { name: 'google-cloud-sdk/empty', data: '' }, { name: 'google-cloud-sdk/link', data: '/etc', mode: 0o120777 }];
  assert.equal(await t.unzipTo(zip(ok), dest, { strip: 1 }), 2);
  assert.equal(fs.readFileSync(path.join(dest, 'bin/gcloud.cmd'), 'utf8'), 'cmd');
  assert.deepEqual(fs.readdirSync(dest).sort(), ['bin', 'empty'], 'a link (Google’s zip has six, to documents) is left out');
  const bad: [Entry, RegExp][] = [
    [{ name: 'g/../../evil', data: 'x' }, /“\.\.” in a path/],
    [{ name: 'g\\..\\..\\evil', data: 'x' }, /“\.\.” in a path/],
    [{ name: '/evil', data: 'x' }, /absolute path/],
    [{ name: 'C:\\evil', data: 'x' }, /absolute path/],
    [{ name: 'g/file:stream', data: 'x' }, /absolute path/],
    [{ name: 'google-cloud-sdk/BIN/gcloud.cmd', data: 'x' }, /a file twice/],
  ];
  for (const [e, why] of bad) {
    const d = path.join(ROOT, 'refused');
    await assert.rejects(t.unzipTo(zip([...ok, e]), d, { strip: 1 }), why, e.name);
    assert.ok(!fs.existsSync(d), e.name);
  }
  await assert.rejects(t.unzipTo(zip(ok).subarray(0, 60), path.join(ROOT, 'cut'), { strip: 1 }), /cut short/);
  await assert.rejects(t.unzipTo(zip(ok), path.join(ROOT, 'big'), { strip: 1, maxBytes: 2 }), /more than it should/);
});

test('the Windows starter: its own config folder, quiet settings, no sign-in', () => {
  const s = t.starterText('C:\\Users\\A 100%\\Kriya\\tools\\gcloud', 'win32');
  assert.ok(s.includes('call "C:\\Users\\A 100%%\\Kriya\\tools\\gcloud\\bin\\gcloud.cmd" %*\r\n'));
  assert.ok(s.includes('set "CLOUDSDK_CONFIG=%TEMP%\\kriya-gcloud"'));
  assert.ok(s.includes('set "CLOUDSDK_CORE_DISABLE_USAGE_REPORTING=true"'));
  assert.match(s, /"auth login" goto signin/);
});
