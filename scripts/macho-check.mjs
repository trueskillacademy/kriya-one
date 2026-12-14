#!/usr/bin/env node
// NAT-MACX64 · the Mach-O check of a macOS bundle, offline (no otool, runs on Linux too): every Mach-O file in it
// (executables, frameworks, dylibs, .node addons) must have a slice for the target architecture, and that slice's
// minimum macOS (LC_BUILD_VERSION minos, or LC_VERSION_MIN_MACOSX) must be at most the bundle's
// LSMinimumSystemVersion. Electron 44+ and Node.js 24 are built for macOS 13 / 13.5, so an Intel build for macOS 12
// (Kriya One on a 2017 MacBook Air) must not carry them: this catches it at build time, not on the Mac.
//
//   node scripts/macho-check.mjs --arch x64|arm64 --min 12.0 [--json] <bundle or file>...
// Exit 0 when every Mach-O passes, 1 otherwise (2: usage).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CPU = { x64: 0x01000007, arm64: 0x0100000c };
const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const LC_VERSION_MIN_MACOSX = 0x24;
const LC_BUILD_VERSION = 0x32;
const PLATFORM_MACOS = 1;

/** "12.0" / "13.5.1" → packed 0xXXXXYYZZ as Mach-O stores it. */
export const packVersion = (v) => {
  const [a = 0, b = 0, c = 0] = String(v).split('.').map((x) => Number(x) || 0);
  return (a << 16) | (b << 8) | c;
};
export const unpackVersion = (n) => `${n >>> 16}.${(n >> 8) & 0xff}.${n & 0xff}`;

function readAt(fd, pos, len) {
  const b = Buffer.alloc(len);
  const n = fs.readSync(fd, b, 0, len, pos);
  return b.subarray(0, n);
}

/** One thin 64-bit little-endian Mach-O at `off`: { cpu, minos } (minos null when it declares none). */
function thinSlice(fd, off) {
  const h = readAt(fd, off, 32);
  if (h.length < 32 || h.readUInt32LE(0) !== MH_MAGIC_64) return null;
  const cpu = h.readUInt32LE(4);
  const ncmds = h.readUInt32LE(16);
  const sizeofcmds = h.readUInt32LE(20);
  const cmds = readAt(fd, off + 32, Math.min(sizeofcmds, 4 * 1024 * 1024));
  let p = 0;
  let minos = null;
  for (let i = 0; i < ncmds && p + 8 <= cmds.length; i++) {
    const cmd = cmds.readUInt32LE(p);
    const size = cmds.readUInt32LE(p + 4);
    if (cmd === LC_BUILD_VERSION && p + 16 <= cmds.length && cmds.readUInt32LE(p + 8) === PLATFORM_MACOS) minos = cmds.readUInt32LE(p + 12);
    else if (cmd === LC_VERSION_MIN_MACOSX && p + 12 <= cmds.length) minos = cmds.readUInt32LE(p + 8);
    if (size < 8) break;
    p += size;
  }
  return { cpu, minos };
}

/** The slices of a file, or null when it is not a Mach-O (a Java .class also starts with 0xcafebabe: nfat is huge). */
export function machoSlices(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const h = readAt(fd, 0, 8);
    if (h.length < 8) return null;
    if (h.readUInt32LE(0) === MH_MAGIC_64) return [thinSlice(fd, 0)];
    const magic = h.readUInt32BE(0);
    if (magic !== FAT_MAGIC && magic !== FAT_MAGIC_64) return null;
    const n = h.readUInt32BE(4);
    if (n === 0 || n > 16) return null;
    const entry = magic === FAT_MAGIC_64 ? 32 : 20;
    const t = readAt(fd, 8, n * entry);
    const out = [];
    for (let i = 0; i < n; i++) {
      const at = i * entry;
      const off = magic === FAT_MAGIC_64 ? Number(t.readBigUInt64BE(at + 8)) : t.readUInt32BE(at + 8);
      const s = thinSlice(fd, off);
      if (s) out.push(s);
    }
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

function* walk(p) {
  const st = fs.lstatSync(p);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    for (const e of fs.readdirSync(p).sort()) yield* walk(path.join(p, e));
  } else if (st.isFile() && st.size >= 32) yield p;
}

/** Check every Mach-O under `roots`: { files, problems: [{ file, problem }] }. */
export function checkBundle(roots, { arch, min }) {
  const cpu = CPU[arch];
  if (!cpu) throw new Error(`unknown arch '${arch}' (x64 or arm64)`);
  const limit = packVersion(min);
  const files = [];
  const problems = [];
  for (const root of roots) {
    for (const f of walk(root)) {
      const slices = machoSlices(f);
      if (!slices) continue;
      const rel = path.relative(root, f) || path.basename(f);
      const s = slices.find((x) => x.cpu === cpu);
      files.push({ file: rel, archs: slices.map((x) => x.cpu.toString(16)), minos: s?.minos == null ? null : unpackVersion(s.minos) });
      if (!s) problems.push({ file: rel, problem: `no ${arch} slice` });
      else if (s.minos != null && s.minos > limit) problems.push({ file: rel, problem: `built for macOS ${unpackVersion(s.minos)} (> ${min})` });
    }
  }
  if (!files.length) problems.push({ file: roots.join(' '), problem: 'no Mach-O file found' });
  return { files, problems };
}

function main(argv) {
  let arch = '';
  let min = '';
  let json = false;
  const roots = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--arch') arch = argv[++i] ?? '';
    else if (a === '--min') min = argv[++i] ?? '';
    else if (a === '--json') json = true;
    else roots.push(a);
  }
  if (!CPU[arch] || !/^\d+(\.\d+){0,2}$/.test(min) || !roots.length) {
    console.error('usage: node scripts/macho-check.mjs --arch x64|arm64 --min 12.0 [--json] <bundle or file>...');
    return 2;
  }
  const r = checkBundle(roots, { arch, min });
  if (json) console.log(JSON.stringify(r, null, 2));
  else {
    for (const p of r.problems) console.error(`macho-check: ${p.file}: ${p.problem}`);
    console.log(`macho-check: ${r.files.length} Mach-O file(s), ${arch}, macOS <= ${min}: ${r.problems.length ? `${r.problems.length} problem(s)` : 'OK'}`);
  }
  return r.problems.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) process.exitCode = main(process.argv.slice(2));
