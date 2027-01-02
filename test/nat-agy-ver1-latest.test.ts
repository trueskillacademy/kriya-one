import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// NAT-AGY-VER1 · Founder 14 Dec: "don't pin, download the latest". Kriya pinned agy 1.5.16 (no `agy login`, can't
// read the unified token) even with 1.5.30 on the computer. Now, for agy, Codex and Claude Code:
//   · the vendor's latest from its official channel over HTTPS (agy: Google's per-platform manifest, version + url +
//     sha512; Codex / Claude Code: the npm registry's `latest`, npm checking the registry's integrity hash);
//   · verified (agy: the manifest's sha512 before anything is unpacked), then smoke-tested (`--version` at or above the
//     floor and the version asked for, and a sign-in status call that doesn't crash nor lose a sign-in the old one had);
//   · the last known-good copy kept, and put back when the new one fails (at install, or later when it stops answering);
//   · a minimum-version floor in code (agy ≥ 1.5.30); a newer copy already on the computer is used instead of an older one.
// Fakes: CLIs that print a version; the channels answered by a fake fetcher; agy's tarball served on localhost.

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'nat-ver1-'));
const HOME = path.join(ROOT, 'home');
const KBIN = path.join(ROOT, 'kriya-bin'); // stands in for ~/Kriya/bin, first on the PATH as natively
fs.mkdirSync(KBIN, { recursive: true });
Object.assign(process.env, { HOME, NPM_CONFIG_PREFIX: path.join(HOME, '.npm-global'), PATH: `${KBIN}:/usr/bin:/bin`, UPA_HOME: path.join(ROOT, 'data'), UPA_ENGINE_INSTALL: '1', UPA_AGY_HOME: HOME, CLAUDE_CONFIG_DIR: path.join(HOME, '.claude'), KRIYA_ENGINE_LATEST_TEST: '1' });
for (const k of ['UPA_CLAUDE_BIN', 'UPA_AGY_BIN', 'UPA_CODEX_BIN', 'UPA_SESSION_USER', 'KRIYA_RUNTIME']) delete process.env[k];
const ei = await import('../server/engineinstall.ts');
const latest = await import('../server/enginelatest.ts');
const { AGY_VERSION, AGY_HOST_DOWNLOADS } = await import('../server/agyproto.ts');
const { compareVersions } = await import('../server/claudecode.ts');
const { downloads } = await import('../server/downloads.ts'); // NAT-PROG1 (0.5.2 integration): the installs report progress

let srv: http.Server | null = null;
after(() => {
  srv?.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

/** A fake CLI: `--version` prints `version`; `auth status` / `login status` / `models` exit `status`; broken: --version fails. */
const cli = (file: string, version: string, o: { status?: number; broken?: boolean } = {}) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\nif [ "$1" = "--version" ]; then ${o.broken ? 'echo "Segmentation fault" >&2; exit 139' : `echo "${version} (fake)"`}; exit 0; fi\nexit ${o.status ?? 0}\n`, { mode: 0o755 });
};
const cliScript = (file: string, version: string, o: { status?: number; broken?: boolean } = {}) =>
  `mkdir -p '${path.dirname(file)}' && printf '#!/bin/sh\\nif [ "$1" = "--version" ]; then ${o.broken ? 'echo "Segmentation fault" >&2; exit 139' : `echo "${version} (fake)"`}; exit 0; fi\\nexit ${o.status ?? 0}\\n' > '${file}' && chmod 755 '${file}'`;
/** The channels: npm's `latest` and agy's manifest, as the vendors answer them. */
const channels = (v: { claude?: string; codex?: string; agy?: { version: string; url: string; sha512: string } }) =>
  (async (url: string | URL) => {
    const u = String(url);
    if (u.endsWith('/@anthropic-ai%2fclaude-code/latest') || u.endsWith('/@anthropic-ai/claude-code/latest')) return Response.json({ name: '@anthropic-ai/claude-code', version: v.claude, dist: { integrity: 'sha512-x' } });
    if (u.endsWith('/@openai%2fcodex/latest') || u.endsWith('/@openai/codex/latest')) return Response.json({ name: '@openai/codex', version: v.codex, dist: { integrity: 'sha512-y' } });
    if (/\/manifests\/[a-z]+_[a-z0-9]+(_musl)?\.json$/.test(u)) return v.agy ? Response.json(v.agy) : new Response('nope', { status: 404 });
    return new Response('', { status: 200 }); // the reachability HEAD
  }) as unknown as typeof fetch;
Object.assign(ei._test, { retryMs: 10, tries: 1 });

test('the floor: agy ≥ 1.5.30 in code (1.5.16 has no login and can’t read the unified token); the fallback pin is at or above it', async () => {
  assert.equal(latest.FLOORS.agy, '1.5.30');
  assert.ok(compareVersions(AGY_VERSION, latest.FLOORS.agy) >= 0, `fallback pin ${AGY_VERSION}`);
  for (const d of Object.values(AGY_HOST_DOWNLOADS)) assert.match(d.url, new RegExp(`/antigravity-cli/${AGY_VERSION.replace(/\./g, '\\.')}-\\d+/`));
  const goSrc = fs.readFileSync(path.join(import.meta.dirname, '..', 'host', 'harness_agy.go'), 'utf8');
  assert.ok(goSrc.includes(`agyPinnedVersion = "${AGY_VERSION}"`), 'Kriya Host installs the same build');
  cli(ei.SPECS.agy.target(), '1.5.16');
  const s = await ei.check('agy', true);
  assert.equal(s.state, 'outdated', '1.5.16 is below the floor');
  assert.equal(s.floor, '1.5.30');
  fs.rmSync(ei.SPECS.agy.target());
});

test('looking for Antigravity’s latest does not look up the server’s connections: that held the whole server up', { skip: process.platform !== 'linux' && 'Linux only' }, async () => {
  const report = process.report as NodeJS.ProcessReport & { excludeNetwork: boolean };
  const get = report.getReport;
  const without: boolean[] = [];
  report.getReport = ((...a: []) => (without.push(report.excludeNetwork), get.apply(report, a))) as typeof get;
  const was = report.excludeNetwork;
  let asked = '';
  try {
    latest.clearLatestCache();
    await assert.rejects(latest.fetchLatest('agy', (async (u: string) => ((asked = u), new Response('', { status: 404 }))) as unknown as typeof fetch));
  } finally {
    report.getReport = get;
    latest.clearLatestCache();
  }
  assert.deepEqual(without, [true]);
  assert.equal(report.excludeNetwork, was, 'Kriya’s own reports stay as they are');
  const musl = !(process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header.glibcVersionRuntime;
  assert.equal(/_musl\.json$/.test(asked), musl, asked);
});

test('the vendors’ official channels: agy’s manifest (https, Google’s bucket, a sha512) and npm’s latest; anything else is refused', async () => {
  assert.equal(latest.agyManifestPlatform('linux', 'arm64'), 'linux_arm64');
  assert.equal(latest.agyManifestPlatform('darwin', 'x64'), 'darwin_amd64');
  assert.equal(latest.agyManifestPlatform('win32', 'x64'), 'windows_amd64');
  assert.match(latest.AGY_MANIFEST_BASE, /^https:\/\//);
  const good = { version: '1.5.31', url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.31-1/linux-arm/cli_linux_arm64.tar.gz', sha512: 'a'.repeat(128) };
  latest.clearLatestCache();
  const a = await latest.fetchLatest('agy', channels({ agy: good }));
  assert.deepEqual({ version: a.version, url: a.url, sha512: a.sha512 }, good);
  for (const bad of [{ ...good, url: good.url.replace('https', 'http') }, { ...good, url: 'https://evil.example/agy.tar.gz' }, { ...good, sha512: 'xyz' }, { ...good, version: '1.5' }]) {
    latest.clearLatestCache();
    await assert.rejects(latest.fetchLatest('agy', channels({ agy: bad })), /manifest/i, JSON.stringify(bad));
  }
  latest.clearLatestCache();
  const c = await latest.fetchLatest('claude', channels({ claude: '2.1.400' }));
  assert.equal(c.version, '2.1.400');
  assert.equal(c.integrity, 'sha512-x');
  assert.equal((await latest.fetchLatest('codex', channels({ codex: '0.177.4' }))).version, '0.177.4');
});

test('Claude Code: the latest is installed (npm, that exact version), smoke-tested and recorded as known-good', async () => {
  latest.clearLatestCache();
  ei._test.fetcher = channels({ claude: '2.1.400' });
  const seen: string[] = [];
  const real = ei.SPECS.claude.script;
  ei.SPECS.claude.script = (l) => (seen.push(l?.version ?? ''), cliScript(ei.SPECS.claude.target(), l!.version));
  try {
    assert.match(real({ version: '2.1.400', source: 'npm' }), /npm install -g .*'@anthropic-ai\/claude-code@2\.1\.400'/);
    const s = await ei.install('claude', 'test');
    assert.equal(s.state, 'installed', s.error ?? '');
    assert.equal(s.version, '2.1.400');
    assert.equal(s.latest, '2.1.400');
    assert.deepEqual(seen, ['2.1.400']);
    assert.equal(ei.versionsRecord().claude?.good, '2.1.400');
    const dl = downloads.get('engine:claude');
    assert.equal(dl?.state, 'done', 'the latest install shows as a finished download');
    assert.equal(dl?.pct, 100);
    assert.match(dl?.name ?? '', /2\.1\.400/);
    assert.equal(s.download?.state, 'done', 'the engine status carries it');
  } finally {
    ei.SPECS.claude.script = real;
  }
});

test('a new version that fails its smoke test is rolled back to the last known-good copy', async () => {
  latest.clearLatestCache();
  ei._test.fetcher = channels({ claude: '2.1.401' });
  const real = ei.SPECS.claude.script;
  ei.SPECS.claude.script = (l) => cliScript(ei.SPECS.claude.target(), l!.version, { broken: true });
  try {
    const s = await ei.install('claude', 'update', { update: true });
    assert.equal(s.state, 'installed', s.error ?? '');
    assert.equal(s.version, '2.1.400', 'the known-good one is back');
    assert.match(s.note ?? '', /2\.1\.401/);
    assert.match(s.note ?? '', /kept 2\.1\.400|back to 2\.1\.400/);
    assert.match(execFileSync(ei.SPECS.claude.target(), ['--version'], { encoding: 'utf8' }), /2\.1\.400/);
    assert.equal(ei.versionsRecord().claude?.good, '2.1.400');
    assert.equal(ei.versionsRecord().claude?.failed, '2.1.401');
    assert.equal(downloads.get('engine:claude')?.state, 'failed', 'a rolled-back update shows as a failed download (Try again)');
    assert.equal(downloads.get('engine:claude')?.retryTarget, '/api/one/engine/claude/install');
  } finally {
    ei.SPECS.claude.script = real;
  }
});

test('a new version that loses the sign-in the old one had is rolled back (the 1.5.16 / unified token case)', async () => {
  latest.clearLatestCache();
  ei._test.fetcher = channels({ codex: '0.177.4' });
  cli(ei.SPECS.codex.target(), '0.170.0', { status: 0 }); // signed in
  await ei.check('codex', true);
  const real = ei.SPECS.codex.script;
  ei.SPECS.codex.script = (l) => cliScript(ei.SPECS.codex.target(), l!.version, { status: 1 }); // "Not logged in"
  try {
    const s = await ei.install('codex', 'update', { update: true });
    assert.equal(s.version, '0.170.0', JSON.stringify(s));
    assert.match(s.note ?? '', /sign-in/);
  } finally {
    ei.SPECS.codex.script = real;
  }
});

test('agy: the manifest’s tarball over HTTP(S), checked against its sha512 before it is unpacked, installed, and a bad checksum installs nothing', async () => {
  // A tarball with one `antigravity`, as Google ships it.
  const stage = fs.mkdtempSync(path.join(ROOT, 'tgz-'));
  cli(path.join(stage, 'antigravity'), '1.5.31');
  const tgz = path.join(ROOT, 'agy.tar.gz');
  execFileSync('tar', ['-czf', tgz, '-C', stage, 'antigravity']);
  const body = fs.readFileSync(tgz);
  srv = http.createServer((_q, r) => r.end(body));
  await new Promise<void>((r) => srv!.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/antigravity-cli/1.5.31-1/cli.tar.gz`;
  const sha512 = crypto.createHash('sha512').update(body).digest('hex');
  cli(ei.SPECS.agy.target(), '1.5.30');
  await ei.check('agy', true);
  latest.clearLatestCache();
  ei._test.fetcher = channels({ agy: { version: '1.5.31', url, sha512 } });
  const s = await ei.install('agy', 'update', { update: true });
  assert.equal(s.state, 'installed', s.error ?? s.note ?? '');
  assert.equal(s.version, '1.5.31');
  const dl = downloads.get('engine:agy');
  assert.equal(dl?.state, 'done', 'the latest agy download is tracked');
  assert.match(dl?.name ?? '', /1\.5\.31/);
  // The same with a checksum that doesn't match: nothing unpacked, 1.5.31 stays.
  latest.clearLatestCache();
  ei._test.fetcher = channels({ agy: { version: '1.5.32', url, sha512: 'b'.repeat(128) } });
  const bad = await ei.install('agy', 'update', { update: true });
  assert.equal(bad.version, '1.5.31');
  assert.match(bad.note ?? bad.error ?? '', /sha512|checksum/i);
  assert.equal(downloads.get('engine:agy')?.state, 'failed');
  assert.equal(downloads.get('engine:agy')?.error?.reason, 'checksum', 'the failure is named');
});

test('a newer copy already on the computer is used instead of Kriya’s older one', async () => {
  cli(path.join(KBIN, 'agy'), '1.5.16'); // Kriya's own folder, first on the PATH (the field case)
  const s = await ei.check('agy', true);
  assert.equal(s.version, '1.5.31', 'the ~/.local/bin copy, newer, wins');
  assert.equal(s.state, 'installed');
  assert.equal(ei.resolveBin('agy'), ei.SPECS.agy.target());
  fs.rmSync(path.join(KBIN, 'agy'));
});

test('a known-good copy is put back when the installed one stops answering later', async () => {
  // Kriya's copy breaks after the install (a partial self-update, a bad disk write): the last good is restored.
  cli(ei.SPECS.claude.target(), '0.0.0', { broken: true });
  const s = await ei.check('claude', true);
  assert.equal(s.version, '2.1.400', JSON.stringify(s));
  assert.match(s.note ?? '', /restored|back/i);
});

test('at start an installed engine older than the vendor’s latest is updated in the background (Kriya’s own copy only)', async () => {
  latest.clearLatestCache();
  ei._test.fetcher = channels({ claude: '2.1.402' });
  ei.resetUpdateClock();
  const real = ei.SPECS.claude.script;
  let ran = '';
  ei.SPECS.claude.script = (l) => ((ran = l!.version), cliScript(ei.SPECS.claude.target(), l!.version));
  try {
    await ei.ensureAtStart({ engine: 'claude', workerEngines: [] });
    for (let i = 0; i < 100 && ei.status('claude').version !== '2.1.402'; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(ran, '2.1.402');
    assert.equal(ei.status('claude').version, '2.1.402');
  } finally {
    ei.SPECS.claude.script = real;
  }
});
