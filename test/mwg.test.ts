import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Modern Web Guidance in the Kriya One image (docs/SKILLS.md, docs/proposals/mwg-image-preinstall): the build step
// that turns upstream's SKILL.md into a bundled Kriya skill (docker/mwg-skill.mjs), the pin in the Dockerfile and CI,
// the entrypoint's ~/.mwgrc, and the skill reaching an install that already has other skills (installBundled on the
// first start with the new image), every engine's view of it, and the instruction line that follows its switch.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-mwg-'));
process.env.UPA_HOME = HOME;

let skills: typeof import('../server/skills.ts');
let instructions: typeof import('../server/instructions.ts');
let workers: typeof import('../server/workers.ts');
let paths: typeof import('../server/config.ts').paths;
let kriyaSkill: (upstream: string, version: string) => string;

// The shape of upstream's skills/modern-web-guidance/SKILL.md (1.0.x), cut down.
const UPSTREAM = `---
name: modern-web-guidance
description: |
  Search tool for modern web development best practices. MANDATORY: Execute FIRST for all HTML/CSS and clientside JS tasks.
---

# Modern Web Guidance

Search and retrieve modern web best practices.

### Step 1. Search Use Cases

Run \`modern-web-guidance\` directly with \`npx\` using a short query:

\`\`\`sh
npx -y modern-web-guidance@latest search "<query>" --skill-version 2026_11_26-0b45137d
\`\`\`

### Step 2. Retrieve Best Practices

\`\`\`sh
npx -y modern-web-guidance@latest retrieve "<id1>,<id2>"
\`\`\`

\`\`\`sh
npx -y modern-web-guidance@latest list
\`\`\`

Scan a project: \`npx -y modern-web-guidance@latest legacy-scan <dir>\`.

## Using npx / pnpx

- **Runner**: allowlist \`npx -y modern-web-guidance@latest *\`; offline, retry with \`npx --offline …\`.

## Guidelines

- Always search first.
`;

const skillMd = (name: string, description: string) => `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\nDo the thing.\n`;

let PORTS_LINE = '';
before(async () => {
  skills = await import('../server/skills.ts');
  PORTS_LINE = (await import('../server/sessionports.ts')).PORTS_LINE;
  instructions = await import('../server/instructions.ts');
  workers = await import('../server/workers.ts');
  paths = (await import('../server/config.ts')).paths;
  // @ts-expect-error: a plain .mjs build script
  ({ kriyaSkill } = await import('../docker/mwg-skill.mjs'));
});
beforeEach(() => {
  for (const d of ['skills', 'skills-plugin', 'master']) fs.rmSync(path.join(HOME, d), { recursive: true, force: true });
  skills._reset();
});

test('kriyaSkill: the commands run the CLI in the image, without npx or --skill-version, and it is a bundled skill', () => {
  const out = kriyaSkill(UPSTREAM.replace(/\n/g, '\r\n'), '1.0.3');
  assert.ok(!/npx -y|@latest/.test(out), out);
  assert.ok(!out.includes('--skill-version'));
  assert.ok(!out.includes('\r'));
  assert.match(out, /^modern-web-guidance search "<query>"$/m);
  assert.match(out, /^modern-web-guidance retrieve "<id1>,<id2>"$/m);
  assert.match(out, /`modern-web-guidance legacy-scan <dir>`/);
  assert.match(out, /Run `modern-web-guidance` directly using/);
  assert.ok(!out.includes('## Using npx') && !out.includes('npx --offline'), 'the npx runner section is gone');
  assert.match(out, /^## Guidelines\n\n- Always search first\.\n$/m);
  assert.match(out, /\nmetadata:\n {2}kriya-source: bundled\n {2}mwg-version: "1\.0\.3"\n---\n/);
  assert.match(out, /^> \*\*In Kriya\*\*: the `modern-web-guidance` CLI \(1\.0\.3\) is installed in the image/m);
  assert.match(out, /Baseline Widely\n> available/);
  // Kriya's parser reads it, with the upstream description intact.
  const p = skills.parseSkillMd(out);
  assert.ok(!('error' in p), JSON.stringify(p));
  assert.equal(p.data.name, 'modern-web-guidance');
  assert.match(String(p.data.description), /^Search tool for modern web development/);
  assert.deepEqual(p.data.metadata, { 'kriya-source': 'bundled', 'mwg-version': '1.0.3' });
});

test('kriyaSkill: an upstream SKILL.md of another shape fails the build', () => {
  assert.throws(() => kriyaSkill('# no frontmatter\n', '1'), /no frontmatter/);
  assert.throws(() => kriyaSkill(UPSTREAM.replace('name: modern-web-guidance', 'name: other'), '1'), /not the modern-web-guidance skill/);
  assert.throws(() => kriyaSkill(UPSTREAM.replace('description:', 'metadata:\n  x: y\ndescription:'), '1'), /metadata key/);
  assert.throws(() => kriyaSkill(UPSTREAM.replaceAll('npx -y modern-web-guidance@latest', 'mwg'), '1'), /no longer runs/);
  assert.throws(() => kriyaSkill(UPSTREAM.replace('# Modern Web Guidance', '# MWG'), '1'), /title/);
  assert.throws(() => kriyaSkill(UPSTREAM + '\npnpx modern-web-guidance@latest list --skill-version\n', '1'), /not rewritten/);
});

test('docker/mwg-skill.mjs as the build runs it: <package> <templates/skills>', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mwg-pkg-'));
  const pkg = path.join(tmp, 'pkg');
  fs.mkdirSync(path.join(pkg, 'skills', 'modern-web-guidance'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'modern-web-guidance', version: '9.8.7' }));
  fs.writeFileSync(path.join(pkg, 'skills', 'modern-web-guidance', 'SKILL.md'), UPSTREAM);
  const script = path.join(REPO, 'docker', 'mwg-skill.mjs');
  const r = spawnSync(process.execPath, [script, pkg, path.join(tmp, 'out')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const f = path.join(tmp, 'out', 'modern-web-guidance', 'SKILL.md');
  assert.match(fs.readFileSync(f, 'utf8'), /mwg-version: "9\.8\.7"/);
  assert.equal(fs.statSync(f).mode & 0o777, 0o644);
  const usage = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /usage/);
  fs.writeFileSync(path.join(pkg, 'skills', 'modern-web-guidance', 'SKILL.md'), 'reshaped\n');
  assert.notEqual(spawnSync(process.execPath, [script, pkg, path.join(tmp, 'out2')], { encoding: 'utf8' }).status, 0);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the pin: one version in the Kriya One Dockerfile and CI, checked by sha512, labelled; the entrypoint writes ~/.mwgrc once', () => {
  const df = fs.readFileSync(path.join(REPO, 'docker', 'one.Dockerfile'), 'utf8');
  const version = df.match(/^ARG MWG_VERSION=(\d+\.\d+\.\d+)$/m)?.[1];
  assert.ok(version, 'ARG MWG_VERSION');
  assert.match(df, /^ARG MWG_SHA512=[0-9a-f]{128}$/m);
  assert.match(df, /sha512sum -c/);
  assert.match(df, /--ignore-scripts/);
  assert.match(df, /node \/opt\/upa\/docker\/mwg-skill\.mjs \/usr\/local\/lib\/node_modules\/modern-web-guidance \/opt\/upa\/templates\/skills/);
  assert.match(df, /one\.kriya\.mwg="\$\{MWG_VERSION\}"/);
  // The skill step runs after the code is in the image (COPY into /opt/upa comes from the base image).
  const ci = fs.readFileSync(path.join(REPO, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.equal(ci.match(/MWG_VERSION: (\S+)/)?.[1], version, 'CI scans with the version the image ships');
  const ep = fs.readFileSync(path.join(REPO, 'docker', 'entrypoint'), 'utf8');
  assert.match(ep, /command -v modern-web-guidance >\/dev\/null && \[ ! -e \/home\/agent\/\.mwgrc \]/);
  const json = ep.match(/printf "(\{.*?\}\\n)"/)?.[1]?.replace(/\\n/g, '\n').replace(/\\"/g, '"');
  assert.deepEqual(JSON.parse(json!), { baseline: 'widely' });
  // A checkout has no such skill: only the image's build step makes it.
  assert.ok(!fs.existsSync(path.join(REPO, 'templates', 'skills', 'modern-web-guidance')));
});

test('an install from an older image gets the skill on its first start with the new one, and nothing else changes', () => {
  // The older install: both starter skills seen and copied in, the user's own skill, write-a-skill edited.
  const tpl = fs.mkdtempSync(path.join(os.tmpdir(), 'mwg-tpl-'));
  for (const n of ['audio-summary', 'write-a-skill']) fs.cpSync(path.join(REPO, 'templates', 'skills', n), path.join(tpl, n), { recursive: true });
  assert.deepEqual(skills.installBundled(() => {}, tpl).sort(), ['audio-summary', 'write-a-skill']);
  const mine = path.join(HOME, 'skills', 'write-a-skill', 'SKILL.md');
  fs.writeFileSync(mine, skillMd('write-a-skill', 'Mine now.'));
  fs.mkdirSync(path.join(HOME, 'skills', 'weekly'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'skills', 'weekly', 'SKILL.md'), skillMd('weekly', 'Weekly report. Use on Fridays.'));
  skills.deleteSkill('audio-summary'); // deleted by the user: stays deleted
  const before = Object.fromEntries(['write-a-skill', 'weekly'].map((n) => [n, fs.readFileSync(path.join(HOME, 'skills', n, 'SKILL.md'), 'utf8')]));
  assert.equal(skills.webGuidanceLine(), '');

  // The new image: the build step added modern-web-guidance to templates/skills.
  fs.mkdirSync(path.join(tpl, 'modern-web-guidance'));
  fs.writeFileSync(path.join(tpl, 'modern-web-guidance', 'SKILL.md'), kriyaSkill(UPSTREAM, '1.0.3'));
  const logs: string[] = [];
  assert.deepEqual(skills.installBundled((s) => logs.push(s), tpl), ['modern-web-guidance']);
  assert.deepEqual(logs, ['skills: bundled skill modern-web-guidance → skills/modern-web-guidance/SKILL.md']);
  for (const [n, text] of Object.entries(before)) assert.equal(fs.readFileSync(path.join(HOME, 'skills', n, 'SKILL.md'), 'utf8'), text);
  assert.ok(!fs.existsSync(path.join(HOME, 'skills', 'audio-summary')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(paths.state, 'skills-bundled.json'), 'utf8')).seen.sort(), ['audio-summary', 'modern-web-guidance', 'write-a-skill']);
  assert.deepEqual(skills.installBundled(() => {}, tpl), [], 'only once');

  // Checked, bundled and on (Settings → Work → Skills lists it with its switch, on by default).
  const c = skills.checkSkill('modern-web-guidance');
  assert.ok(c.ok, c.errors.join('; '));
  assert.deepEqual(c.warnings, []);
  const entry = skills.listSkills().find((s) => s.name === 'modern-web-guidance');
  assert.equal(entry?.source, 'bundled');
  assert.equal(entry?.enabled, true);

  // Claude Code (kriya:modern-web-guidance through --plugin-dir) and Codex (.agents/skills in the master's folder).
  assert.ok(skills.syncPlugin().includes('modern-web-guidance'));
  assert.equal(fs.readlinkSync(path.join(paths.skillsPlugin, 'skills', 'modern-web-guidance')), path.join('..', '..', 'skills', 'modern-web-guidance'));
  assert.ok(fs.existsSync(path.join(paths.master, '.agents', 'skills', 'modern-web-guidance', 'SKILL.md')));
  // Every engine's instructions (CLAUDE.md / AGENTS.md / GEMINI.md): the skill's line and the web-work line.
  assert.match(skills.skillsSection(), /^- modern-web-guidance: Search tool for modern web development .* → skills\/modern-web-guidance\/SKILL\.md$/m);
  const line = skills.webGuidanceLine();
  assert.match(line, /Micro apps and web UI .* follow Modern Web Guidance/);
  assert.match(line, /`modern-web-guidance legacy-scan <its folder>`/);
  for (const h of ['claude', 'codex', 'agy'] as const) {
    const w = instructions.workerInstructions(h, workers.workerRules());
    assert.ok(w.includes(instructions.WORKER_RULES) && w.includes(line), h);
  }

  // Switched off: gone from the plugin, the list and both instruction lines.
  skills.setEnabled('modern-web-guidance', false);
  assert.ok(!skills.syncPlugin().includes('modern-web-guidance'));
  assert.ok(!skills.skillsSection().includes('modern-web-guidance'));
  assert.equal(skills.webGuidanceLine(), '');
  assert.equal(workers.workerRules(), `${instructions.WORKER_RULES}\n\n${PORTS_LINE}`, 'the rules and the ports line (JAIL4), no web line');
  fs.rmSync(tpl, { recursive: true, force: true });
});
