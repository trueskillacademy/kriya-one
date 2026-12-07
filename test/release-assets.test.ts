// REL1 (0.4.12): the release's loose ends from 0.4.11.
// - scripts/release-source.mjs: the sources tarball asset, `git archive` of the tag v<version>
//   (kriya-one-<version>-source.tar.gz, kriya-one-<version>/ inside), the same bytes every time, in SHA256SUMS.
// - scripts/release-pulls.mjs: our own registry traffic (every manifest GET and pull the gates and live checks do,
//   from their ledgers), summed for the release report, so the package page's download count can be made honest.
// - scripts/release-live.sh: the live checks; the chat turn is optional and says plainly why it was skipped.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
// @ts-expect-error: a plain .mjs script, no types
import { sourceArchive } from '../scripts/release-source.mjs';
// @ts-expect-error: a plain .mjs script, no types
import { parseLedger, summarize } from '../scripts/release-pulls.mjs';
import { tmpDir } from './harness.ts';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = tmpDir('kriya-release-assets-');
const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
function repo() {
  const d = fs.mkdtempSync(path.join(ROOT, 'repo-'));
  git(d, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(d, 'VERSION'), '1.2.3\n');
  fs.mkdirSync(path.join(d, 'server'));
  fs.writeFileSync(path.join(d, 'server', 'a.ts'), 'export const a = 1;\n');
  git(d, 'add', '.');
  git(d, 'commit', '-q', '-m', 'Kriya One 1.2.3');
  return d;
}
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const tarList = (f: string) => spawnSync('tar', ['-tzf', f], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);

test('sources tarball: git archive of the tag, kriya-one-<version>/ inside, tracked files only, the same bytes twice', () => {
  const d = repo();
  git(d, 'tag', '-a', 'v1.2.3', '-m', 'Kriya One 1.2.3');
  fs.writeFileSync(path.join(d, 'untracked.txt'), 'not in the release\n');
  const out1 = fs.mkdtempSync(path.join(ROOT, 'out-'));
  const out2 = fs.mkdtempSync(path.join(ROOT, 'out-'));
  const a = sourceArchive({ repo: d, version: '1.2.3', out: out1 });
  const b = sourceArchive({ repo: d, version: '1.2.3', out: out2 });
  assert.equal(a.name, 'kriya-one-1.2.3-source.tar.gz');
  assert.equal(a.ref, 'v1.2.3');
  assert.deepEqual(tarList(path.join(out1, a.name)).sort(), ['kriya-one-1.2.3/', 'kriya-one-1.2.3/VERSION', 'kriya-one-1.2.3/server/', 'kriya-one-1.2.3/server/a.ts']);
  assert.equal(sha(path.join(out1, a.name)), sha(path.join(out2, b.name)), 'reproducible');
  assert.equal(a.sha256, sha(path.join(out1, a.name)));
});

test('sources tarball: no tag yet is HEAD (the tag goes on HEAD); a tag on another commit is refused', () => {
  const d = repo();
  const out = fs.mkdtempSync(path.join(ROOT, 'out-'));
  const a = sourceArchive({ repo: d, version: '1.2.3', out });
  assert.equal(a.ref, 'HEAD');
  assert.match(a.note, /no tag v1\.2\.3 yet/);
  git(d, 'tag', '-a', 'v1.2.3', '-m', 'x');
  fs.writeFileSync(path.join(d, 'VERSION'), '1.2.4\n');
  git(d, 'commit', '-qam', 'next');
  assert.throws(() => sourceArchive({ repo: d, version: '1.2.3', out }), /v1\.2\.3 is .* not HEAD/);
});

test('release.mjs: the sources tarball is a Release asset and has its line in SHA256SUMS', () => {
  const src = fs.readFileSync(path.join(REPO, 'scripts/release.mjs'), 'utf8');
  assert.match(src, /import \{ sourceArchive \} from '\.\/release-source\.mjs'/);
  assert.match(src, /const names = \[\.\.\.assets, \.\.\.panels\.sort\(\), source\.name, \.\.\.sboms\]/);
  const doc = fs.readFileSync(path.join(REPO, 'docs/RELEASING.md'), 'utf8');
  assert.match(doc, /kriya-one-X\.Y\.Z-source\.tar\.gz/);
});

test('our own pulls: every manifest GET and pull from the ledgers, the public ones apart, in words for the report', () => {
  const led = parseLedger(
    [
      '# when\tkind\tref\tstep',
      '2026-12-05T10:00:00Z\tmanifest\tghcr.io/trueskillacademy/kriya-one:0.4.12\tmanifest inspect',
      '2026-12-05T10:00:01Z\tmanifest\tghcr.io/trueskillacademy/kriya-one:latest\tmanifest inspect',
      '2026-12-05T10:01:00Z\tpull\tghcr.io/trueskillacademy/kriya-one:latest\tA fresh install',
      '2026-12-05T10:05:00Z\tpull\tghcr.io/trueskillacademy/kriya-one:0.4.11\tB 0.4.11 install',
      '2026-12-05T10:06:00Z\tpull\tghcr.io/trueskillacademy/kriya-one:latest\tB update',
      '2026-12-05T10:07:00Z\tmanifest\tghcr.io/abhishekashokvkumar/kriya-one:0.4.12\tmirror inspect',
      '2026-12-05T10:08:00Z\tpull\tghcr.io/trueskillacademy/kriya-one-staging:0.4.12\tpre-publish gate',
      'garbage line',
    ].join('\n'),
  );
  assert.equal(led.length, 7);
  const s = summarize(led, ['ghcr.io/trueskillacademy', 'ghcr.io/abhishekashokvkumar']); // the image and its mirror
  assert.equal(s.total, 7);
  assert.deepEqual(s.byPackage['ghcr.io/trueskillacademy/kriya-one'], { manifest: 2, pull: 3 });
  assert.deepEqual(s.byPackage['ghcr.io/abhishekashokvkumar/kriya-one'], { manifest: 1, pull: 0 }); // the mirror
  assert.equal(s.publicTotal, 6, 'the staging package is not a public download');
  assert.match(s.text, /ghcr\.io\/trueskillacademy\/kriya-one: 5 \(2 manifest GETs, 3 pulls\)/);
  assert.match(s.text, /subtract/i);
});

test('release-live.sh: the chat turn without a model is a SKIP with the reason, and touches nothing', () => {
  const out = fs.mkdtempSync(path.join(ROOT, 'live-'));
  const bin = fs.mkdtempSync(path.join(ROOT, 'bin-'));
  // Any docker or curl call would be logged: none may happen.
  for (const t of ['docker', 'curl']) {
    fs.writeFileSync(path.join(bin, t), `#!/bin/sh\necho "${t} $*" >> '${out}/calls'\nexit 1\n`);
    fs.chmodSync(path.join(bin, t), 0o755);
  }
  const env: Record<string, string> = { PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: out };
  const r = spawnSync('bash', [path.join(REPO, 'scripts/release-live.sh'), '--steps', 'C', '--out', out, '--version', '0.4.12'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^SKIP C chat turn: no model: set LIVE_MODELS \(local models to try, the first that answers\), LIVE_MODEL_URL \(a local model, with LIVE_MODEL_START\/LIVE_MODEL_STOP to start it for the test and stop it after\) or LIVE_CLAUDE_CREDENTIALS \(a Claude test account\)$/m);
  assert.match(r.stdout, /^RESULT pass=0 fail=0 skip=1$/m);
  assert.ok(!fs.existsSync(path.join(out, 'calls')), fs.existsSync(path.join(out, 'calls')) ? fs.readFileSync(path.join(out, 'calls'), 'utf8') : '');
  assert.ok(fs.existsSync(path.join(out, 'pulls.tsv')), 'the ledger is there (empty)');
});

test('release-live.sh: a model that is already running is used and never stopped; one it started is stopped after (static)', () => {
  const sh = fs.readFileSync(path.join(REPO, 'scripts/release-live.sh'), 'utf8');
  assert.match(sh, /STARTED_MODEL=1/);
  assert.match(sh, /trap 'cleanup' EXIT/);
  assert.match(sh, /\[ "\$STARTED_MODEL" = 1 \] && \[ -n "\$\{LIVE_MODEL_STOP:-\}" \]/);
  // Every registry operation goes through the ledger: no bare docker pull / manifest inspect.
  for (const l of sh.split('\n').filter((x) => !/^\s*#/.test(x))) {
    if (/docker (pull|manifest inspect|buildx imagetools inspect)/.test(l)) assert.match(l, /ledger /, `not counted: ${l}`);
  }
  const p = spawnSync('bash', ['-n', path.join(REPO, 'scripts/release-live.sh')], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
});

// E2E1 (0.4.15): the chat turn's model is configurable as a list, LIVE_MODELS="URL|MODEL URL|MODEL …": the first that
// answers is used (none of them is ever started), and the list can come from an env file kept on the release machine
// (LIVE_ENV, default ~/.config/kriya-one/release-live.env), so this public repo names no real address. Stubs: docker,
// sh (the installer) and sleep log their calls; curl answers only for the URLs in $UP (a health or /v1/models GET).
function liveC(models: string | null, up: string[], extra: Record<string, string> = {}, envFile?: string) {
  const out = fs.mkdtempSync(path.join(ROOT, 'live-'));
  const bin = fs.mkdtempSync(path.join(ROOT, 'bin-'));
  for (const t of ['docker', 'sh']) {
    fs.writeFileSync(path.join(bin, t), `#!/bin/bash\necho "${t} $*" >> '${out}/calls'\nexit 1\n`);
    fs.chmodSync(path.join(bin, t), 0o755);
  }
  fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/bash\nexit 0\n');
  fs.chmodSync(path.join(bin, 'sleep'), 0o755);
  // curl: the last argument is the URL; 0 when it is one of $UP, else 7 (nothing listens).
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/bash\nfor a; do u=$a; done\necho "curl $u" >> '${out}/curls'\nfor x in $UP; do [ "$u" = "$x" ] && exit 0; done\nexit 7\n`);
  fs.chmodSync(path.join(bin, 'curl'), 0o755);
  const env: Record<string, string> = { PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: out, UP: up.join(' '), ...extra };
  if (models !== null) env.LIVE_MODELS = models;
  if (envFile !== undefined) {
    env.LIVE_ENV = path.join(out, 'live.env');
    fs.writeFileSync(env.LIVE_ENV, envFile);
  }
  const r = spawnSync('bash', [path.join(REPO, 'scripts/release-live.sh'), '--steps', 'C', '--out', out, '--version', '0.4.15', '--portal', 'http://portal.invalid'], { encoding: 'utf8', env, timeout: 60_000 });
  const read = (f: string) => (fs.existsSync(path.join(out, f)) ? fs.readFileSync(path.join(out, f), 'utf8') : '');
  return { ...r, calls: read('calls'), curls: read('curls') };
}

test('release-live.sh LIVE_MODELS: the first model that answers is the one the throwaway is installed with', () => {
  const r = liveC('http://model-a.invalid:8310|model-a http://model-b.invalid:8888|model-b', ['http://model-b.invalid:8888/health']);
  assert.match(r.stdout, /^C http:\/\/model-a\.invalid:8310 \(model-a\) doesn't answer$/m, r.stdout);
  assert.match(r.stdout, /^C the model: http:\/\/model-b\.invalid:8888 \(model-b\), the first of LIVE_MODELS that answers \(used as it is, never started or stopped\)$/m, r.stdout);
  assert.match(r.calls, /^sh \S+\/C\/install\.sh --name livechat .*--model-url http:\/\/model-b\.invalid:8888 --model model-b$/m, r.calls);
  assert.doesNotMatch(r.stdout, /starting the model/);
});

test('release-live.sh LIVE_MODELS: the first one wins when both answer (/v1/models counts as answering)', () => {
  const r = liveC('http://model-a.invalid:8310|model-a http://model-b.invalid:8888|model-b', ['http://model-a.invalid:8310/v1/models', 'http://model-b.invalid:8888/health']);
  assert.match(r.stdout, /^C the model: http:\/\/model-a\.invalid:8310 \(model-a\)/m, r.stdout);
  assert.match(r.calls, /--model-url http:\/\/model-a\.invalid:8310 --model model-a$/m);
  assert.doesNotMatch(r.curls, /model-b/, 'the second is not even asked');
});

test('release-live.sh LIVE_MODELS: none answers → a SKIP that names them, and nothing is installed or started', () => {
  const r = liveC('http://model-a.invalid:8310|model-a http://model-b.invalid:8888|model-b', [], { LIVE_MODEL_START: 'echo started > /dev/null' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^SKIP C chat turn: no model of LIVE_MODELS answers \(http:\/\/model-a\.invalid:8310 http:\/\/model-b\.invalid:8888\)$/m, r.stdout);
  assert.match(r.stdout, /^RESULT pass=0 fail=0 skip=1$/m);
  assert.equal(r.calls, '', 'no docker, no installer');
});

test('release-live.sh: LIVE_MODEL_URL given wins over LIVE_MODELS (as before)', () => {
  const r = liveC('http://model-a.invalid:8310|model-a', ['http://model-a.invalid:8310/health', 'http://model-x.invalid:9000/models'], { LIVE_MODEL_URL: 'http://model-x.invalid:9000', LIVE_MODEL: 'model-x' });
  assert.match(r.calls, /--model-url http:\/\/model-x\.invalid:9000 --model model-x$/m, r.stdout + r.calls);
  assert.doesNotMatch(r.curls, /model-a/);
});

test('release-live.sh: LIVE_MODELS from the release machine\'s env file (LIVE_ENV); the environment still wins', () => {
  const file = 'LIVE_MODELS=${LIVE_MODELS:-"http://model-a.invalid:8310|model-a http://model-b.invalid:8888|model-b"}\n';
  const r = liveC(null, ['http://model-a.invalid:8310/health'], {}, file);
  assert.match(r.stdout, /^release-live: settings from \S+live\.env$/m, r.stdout);
  assert.match(r.calls, /--model-url http:\/\/model-a\.invalid:8310 --model model-a$/m, r.stdout);
  const r2 = liveC('http://model-b.invalid:8888|model-b', ['http://model-a.invalid:8310/health', 'http://model-b.invalid:8888/health'], {}, file);
  assert.match(r2.calls, /--model-url http:\/\/model-b\.invalid:8888 --model model-b$/m, r2.stdout);
});

test('release-live.sh: the env file example names no real address', () => {
  const ex = fs.readFileSync(path.join(REPO, 'scripts/release-live.env.example'), 'utf8');
  assert.match(ex, /^LIVE_MODELS=\$\{LIVE_MODELS:-"/m);
  for (const ip of ex.match(/\b\d+\.\d+\.\d+\.\d+\b/g) ?? []) assert.ok(/^(192\.168\.1\.50|10\.0\.0\.7|127\.0\.0\.1)$/.test(ip), `a made-up address only: ${ip}`);
});
