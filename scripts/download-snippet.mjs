#!/usr/bin/env node
// NAT-UPG3: the download links of a release, each with its SHA-256 next to it, for the website / the portal's download
// page (the HTML part of docs/install.md "Or download it"). It reads the release's SHA256SUMS, the same file the
// one-line installers (deploy/one/install-app.sh, install-app.ps1) check every download against, so the files offered
// here are exactly the files the one-liner installs.
//   node scripts/download-snippet.mjs SHA256SUMS [--base https://github.com/trueskillacademy/kriya-one/releases/download/v<version>]
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const ROWS = [
  [/^Kriya-One-(.+)-arm64-unsigned\.dmg$/, 'macOS · Apple silicon', 'mac'],
  [/^Kriya-One-(.+)-x64-unsigned\.dmg$/, 'Intel Mac (macOS 12+)', 'mac'], // NAT-MACX64: built on GitHub (build-native-mac.yml)
  [/^KriyaOne-Setup-(.+)-x64-unsigned\.exe$/, 'Windows 10/11 · 64-bit', 'win'],
  [/^install\.sh$/, 'Linux (and the server)', 'linux'],
];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** SHA256SUMS text → the rows of the download table: { label, os, file, sha256, version }. */
export function downloads(sums) {
  const files = new Map();
  for (const line of String(sums).split(/\r?\n/)) {
    const m = line.match(/^([0-9a-f]{64}) [ *](.+)$/);
    if (m) files.set(m[2].trim(), m[1]);
  }
  const out = [];
  for (const [re, label, os] of ROWS) {
    for (const [file, sha256] of files) {
      const m = file.match(re);
      if (m) out.push({ label, os, file, sha256, version: m[1] ?? null });
    }
  }
  return out;
}

export function snippet(sums, { base }) {
  const rows = downloads(sums);
  if (!rows.length) throw new Error('SHA256SUMS lists no Kriya One download');
  const b = String(base).replace(/\/+$/, '');
  if (!/^https:\/\//.test(b)) throw new Error('--base must be an https:// URL');
  return `<!-- Kriya One downloads (scripts/download-snippet.mjs from the release's SHA256SUMS). -->
<table class="kriya-downloads">
  <thead><tr><th></th><th>Download</th><th>SHA-256</th></tr></thead>
  <tbody>
${rows.map((r) => `    <tr data-os="${r.os}"><td>${esc(r.label)}</td><td><a href="${esc(`${b}/${encodeURIComponent(r.file)}`)}" download>${esc(r.file)}</a></td><td><code>${r.sha256}</code></td></tr>`).join('\n')}
  </tbody>
</table>
<p class="kriya-downloads-sums">All checksums: <a href="${esc(`${b}/SHA256SUMS`)}">SHA256SUMS</a>. The one-line install checks the same file.</p>
`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [file, ...rest] = process.argv.slice(2);
  const i = rest.indexOf('--base');
  if (!file) {
    console.error('usage: node scripts/download-snippet.mjs SHA256SUMS [--base https://…/releases/download/v<version>]');
    process.exit(2);
  }
  const sums = fs.readFileSync(file, 'utf8');
  const v = downloads(sums).find((r) => r.version)?.version;
  const base = i >= 0 ? rest[i + 1] : `https://github.com/trueskillacademy/kriya-one/releases/download/v${v}`;
  process.stdout.write(snippet(sums, { base }));
}
