// Modern Web Guidance (Google Chrome's web-platform guides for coding agents) as a bundled Kriya skill, made at image
// build time (docker/one.Dockerfile) from the npm package the same step installed:
//   node mwg-skill.mjs <the installed package's folder> <templates/skills>
// It writes <templates/skills>/modern-web-guidance/SKILL.md: upstream's SKILL.md with
// - its commands run by the CLI in the image (`modern-web-guidance …`) instead of `npx -y modern-web-guidance@latest …`
//   (pinned, no download, works offline), without `--skill-version` (an old copy in a data volume must not make the
//   CLI ask the user to update: the image updates it), and without upstream's "## Using npx / pnpx" section;
// - `metadata: kriya-source: bundled` (server/skills.ts installBundled copies it into $UPA_HOME/skills once, and from
//   there every engine sees it: docs/SKILLS.md);
// - a note under the title saying so, and the browser-support target.
// The guides themselves stay in the package (the CLI reads them), so the skill in the data volume is one small file.
// It fails, and with it the build, when upstream's SKILL.md no longer has the shape this expects.
import fs from 'node:fs';
import path from 'node:path';

const NAME = 'modern-web-guidance';
const NPX = /\b(?:npx -y|pnpx) modern-web-guidance@latest\b/g;

export function kriyaSkill(upstream, version) {
  const m = upstream.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error('SKILL.md has no frontmatter');
  let [, front, body] = m;
  if (!new RegExp(`^name: ${NAME}$`, 'm').test(front)) throw new Error(`SKILL.md is not the ${NAME} skill`);
  if (/^metadata:/m.test(front)) throw new Error('SKILL.md has a metadata key now: merge it here');
  if ((body.match(NPX) ?? []).length < 3) throw new Error('SKILL.md no longer runs `npx -y modern-web-guidance@latest …`');
  if (!/^# Modern Web Guidance$/m.test(body)) throw new Error('SKILL.md has no "# Modern Web Guidance" title');
  front += `\nmetadata:\n  kriya-source: bundled\n  mwg-version: "${version}"`;
  body = body
    .replace(NPX, NAME)
    .replace(/ --skill-version \S+/g, '')
    .replace(/ directly with `npx`/g, ' directly')
    // Upstream's "## Using npx / pnpx" (allowlisting npx, network access, `npx --offline`) is about the npx runner: gone.
    .replace(/^## Using npx \/ pnpx\n[\s\S]*?(?=^## )/m, '')
    .replace(
      /^# Modern Web Guidance$/m,
      `# Modern Web Guidance

> **In Kriya**: the \`${NAME}\` CLI (${version}) is installed in the image. Run it as written below, without \`npx\`:
> it needs no download and no network, and the image updates it. This assistant's Baseline target is **Baseline Widely
> available** unless the user, the project's AGENTS.md / CLAUDE.md or its \`.mwgrc\` says otherwise.`,
    );
  if (NPX.test(body) || body.includes('--skill-version') || /^## Using npx/m.test(body)) throw new Error('a command was not rewritten');
  return `---\n${front}\n---\n${body}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const [pkg, out] = process.argv.slice(2);
  if (!pkg || !out) {
    console.error('usage: node mwg-skill.mjs <package folder> <templates/skills>');
    process.exit(2);
  }
  const version = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).version;
  const text = kriyaSkill(fs.readFileSync(path.join(pkg, 'skills', NAME, 'SKILL.md'), 'utf8'), version);
  fs.mkdirSync(path.join(out, NAME), { recursive: true });
  fs.writeFileSync(path.join(out, NAME, 'SKILL.md'), text, { mode: 0o644 });
  console.log(`mwg-skill: ${NAME} ${version} → ${path.join(out, NAME, 'SKILL.md')}`);
}
