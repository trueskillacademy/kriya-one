import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// 0.4.9 R3: an image built from a normal worktree (scripts/build-arch.sh, `docker build .`) gets none of the local
// build and test artefacts: .ci-local/, coverage/, dist/, host-dist/, node_modules/ (any depth), logs, state, keys, …
// Docker's .dockerignore is not .gitignore: a pattern without a slash matches only at the top ("*.log" leaves
// web/x.log in), so a nested artefact needs "**/". Checked two ways: a small reader of Docker's rules (always), and
// Docker itself on a scratch context (when Docker and a local alpine image are there: nothing is pulled).

const REPO = path.resolve(import.meta.dirname, '..');
const IGNORE = fs.readFileSync(path.join(REPO, '.dockerignore'), 'utf8');

/** The files a normal worktree has after npm ci, ci:local, coverage, host/build.sh, a release dry run, the tools' runs. */
const ARTEFACTS = [
  'node_modules/x/index.js',
  'tools/android-device/node_modules/x/index.js',
  'web/vendor/node_modules/x.js',
  '.ci-local/ci-local-report.md',
  '.ci-local/logs/tests.log',
  'tools/android-device/.ci-local/x.md',
  'coverage/coverage-summary.json',
  'tools/browser/coverage/lcov.info',
  'dist/kriya-one.tgz',
  'tools/browser/dist/x.js',
  'host-dist/kriya-host-linux-arm64',
  'host/host',
  'debug.log',
  'server/debug.log',
  'tools/browser/npm-debug.log',
  '.env',
  '.env.local',
  'deploy/one/.env',
  'tools/x/.env.test',
  'secrets.json',
  'tools/x/secrets-dev.json',
  'keys/signing.pem',
  'tools/x/keys/a.key',
  'cert.pem',
  'deploy/one/release.p12',
  'android/app.jks',
  'android/app.keystore',
  'x.pfx',
  '.kriya-maintenance',
  'tools/android-device/state/devices.json',
  'state/x.json',
  'server/__pycache__/x.pyc',
  'docker/x.py.bak-1',
  'server/one.ts.bak-20260101',
  '.claude/settings.local.json',
  'tools/x/.claude/settings.local.json',
  'test/onecli.test.ts',
  'host/caps_test.go',
  'tools/browser/test/x-test.mjs',
];
/** What the image needs: these stay in the context. */
const KEPT = ['server/one.ts', 'web/index.html', 'deploy/one/install.sh', 'host/caps.go', 'docker/one.Dockerfile', 'package.json', 'tools/browser/index.mjs', 'brands/kriya/brand.json', 'scripts/test.mjs'];

/** Docker's matching (moby/patternmatcher): "**" any number of folders, "*" and "?" within one; a match on a folder
 *  excludes what's in it; a leading "/" and "./" are dropped; "!" re-includes. */
function rx(pattern: string): RegExp {
  let p = pattern.replace(/^\.?\//, '').replace(/\/+$/, '');
  let out = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === '*' && p[i + 1] === '*') {
      i++;
      if (p[i + 1] === '/') {
        i++;
        out += '(?:.*/)?';
      } else out += '.*';
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}(?:/.*)?$`);
}
export function excluded(file: string, ignore = IGNORE): boolean {
  let out = false;
  for (const raw of ignore.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const neg = line.startsWith('!');
    if (rx(neg ? line.slice(1) : line).test(file)) out = !neg;
  }
  return out;
}

test('the reader follows Docker: a bare pattern is top-level only, **/ reaches every folder', () => {
  assert.equal(excluded('a.log', '*.log'), true);
  assert.equal(excluded('web/a.log', '*.log'), false);
  assert.equal(excluded('web/a.log', '**/*.log'), true);
  assert.equal(excluded('node_modules/x/y.js', 'node_modules'), true);
  assert.equal(excluded('tools/t/node_modules/y.js', 'node_modules'), false);
  assert.equal(excluded('tools/t/node_modules/y.js', '**/node_modules'), true);
  assert.equal(excluded('host/a_test.go', '**/*_test.go'), true);
  assert.equal(excluded('a/b', 'a\n!a/b'), false);
});

test('every local build and test artefact is left out of the image build context', () => {
  const missed = ARTEFACTS.filter((f) => !excluded(f));
  assert.deepEqual(missed, [], `.dockerignore lets these into the image build:\n${missed.join('\n')}`);
  const lost = KEPT.filter((f) => excluded(f));
  assert.deepEqual(lost, [], `.dockerignore leaves out what the image needs:\n${lost.join('\n')}`);
});

test('each .gitignore line has its .dockerignore counterpart at every depth', () => {
  // What git keeps out of a commit is local by definition: the image build must not see it either.
  const gi = fs.readFileSync(path.join(REPO, '.gitignore'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('!'));
  const missed: string[] = [];
  for (const g of gi) {
    const anchored = g.startsWith('/') || g.replace(/\/+$/, '').includes('/');
    const name = g.replace(/^\//, '').replace(/^\*\*\//, '').replace(/\/+$/, '');
    // A sample file under it (a folder pattern) or matching it (a file pattern), at the top and nested.
    const sample = (base: string) => `${base}${name.replace(/\*/g, 'x')}${g.endsWith('/') ? '/f' : ''}`;
    for (const at of anchored ? [''] : ['', 'tools/t/']) if (!excluded(sample(at))) missed.push(`${g} → ${sample(at)}`);
  }
  assert.deepEqual(missed, [], `.gitignore keeps these out of git but .dockerignore lets them into the image:\n${missed.join('\n')}`);
});

const docker = spawnSync('docker', ['image', 'inspect', 'alpine:latest'], { stdio: 'ignore' }).status === 0;
test('Docker itself: a scratch context with the artefacts sends none of them to the build', { skip: !docker && 'no Docker or no local alpine:latest image (nothing is pulled)', timeout: 120_000 }, () => {
  const ctx = tmpDir('kriya-dockerignore-');
  fs.copyFileSync(path.join(REPO, '.dockerignore'), path.join(ctx, '.dockerignore'));
  for (const f of [...ARTEFACTS, ...KEPT]) {
    fs.mkdirSync(path.dirname(path.join(ctx, f)), { recursive: true });
    fs.writeFileSync(path.join(ctx, f), 'x');
  }
  const r = spawnSync('docker', ['build', '--no-cache', '--progress=plain', '--network=none', '--pull=false', '-f-', ctx], {
    input: 'FROM alpine:latest\nCOPY . /ctx\nRUN cd /ctx && find . -type f | sed "s#^./#FILE #" | sort\n',
    encoding: 'utf8',
    timeout: 110_000,
  });
  assert.equal(r.status, 0, r.stderr);
  const seen = new Set([...`${r.stdout}${r.stderr}`.matchAll(/FILE (\S+)/g)].map((m) => m[1]!));
  const leaked = ARTEFACTS.filter((f) => seen.has(f));
  assert.deepEqual(leaked, [], `Docker sent these to the build:\n${leaked.join('\n')}`);
  for (const f of KEPT) assert.ok(seen.has(f), `${f} must reach the build (seen: ${[...seen].join(' ')})`);
  fs.rmSync(ctx, { recursive: true, force: true });
});
