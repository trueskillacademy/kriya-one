#!/usr/bin/env node
// A release channel on this computer, and an install from it with the PUBLIC one-liner (NAT-PKG1, NAT-TEST2).
// A release folder (npm run release's dist/release/, or buildDevChannel() from HEAD) is served on 127.0.0.1 exactly as
// GitHub Releases serves it, except that latest.json's app URLs point at this server (deploy/one/install.sh allows
// plain http to 127.0.0.1 only, and reads SHA256SUMS next to latest.json). The install then runs the way a person
// runs it: curl -fsSL <channel>/install.sh | sh -s -- …, as its own instance (--name), port pair and data folder, so
// it never touches an install already on the computer. "public" is the real public channel (the portal's install.sh,
// GitHub's latest.json).
//
//   node scripts/release-channel.mjs build --out DIR          a release folder of HEAD (git archive), like npm run release
//   node scripts/release-channel.mjs serve DIR [--port P]     serve it until Ctrl-C
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePortPair } from './package-check.mjs';
import { sourceArchive } from './release-source.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PUBLIC_INSTALL = 'https://getkriya.in/install.sh';
const ASSETS = ['install.sh', 'install.ps1', 'install-app.sh', 'install-app.ps1', 'kriya-native.sh', 'kriya-native.ps1'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

/** A release folder of HEAD, the way scripts/release.mjs assembles dist/release/ (no native bundles, no notes). */
export function buildDevChannel({ repo = REPO, out }) {
  const version = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const f of ASSETS) fs.copyFileSync(path.join(repo, 'deploy', 'one', f), path.join(out, f));
  fs.copyFileSync(path.join(repo, 'CHANGELOG.md'), path.join(out, 'CHANGELOG.md'));
  const src = sourceArchive({ repo, version, out });
  const app = { url: `https://github.com/trueskillacademy/kriya-one/releases/download/v${version}/${src.name}`, sha256: src.sha256, size: fs.statSync(path.join(out, src.name)).size, filename: src.name, format: 'tar.gz' };
  const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
  const manifest = { version, revision, releasedAt: new Date().toISOString(), notes: null, notesUrl: null, assets: Object.fromEntries(['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64'].map((k) => [k, app])) };
  fs.writeFileSync(path.join(out, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const names = [...ASSETS, src.name, 'latest.json', 'CHANGELOG.md'];
  fs.writeFileSync(path.join(out, 'SHA256SUMS'), names.map((n) => `${sha(path.join(out, n))}  ${n}\n`).join(''));
  return { dir: out, version, revision, source: src };
}

/** Serves DIR on 127.0.0.1: the files as they are, latest.json with its app URLs moved to this server. */
export async function serveChannel(dir, { port = 0 } = {}) {
  const p = port || (await freePortPair(19600));
  const origin = `http://127.0.0.1:${p}`;
  const hits = [];
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, origin).pathname.replace(/^\/+/, ''));
    hits.push(`${req.method} /${name}`);
    const f = path.join(dir, name);
    if (!name || name.includes('/') || name.startsWith('.') || !fs.existsSync(f) || !fs.statSync(f).isFile()) return void res.writeHead(404).end('not found');
    if (name === 'latest.json') {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      for (const a of Object.values(j.assets ?? {})) a.url = `${origin}/${a.filename || String(a.url).split('/').pop()}`;
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(j, null, 2));
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': fs.statSync(f).size });
    if (req.method === 'HEAD') return void res.end();
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((ok) => server.listen(p, '127.0.0.1', ok));
  return { url: origin, manifestUrl: `${origin}/latest.json`, installUrl: `${origin}/install.sh`, hits, close: () => new Promise((ok) => server.close(ok)) };
}

function run(cmd, args, { env = {}, log = () => {}, timeoutMs = 900_000 } = {}) {
  return new Promise((resolve) => {
    let out = '';
    // detached: a session of its own with no controlling terminal, so the installer's questions (/dev/tty) take their
    // defaults, as under a host task.
    const child = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true, windowsHide: true });
    const t = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const on = (d) => {
      out += d;
      for (const l of String(d).split('\n').filter(Boolean)) log(`  | ${l}`);
    };
    child.stdout.on('data', on);
    child.stderr.on('data', on);
    child.on('close', (code) => (clearTimeout(t), resolve({ code, out })));
  });
}

/** The public one-liner, exactly as a person types it: curl -fsSL <install.sh> | sh -s -- <args>. */
export function oneLiner(installUrl, args) {
  const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
  return `curl -fsSL ${q(installUrl)} | sh -s -- ${args.map(q).join(' ')}`;
}

/** Windows' one-liner with options (install.ps1's own header): & ([scriptblock]::Create((irm <install.ps1>))) -Name … */
export function oneLinerPs(installUrl, params) {
  const q = (s) => `'${String(s).replaceAll("'", "''")}'`;
  return `& ([scriptblock]::Create((irm ${q(installUrl)}))) ${Object.entries(params).map(([k, v]) => `-${k} ${q(v)}`).join(' ')}`;
}

/** Where the installed app is: <data>/app/current (macOS, Linux), %LOCALAPPDATA%\Kriya\app\<current.txt> (Windows). */
export function appDir({ data, local = '' }) {
  if (process.platform !== 'win32') return fs.realpathSync(path.join(data, 'app', 'current'));
  const base = path.join(local, 'Kriya', 'app');
  return path.join(base, fs.readFileSync(path.join(base, 'current.txt'), 'utf8').trim());
}

/** The public one-liner, run as a person runs it. On Windows %LOCALAPPDATA% is pointed at `local` (a scratch folder), so
 *  the computer's own app folder and current.txt are never touched. */
export async function installOneLiner({ channel, name, data, port, version = '', local = '', log = () => {} }) {
  const t0 = Date.now();
  const env = { ...(channel.manifestUrl ? { KRIYA_UPDATE_MANIFEST_URL: channel.manifestUrl } : {}) };
  let cmd;
  let r;
  if (process.platform === 'win32') {
    if (local) (fs.mkdirSync(local, { recursive: true }), (env.LOCALAPPDATA = local));
    cmd = oneLinerPs(channel.installUrl.replace(/\/install\.sh$/, '/install.ps1'), { Name: name, Port: port, Data: data, ...(version ? { Version: version } : {}) });
    log(`PS> ${Object.entries(env).map(([k, v]) => `$env:${k}='${v}'; `).join('')}${cmd}`);
    r = await run('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { env, log });
  } else {
    cmd = oneLiner(channel.installUrl, ['--name', name, '--data', data, '--port', String(port), '--no-open', ...(version ? ['--version', version] : [])]);
    log(`$ ${channel.manifestUrl ? `KRIYA_UPDATE_MANIFEST_URL=${channel.manifestUrl} ` : ''}${cmd}`);
    r = await run('sh', ['-c', cmd], { env, log });
  }
  return { ...r, cmd, seconds: Math.round((Date.now() - t0) / 1000) };
}

export async function waitHealthy(url, { version = '', timeoutMs = 180_000 } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(3000) }).then((r) => (r.ok ? r.json() : null), () => null);
    if (last?.ok && (!version || last.version === version)) return last;
    await sleep(1000);
  }
  throw new Error(`${url}/healthz: not ${version ? `version ${version}` : 'healthy'} in ${timeoutMs / 1000} s (last: ${JSON.stringify(last)})`);
}

export function uninstall({ data, name, purge = true, local = '', log = () => {} }) {
  let app = '';
  try {
    app = appDir({ data, local });
  } catch {}
  const win = process.platform === 'win32';
  const native = app && path.join(app, 'deploy', 'one', win ? 'kriya-native.ps1' : 'kriya-native.sh');
  if (!native || !fs.existsSync(native)) return log(`uninstall ${name}: no app found under ${win ? local : data}`);
  const r = win
    ? spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', native, 'uninstall', '-Name', name, '-Data', data, ...(purge ? ['-Purge'] : [])], { encoding: 'utf8', timeout: 180_000, env: { ...process.env, ...(local ? { LOCALAPPDATA: local } : {}) } })
    : spawnSync('sh', [native, 'uninstall', '--name', name, '--data', data, ...(purge ? ['--purge'] : [])], { encoding: 'utf8', timeout: 120_000 });
  log(`uninstall ${name}: exit ${r.status}${r.status ? `: ${(r.stdout + r.stderr).trim().split('\n').slice(-3).join(' / ')}` : ''}`);
  if (!win) spawnSync('tmux', ['-L', `kriya-one-${name}`, 'kill-server'], { stdio: 'ignore' });
}

/** Opens a channel ("public" or a release folder), installs a throwaway instance from it with the one-liner, runs
 *  fn({ url, app, version, data, name, channelUrl }) against it, then uninstalls it (unless keep). */
export async function installed({ channel: ch, name, keep = false, root = '', log = () => {} }, fn) {
  const t0 = Date.now();
  const scratch = root || fs.mkdtempSync(path.join(os.tmpdir(), `kriya-installed-${name}-`));
  const data = path.join(scratch, 'Kriya');
  const local = path.join(scratch, 'Local');
  const channel = ch === 'public' ? { url: PUBLIC_INSTALL.replace(/\/install\.sh$/, ''), installUrl: PUBLIC_INSTALL, manifestUrl: '', close: async () => {} } : await serveChannel(ch);
  const port = await freePortPair(19700);
  const url = `http://127.0.0.1:${port}`;
  let ok = false;
  let error = '';
  try {
    const r = await installOneLiner({ channel, name, data, port, local, log });
    if (r.code !== 0) throw new Error(`the one-liner exited ${r.code}: ${r.out.trim().split('\n').slice(-4).join(' / ')}`);
    const h = await waitHealthy(url);
    const app = appDir({ data, local });
    await fn({ url, app, version: h.version, data, name, port, channelUrl: channel.url, health: h, install: r });
    ok = true;
  } catch (e) {
    error = e.message;
  } finally {
    if (!keep) {
      uninstall({ data, name, local, log });
      if (!root) fs.rmSync(scratch, { recursive: true, force: true });
    }
    await channel.close();
  }
  return { ok, error, seconds: Math.round((Date.now() - t0) / 1000), data, url };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const arg = (n, d = '') => {
    const i = rest.indexOf(n);
    return i >= 0 && rest[i + 1] !== undefined ? rest[i + 1] : d;
  };
  if (cmd === 'build' && arg('--out')) console.log(JSON.stringify(buildDevChannel({ out: path.resolve(arg('--out')) }), null, 2));
  else if (cmd === 'serve' && rest[0]) {
    const c = await serveChannel(path.resolve(rest[0]), { port: Number(arg('--port', '0')) });
    console.log(`serving ${rest[0]} at ${c.url}\n  KRIYA_UPDATE_MANIFEST_URL=${c.manifestUrl} ${oneLiner(c.installUrl, ['--name', 'NAME', '--port', 'PORT', '--data', 'DIR', '--no-open'])}`);
  } else {
    console.error('usage: node scripts/release-channel.mjs build --out DIR | serve DIR [--port P]');
    process.exit(2);
  }
}
