#!/usr/bin/env node
// NAT-SEC2 · Electron fuses, read and flipped offline (no download, no dependency): the same wire format
// @electron/fuses writes (github.com/electron/fuses, src/index.ts), so the packagers can set them on the pinned
// Electron they already verified, and release-no-test-hooks.mjs can read them back from every artefact.
//
// The wire, once per Electron binary slice: SENTINEL, then 1 byte wire version (1), 1 byte fuse count, then one byte
// per fuse in FUSES order: '0' off, '1' on, 'r' removed. macOS keeps it in
// Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework, Windows in the .exe, Linux in the
// `electron` executable. Electron 45.7.0 ships 9 fuses: 101100011.
//
// Flavours (REPORT nat-sim-vs-real-gaps §6.1, C8):
//   release  RunAsNode, EnableNodeOptionsEnvironmentVariable, EnableNodeCliInspectArguments OFF: ELECTRON_RUN_AS_NODE,
//            NODE_OPTIONS and --inspect / --inspect-brk do nothing to Kriya One. (--remote-debugging-port has no fuse:
//            desktop/flavor.mjs refuses it in the main process before any window exists.)
//            The backend launch never needs them: it runs the bundled Node (or the launcher / kriya-native.sh/.ps1),
//            never Electron-as-Node.
//   lab      the same, except EnableNodeCliInspectArguments stays ON (the main-process inspector), and flavor.mjs lets
//            Kriya One Lab open CDP on 127.0.0.1. RunAsNode and NODE_OPTIONS are off in both, so the backend launch
//            is the same in both flavours.
// The others (cookie encryption, asar integrity, only-asar, V8 snapshot, file:// privileges, wasm trap handlers) are
// left as Electron ships them: the shell has no asar, and turning cookie encryption on makes macOS ask for a Keychain
// item at first start.
//
//   node scripts/electron-fuses.mjs read  <artefact or binary>...           prints the fuses of each Electron binary
//   node scripts/electron-fuses.mjs write --flavor release|lab <artefact>    sets them (every Electron binary found)
//   node scripts/electron-fuses.mjs check --flavor release|lab <artefact>    exit 1 unless they are in that state
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');
/** FuseV1Options, in wire order. */
export const FUSES = [
  'RunAsNode',
  'EnableCookieEncryption',
  'EnableNodeOptionsEnvironmentVariable',
  'EnableNodeCliInspectArguments',
  'EnableEmbeddedAsarIntegrityValidation',
  'OnlyLoadAppFromAsar',
  'LoadBrowserProcessSpecificV8Snapshot',
  'GrantFileProtocolExtraPrivileges',
  'WasmTrapHandlers',
];
const ON = 0x31;
const OFF = 0x30;
const REMOVED = 0x72;

/** The fuses each flavour must have (1 on, 0 off). Fuses not named here are left as Electron ships them. */
export const FLAVOR_FUSES = {
  release: { RunAsNode: 0, EnableNodeOptionsEnvironmentVariable: 0, EnableNodeCliInspectArguments: 0 },
  lab: { RunAsNode: 0, EnableNodeOptionsEnvironmentVariable: 0, EnableNodeCliInspectArguments: 1 },
};

/** Every fuse wire in a binary: [{ offset, version, fuses: { name: 0 | 1 | 'removed' | 'unknown' } }]. */
export function readWires(buf) {
  const wires = [];
  for (let i = buf.indexOf(SENTINEL); i !== -1; i = buf.indexOf(SENTINEL, i + 1)) {
    const at = i + SENTINEL.length;
    const version = buf[at];
    const count = buf[at + 1];
    const fuses = {};
    for (let k = 0; k < count; k++) {
      const b = buf[at + 2 + k];
      fuses[FUSES[k] ?? `Fuse${k}`] = b === ON ? 1 : b === OFF ? 0 : b === REMOVED ? 'removed' : 'unknown';
    }
    wires.push({ offset: at, version, fuses });
  }
  return wires;
}

/** Sets `want` ({ name: 0|1 }) in every wire of `buf` (in place); returns the number of wires changed. */
export function writeWires(buf, want) {
  const wires = readWires(buf);
  if (!wires.length) throw new Error('no Electron fuse wire (sentinel) in this binary');
  for (const w of wires) {
    if (w.version !== 1) throw new Error(`unknown fuse wire version ${w.version} at ${w.offset}`);
    for (const [name, v] of Object.entries(want)) {
      const k = FUSES.indexOf(name);
      if (k < 0) throw new Error(`unknown fuse ${name}`);
      if (k >= buf[w.offset + 1]) throw new Error(`this Electron has no ${name} fuse`);
      if (buf[w.offset + 2 + k] === REMOVED) throw new Error(`fuse ${name} was removed from this Electron`);
      buf[w.offset + 2 + k] = v ? ON : OFF;
    }
  }
  return wires.length;
}

/** Where an Electron build keeps its fuses, under an artefact folder (an .app, a Windows stage/install, a Linux dir). */
const FUSE_FILE_NAMES = new Set(['Electron Framework', 'electron', 'electron.exe', 'KriyaOne.exe', 'KriyaOneLab.exe', 'kriya-one', 'kriya-one-lab']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'web', 'server', 'tools', 'templates', 'brands']);

/** The real paths of the Electron binaries under `root` (or `root` itself when it is a file), each listed once. */
export function electronBinaries(root) {
  const st = fs.statSync(root);
  if (st.isFile()) return [fs.realpathSync(root)];
  const out = new Set();
  const walk = (dir, depth) => {
    if (depth > 9) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) {
        if (!SKIP_DIRS.has(e.name)) walk(p, depth + 1);
      } else if (FUSE_FILE_NAMES.has(e.name)) {
        try {
          const real = fs.realpathSync(p);
          if (fs.statSync(real).isFile() && readWires(fs.readFileSync(real)).length) out.add(real);
        } catch {
          /* a dangling link */
        }
      }
    }
  };
  walk(root, 0);
  return [...out].sort();
}

/** Problems with `fuses` for `flavor` ([] = right). */
export function fuseProblems(fuses, flavor) {
  const want = FLAVOR_FUSES[flavor];
  if (!want) throw new Error(`unknown flavor ${flavor}`);
  return Object.entries(want)
    .filter(([name, v]) => fuses[name] !== v)
    .map(([name, v]) => `${name} is ${fuses[name] === 1 ? 'ON' : fuses[name] === 0 ? 'OFF' : fuses[name] ?? 'missing'} (${flavor} needs ${v ? 'ON' : 'OFF'})`);
}

/** Sets the flavour's fuses on every Electron binary under `root`; returns [{ file, wires }]. */
export function applyFlavor(root, flavor) {
  const want = FLAVOR_FUSES[flavor];
  if (!want) throw new Error(`unknown flavor ${flavor}`);
  const files = electronBinaries(root);
  return files.map((file) => {
    const buf = fs.readFileSync(file);
    const wires = writeWires(buf, want);
    const mode = fs.statSync(file).mode;
    fs.writeFileSync(file, buf);
    fs.chmodSync(file, mode);
    return { file, wires };
  });
}

/** [{ file, wires: [...], problems: [...] }] for every Electron binary under `root`. */
export function inspect(root, flavor) {
  return electronBinaries(root).map((file) => {
    const wires = readWires(fs.readFileSync(file));
    return { file, wires, problems: flavor ? wires.flatMap((w) => fuseProblems(w.fuses, flavor)) : [] };
  });
}

const fmt = (fuses) => Object.entries(fuses).map(([k, v]) => `${k}=${v === 1 ? 'on' : v === 0 ? 'off' : v}`).join(' ');

function main(argv) {
  const [cmd, ...rest] = argv;
  let flavor = '';
  const targets = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--flavor') flavor = rest[++i] || '';
    else if (rest[i].startsWith('--flavor=')) flavor = rest[i].slice(9);
    else targets.push(rest[i]);
  }
  if (!['read', 'write', 'check'].includes(cmd) || !targets.length || (cmd !== 'read' && !FLAVOR_FUSES[flavor])) {
    console.error('usage: node scripts/electron-fuses.mjs read <path>... | write --flavor release|lab <path> | check --flavor release|lab <path>...');
    return 2;
  }
  let bad = 0;
  for (const t of targets) {
    if (cmd === 'write') {
      const done = applyFlavor(t, flavor);
      if (!done.length) {
        console.error(`electron-fuses: no Electron binary under ${t}`);
        return 1;
      }
      for (const d of done) console.log(`set ${flavor} fuses on ${d.file} (${d.wires} wire${d.wires === 1 ? '' : 's'})`);
    }
    const found = inspect(t, flavor || undefined);
    if (!found.length && cmd !== 'write') {
      console.error(`electron-fuses: no Electron binary under ${t}`);
      bad++;
    }
    for (const f of found) {
      for (const w of f.wires) console.log(`${f.file}: ${fmt(w.fuses)}`);
      for (const p of f.problems) console.error(`  FAIL ${p}`);
      if (f.problems.length) bad++;
    }
  }
  return bad ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
