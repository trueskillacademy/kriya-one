#!/usr/bin/env node
// NAT-FV1 Layer 2: model checking of Kriya One's critical state machines (specs/*.qnt, docs in specs/README.md).
//   npm run verify:models                       (= node scripts/verify-models.mjs)
// For every check below: (1) `quint run` (randomized simulation, the Rust evaluator: milliseconds), then (2) Apalache
// (bounded model checking on Quint's JSON IR: every path of ≤ --bound steps; Java 17+). Two kinds of check:
//   gate        the code as it is now (`fixed` / `current`): the invariant must hold, 0 counterexamples;
//   regression  the code before a fix, or a mutant that drops one guard: the invariant must be VIOLATED. This keeps the
//               spec honest: an invariant the bug can no longer break would prove nothing (a vacuity alarm).
// Writes a machine-readable proof report (default specs/proof-report.json; the release review deck's "Formal proofs"
// slide reads it) and exits 1 on any unexpected result: a gate counterexample, or a regression no longer reproduced.
// Tools: QUINT / APALACHE / JAVA_HOME from the environment, else the portable copies in KRIYA_FORMAL_HOME
// (default ~/.cache/kriya-formal: --install puts Quint, Apalache and a Temurin 21 JRE there, no root), else PATH.
// Without them it says so and exits 0 (ci:local and the release skip the step), unless --require.
// Options: --out FILE   --bound N (default 12)   --samples N (quint run, default 5000)   --quick (simulation only)
//          --only SPEC[,SPEC]   --require   --install   --json
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPECS = path.join(REPO, 'specs');
export const VERSIONS = { quint: '0.35.0', apalache: '0.62.4', java: 21 };

/**
 * Every check: spec file, module, invariant, role, and the hazard it covers (specs/README.md, "Hazards").
 * A regression's `bug` names what the module leaves out.
 */
export const CHECKS = [
  // ---- specs/authTheme.qnt: first run, auth, theme, localStorage, cookie (F1 F2 F3 F7)
  ...['NoRedirectLoop', 'NoUnauthedWriteWhilePending', 'No401WhilePending', 'SavedMirrorTruthful', 'OnlyOnePasswordSet'].map((inv) => ({ spec: 'authTheme.qnt', module: 'fixed', inv, role: 'gate' })),
  { spec: 'authTheme.qnt', module: 'buggy', inv: 'NoRedirectLoop', role: 'regression', bug: 'F1 the dark-mode livelock (before e09fbce)' },
  { spec: 'authTheme.qnt', module: 'buggy', inv: 'NoUnauthedWriteWhilePending', role: 'regression', bug: 'F1 a theme write while pending' },
  { spec: 'authTheme.qnt', module: 'shipped', inv: 'NoRedirectLoop', role: 'regression', bug: 'F3 a 401 from any other pending call site still loops (285c5ff)' },
  { spec: 'authTheme.qnt', module: 'shipped', inv: 'No401WhilePending', role: 'regression', bug: 'F3 the pending server answers 401 (285c5ff)' },
  { spec: 'authTheme.qnt', module: 'shipped', inv: 'SavedMirrorTruthful', role: 'regression', bug: 'F2 <meta ts-theme-saved> drift (285c5ff)' },
  { spec: 'authTheme.qnt', module: 'shipped', inv: 'OnlyOnePasswordSet', role: 'regression', bug: 'F7 two first-run password posts both succeed (285c5ff)' },
  // ---- specs/nativeUpdater.qnt: the self-updater's swap, boot count, confirmation, rollback (F4 F5 F6)
  ...['AlwaysBootable', 'NeverKeepBadBuild', 'NeverRollBackGoodBuild', 'NoLostBuild'].map((inv) => ({ spec: 'nativeUpdater.qnt', module: 'fixed', inv, role: 'gate' })),
  { spec: 'nativeUpdater.qnt', module: 'shipped', inv: 'AlwaysBootable', role: 'regression', bug: 'F4 a crash between the two renames leaves nothing to boot (285c5ff)' },
  { spec: 'nativeUpdater.qnt', module: 'shipped', inv: 'NeverKeepBadBuild', role: 'regression', bug: 'F5 listen() alone confirms a bad build (285c5ff)' },
  { spec: 'nativeUpdater.qnt', module: 'shipped', inv: 'NeverRollBackGoodBuild', role: 'regression', bug: 'F6 duplicate launches roll back a good build (285c5ff)' },
  // ---- specs/engineGuard.qnt: engine choice + the fail-closed guard
  ...['GuardedOrRefused', 'WorkerIsolated', 'MasterLoadsInstructions', 'EngineConsistent'].map((inv) => ({ spec: 'engineGuard.qnt', module: 'current', inv, role: 'gate' })),
  { spec: 'engineGuard.qnt', module: 'failOpen', inv: 'GuardedOrRefused', role: 'regression', bug: 'a guard that falls back to unguarded silently' },
  { spec: 'engineGuard.qnt', module: 'preDef9387', inv: 'MasterLoadsInstructions', role: 'regression', bug: 'def9387: the master started with --setting-sources user' },
  { spec: 'engineGuard.qnt', module: 'preF94e10e', inv: 'EngineConsistent', role: 'regression', bug: 'f94e10e: trapped on Claude after setup/finish' },
  // ---- specs/electronLifecycle.qnt: Local vs Remote, single instance, tray close / quit
  ...['RemoteNeverStartsLocal', 'RemoteQuitNeverStopsLocal', 'SingleWindow', 'NoLostRelaunch'].map((inv) => ({ spec: 'electronLifecycle.qnt', module: 'fixed', inv, role: 'gate' })),
  ...['RemoteQuitNeverStopsLocal', 'SingleWindow'].map((inv) => ({ spec: 'electronLifecycle.qnt', module: 'shipped', inv, role: 'gate' })),
  { spec: 'electronLifecycle.qnt', module: 'shipped', inv: 'RemoteNeverStartsLocal', role: 'regression', bug: 'F11 ensureBackend starts the local backend after a switch to Remote (285c5ff)' },
  { spec: 'electronLifecycle.qnt', module: 'noLock', inv: 'SingleWindow', role: 'regression', bug: 'no single-instance lock: a second launch opens a second window' },
  { spec: 'electronLifecycle.qnt', module: 'noHandover', inv: 'NoLostRelaunch', role: 'regression', bug: 'NAT-UPG3: relaunch without releaseSingleInstanceLock: the new shell quits as a second instance' },
  // ---- specs/appUpdater.qnt: NAT-INST1 the one-line installers (install-app.sh, install-app.ps1; NAT-UPG3's Update runs them)
  ...['NeverInstallUnverified', 'NeverSwapMidTurn', 'AlwaysLaunchable', 'NoUnhealthyKept', 'RollbackRestores'].map((inv) => ({ spec: 'appUpdater.qnt', module: 'fixed', inv, role: 'gate' })),
  { spec: 'appUpdater.qnt', module: 'noVerify', inv: 'NeverInstallUnverified', role: 'regression', bug: 'no SHA-256 check against SHA256SUMS: a tampered download is installed' },
  { spec: 'appUpdater.qnt', module: 'noTurnWait', inv: 'NeverSwapMidTurn', role: 'regression', bug: 'no turn wait: the app is swapped in the middle of a reply' },
  { spec: 'appUpdater.qnt', module: 'noHealth', inv: 'NoUnhealthyKept', role: 'regression', bug: 'no /healthz wait: an unhealthy new build is kept' },
  { spec: 'appUpdater.qnt', module: 'deleteFirst', inv: 'AlwaysLaunchable', role: 'regression', bug: 'the old app deleted before the new one is in place: nothing to open' },
  { spec: 'appUpdater.qnt', module: 'firstCut', inv: 'RollbackRestores', role: 'regression', bug: 'NAT-INST1 first cut: a run killed after the swap left an unchecked build that the next run kept' },
  // ---- specs/agySignIn.qnt: Antigravity's sign-in is the guarded probe's; "Use the Antigravity sign-in on this PC" (NAT-WIN5)
  ...['SignInFromGuard', 'NoUnguardedChat', 'NoUnverifiedImport', 'ImportRollsBack'].map((inv) => ({ spec: 'agySignIn.qnt', module: 'current', inv, role: 'gate' })),
  { spec: 'agySignIn.qnt', module: 'trustOutside', inv: 'SignInFromGuard', role: 'regression', bug: 'NAT-AGY6: a sample chat with the user’s own agy (outside the guard) decides "signed in"' },
  { spec: 'agySignIn.qnt', module: 'trustOutside', inv: 'NoUnguardedChat', role: 'regression', bug: 'NAT-AGY6: that sample chat is a model turn outside the guard' },
  { spec: 'agySignIn.qnt', module: 'keepUnchecked', inv: 'NoUnverifiedImport', role: 'regression', bug: 'NAT-WIN5: the Credential Manager sign-in kept without the guarded agy accepting it' },
  { spec: 'agySignIn.qnt', module: 'noRollback', inv: 'ImportRollsBack', role: 'regression', bug: 'NAT-WIN5: a failed import leaves the copied entry in agy’s file store' },
];

// ---------------------------------------------------------------- options

/** The options (the command line), defaults first. */
export function parseOpts(argv) {
  const o = { out: path.join(SPECS, 'proof-report.json'), bound: 12, samples: 5000, quick: false, only: null, require: false, install: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') o.out = path.resolve(argv[++i]);
    else if (a === '--bound') o.bound = Number(argv[++i]);
    else if (a === '--samples') o.samples = Number(argv[++i]);
    else if (a === '--quick') o.quick = true;
    else if (a === '--only') o.only = new Set(String(argv[++i]).split(',').map((s) => (s.endsWith('.qnt') ? s : `${s}.qnt`)));
    else if (a === '--require') o.require = true;
    else if (a === '--install') o.install = true;
    else if (a === '--json') o.json = true;
    else throw new Error('usage: node scripts/verify-models.mjs [--out FILE] [--bound N] [--samples N] [--quick] [--only SPEC,…] [--require] [--install] [--json]');
  }
  if (!(o.bound >= 1) || !(o.samples >= 1)) throw new Error('--bound and --samples: positive numbers');
  return o;
}
let opt = parseOpts([]);

// ---------------------------------------------------------------- the tools

const HOME = process.env.KRIYA_FORMAL_HOME || path.join(os.homedir(), '.cache', 'kriya-formal');
const exe = (p) => {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
const onPath = (name) => (process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, name)).find(exe) ?? null;
const sub = (dir, re) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((d) => re.test(d)).sort().reverse().map((d) => path.join(dir, d)) : []);

function javaMajor(java) {
  const r = spawnSync(java, ['-version'], { encoding: 'utf8' });
  const m = `${r.stderr}${r.stdout}`.match(/version "(\d+)(?:\.(\d+))?/);
  if (!m) return 0;
  return m[1] === '1' ? Number(m[2]) : Number(m[1]);
}

export function findTools(env = process.env) {
  const quint = [env.QUINT, path.join(HOME, 'quint', 'node_modules', '.bin', 'quint'), onPath('quint')].find((p) => p && exe(p)) ?? null;
  const apalache = [env.APALACHE, ...sub(HOME, /^apalache-/).map((d) => path.join(d, 'bin', 'apalache-mc')), onPath('apalache-mc')].find((p) => p && exe(p)) ?? null;
  const javaHomes = [env.JAVA_HOME, ...sub(HOME, /^jdk-\d+/), ...sub(path.join(HOME), /^jre-\d+/)].filter(Boolean);
  let javaHome = javaHomes.find((h) => exe(path.join(h, 'bin', 'java')) && javaMajor(path.join(h, 'bin', 'java')) >= 17) ?? null;
  if (!javaHome) {
    const j = onPath('java');
    if (j && javaMajor(j) >= 17) javaHome = path.dirname(path.dirname(fs.realpathSync(j)));
  }
  return { quint, apalache, javaHome };
}

function install() {
  fs.mkdirSync(path.join(HOME, 'dl'), { recursive: true });
  const sh = (cmd) => {
    console.log(`+ ${cmd}`);
    const r = spawnSync('sh', ['-c', cmd], { cwd: HOME, stdio: 'inherit' });
    if (r.status !== 0) (console.error(`verify-models: install failed: ${cmd}`), process.exit(1));
  };
  const t = findTools();
  if (!t.quint) sh(`mkdir -p quint && cd quint && (test -f package.json || npm init -y >/dev/null) && npm i --no-audit --no-fund @informalsystems/quint@${VERSIONS.quint}`);
  if (!t.apalache) sh(`curl -fsSL -o dl/apalache.tgz https://github.com/apalache-mc/apalache/releases/download/v${VERSIONS.apalache}/apalache-${VERSIONS.apalache}.tgz && tar xzf dl/apalache.tgz`);
  if (!t.javaHome) {
    const osName = { linux: 'linux', darwin: 'mac', win32: 'windows' }[process.platform];
    const arch = { arm64: 'aarch64', x64: 'x64' }[process.arch];
    if (!osName || !arch) (console.error(`verify-models: no Temurin JRE for ${process.platform}/${process.arch}: set JAVA_HOME (Java 17+)`), process.exit(1));
    sh(`curl -fsSL -o dl/temurin.tgz https://api.adoptium.net/v3/binary/latest/${VERSIONS.java}/ga/${osName}/${arch}/jre/hotspot/normal/eclipse && tar xzf dl/temurin.tgz`);
  }
  console.log(`verify-models: tools in ${HOME}`);
}

// ---------------------------------------------------------------- the checks

const ms = (t0) => Date.now() - t0;

function simulate(q, c) {
  const t0 = Date.now();
  const r = spawnSync(q, ['run', path.join(SPECS, c.spec), `--main=${c.module}`, `--invariant=${c.inv}`, '--max-steps=12', `--max-samples=${opt.samples}`, '--seed=1'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  const out = `${r.stdout}${r.stderr}`;
  if (/No violation found/.test(out)) return { result: 'no-violation', samples: opt.samples, ms: ms(t0) };
  if (/Found an issue/.test(out) || /\[violation\]/.test(out)) return { result: 'violated', ms: ms(t0) };
  return { result: 'error', ms: ms(t0), error: out.trim().split('\n').slice(-6).join('\n') };
}

function bounded(t, c, work) {
  const t0 = Date.now();
  const ir = path.join(work, `${c.module}.${c.inv}.qnt.json`); // Apalache reads Quint IR by the .qnt.json extension
  // stdout straight into the file: through a pipe, quint can exit before a large IR is all written; and its --out
  // writes every module unflattened, which Apalache can't read.
  const fd = fs.openSync(ir, 'w');
  let comp;
  try {
    comp = spawnSync(t.quint, ['compile', path.join(SPECS, c.spec), `--main=${c.module}`, `--invariant=${c.inv}`, '--target=json'], { stdio: ['ignore', fd, 'pipe'], encoding: 'utf8' });
  } finally {
    fs.closeSync(fd);
  }
  if (comp.status !== 0) return { result: 'error', ms: ms(t0), error: String(comp.stderr).trim().split('\n').slice(-6).join('\n') };
  const runDir = path.join(work, 'out', `${c.module}.${c.inv}`);
  const env = { ...process.env, JAVA_HOME: t.javaHome, PATH: `${path.join(t.javaHome, 'bin')}${path.delimiter}${process.env.PATH}`, JVM_ARGS: process.env.JVM_ARGS || '-Xmx2g' };
  const r = spawnSync(t.apalache, ['check', `--out-dir=${path.join(work, 'out')}`, `--run-dir=${runDir}`, `--length=${opt.bound}`, '--init=q::init', '--next=q::step', '--inv=q::inv', ir], { encoding: 'utf8', env, maxBuffer: 64 << 20 });
  const out = `${r.stdout}${r.stderr}`;
  if (/EXITCODE: OK/.test(out)) return { result: 'proved', bound: opt.bound, ms: ms(t0) };
  if (/EXITCODE: ERROR \(12\)/.test(out)) {
    let steps = null;
    let trace = null;
    try {
      const itf = JSON.parse(fs.readFileSync(path.join(runDir, 'violation1.itf.json'), 'utf8'));
      steps = itf.states.length - 1;
      trace = itf.states.map((s) => Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith('#')).map(([k, v]) => [k.replace(/^.*::/, ''), typeof v === 'object' && v && '#bigint' in v ? Number(v['#bigint']) : v])));
    } catch {}
    return { result: 'violated', bound: opt.bound, steps, trace, ms: ms(t0) };
  }
  return { result: 'error', ms: ms(t0), error: out.trim().split('\n').slice(-8).join('\n') };
}

function pass(c, sim, bmc) {
  if (sim.result === 'error' || bmc?.result === 'error') return false;
  if (c.role === 'gate') return sim.result === 'no-violation' && (!bmc || bmc.result === 'proved');
  // A regression must be reproduced: by Apalache when it runs (the exhaustive search), else by the simulation.
  return bmc ? bmc.result === 'violated' : sim.result === 'violated';
}

// ---------------------------------------------------------------- main

function main() {

  if (opt.install) install();
  const tools = findTools();
  const missing = [!tools.quint && 'quint', !opt.quick && !tools.apalache && 'apalache-mc', !opt.quick && !tools.javaHome && 'Java 17+'].filter(Boolean);
  if (missing.length) {
    const msg = `verify-models: ${missing.join(', ')} not found (node scripts/verify-models.mjs --install puts them in ${HOME}); ${CHECKS.length} model checks not run`;
    if (opt.require) (console.error(msg), process.exit(2));
    console.log(msg);
    process.exit(0);
  }
  const version = (cmd, args) => (spawnSync(cmd, args, { encoding: 'utf8' }).stdout || '').trim().split('\n')[0];
  const toolInfo = {
    quint: version(tools.quint, ['--version']),
    apalache: opt.quick ? null : (version(tools.apalache, ['version']) || VERSIONS.apalache),
    java: opt.quick ? null : String(javaMajor(path.join(tools.javaHome, 'bin', 'java'))),
  };

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-verify-models-'));
  const checks = CHECKS.filter((c) => !opt.only || opt.only.has(c.spec));
  const results = [];
  const t0 = Date.now();
  if (!opt.json) console.log(`verify-models: ${checks.length} checks · quint run (${opt.samples} samples × 12 steps)${opt.quick ? '' : ` + Apalache (every path ≤ ${opt.bound} steps)`} · one at a time`);
  for (const c of checks) {
    const sim = simulate(tools.quint, c);
    const bmc = opt.quick ? null : bounded(tools, c, work);
    const ok = pass(c, sim, bmc);
    const r = { spec: c.spec, module: c.module, invariant: c.inv, role: c.role, expect: c.role === 'gate' ? 'holds' : 'violated', ...(c.bug ? { bug: c.bug } : {}), simulation: sim, ...(bmc ? { apalache: bmc } : {}), pass: ok };
    results.push(r);
    if (!opt.json) {
      const what = bmc ? (bmc.result === 'proved' ? `PROVED ≤ ${bmc.bound} steps` : bmc.result === 'violated' ? `VIOLATED, shortest counterexample ${bmc.steps ?? '?'} steps` : 'Apalache error') : sim.result === 'no-violation' ? `no violation in ${sim.samples} runs` : sim.result.toUpperCase();
      console.log(`${ok ? '✓' : '✗'} ${c.role.padEnd(10)} ${c.spec.padEnd(22)} ${c.module.padEnd(11)} ${c.inv.padEnd(28)} ${what}${c.role === 'regression' ? ' (expected)' : ''}  ${((sim.ms + (bmc?.ms ?? 0)) / 1000).toFixed(1)} s`);
      if (!ok) console.log(`    ${(bmc?.error || sim.error || (c.role === 'gate' ? 'a counterexample to a gate invariant' : 'the bug is no longer reproduced: the invariant may be vacuous')).split('\n').join('\n    ')}`);
    }
  }
  fs.rmSync(work, { recursive: true, force: true });

  const git = (...a) => spawnSync('git', a, { cwd: REPO, encoding: 'utf8' }).stdout.trim();
  const gates = results.filter((r) => r.role === 'gate');
  const regs = results.filter((r) => r.role === 'regression');
  const report = {
    kind: 'kriya-formal-proof-report',
    version: 1,
    generatedAt: new Date().toISOString(),
    commit: git('rev-parse', 'HEAD') || null,
    dirty: git('status', '--porcelain', '--untracked-files=no', '--', 'specs', 'server', 'web', 'deploy') !== '',
    host: `${process.platform}/${process.arch}`, // never the machine name: this report is committed to the public repo
    tools: toolInfo,
    method: { simulation: { samples: opt.samples, maxSteps: 12, seed: 1 }, ...(opt.quick ? {} : { apalache: { bound: opt.bound } }) },
    summary: {
      checks: results.length,
      gates: gates.length,
      gatesProved: gates.filter((r) => r.pass).length,
      regressions: regs.length,
      regressionsReproduced: regs.filter((r) => r.pass).length,
      counterexamplesToGates: gates.filter((r) => r.simulation.result === 'violated' || r.apalache?.result === 'violated').length,
      failures: results.filter((r) => !r.pass).length,
      seconds: Math.round(ms(t0) / 100) / 10,
      ok: results.every((r) => r.pass),
    },
    specs: [...new Set(results.map((r) => r.spec))].map((spec) => ({
      spec,
      gates: gates.filter((r) => r.spec === spec).map((r) => ({ module: r.module, invariant: r.invariant, status: r.pass ? (r.apalache ? `proved ≤ ${r.apalache.bound} steps` : 'no violation (simulation)') : 'FAILED' })),
    })),
    results,
  };
  fs.mkdirSync(path.dirname(opt.out), { recursive: true });
  fs.writeFileSync(opt.out, `${JSON.stringify(report, null, 2)}\n`);
  if (opt.json) process.stdout.write(`${JSON.stringify(report.summary)}\n`);
  else console.log(`verify-models: ${report.summary.gatesProved}/${gates.length} gate invariants ${opt.quick ? 'hold in simulation' : 'proved'}, ${report.summary.regressionsReproduced}/${regs.length} regressions reproduced, ${report.summary.counterexamplesToGates} counterexamples to gates · ${report.summary.seconds} s → ${path.relative(REPO, opt.out) || opt.out}`);
  process.exit(report.summary.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    opt = parseOpts(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  main();
}
