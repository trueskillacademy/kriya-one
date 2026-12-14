#!/usr/bin/env node
// NAT-PKG1 · the package-contents check: what every Kriya One package must ship, and what an installed copy must
// serve (scripts/package-manifest.json). 0.5.0 shipped native installs whose "Add machine" command 404'd on the Kriya
// Host download (NAT-HOST3): every test ran against the source tree, which has host-dist/, never against a package.
// This asks the package itself:
//
//   node scripts/package-check.mjs --release DIR            the release folder: every file of the manifest there, every
//                                                           line of SHA256SUMS matching, latest.json's app = SHA256SUMS
//   node scripts/package-check.mjs --boot APP_DIR           start that package's app (an unpacked source archive, a
//                                                           .app's Contents/Resources/kriya, an installed app folder) on
//                                                           its own (a temp HOME, a free port pair, no agents), then
//                                                           request every route of the manifest
//   node scripts/package-check.mjs --url URL [--app DIR]    a running install (Mac / Windows real devices: the installed
//                                                           app's folder as --app gives the checksums)
//   node scripts/package-check.mjs --install DIR|public     install from that release folder (served on 127.0.0.1 as a
//                                                           release channel) or the public channel with the public
//                                                           one-liner (curl …/install.sh | sh), into a scratch folder,
//                                                           as its own instance and port; check the release folder, the
//                                                           app folder and every route; uninstall (--keep keeps it)
// Each route: 200 (a page may redirect to /setup or /login, never 404 or 5xx) and, where the package holds the file, the
// same SHA-256 as the package's file. A Kriya Host build: served by this Kriya One (its host-dist checksum), or the
// served install script's portal fallback works (the portal's SHA256SUMS lists it and the download matches).
// --bundle (with --boot or --url --app): also what a desktop app bundles (manifest.bundle: tmux, run with -V).
// Options: --binaries full|head|none (full: download every Kriya Host build and check it, the default; head: only ask)
//          --out DIR (package-check.json + .md)   --json   --keep   --node PATH (--boot: the Node that runs the app)
// Exit 0 when nothing failed; 1 otherwise. Used by scripts/release.mjs (the release gate), the packagers (the build)
// and test/real-env/installed.mjs (NAT-TEST2).
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MANIFEST_FILE = path.join(HERE, 'package-manifest.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

export function loadManifest(file = MANIFEST_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** "<sha>  <name>" lines (sha256sum's text and binary forms) → Map(name → sha). */
export function parseSums(text) {
  const m = new Map();
  for (const line of String(text).split('\n')) {
    const x = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/);
    if (x) m.set(x[2].trim(), x[1]);
  }
  return m;
}

/** What a served Kriya Host install script says about itself: its Kriya address, and the portal fallback (NAT-HOST3)
 *  when it has one: { url, fallback: { portal, version } | null }. A placeholder left unfilled counts as empty. */
export function scriptFacts(text, kind) {
  const pick = (re) => {
    const v = String(text).match(re)?.[1] ?? null;
    return v === null ? null : /^__KRIYA_[A-Z_]+__$/.test(v) ? '' : v;
  };
  const sh = kind === 'sh';
  const url = pick(sh ? /^url="([^"]*)"/m : /^\s*\[string\]\$Url = "([^"]*)"/m);
  const portal = pick(sh ? /^dl_portal="([^"]*)"/m : /^\$DlPortal = "([^"]*)"/m);
  const version = pick(sh ? /^dl_version="([^"]*)"/m : /^\$DlVersion = "([^"]*)"/m);
  // The fallback is the code path, not just the variables: the script must try the portal after its own 404.
  const code = sh ? /\$dl_portal\/host\//.test(text) : /\$DlPortal\/host\//.test(text);
  return { url, fallback: portal !== null && code ? { portal: portal || 'https://getkriya.in', version: version || '' } : null };
}

/** The served script must be the package's template with only the placeholders filled in (no other change). */
export function scriptMatchesTemplate(served, template, kind) {
  const f = scriptFacts(served, kind);
  const filled = template
    .replaceAll('__KRIYA_URL__', f.url ?? '')
    .replaceAll('__KRIYA_PORTAL__', f.fallback?.portal ?? '')
    .replaceAll('__KRIYA_HOST_VERSION__', f.fallback?.version ?? '');
  if (filled === served) return true;
  // An unfilled portal/version leaves the defaults the script then uses: compare with those put back.
  const alt = template.replaceAll('__KRIYA_URL__', f.url ?? '');
  return alt === served;
}

export const targetName = (t) => `kriya-host-${t}`;
const scriptKindFor = (t) => (t.startsWith('windows-') ? 'ps1' : 'sh');

async function get(url, { method = 'GET', headers = {}, timeoutMs = 120_000 } = {}) {
  const r = await fetch(url, { method, headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  const body = method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(await r.arrayBuffer());
  return { status: r.status, headers: r.headers, body };
}

function pass(id, detail = '') {
  return { id, status: 'pass', detail };
}
function fail(id, detail) {
  return { id, status: 'fail', detail };
}
function warn(id, detail) {
  return { id, status: 'warn', detail };
}
function skip(id, detail) {
  return { id, status: 'skip', detail };
}

function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else if (e.isFile()) out.push(r);
  }
  return out.sort();
}

// ---------------------------------------------------------------- the release folder

export function checkRelease(dir, { manifest = loadManifest() } = {}) {
  const res = [];
  let latest = null;
  try {
    latest = JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8'));
  } catch (e) {
    return [fail('release:latest.json', `can't read ${path.join(dir, 'latest.json')}: ${e.message}`)];
  }
  const version = String(latest.version || '').replace(/^v/, '');
  for (const f of manifest.release.files.map((x) => x.replaceAll('{version}', version))) {
    res.push(fs.existsSync(path.join(dir, f)) ? pass(`release:${f}`) : fail(`release:${f}`, `missing from ${dir}`));
  }
  let sums = new Map();
  try {
    sums = parseSums(fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8'));
  } catch {}
  const bad = [];
  for (const [name, want] of sums) {
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) bad.push(`${name}: listed, not there`);
    else if (sha256(fs.readFileSync(p)) !== want) bad.push(`${name}: SHA-256 differs`);
  }
  const unlisted = fs.readdirSync(dir).filter((f) => f !== 'SHA256SUMS' && fs.statSync(path.join(dir, f)).isFile() && !sums.has(f) && !f.startsWith('.'));
  res.push(sums.size && !bad.length ? pass('release:SHA256SUMS:checksums', `${sums.size} files match`) : fail('release:SHA256SUMS:checksums', bad.join('; ') || 'empty'));
  res.push(unlisted.length ? fail('release:SHA256SUMS:complete', `not listed: ${unlisted.join(', ')}`) : pass('release:SHA256SUMS:complete'));
  for (const k of manifest.release.platforms) {
    const a = latest.assets?.[k];
    if (!a) {
      res.push(fail(`release:latest.json:${k}`, 'no asset for this platform'));
      continue;
    }
    const name = a.filename || String(a.url).split('/').pop();
    const sum = sums.get(name);
    if (!sum) res.push(fail(`release:latest.json:${k}`, `${name} is not in SHA256SUMS`));
    else if (sum !== a.sha256) res.push(fail(`release:latest.json:${k}`, `${name}: latest.json says ${a.sha256}, SHA256SUMS ${sum}`));
    else if (fs.existsSync(path.join(dir, name)) && a.size && fs.statSync(path.join(dir, name)).size !== a.size) res.push(fail(`release:latest.json:${k}`, `${name}: size differs`));
    else res.push(pass(`release:latest.json:${k}`, name));
  }
  return res;
}

// ---------------------------------------------------------------- an app folder (unpacked package or installed copy)

export function checkApp(app, { manifest = loadManifest() } = {}) {
  return manifest.app.files.map((f) => (fs.existsSync(path.join(app, f)) ? pass(`app:${f}`) : fail(`app:${f}`, `missing from ${app}`)));
}

/** NAT-NOTMUX1: what a desktop app bundles (manifest.bundle): its files, and its programs run here. */
export function checkBundle(app, { manifest = loadManifest(), platform = process.platform, run = spawnSync } = {}) {
  const b = manifest.bundle;
  if (!b) return [];
  if (!b.platforms.includes(platform)) return [skip('bundle', `nothing bundled on ${platform}`)];
  const res = b.files.map((f) => (fs.existsSync(path.join(app, f)) ? pass(`bundle:${f}`) : fail(`bundle:${f}`, `missing from ${app}`)));
  for (const r of b.run) {
    const file = path.join(app, r.file);
    if (!fs.existsSync(file)) {
      res.push(fail(`bundle:run:${r.id}`, `${r.file} is missing`));
      continue;
    }
    const p = run(file, r.args, { encoding: 'utf8', timeout: 10_000, env: { PATH: '/usr/bin:/bin' } });
    const out = String(p.stdout ?? '').trim();
    if (p.status === 0 && new RegExp(r.expect).test(out)) res.push(pass(`bundle:run:${r.id}`, `${r.file} ${r.args.join(' ')}: ${out}`));
    else res.push(fail(`bundle:run:${r.id}`, `${r.file} ${r.args.join(' ')}: exit ${p.status}, "${out || String(p.stderr ?? p.error?.message ?? '').trim().slice(0, 300)}" (expected ${r.expect})`));
  }
  return res;
}

// ---------------------------------------------------------------- the routes of a running install

/** Portal answers are cached per run (six builds read one SHA256SUMS). */
function portalReader() {
  const cache = new Map();
  return async (portal, version) => {
    const key = `${portal} ${version}`;
    if (!cache.has(key))
      cache.set(
        key,
        (async () => {
          let v = version;
          let r = v ? await get(`${portal}/host/${v}/SHA256SUMS`).catch(() => null) : null;
          if (!r || r.status !== 200) {
            const l = await get(`${portal}/host/latest.json`).catch((e) => ({ status: 0, body: Buffer.from(String(e.message)) }));
            if (l.status !== 200) throw new Error(`${portal}/host/${v || '?'}/SHA256SUMS and ${portal}/host/latest.json: ${l.status}`);
            v = String(JSON.parse(l.body.toString('utf8')).version || '');
            r = await get(`${portal}/host/${v}/SHA256SUMS`);
            if (r.status !== 200) throw new Error(`${portal}/host/${v}/SHA256SUMS: ${r.status}`);
          }
          return { version: v, sums: parseSums(r.body.toString('utf8')), asked: version };
        })(),
      );
    return cache.get(key);
  };
}

export async function checkRoutes({ url, app = '', manifest = loadManifest(), binaries = 'full', cookie = '' }) {
  const base = url.replace(/\/+$/, '');
  const res = [];
  const hdr = cookie ? { cookie } : {};
  const pkg = app ? JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8')) : null;
  const scripts = {};
  const portal = portalReader();
  for (const r of manifest.routes) {
    try {
      if (r.kind === 'healthz') {
        const g = await get(base + r.path);
        if (g.status !== 200) {
          res.push(fail(r.id, `${r.path}: HTTP ${g.status}`));
          continue;
        }
        const j = JSON.parse(g.body.toString('utf8'));
        if (!j.ok) res.push(fail(r.id, `${r.path}: ok is ${j.ok}`));
        else if (pkg && j.version !== pkg.version) res.push(fail(r.id, `${r.path}: version ${j.version}, the package is ${pkg.version}`));
        else res.push(pass(r.id, `version ${j.version}`));
        if (!j.build) res.push(warn(`${r.id}:build`, `${r.path}: build is ${j.build} (no BUILD_ID in this package; NAT-PUB1)`));
      } else if (r.kind === 'page') {
        const g = await get(base + r.path, { headers: hdr });
        const loc = g.headers.get('location') || '';
        if (g.status === 200) res.push(pass(r.id, `${r.path}: 200`));
        else if (g.status >= 300 && g.status < 400 && /^(\/|https?:\/\/[^/]+\/)(setup|login)\b/.test(loc)) res.push(pass(r.id, `${r.path}: ${g.status} → ${loc.replace(/^https?:\/\/[^/]+/, '')}`));
        else res.push(fail(r.id, `${r.path}: HTTP ${g.status}${loc ? ` → ${loc}` : ''}`));
      } else if (r.kind === 'host-script') {
        const g = await get(base + r.path);
        const kind = r.path.endsWith('.ps1') ? 'ps1' : 'sh';
        if (g.status !== 200) {
          res.push(fail(r.id, `${r.path}: HTTP ${g.status}`));
          continue;
        }
        const text = g.body.toString('utf8');
        scripts[kind] = text;
        const f = scriptFacts(text, kind);
        if (!f.url) res.push(fail(r.id, `${r.path}: its Kriya address is not filled in`));
        else if (app && fs.existsSync(path.join(app, r.script)) && !scriptMatchesTemplate(text, fs.readFileSync(path.join(app, r.script), 'utf8'), kind)) res.push(fail(r.id, `${r.path}: differs from the package's ${r.script} beyond its filled-in values`));
        else res.push(pass(r.id, `${r.path}: 200, ${g.body.length} bytes, sha256 ${sha256(g.body).slice(0, 12)}…${f.fallback ? `, portal fallback ${f.fallback.portal} ${f.fallback.version || '(latest)'}` : ', no portal fallback'}`));
      } else if (r.kind === 'host-binary') {
        const localSums = app && fs.existsSync(path.join(app, 'host-dist', 'SHA256SUMS')) ? parseSums(fs.readFileSync(path.join(app, 'host-dist', 'SHA256SUMS'), 'utf8')) : new Map();
        for (const t of r.targets) {
          const name = targetName(t);
          const id = `${r.id}:${t}`;
          const p = r.path.replace('{target}', t);
          const g = await get(base + p, { method: binaries === 'full' ? 'GET' : 'HEAD' });
          if (g.status === 200) {
            const local = app && fs.existsSync(path.join(app, 'host-dist', name)) ? sha256(fs.readFileSync(path.join(app, 'host-dist', name))) : localSums.get(name);
            if (binaries !== 'full') res.push(pass(id, `${p}: 200 (served by this Kriya One; not downloaded: --binaries ${binaries})`));
            else if (local && sha256(g.body) !== local) res.push(fail(id, `${p}: 200 but its SHA-256 is not the package's host-dist one`));
            else res.push(pass(id, `${p}: 200, served by this Kriya One${local ? ', checksum = host-dist' : ''}`));
            continue;
          }
          const kind = scriptKindFor(t);
          const script = scripts[kind] ?? (await get(`${base}/host/install.${kind}`).then((x) => (x.status === 200 ? x.body.toString('utf8') : '')));
          const fb = scriptFacts(script, kind).fallback;
          if (!fb) {
            res.push(fail(id, `${p}: HTTP ${g.status}, and /host/install.${kind} has no fallback: Add machine can't install Kriya Host on ${t.replace('.exe', '')} (NAT-HOST3)`));
            continue;
          }
          if (binaries === 'none') {
            res.push(pass(id, `${p}: HTTP ${g.status}; /host/install.${kind} falls back to ${fb.portal} (not asked: --binaries none)`));
            continue;
          }
          let sums;
          try {
            sums = await portal(fb.portal, fb.version);
          } catch (e) {
            res.push(fail(id, `${p}: HTTP ${g.status}; the fallback's portal doesn't answer: ${e.message}`));
            continue;
          }
          const want = sums.sums.get(name);
          if (!want) {
            res.push(fail(id, `${p}: HTTP ${g.status}; ${fb.portal}/host/${sums.version}/SHA256SUMS lists no ${name}`));
            continue;
          }
          const src = `${fb.portal}/host/${sums.version}/${name}`;
          const d = await get(src, { method: binaries === 'full' ? 'GET' : 'HEAD', timeoutMs: 600_000 });
          const via = `${sums.version}${sums.asked && sums.asked !== sums.version ? ` (portal's latest; it has no ${sums.asked})` : ''}`;
          if (d.status !== 200) res.push(fail(id, `${p}: HTTP ${g.status}; fallback ${src}: HTTP ${d.status}`));
          else if (binaries === 'full' && sha256(d.body) !== want) res.push(fail(id, `${p}: HTTP ${g.status}; fallback ${src}: SHA-256 differs from the portal's SHA256SUMS`));
          else res.push(pass(id, `via the portal fallback: ${fb.portal} Kriya Host ${via}${binaries === 'full' ? ', checksum OK' : ''}`));
        }
      } else if (r.kind === 'file') {
        const g = await get(base + r.path);
        if (g.status !== 200) res.push(fail(r.id, `${r.path}: HTTP ${g.status}`));
        else if (app && fs.existsSync(path.join(app, r.file)) && sha256(fs.readFileSync(path.join(app, r.file))) !== sha256(g.body)) res.push(fail(r.id, `${r.path}: differs from the package's ${r.file}`));
        else if (app && !fs.existsSync(path.join(app, r.file))) res.push(fail(r.id, `${r.path}: 200 but the package has no ${r.file}`));
        else res.push(pass(r.id, `${r.path}: 200${app ? ', checksum OK' : ''}`));
      } else if (r.kind === 'tree') {
        const files = app ? walk(path.join(app, r.dir)) : [];
        if (!app) {
          res.push(skip(r.id, `${r.path}: needs --app (the package's folder) to list its files`));
          continue;
        }
        const bad = [];
        for (const f of files) {
          const g = await get(`${base}${r.path}${f.split('/').map(encodeURIComponent).join('/')}`);
          if (g.status !== 200) bad.push(`${f}: HTTP ${g.status}`);
          else if (sha256(g.body) !== sha256(fs.readFileSync(path.join(app, r.dir, f)))) bad.push(`${f}: checksum differs`);
        }
        res.push(files.length && !bad.length ? pass(r.id, `${files.length} files under ${r.path}, checksums OK`) : fail(r.id, bad.join('; ') || `${r.dir} is empty in the package`));
      } else res.push(fail(r.id, `unknown kind ${r.kind} in the manifest`));
    } catch (e) {
      res.push(fail(r.id, `${r.path}: ${e.message}`));
    }
  }
  return res;
}

// ---------------------------------------------------------------- start a package's app on its own

export function freePortPair(from = 19400) {
  const free = (p) =>
    new Promise((ok) => {
      const s = net.createServer();
      s.once('error', () => ok(false));
      s.listen(p, '127.0.0.1', () => s.close(() => ok(true)));
    });
  return (async () => {
    for (let p = from + Math.floor(Math.random() * 200); p < from + 2000; p++) if ((await free(p)) && (await free(p + 100))) return p;
    throw new Error('no free port pair');
  })();
}

/** Starts APP_DIR's server (server/main.ts) in a temp HOME on a free port pair: { url, port, app, stop(), log() }. */
export async function bootApp(app, { node = process.execPath, env: extra = {}, timeoutMs = 60_000, port: given = 0, canvasPort = 0 } = {}) {
  if (!fs.existsSync(path.join(app, 'server', 'main.ts'))) throw new Error(`${app} is not a Kriya One app (no server/main.ts)`);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-pkg1-'));
  const port = given || (await freePortPair());
  const env = { ...(process.platform === 'win32' ? { ...process.env, USERPROFILE: path.join(root, 'home') } : {}), PATH: process.env.PATH, LANG: process.env.LANG || 'C.UTF-8', HOME: path.join(root, 'home'), KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_SESSION_HOST: 'direct', KRIYA_NATIVE_GUARD: 'unguarded', KRIYA_VOICE_AUTO_SETUP: '0', UPA_HOME: path.join(root, 'agent'), UPA_PORT: String(port), UPA_CANVAS_PORT: String(canvasPort || port + 100), KRIYA_ONE_PORT: String(port), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: `kriya-pkg1-${port}`, KRIYA_ONE_HEALTH_MS: '0', KRIYA_ONE_CLI: '0', UPA_ENGINE_INSTALL: '0', ...extra };
  fs.mkdirSync(env.HOME, { recursive: true });
  fs.mkdirSync(env.UPA_HOME, { recursive: true });
  let log = '';
  const child = spawn(node, [path.join(app, 'server', 'main.ts')], { cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const url = `http://127.0.0.1:${port}`;
  // The server and what it started: its process group (POSIX), its process tree (Windows: taskkill /T).
  const kill = (sig) => {
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', ...(sig === 'SIGKILL' ? ['/F'] : [])], { stdio: 'ignore' });
      else process.kill(-child.pid, sig);
    } catch {}
  };
  const stop = async () => {
    kill('SIGTERM');
    for (let i = 0; i < 50 && child.exitCode === null && child.signalCode === null; i++) await sleep(100);
    kill('SIGKILL');
    if (process.platform !== 'win32') spawnSync('tmux', ['-L', env.UPA_TMUX_SOCKET, 'kill-server'], { stdio: 'ignore' });
    fs.rmSync(root, { recursive: true, force: true });
  };
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`${app}: the server exited (${child.exitCode}):\n${log.slice(-2000)}`);
    const ok = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
    if (ok) return { url, port, app, stop, log: () => log };
    await sleep(300);
  }
  await stop();
  throw new Error(`${app}: no /healthz in ${timeoutMs / 1000} s:\n${log.slice(-2000)}`);
}

// ---------------------------------------------------------------- report

export function summarize(results) {
  const n = (s) => results.filter((r) => r.status === s).length;
  return { ok: n('fail') === 0, pass: n('pass'), fail: n('fail'), warn: n('warn'), skip: n('skip') };
}

export function toMarkdown(title, results, meta = {}) {
  const s = summarize(results);
  const icon = { pass: '✅', fail: '❌', warn: '⚠️', skip: '⏭️' };
  return [
    `# ${title}: ${s.ok ? 'PASS' : 'FAIL'}`,
    '',
    ...Object.entries(meta).map(([k, v]) => `- ${k}: ${v}`),
    `- result: ${s.pass} pass, ${s.fail} fail, ${s.warn} warn, ${s.skip} skip`,
    '',
    '| check | result | detail |',
    '|---|---|---|',
    ...results.map((r) => `| \`${r.id}\` | ${icon[r.status]} ${r.status} | ${String(r.detail).replaceAll('|', '\\|').replaceAll('\n', ' ')} |`),
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- CLI

async function main(argv) {
  const arg = (n, d = '') => {
    const i = argv.indexOf(n);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
  };
  const has = (n) => argv.includes(n);
  const binaries = arg('--binaries', 'full');
  if (!['full', 'head', 'none'].includes(binaries)) throw new Error('--binaries full|head|none');
  const out = arg('--out');
  const manifest = loadManifest(arg('--manifest', MANIFEST_FILE));
  let results = [];
  const meta = { when: new Date().toISOString(), machine: `${process.platform}/${process.arch}` };
  let title = 'Package check';
  if (arg('--release')) {
    const dir = path.resolve(arg('--release'));
    title = `Package check · release folder ${path.basename(dir)}`;
    meta.release = dir;
    results = checkRelease(dir, { manifest });
  } else if (arg('--boot')) {
    const app = path.resolve(arg('--boot'));
    title = `Package check · ${path.basename(app)} started on its own`;
    meta.app = app;
    results.push(...checkApp(app, { manifest }));
    if (has('--bundle')) results.push(...checkBundle(app, { manifest }));
    const b = await bootApp(app, { node: arg('--node', process.execPath), env: process.env.KRIYA_PORTAL_URL ? { KRIYA_PORTAL_URL: process.env.KRIYA_PORTAL_URL } : {} });
    meta.url = b.url;
    try {
      results.push(...(await checkRoutes({ url: b.url, app, manifest, binaries })));
    } finally {
      await b.stop();
    }
  } else if (arg('--url')) {
    const app = arg('--app') ? path.resolve(arg('--app')) : '';
    title = `Package check · ${arg('--url')}`;
    meta.url = arg('--url');
    if (app) (meta.app = app), results.push(...checkApp(app, { manifest }), ...(has('--bundle') ? checkBundle(app, { manifest }) : []));
    results.push(...(await checkRoutes({ url: arg('--url'), app, manifest, binaries })));
  } else if (arg('--install')) {
    const { installed } = await import('./release-channel.mjs');
    const ch = arg('--install');
    title = `Package check · installed with the one-liner from ${ch === 'public' ? 'the public channel' : path.basename(path.resolve(ch))}`;
    if (ch !== 'public') results.push(...checkRelease(path.resolve(ch), { manifest }));
    const inst = await installed({ channel: ch === 'public' ? 'public' : path.resolve(ch), name: arg('--name', `pkg1-${process.pid}`), keep: has('--keep'), log: (s) => console.error(s) }, async (i) => {
      Object.assign(meta, { url: i.url, app: i.app, version: i.version, channel: i.channelUrl });
      results.push(...checkApp(i.app, { manifest }));
      results.push(...(await checkRoutes({ url: i.url, app: i.app, manifest, binaries })));
    });
    meta.install = inst.ok ? `ok (${inst.seconds} s)` : `FAILED: ${inst.error}`;
    if (!inst.ok) results.unshift(fail('install', inst.error));
  } else {
    console.error('usage: node scripts/package-check.mjs --release DIR | --boot APP_DIR | --url URL [--app DIR] | --install DIR|public  [--binaries full|head|none] [--out DIR] [--json] [--keep]');
    return 2;
  }
  const s = summarize(results);
  const md = toMarkdown(title, results, meta);
  if (out) {
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'package-check.json'), `${JSON.stringify({ title, meta, summary: s, results }, null, 2)}\n`);
    fs.writeFileSync(path.join(out, 'package-check.md'), md);
  }
  if (has('--json')) console.log(JSON.stringify({ title, meta, summary: s, results }, null, 2));
  else console.log(md);
  return s.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (c) => process.exit(c),
    (e) => {
      console.error(`package-check: ${e.message}`);
      process.exit(1);
    },
  );
}
