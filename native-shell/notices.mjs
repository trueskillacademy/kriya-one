#!/usr/bin/env node
// The notices that belong beside a published shell: every crate in it, its licence, and the licence texts themselves.
//   cargo install cargo-license, then: node native-shell/notices.mjs <target, for example aarch64-apple-darwin> <file to write>
// Stops if a crate has no licence or only a GPL one; names the crates that bring no licence file of their own.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [target, to] = process.argv.slice(2);
if (!target || !to) throw new Error('which target, and which file?');
const own = 'kriya-app-shell';
const l = JSON.parse(execFileSync('cargo', ['license', '--json', '--avoid-build-deps', '--avoid-dev-deps', '--filter-platform', target], { cwd: import.meta.dirname, encoding: 'utf8', maxBuffer: 1e8 })).filter((x) => x.name !== own);
const bad = l.filter((x) => !x.license || x.license.split(/ OR /).every((p) => /GPL/.test(p)));
if (bad.length) throw new Error(`not usable: ${bad.map((x) => `${x.name} ${x.license}`).join(', ')}`);

const src = path.join(process.env.CARGO_HOME || path.join(os.homedir(), '.cargo'), 'registry', 'src');
const roots = fs.readdirSync(src).map((d) => path.join(src, d));
const texts = new Map(); // text → crates
const none = [];
for (const c of l) {
  const dir = roots.map((r) => path.join(r, `${c.name}-${c.version}`)).find((d) => fs.existsSync(d));
  const files = dir ? fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice|copyright|unlicense)/i.test(f) && fs.statSync(path.join(dir, f)).isFile()) : [];
  if (!files.length) none.push(c);
  for (const f of files) {
    const t = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r/g, '').trim();
    const k = crypto.createHash('sha256').update(t.replace(/\s+/g, ' ')).digest('hex');
    if (!texts.has(k)) texts.set(k, { t, by: [] });
    texts.get(k).by.push(`${c.name} ${c.version}`);
  }
}
const line = '-'.repeat(78);
fs.writeFileSync(to, `The ready-made program for native apps (kriya-app-shell, Apache-2.0) contains these Rust crates, unchanged (${target}).
The source of each, also of those under MPL-2.0, is at https://crates.io/crates/<name>/<version>.

${l.map((c) => `${c.name} ${c.version}: ${c.license}${none.includes(c) && c.authors ? ` (no licence file in the crate; by ${c.authors.replace(/ ?<[^>]*>/g, '').split('|').join(', ')})` : ''}`).join('\n')}

${[...texts.values()].map((x) => `${line}\n${x.by.join(', ')}\n${line}\n${x.t}\n`).join('\n')}`);
const n = {};
for (const c of l) n[c.license] = (n[c.license] ?? 0) + 1;
console.log(`${l.length} crates, ${texts.size} texts, ${none.length} crates without a licence file of their own`);
for (const [k, v] of Object.entries(n).sort((a, b) => b[1] - a[1])) console.log(`${String(v).padStart(4)}  ${k}`);
if (none.length) console.log('without a file:', none.map((c) => `${c.name} (${c.license})`).join(', '));
