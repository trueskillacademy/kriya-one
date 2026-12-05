#!/usr/bin/env node
// Honest download numbers: our own registry traffic during a release, from the ledgers the release scripts write
// (scripts/release-live.sh: <out>/pulls.tsv), so the release report can say how many of the package page's
// downloads were ours. One line per registry operation:
//   <ISO time>\t<manifest|pull>\t<image ref>\t<step>
// `manifest`: a manifest GET without the layers (docker manifest inspect, buildx imagetools inspect, the installer's
// or kriya-one update's version check). `pull`: docker pull, or an install/update that pulled. ghcr.io's download
// count goes up with manifest GETs of a tag, so both count; the report lists them apart.
//   node scripts/release-pulls.mjs LEDGER... [--public ghcr.io/owner ...]
//   (default --public: release-identity.json's image and mirrors)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function parseLedger(text) {
  const out = [];
  for (const l of String(text).split(/\r?\n/)) {
    if (!l || l.startsWith('#')) continue;
    const [when, kind, ref, step = ''] = l.split('\t');
    if (!when || !['manifest', 'pull'].includes(kind) || !ref) continue;
    out.push({ when, kind, ref, step });
  }
  return out;
}

/** The package of an image ref: registry/owner/name, without the tag or digest. */
const pkgOf = (ref) => ref.replace(/@sha256:[0-9a-f]+$/, '').replace(/:[^/:]+$/, '');

export function summarize(entries, publicOwners = []) {
  const byPackage = {};
  for (const e of entries) {
    const p = pkgOf(e.ref);
    byPackage[p] ??= { manifest: 0, pull: 0 };
    byPackage[p][e.kind]++;
  }
  const isPublic = (p) => publicOwners.some((o) => p === `${o}/kriya-one` || p === `${o}/kriya-caddy`);
  const publicTotal = entries.filter((e) => isPublic(pkgOf(e.ref))).length;
  const lines = [`Our own registry operations during this release: ${entries.length} (${publicTotal} on the public packages).`];
  for (const [p, c] of Object.entries(byPackage).sort()) {
    lines.push(`  ${p}: ${c.manifest + c.pull} (${c.manifest} manifest GETs, ${c.pull} pulls)${isPublic(p) ? '' : ' [not public: not in the download count]'}`);
  }
  lines.push('To get the real downloads: subtract these from the package page\'s count (per package, per version) as read right after the live checks (docs/RELEASING.md "Honest download numbers").');
  return { total: entries.length, publicTotal, byPackage, text: lines.join('\n') };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const pub = [];
  const files = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--public') pub.push(args[++i]);
    else files.push(args[i]);
  }
  if (!files.length) {
    console.error('usage: node scripts/release-pulls.mjs LEDGER... [--public ghcr.io/owner ...]');
    process.exit(2);
  }
  if (!pub.length) {
    const id = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'release-identity.json'), 'utf8'));
    pub.push(id.image, ...(id.mirrors ?? []));
  }
  const entries = files.flatMap((f) => parseLedger(fs.readFileSync(f, 'utf8')));
  console.log(summarize(entries, pub).text);
}
