#!/usr/bin/env node
// The Microsoft Visual C++ runtime files the native voice engine (onnxruntime-node) needs, for the Windows package:
// app\vendor\vcruntime. A new Windows does not have them (voice did not start, 2 Jan 2027); Kriya puts them beside the
// engine (server/winvcruntime.ts), so nothing is installed into Windows and no admin is asked.
// Microsoft's list "Distributable Code Files for Visual Studio 2022" allows the files of VC\Redist, unmodified, with a
// program of a Visual Studio licensee (Community counts). They come out of Microsoft's own package, pinned by SHA-256;
// the package itself is not run. Runs on Windows (its tar.exe reads .cab).
//   node scripts/bundle-vcruntime.mjs --out <dir> [--cache <dir>]
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PACKAGE = {
  version: '14.44.35211',
  url: 'https://download.visualstudio.microsoft.com/download/pr/ced55bd0-7b56-4221-832d-ba87f2f40e8c/CC0FF0EB1DC3F5188AE6300FAEF32BF5BEEBA4BDD6E8E445A9184072096B713B/VC_redist.x64.exe',
  sha256: 'cc0ff0eb1dc3f5188ae6300faef32bf5beeba4bdd6e8e445a9184072096b713b',
};
const FILES = {
  'msvcp140.dll': '0f885b509a685d2bbfa652fed26b5fb31d88fbdab0a978c641d1c7b8aa460aa9',
  'msvcp140_1.dll': 'bfad5aef4c63a669e3c140655cdfdf395b6c979b400a447bd5dcb65ed8826c3d',
  'msvcp140_atomic_wait.dll': '640b2aefced484d0368eea5bdd06addd0658a3a70a49256e560d6923b404a479',
  'vcruntime140.dll': 'd5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066',
  'vcruntime140_1.dll': '1f2d41c4aa5db0bc33ebf7b66d72943a817d7ce6cbe880502a9403823633093f',
};
const opt = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : ''; };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const out = opt('--out');
if (!out) throw new Error('--out <dir>');
const cache = opt('--cache') || os.tmpdir();
fs.mkdirSync(cache, { recursive: true });

const file = path.join(cache, `VC_redist.x64-${PACKAGE.version}.exe`);
if (!fs.existsSync(file) || sha(fs.readFileSync(file)) !== PACKAGE.sha256) {
  const r = await fetch(PACKAGE.url);
  if (!r.ok) throw new Error(`${PACKAGE.url}: HTTP ${r.status}`);
  const b = Buffer.from(await r.arrayBuffer());
  if (sha(b) !== PACKAGE.sha256) throw new Error('Microsoft\'s package does not match its pinned SHA-256');
  fs.writeFileSync(file, b);
}

const tmp = fs.mkdtempSync(path.join(cache, 'vcruntime-'));
const TAR = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
const unpack = (cab) => {
  const dir = fs.mkdtempSync(path.join(tmp, 'x-'));
  const r = spawnSync(TAR, ['-xf', cab, '-C', dir], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`tar.exe could not unpack ${cab}: ${r.error?.message ?? r.stderr}`);
  return fs.readdirSync(dir).map((n) => path.join(dir, n));
};
/** The cabinets appended to the package (MSCF, 0, size). */
const cabs = (b) => {
  const list = [];
  for (let i = b.indexOf('MSCF'); i >= 0; i = b.indexOf('MSCF', i + 4)) {
    const size = i + 12 <= b.length ? b.readUInt32LE(i + 8) : 0;
    if (size < 64 || b.readUInt32LE(i + 4) !== 0 || i + size > b.length) continue;
    const f = path.join(tmp, `${list.length}.cab`);
    fs.writeFileSync(f, b.subarray(i, i + size));
    list.push(f);
    i += size - 4;
  }
  return list;
};
try {
  fs.mkdirSync(out, { recursive: true });
  const found = new Set();
  for (const cab of cabs(fs.readFileSync(file)).flatMap(unpack)) {
    const fd = fs.openSync(cab, 'r');
    const magic = Buffer.alloc(4);
    fs.readSync(fd, magic, 0, 4, 0);
    fs.closeSync(fd);
    if (magic.toString('latin1') !== 'MSCF') continue;
    for (const f of unpack(cab)) {
      const name = path.basename(f).replace(/_amd64$/, '');
      if (!Object.hasOwn(FILES, name)) continue;
      const b = fs.readFileSync(f);
      if (sha(b) !== FILES[name]) throw new Error(`${name} does not match its pinned SHA-256`);
      fs.writeFileSync(path.join(out, name), b);
      found.add(name);
    }
  }
  for (const name of Object.keys(FILES)) if (!found.has(name)) throw new Error(`${name} is not in Microsoft's package`);
  fs.writeFileSync(path.join(out, 'NOTICE.txt'), `Microsoft Visual C++ runtime ${PACKAGE.version}: ${Object.keys(FILES).join(', ')}
Copyright (c) Microsoft Corporation. Unmodified, from ${PACKAGE.url}
Distributed under the Microsoft Visual Studio 2022 licence terms, "Distributable Code"
(https://learn.microsoft.com/visualstudio/releases/2022/redistribution). Kriya puts them beside its voice engine.
`);
  console.log(`vcruntime ${PACKAGE.version}: ${[...found].sort().join(', ')}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
