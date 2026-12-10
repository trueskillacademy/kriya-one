#!/usr/bin/env node
// Where Kriya One is published, in ONE place: release-identity.json at the repository root.
//   image   the registry and owner of the images: <image>/kriya-one (and <image>/kriya-caddy, reach.sh's HTTPS proxy)
//   repo    the source repository: the image's org.opencontainers.image.source label and the cosign identity the
//           installers check with KRIYA_ONE_VERIFY=1 (<repo>/.github/workflows/release.yml)
//   portal  the download base of the installers, the npx launchers and the update check (KRIYA_ONE_DOWNLOAD /
//           KRIYA_PORTAL_URL still override it at run time)
//   website the public website the README (and other docs) link to: every line marked <!-- website -->
//   mirrors other image owners the release also pushes to (kept updated for installs that saved them); a line that
//           says "mirror" keeps its image names as they are
//   github  Kriya's GitHub App for Settings → Accounts → Sign in to GitHub (GH1, server/githubaccount.ts): its slug
//           (github.com/apps/<app>) and its Client ID (public: the device flow needs no secret). "PLACEHOLDER…" until
//           TrueSkill Academy registers the app: the card then says sign-in isn't set up in this version.
// Switching (docs/RELEASING.md): change the value, run `node scripts/release-identity.mjs --write`, commit.
// `--check` (run by `npm run lint`, so ci:local) fails when a file says something else.
//
// It rewrites every tracked text file (except the CHANGELOG, which is history, and this script's own docs) at:
//   ghcr.io/<owner>/kriya-one|kriya-caddy       (also the escaped form ghcr\.io\/<owner>\/kriya-one in test regexes)
//   github.com/<owner>/kriya-one                (also github\.com/<owner>/kriya-one in the cosign regexes)
//   https://<an earlier portal> (PORTALS below)                       → the configured portal
//   on a line marked <!-- website -->: its https URL and [host] link text → the configured website
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const id = JSON.parse(fs.readFileSync(path.join(ROOT, 'release-identity.json'), 'utf8'));
const mode = process.argv.includes('--write') ? 'write' : 'check';

const imageM = /^([a-z0-9.-]+)\/([A-Za-z0-9_.-]+)$/.exec(id.image);
const repoM = /^github\.com\/([A-Za-z0-9_.-]+)\/kriya-one$/.exec(id.repo);
if (!imageM) throw new Error(`release-identity.json: image "${id.image}" is not REGISTRY/OWNER (e.g. ghcr.io/trueskillacademy)`);
if (!repoM) throw new Error(`release-identity.json: repo "${id.repo}" is not github.com/OWNER/kriya-one`);
if (!/^https:\/\/[A-Za-z0-9.-]+$/.test(id.website ?? '')) throw new Error(`release-identity.json: website "${id.website}" is not https://HOST`);
if (id.github && (!/^[a-z0-9][a-z0-9-]{0,33}$/.test(id.github.app ?? '') || !/^(PLACEHOLDER[A-Za-z0-9-]*|Iv[0-9A-Za-z.]{6,40}|Ov[0-9A-Za-z]{6,40})$/.test(id.github.clientId ?? ''))) throw new Error(`release-identity.json: github is not { app: "<slug>", clientId: "Iv…" (a GitHub App's) or "PLACEHOLDER" }`);
if (!/^https:\/\/[A-Za-z0-9.-]+$/.test(id.portal)) throw new Error(`release-identity.json: portal "${id.portal}" is not https://HOST`);
const [, registry, owner] = imageM;
const repoOwner = repoM[1];
const esc = (s) => s.replace(/[.]/g, '\\.');
// Every portal so far (add the old one here when the portal moves, so --write finds it).
const PORTALS = ['https://kriya-ai.web.app'].filter((u) => u !== id.portal);

const SKIP = new Set(['CHANGELOG.md', 'docs/RELEASING.md', 'scripts/release-identity.mjs', 'release-identity.json']);
const files = execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter((f) => f && !SKIP.has(f));

const rules = [
  // images
  [/\bghcr\.io\/[A-Za-z0-9_.-]+\/kriya-(one|caddy)\b/g, (_m, n) => `${registry}/${owner}/kriya-${n}`],
  [/\bghcr\\\.io\\\/[A-Za-z0-9_.-]+\\\/kriya-one\b/g, () => `${esc(registry)}\\/${owner}\\/kriya-one`],
  [/(repo: ')[A-Za-z0-9_.-]+\/kriya-one'/g, (_m, p) => `${p}${owner}/kriya-one'`], // parseImage's repo in tests
  // source repository
  [/\bgithub\.com\/(?!ebitengine|zzet|openatx|Genymobile|supertone)[A-Za-z0-9_.-]+\/kriya-one\b/g, () => `github.com/${repoOwner}/kriya-one`],
  [/\bgithub\\\.com\/[A-Za-z0-9_.-]+\/kriya-one\b/g, () => `github\\.com/${repoOwner}/kriya-one`],
  // portal: every https URL of a portal Kriya One has used (PORTALS) becomes the configured one
  [new RegExp(`${PORTALS.map((u) => esc(u)).join('|')}(?![A-Za-z0-9.-])`, 'g'), () => id.portal],
];

let bad = 0;
for (const f of files) {
  const p = path.join(ROOT, f);
  let s;
  try {
    if (!fs.statSync(p).isFile()) continue;
    s = fs.readFileSync(p, 'utf8');
  } catch { continue; }
  if (s.includes('\u0000')) continue;
  let out = s;
  out = out.split('\n').map((line) => {
    if (line.includes('<!-- website -->')) {
      const host = id.website.replace(/^https:\/\//, '');
      return line.replace(/https:\/\/[A-Za-z0-9.-]+/g, id.website).replace(/\[[A-Za-z0-9.-]+\.[a-z]{2,}\]/g, `[${host}]`);
    }
    const mirrorLine = /mirror/i.test(line);
    rules.forEach(([re, to], i) => {
      if (re.source === '(?![A-Za-z0-9.-])') return; // no other portal known
      if (mirrorLine && i < 3) return; // a mirror's image name stays
      line = line.replace(re, to);
    });
    return line;
  }).join('\n');
  if (out === s) continue;
  if (mode === 'write') { fs.writeFileSync(p, out); console.log(`wrote ${f}`); }
  else { bad++; console.error(`release-identity: ${f} doesn't match release-identity.json (run node scripts/release-identity.mjs --write)`); }
}
if (mode === 'check') {
  if (bad) process.exit(1);
  console.log(`release-identity: ok (${registry}/${owner}/kriya-one${(id.mirrors ?? []).map((m) => ` + mirror ${m}/kriya-one`).join('')}, github.com/${repoOwner}/kriya-one, portal ${id.portal}, website ${id.website})`);
}
