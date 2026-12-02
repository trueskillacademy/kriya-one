#!/usr/bin/env node
// One entry point for every test suite (see CONTRIBUTING.md):
//   node scripts/test.mjs [unit|browser|tools|all] [options] [files…]      (npm test = all)
// unit     the server's *.test.ts (test/, test/injection/), excluding the browser ones
// browser  the *-browser test files plus tools/*/test/*.browser.mjs (needs Chromium)
// tools    the tools' own tests (tools/*/test/*-test.mjs)
// Files run side by side, each in its own process group with its own TMPDIR and KRIYA_DATA; a file that
// runs past its timeout is killed and reported, and whatever a file leaves running is killed when it ends.
// Options (or env):
//   --jobs N           (KRIYA_TEST_JOBS)          files at once; default by the CPU count (8 cores: 8, 20 cores: 14, at most 16)
//   --browser-jobs N   (KRIYA_TEST_BROWSER_JOBS)  of those, files that start Chromium; default 4 (20 cores: 8, at most 10)
// When the machine is busier than its cores (someone else's run, a build), fewer files start at once: see `calm`.
//   --timeout S        (KRIYA_TEST_TIMEOUT)       per-file timeout in seconds; default 300 (browser files 600)
//   --changed [REF]    only the files the changes since the merge base with REF (default main) touch
//                      (`npm run test:changed`; see scripts/test-select.mjs)
//   --failed           only the files that failed in the last run (`npm run test:failed`)
//   --shard I/N        (KRIYA_TEST_SHARD)         only every Nth file from the Ith (1-based) of those picked: CI
//                      splits the browser suite over parallel jobs this way (.github/workflows/ci.yml)
//   --repeat N         run each picked file N times (side by side, as the jobs allow): how to look for a flake,
//                      e.g. `node scripts/test.mjs --repeat 20 test/voicecues-browser.test.ts`
//   --list             print the files that would run, and stop
//   --verbose          print each file's output as it finishes, not only the failures'
// A failed file's whole output is also kept in node_modules/.cache/kriya-test/logs/ until the next run.
//   files…             only these test files (paths, or a part of the name)
// KRIYA_TEST_KEEP=1 keeps the per-file temp folders. KRIYA_TEST_LEAKS=fail fails a file that leaves processes behind.
// A file starts only when the user has inotify instances to spare for it (see NEED; KRIYA_TEST_INOTIFY=off: no check).
// Chromium: CHROMIUM_PATH, else the newest Playwright Chromium in ~/.cache/ms-playwright or /opt/ms-playwright.
// KRIYA_TEST_OFFLINE=1: it runs without internet (names other than localhost don't resolve: see `offline`).
// Docker e2e tests (test/e2e/) are not run here: see CONTRIBUTING.md.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedPaths, select } from './test-select.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// (KRIYA_TEST_STATE: somewhere else for it, e.g. when several worktrees share one node_modules through a symlink.)
const STATE = process.env.KRIYA_TEST_STATE || path.join(REPO, 'node_modules', '.cache', 'kriya-test');

// ---------------------------------------------------------------- arguments

const argv = process.argv.slice(2);
const opt = { suites: [], files: [], changed: null, failed: false, list: false, verbose: false, repeat: 1, shard: process.env.KRIYA_TEST_SHARD || '' };
const num = (v, name) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) usage(`${name} must be a positive number, got ${v}`);
  return n;
};
function usage(msg) {
  if (msg) console.error(`scripts/test.mjs: ${msg}`);
  console.error('usage: node scripts/test.mjs [unit|browser|tools|all] [--jobs N] [--browser-jobs N] [--timeout S] [--changed [REF]] [--failed] [--shard I/N] [--repeat N] [--list] [--verbose] [files…]');
  process.exit(2);
}
const cpus = os.availableParallelism?.() ?? os.cpus().length;
// Tuned to the cores: up to 8 cores one file per core (4 of them with Chromium, as before); past that, half of each
// further core for a file and 0.4 for a Chromium file (a browser file is a server, a Chromium and often a tmux: ~2
// busy processes), capped at 16 and 10. 20 cores: 14 files, 8 with Chromium. CI's 2-core runners set both by env.
const defaultJobs = cpus <= 8 ? cpus : Math.min(16, 8 + Math.floor((cpus - 8) / 2));
const defaultBrowserJobs = cpus <= 8 ? 4 : Math.min(10, 4 + Math.floor((cpus - 8) * 0.4));
let jobs = process.env.KRIYA_TEST_JOBS ? num(process.env.KRIYA_TEST_JOBS, 'KRIYA_TEST_JOBS') : defaultJobs;
let browserJobs = process.env.KRIYA_TEST_BROWSER_JOBS ? num(process.env.KRIYA_TEST_BROWSER_JOBS, 'KRIYA_TEST_BROWSER_JOBS') : null;
let timeoutS = process.env.KRIYA_TEST_TIMEOUT ? num(process.env.KRIYA_TEST_TIMEOUT, 'KRIYA_TEST_TIMEOUT') : null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const val = () => (a.includes('=') ? a.split('=').slice(1).join('=') : argv[++i]);
  if (/^--jobs(=|$)/.test(a) || a === '-j') jobs = num(val(), '--jobs');
  else if (/^--browser-jobs(=|$)/.test(a)) browserJobs = num(val(), '--browser-jobs');
  else if (/^--timeout(=|$)/.test(a)) timeoutS = num(val(), '--timeout');
  else if (a.startsWith('--changed=')) opt.changed = val();
  else if (a === '--changed') opt.changed = argv[i + 1] && !argv[i + 1].startsWith('-') && !/\.(ts|mjs)$/.test(argv[i + 1]) && !['unit', 'browser', 'tools', 'all'].includes(argv[i + 1]) ? argv[++i] : '';
  else if (a === '--failed') opt.failed = true;
  else if (/^--shard(=|$)/.test(a)) opt.shard = val();
  else if (/^--repeat(=|$)/.test(a)) opt.repeat = Math.floor(num(val(), '--repeat'));
  else if (a === '--list') opt.list = true;
  else if (a === '--verbose' || a === '-v') opt.verbose = true;
  else if (a === '--help' || a === '-h') usage();
  else if (a.startsWith('-')) usage(`unknown option ${a}`);
  else if (['unit', 'browser', 'tools', 'all'].includes(a)) opt.suites.push(a);
  else opt.files.push(a);
}
browserJobs = Math.min(browserJobs ?? defaultBrowserJobs, jobs);

// ---------------------------------------------------------------- the files

function chromium() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  for (const root of [path.join(os.homedir(), '.cache', 'ms-playwright'), '/opt/ms-playwright']) {
    if (!fs.existsSync(root)) continue;
    // Playwright's own builds only (revisions in the thousands; a 6-digit one is an old Puppeteer download), newest first.
    const rev = (d) => Number(d.split('-')[1]);
    const builds = fs.readdirSync(root).filter((d) => /^chromium-\d{1,5}$/.test(d)).sort((a, b) => rev(b) - rev(a));
    for (const b of builds) {
      for (const sub of fs.readdirSync(path.join(root, b)).filter((d) => d.startsWith('chrome-linux'))) {
        const bin = path.join(root, b, sub, 'chrome');
        if (fs.existsSync(bin)) return bin;
      }
    }
  }
  return '';
}

const list = (dir, re) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => re.test(f)).sort().map((f) => path.join(dir, f)) : []);
const isBrowser = (f) => /-browser\.test\.ts$/.test(f);
const tools = fs.readdirSync(path.join(REPO, 'tools')).sort();

const suites = {
  unit: () => [
    ...list(path.join(REPO, 'test'), /\.test\.ts$/).filter((f) => !isBrowser(f)).map((file) => ({ file, cwd: REPO })),
    // The red-team suite (the prompt-injection guard, docs/PROMPT-INJECTION.md).
    ...list(path.join(REPO, 'test', 'injection'), /\.test\.ts$/).filter((f) => !isBrowser(f)).map((file) => ({ file, cwd: REPO })),
  ],
  browser: () => [
    ...list(path.join(REPO, 'test'), /-browser\.test\.ts$/).map((file) => ({ file, cwd: REPO })),
    ...list(path.join(REPO, 'test', 'injection'), /-browser\.test\.ts$/).map((file) => ({ file, cwd: REPO })),
    ...tools.flatMap((t) => list(path.join(REPO, 'tools', t, 'test'), /\.browser\.mjs$/).map((file) => ({ file, cwd: path.join(REPO, 'tools', t) }))),
  ],
  tools: () => tools.flatMap((t) => list(path.join(REPO, 'tools', t, 'test'), /-test\.mjs$/).map((file) => ({ file, cwd: path.join(REPO, 'tools', t), plain: true }))),
};

const order = !opt.suites.length || opt.suites.includes('all') ? ['unit', 'browser', 'tools'] : opt.suites;
let all = order.flatMap((kind) => suites[kind]().map((j) => ({ ...j, kind, rel: path.relative(REPO, j.file) })));

const readJson = (f, dflt) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(STATE, f), 'utf8'));
  } catch {
    return dflt;
  }
};
const writeJson = (f, v) => {
  try {
    fs.mkdirSync(STATE, { recursive: true });
    fs.writeFileSync(path.join(STATE, f), JSON.stringify(v, null, 1));
  } catch {
    /* a read-only checkout: no cache */
  }
};

if (opt.files.length) {
  all = all.filter((j) => opt.files.some((f) => j.rel === path.relative(REPO, path.resolve(f)) || j.rel.includes(f)));
  if (!all.length) usage(`no test file matches ${opt.files.join(' ')}`);
}
if (opt.failed) {
  const last = new Set(readJson('last-failed.json', []));
  all = all.filter((j) => last.has(j.rel));
  console.log(last.size ? `▶ rerunning the ${all.length} file(s) that failed last time` : '▶ no failed files recorded: nothing to rerun');
  if (!all.length) process.exit(0);
}
if (opt.changed !== null) {
  const { base, paths } = changedPaths(REPO, opt.changed || undefined);
  const touch = readJson('touch-map.json', null);
  const { picked, uncovered } = select(REPO, all, paths, touch);
  if (touch) console.log(`  (web/ changes: the tests that loaded the file in the coverage run of ${touch.commit}, ${touch.date})`);
  console.log(`▶ ${paths.length} changed path(s) since ${base.slice(0, 10)}; ${picked.size} test file(s) touch them`);
  for (const [j, why] of picked) console.log(`  ${j.rel}  ← ${why}`);
  if (uncovered.length) console.log(`  no test file reaches: ${uncovered.join(', ')}`);
  all = all.filter((j) => picked.has(j));
  if (!all.length) process.exit(0);
}
if (opt.shard) {
  const m = /^(\d+)\/(\d+)$/.exec(opt.shard);
  const [k, n] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
  if (!(n >= 1 && k >= 1 && k <= n)) usage(`--shard is I/N with 1 ≤ I ≤ N, got ${opt.shard}`);
  // Round robin over the sorted list, so the heavy files (audiorender, gmail, onesettings …) spread out.
  const before = all.length;
  all = all.filter((_, i) => i % n === k - 1);
  console.log(`▶ shard ${k} of ${n}: ${all.length} of ${before} files`);
  if (!all.length) process.exit(0);
}
if (opt.list) {
  // Written whole, and only then exit: into a pipe, stdout is asynchronous, and process.exit() right after many
  // console.log()s cut the list short on a busy machine (test-select.test.ts once read 184 of 328 files).
  await new Promise((r) => process.stdout.write(all.map((j) => `${j.rel}\n`).join(''), r));
  process.exit(0);
}
if (opt.repeat > 1) all = all.flatMap((j) => Array.from({ length: opt.repeat }, () => j));

// ---------------------------------------------------------------- running one file

const RUN = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-test-'));
const COVERAGE = process.env.KRIYA_COVERAGE_DIR || '';
const runId = path.basename(RUN);
const baseEnv = { ...process.env };
// A file must not find its runner's tmux (or an agent's): its own server only, on a socket named after its port or
// pid. (TMUX_TMPDIR stays as it is: kriya-host and the host subsystem start tmux with a clean environment without it.)
for (const k of ['TMUX', 'TMUX_PANE', 'NODE_TEST_CONTEXT']) delete baseEnv[k];
const chrome = chromium();
// KRIYA_TEST_OFFLINE=1: the tests' Chromium has no internet (names other than localhost don't resolve). A panel page
// carries the brand's web fonts as a stylesheet from fonts.googleapis.com, and a page's scripts wait for its
// stylesheets: every page load of every browser test waits on that request (about 150 ms of each load here), and
// what a test measures depends on whether the fonts came. Not the default yet: a few tests expect the web fonts'
// widths or a console without errors (the failed stylesheet is one); see CONTRIBUTING.md. CHROMIUM_PATH becomes a
// wrapper that adds the rule; a test's own --host-resolver-rules (*.example.test → 127.0.0.1) comes later on the
// command line and replaces it.
function offline(exe) {
  if (process.env.KRIYA_TEST_OFFLINE !== '1' || process.platform === 'win32') return exe;
  const wrapper = path.join(RUN, 'chromium');
  const q = (v) => `'${v.replace(/'/g, `'\\''`)}'`;
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${q(exe)} ${q('--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE *.localhost')} "$@"\n`, { mode: 0o755 });
  return wrapper;
}
if (chrome) baseEnv.CHROMIUM_PATH = offline(chrome);
else if (all.some((j) => j.kind === 'browser')) console.warn('scripts/test.mjs: no Chromium found; the browser tests will skip (set CHROMIUM_PATH)');

/**
 * Processes of ours that carry the file's token in their environment (they inherit it from the file, however far
 * down), or its TMPDIR: the agent server scrubs its children's environment (server/safeenv.ts) but passes TMPDIR on.
 * Or that name the file's folder on their command line: Chromium rewrites its environment block (its process titles
 * take that memory), but its --user-data-dir is under the file's temp folder.
 */
function tagged(token, dir) {
  const out = [];
  const needles = [Buffer.from(`\0KRIYA_TEST_TOKEN=${token}\0`), Buffer.from(`\0TMPDIR=${dir}\0`)];
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
    try {
      const env = Buffer.concat([Buffer.from([0]), fs.readFileSync(`/proc/${d}/environ`)]);
      const cmd = fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
      if (needles.some((n) => env.includes(n)) || cmd.includes(`${dir}/`)) out.push({ pid: Number(d), cmd: cmd.slice(0, 160) });
    } catch {
      /* gone, or not ours */
    }
  }
  return out;
}

/**
 * Kills what a file left running, and returns it. With `grace` (a file that ended by itself), what is on its way out
 * gets half a second to go first: a server its after() hook has just told to stop (`tmux kill-server`, SIGTERM) is
 * not a leak.
 */
async function sweep(token, dir, grace = false) {
  if (process.platform !== 'linux') return [];
  let left = tagged(token, dir).filter((p) => p.cmd); // zombies have no cmdline
  for (const end = Date.now() + 500; grace && left.length && Date.now() < end; ) {
    await new Promise((r) => setTimeout(r, 50));
    left = tagged(token, dir).filter((p) => p.cmd);
  }
  for (const p of left) {
    try {
      process.kill(p.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
  return left;
}

const counts = (out) => {
  const n = (k) => Number(out.match(new RegExp(`^ℹ ${k} (\\d+)$`, 'm'))?.[1] ?? 0);
  return { tests: n('tests'), pass: n('pass'), fail: n('fail'), skip: n('skipped') + n('todo'), cancelled: n('cancelled') };
};

function runFile(j, i) {
  const dir = path.join(RUN, String(i));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  const token = `${runId}.${i}`;
  const env = { ...baseEnv, TMPDIR: dir, KRIYA_DATA: path.join(dir, 'data'), KRIYA_TEST_TOKEN: token };
  // A coverage run (scripts/coverage.mjs): each file's processes and pages write into a folder of their own, so the
  // report also knows which test file ran which source file (the map `--changed` uses for web/ changes).
  if (COVERAGE) {
    env.NODE_V8_COVERAGE = path.join(COVERAGE, 'node', String(i));
    env.KRIYA_COVERAGE_SUB = String(i);
    fs.appendFileSync(path.join(COVERAGE, 'index.tsv'), `${i}\t${j.rel}\n`);
  }
  const limit = (timeoutS ?? (j.kind === 'browser' ? 600 : 300)) * 1000;
  const args = j.plain ? [j.file] : ['--test', '--test-reporter=spec', j.file];
  const start = Date.now();
  return new Promise((resolve) => {
    const c = spawn(process.execPath, args, { cwd: j.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    let timedOut = false;
    const group = (sig) => {
      try {
        process.kill(-c.pid, sig);
      } catch {
        /* gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      group('SIGTERM');
      setTimeout(() => group('SIGKILL'), 5000).unref();
    }, limit);
    running.set(c, [token, dir]);
    c.on('close', async (code, signal) => {
      clearTimeout(timer);
      running.delete(c);
      const ms = Date.now() - start;
      group('SIGKILL');
      const leaked = await sweep(token, dir, !timedOut);
      if (process.env.KRIYA_TEST_KEEP !== '1') fs.rmSync(dir, { recursive: true, force: true });
      const r = { ...j, run: i, ms, code, signal, timedOut, leaked, out, ...counts(out) };
      r.ok = code === 0 && !timedOut && !(leaked.length && process.env.KRIYA_TEST_LEAKS === 'fail');
      resolve(r);
    });
  });
}

// ---------------------------------------------------------------- the pool

const running = new Map();
const stop = (sig) => {
  for (const [c, [token, dir]] of running) {
    try {
      process.kill(-c.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
    sweep(token, dir);
  }
  fs.rmSync(RUN, { recursive: true, force: true });
  process.exit(sig === 'SIGINT' ? 130 : 143);
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

// Longest first (from the last runs' timings; unknown files count as long), so the slow ones don't start last.
const durations = readJson('durations.json', {});
const queue = all.map((j, i) => ({ j, i, est: durations[j.rel] ?? (j.kind === 'browser' ? 60_000 : 30_000) })).sort((a, b) => b.est - a.est);
const wall = Date.now();
const results = [];
const fmt = (ms) => `${(ms / 1000).toFixed(1)}s`.padStart(7);
const sum = (r) => {
  if (r.timedOut) return `TIMED OUT after ${fmt(r.ms).trim()}, killed`;
  if (r.plain) return r.code === 0 ? 'passed' : `exit ${r.code ?? r.signal}`;
  const s = [`${r.pass} passed`];
  if (r.fail) s.push(`${r.fail} failed`);
  if (r.skip) s.push(`${r.skip} skipped`);
  if (r.cancelled) s.push(`${r.cancelled} cancelled`);
  if (!r.fail && r.code !== 0) s.push(`exit ${r.code ?? r.signal}`);
  return s.join(', ');
};

console.log(`▶ ${all.length} test files, ${jobs} at a time (${browserJobs} with Chromium); per-file timeout ${timeoutS ? `${timeoutS}s` : '300s (browser 600s)'}`);
// inotify instances are limited per user (fs.inotify.max_user_instances, often 128) and shared with everything else
// the user runs (Claude Code sessions, agents, their Chromiums). Each Chromium takes a few, each node server with a
// file watcher one: past the limit, fs.watch and Chromium fail with EMFILE. So a file starts only when there is room
// for it, counting what the files started in the last seconds will still open (KRIYA_TEST_INOTIFY=off: no check).
const NEED = { browser: 8, unit: 1, tools: 1 };
const RESERVE = 4;
const inotify = (() => {
  if (process.platform !== 'linux' || process.env.KRIYA_TEST_INOTIFY === 'off') return null;
  let max;
  try {
    max = Number(fs.readFileSync('/proc/sys/fs/inotify/max_user_instances', 'utf8'));
  } catch {
    return null;
  }
  let cache = { at: 0, used: 0 };
  const used = () => {
    if (Date.now() - cache.at < 1000) return cache.used;
    let n = 0;
    for (const d of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(d)) continue;
      let fds;
      try {
        fds = fs.readdirSync(`/proc/${d}/fd`);
      } catch {
        continue; // another user's, or gone
      }
      for (const fd of fds) {
        try {
          if (fs.readlinkSync(`/proc/${d}/fd/${fd}`) === 'anon_inode:inotify') n++;
        } catch {
          /* closed meanwhile */
        }
      }
    }
    cache = { at: Date.now(), used: n };
    return n;
  };
  return { max, used };
})();
const recent = []; // { at, need } of files started in the last 15 s
const room = (kind) => {
  if (!inotify) return true;
  const now = Date.now();
  while (recent.length && now - recent[0].at > 15_000) recent.shift();
  // RESERVE: room for what others on the machine open meanwhile, and for the files already running to grow.
  return inotify.max - inotify.used() - recent.reduce((a, r) => a + r.need, 0) >= NEED[kind] + RESERVE;
};
if (inotify) {
  const free = inotify.max - inotify.used();
  const msg = `inotify: ${inotify.max - free} of ${inotify.max} instances in use by this user`;
  if (free < NEED.browser * browserJobs + NEED.unit * jobs) console.log(`⚠ ${msg}: files wait for room, so this run is slower than it could be (raise it: sudo sysctl -w fs.inotify.max_user_instances=1024)`);
  else console.log(`  ${msg}`);
}
let held = 0;
// The machine's load against its cores: with more runnable processes than cores (another checkout's run, an image
// build), tests that wait on real time start to time out. Then only half the files start at once until it eases.
// KRIYA_TEST_LOAD=off: no check.
let calmed = 0;
const calm = (active) => {
  if (process.env.KRIYA_TEST_LOAD === 'off' || active < Math.max(2, Math.ceil(jobs / 2))) return true;
  return os.loadavg()[0] < cpus * 1.5;
};

await new Promise((done) => {
  let active = 0;
  let activeBrowser = 0;
  let retry = null;
  const next = () => {
    while (active < jobs && queue.length) {
      // With no room, still one file at a time: the run always moves.
      if (!calm(active)) {
        calmed++;
        retry ??= setTimeout(() => ((retry = null), next()), 2000);
        break;
      }
      const k = queue.findIndex((q) => (q.j.kind !== 'browser' || activeBrowser < browserJobs) && (!active || room(q.j.kind)));
      if (k < 0) {
        if (queue.some((q) => q.j.kind !== 'browser' || activeBrowser < browserJobs)) {
          held++;
          retry ??= setTimeout(() => ((retry = null), next()), 1000);
        }
        break;
      }
      const [{ j, i }] = queue.splice(k, 1);
      active++;
      if (j.kind === 'browser') activeBrowser++;
      recent.push({ at: Date.now(), need: NEED[j.kind] });
      runFile(j, i).then((r) => {
        active--;
        if (j.kind === 'browser') activeBrowser--;
        results.push(r);
        const leak = r.leaked.length ? `  ⚠ left ${r.leaked.length} process(es) running (killed): ${r.leaked.map((p) => p.cmd.split(' ').slice(0, 3).join(' ')).join('; ')}` : '';
        console.log(`${r.ok ? '✔' : '✖'} ${fmt(r.ms)}  [${String(results.length).padStart(String(all.length).length)}/${all.length}]  ${r.rel}  ${sum(r)}${leak}`);
        if (opt.verbose) console.log(r.out);
        if (!queue.length && !active) done();
        else next();
      });
    }
    if (!queue.length && !active) done();
  };
  next();
});
fs.rmSync(RUN, { recursive: true, force: true });

// ---------------------------------------------------------------- the report

// (Not from a --repeat run: its copies of one file slow each other down.)
for (const r of results) durations[r.rel] = r.ms;
if (opt.repeat === 1) writeJson('durations.json', durations);
const failed = results.filter((r) => !r.ok);
writeJson('last-failed.json', failed.map((r) => r.rel));

// A failed file's failures: node's spec reporter repeats them under "✖ failing tests:" at the end; else its tail.
const excerpt = (r) => {
  const k = r.out.lastIndexOf('✖ failing tests:');
  const body = k >= 0 ? r.out.slice(k) : r.out.split('\n').slice(-60).join('\n');
  return body.length > 12_000 ? `…\n${body.slice(-12_000)}` : body;
};
// Every failed file's whole output, for a closer look than the excerpts below.
const LOGS = path.join(STATE, 'logs');
fs.rmSync(LOGS, { recursive: true, force: true });
for (const r of failed) {
  try {
    const f = path.join(LOGS, `${r.rel.replace(/[/\\]/g, '__')}${opt.repeat > 1 ? `.${r.run}` : ''}.log`);
    fs.mkdirSync(LOGS, { recursive: true });
    fs.writeFileSync(f, r.out);
    r.log = path.relative(REPO, f);
  } catch {
    /* a read-only checkout */
  }
}
if (failed.length) {
  console.log(`\n${'═'.repeat(100)}\nFAILURES (${failed.length} file${failed.length > 1 ? 's' : ''})`);
  for (const r of failed) {
    console.log(`\n── ${r.rel}: ${sum(r)}${r.leaked.length ? `; left running: ${r.leaked.map((p) => p.cmd).join(' | ')}` : ''}${r.log ? ` (whole output: ${r.log})` : ''}\n`);
    console.log(excerpt(r).trimEnd());
  }
}
const tot = results.reduce((a, r) => ({ tests: a.tests + r.tests, pass: a.pass + r.pass, fail: a.fail + r.fail, skip: a.skip + r.skip }), { tests: 0, pass: 0, fail: 0, skip: 0 });
const leakers = results.filter((r) => r.leaked.length);
const slow = [...results].sort((a, b) => b.ms - a.ms).slice(0, 5);
console.log(`\n${'═'.repeat(100)}`);
console.log(`files: ${results.length - failed.length} passed, ${failed.length} failed${results.some((r) => r.timedOut) ? ` (${results.filter((r) => r.timedOut).length} timed out)` : ''}`);
console.log(`tests: ${tot.pass} passed, ${tot.fail} failed, ${tot.skip} skipped (plus ${results.filter((r) => r.plain).length} tool scripts)`);
if (leakers.length) console.log(`left processes running (killed by the runner): ${leakers.map((r) => `${r.rel} (${r.leaked.length})`).join(', ')}`);
console.log(`slowest: ${slow.map((r) => `${r.rel} ${fmt(r.ms).trim()}`).join(', ')}`);
console.log(`wall time: ${fmt(Date.now() - wall).trim()} with ${jobs} jobs (${fmt(results.reduce((a, r) => a + r.ms, 0)).trim()} of file time)${held ? `; held back ${held}× for inotify room` : ''}${calmed ? `; ${calmed}× fewer files at once: the machine was busy (load over ${Math.round(cpus * 1.5)})` : ''}`);
if (failed.length) console.log(`failed: ${failed.map((r) => r.rel).join(' ')}\nrerun only those: npm run test:failed`);
process.exit(failed.length ? 1 : 0);
