#!/usr/bin/env node
// Local CI: the gate before a push (GitHub Actions only run by hand now: docs/CI.md). What .github/workflows/ci.yml
// runs, on this machine, in one command:
//   npm run ci:local                     (= node scripts/ci-local.mjs)
// 1. lint          npm run lint (tsc ×2, lint-js, lint-kit, lint-imports, and shellcheck: lint-sh)
// 2. go            host/: go vet and go build for linux, darwin, windows × amd64, arm64, and go test (this machine's
//                  platform); the Windows guard (cmd/kriya-win-guard: GOOS=windows build, and its tests); a local Go,
//                  else Go's own golang:1.26 toolchain container (no image is built)
// 3. models        NAT-FV1 Layer 2: npm run verify:models (specs/*.qnt: Quint simulation + Apalache bounded proofs; the
//                  proof report in .ci-local/proof-report.json). A counterexample to a gate invariant, or a known bug the
//                  specs no longer reproduce, fails the run. Without Quint / Apalache / Java 17+ on this machine it is
//                  skipped with a warning (node scripts/verify-models.mjs --install puts them in ~/.cache/kriya-formal).
// 3b. modern-web   the Modern Web Guidance legacy scan of web/ (the version ci.yml pins): findings are warnings
// 4. tests         the whole suite under coverage (scripts/coverage.mjs run all: the load-aware runner, one merged
//                  report, the baseline comparison as warnings), then the coverage floor (total lines)
// 5. security     (advisory, only with --security or CI_LOCAL_SECURITY=1; never fails the run, never stamps or blocks a
//                  stamp) OSV-Scanner on package-lock.json + the Go modules, npm audit of the production dependencies,
//                  govulncheck on host/. Findings and missing scanners are warnings;
//                  the JSON is in logs/security-*.json. Scanners from PATH, KRIYA_SECURITY_BIN first
//                  (docs/SECURITY-SUPPLY-CHAIN.md: install them in user space).
// Fails (exit 1) on a lint, Go or coverage-floor failure, or on a test file that failed and is not in
// scripts/ci-known-failures.txt. A file that failed and is not known runs once more on its own: passing then, it is
// reported as flaky under load (a warning, listed in the report), not hidden; --no-retry fails it at once.
// A known failure that passes is reported too (take it off the list).
// Out: .ci-local/ci-local-report.md (SHA, durations, results), the step logs and the coverage report next to it.
// When everything passes on a clean tree, HEAD's SHA is stamped as passed (<git common dir>/kriya-ci-local/<sha>):
// the pre-push hook (scripts/install-hooks.sh) checks it for pushes to main and tags.
// Options: --skip lint,go,models,modern-web,tests   --no-retry   --coverage-floor N (CI_LOCAL_COVERAGE_FLOOR, default 82)
//          --out DIR (.ci-local)   --check SHA (exit 0 if that SHA has passed; for scripts)
// It waits for /tmp/kriya-fulltest.lock (flock), the machine's one-full-run-at-a-time lock (CONTRIBUTING.md).
// Test runner knobs pass through the environment (KRIYA_TEST_JOBS, KRIYA_TEST_BROWSER_JOBS, …: scripts/test.mjs).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { countSeverities, fmtCounts } from './security-counts.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = { skip: new Set(), retry: true, floor: Number(process.env.CI_LOCAL_COVERAGE_FLOOR || 82), out: path.join(REPO, '.ci-local'), check: null, security: process.env.CI_LOCAL_SECURITY === '1', securityImage: process.env.CI_LOCAL_SECURITY_IMAGE || '' };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--skip') for (const s of String(argv[++i] ?? '').split(',').filter(Boolean)) opt.skip.add(s);
  else if (a === '--no-retry') opt.retry = false;
  else if (a === '--coverage-floor') opt.floor = Number(argv[++i]);
  else if (a === '--out') opt.out = path.resolve(argv[++i]);
  else if (a === '--check') opt.check = argv[++i];
  else if (a === '--security') opt.security = true;
  else {
    console.error('usage: node scripts/ci-local.mjs [--skip lint,go,models,modern-web,tests] [--no-retry] [--coverage-floor N] [--out DIR] [--check SHA] [--security]');
    process.exit(2);
  }
}
for (const s of opt.skip) if (!['lint', 'go', 'models', 'modern-web', 'tests'].includes(s)) (console.error(`--skip: no step "${s}"`), process.exit(2));
if (!Number.isFinite(opt.floor)) (console.error('--coverage-floor: a number'), process.exit(2));

const git = (...a) => spawnSync('git', a, { cwd: REPO, encoding: 'utf8' }).stdout.trim();
const STAMPS = path.resolve(REPO, git('rev-parse', '--git-common-dir'), 'kriya-ci-local');
if (opt.check) {
  const sha = git('rev-parse', `${opt.check}^{commit}`) || opt.check;
  const ok = fs.existsSync(path.join(STAMPS, sha));
  console.log(ok ? `ci:local passed for ${sha}` : `ci:local has not passed for ${sha}`);
  process.exit(ok ? 0 : 1);
}

// One full run at a time on this machine: the release check's lock (CONTRIBUTING.md), when flock is there.
const LOCK = '/tmp/kriya-fulltest.lock';
if (!process.env.CI_LOCAL_LOCKED && spawnSync('sh', ['-c', 'command -v flock'], { stdio: 'ignore' }).status === 0) {
  if (spawnSync('flock', ['-n', LOCK, 'true'], { stdio: 'ignore' }).status !== 0) console.log(`▶ another full run holds ${LOCK}: waiting for it`);
  const r = spawnSync('flock', [LOCK, process.execPath, fileURLToPath(import.meta.url), ...argv], { stdio: 'inherit', env: { ...process.env, CI_LOCAL_LOCKED: '1' } });
  process.exit(r.status ?? 1);
}

const sha = git('rev-parse', 'HEAD');
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
// Tracked changes only: an untracked scratch file doesn't make the commit under test a different one.
const dirty = git('status', '--porcelain', '--untracked-files=no') !== '';
fs.rmSync(opt.out, { recursive: true, force: true });
fs.mkdirSync(path.join(opt.out, 'logs'), { recursive: true });
const t0 = Date.now();
const load0 = os.loadavg()[0];
const secs = (ms) => `${Math.round(ms / 1000)} s`;
const clip = (s, n = 3000) => (s.length > n ? `…${s.slice(-n)}` : s);

/** Run a command, its output to logs/<name>.log (and to the terminal when `show`): { code, ms, out }. */
function run(name, cmd, args, { cwd = REPO, env = {}, show = false } = {}) {
  return new Promise((resolve) => {
    const start = Date.now();
    const log = fs.createWriteStream(path.join(opt.out, 'logs', `${name}.log`));
    log.write(`$ ${cmd} ${args.join(' ')}\n`);
    let out = '';
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const take = (d) => {
      out += d;
      if (out.length > 2_000_000) out = out.slice(-1_000_000);
      log.write(d);
      if (show) process.stdout.write(d);
    };
    p.stdout.on('data', take);
    p.stderr.on('data', take);
    p.on('error', (e) => take(`\n${e.message}\n`));
    p.on('close', (code) => log.end(() => resolve({ code: code ?? 1, ms: Date.now() - start, out })));
  });
}

const steps = []; // { name, ok, ms, note, warn }
const step = (name, ok, ms, note = '', warn = '') => {
  steps.push({ name, ok, ms, note, warn });
  console.log(`${ok === null ? '–' : ok ? '✔' : '✖'} ${name.padEnd(12)} ${ms ? secs(ms).padStart(6) : '      '}  ${note}${warn ? `  ⚠ ${warn}` : ''}`);
};

// ---------------------------------------------------------------- 3. models (NAT-FV1)
async function models() {
  if (opt.skip.has('models')) return step('models', null, 0, 'skipped');
  const report = path.join(opt.out, 'proof-report.json');
  const r = await run('models', process.execPath, [path.join(REPO, 'scripts', 'verify-models.mjs'), '--out', report]);
  const last = r.out.trim().split('\n').filter((l) => l.startsWith('verify-models:')).pop() ?? 'verify-models: no summary';
  if (/not found/.test(last)) return step('models', true, r.ms, last.replace(/^verify-models: /, ''), 'the model checker did not run (no Quint / Apalache / Java 17+ on this machine)');
  step('models', r.code === 0, r.ms, r.code === 0 ? last.replace(/^verify-models: /, '') : `failed: see logs/models.log\n${clip(r.out, 2000)}`);
}

// ---------------------------------------------------------------- 1. lint
async function lint() {
  if (opt.skip.has('lint')) return step('lint', null, 0, 'skipped');
  const r = await run('lint', 'npm', ['run', 'lint']);
  const sh = r.out.match(/lint-sh: [^\n]*/)?.[0] ?? 'lint-sh: no line';
  step('lint', r.code === 0, r.ms, r.code === 0 ? sh : `failed: see logs/lint.log\n${clip(r.out, 1500)}`, /not checked/.test(sh) ? 'shellcheck did not run (no shellcheck on this machine)' : '');
}

// ---------------------------------------------------------------- 2. go (host/: kriya-host, the native sandboxes and kriya-win-guard)
const TARGETS = ['linux/amd64', 'linux/arm64', 'darwin/amd64', 'darwin/arm64', 'windows/amd64', 'windows/arm64'];
async function go() {
  if (opt.skip.has('go')) return step('go', null, 0, 'skipped');
  const native = `linux/${process.arch === 'arm64' ? 'arm64' : 'amd64'}`;
  const one = [
    ...TARGETS.map((t) => { const [os_, arch] = t.split('/'); return `echo "== vet ${t}"; CGO_ENABLED=0 GOOS=${os_} GOARCH=${arch} go vet ./...`; }),
    ...TARGETS.map((t) => { const [os_, arch] = t.split('/'); return `echo "== build ${t}"; CGO_ENABLED=0 GOOS=${os_} GOARCH=${arch} go build -trimpath -o /dev/null .`; }),
    `echo "== test ${process.platform === 'linux' ? native : 'native'}"; go test -count=1 ./...`,
  ];
  // The Windows guard (W2/S-guard: host/cmd/kriya-win-guard) on its own: built for Windows and tested here.
  const guard = ['echo "== kriya-win-guard windows/amd64"; CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -o /dev/null ./cmd/kriya-win-guard', 'echo "== kriya-win-guard test"; go test -count=1 ./cmd/kriya-win-guard/...'];
  const script = ['set -e', ...one, ...guard].join('\n');
  const local = spawnSync('sh', ['-c', 'command -v go'], { encoding: 'utf8' }).status === 0;
  let r;
  if (local) r = await run('go', 'sh', ['-c', script], { cwd: path.join(REPO, 'host'), env: { GOFLAGS: '-buildvcs=false' } });
  else {
    // No Go here: the Go toolchain from its official golang:1.26 container (a toolchain only; nothing is built into an image).
    const cache = path.join(REPO, 'node_modules', '.cache', 'ci-local-go');
    fs.mkdirSync(cache, { recursive: true });
    r = await run('go', 'docker', ['run', '--rm', '-u', `${process.getuid()}:${process.getgid()}`, '-v', `${path.join(REPO, 'host')}:/src:ro`, '-v', `${cache}:/cache`, '-w', '/src',
      '-e', 'HOME=/tmp', '-e', 'GOCACHE=/cache/build', '-e', 'GOMODCACHE=/cache/mod', '-e', 'GOFLAGS=-buildvcs=false', '-e', 'GOTOOLCHAIN=local', 'golang:1.26', 'sh', '-c', script]);
  }
  const tests = r.out.match(/^(ok|FAIL)\s+\S+.*$/gm)?.join('; ') ?? '';
  step('go', r.code === 0, r.ms, r.code === 0 ? `vet + build ${TARGETS.length} targets, kriya-win-guard (windows/amd64), test (${local ? 'local Go' : 'the golang:1.26 toolchain container'}): ${tests}` : `failed: see logs/go.log\n${clip(r.out, 2000)}`);
}

// ---------------------------------------------------------------- 3. modern-web
async function modernWeb() {
  if (opt.skip.has('modern-web')) return step('modern-web', null, 0, 'skipped');
  const version = fs.readFileSync(path.join(REPO, '.github', 'workflows', 'ci.yml'), 'utf8').match(/MWG_VERSION:\s*([\w.-]+)/)?.[1] ?? '1.0.2';
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-local-mwg-'));
  try {
    fs.cpSync(path.join(REPO, 'web'), path.join(work, 'web'), { recursive: true, filter: (src) => !/^web\/(vendor|pdfview)(\/|$)/.test(path.relative(REPO, src)) });
    // The JSON to a file: through a pipe the CLI exits before its output is all written (cut at 8 KB).
    const out = path.join(work, 'scan.json');
    const r = await run('modern-web', 'sh', ['-c', `npx -y "modern-web-guidance@${version}" legacy-scan web/ --json > scan.json`], { cwd: work, env: { DISABLE_TELEMETRY: '1', NO_COLOR: '1' } });
    let d = null;
    try { d = JSON.parse(fs.readFileSync(out, 'utf8')); } catch {}
    if (r.code !== 0 || !d) return step('modern-web', true, r.ms, '', `the scan did not run (${version}): see logs/modern-web.log`);
    const found = [];
    for (const g of d.guides ?? []) for (const rule of g.rules ?? []) for (const f of rule.findings ?? []) found.push(`web/${f.file}:${f.line} ${rule.ruleId}`);
    fs.appendFileSync(path.join(opt.out, 'logs', 'modern-web.log'), `\n${found.join('\n')}\n`);
    step('modern-web', true, r.ms, `${d.totalFindings} findings in ${d.scannedFileCount} files (modern-web-guidance ${version})`, d.totalFindings ? `${d.totalFindings} legacy patterns: ${found.slice(0, 5).join(', ')}` : '');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- 5. security (advisory)
async function security() {
  if (!opt.security) return step('security', null, 0, 'not asked (--security)');
  const env = process.env.KRIYA_SECURITY_BIN ? { PATH: `${process.env.KRIYA_SECURITY_BIN}${path.delimiter}${process.env.PATH}` } : {};
  const has = (t) => spawnSync('sh', ['-c', `command -v ${t}`], { env: { ...process.env, ...env }, stdio: 'ignore' }).status === 0;
  const parts = [];
  const warns = [];
  const start = Date.now();
  // Each scanner's JSON straight to logs/security-<name>.json (stdout only: their progress goes to stderr, the log).
  const json = async (name, cmd, args) => {
    const file = path.join(opt.out, 'logs', `security-${name}.json`);
    await run(`security-${name}`, 'sh', ['-c', '"$0" "$@" > "$KRIYA_SECURITY_OUT"', cmd, ...args], { env: { ...env, KRIYA_SECURITY_OUT: file } });
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      warns.push(`${name}: no JSON (see logs/security-${name}.log)`);
      return null;
    }
  };
  if (has('osv-scanner')) {
    const j = await json('osv', 'osv-scanner', ['scan', 'source', '-L', 'package-lock.json', '-L', 'host/go.mod', '--format', 'json']);
    if (j) parts.push(`osv: ${fmtCounts(countSeverities('osv', j))}`);
  } else warns.push('osv-scanner not installed');
  if (has('npm')) {
    const j = await json('npm-audit', 'npm', ['audit', '--omit=dev', '--json']);
    if (j) parts.push(`npm audit (prod): ${fmtCounts(countSeverities('npm', j))}`);
  }
  if (has('govulncheck') && has('go')) {
    for (const [name, dir] of [['host', 'host']]) {
      const r = await run(`security-govulncheck-${name}`, 'govulncheck', ['./...'], { cwd: path.join(REPO, dir), env });
      const n = Number(r.out.match(/affected by (\d+) vulnerabilit/)?.[1] ?? (/No vulnerabilities found/.test(r.out) ? 0 : NaN));
      parts.push(`govulncheck ${name}: ${Number.isNaN(n) ? 'did not run' : `${n} reachable`}`);
    }
  } else warns.push('govulncheck (or go) not installed');
  const bad = parts.some((p) => /\b\d+ (critical|high)\b|[1-9]\d* reachable/.test(p));
  step('security', true, Date.now() - start, `advisory: ${parts.join('; ') || 'no scanner ran'}`, [bad ? 'Critical/High or reachable findings (docs/SECURITY-SUPPLY-CHAIN.md)' : '', ...warns].filter(Boolean).join('; '));
}

// ---------------------------------------------------------------- 4. tests + coverage
const known = new Map(
  fs.readFileSync(path.join(REPO, 'scripts', 'ci-known-failures.txt'), 'utf8').split('\n')
    .map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    .map((l) => { const [f, ...why] = l.split('#'); return [f.trim(), why.join('#').trim()]; }),
);
const testState = process.env.KRIYA_TEST_STATE || path.join(REPO, 'node_modules', '.cache', 'kriya-test');
const lastFailed = () => { try { return JSON.parse(fs.readFileSync(path.join(testState, 'last-failed.json'), 'utf8')); } catch { return null; } };
const result = { failed: [], newFailures: [], flaky: [], knownPassed: [], coverage: null };
async function tests() {
  if (opt.skip.has('tests')) return step('tests', null, 0, 'skipped');
  fs.rmSync(path.join(testState, 'last-failed.json'), { force: true });
  const r = await run('tests', process.execPath, [path.join(REPO, 'scripts', 'coverage.mjs'), 'run', 'all', '--out', path.join(opt.out, 'coverage')], { show: true });
  const failed = lastFailed();
  const summary = (r.out.match(/^tests: [^\n]*/m)?.[0] ?? '').replace(/^tests: /, '');
  if (!failed) return step('tests', false, r.ms, `the runner wrote no result (exit ${r.code}): see logs/tests.log`);
  result.failed = failed;
  let fresh = failed.filter((f) => !known.has(f));
  result.knownPassed = [...known.keys()].filter((f) => !failed.includes(f));
  let retryMs = 0;
  if (fresh.length && opt.retry) {
    console.log(`\n▶ ${fresh.length} failed file(s) not on the known list: once more, on their own: ${fresh.join(' ')}`);
    const again = await run('tests-retry', process.execPath, [path.join(REPO, 'scripts', 'test.mjs'), ...fresh], { show: true });
    retryMs = again.ms;
    const still = lastFailed() ?? fresh;
    result.flaky = fresh.filter((f) => !still.includes(f));
    fresh = fresh.filter((f) => still.includes(f));
  }
  result.newFailures = fresh;
  const warn = [
    result.flaky.length ? `failed in the full run, passed on their own (flaky under load): ${result.flaky.join(', ')}` : '',
    result.knownPassed.length ? `known failures that passed (take them off scripts/ci-known-failures.txt?): ${result.knownPassed.join(', ')}` : '',
  ].filter(Boolean).join('; ');
  step('tests', fresh.length === 0, r.ms + retryMs, `${summary}${failed.length ? `; failed: ${failed.length} (known: ${failed.filter((f) => known.has(f)).length}, new: ${fresh.length}${fresh.length ? ` → ${fresh.join(', ')}` : ''})` : ''}`, warn);

  // The coverage floor, on the whole run's total.
  let cov = null;
  try { cov = JSON.parse(fs.readFileSync(path.join(opt.out, 'coverage', 'coverage-summary.json'), 'utf8')); } catch {}
  const pct = cov?.total?.lines?.pct;
  result.coverage = pct ?? null;
  const drops = (r.out.match(/^⚠ coverage: .*$/gm) ?? []).map((l) => l.replace(/^⚠ coverage: /, ''));
  if (typeof pct !== 'number') step('coverage', false, 0, 'no coverage summary: see logs/tests.log');
  else step('coverage', pct >= opt.floor, 0, `${pct}% of lines (floor ${opt.floor}%)`, drops.length ? `against docs/coverage-baseline.json: ${drops.slice(0, 4).join('; ')}${drops.length > 4 ? ` (+${drops.length - 4} more)` : ''}` : '');
}

// ---------------------------------------------------------------- the run
console.log(`▶ ci:local ${sha.slice(0, 8)} (${branch})${dirty ? ' — uncommitted changes: tested, but not stamped' : ''}; load ${load0.toFixed(1)} on ${os.cpus().length} cores\n`);
// The short ones side by side (lint, Go, the scan), then the model checker and the suite, each on its own (Apalache's
// JVM and the suite both size themselves to the machine).
await Promise.all([lint(), go(), modernWeb(), security()]);
await models();
await tests();

const total = Date.now() - t0;
const ok = steps.every((s) => s.ok !== false);
const ran = steps.filter((s) => s.ok !== null).map((s) => s.name);
const complete = ['lint', 'go', 'models', 'modern-web', 'tests'].every((s) => !opt.skip.has(s));
const stamped = ok && complete && !dirty;
if (stamped) {
  fs.mkdirSync(STAMPS, { recursive: true });
  fs.writeFileSync(path.join(STAMPS, sha), `${JSON.stringify({ sha, branch, at: new Date().toISOString(), secs: Math.round(total / 1000), steps: ran })}\n`);
}
const md = [
  `# ci:local — ${ok ? 'passed' : 'FAILED'}`,
  '',
  `- commit: \`${sha}\` (${branch})${dirty ? ', **with uncommitted changes**' : ''}`,
  `- when: ${new Date(t0).toISOString()}, ${secs(total)} in all, on ${os.hostname()} (${process.platform}/${process.arch}, ${os.cpus().length} cores, load ${load0.toFixed(1)} → ${os.loadavg()[0].toFixed(1)})`,
  `- stamp: ${stamped ? `written (\`${path.relative(REPO, path.join(STAMPS, sha)) || STAMPS}\`): the pre-push hook lets this SHA go to main / a tag` : `not written (${!ok ? 'failed' : !complete ? `steps skipped: ${[...opt.skip].join(', ')}` : 'uncommitted changes'})`}`,
  '',
  '| step | result | time | details |',
  '|---|---|---:|---|',
  ...steps.map((s) => `| ${s.name} | ${s.ok === null ? 'skipped' : s.ok ? 'ok' : '**failed**'} | ${s.ms ? secs(s.ms) : ''} | ${(s.note.split('\n')[0] + (s.warn ? ` ⚠ ${s.warn}` : '')).replace(/\|/g, '\\|')} |`),
  '',
  ...(result.failed.length ? ['## Test files that failed', '', ...result.failed.map((f) => `- \`${f}\` — ${known.has(f) ? `known: ${known.get(f)}` : result.flaky.includes(f) ? 'flaky: passed on its own' : '**new**'}`), ''] : []),
  `Logs: \`${path.relative(REPO, path.join(opt.out, 'logs'))}/\`; coverage report: \`${path.relative(REPO, path.join(opt.out, 'coverage', 'index.html'))}\`.`,
  '',
];
fs.writeFileSync(path.join(opt.out, 'ci-local-report.md'), md.join('\n'));
console.log(`\n${ok ? '✔ ci:local passed' : '✖ ci:local FAILED'} in ${secs(total)}${stamped ? ` (stamped ${sha.slice(0, 8)})` : ''}; report: ${path.relative(process.cwd(), path.join(opt.out, 'ci-local-report.md'))}`);
process.exit(ok ? 0 : 1);
