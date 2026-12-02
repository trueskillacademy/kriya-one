import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

// Kriya One installs the proprietary engine CLIs on first use (server/engineinstall.ts, docs/kriya-one/ENGINE-CLIS.md):
// into the home volume, pinned, with progress, a retry, an offline message, and an update when an older one is here.
// Here the install script is a fake that writes a fake CLI; nothing is downloaded.

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'engineinstall-'));
const HOME = path.join(ROOT, 'home');
fs.mkdirSync(HOME, { recursive: true });
Object.assign(process.env, { HOME, NPM_CONFIG_PREFIX: path.join(HOME, '.npm-global'), PATH: '/usr/bin:/bin', UPA_HOME: path.join(ROOT, 'data'), UPA_ENGINE_INSTALL: '1', UPA_AGY_HOME: HOME, CLAUDE_CONFIG_DIR: path.join(HOME, '.claude') });
delete process.env.UPA_CLAUDE_BIN;
delete process.env.UPA_AGY_BIN;
delete process.env.UPA_SESSION_USER;
const ei = await import('../server/engineinstall.ts');
const { CLAUDE_CODE_VERSION } = await import('../server/claudecode.ts');
const { AGY_VERSION } = await import('../server/agyproto.ts');

/** A fake CLI that prints its version. */
const fakeCli = (file: string, version: string) => `mkdir -p '${path.dirname(file)}' && printf '#!/bin/sh\\necho "${version} (fake)"\\n' > '${file}' && chmod 755 '${file}'`;
const online = (async () => new Response('', { status: 200 })) as unknown as typeof fetch;
const offline = (async () => {
  throw new Error('getaddrinfo EAI_AGAIN');
}) as unknown as typeof fetch;
Object.assign(ei._test, { fetcher: online, retryMs: 10, tries: 2 });

test('installs only inside the Kriya One container unless asked (tests and dev servers: off)', () => {
  const keep = process.env.UPA_ENGINE_INSTALL;
  delete process.env.UPA_ENGINE_INSTALL;
  process.env.KRIYA_ONE_CONTAINER = '';
  assert.equal(ei.enabled(), false);
  process.env.KRIYA_ONE_CONTAINER = '1';
  assert.equal(ei.enabled(), true);
  process.env.UPA_ENGINE_INSTALL = '0';
  assert.equal(ei.enabled(), false);
  process.env.UPA_ENGINE_INSTALL = keep;
  delete process.env.KRIYA_ONE_CONTAINER;
});

test('the pins and where each goes: Claude Code into the npm prefix in the home volume, agy into ~/.local/bin', () => {
  assert.equal(ei.SPECS.claude.want, CLAUDE_CODE_VERSION);
  assert.equal(ei.SPECS.agy.want, AGY_VERSION);
  assert.equal(ei.SPECS.claude.target(), path.join(HOME, '.npm-global', 'bin', 'claude'));
  assert.equal(ei.SPECS.agy.target(), path.join(HOME, '.local', 'bin', 'agy'));
  assert.match(ei.SPECS.claude.script(), new RegExp(`npm install -g .*@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION.replace(/\./g, '\\.')}`));
  assert.match(ei.SPECS.claude.script(), /--prefix '.*\.npm-global'/);
  assert.match(ei.SPECS.agy.script(), /sha512sum -c/);
  assert.match(ei.SPECS.claude.licence, /proprietary/);
  assert.match(ei.SPECS.agy.licence, /proprietary/);
  assert.match(ei.SPECS.codex.licence, /Apache-2\.0/);
  assert.equal(ei.cliFor('local'), 'claude', 'a Local model runs on Claude Code');
});

test('offline: a clear message, nothing installed; Retry when online installs it, with progress on the way', async () => {
  const real = ei.SPECS.claude.script;
  ei.SPECS.claude.script = () => `echo "Downloading Claude Code ${CLAUDE_CODE_VERSION} from npm…"\nsleep 0.3\n${fakeCli(ei.SPECS.claude.target(), CLAUDE_CODE_VERSION)}`;
  try {
    assert.equal((await ei.check('claude', true)).state, 'missing');
    ei._test.fetcher = offline;
    const off = await ei.install('claude');
    assert.equal(off.state, 'offline');
    assert.match(off.error!, /can't reach registry\.npmjs\.org/);
    assert.match(off.error!, /Retry/);
    ei._test.fetcher = online;
    const seen: string[] = [];
    const stop = ei.onChange((_id, s) => seen.push(`${s.state}:${s.progress ?? ''}`));
    const p = ei.install('claude', 'Retry');
    assert.equal(ei.install('claude'), p, 'one install at a time');
    const done = await p;
    stop();
    assert.equal(done.state, 'installed');
    assert.equal(done.version, CLAUDE_CODE_VERSION);
    assert.equal(done.bin, ei.SPECS.claude.target());
    assert.ok(seen.some((x) => x.startsWith('installing:Downloading Claude Code')), seen.join(' | '));
    assert.ok(fs.existsSync(path.join(process.env.UPA_HOME!, '.one', 'engine-install', 'claude.log')));
  } finally {
    ei.SPECS.claude.script = real;
  }
});

test('a failing install is tried again, then says failed with the end of its output', async () => {
  const real = ei.SPECS.agy.script;
  let n = 0;
  const marker = path.join(ROOT, 'tries');
  ei.SPECS.agy.script = () => (n++, `echo try >> '${marker}'; echo "curl: (22) The requested URL returned error: 503" >&2; exit 22`);
  try {
    const s = await ei.install('agy');
    assert.equal(s.state, 'failed');
    assert.equal(s.attempts, 2);
    assert.equal(fs.readFileSync(marker, 'utf8').trim().split('\n').length, 2);
    assert.match(s.error!, /503/);
    assert.match(s.error!, /Retry/);
  } finally {
    ei.SPECS.agy.script = real;
  }
});

test('an older version than the pin is "outdated" and an install updates it; a newer one is kept', async () => {
  const target = ei.SPECS.agy.target();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '#!/bin/sh\necho "1.0.0"\n', { mode: 0o755 });
  assert.equal((await ei.check('agy', true)).state, 'outdated');
  const real = ei.SPECS.agy.script;
  ei.SPECS.agy.script = () => fakeCli(target, AGY_VERSION);
  try {
    const s = await ei.install('agy', 'update');
    assert.equal(s.state, 'installed');
    assert.equal(s.version, AGY_VERSION);
    fs.writeFileSync(target, '#!/bin/sh\necho "99.0.0"\n', { mode: 0o755 });
    assert.equal((await ei.check('agy', true)).state, 'installed');
  } finally {
    ei.SPECS.agy.script = real;
  }
});

test('at start: the running engine, workers’ engines and engines used before are installed; the rest waits', async () => {
  fs.rmSync(path.join(HOME, '.local'), { recursive: true, force: true });
  fs.rmSync(path.join(HOME, '.npm-global'), { recursive: true, force: true });
  const asked: string[] = [];
  const reals = { claude: ei.SPECS.claude.script, agy: ei.SPECS.agy.script, codex: ei.SPECS.codex.script };
  for (const id of ei.CLIS) ei.SPECS[id].script = () => (asked.push(id), fakeCli(ei.SPECS[id].target(), ei.SPECS[id].want));
  try {
    // An upgrade from an image that had Claude Code: its sign-in is in the volume; agy ran here before too.
    fs.mkdirSync(path.join(HOME, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(HOME, '.claude', '.credentials.json'), '{"x":1}');
    fs.mkdirSync(path.join(HOME, '.gemini', 'antigravity-cli', 'conversations'), { recursive: true });
    assert.equal(ei.signedInBefore('claude'), true);
    assert.equal(ei.signedInBefore('agy'), true);
    await ei.ensureAtStart({ engine: 'local', workerEngines: [] });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(asked.sort(), ['agy', 'claude']);
    assert.equal(fs.readFileSync(path.join(HOME, '.claude', '.credentials.json'), 'utf8'), '{"x":1}', 'the sign-in is untouched');
    assert.equal(ei.status('claude').state, 'installed');
    assert.equal(ei.status('codex').state, 'missing', 'not picked, not used: left until it is');
  } finally {
    Object.assign(ei.SPECS.claude, { script: reals.claude });
    Object.assign(ei.SPECS.agy, { script: reals.agy });
    Object.assign(ei.SPECS.codex, { script: reals.codex });
  }
});

test('a configured path outside the home volume is not installed over', async () => {
  // codex in the image is /usr/local/bin/codex (UPA_CODEX_BIN); here a path that does not exist.
  const { config } = await import('../server/config.ts');
  const keep = config.codexBin;
  config.codexBin = '/nonexistent/codex';
  try {
    const s = await ei.install('codex');
    assert.equal(s.state, 'failed');
    assert.match(s.error!, /not there/);
  } finally {
    config.codexBin = keep;
  }
});

test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
