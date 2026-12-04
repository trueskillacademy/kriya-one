#!/usr/bin/env node
// The installer's own-engine pins (deploy/one/install.sh: macOS COLIMA_*, LIMA_*, DOCKER_CLI_*; Linux DOCKER_LINUX_*,
// DOCKER_EXTRAS_*), checked against what each project publishes. Bumped per release like the harness pins (docs/RELEASING.md step 1c). Needs the network; nothing
// here pushes or publishes.
//
//   node scripts/engine-pins.mjs               every pinned sha256 equals the project's own published checksum for that
//                                              version and file (Colima's .sha256sum, Lima's SHA256SUMS, Docker's
//                                              .sha256 files); also says when a newer release is out. Exit 1 on a mismatch.
//   node scripts/engine-pins.mjs --bump        the newest releases' versions and published checksums written into
//                                              install.sh (then: THIRD_PARTY_LICENSES.md, CHANGELOG, a real-Mac test,
//                                              docs/kriya-one/MAC-TEST.md)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SH = join(root, 'deploy/one/install.sh');
const LINUX = [
  { pin: 'X86_64', dir: 'x86_64' },
  { pin: 'AARCH64', dir: 'aarch64' },
];
const ARCHES = [
  { pin: 'ARM64', colima: 'arm64', lima: 'arm64', docker: 'aarch64' },
  { pin: 'X86_64', colima: 'x86_64', lima: 'x86_64', docker: 'x86_64' },
];

async function text(url) {
  const r = await fetch(url, { headers: { 'user-agent': 'kriya-one-release-script' }, signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
}
/** The sha256 a checksum file gives NAME ("<sha>  name", "<sha> *name", or a lone sha). */
function shaIn(sums, name) {
  for (const line of sums.split('\n')) {
    const m = line.trim().match(/^([0-9a-f]{64})(?:\s+\*?(\S+))?$/);
    if (m && (!m[2] || m[2] === name || m[2].endsWith(`/${name}`))) return m[1];
  }
  return '';
}
/** Each component's files and published checksums for VERSION. */
const SOURCES = {
  COLIMA: {
    latest: async () => JSON.parse(await text('https://api.github.com/repos/abiosoft/colima/releases/latest')).tag_name.replace(/^v/, ''),
    sha: async (v, a) => shaIn(await text(`https://github.com/abiosoft/colima/releases/download/v${v}/colima-Darwin-${a.colima}.sha256sum`), `colima-Darwin-${a.colima}`),
  },
  LIMA: {
    latest: async () => JSON.parse(await text('https://api.github.com/repos/lima-vm/lima/releases/latest')).tag_name.replace(/^v/, ''),
    sha: async (v, a) => shaIn(await text(`https://github.com/lima-vm/lima/releases/download/v${v}/SHA256SUMS`), `lima-${v}-Darwin-${a.lima}.tar.gz`),
  },
  DOCKER_CLI: {
    latest: async () => {
      const page = await text('https://download.docker.com/mac/static/stable/aarch64/');
      const vs = [...page.matchAll(/docker-cli_(\d+\.\d+\.\d+)\.tgz"/g)].map((m) => m[1]);
      return vs.sort((x, y) => x.localeCompare(y, 'en', { numeric: true })).at(-1);
    },
    sha: async (v, a) => shaIn(await text(`https://download.docker.com/mac/static/stable/${a.docker}/docker-cli_${v}.tgz.sha256`), `docker-cli_${v}.tgz`),
  },
};

/** Linux: Docker's static binaries and rootless extras, one version (DOCKER_LINUX_VERSION), two files per arch. */
const dockerLinuxLatest = async () => {
  const page = await text('https://download.docker.com/linux/static/stable/x86_64/');
  const vs = [...page.matchAll(/docker-rootless-extras-(\d+\.\d+\.\d+)\.tgz"/g)].map((m) => m[1]);
  return vs.sort((x, y) => x.localeCompare(y, 'en', { numeric: true })).at(-1);
};
const dockerLinuxSha = async (v, a, f) => shaIn(await text(`https://download.docker.com/linux/static/stable/${a.dir}/${f}-${v}.tgz.sha256`), `${f}-${v}.tgz`);

let sh = readFileSync(SH, 'utf8');
const pin = (k) => sh.match(new RegExp(`^${k}=(\\S+)$`, 'm'))?.[1] ?? '';
const bump = process.argv.includes('--bump');
let bad = 0;
for (const [k, src] of Object.entries(SOURCES)) {
  const pinned = pin(`${k}_VERSION`);
  const latest = await src.latest();
  const v = bump ? latest : pinned;
  if (!bump && latest && latest !== pinned) console.log(`${k}: ${pinned} pinned, ${latest} is out (--bump takes it)`);
  for (const a of ARCHES) {
    const want = await src.sha(v, a);
    if (!want) {
      console.log(`${k} ${v} ${a.pin}: no published checksum found`);
      bad++;
      continue;
    }
    if (bump) sh = sh.replace(new RegExp(`^${k}_SHA256_${a.pin}=\\S+$`, 'm'), `${k}_SHA256_${a.pin}=${want}`);
    else if (pin(`${k}_SHA256_${a.pin}`) !== want) {
      console.log(`${k} ${v} ${a.pin}: pinned ${pin(`${k}_SHA256_${a.pin}`)}, published ${want}`);
      bad++;
    } else console.log(`${k} ${v} ${a.pin}: ok ${want}`);
  }
  if (bump) {
    sh = sh.replace(new RegExp(`^${k}_VERSION=\\S+$`, 'm'), `${k}_VERSION=${v}`);
    console.log(`${k}: ${pinned} → ${v}`);
  }
}
{
  const pinned = pin('DOCKER_LINUX_VERSION');
  const latest = await dockerLinuxLatest();
  const v = bump ? latest : pinned;
  if (!bump && latest && latest !== pinned) console.log(`DOCKER_LINUX: ${pinned} pinned, ${latest} is out (--bump takes it)`);
  for (const a of LINUX) {
    for (const [k, f] of [['DOCKER_LINUX', 'docker'], ['DOCKER_EXTRAS', 'docker-rootless-extras']]) {
      const want = await dockerLinuxSha(v, a, f);
      const key = `${k}_SHA256_${a.pin}`;
      if (!want) {
        console.log(`${key} ${v}: no published checksum found`);
        bad++;
      } else if (bump) sh = sh.replace(new RegExp(`^${key}=\\S+$`, 'm'), `${key}=${want}`);
      else if (pin(key) !== want) {
        console.log(`${key} ${v}: pinned ${pin(key)}, published ${want}`);
        bad++;
      } else console.log(`${key} ${v}: ok ${want}`);
    }
  }
  if (bump) {
    sh = sh.replace(/^DOCKER_LINUX_VERSION=\S+$/m, `DOCKER_LINUX_VERSION=${v}`);
    console.log(`DOCKER_LINUX: ${pinned} → ${v}`);
  }
}
if (bump && !bad) {
  writeFileSync(SH, sh);
  console.log('install.sh updated: now THIRD_PARTY_LICENSES.md, CHANGELOG, and a real-Mac test (docs/kriya-one/MAC-TEST.md)');
}
process.exit(bad ? 1 : 0);
