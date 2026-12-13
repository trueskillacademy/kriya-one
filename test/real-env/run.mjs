#!/usr/bin/env node
// REAL-ENV runner: one command per machine (REPORT nat-sim-vs-real-gaps §5.4).
//
//   node test/real-env/run.mjs --machine mac|linux|windows --tier p0 --lab <Lab artefact> [--release <release artefact>]
//        [--n1 <Lab artefact N+1> [--n2 <Lab artefact N+2>]] [--out DIR] [--only <pattern>[,<pattern>…]] [--no-install] [--stop]
//        [--build-linux --electron-zip FILE --electron-sums FILE]          (Linux: build the artefacts from this checkout)
//
// 1. installs the Lab artefact (unless --no-install) the platform's way and launches the real Lab app (Electron;
//    first launch: the mode picker's "This computer" is clicked over CDP), 2. starts the control sidecar from a copy
//    of the installed app's lab/sidecar outside the bundle (an upgrade must not delete it under itself), 3. signs in to
//    the Lab like a browser (first run: a random Lab password, kept 0600 in ~/KriyaLab/lab-control), 4. runs the tier's
//    tests one file at a time (node --test --test-concurrency=1), 5. writes results.jsonl, budget.json, screenshots/,
//    stream-snapshots/, REPORT.md and report.html to --out. The Lab is kept (lived-in) unless --stop.
// Real turns only with REAL_ENV_TOKENS=1 (budget: REAL_ENV_BUDGET_USD, default 1; REAL_ENV_TOKEN_BUDGET).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const { values: o } = parseArgs({
  options: {
    machine: { type: 'string', default: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux' },
    tier: { type: 'string', default: 'p0' },
    lab: { type: 'string', default: '' },
    release: { type: 'string', default: '' },
    n1: { type: 'string', default: '' },
    n2: { type: 'string', default: '' },
    out: { type: 'string', default: '' },
    only: { type: 'string', default: '' },
    'no-install': { type: 'boolean', default: false },
    stop: { type: 'boolean', default: false },
    'build-linux': { type: 'boolean', default: false },
    'electron-zip': { type: 'string', default: '' },
    'electron-sums': { type: 'string', default: '' },
    'report-only': { type: 'boolean', default: false },
    // Linux hosts whose AppArmor blocks bubblewrap (Ubuntu 24.04+ without /etc/apparmor.d/bwrap): record the guard
    // state as a result, then take Kriya's own documented opt-out (kriya-native.sh --unguarded) for the Lab AND the
    // release twin, so the rest of the tier still runs real turns. Without it the engine tests fail on such a host.
    'unguarded-host': { type: 'boolean', default: false },
  },
});

const OUT = path.resolve(o.out || path.join(process.cwd(), `real-env-${o.machine}-${o.tier}-${new Date().toISOString().replace(/[:.]/g, '-')}`));
fs.mkdirSync(path.join(OUT, 'screenshots'), { recursive: true });
const LAB_DIR = process.env.KRIYA_LAB_DIR || path.join(os.homedir(), 'KriyaLab');
const CONTROL = path.join(LAB_DIR, 'lab-control');
const log = (...a) => console.log(`[real-env ${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const runInfo = { machine: o.machine, tier: o.tier, host: os.hostname(), platform: `${process.platform}/${process.arch}`, startedAt: new Date().toISOString(), repoCommit: spawnSync('git', ['-C', REPO, 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).stdout.trim(), artefacts: {}, tokens: process.env.REAL_ENV_TOKENS === '1', budgetUsd: Number(process.env.REAL_ENV_BUDGET_USD || '1') };

async function main() {
  if (o['report-only']) return writeReport();
  // ------------------------------------------------ artefacts
  if (o['build-linux']) {
    const { buildLinux } = await import('./lib/build-linux.mjs');
    const art = path.join(LAB_DIR, 'artefacts');
    const ez = o['electron-zip'];
    const es = o['electron-sums'];
    log('building the Linux release + Lab (N, N+1, N+2) from this checkout');
    const stamp = Date.now();
    process.env.KRIYA_BUILD_ID = '';
    const rel = buildLinux({ flavor: 'release', out: path.join(art, 'release'), electronZip: ez, electronSums: es });
    const mk = (tag, i) => {
      process.env.KRIYA_BUILD_ID = `${JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version}+${runInfo.repoCommit}.lab-${tag}.${stamp + i}`;
      try {
        return buildLinux({ flavor: 'lab', out: path.join(art, tag), electronZip: ez, electronSums: es });
      } finally {
        delete process.env.KRIYA_BUILD_ID;
      }
    };
    const n = mk('n', 0);
    const n1 = mk('n1', 1);
    const n2 = mk('n2', 2);
    o.release ||= rel.dir;
    o.lab ||= n.dir;
    o.n1 ||= n1.dir;
    o.n2 ||= n2.dir;
    runInfo.build = { release: rel.build, n: n.build, n1: n1.build, n2: n2.build, electron: rel.electron };
  }
  runInfo.artefacts = { lab: o.lab, release: o.release, n1: o.n1, n2: o.n2 };
  const { install, launch, installTarget } = await import('./sidecar/lifecycle.mjs');

  // ------------------------------------------------ install + launch the Lab
  if (!o['no-install']) {
    if (!o.lab) throw new Error('--lab <artefact> is needed (or --no-install for a Lab that is installed already)');
    log(`installing the Lab from ${o.lab}`);
    runInfo.install = install({ artifact: o.lab, overwrite: true });
  }
  const t = installTarget();
  if (process.platform === 'linux' && !process.env.REAL_ENV_WAYLAND_DISPLAY && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) await startLinuxDisplay();
  await startSidecar(t.appRoot);
  const { get, post, waitFor } = await import('./lib/lab.mjs');
  const st0 = await get('/state').catch(() => null);
  if (!(await get('/window').catch(() => ({ up: false }))).up) {
    log('launching the Lab app');
    runInfo.launch = await post('/app/launch');
    await sleep(4000);
  }
  // first launch: the mode picker ("This computer") — clicked in the real window
  const w = await waitFor(() => get('/window').then((x) => (x.up ? x : null)), { timeoutMs: 90_000, what: 'the Lab window (CDP)' }).catch((e) => ({ up: false, error: e.message }));
  runInfo.window = w;
  if (w.up && /welcome\.html/.test(w.url || '')) {
    log('first launch: choosing "This computer" in the welcome window');
    await post('/ui/click', { selector: '#card-local' });
  }
  log('waiting for the Lab backend');
  await waitFor(() => get('/state').then((s) => (s.healthy ? s : null)), { timeoutMs: 600_000, everyMs: 3000, what: 'the Lab backend /healthz' });
  await hostGuard(t.appRoot);
  runInfo.signin = await post('/signin', { engine: 'claude', model: process.env.REAL_ENV_MODEL_CLAUDE || 'claude-haiku-5-5', effort: process.env.REAL_ENV_EFFORT || 'low' });
  // every run starts on Claude Code (the tests switch from there). A Lab left on Codex / Antigravity by an earlier run
  // may be "working" for good (the leftover-pane finding, p0/07), so it is switched back first, not waited for.
  const m0 = (await get('/state')).master;
  if (m0 && m0.harness && m0.harness !== 'claude') {
    log(`the Lab master is on ${m0.harness} (${m0.status}) from an earlier run: switching it back to Claude Code`);
    runInfo.startEngine = { from: m0.harness, status: m0.status };
    await post('/engine/switch', { engine: 'claude', model: process.env.REAL_ENV_MODEL_CLAUDE || 'claude-haiku-5-5', effort: process.env.REAL_ENV_EFFORT || 'low', wait: false });
  }
  await waitFor(() => get('/state').then((s) => (s.master && ['idle', 'attention'].includes(s.master.status) ? s : null)), { timeoutMs: 300_000, everyMs: 3000, what: 'the Lab master idle' });
  runInfo.stateAtStart = summarizeState(await get('/state'));
  runInfo.stateBefore = st0 ? summarizeState(st0) : null;

  // ------------------------------------------------ tests
  const dir = path.join(HERE, o.tier);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.mjs') && (!o.only || o.only.split(',').some((p) => p && f.includes(p)))).sort();
  const env = { ...process.env, REAL_ENV_OUT: OUT, REAL_ENV_TIER: o.tier, REAL_ENV_REPO: REPO, REAL_ENV_MACHINE: o.machine, REAL_ENV_RELEASE_ARTIFACT: o.release || process.env.REAL_ENV_RELEASE_ARTIFACT || '', REAL_ENV_BUILD_N1: o.n1 || process.env.REAL_ENV_BUILD_N1 || '', REAL_ENV_BUILD_N2: o.n2 || process.env.REAL_ENV_BUILD_N2 || '', REAL_ENV_BUILD_N: o.lab || process.env.REAL_ENV_BUILD_N || '', REAL_ENV_UNGUARDED: process.env.REAL_ENV_UNGUARDED || '' };
  runInfo.files = [];
  for (const f of files) {
    log(`▶ ${o.tier}/${f}`);
    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=spec', path.join(dir, f)], { env, encoding: 'utf8', timeout: 60 * 60_000, maxBuffer: 64 * 1024 * 1024 });
    fs.writeFileSync(path.join(OUT, `${f}.log`), `${r.stdout}\n${r.stderr}`);
    const s = (k) => Number((r.stdout.match(new RegExp(`^ℹ ${k} (\\d+)`, 'm')) ?? [0, 0])[1]);
    runInfo.files.push({ file: f, exit: r.status, ms: Date.now() - t0, pass: s('pass'), fail: s('fail'), skipped: s('skipped') });
    log(`  ${r.status === 0 ? 'ok' : 'FAILED'} (${s('pass')} pass, ${s('fail')} fail, ${s('skipped')} skipped, ${Math.round((Date.now() - t0) / 1000)} s)`);
  }
  runInfo.stateAtEnd = summarizeState(await get('/state').catch(() => ({})));
  if (o.stop) {
    log('stopping the Lab (--stop)');
    await post('/app/quit', { stopBackend: true }).catch(() => {});
  }
  runInfo.endedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT, 'run.json'), JSON.stringify(runInfo, null, 2) + '\n');
  writeReport();
  stopSidecar();
  const failed = runInfo.files.reduce((n, f) => n + (f.exit === 0 ? 0 : 1), 0);
  log(`done: ${OUT}/REPORT.md (${failed} file(s) failed)`);
  process.exitCode = failed ? 1 : 0;
}

/** The Lab's guard on this host: a result of its own; --unguarded-host takes the documented opt-out when it is down. */
async function hostGuard(appRoot) {
  const { get, waitFor } = await import('./lib/lab.mjs');
  const sec = await get('/security').catch(() => null);
  const g = sec?.guard ?? null;
  runInfo.hostGuard = g ? { state: g.state, backend: g.backend, reason: g.reason ?? null, fix: g.hint ?? null } : null;
  if (process.platform === 'linux' && runInfo.hostGuard) {
    // the host itself, whatever the Lab was told: can bubblewrap make a user namespace here?
    const b = spawnSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', 'true'], { encoding: 'utf8', timeout: 20_000 });
    runInfo.hostGuard.bwrapProbe = b.error ? `not run: ${b.error.code}` : b.status === 0 ? 'ok' : (b.stderr || '').trim().split('\n')[0];
  }
  const line = { ts: new Date().toISOString(), host: os.hostname(), platform: `${process.platform}/${process.arch}`, tier: o.tier, id: 'host.native-guard', ok: g ? g.state === 'on' : null, guard: runInfo.hostGuard };
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify(line) + '\n');
  if (g?.state === 'unguarded' && o['unguarded-host']) {
    // a rerun on a Lab that already took the opt-out: the tests compare against an unguarded twin too
    process.env.REAL_ENV_UNGUARDED = '1';
    runInfo.unguarded = { how: 'kept from an earlier --unguarded-host run (KRIYA_NATIVE_GUARD=unguarded)', why: runInfo.hostGuard.bwrapProbe ?? null };
    return log('the Lab runs unguarded already (an earlier --unguarded-host run); the release twin will too');
  }
  if (g?.state !== 'unavailable') return;
  log(`the native guard is unavailable on this host: ${g.reason}`);
  log(`  fix (root): ${g.hint}`);
  if (!o['unguarded-host']) return log('  continuing guarded (engine tests will fail here); --unguarded-host takes Kriya\'s documented opt-out');
  const sh = path.join(appRoot, 'deploy', 'one', 'kriya-native.sh');
  const { cleanEnv } = await import('./sidecar/paths.mjs');
  const common = ['--name', 'lab', '--port', '8830', '--data', LAB_DIR, '--app-root', appRoot];
  for (const args of [['install', '--no-open', '--unguarded', ...common], ['restart', ...common]]) {
    const r = spawnSync('/bin/sh', [sh, ...args], { env: cleanEnv(), encoding: 'utf8', timeout: 300_000 });
    if (r.status !== 0) throw new Error(`kriya-native.sh ${args[0]} --unguarded: exit ${r.status}: ${(r.stdout + r.stderr).slice(-800)}`);
  }
  process.env.REAL_ENV_UNGUARDED = '1';
  runInfo.unguarded = { how: 'kriya-native.sh install --unguarded (KRIYA_NATIVE_GUARD=unguarded) for the Lab and the release twin', why: g.reason };
  await waitFor(() => get('/security').then((x) => (x?.guard?.state === 'unguarded' ? x : null)), { timeoutMs: 300_000, everyMs: 3000, what: 'the Lab back up unguarded' });
  log('  the Lab now runs unguarded (KRIYA_NATIVE_GUARD=unguarded); the release twin will too');
}

function summarizeState(s) {
  return { healthy: s.healthy, version: s.version, build: s.build, backendPid: s.backendPid, appRoot: s.appRoot, master: s.master ? { status: s.master.status, harness: s.master.harness, model: s.master.model, contextPct: s.master.contextPct } : null, tmux: s.tmux ? { running: s.tmux.running, serverPid: s.tmux.serverPid, serverCwd: s.tmux.serverCwd } : null, cdp: !!s.cdp };
}

/**
 * Linux without a desktop session: a headless GNOME Shell Wayland compositor for the Lab window (no root needed),
 * its runtime dir in ~/KriyaLab/lab-control/wl. Kept running with the Lab (the window lives on it).
 */
async function startLinuxDisplay() {
  const rt = path.join(CONTROL, 'wl');
  const sock = path.join(rt, 'kriya-lab-wl');
  const alive = () => new Promise((res) => {
    const c = net.connect(sock, () => (c.end(), res(true)));
    c.on('error', () => res(false));
  });
  if (fs.existsSync(sock) && (await alive())) {
    process.env.REAL_ENV_WAYLAND_DISPLAY = sock;
    runInfo.display = { reused: sock };
    return;
  }
  fs.rmSync(rt, { recursive: true, force: true });
  fs.mkdirSync(rt, { recursive: true, mode: 0o700 });
  const logFd = fs.openSync(path.join(CONTROL, 'gnome-shell.log'), 'a');
  const child = spawn('dbus-run-session', ['--', 'gnome-shell', '--headless', '--wayland', '--no-x11', '--wayland-display=kriya-lab-wl', '--virtual-monitor', '1280x860'], { env: { HOME: os.homedir(), PATH: process.env.PATH, XDG_RUNTIME_DIR: rt }, detached: true, stdio: ['ignore', logFd, logFd] });
  child.unref();
  for (let i = 0; i < 60 && !fs.existsSync(sock); i++) await sleep(500);
  if (!fs.existsSync(sock)) throw new Error(`no headless Wayland display (see ${CONTROL}/gnome-shell.log); set REAL_ENV_WAYLAND_DISPLAY or DISPLAY`);
  process.env.REAL_ENV_WAYLAND_DISPLAY = sock;
  runInfo.display = { started: sock, pid: child.pid, how: 'gnome-shell --headless --wayland --virtual-monitor 1280x860' };
  log(`headless Wayland display for the Lab window: ${sock}`);
}

let sidecarChild = null;
async function startSidecar(appRoot) {
  // run it from a copy outside the app bundle (an upgrade replaces the bundle while the sidecar runs)
  // the checkout's sidecar (same commit as the tests); the copy inside the Lab app is for a machine with only the artefact
  const src = fs.existsSync(path.join(HERE, 'sidecar', 'server.mjs')) ? path.join(HERE, 'sidecar') : path.join(appRoot, 'lab', 'sidecar');
  const dst = path.join(CONTROL, 'sidecar');
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(CONTROL, { recursive: true, mode: 0o700 });
  fs.cpSync(src, dst, { recursive: true });
  runInfo.sidecar = { from: src };
  const { cleanEnv } = await import('./sidecar/paths.mjs');
  const logFile = fs.openSync(path.join(OUT, 'sidecar.log'), 'a');
  fs.rmSync(path.join(CONTROL, 'control.json'), { force: true });
  sidecarChild = spawn(process.execPath, [path.join(dst, 'server.mjs')], { env: cleanEnv(process.env, { REAL_ENV_REPO: REPO, ...(process.env.KRIYA_LAB_DIR ? { KRIYA_LAB_DIR: process.env.KRIYA_LAB_DIR } : {}), ...(process.env.CHROMIUM_PATH ? { CHROMIUM_PATH: process.env.CHROMIUM_PATH } : {}), ...(process.env.REAL_ENV_WAYLAND_DISPLAY ? { REAL_ENV_WAYLAND_DISPLAY: process.env.REAL_ENV_WAYLAND_DISPLAY } : {}) }), stdio: ['ignore', logFile, logFile], cwd: CONTROL });
  for (let i = 0; i < 60 && !fs.existsSync(path.join(CONTROL, 'control.json')); i++) await sleep(250);
  if (!fs.existsSync(path.join(CONTROL, 'control.json'))) throw new Error(`the sidecar did not start (see ${OUT}/sidecar.log)`);
  runInfo.sidecar.control = JSON.parse(fs.readFileSync(path.join(CONTROL, 'control.json'), 'utf8'));
  log(`sidecar on 127.0.0.1:${runInfo.sidecar.control.port} (pid ${runInfo.sidecar.control.pid})`);
}
function stopSidecar() {
  try {
    sidecarChild?.kill('SIGTERM');
  } catch {
    /* gone */
  }
}

// ------------------------------------------------ report
function writeReport() {
  const lines = fs.existsSync(path.join(OUT, 'results.jsonl')) ? fs.readFileSync(path.join(OUT, 'results.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const info = fs.existsSync(path.join(OUT, 'run.json')) ? JSON.parse(fs.readFileSync(path.join(OUT, 'run.json'), 'utf8')) : runInfo;
  let budget = null;
  try {
    budget = JSON.parse(fs.readFileSync(path.join(OUT, 'budget.json'), 'utf8'));
  } catch {
    /* no turns */
  }
  const shots = fs.existsSync(path.join(OUT, 'screenshots')) ? fs.readdirSync(path.join(OUT, 'screenshots')).sort() : [];
  const mark = (ok) => (ok === true ? 'PASS' : ok === false ? 'FAIL' : 'SKIP');
  const pass = lines.filter((l) => l.ok === true).length;
  const fail = lines.filter((l) => l.ok === false).length;
  const skip = lines.filter((l) => l.ok === null).length;
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const brief = (l) => {
    const { ts, host, platform, tier, id, ok, ...rest } = l;
    return JSON.stringify(rest).slice(0, 400);
  };
  const md = [
    `# REAL-ENV ${info.tier?.toUpperCase()} · ${info.machine} (${info.host}, ${info.platform})`,
    '',
    `- Commit: \`${info.repoCommit}\`  ·  started ${info.startedAt}  ·  ended ${info.endedAt ?? '(running)'}`,
    `- Artefacts: ${Object.entries(info.artefacts || {}).filter(([, v]) => v).map(([k, v]) => `${k} \`${v}\``).join(', ') || '(installed Lab)'}`,
    info.build ? `- Builds: ${Object.entries(info.build).filter(([k]) => k !== 'electron').map(([k, v]) => `${k} \`${v}\``).join(', ')}${info.build.electron ? `; Electron \`${info.build.electron.zip}\` sha256 \`${info.build.electron.sha256.slice(0, 16)}…\`` : ''}` : '',
    `- Real turns: ${info.tokens ? 'on (REAL_ENV_TOKENS=1)' : 'off'}; budget $${info.budgetUsd}`,
    budget ? `- Spent: ${budget.turns} turns, $${budget.usd.toFixed(4)} reported cost, ${budget.tokens} tokens counted; by engine: ${Object.entries(budget.byEngine).map(([e, v]) => `${e} ${v.turns} turns / $${v.usd.toFixed(4)}`).join(', ')}` : '- Spent: no real turns',
    `- Checks: **${pass} pass, ${fail} fail, ${skip} skipped**`,
    '',
    '## Test files',
    '',
    '| File | Exit | Pass | Fail | Skipped | Time |',
    '|---|---|---|---|---|---|',
    ...(info.files || []).map((f) => `| ${f.file} | ${f.exit} | ${f.pass} | ${f.fail} | ${f.skipped} | ${Math.round(f.ms / 1000)} s |`),
    '',
    '## Checks',
    '',
    '| Result | Check | Detail |',
    '|---|---|---|',
    ...lines.map((l) => `| ${mark(l.ok)} | \`${l.id}\` | ${l.skipped ? `skipped: ${l.skipped}` : brief(l).replace(/\|/g, '\\|')} |`),
    '',
    '## Screenshots',
    '',
    ...shots.map((s) => (s.endsWith('.png') ? `- ![${s}](screenshots/${s})` : `- [${s}](screenshots/${s})`)),
    '',
  ].filter((x) => x !== '');
  fs.writeFileSync(path.join(OUT, 'REPORT.md'), md.join('\n') + '\n');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>REAL-ENV ${esc(info.machine)} ${esc(info.tier)}</title><style>body{font:14px system-ui;margin:2rem;max-width:1200px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:4px 6px;vertical-align:top;font-size:12px}.PASS{color:#06702d}.FAIL{color:#b00020;font-weight:600}.SKIP{color:#8a6d00}img{max-width:560px;border:1px solid #ccc;margin:4px}</style></head><body>
<h1>REAL-ENV ${esc(info.tier)} · ${esc(info.machine)} (${esc(info.host)})</h1><p>Commit ${esc(info.repoCommit)} · ${pass} pass, ${fail} fail, ${skip} skipped${budget ? ` · ${budget.turns} turns, $${budget.usd.toFixed(4)}` : ''}</p>
<table><tr><th>Result</th><th>Check</th><th>Detail</th></tr>${lines.map((l) => `<tr><td class="${mark(l.ok)}">${mark(l.ok)}</td><td>${esc(l.id)}</td><td>${esc(l.skipped ? `skipped: ${l.skipped}` : brief(l))}</td></tr>`).join('')}</table>
<h2>Screenshots</h2>${shots.filter((s) => s.endsWith('.png')).map((s) => `<figure><img src="screenshots/${esc(s)}"><figcaption>${esc(s)}</figcaption></figure>`).join('')}</body></html>`;
  fs.writeFileSync(path.join(OUT, 'report.html'), html);
}

main().catch((e) => {
  console.error(`real-env: ${e.stack || e.message}`);
  runInfo.error = e.message;
  try {
    fs.writeFileSync(path.join(OUT, 'run.json'), JSON.stringify(runInfo, null, 2) + '\n');
    writeReport();
  } catch {
    /* best effort */
  }
  stopSidecar();
  process.exitCode = 2;
});
