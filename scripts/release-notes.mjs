#!/usr/bin/env node
// Release notes from one source: docs/WHATS-NEW.md (the plain-words "what you can now do" per version), checked
// against CHANGELOG.md (the full record). Nothing here pushes or publishes; it prints or rewrites local files.
//
//   node scripts/release-notes.mjs --check                 every CHANGELOG version (0.4.8 on) has its WHATS-NEW
//                                                          section with the same date, the summary fits, the groups
//                                                          are known, no internal ids or hostnames, and the README's
//                                                          "What's new" section is the newest version's
//   node scripts/release-notes.mjs --readme [--write]      the README's "What's new" section (between the
//                                                          <!-- whats-new --> markers); --write puts it in README.md
//   node scripts/release-notes.mjs --github [X.Y.Z] [--existing FILE]
//                                                          the GitHub Release notes: the summary, the highlights,
//                                                          Known advisories (preserved/included when present or open),
//                                                          the links, then the CHANGELOG section
//   node scripts/release-notes.mjs --check-github FILE [X.Y.Z] [--existing FILE]
//                                                          fail non-zero if FILE dropped the Known advisories section
//   node scripts/release-notes.mjs --summary [X.Y.Z]       the short description (≤ 512 characters) for the image
//   node scripts/release-notes.mjs --annotations [X.Y.Z]   the OCI index annotations and the image labels, and the
//                                                          imagetools command of docs/RELEASING.md step 8 (printed)
//   node scripts/release-notes.mjs --labels [X.Y.Z]        the per-release image labels, one KEY=VALUE per line (the
//                                                          build scripts pass each as --label)
//   node scripts/release-notes.mjs --json                  every version, as JSON
// Release notes say only what shipped: a "## Coming next" (roadmap) section is refused by --check.
// X.Y.Z defaults to VERSION.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OPEN_ADVISORIES } from './licenses-in-image.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(root, f), 'utf8');
export const GROUPS = ['Voice', 'Workers & engines', 'Browser & devices', 'Security', 'Install'];
export const FIRST_PUBLIC = '0.4.8'; // the first version with a GitHub Release (and an image on ghcr.io/trueskillacademy)
export const SUMMARY_MAX = 300; // the "> " line in WHATS-NEW.md
export const OCI_DESCRIPTION_MAX = 512; // what the ghcr package page shows of org.opencontainers.image.description
const WEBSITE = JSON.parse(read('release-identity.json')).website; // https://getkriya.in
const RELEASES_PAGE = `${WEBSITE}/releases/`;
// Words that must never reach a public summary: issue ids such as KB5, VSC2, R20, N15 (one to three capitals and a
// number), and the names of the maintainers' own machines.
const INTERNAL = [/\b[A-Z]{1,3}\d{1,3}[a-z]?\b(?![.,]\d)/, /\b(spark|spark-master|build-box|launchpad|tailnet|ts\.net)\b/i];
const ALLOWED_TOKENS = new Set(['F5', 'F8', 'F11', 'F12', 'ARM64', 'WSL2', 'M1', 'M2', 'M3', 'M4']);

const cmp = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

/** CHANGELOG.md: [{version, date, lead, body}] newest first ("Unreleased" left out). */
export function parseChangelog(text) {
  const out = [];
  const re = /^## (\d+\.\d+\.\d+) \((\d{4}-\d{2}-\d{2})\)\n([\s\S]*?)(?=^## |(?![\s\S]))/gm;
  for (const m of text.matchAll(re)) {
    const body = m[3].trim();
    const lead = body.split(/\n\s*\n/)[0].replace(/\s*\n\s*/g, ' ').trim();
    out.push({ version: m[1], date: m[2], lead: lead.startsWith('###') ? '' : lead, body });
  }
  return out;
}

/** WHATS-NEW.md: {coming, versions: [{version, date, summary, groups: [{name, items}]}]}. `coming` is set only when
 *  the file has a "## Coming next" section, which --check refuses (release notes say only what shipped). */
export function parseWhatsNew(text) {
  const sections = text.split(/^## /m).slice(1);
  const res = { coming: null, versions: [] };
  for (const s of sections) {
    const [head, ...rest] = s.split('\n');
    const body = rest.join('\n');
    const note = (body.match(/^> (.+)$/m) || [])[1]?.trim() ?? '';
    const bullets = (chunk) => chunk.split(/^- /m).slice(1).map((b) => b.replace(/\s*\n\s*/g, ' ').trim());
    if (head.trim() === 'Coming next') {
      res.coming = { note, items: bullets(body) }; // refused by check()
      continue;
    }
    const m = head.match(/^(\d+\.\d+\.\d+) \((\d{4}-\d{2}-\d{2})\)\s*$/);
    if (!m) throw new Error(`WHATS-NEW.md: "## ${head}" is not "X.Y.Z (YYYY-MM-DD)"`);
    const groups = body.split(/^### /m).slice(1).map((g) => {
      const [name, ...lines] = g.split('\n');
      return { name: name.trim(), items: bullets(lines.join('\n')) };
    });
    res.versions.push({ version: m[1], date: m[2], summary: note, groups });
  }
  res.versions.sort((a, b) => cmp(b.version, a.version));
  return res;
}

const plain = (md) => md.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

/** At most `max` characters, cut at the last word (and a clause mark when there is one), with "…". */
function fit(text, max) {
  if (text.length <= max) return text;
  let cut = text.slice(0, max - 1);
  const clause = Math.max(cut.lastIndexOf('; '), cut.lastIndexOf(', '));
  cut = clause > max * 0.6 ? cut.slice(0, clause) : cut.slice(0, cut.lastIndexOf(' '));
  return cut.replace(/[\s,;:]+$/, '') + '…';
}

/** The image's short description: "Kriya One X.Y.Z: <summary> Release notes: getkriya.in/releases". */
export function summary(v, notes, changelog) {
  const w = notes.versions.find((x) => x.version === v);
  const c = changelog.find((x) => x.version === v);
  if (!w && !c) throw new Error(`no ${v} in WHATS-NEW.md or CHANGELOG.md`);
  const head = `Kriya One ${v}: `;
  const tail = ` What's new: ${RELEASES_PAGE}`;
  const text = plain(w?.summary || c.lead).replace(/\.$/, '') + '.';
  return head + fit(text, OCI_DESCRIPTION_MAX - head.length - tail.length) + tail;
}

/** The README's five to seven bullets: every **bold** one (the version's headline features), then the first bullet of
 *  each group not picked yet, at most `max`, in the order WHATS-NEW.md has them. */
export function highlights(w, max = 7) {
  const all = w.groups.flatMap((g, gi) => g.items.map((b, bi) => ({ b, gi, bi })));
  const pick = new Set(all.filter((x) => x.b.includes('**')).slice(0, max));
  for (const x of all) if (pick.size < max && x.bi === 0) pick.add(x);
  return all.filter((x) => pick.has(x)).map((x) => x.b);
}

export function readmeSection(w) {
  const tag = `v${w.version}`;
  return [
    '<!-- whats-new: written by scripts/release-notes.mjs --readme --write from docs/WHATS-NEW.md -->',
    `## What's new in ${w.version}`,
    '',
    ...highlights(w).map((b) => `- ${b}`),
    '',
    `Every version: **[getkriya.in/releases](${RELEASES_PAGE})** <!-- website -->`,
    '',
    `On GitHub: [the ${w.version} release](https://github.com/${repo()}/releases/tag/${tag}) · [all releases](https://github.com/${repo()}/releases) · ` +
      `every detail in [CHANGELOG.md](CHANGELOG.md).`,
    '<!-- /whats-new -->',
  ].join('\n');
}

const repo = () => JSON.parse(read('release-identity.json')).repo.replace(/^github\.com\//, '');
const image = () => JSON.parse(read('release-identity.json')).image;

/** The visible top portion of GitHub Release notes (above the folded "<details>Full changelog</details>"). */
export function visibleGithubNotes(md) {
  const m = String(md ?? '').match(/<details\b/i);
  return m ? md.slice(0, m.index) : String(md ?? '');
}

export const hasKnownAdvisories = (text) => /\bknown (?:security )?advisories\b/i.test(String(text ?? ''));

/** Extract a "Known advisories" section or paragraph from the visible part of an existing github.md. */
export function extractKnownAdvisoriesSection(md) {
  if (!md) return '';
  const vis = visibleGithubNotes(md);
  const heading = vis.match(/^(#{2,4}\s+Known (?:security )?advisories[^\n]*\n[\s\S]*?)(?=^#{1,4}\s|^Install or update:|(?![\s\S]))/im);
  if (heading) return heading[1].trim();
  const para = vis.match(/^((?:\*\*)?Known (?:security )?advisories(?:\*\*)?[^\n]*(?:\n(?!\n|#{1,4}\s|Install or update:)[^\n]*)*)/im);
  if (para) return `### Known advisories\n\n${para[1].trim()}`;
  return '';
}

/** Extract Known advisories / "not fixed yet" bullets from a CHANGELOG.md version body. */
export function extractChangelogAdvisories(body) {
  if (!body) return '';
  const lines = body.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^- .*(?:\bknown (?:security )?advisories\b|\bnot fixed yet\b)/i.test(lines[i])) {
      const block = [lines[i]];
      while (i + 1 < lines.length && (/^  /.test(lines[i + 1]) || (lines[i + 1] === '' && /^  /.test(lines[i + 2] ?? '')))) {
        block.push(lines[++i]);
      }
      out.push(block.join('\n').trimEnd());
    }
  }
  return out.length ? `### Known advisories\n\n${out.join('\n')}` : '';
}

/** Format OPEN_ADVISORIES from scripts/licenses-in-image.mjs as a Known advisories section. */
export function formatOpenAdvisories(openAdvisories) {
  if (!openAdvisories?.length) return '';
  const items = openAdvisories.map((a) => {
    const where = Object.keys(a.copies ?? {}).join(', ');
    return `- **\`${a.pkg}\`**${where ? ` (${where})` : ''}: ${a.open}`;
  });
  return `### Known advisories\n\n${items.join('\n')}`;
}

/** Verify that generated GitHub Release notes did not drop a Known advisories section when one is expected. */
export function verifyGithubNotes(v, githubMd, opts = {}) {
  const reasons = [];
  if (opts.openAdvisories?.length) reasons.push('OPEN_ADVISORIES in scripts/licenses-in-image.mjs');
  const w = opts.notes?.versions?.find((x) => x.version === v);
  if (w && hasKnownAdvisories(w.groups.flatMap((g) => g.items).join('\n'))) reasons.push('docs/WHATS-NEW.md');
  const c = opts.changelog?.find((x) => x.version === v);
  if (c && extractChangelogAdvisories(c.body)) reasons.push('CHANGELOG.md');
  if (opts.existing && hasKnownAdvisories(visibleGithubNotes(opts.existing))) reasons.push('existing github.md');
  if (!reasons.length) return [];
  if (!hasKnownAdvisories(visibleGithubNotes(githubMd))) {
    return [`${v}: GitHub Release notes dropped the "Known advisories" section (expected from: ${reasons.join(', ')})`];
  }
  return [];
}

export function githubNotes(v, notes, changelog, opts = {}) {
  const w = notes.versions.find((x) => x.version === v);
  const c = changelog.find((x) => x.version === v);
  if (!w || !c) throw new Error(`${v}: needs a section in both WHATS-NEW.md and CHANGELOG.md`);
  const parts = [`**${w.summary}**`, ''];
  for (const g of w.groups) parts.push(`### ${g.name}`, '', ...g.items.map((b) => `- ${b}`), '');
  if (!hasKnownAdvisories(parts.join('\n'))) {
    const adv =
      extractKnownAdvisoriesSection(opts.existing) ||
      extractChangelogAdvisories(c.body) ||
      formatOpenAdvisories(opts.openAdvisories);
    if (adv) parts.push(adv, '');
  }
  parts.push(
    `Install or update: \`curl -fsSL ${WEBSITE}/install.sh | sh\` (Windows: \`irm ${WEBSITE}/install.ps1 | iex\`), or \`kriya-one update\`. ` +
      `Image: \`${image()}/kriya-one:${v}\`. Every version: ${RELEASES_PAGE}`,
    '',
    '<details><summary>Full changelog</summary>',
    '',
    c.body.replace(/^### /gm, '#### '),
    '',
    '</details>',
    '',
  );
  return parts.join('\n');
}

/** The OCI annotations for the multi-arch index (what the ghcr package page shows) and the same as image labels. */
export function annotations(v, notes, changelog, revision = 'REVISION') {
  return {
    'org.opencontainers.image.title': 'Kriya One',
    'org.opencontainers.image.description': summary(v, notes, changelog),
    'org.opencontainers.image.version': v,
    'org.opencontainers.image.revision': revision,
    'org.opencontainers.image.source': `https://${JSON.parse(read('release-identity.json')).repo}`,
    'org.opencontainers.image.url': WEBSITE,
    'org.opencontainers.image.documentation': RELEASES_PAGE,
    'org.opencontainers.image.licenses': 'Apache-2.0',
  };
}

/** The per-release image labels: the description, the website and the release notes. `one.kriya.notes` is the link
 *  Settings → System shows as "Release notes" when an update is available (server/oneversion.ts, web/one/cards/system.js). */
export function labels(v, notes, changelog) {
  const base = v.replace(/-.*$/, ''); // a release candidate (0.4.11-rc.1) carries its version's notes, when written
  const out = {};
  try {
    out['org.opencontainers.image.description'] = summary(base, notes, changelog).replace(`Kriya One ${base}:`, `Kriya One ${v}:`);
  } catch {
    console.error(`release-notes: no notes for ${base} in docs/WHATS-NEW.md or CHANGELOG.md yet: the image keeps the Dockerfile's description`);
  }
  out['org.opencontainers.image.url'] = WEBSITE;
  out['org.opencontainers.image.documentation'] = RELEASES_PAGE;
  out['one.kriya.notes'] = notes.versions.some((w) => w.version === base) ? `${RELEASES_PAGE}#v${base}` : RELEASES_PAGE;
  return out;
}

const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export function check(notes, changelog, readme, opts = {}) {
  const errs = [];
  const known = new Map(notes.versions.map((w) => [w.version, w]));
  for (const c of changelog) {
    if (cmp(c.version, FIRST_PUBLIC) < 0) continue;
    const w = known.get(c.version);
    if (!w) errs.push(`WHATS-NEW.md has no "## ${c.version} (${c.date})" (CHANGELOG.md has it)`);
    else if (w.date !== c.date) errs.push(`${c.version}: WHATS-NEW.md says ${w.date}, CHANGELOG.md ${c.date}`);
  }
  for (const w of notes.versions) {
    if (!w.summary) errs.push(`${w.version}: no "> " summary line`);
    if (w.summary.length > SUMMARY_MAX) errs.push(`${w.version}: the summary is ${w.summary.length} characters (at most ${SUMMARY_MAX})`);
    if (!w.groups.length) errs.push(`${w.version}: no "### Group" with bullets`);
    for (const g of w.groups) {
      if (!GROUPS.includes(g.name)) errs.push(`${w.version}: "### ${g.name}" is not one of ${GROUPS.join(', ')}`);
      if (!g.items.length) errs.push(`${w.version}: "### ${g.name}" has no bullets`);
    }
  }
  const texts = notes.versions.flatMap((w) => [w.summary, ...w.groups.flatMap((g) => g.items)]);
  for (const t of texts)
    for (const re of INTERNAL) {
      const m = plain(t).match(re);
      if (m && !ALLOWED_TOKENS.has(m[0])) errs.push(`internal-looking "${m[0]}" in: ${t.slice(0, 80)}`);
    }
  if (notes.coming) errs.push('WHATS-NEW.md has a "## Coming next" section: release notes say only what shipped (remove it)');
  const newest = notes.versions[0];
  const block = readme.match(/<!-- whats-new[^>]*-->[\s\S]*?<!-- \/whats-new -->/);
  if (!block) errs.push('README.md has no <!-- whats-new --> … <!-- /whats-new --> section');
  else if (block[0] !== readmeSection(newest)) errs.push(`README.md's "What's new" isn't ${newest.version}'s: node scripts/release-notes.mjs --readme --write`);
  if (newest.version !== changelog[0]?.version) errs.push(`the newest WHATS-NEW.md version is ${newest.version}, CHANGELOG.md's ${changelog[0]?.version}`);
  if (newest && changelog.some((c) => c.version === newest.version)) {
    const openAdvisories = opts.openAdvisories ?? [];
    const gh = opts.githubMd ?? githubNotes(newest.version, notes, changelog, { openAdvisories, existing: opts.existing });
    errs.push(...verifyGithubNotes(newest.version, gh, { notes, changelog, openAdvisories, existing: opts.existing }));
  }
  return errs;
}

function main(argv) {
  const notes = parseWhatsNew(read('docs/WHATS-NEW.md'));
  const changelog = parseChangelog(read('CHANGELOG.md'));
  const arg = (i) => (argv[i] && !argv[i].startsWith('--') ? argv[i] : read('VERSION').trim());
  const opt = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const mode = argv[0];
  if (mode === '--check') {
    const errs = check(notes, changelog, read('README.md'), { openAdvisories: OPEN_ADVISORIES });
    for (const e of errs) console.error(`release-notes: ${e}`);
    if (errs.length) process.exit(1);
    console.log(`release-notes: ${notes.versions.length} versions and README's "What's new in ${notes.versions[0].version}" agree with CHANGELOG.md`);
  } else if (mode === '--readme') {
    const section = readmeSection(notes.versions[0]);
    if (!argv.includes('--write')) return console.log(section);
    const readme = read('README.md');
    const re = /<!-- whats-new[^>]*-->[\s\S]*?<!-- \/whats-new -->/;
    if (!re.test(readme)) throw new Error('README.md has no <!-- whats-new --> … <!-- /whats-new --> section to replace');
    writeFileSync(join(root, 'README.md'), readme.replace(re, () => section));
    console.log(`release-notes: README.md's "What's new" is ${notes.versions[0].version}'s`);
  } else if (mode === '--github') {
    const v = arg(1);
    const existingPath = opt('--existing');
    const existing = existingPath && existsSync(existingPath) ? readFileSync(existingPath, 'utf8') : '';
    const openAdvisories = v === notes.versions[0]?.version ? OPEN_ADVISORIES : [];
    const out = githubNotes(v, notes, changelog, { openAdvisories, existing });
    const errs = verifyGithubNotes(v, out, { notes, changelog, openAdvisories, existing });
    for (const e of errs) console.error(`release-notes: ${e}`);
    if (errs.length) process.exit(1);
    process.stdout.write(out);
  } else if (mode === '--check-github') {
    const file = argv[1];
    if (!file || file.startsWith('--')) {
      console.error('usage: node scripts/release-notes.mjs --check-github <file> [X.Y.Z] [--existing <file>]');
      process.exit(2);
    }
    const v = arg(2);
    const existingPath = opt('--existing');
    const existing = existingPath && existsSync(existingPath) ? readFileSync(existingPath, 'utf8') : '';
    const openAdvisories = v === notes.versions[0]?.version ? OPEN_ADVISORIES : [];
    const errs = verifyGithubNotes(v, readFileSync(file, 'utf8'), { notes, changelog, openAdvisories, existing });
    for (const e of errs) console.error(`release-notes: ${e}`);
    if (errs.length) process.exit(1);
    console.log(`release-notes: ${file} for ${v} passed Known advisories check`);
  } else if (mode === '--labels') {
    // One --label argument per line (NUL-free), for the build scripts: mapfile -t L < <(node … --labels X.Y.Z)
    for (const [k, val] of Object.entries(labels(arg(1), notes, changelog))) console.log(`${k}=${val}`);
  } else if (mode === '--summary') {
    console.log(summary(arg(1), notes, changelog));
  } else if (mode === '--annotations') {
    const v = arg(1);
    const rev = process.env.KRIYA_REVISION || 'REVISION';
    const a = annotations(v, notes, changelog, rev);
    console.log(`# Kriya One ${v}: OCI annotations (org.opencontainers.image.description: ${a['org.opencontainers.image.description'].length} of ${OCI_DESCRIPTION_MAX} characters)`);
    for (const [k, val] of Object.entries(a)) console.log(`${k}=${val}`);
    const img = image();
    console.log('\n# docs/RELEASING.md step 8 (publish; not run here): the index, with its annotations');
    console.log(
      `docker buildx imagetools create \\\n` +
        Object.entries(a).map(([k, val]) => `  --annotation ${sh(`index:${k}=${val}`)} \\\n`).join('') +
        `  -t ${img}/kriya-one:${v} -t ${img}/kriya-one:latest \\\n  ${img}/kriya-one:${v}-arm64 ${img}/kriya-one:${v}-amd64`,
    );
    console.log('\n# the image labels (scripts/build-arch.sh and scripts/amd64-builder/build-amd64.sh add these at build time)');
    for (const [k, val] of Object.entries(labels(v, notes, changelog))) console.log(`--label ${sh(`${k}=${val}`)}`);
  } else if (mode === '--json') {
    console.log(JSON.stringify({ firstPublic: FIRST_PUBLIC, groups: GROUPS, versions: notes.versions.map((w) => ({ ...w, github: cmp(w.version, FIRST_PUBLIC) >= 0 ? `https://github.com/${repo()}/releases/tag/v${w.version}` : null })) }, null, 2));
  } else {
    console.error('usage: node scripts/release-notes.mjs --check | --check-github FILE [X.Y.Z] | --readme [--write] | --github [X.Y.Z] [--existing FILE] | --summary [X.Y.Z] | --labels [X.Y.Z] | --annotations [X.Y.Z] | --json');
    process.exit(2);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main(process.argv.slice(2));
