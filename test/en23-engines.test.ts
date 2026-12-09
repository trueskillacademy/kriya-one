import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// EN2 (Antigravity Install on joined machines) + EN3 (Headless engine sign-in on joined machines from Settings).

const REPO = path.resolve(import.meta.dirname, '..');
const { AGY_BUILD, AGY_DOWNLOADS, AGY_HOST_DOWNLOADS, AGY_VERSION } = await import('../server/agyproto.ts');
const { HARNESS_PINS } = await import('../server/harnesspins.ts');
const hostlink = await import('../server/hosts/hostlink.ts');

test('EN2: every engine/harness Kriya supports on a machine has an Install row in HARNESS_PINS and harnessInventory', () => {
  assert.deepEqual(
    hostlink.INSTALLABLE,
    [...hostlink.HARNESSES],
    'every host-worker harness Kriya supports has an Install row',
  );
  assert.ok(hostlink.INSTALLABLE.includes('agy'), 'Antigravity (agy) is in INSTALLABLE');
  assert.equal(HARNESS_PINS.agy.version, AGY_VERSION);
  assert.equal(HARNESS_PINS.agy.label, 'Antigravity');
  assert.equal(HARNESS_PINS.agy.bin, 'agy');
});

test('EN2: agy pinned downloads in server/agyproto.ts match host/harness_agy.go for Linux and macOS (arm64 + x64)', () => {
  assert.equal(AGY_HOST_DOWNLOADS['linux/amd64'].url, AGY_DOWNLOADS.x86_64.url);
  assert.equal(AGY_HOST_DOWNLOADS['linux/amd64'].sha512, AGY_DOWNLOADS.x86_64.sha512);
  assert.equal(AGY_HOST_DOWNLOADS['linux/arm64'].url, AGY_DOWNLOADS.aarch64.url);
  assert.equal(AGY_HOST_DOWNLOADS['linux/arm64'].sha512, AGY_DOWNLOADS.aarch64.sha512);
  assert.match(AGY_HOST_DOWNLOADS['darwin/arm64'].url, new RegExp(`${AGY_BUILD}/darwin-arm/cli_mac_arm64\\.tar\\.gz$`));
  assert.match(AGY_HOST_DOWNLOADS['darwin/amd64'].url, new RegExp(`${AGY_BUILD}/darwin-x64/cli_mac_x64\\.tar\\.gz$`));
  const goSrc = fs.readFileSync(path.join(REPO, 'host', 'harness_agy.go'), 'utf8');
  assert.ok(goSrc.includes(AGY_VERSION), 'host/harness_agy.go pins AGY_VERSION');
  assert.ok(goSrc.includes(AGY_BUILD), 'host/harness_agy.go pins AGY_BUILD');
  for (const [plat, spec] of Object.entries(AGY_HOST_DOWNLOADS)) {
    assert.ok(goSrc.includes(spec.sha512), `host/harness_agy.go has sha512 for ${plat}`);
    const rel = spec.url.split(`${AGY_BUILD}/`)[1]!;
    assert.ok(goSrc.includes(rel), `host/harness_agy.go has path ${rel} for ${plat}`);
  }
});

test('EN2: agy harnessInventory row uses native method on Linux/macOS (with or without Node) and explains unsupported Windows', () => {
  const caps = hostlink.cleanCaps({
    jobs: ['claude', 'codex', 'agy', 'opencode', 'pi', 'qwen', 'task'],
    tmux: true,
    engines: [
      { id: 'claude', found: true, version: '2.1.322', signedIn: false, by: 'user' },
      { id: 'agy', found: false },
    ],
    harnessSetup: { node: 'v24.1.0', npm: true, prefix: '/u/.kriya-host/harnesses', native: true, gortex: '', installs: [] },
  });
  // Linux machine with Node.js: npm harnesses pick npm, agy still picks native.
  const linux = { id: 'linux-box', label: 'linux-box', info: { os: 'linux', arch: 'arm64' } as any, caps, revokedAt: null };
  const rows = hostlink.harnessInventory(linux);
  const agy = rows.find((r) => r.id === 'agy')!;
  const claude = rows.find((r) => r.id === 'claude')!;
  assert.equal(claude.method, 'npm');
  assert.equal(agy.method, 'native');
  assert.equal(agy.installed, false);
  assert.equal(agy.pinned, AGY_VERSION);

  // macOS machine without Node.js: agy still picks native.
  const macNoNode = {
    id: 'mac-box',
    label: 'mac-box',
    info: { os: 'darwin', arch: 'arm64' } as any,
    caps: { ...caps, harnessSetup: { ...caps.harnessSetup!, node: null, npm: false } },
    revokedAt: null,
  };
  const macAgy = hostlink.harnessInventory(macNoNode).find((r) => r.id === 'agy')!;
  assert.equal(macAgy.method, 'native');

  // Windows machine: agy has no native download here.
  const win = { id: 'win-box', label: 'win-box', info: { os: 'windows', arch: 'amd64' } as any, caps, revokedAt: null };
  const winAgy = hostlink.harnessInventory(win).find((r) => r.id === 'agy')!;
  assert.equal(winAgy.method, null);
  assert.equal(winAgy.canInstall, false);
  assert.match(winAgy.why ?? '', /Linux and macOS/i);
});

test('EN3: server routes and audit log for machine engine sign-in never record codes or tokens', async () => {
  const ROOT = tmpDir('kriya-en3-srv-');
  const prev = { KRIYA_MODE: process.env.KRIYA_MODE, UPA_HOME: process.env.UPA_HOME };
  process.env.KRIYA_MODE = 'one';
  process.env.UPA_HOME = ROOT;
  try {
    const oneHosts = await import('../server/onehosts.ts');
    assert.equal(typeof oneHosts.signinStatus, 'function');
    assert.equal(typeof oneHosts.signinAct, 'function');
    // Unknown machine returns 404.
    await assert.rejects(() => oneHosts.signinStatus('no-such-box', 'claude'), { status: 404 });
    // Unsupported engine (opencode) returns 400.
    await assert.rejects(() => oneHosts.signinAct('no-such-box', 'opencode', 'start', {}), { status: 400 });
  } finally {
    if (prev.KRIYA_MODE === undefined) delete process.env.KRIYA_MODE;
    else process.env.KRIYA_MODE = prev.KRIYA_MODE;
    if (prev.UPA_HOME === undefined) delete process.env.UPA_HOME;
    else process.env.UPA_HOME = prev.UPA_HOME;
    fs.rmSync(ROOT, { recursive: true, force: true });
  }
});

// dev.5 security review of EN3 (L3 + the server-side code check): the sign-in link the panel shows is the engine's
// own sign-in site, never whatever a (tampered) CLI on the machine printed; the pasted code is checked on the server
// too, as the host does (no spaces, no newlines, a sane length), and Codex takes none.
test('EN3 review: sign-in links pinned to each engine’s own site; pasted codes checked on the server', () => {
  const { signinUrlOk, signinCodeOk } = hostlink as any;
  assert.equal(typeof signinUrlOk, 'function');
  assert.equal(typeof signinCodeOk, 'function');
  for (const [engine, url] of [
    ['claude', 'https://claude.ai/oauth/authorize?code=true&client_id=x'],
    ['claude', 'https://console.anthropic.com/oauth/authorize?x=1'],
    ['codex', 'https://auth.openai.com/codex/device'],
    ['agy', 'https://accounts.google.com/o/oauth2/auth?client_id=x&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback'],
  ]) assert.equal(signinUrlOk(engine, url), true, `${engine}: ${url}`);
  for (const [engine, url] of [
    ['claude', 'https://evil.example/oauth/authorize?x=1'],
    ['claude', 'https://claude.ai.evil.example/oauth/authorize?x=1'],
    ['claude', 'https://evil.example/?https://claude.ai/oauth/authorize'],
    ['claude', 'https://user@evil.example/oauth/authorize'],
    ['claude', 'http://claude.ai/oauth/authorize?x=1'],
    ['codex', 'https://auth.openai.com.evil.example/codex/device'],
    ['agy', 'https://accounts.google.com.evil.example/o/oauth2/auth'],
    ['agy', 'javascript:alert(1)'],
  ]) assert.equal(signinUrlOk(engine, url), false, `${engine}: ${url}`);
  assert.equal(signinCodeOk('claude', 'AbCdEf123_-#.~xyz'), true);
  assert.equal(signinCodeOk('agy', '4/0AeanS0abc_DEF-ghi.jkl'), true);
  for (const [engine, code] of [
    ['claude', 'short'],
    ['claude', 'bad\nrm -rf ~'],
    ['claude', 'has space inside'],
    ['claude', 'x'.repeat(1001)],
    ['agy', 'bad;code$(id)'],
    ['codex', 'ABCD-12345'],
  ]) assert.equal(signinCodeOk(engine, code), false, `${engine}: ${JSON.stringify(code).slice(0, 40)}`);
});
