#!/usr/bin/env node
// Which DLLs do the Windows programs under a folder need that a new Windows does not have? Reads the import tables of
// every .exe, .dll and .node (nothing is run, so it works on any system). A DLL is there when it is beside the file, in
// Windows' own list below, or an API set (api-ms-win-*, ext-ms-*). The Visual C++ runtime is the one that is forgotten:
// most PCs got it from another program, a new one has not (2 Jan 2027: voice did not start on a new Windows 11).
//   node scripts/win-missing-dlls.mjs <folder…>     exit 1 when something is missing
import fs from 'node:fs';
import path from 'node:path';

const VC = /^(vcruntime|msvcp|msvcr|concrt|vcomp|vccorlib|mfc)\d+/i;
const API_SET = /^(api|ext)-ms-/i;
/** In System32 of every Windows 10 1809 and later. */
const WINDOWS = new Set(`advapi32 avrt bcrypt bcryptprimitives cfgmgr32 combase comctl32 comdlg32 credui crypt32 cryptbase cryptnet cryptsp d2d1 d3d11 d3d12 d3d9 d3dcompiler_47 dbghelp dcomp dhcpcsvc directml dnsapi dsound dwmapi dwrite dxcore dxgi dxva2 fwpuclnt gdi32 gdi32full gdiplus hid imagehlp imm32 iphlpapi kernel32 kernelbase mf mfplat mfreadwrite mpr mscoree msi msimg32 msvcrt ncrypt netapi32 normaliz ntdll ole32 oleacc oleaut32 opengl32 pdh powrprof propsys psapi rpcrt4 rstrtmgr secur32 setupapi shcore shell32 shlwapi sspicli ucrtbase uiautomationcore urlmon user32 userenv usp10 uxtheme version winhttp wininet winmm winspool.drv wintrust wlanapi wldap32 ws2_32 wtsapi32 xinput1_4 xmllite`.split(' '));
const key = (dll) => dll.toLowerCase().replace(/\.dll$/, '');

/** The DLLs a PE file imports: { now: at load, later: delay-loaded }; null when it is not one. */
export function imports(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const read = (at, n) => {
      const b = Buffer.alloc(n);
      return b.subarray(0, fs.readSync(fd, b, 0, n, at));
    };
    const dos = read(0, 64);
    if (dos.length < 64 || dos.toString('latin1', 0, 2) !== 'MZ') return null;
    const pe = dos.readUInt32LE(60);
    const head = read(pe, 24 + 240);
    if (head.length < 200 || head.toString('latin1', 0, 4) !== 'PE\0\0') return null;
    const count = head.readUInt16LE(6);
    const optional = head.readUInt16LE(20);
    const plus = head.readUInt16LE(24) === 0x20b;
    const dirs = 24 + (plus ? 112 : 96);
    const sections = read(pe + 24 + optional, 40 * count);
    const offset = (rva) => {
      for (let i = 0; i < count; i++) {
        const s = sections.subarray(i * 40, i * 40 + 40);
        const va = s.readUInt32LE(12);
        if (rva >= va && rva < va + Math.max(s.readUInt32LE(8), s.readUInt32LE(16))) return rva - va + s.readUInt32LE(20);
      }
      return -1;
    };
    const name = (rva) => {
      const at = offset(rva);
      return at < 0 ? '' : read(at, 260).toString('latin1').split('\0')[0];
    };
    const table = (dir, size, nameAt) => {
      const rva = head.readUInt32LE(dirs + dir * 8);
      const at = rva ? offset(rva) : -1;
      const out = [];
      for (let i = 0; at >= 0 && i < 1000; i++) {
        const d = read(at + i * size, size);
        const n = d.length === size ? d.readUInt32LE(nameAt) : 0;
        if (!n) break;
        out.push(name(n));
      }
      return out.filter(Boolean);
    };
    return { now: table(1, 20, 12), later: table(13, 32, 4) };
  } finally {
    fs.closeSync(fd);
  }
}

/** The files under `root` with a DLL that is not there: [{ file, missing, later }] (later: only a delay-loaded one). */
export function missingDlls(root) {
  const out = [];
  const walk = (dir) => {
    const list = fs.readdirSync(dir, { withFileTypes: true });
    const beside = new Set(list.map((e) => e.name.toLowerCase()));
    const there = (dll) => API_SET.test(dll) || beside.has(dll.toLowerCase()) || (!VC.test(dll) && WINDOWS.has(key(dll)));
    for (const e of list) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.isFile() && /\.(exe|dll|node|pyd)$/i.test(e.name)) {
        const i = imports(f);
        const missing = i?.now.filter((d) => !there(d)) ?? [];
        const later = i?.later.filter((d) => !there(d)) ?? [];
        if (missing.length || later.length) out.push({ file: path.relative(root, f), missing, later });
      }
    }
  };
  walk(root);
  return out;
}

if (process.argv[1] && import.meta.filename === fs.realpathSync(process.argv[1])) {
  const roots = process.argv.slice(2);
  if (!roots.length) throw new Error('which folder?');
  let bad = 0;
  for (const root of roots) {
    const list = missingDlls(root);
    bad += list.filter((x) => x.missing.length).length;
    console.log(`${root}: ${list.length ? '' : 'nothing is missing'}`);
    for (const x of list) console.log(`  ${x.file}: ${x.missing.join(', ')}${x.later.length ? ` (only when used: ${x.later.join(', ')})` : ''}`);
  }
  process.exit(bad ? 1 : 0);
}
