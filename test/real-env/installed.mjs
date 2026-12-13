#!/usr/bin/env node
// NAT-TEST2 · the INSTALLED tier: test Kriya One as people install it. NAT-HOST3 and NAT-MIG2 shipped in 0.5.0 because
// every gate ran against the source tree, never against a copy installed from the release. This runner installs from
// the release artefacts with the PUBLIC one-liner (curl -fsSL <channel>/install.sh | sh -s -- …; the channel is the
// release folder served on 127.0.0.1 by scripts/release-channel.mjs, or the real public one), each time as a throwaway
// instance of its own (--name, a free port pair from 19700, a scratch data folder; never ~/Kriya, never a running
// instance), and runs the journeys against what got installed:
//
//   fresh     the one-liner on a clean folder, then
//               pkg1        scripts/package-check.mjs's checks of the installed app and every route (NAT-PKG1)
//               add-machine scripts/e2e-add-machine.mjs: the Machines card's command as printed, run, joined, a task
//                           job done, another join left alone (E2E-HOST1; NAT-HOST3's 404 fails here)
//               qa2         scripts/qa-walkthrough/run.mjs with the INSTALLED app as its --repo (the NAT-QA2 journeys,
//                           mock Claude, 0 tokens): the installed files, with their production node_modules
//   upgrade   the PREVIOUS release installed with its own one-liner (--from, default: the public channel), lived in
//             (a memory file, a setting, the sign-in key), then this release's one-liner over it while it runs:
//               /healthz reports the new version, the data and sign-in key are untouched, pkg1 and add-machine again
// Then everything is uninstalled (kriya-native.sh uninstall --purge; --keep keeps it) and REPORT.md, report.json and
// each journey's own output are written to --out.
//
//   node test/real-env/installed.mjs --channel build|DIR|public [--from public|DIR] [--out DIR]
//        [--only fresh,upgrade] [--skip pkg1,add-machine,qa2] [--keep] [--binaries full|head|none]
// --channel build   a release folder of HEAD (scripts/release-channel.mjs build: what npm run release assembles)
// --channel DIR     a release folder (dist/release/ of npm run release, or the published assets)
// --channel public  the real public channel (https://getkriya.in/install.sh, GitHub's latest.json)
// Linux runs it on every release (docs/RELEASING.md); the Mac and Windows: test/real-env/installed-host-task.sh / .ps1
// on the real devices. Exit 0 when every journey passed.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkApp, checkRelease, checkRoutes, freePortPair, summarize, toMarkdown } from '../../scripts/package-check.mjs';
import { installWorld } from '../../scripts/qa-walkthrough/run.mjs';
import { KriyaClient } from './sidecar/kriya.mjs';
import { appDir, buildDevChannel, installOneLiner, PUBLIC_INSTALL, serveChannel, uninstall, waitHealthy } from '../../scripts/release-channel.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const arg = (n, d = '') => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
};
const has = (n) => argv.includes(n);
const list = (s) => String(s).split(',').map((x) => x.trim()).filter(Boolean);

export const JOURNEYS = ['fresh', 'upgrade'];
export const CHECKS = ['pkg1', 'add-machine', 'qa2'];

/** One line per check: { journey, check, status: pass|fail|skip|warn, detail, seconds, out? }. */
export function reportMarkdown(run, rows) {
  const s = summarize(rows);
  const icon = { pass: '✅', fail: '❌', warn: '⚠️', skip: '⏭️' };
  return [
    `# Kriya One as installed (NAT-TEST2): ${s.ok ? 'PASS' : 'FAIL'}`,
    '',
    `- machine: ${run.machine} (${run.platform})`,
    `- repo: ${run.commit}`,
    `- channel: ${run.channel}${run.version ? ` → Kriya One ${run.version}` : ''}`,
    `- upgrade from: ${run.from}${run.fromVersion ? ` → ${run.fromVersion}` : ''}`,
    `- started: ${run.startedAt}, ${run.seconds} s in all`,
    `- result: ${s.pass} pass, ${s.fail} fail, ${s.warn} warn, ${s.skip} skip`,
    '',
    '| journey | check | result | time | detail |',
    '|---|---|---|---:|---|',
    ...rows.map((r) => `| ${r.journey} | \`${r.id}\` | ${icon[r.status]} ${r.status} | ${r.seconds ?? ''} | ${String(r.detail).replaceAll('|', '\\|').replaceAll('\n', ' ').slice(0, 600)} |`),
    '',
    '## How it was installed',
    '',
    ...run.installs.map((i) => `- ${i.journey}: \`${i.cmd}\`${i.manifest ? ` with KRIYA_UPDATE_MANIFEST_URL=${i.manifest}` : ''} → exit ${i.code} in ${i.seconds} s`),
    '',
  ].join('\n');
}

function runNode(args, { cwd = REPO, log, timeoutMs = 1_800_000, env = {} }) {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const t = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const on = (d) => {
      out += d;
      for (const l of String(d).split('\n').filter(Boolean)) log(`    ${l}`);
    };
    child.stdout.on('data', on);
    child.stderr.on('data', on);
    child.on('close', (code) => (clearTimeout(t), resolve({ code, out })));
  });
}

async function main() {
  const t0 = Date.now();
  const OUT = path.resolve(arg('--out', path.join(process.cwd(), `installed-${new Date().toISOString().replace(/[:.]/g, '-')}`)));
  fs.mkdirSync(OUT, { recursive: true });
  const logFile = fs.createWriteStream(path.join(OUT, 'run.log'));
  const log = (s) => (console.log(s), logFile.write(`${s}\n`));
  const only = list(arg('--only', JOURNEYS.join(',')));
  const skipChecks = new Set(list(arg('--skip', '')));
  const binaries = arg('--binaries', 'full');
  const keep = has('--keep');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-test2-'));
  const rows = [];
  const run = { machine: process.env.REAL_ENV_MACHINE || process.platform, platform: `${process.platform}/${process.arch}`, commit: '', channel: arg('--channel', 'build'), from: arg('--from', 'public'), version: '', fromVersion: '', startedAt: new Date().toISOString(), seconds: 0, installs: [] };
  run.commit = spawnSync('git', ['-C', REPO, 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const row = (journey, r, seconds) => {
    rows.push({ journey, ...r, seconds });
    log(`  ${r.status.toUpperCase().padEnd(4)} ${journey} ${r.id}${r.detail ? `: ${String(r.detail).slice(0, 300)}` : ''}`);
  };

  // ------------------------------------------------ the channel(s)
  const open = async (spec, tag) => {
    if (spec === 'public') return { url: PUBLIC_INSTALL.replace(/\/install\.sh$/, ''), installUrl: PUBLIC_INSTALL, manifestUrl: '', close: async () => {}, dir: '' };
    let dir = spec;
    if (spec === 'build') {
      dir = path.join(OUT, 'channel');
      log(`▶ building a release folder of HEAD (${run.commit}) in ${dir}`);
      buildDevChannel({ repo: REPO, out: dir });
    }
    dir = path.resolve(dir);
    const t = Date.now();
    for (const r of checkRelease(dir)) row(tag, { ...r, id: `pkg1:${r.id}` }, Math.round((Date.now() - t) / 1000));
    return { ...(await serveChannel(dir)), dir };
  };
  const channel = await open(run.channel, 'release');
  if (channel.dir) run.version = JSON.parse(fs.readFileSync(path.join(channel.dir, 'latest.json'), 'utf8')).version;
  log(`▶ channel ${channel.url}${channel.dir ? ` (${channel.dir})` : ''}`);

  // ------------------------------------------------ the checks on an installed instance
  const checks = async (journey, inst) => {
    if (!skipChecks.has('pkg1')) {
      const t = Date.now();
      const r = [...checkApp(inst.app), ...(await checkRoutes({ url: inst.url, app: inst.app, binaries }))];
      for (const x of r) row(journey, { ...x, id: `pkg1:${x.id}` }, Math.round((Date.now() - t) / 1000));
      fs.writeFileSync(path.join(OUT, `${journey}-package-check.md`), toMarkdown(`Package check · ${journey} install`, r, { url: inst.url, app: inst.app }));
    }
    if (!skipChecks.has('add-machine') && process.platform !== 'linux') {
      // macOS / Windows: a LaunchAgent or logon task can't be kept apart from the computer's own as safely as a systemd
      // unit, so e2e-add-machine.mjs is by hand there: its plan for this install, in the report.
      const r = await runNode([path.join(REPO, 'scripts', 'e2e-add-machine.mjs'), '--list', '--instance', inst.dir], { log: () => {} });
      fs.writeFileSync(path.join(OUT, `${journey}-add-machine-steps.txt`), r.out);
      row(journey, { id: 'add-machine', status: 'skip', detail: `by hand on ${process.platform} (docs/RELEASING.md 5c): the steps for this install are in ${journey}-add-machine-steps.txt` });
    } else if (!skipChecks.has('add-machine')) {
      const t = Date.now();
      const out = path.join(OUT, `${journey}-add-machine`);
      log(`▶ ${journey}: Add machine end to end (scripts/e2e-add-machine.mjs --instance ${inst.dir})`);
      // As a person would have: the first-run setup done (password, engine, finish), so Settings → Machines is there
      // and the master runs (e2e-add-machine.mjs speaks as it). Its Claude Code is NAT-QA2's mock (installWorld:
      // UPA_CLAUDE_BIN and CLAUDE_CONFIG_DIR in this throwaway's kriya-one.env, then a restart), so nothing runs on this
      // machine's own accounts.
      try {
        const envFile = path.join(inst.dir, 'kriya-one.env');
        if (!/^UPA_CLAUDE_BIN=/m.test(fs.readFileSync(envFile, 'utf8'))) {
          const w = installWorld(path.join(scratch, `${journey}-mock`), { signedIn: true, spyFile: path.join(scratch, `${journey}-mock`, 'os-spy.jsonl') });
          fs.appendFileSync(envFile, `UPA_CLAUDE_BIN=${w.claudeBin}\nCLAUDE_CONFIG_DIR=${w.claudeDir}\nUPA_AGY_BIN=${w.agy}\nUPA_ENGINE_INSTALL=0\nKRIYA_VOICE_AUTO_SETUP=0\n`);
          const rs = spawnSync('sh', [path.join(inst.app, 'deploy', 'one', 'kriya-native.sh'), 'restart', '--name', inst.name, '--data', inst.data], { encoding: 'utf8', timeout: 120_000 });
          if (rs.status) throw new Error(`restart: exit ${rs.status}: ${(rs.stdout + rs.stderr).trim().split('\n').slice(-2).join(' / ')}`);
        }
        const k = new KriyaClient({ base: inst.url, port: Number(new URL(inst.url).port), controlDir: path.join(scratch, `${journey}-control`) });
        fs.mkdirSync(k.controlDir, { recursive: true, mode: 0o700 });
        await k.waitHealthy({ timeoutMs: 90_000 });
        await k.signIn();
      } catch (e) {
        log(`  (first-run setup: ${e.message})`);
      }
      const r = await runNode([path.join(REPO, 'scripts', 'e2e-add-machine.mjs'), '--instance', inst.dir, '--out', out], { log });
      const verdicts = [...r.out.matchAll(/^\s*(PASS|FAIL|SKIP)\b[^\n]*$/gm)].map((m) => m[0].trim());
      row(journey, { id: 'add-machine', status: r.code === 0 ? 'pass' : 'fail', detail: `exit ${r.code}; ${verdicts.join(' / ').slice(0, 400) || r.out.trim().split('\n').slice(-3).join(' / ')} (${path.relative(OUT, out)}/)` }, Math.round((Date.now() - t) / 1000));
    }
    if (!skipChecks.has('qa2') && journey === 'fresh') {
      const t = Date.now();
      const out = path.join(OUT, `${journey}-qa2`);
      log(`▶ ${journey}: the NAT-QA2 journeys on the installed app (scripts/qa-walkthrough/run.mjs --repo ${inst.app})`);
      const r = await runNode([path.join(REPO, 'scripts', 'qa-walkthrough', 'run.mjs'), '--repo', inst.app, '--out', out, '--theme', arg('--qa-theme', 'both')], { log: () => {} });
      let detail = `exit ${r.code}`;
      try {
        const rep = JSON.parse(fs.readFileSync(path.join(out, 'run-report.json'), 'utf8'));
        const cps = rep.checkpoints ?? rep.results ?? [];
        const by = (s) => cps.filter((c) => (c.status ?? c.verdict) === s).length;
        detail = `exit ${r.code}; ${cps.length} checkpoints: ${by('PASS')} PASS, ${by('FAIL')} FAIL, ${by('BLOCKED')} BLOCKED (${path.relative(OUT, out)}/run-report.json)`;
        const bad = cps.filter((c) => (c.status ?? c.verdict) !== 'PASS').slice(0, 5).map((c) => `${c.id ?? c.key}: ${(c.reasons ?? c.errors ?? []).join?.(', ') ?? ''}`);
        if (bad.length) detail += `; ${bad.join('; ')}`;
      } catch {
        detail += `; ${r.out.trim().split('\n').slice(-3).join(' / ')}`;
      }
      row(journey, { id: 'qa2', status: r.code === 0 ? 'pass' : 'fail', detail }, Math.round((Date.now() - t) / 1000));
    }
  };

  const instance = (journey) => {
    const name = `t2-${journey}-${process.pid}`.slice(0, 31);
    const data = path.join(scratch, journey, 'Kriya');
    return { name, data, local: path.join(scratch, journey, 'Local'), dir: path.join(data, name) };
  };
  const install = async (journey, ch, inst, port, tag = '') => {
    const t = Date.now();
    const r = await installOneLiner({ channel: ch, name: inst.name, data: inst.data, port, local: inst.local, log });
    run.installs.push({ journey: `${journey}${tag}`, cmd: r.cmd, manifest: ch.manifestUrl, code: r.code, seconds: r.seconds });
    fs.writeFileSync(path.join(OUT, `${journey}${tag}-install.log`), r.out);
    row(journey, { id: `install${tag}`, status: r.code === 0 ? 'pass' : 'fail', detail: r.code === 0 ? `the one-liner: exit 0 in ${r.seconds} s` : `exit ${r.code}: ${r.out.trim().split('\n').slice(-4).join(' / ')}` }, Math.round((Date.now() - t) / 1000));
    if (r.code !== 0) throw new Error(`${journey}: the install failed`);
  };

  // ------------------------------------------------ fresh
  if (only.includes('fresh')) {
    log('▶ journey fresh: the one-liner on a clean folder');
    const inst = instance('fresh');
    const port = await freePortPair(19700);
    inst.url = `http://127.0.0.1:${port}`;
    try {
      await install('fresh', channel, inst, port);
      const h = await waitHealthy(inst.url);
      inst.app = appDir(inst);
      row('fresh', { id: 'healthz', status: !run.version || h.version === run.version ? 'pass' : 'fail', detail: `version ${h.version}, build ${h.build}, ${inst.url}` });
      run.version ||= h.version;
      await checks('fresh', inst);
    } catch (e) {
      if (!rows.some((r) => r.journey === 'fresh' && r.status === 'fail')) row('fresh', { id: 'journey', status: 'fail', detail: e.message });
    } finally {
      if (!keep) uninstall({ ...inst, log });
    }
  }

  // ------------------------------------------------ upgrade from the previous release
  if (only.includes('upgrade')) {
    log(`▶ journey upgrade: ${run.from} first, then this release's one-liner over it`);
    const inst = instance('upgrade');
    const port = await freePortPair(19800);
    inst.url = `http://127.0.0.1:${port}`;
    const from = await open(run.from, 'from');
    try {
      await install('upgrade', from, inst, port, ':from');
      const h0 = await waitHealthy(inst.url);
      run.fromVersion = h0.version;
      row('upgrade', { id: 'healthz:from', status: h0.version !== run.version ? 'pass' : 'warn', detail: `version ${h0.version}${h0.version === run.version ? ' (the same as the new one: not an upgrade)' : ''}` });
      // Lived in: a memory file and the settings key (the sign-in) must survive the upgrade.
      const agent = path.join(inst.dir, 'agent');
      const marker = path.join(agent, 'master', 'memory', 'test2-upgrade-marker.md');
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, `kept across the upgrade ${Date.now()}\n`);
      const oneJson = path.join(agent, '.one', 'one.json');
      const before = { marker: fs.readFileSync(marker, 'utf8'), key: fs.existsSync(oneJson) ? JSON.parse(fs.readFileSync(oneJson, 'utf8')).cookieKey : null, env: fs.readFileSync(path.join(inst.dir, 'kriya-one.env'), 'utf8').match(/^KRIYA_ONE_PORT=.*$/m)?.[0] };
      await install('upgrade', channel, inst, port, ':to');
      const h1 = await waitHealthy(inst.url, { version: run.version || '' }).catch((e) => ({ error: e.message }));
      row('upgrade', { id: 'healthz:to', status: h1.version && (!run.version || h1.version === run.version) ? 'pass' : 'fail', detail: h1.error ?? `version ${h1.version} (was ${h0.version}), build ${h1.build}, appStale ${h1.appStale}` });
      const after = { marker: fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : null, key: fs.existsSync(oneJson) ? JSON.parse(fs.readFileSync(oneJson, 'utf8')).cookieKey : null, env: fs.readFileSync(path.join(inst.dir, 'kriya-one.env'), 'utf8').match(/^KRIYA_ONE_PORT=.*$/m)?.[0] };
      const lost = Object.keys(before).filter((k) => before[k] !== after[k]);
      row('upgrade', { id: 'data-kept', status: lost.length ? 'fail' : 'pass', detail: lost.length ? `changed by the upgrade: ${lost.join(', ')}` : 'the memory file, the sign-in key and the port are as before' });
      inst.app = appDir(inst);
      await checks('upgrade', inst);
    } catch (e) {
      if (!rows.some((r) => r.journey === 'upgrade' && r.status === 'fail')) row('upgrade', { id: 'journey', status: 'fail', detail: e.message });
    } finally {
      if (!keep) uninstall({ ...inst, log });
      await from.close();
    }
  }

  await channel.close();
  if (!keep) fs.rmSync(scratch, { recursive: true, force: true });
  else log(`kept: ${scratch}`);
  run.seconds = Math.round((Date.now() - t0) / 1000);
  fs.writeFileSync(path.join(OUT, 'report.json'), `${JSON.stringify({ run, summary: summarize(rows), rows }, null, 2)}\n`);
  fs.writeFileSync(path.join(OUT, 'REPORT.md'), reportMarkdown(run, rows));
  log(`\n${reportMarkdown(run, rows)}`);
  logFile.end();
  return summarize(rows).ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (c) => process.exit(c),
    (e) => {
      console.error(`installed: ${e.stack || e.message}`);
      process.exit(1);
    },
  );
}
