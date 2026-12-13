#!/usr/bin/env node
// NAT-TEST1 · the Linux run mode of Kriya One Lab (and of the release, for RE-00): Kriya has no Linux desktop package,
// so this assembles one from the SAME files the macOS packager ships (scripts/package-macos-native.sh --flavor <f>
// --no-electron: Resources/app = the shell, Resources/kriya = the app + node_modules) and the pinned Linux Electron
// release (SHA-256 checked against SHASUMS256.txt), with this flavour's fuses, then runs release-no-test-hooks on it.
//
//   node test/real-env/lib/build-linux.mjs --flavor lab|release --out DIR [--electron-zip FILE --electron-sums FILE]
//        [--no-electron] [--tar]
// Layout:  DIR/<Kriya One Lab|Kriya One>/{kriya-one-lab|kriya-one (Electron), resources/app, resources/kriya}
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export function buildLinux({ flavor = 'lab', out, electronZip = '', electronSums = '', tar = false, version = '' }) {
  if (!['lab', 'release'].includes(flavor)) throw new Error(`flavor ${flavor}`);
  const name = flavor === 'lab' ? 'Kriya One Lab' : 'Kriya One';
  const exe = flavor === 'lab' ? 'kriya-one-lab' : 'kriya-one';
  fs.mkdirSync(out, { recursive: true });
  const stage = path.join(out, `.stage-${flavor}`);
  fs.rmSync(stage, { recursive: true, force: true });
  const pk = spawnSync('bash', [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--flavor', flavor, '--out', stage, '--no-electron', '--no-node-bundle', '--no-tar', '--no-dmg', ...(version ? ['--version', version] : [])], { encoding: 'utf8', env: { ...process.env, KRIYA_PACKAGE_OS: 'Linux' } });
  if (pk.status !== 0) throw new Error(`package-macos-native.sh --flavor ${flavor} failed:\n${pk.stdout}\n${pk.stderr}`);
  const res = path.join(stage, `${name}.app`, 'Contents', 'Resources');
  const dir = path.join(out, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
  let electron = null;
  if (electronZip) {
    if (electronSums) {
      const sum = crypto.createHash('sha256').update(fs.readFileSync(electronZip)).digest('hex');
      const line = fs.readFileSync(electronSums, 'utf8').split('\n').find((l) => l.trim().endsWith(path.basename(electronZip)));
      if (!line || !line.startsWith(sum)) throw new Error(`${electronZip}: SHA-256 ${sum} is not in ${electronSums}`);
      electron = { zip: path.basename(electronZip), sha256: sum };
    }
    const u = spawnSync('unzip', ['-q', electronZip, '-d', dir], { encoding: 'utf8' });
    if (u.status !== 0) throw new Error(`unzip ${electronZip}: ${u.stderr}`);
    fs.renameSync(path.join(dir, 'electron'), path.join(dir, exe));
    fs.rmSync(path.join(dir, 'resources', 'default_app.asar'), { force: true });
  }
  fs.renameSync(path.join(res, 'app'), path.join(dir, 'resources', 'app'));
  fs.renameSync(path.join(res, 'kriya'), path.join(dir, 'resources', 'kriya'));
  fs.rmSync(stage, { recursive: true, force: true });
  const node = process.execPath;
  if (electronZip) {
    const f = spawnSync(node, [path.join(REPO, 'scripts', 'electron-fuses.mjs'), 'write', '--flavor', flavor, dir], { encoding: 'utf8' });
    if (f.status !== 0) throw new Error(`electron-fuses: ${f.stdout}${f.stderr}`);
  }
  const chk = spawnSync(node, [path.join(REPO, 'scripts', 'release-no-test-hooks.mjs'), '--expect', flavor, ...(electronZip ? [] : ['--allow-no-electron']), dir], { encoding: 'utf8' });
  if (chk.status !== 0) throw new Error(`release-no-test-hooks --expect ${flavor} failed:\n${chk.stdout}${chk.stderr}`);
  let tarPath = null;
  if (tar) {
    tarPath = path.join(out, `${name.replace(/ /g, '-')}-linux-${process.arch}.tar.gz`);
    const t = spawnSync('tar', ['-C', out, '-czf', tarPath, name], { encoding: 'utf8' });
    if (t.status !== 0) throw new Error(`tar: ${t.stderr}`);
  }
  const build = fs.readFileSync(path.join(dir, 'resources', 'kriya', 'BUILD_ID'), 'utf8').trim();
  return { dir, tar: tarPath, flavor, build, electron, check: chk.stdout.trim() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values: o } = parseArgs({ options: { flavor: { type: 'string', default: 'lab' }, out: { type: 'string' }, 'electron-zip': { type: 'string', default: '' }, 'electron-sums': { type: 'string', default: '' }, 'no-electron': { type: 'boolean', default: false }, tar: { type: 'boolean', default: false }, version: { type: 'string', default: '' } } });
  if (!o.out) {
    console.error('usage: node test/real-env/lib/build-linux.mjs --flavor lab|release --out DIR [--electron-zip FILE [--electron-sums FILE]] [--tar]');
    process.exit(2);
  }
  const r = buildLinux({ flavor: o.flavor, out: path.resolve(o.out), electronZip: o['no-electron'] ? '' : o['electron-zip'], electronSums: o['electron-sums'], tar: o.tar, version: o.version });
  console.log(JSON.stringify({ ...r, check: r.check.split('\n') }, null, 2));
}
