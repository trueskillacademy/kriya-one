#!/usr/bin/env node
// E2E-HOST1 · "Add machine", end to end, on a real install (docs/RELEASING.md, step 5c). 0.5.0 shipped with the join
// command of a native Kriya One 404ing on its download (NAT-HOST3: the native installs serve no Kriya Host binaries)
// and with the installer taking over a machine's existing join to another Kriya: no release step ran the command the
// UI shows. This one does. Against a RUNNING Kriya One, on the same computer, twice:
//   fresh          a scratch HOME with no Kriya Host in it;
//   other-profile  a scratch HOME whose ~/.kriya-host is already joined to ANOTHER Kriya (a fake one);
// each time it
//   opens Settings → Devices → Machines in a real browser, clicks "Get a join code" and reads the Linux/macOS command
//     exactly as the card prints it;
//   runs that command with sh (HOME = the scratch folder; a fake systemctl so no real login service is touched:
//     kriya-host then runs in the background; its own tmux socket);
//   asserts the download worked (from the portal with "checksum OK", or from this Kriya One's own downloads), the
//     join, the machine online in GET /api/one/machines, a trivial task job on it finishing "done", and (other-profile)
//     the other ~/.kriya-host byte for byte untouched, the new one in ~/.kriya-host-<host>-<port>;
//   then removes the machine, stops that kriya-host and deletes the scratch folder (--keep keeps it).
// "Ask me before each host worker" and "Keep Kriya Host up to date" are switched off for the run and put back.
// Results: e2e-add-machine-<time>.json and .md in --out.
//
//   node scripts/e2e-add-machine.mjs --instance ~/Kriya/relcheck [--out DIR] [--only fresh|other-profile] [--keep]
//   node scripts/e2e-add-machine.mjs --url http://127.0.0.1:8850 --key <settings key> --home <agent folder>
//   node scripts/e2e-add-machine.mjs --list [--instance …]      the plan, changes nothing
//
// Automated on Linux (the release's throwaway install: step 5). macOS and Windows: not automated (a LaunchAgent or
// logon task can't be kept apart from the computer's own as safely as a systemd unit): on a real Mac or PC, --list
// prints the same steps to do by hand.
// Run it as the install's user (--instance reads the settings key and the master's token from the install).
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { cookieValue, resolveTarget } from './e2e-browser-walkthrough.mjs';
import { resolveChromium } from './native-e2e-harness.mjs';

export const SCENARIOS = ['fresh', 'other-profile'];
/** The card's Linux/macOS command: curl …/host/install.sh | [VAR=value …] sh -s -- --join CODE (nothing else). */
export const COMMAND_RE = /^curl -fsSL (https?:\/\/[^\s|;&$`'"<>]+)\/host\/install\.sh \| ((?:[A-Z_]+=[^\s;&|$`'"<>]+ )*)sh -s -- --join ([0-9A-Z]{4}(?:-[0-9A-Z]{4}){1,2})$/;
export const OTHER_URL = 'https://other-kriya.invalid:18850';

const argv = process.argv.slice(2);
const has = (n) => argv.includes(n);
const arg = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
};
const say = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The parts of the card's command; null when it isn't exactly the expected shape (nothing else would be run). */
export function parseCommand(cmd) {
  const m = COMMAND_RE.exec(String(cmd).trim());
  return m ? { base: m[1], env: m[2].trim(), code: m[3] } : null;
}

/** What the installer printed: where kriya-host came from, whether its checksum was checked, the folder it used. */
export function judgeInstall(out, { local }) {
  const fails = [];
  if (local) {
    if (!/Downloading kriya-host for \S+ from /.test(out)) fails.push('no download from this Kriya One');
  } else if (!/kriya-host \S+: checksum OK \([0-9a-f]{64}\)/.test(out)) fails.push('no "checksum OK" for the portal download');
  if (/curl: \(\d+\)/.test(out)) fails.push('a download failed (curl error)');
  if (!/Joined \S+ as /.test(out)) fails.push('no "Joined …" from kriya-host');
  const pid = Number(/\(pid (\d+)\)/.exec(out)?.[1] ?? 0) || null;
  const folder = /gets a Kriya Host of its own: (\S+)/.exec(out)?.[1] ?? null;
  return { fails, pid, folder };
}

/** Every file under dir → its SHA-256 (the other Kriya's folder, before and after). */
export function snapshot(dir) {
  const out = {};
  for (const f of fs.readdirSync(dir, { recursive: true }).map(String).sort()) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isFile()) out[f] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  }
  return out;
}

class Kriya {
  constructor(t) {
    this.t = t;
    this.base = t.url;
    this.cookieName = `kriya_one_auth_${t.cookiePort}`;
    this.cookie = t.key ? [this.cookieName, 'kriya_one_auth'].map((n) => `${n}=${cookieValue(t.key)}`).join('; ') : '';
  }
  /** The panel token: issued on a page navigation (node:http sends the Sec-Fetch-* headers that fetch() may drop). */
  panel() {
    return new Promise((ok, no) =>
      http
        .get(`${this.base}/setup`, { headers: { cookie: this.cookie, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (r) => {
          let s = '';
          r.setEncoding('utf8');
          r.on('data', (c) => (s += c));
          r.on('end', () => ok(s.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? ''));
        })
        .on('error', no),
    );
  }
  async get(p) {
    const r = await fetch(this.base + p, { headers: { cookie: this.cookie } });
    if (!r.ok) throw new Error(`GET ${p}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json();
  }
  async post(p, body = {}) {
    const r = await fetch(this.base + p, { method: 'POST', headers: { cookie: this.cookie, 'content-type': 'application/json', 'x-upa-panel': await this.panel() }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`POST ${p}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json().catch(() => ({}));
  }
  /** A master verb (the assistant's own tools), with the master session's token from the install's state. */
  async verb(name, args) {
    const token = JSON.parse(fs.readFileSync(path.join(this.t.home, 'state', 'state.json'), 'utf8')).sessions?.master?.token;
    if (!token) throw new Error(`no master token in ${this.t.home}/state/state.json`);
    const r = await fetch(`${this.base}/api/agent/${name}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
    const body = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`${name}: ${r.status} ${JSON.stringify(body).slice(0, 300)}`);
    return body;
  }
}

async function until(what, fn, ms) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      if (e.final) throw e;
      last = e;
    }
    await sleep(1000);
  }
  throw new Error(`timed out (${Math.round(ms / 1000)} s): ${what}${last ? ` (${last.message})` : ''}`);
}

/** Settings → Devices → Machines → Get a join code, in Chromium; the card's command and notes as printed. */
async function commandFromCard(k, label, shots) {
  const { chromium } = await import('playwright-core');
  const exe = resolveChromium();
  if (!exe) throw new Error('no Chromium (CHROMIUM_PATH, or npx playwright install chromium)');
  const browser = await chromium.launch({ executablePath: exe });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
    await ctx.addCookies([this_cookie(k)]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${k.base}/setup#settings/devices/machines`);
    await page.waitForSelector('#machines button[name="join-code"]', { timeout: 30_000 });
    await page.fill('#machines input[aria-label="Machine name"]', label);
    await page.click('#machines button[name="join-code"]');
    const row = page.locator('#machines [data-join="sh"] .url');
    await row.waitFor({ timeout: 30_000 });
    const command = (await row.innerText()).trim();
    const notes = (await page.locator('#machines [data-key="join"]').innerText()).trim();
    if (shots) await page.locator('#machines').screenshot({ path: shots });
    return { command, notes, errors };
  } finally {
    await browser.close();
  }
}
const this_cookie = (k) => ({ name: k.cookieName, value: cookieValue(k.t.key), url: k.base });

function fakeServiceTools(bin) {
  fs.mkdirSync(bin, { recursive: true });
  for (const t of ['systemctl']) fs.writeFileSync(path.join(bin, t), `#!/bin/sh\necho "${t} is faked by e2e-add-machine (no real login service)" >&2\nexit 1\n`, { mode: 0o755 });
}

function runSh(command, env) {
  return new Promise((resolve) => {
    const child = spawn('sh', ['-c', command], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), 5 * 60_000);
    child.on('exit', (code) => (clearTimeout(timer), resolve({ code, out })));
  });
}

async function scenario(k, name, o) {
  const r = { scenario: name, result: 'FAIL', steps: [], command: '', out: '', fails: [] };
  const step = (s) => (r.steps.push(s), say(`  [${name}] ${s}`));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `kriya-e2e-add-machine-${name}-`));
  const fake = path.join(scratch, '.e2e-bin');
  const sock = `kriya-e2e-${crypto.randomBytes(3).toString('hex')}`;
  let machineId = null;
  let pid = null;
  try {
    fakeServiceTools(fake);
    let before = null;
    if (name === 'other-profile') {
      const other = path.join(scratch, '.kriya-host');
      fs.mkdirSync(path.join(other, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(other, 'config.json'), JSON.stringify({ url: OTHER_URL, root: path.join(scratch, 'kriya-jobs'), machine: 'other', key: 'kh_e2e_not_a_real_key' }, null, 2), { mode: 0o600 });
      fs.writeFileSync(path.join(other, 'bin', 'kriya-host'), '#!/bin/sh\necho the other Kriya\'s kriya-host\n', { mode: 0o755 });
      before = snapshot(other);
      step(`~/.kriya-host joined to ${OTHER_URL} (fake) in ${scratch}`);
    }
    const label = `e2e-${name}-${crypto.randomBytes(2).toString('hex')}`;
    const card = await commandFromCard(k, label, o.out ? path.join(o.out, `e2e-add-machine-${name}.png`) : '');
    r.command = card.command;
    r.notes = card.notes;
    step(`the card printed: ${card.command}`);
    if (card.errors.length) r.fails.push(`page errors: ${card.errors.join(' | ')}`);
    const parsed = parseCommand(card.command);
    if (!parsed) throw new Error(`the card's command is not "curl -fsSL <kriya>/host/install.sh | sh -s -- --join <code>": ${card.command}`);
    const view = await k.get('/api/one/machines');
    const local = (view.built ?? []).length > 0;
    if (!local && !/official Kriya Host from \S+ and checks its SHA-256/.test(card.notes)) r.fails.push('the card does not say where kriya-host comes from (the portal, checked)');
    // No XDG_RUNTIME_DIR / DBUS_SESSION_BUS_ADDRESS either: systemctl --user can't reach this user's real manager.
    const env = { PATH: `${fake}:${process.env.PATH}`, HOME: scratch, XDG_CONFIG_HOME: path.join(scratch, '.config'), KRIYA_HOST_TMUX_SOCKET: sock, LANG: process.env.LANG ?? 'C.UTF-8' };
    const ran = await runSh(card.command, env);
    r.out = ran.out;
    fs.writeFileSync(path.join(scratch, 'install.log'), ran.out);
    step(`the command ended with ${ran.code}`);
    const j = judgeInstall(ran.out, { local });
    pid = j.pid;
    r.fails.push(...j.fails);
    if (ran.code !== 0) throw new Error(`the install command failed (exit ${ran.code}):\n${ran.out.slice(-1500)}`);
    if (!local) step(`downloaded from the portal, ${/checksum OK \(([0-9a-f]{12})/.exec(ran.out)?.[1] ?? '?'}… checksum OK`);
    const m = await until(`machine "${label}" online`, async () => (await k.get('/api/one/machines')).machines.find((x) => x.label === label && x.online), 60_000);
    machineId = m.id;
    step(`online in Machines as ${m.id} (Kriya Host ${m.info?.version ?? '?'}, ${m.info?.os}/${m.info?.arch})`);
    const job = await k.verb('spawn_host_worker', { kind: 'task', name: `e2eam${crypto.randomBytes(3).toString('hex')}`, target: m.id, script: 'echo add-machine e2e ok > out.txt; uname -s >> out.txt', timeout_s: 120 });
    if (!job.host_worker_id) throw new Error(`the task job didn't start: ${JSON.stringify(job).slice(0, 300)}`);
    const done = await until(`task job ${job.host_worker_id} done`, async () => {
      const g = await k.verb('get_host_worker', { host_worker_id: job.host_worker_id });
      if (/failed|stopped|error/.test(g.status)) throw Object.assign(new Error(`task job ${g.status}`), { final: true });
      return g.status === 'done' ? g : null;
    }, 180_000);
    step(`task job ${job.host_worker_id}: ${done.status}`);
    // A named Kriya One's command (KRIYA_ONE_NAME other than assistant) names its folder itself; else install.sh picks
    // ~/.kriya-host, or (it is joined to another Kriya) ~/.kriya-host-<host>-<port>.
    const named = /(?:^| )KRIYA_HOST_HOME=(\S+)/.exec(parsed.env)?.[1]?.replace(/^~\//, `${scratch}/`) ?? null;
    const expected = named ?? (name === 'other-profile' ? j.folder : path.join(scratch, '.kriya-host'));
    if (name === 'other-profile') {
      const after = snapshot(path.join(scratch, '.kriya-host'));
      if (JSON.stringify(after) !== JSON.stringify(before)) r.fails.push("the other Kriya's ~/.kriya-host changed");
      else step("the other ~/.kriya-host is untouched (every file's SHA-256 the same)");
      if (!named && !/joined to \S+ already: it is left alone/.test(ran.out)) r.fails.push('the installer did not say the other join is left alone');
    }
    if (!expected || !fs.existsSync(path.join(expected, 'config.json'))) r.fails.push(`no Kriya Host config in ${expected ?? '(no folder said)'}`);
    else step(`joined in ${expected.replace(scratch, '~')}${named ? ' (the folder the command names)' : ''}`);
    r.result = r.fails.length ? 'FAIL' : 'PASS';
  } catch (e) {
    r.fails.push(e.message);
    r.result = 'FAIL';
  } finally {
    if (machineId) {
      try {
        await k.post(`/api/one/machines/${machineId}/remove`);
        step(`removed ${machineId}`);
      } catch (e) {
        r.fails.push(`remove ${machineId}: ${e.message}`);
      }
    }
    if (pid) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {}
    }
    spawnSync('tmux', ['-L', sock, 'kill-server'], { stdio: 'ignore' });
    if (o.keep) step(`kept ${scratch}`);
    else fs.rmSync(scratch, { recursive: true, force: true });
  }
  return r;
}

function writeReport(out, report) {
  fs.mkdirSync(out, { recursive: true });
  const stamp = report.at.replace(/[:.]/g, '-');
  const json = path.join(out, `e2e-add-machine-${stamp}.json`);
  const md = path.join(out, `e2e-add-machine-${stamp}.md`);
  fs.writeFileSync(json, JSON.stringify(report, null, 2));
  const lines = [`# Add machine, end to end · ${report.at}`, '', `Kriya One ${report.version} at ${report.url} (${report.platform})`, ''];
  for (const s of report.scenarios) {
    lines.push(`## ${s.scenario}: ${s.result}`, '', '```', s.command, '```', '', ...s.steps.map((x) => `- ${x}`));
    if (s.fails.length) lines.push('', '**Failed:**', ...s.fails.map((x) => `- ${x}`));
    lines.push('', '<details><summary>installer output</summary>', '', '```', s.out.trim(), '```', '</details>', '');
  }
  fs.writeFileSync(md, lines.join('\n'));
  return { json, md };
}

async function main() {
  const t = resolveTarget({ instance: arg('--instance', process.env.KRIYA_INSTANCE || ''), url: arg('--url', process.env.KRIYA_URL || ''), home: arg('--home', process.env.KRIYA_AGENT_HOME || ''), key: arg('--key', process.env.KRIYA_SETTINGS_KEY || '') });
  const only = arg('--only', '');
  const wanted = only ? SCENARIOS.filter((s) => s === only) : SCENARIOS;
  if (!t.url || !t.key) throw new Error('give --instance <install folder> (or --url with --key and --home)');
  if (process.platform !== 'linux' || has('--list')) {
    const win = process.platform === 'win32';
    say(`e2e-add-machine: against ${t.url}: ${wanted.join(', ')}${process.platform === 'linux' ? '' : ` (by hand on ${process.platform})`}`);
    say('  1. Settings → Devices → Machines → Get a join code; copy the command exactly as shown');
    say(win ? '     (Windows: the "Windows (PowerShell)" one).' : '     (the Linux/macOS one).');
    say(win ? '  2. In PowerShell: $env:USERPROFILE = an empty folder; run it.' : '  2. In a new terminal: export HOME=<an empty folder>; run it.');
    say('  3. Check: "checksum OK" (or a download from this Kriya One), "Joined …", the machine online in Machines, and a');
    say('     one-line task job on it ending "done" (ask the assistant: "run `echo ok` as a task job on <machine>").');
    say(`  4. Again with a fresh folder whose .kriya-host/config.json says {"url":"${OTHER_URL}","key":"x"}: it must say`);
    say('     "it is left alone", join in .kriya-host-<host>-<port>, and leave that config.json unchanged.');
    say('  5. Remove the machines (Manage → Remove), stop their kriya-host (KRIYA_HOST_HOME=<folder> kriya-host uninstall)');
    say('     and delete the folders.');
    process.exitCode = process.platform !== 'linux' && !has('--list') ? 2 : 0;
    return;
  }
  const k = new Kriya(t);
  const status = await fetch(`${t.url}/healthz`).then((r) => r.json()).catch(() => null);
  const report = { at: new Date().toISOString(), url: t.url, version: status?.version ?? '?', platform: `${process.platform}/${process.arch}`, scenarios: [] };
  const out = path.resolve(arg('--out', '.'));
  say(`e2e-add-machine: Kriya One ${report.version} at ${t.url}; ${wanted.join(', ')}`);
  const was = (await k.get('/api/one/machines')).settings;
  await k.post('/api/one/machines/settings', { ask: false, autoUpdateHost: false });
  try {
    for (const s of wanted) report.scenarios.push(await scenario(k, s, { out, keep: has('--keep') }));
  } finally {
    await k.post('/api/one/machines/settings', { ask: was.ask, autoUpdateHost: was.autoUpdateHost }).catch((e) => say(`  could not put the settings back: ${e.message}`));
  }
  const files = writeReport(out, report);
  for (const s of report.scenarios) say(`${s.result}  ${s.scenario}${s.fails.length ? `: ${s.fails.join('; ')}` : ''}`);
  say(`results: ${files.md}`);
  process.exitCode = report.scenarios.every((s) => s.result === 'PASS') ? 0 : 1;
}

if (process.argv[1]?.endsWith('e2e-add-machine.mjs')) {
  main().catch((e) => {
    console.error(`e2e-add-machine: ${e.message}`);
    process.exit(2);
  });
}
