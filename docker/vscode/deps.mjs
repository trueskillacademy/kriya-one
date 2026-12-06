// SEC2 (0.4.14): npm packages bundled inside the code-server release that the image replaces at build time, because
// the newest code-server still ships a version with a High/Critical CVE (docs/SECURITY-SUPPLY-CHAIN.md). The pins are
// in dep-pins.json next to this file: { "<name>": { min, version, sha512, why, in } }: every bundled copy of <name> below
// `min` is replaced by the registry tarball of `version`, checked against `sha512` (the hex of the registry's
// dist.integrity: `npm view <name>@<version> dist.integrity | cut -d- -f2 | base64 -d | xxd -p -c 256`).
//   node deps.mjs patch <code-server dir>   replace the old copies (same major version only), then check
//   node deps.mjs check <code-server dir>   exit 1 when a copy below its minimum is still there (the build stops)
// The same works on the image's own npm (<dir> = /usr/local/lib/node_modules/npm, run by docker/agent.Dockerfile):
// npm 11 bundles tar 7.5.22 too (0.4.14, the master's decision of 6 Dec). A pin's `in` lists the targets it applies to
// ("code-server", "npm"; default code-server only): npm's own undici 6.x, for one, is not code-server's 7.x.
// Run by docker/one.Dockerfile as root at build time, never by the server. When a code-server release bundles a
// fixed version, `patch` leaves it alone; drop the pin once no release in use needs it.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PINS = JSON.parse(fs.readFileSync(path.join(HERE, 'dep-pins.json'), 'utf8'));

const parse = (v) => String(v).split(/[-+]/)[0].split('.').map((n) => Number.parseInt(n, 10) || 0);
export function below(v, min) {
  const a = parse(v), b = parse(min);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}

/** What dir is: "code-server" or "npm" (the package.json name), else null. */
function kindOf(dir) {
  try {
    const name = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name;
    return ['code-server', 'npm'].includes(name) ? name : null;
  } catch { return null; }
}
/** The pinned names that apply to dir (a pin's `in`, default code-server only). */
const pinsFor = (dir) => Object.keys(PINS).filter((n) => (PINS[n].in ?? ['code-server']).includes(kindOf(dir) ?? 'code-server'));

/** Every installed copy of a pinned package under dir: [{ name, version, dir }] (paths relative to dir). */
export function copies(dir, names = pinsFor(dir)) {
  const out = [];
  const want = new Set(names);
  const walk = (d) => {
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const p = path.join(d, e.name);
      if (path.basename(d) === 'node_modules' || path.basename(path.dirname(d)) === 'node_modules' && path.basename(d).startsWith('@')) {
        const name = path.basename(d).startsWith('@') ? `${path.basename(d)}/${e.name}` : e.name;
        if (want.has(name)) {
          try {
            const pkg = JSON.parse(fs.readFileSync(path.join(p, 'package.json'), 'utf8'));
            if (pkg.name === name) out.push({ name, version: pkg.version, dir: path.relative(dir, p) });
          } catch { /* not a package */ }
        }
      }
      walk(p);
    }
  };
  walk(dir);
  return out.sort((a, b) => a.dir.localeCompare(b.dir));
}

/** The folders it patches: a code-server release, or npm's own package folder. */
const isTarget = (dir) => kindOf(dir) !== null;

export function check(dir) {
  const bad = [];
  for (const c of copies(dir)) {
    const min = PINS[c.name].min;
    if (below(c.version, min)) bad.push(`${c.name} ${c.version} in ${c.dir} is below ${min} (${PINS[c.name].why})`);
    else console.log(`ok: ${c.name} ${c.version} in ${c.dir} (at least ${min})`);
  }
  for (const b of bad) console.error(`vulnerable: ${b}`);
  return bad.length === 0;
}

async function tarball(name, pin) {
  const url = `https://registry.npmjs.org/${name}/-/${path.basename(name)}-${pin.version}.tgz`;
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = crypto.createHash('sha512').update(buf).digest('hex');
  if (got !== pin.sha512) throw new Error(`${url}: sha512 ${got}, expected ${pin.sha512}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-dep-'));
  fs.writeFileSync(path.join(tmp, 'p.tgz'), buf);
  const r = spawnSync('tar', ['-xzf', path.join(tmp, 'p.tgz'), '-C', tmp, '--no-same-owner'], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`tar -x ${url} failed`);
  const pkg = JSON.parse(fs.readFileSync(path.join(tmp, 'package', 'package.json'), 'utf8'));
  if (pkg.name !== name || pkg.version !== pin.version) throw new Error(`${url} holds ${pkg.name}@${pkg.version}`);
  return path.join(tmp, 'package');
}

export async function patch(dir) {
  const fresh = {};
  for (const c of copies(dir)) {
    const pin = PINS[c.name];
    if (!below(c.version, pin.min)) continue;
    if (parse(c.version)[0] !== parse(pin.version)[0]) throw new Error(`${c.name} ${c.version} in ${c.dir}: not the major version of the pin (${pin.version}); pin that one separately`);
    fresh[c.name] ??= await tarball(c.name, pin);
    const to = path.join(dir, c.dir);
    // The package's own files go; a nested node_modules (its private dependencies) stays.
    for (const e of fs.readdirSync(to)) if (e !== 'node_modules') fs.rmSync(path.join(to, e), { recursive: true, force: true });
    fs.cpSync(fresh[c.name], to, { recursive: true });
    console.log(`patched: ${c.name} ${c.version} → ${pin.version} in ${c.dir}`);
  }
  for (const p of Object.values(fresh)) fs.rmSync(path.dirname(p), { recursive: true, force: true });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, dir] = process.argv.slice(2);
  if (!['check', 'patch'].includes(cmd) || !dir || !isTarget(dir)) {
    console.error('usage: node deps.mjs check|patch <code-server dir | npm dir>');
    process.exit(2);
  }
  try {
    if (cmd === 'patch') await patch(dir);
    process.exit(check(dir) ? 0 : 1);
  } catch (e) {
    console.error(`deps.mjs ${cmd}: ${e.message}`);
    process.exit(1);
  }
}
