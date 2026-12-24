#!/usr/bin/env node
// NAT-BROWSER1 (0.5.3) · for the install and upgrade scripts (deploy/one/kriya-native.sh install / restart,
// kriya-native.ps1 install / restart): use the browser this computer has, else install Kriya's own Chromium
// (lib/browserinstall.mjs) with a progress line. It never fails the install: the outcome is written for Setup
// (<agent>/tool-data/web-browser/browser-install.json), which offers Retry.
//   node tools/web-browser/bin/ensure-browser.mjs --home ~/Kriya/assistant/agent [--force] [--check] [--strict]
// --home DIR   the instance's agent folder (UPA_HOME): its state goes to DIR/tool-data/web-browser (or --state DIR)
// --check      only say which browser would be used (exit 1 when none); installs nothing
// --force      try again now even if an install failed minutes ago
// --strict     exit 1 when there is no browser at the end (default: 0, the install goes on)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserLabel, findBrowser, kriyaBrowserDir, profileBrowser } from '../lib/browserfind.mjs';
import { ensureBrowserInstalled, installCommand, runInstaller, verifyBrowser } from '../lib/browserinstall.mjs';

const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const has = (n) => argv.includes(n);
process.env.KRIYA_RUNTIME ||= 'native'; // run by the native install scripts: system browsers count
const home = arg('--home') || process.env.UPA_HOME || '';
const stateDir = arg('--state') || process.env.WEB_BROWSER_STATE || (home ? path.join(home, 'tool-data', 'web-browser') : '');
// Plain ASCII: a Windows console (kriya-native.ps1) shows typographic quotes, dashes and the ellipsis garbled.
const ascii = (s) => String(s).replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/[^\x09\x0a\x0d\x20-\x7e]/g, '?');
const say = (s) => console.log(ascii(`Browser: ${s}`));
// the one the tool will run (an existing profile stays on its browser), so the label Setup shows matches
const find = () => (stateDir ? profileBrowser(stateDir) : findBrowser());

const have = find();
if (have || has('--check')) {
  if (have) say(`${browserLabel(have)} — ${have.path}`);
  else say(`none found (Kriya would install its own Chromium into ${kriyaBrowserDir()})`);
  if (have && stateDir) await ensureBrowserInstalled({ stateDir, find, install: async () => {} }); // records it for Setup
  process.exit(have || !has('--check') ? 0 : 1);
}
if (!stateDir) {
  console.error('ensure-browser: pass --home (the instance\'s agent folder) or --state');
  process.exit(2);
}

say(`none found on this computer (no Chrome, Chromium, Edge or Brave): installing Kriya’s own Chromium (about 300 MB, once) into ${kriyaBrowserDir()}…`);
const nodeModules = process.env.UPA_NODE_MODULES || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'node_modules');
const cmd = installCommand({ nodeModules });
// The download's own progress bar prints a line per few percent: keep the ones at each 10 %, and every other line.
let lastPct = -10;
const log = (l) => {
  const pct = l.match(/(\d+)%/)?.[1];
  if (pct !== undefined) {
    if (Number(pct) < lastPct + 10 && Number(pct) !== 100) return;
    lastPct = Number(pct) === 100 ? -10 : Number(pct);
  }
  console.log(ascii(`  ${l}`));
};
const r = await ensureBrowserInstalled({ stateDir, find, install: ({ log: l }) => runInstaller({ ...cmd, log: l }), verify: (exe) => verifyBrowser(exe), force: has('--force'), log });
if (r.state === 'ready') say(`ready — ${browserLabel(r.browser)} — ${r.browser.path}`);
else say(`not installed — ${r.why}${r.detail ? ` (${r.detail})` : ''}${r.fixCmd ? ` — run this, then retry: ${r.fixCmd}` : ''} — Retry in Kriya's Setup, or run this again (it does not stop the install)`);
process.exit(r.state === 'ready' || !has('--strict') ? 0 : 1);
