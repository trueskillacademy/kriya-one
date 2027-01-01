import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Skills (server/skills.ts): one folder per skill with SKILL.md (the Claude Code Agent Skills format), in
// $UPA_HOME/skills. Parsing and checking a folder, the one-time migration of master/workflows/*.md, the bundled
// starter skills, the plugin folder every Claude Code session loads (--plugin-dir), the CLAUDE.md list, and the
// session's claude arguments. In process, on a fresh home.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-skills-'));
process.env.UPA_HOME = HOME;

let skills: typeof import('../server/skills.ts');
let paths: typeof import('../server/config.ts').paths;
const logs: string[] = [];
const log = (s: string) => logs.push(s);

const write = (rel: string, text: string) => {
  const f = path.join(HOME, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  return f;
};
const skillMd = (name: string, description: string, extra = '', body = 'Do the thing.\n') => `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n${extra}---\n\n${body}`;

before(async () => {
  skills = await import('../server/skills.ts');
  paths = (await import('../server/config.ts')).paths;
});
beforeEach(() => {
  for (const d of ['skills', 'skills-plugin', 'master']) fs.rmSync(path.join(HOME, d), { recursive: true, force: true });
  skills._reset();
  logs.length = 0;
});

test('paths: skills and the plugin folder sit in the home folder', () => {
  assert.equal(paths.skills, path.join(HOME, 'skills'));
  assert.equal(paths.skillsPlugin, path.join(HOME, 'skills-plugin'));
});

test('frontmatter: plain, quoted, folded, lists and the metadata map', () => {
  const r = skills.parseSkillMd(`---
name: weekly-report
description: >
  Writes the weekly report.
  Use on Fridays.
when_to_use: "When the user says \\"weekly report\\""
allowed-tools: Read Grep
metadata:
  kriya-tools: [web-browser, file-downloader]
  kriya-source: learned
  kriya-updated: 2026-11-29T10:00:00.000Z
---
# Weekly report

Body.
`);
  assert.ok(!('error' in r), JSON.stringify(r));
  if ('error' in r) return;
  assert.equal(r.data.name, 'weekly-report');
  assert.equal(r.data.description, 'Writes the weekly report. Use on Fridays.');
  assert.equal(r.data.when_to_use, 'When the user says "weekly report"');
  assert.equal(r.data['allowed-tools'], 'Read Grep');
  assert.deepEqual(r.data.metadata, { 'kriya-tools': ['web-browser', 'file-downloader'], 'kriya-source': 'learned', 'kriya-updated': '2026-11-29T10:00:00.000Z' });
  assert.equal(r.body.trim(), '# Weekly report\n\nBody.');
  const blockList = skills.parseSkillMd('---\nname: a\ndescription: d\nmetadata:\n  kriya-tools:\n    - web-browser\n    - gmail\n---\nx');
  assert.ok(!('error' in blockList) && (blockList.data.metadata as any)['kriya-tools'].join() === 'web-browser,gmail');
  assert.ok('error' in skills.parseSkillMd('no frontmatter here'));
  // What Kriya writes reads back the same.
  const out = skills.formatSkillMd({ name: 'x-y', description: 'Line: one\n"two"', metadata: { 'kriya-source': 'bundled', 'kriya-tools': ['a', 'b'] } }, 'Body\n');
  const back = skills.parseSkillMd(out);
  assert.ok(!('error' in back));
  if (!('error' in back)) assert.deepEqual(back.data, { name: 'x-y', description: 'Line: one\n"two"', metadata: { 'kriya-source': 'bundled', 'kriya-tools': ['a', 'b'] } });
});

test('skill_check: a good folder; no description; name not the folder; too long; missing files; secrets', () => {
  write('skills/good-one/SKILL.md', skillMd('good-one', 'Makes a good thing. Use when the user asks for one.', 'metadata:\n  kriya-install: install.sh\n', 'Run `scripts/go.sh`, see [the notes](reference.md).\n'));
  write('skills/good-one/scripts/go.sh', '#!/bin/sh\necho ok\n');
  write('skills/good-one/reference.md', 'notes');
  write('skills/good-one/install.sh', '#!/bin/sh\n');
  assert.deepEqual(skills.checkSkill('good-one'), { name: 'good-one', ok: true, errors: [], warnings: [] });

  write('skills/no-desc/SKILL.md', '---\nname: no-desc\n---\nBody\n');
  assert.match(skills.checkSkill('no-desc').errors.join('\n'), /description/);

  write('skills/folder-a/SKILL.md', skillMd('other-name', 'x'));
  assert.match(skills.checkSkill('folder-a').errors.join('\n'), /name "other-name" is not the folder name "folder-a"/);

  write('skills/long-one/SKILL.md', skillMd('long-one', 'y'.repeat(1025)));
  assert.match(skills.checkSkill('long-one').errors.join('\n'), /description is 1025 characters; at most 1024/);
  write('skills/Bad_Name/SKILL.md', skillMd('Bad_Name', 'x'));
  assert.match(skills.checkSkill('Bad_Name').errors.join('\n'), /lowercase letters, digits and hyphens/);

  write('skills/refs/SKILL.md', skillMd('refs', 'x', 'metadata:\n  kriya-install: setup.sh\n', 'Run `${CLAUDE_SKILL_DIR}/scripts/missing.sh` and read [this](docs/gone.md).\n'));
  const refs = skills.checkSkill('refs');
  assert.ok(!refs.ok);
  assert.match(refs.errors.join('\n'), /scripts\/missing\.sh/);
  assert.match(refs.errors.join('\n'), /docs\/gone\.md/);
  assert.match(refs.errors.join('\n'), /kriya-install "setup\.sh"/);

  write('skills/leaky/SKILL.md', skillMd('leaky', 'x', '', 'Log in with password: hunter2-very-secret and token ghp_abcdefghijklmnopqrstuvwxyz0123456789.\nCard 4111 1111 1111 1111.\n'));
  const leak = skills.checkSkill('leaky');
  assert.ok(!leak.ok);
  assert.match(leak.errors.join('\n'), /password/);
  assert.match(leak.errors.join('\n'), /token/);
  assert.match(leak.errors.join('\n'), /card number/);
  assert.ok(!leak.errors.join('\n').includes('hunter2-very-secret'), 'the finding does not repeat the secret');

  assert.match(skills.checkSkill('nope').errors.join('\n'), /no skills\/nope\/SKILL\.md/);
  assert.match(skills.checkSkill('../etc').errors.join('\n'), /lowercase letters/);
});

test('migration: three workflows become skills, once; a clash gets -2; the originals are kept in .migrated/', () => {
  write('master/workflows/weekly-report.md', '# Weekly report\n\nTrigger: every Friday, or "send the weekly report".\n\nCollect the numbers and write the report for the team.\nIt goes to the shared folder.\n\n## Steps\n1. Numbers\n');
  write('master/workflows/Instagram_Carousel.md', '# Instagram carousel\n\nMake a 5-slide carousel for the brand from a topic.\n\n## Steps\n- slides\n');
  write('master/workflows/make-a-video.md', 'No heading, just steps for a video.\n');
  // Already a skill of that name (bundled or written by hand): the workflow gets -2.
  write('skills/make-a-video/SKILL.md', skillMd('make-a-video', 'An existing skill.'));

  const r = skills.migrateWorkflows(log);
  assert.deepEqual(r.map((m) => [m.from, m.to]).sort(), [['Instagram_Carousel.md', 'instagram-carousel'], ['make-a-video.md', 'make-a-video-2'], ['weekly-report.md', 'weekly-report']]);
  assert.equal(logs.length, 3, logs.join('\n'));
  assert.match(logs.join('\n'), /skills: workflow weekly-report\.md → skills\/weekly-report\/SKILL\.md/);

  const wr = skills.parseSkillMd(fs.readFileSync(path.join(HOME, 'skills', 'weekly-report', 'SKILL.md'), 'utf8'));
  assert.ok(!('error' in wr));
  if ('error' in wr) return;
  assert.equal(wr.data.name, 'weekly-report');
  assert.match(String(wr.data.description), /^Trigger: every Friday, or "send the weekly report"\. Weekly report: Collect the numbers and write the report for the team\. It goes to the shared folder\.$/);
  assert.equal((wr.data.metadata as any)['kriya-source'], 'workflow-migrated');
  assert.match((wr.data.metadata as any)['kriya-updated'], /^\d{4}-\d\d-\d\dT/);
  assert.equal(wr.body, fs.readFileSync(path.join(HOME, 'master', 'workflows', '.migrated', 'weekly-report.md'), 'utf8'), 'the body is the workflow as it was');
  for (const n of ['weekly-report', 'instagram-carousel', 'make-a-video-2']) assert.ok(skills.checkSkill(n).ok, `${n}: ${skills.checkSkill(n).errors}`);
  assert.equal(skills.readSkill('make-a-video')!.description, 'An existing skill.', 'the existing skill is untouched');
  assert.match(skills.readSkill('make-a-video-2')!.description, /^No heading, just steps for a video\.$/);

  const left = fs.readdirSync(path.join(HOME, 'master', 'workflows')).sort();
  assert.deepEqual(left, ['.migrated', 'README.md']);
  assert.deepEqual(fs.readdirSync(path.join(HOME, 'master', 'workflows', '.migrated')).sort(), ['Instagram_Carousel.md', 'make-a-video.md', 'weekly-report.md']);
  assert.match(fs.readFileSync(path.join(HOME, 'master', 'workflows', 'README.md'), 'utf8'), /skills\//);

  // Idempotent: a second run does nothing.
  logs.length = 0;
  assert.deepEqual(skills.migrateWorkflows(log), []);
  assert.deepEqual(logs, []);
  assert.ok(!fs.existsSync(path.join(HOME, 'skills', 'weekly-report-2')));
});

test('bundled skills are copied in when missing, and never over one the user changed', () => {
  const r = skills.installBundled(log);
  assert.deepEqual(r.sort(), ['3d-studio', 'audio-summary', 'canvas-app', 'meeting-coach-pack', 'office-files', 'put-it-online', 'write-a-skill']); // canvas-app: SB1 (0.4.16); meeting-coach-pack: MC2, put-it-online: PUB1 (0.4.17); 3d-studio: 0.5.9; office-files: the OS view
  for (const n of r) {
    const c = skills.checkSkill(n);
    assert.ok(c.ok, `${n}: ${c.errors.join('; ')}`);
    assert.equal(skills.readSkill(n)!.source, 'bundled');
  }
  fs.writeFileSync(path.join(HOME, 'skills', 'write-a-skill', 'SKILL.md'), skillMd('write-a-skill', 'Mine now.'));
  fs.rmSync(path.join(paths.state, 'skills-bundled.json'), { force: true }); // even when it isn't remembered as seen
  assert.deepEqual(skills.installBundled(log), []);
  assert.equal(skills.readSkill('write-a-skill')!.description, 'Mine now.');
  // A bundled skill the user deleted stays deleted.
  skills.deleteSkill('write-a-skill');
  assert.deepEqual(skills.installBundled(log), []);
  assert.ok(!fs.existsSync(path.join(HOME, 'skills', 'write-a-skill')));
});

// 0.4.16: a bundled skill is brought up to date on an upgrade when the installed copy is one Kriya shipped (unchanged
// here); one the user edited is kept, and the new version is put beside it (skills/.updates/<name>/) with a notice.
const OLD_CANVAS = path.join(REPO_ROOT, 'test', 'fixtures', 'skills', 'canvas-app-3cd09bf');
const freshBundled = () => fs.rmSync(path.join(paths.state, 'skills-bundled.json'), { force: true });

/** The bundled skills as a new install copies them in: two are without their words on AI agents while those are not offered
 *  (agents-switch.test.ts has both forms). */
const GIVEN = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-skills-given-'));
const given = (n: string) => path.join(GIVEN, n);
test('a new install: each bundled skill as it is copied in, for the upgrades below', () => {
  freshBundled();
  for (const n of fs.readdirSync(path.join(REPO_ROOT, 'templates', 'skills'))) fs.rmSync(path.join(HOME, 'skills', n), { recursive: true, force: true });
  for (const n of skills.installBundled(log)) fs.cpSync(path.join(HOME, 'skills', n), given(n), { recursive: true }), fs.rmSync(path.join(HOME, 'skills', n), { recursive: true });
  assert.deepEqual(fs.readdirSync(GIVEN).sort(), fs.readdirSync(path.join(REPO_ROOT, 'templates', 'skills')).sort());
});

test('upgrade: a bundled skill unchanged since an earlier Kriya is replaced with the new one (no record yet: a 0.4.15 install)', () => {
  freshBundled();
  // The older install: its skills-bundled.json in the old shape (names only) and canvas-app as an SB1 pre-release copied it.
  for (const n of ['audio-summary', 'write-a-skill']) fs.cpSync(path.join(REPO_ROOT, 'templates', 'skills', n), path.join(HOME, 'skills', n), { recursive: true });
  fs.cpSync(OLD_CANVAS, path.join(HOME, 'skills', 'canvas-app'), { recursive: true });
  fs.mkdirSync(paths.state, { recursive: true });
  fs.writeFileSync(path.join(paths.state, 'skills-bundled.json'), JSON.stringify({ seen: ['audio-summary', 'canvas-app', 'write-a-skill'] }) + '\n');
  assert.ok(!fs.readFileSync(path.join(HOME, 'skills', 'canvas-app', 'SKILL.md'), 'utf8').includes('tool or a page'));

  skills.installBundled(log);
  const now = fs.readFileSync(path.join(HOME, 'skills', 'canvas-app', 'SKILL.md'), 'utf8');
  assert.equal(now, fs.readFileSync(path.join(given('canvas-app'), 'SKILL.md'), 'utf8'), 'the new canvas-app');
  assert.ok(now.includes('tool or a page'));
  assert.ok(logs.some((l) => /canvas-app.*updated/.test(l)), logs.join('\n'));
  assert.ok(!fs.existsSync(path.join(HOME, 'skills', '.updates')));
  // Recorded: what was shipped is remembered, and a second start changes nothing.
  const rec = JSON.parse(fs.readFileSync(path.join(paths.state, 'skills-bundled.json'), 'utf8'));
  assert.equal(rec.shipped['canvas-app'], skills.skillFingerprint(given('canvas-app')));
  logs.length = 0;
  assert.deepEqual(skills.installBundled(log), []);
  assert.deepEqual(logs, []);
});

test('upgrade: a bundled skill the user edited is kept; the new version is offered beside it, once', () => {
  freshBundled();
  const tpl = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-skills-tpl-'));
  fs.cpSync(OLD_CANVAS, path.join(tpl, 'canvas-app'), { recursive: true });
  assert.deepEqual(skills.installBundled(log, tpl), ['canvas-app']); // the older Kriya copies its version in
  const mine = path.join(HOME, 'skills', 'canvas-app', 'SKILL.md');
  fs.appendFileSync(mine, '\nMy own note: always use port 9000 in tests.\n');
  const edited = fs.readFileSync(mine, 'utf8');

  fs.rmSync(path.join(tpl, 'canvas-app'), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, 'templates', 'skills', 'canvas-app'), path.join(tpl, 'canvas-app'), { recursive: true }); // the new image
  logs.length = 0;
  skills.installBundled(log, tpl);
  assert.equal(fs.readFileSync(mine, 'utf8'), edited, 'the edited one stays');
  const offered = path.join(HOME, 'skills', '.updates', 'canvas-app', 'SKILL.md');
  assert.equal(fs.readFileSync(offered, 'utf8'), fs.readFileSync(path.join(given('canvas-app'), 'SKILL.md'), 'utf8'));
  assert.ok(logs.some((l) => /canvas-app.*changed here.*\.updates\/canvas-app/.test(l)), logs.join('\n'));
  assert.deepEqual(skills.takeBundledNotices().length, 1);
  // Not a second skill: .updates isn't listed or linked into the plugin.
  assert.ok(!skills.listSkills().some((s) => s.name.includes('.updates') || s.path.includes('.updates')));
  // Once: the next start doesn't offer it again.
  logs.length = 0;
  skills.installBundled(log, tpl);
  assert.deepEqual(logs, []);
  assert.deepEqual(skills.takeBundledNotices(), []);
});

test('upgrade: a 0.4.15 install gets canvas-app; every bundled skill’s current version is in the shipped list', () => {
  freshBundled();
  for (const n of ['audio-summary', 'write-a-skill']) fs.cpSync(path.join(REPO_ROOT, 'templates', 'skills', n), path.join(HOME, 'skills', n), { recursive: true });
  fs.mkdirSync(paths.state, { recursive: true });
  fs.writeFileSync(path.join(paths.state, 'skills-bundled.json'), JSON.stringify({ seen: ['audio-summary', 'write-a-skill'] }) + '\n');
  assert.deepEqual(skills.installBundled(log), ['3d-studio', 'canvas-app', 'meeting-coach-pack', 'office-files', 'put-it-online']);
  assert.ok(fs.readFileSync(path.join(HOME, 'skills', 'canvas-app', 'SKILL.md'), 'utf8').includes('tool or a page'));
  // A maintainer who changes a bundled skill adds its fingerprint (so installs that have it unchanged get the next one).
  for (const n of fs.readdirSync(path.join(REPO_ROOT, 'templates', 'skills')))
    assert.ok(skills.SHIPPED_BUNDLED[n]?.includes(skills.skillFingerprint(path.join(REPO_ROOT, 'templates', 'skills', n))!), `SHIPPED_BUNDLED lacks ${n}'s current fingerprint`);
});

test('the plugin folder: plugin.json and a link per enabled skill; a disabled one is left out', () => {
  write('skills/alpha/SKILL.md', skillMd('alpha', 'Alpha. Use for alpha.'));
  write('skills/beta/SKILL.md', skillMd('beta', 'Beta. Use for beta.'));
  write('skills/broken/SKILL.md', 'no frontmatter');
  skills.syncPlugin();
  const pj = JSON.parse(fs.readFileSync(path.join(HOME, 'skills-plugin', '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.deepEqual(pj, { name: 'kriya', description: "Kriya's skills", version: '1' });
  const linked = () => fs.readdirSync(path.join(HOME, 'skills-plugin', 'skills')).sort();
  assert.deepEqual(linked(), ['alpha', 'beta'], 'a folder with no valid SKILL.md is not loaded');
  const l = path.join(HOME, 'skills-plugin', 'skills', 'alpha');
  assert.ok(fs.lstatSync(l).isSymbolicLink());
  assert.equal(fs.readlinkSync(l), path.join('..', '..', 'skills', 'alpha'), 'a relative link');
  assert.ok(fs.existsSync(path.join(l, 'SKILL.md')));

  // Codex reads <cwd>/.agents/skills: the same links in the master's folder.
  const codex = () => fs.readdirSync(path.join(HOME, 'master', '.agents', 'skills')).sort();
  assert.deepEqual(codex(), ['alpha', 'beta']);
  assert.ok(fs.existsSync(path.join(HOME, 'master', '.agents', 'skills', 'beta', 'SKILL.md')));
  skills.setEnabled('beta', false);
  assert.deepEqual(linked(), ['alpha']);
  assert.deepEqual(codex(), ['alpha']);
  assert.deepEqual(skills.prefs().disabled, ['beta']);
  assert.equal(skills.listSkills().find((s) => s.name === 'beta')!.enabled, false);
  skills.setEnabled('beta', true);
  assert.deepEqual(linked(), ['alpha', 'beta']);
  // A deleted skill: its folder and its link go.
  skills.deleteSkill('alpha');
  assert.deepEqual(linked(), ['beta']);
  assert.ok(!fs.existsSync(path.join(HOME, 'skills', 'alpha')));
  assert.throws(() => skills.deleteSkill('../master'), /no skill/);
  // Something planted in the plugin folder that isn't an enabled skill is removed on the next sync.
  fs.mkdirSync(path.join(HOME, 'skills-plugin', 'skills', 'planted'));
  skills.syncPlugin();
  assert.deepEqual(linked(), ['beta']);
});

test('the preferences go through the store given (Kriya One: its own .one/skills.json)', () => {
  const saved: Record<string, unknown> = {};
  skills.setPrefsStore({ read: <T>(n: string) => (saved[n] as T) ?? null, write: (n, d) => void (saved[n] = JSON.parse(JSON.stringify(d))) });
  write('skills/alpha/SKILL.md', skillMd('alpha', 'Alpha.'));
  skills.setEnabled('alpha', false);
  skills.setAutolearn(false);
  assert.deepEqual(saved['skills.json'], { disabled: ['alpha'], autolearn: false });
  assert.throws(() => skills.setEnabled('nope', false), /no skill/);
});

test('the CLAUDE.md section: one line per enabled skill; autolearn on and off', () => {
  write('skills/weekly-report/SKILL.md', skillMd('weekly-report', 'Writes the weekly report.\nUse on Fridays.'));
  write('skills/hidden/SKILL.md', skillMd('hidden', 'Hidden.'));
  skills.setEnabled('hidden', false);
  const s = skills.skillsSection();
  assert.match(s, /^## Memory and skills/m);
  assert.match(s, /^- weekly-report: Writes the weekly report\. Use on Fridays\.$/m);
  assert.doesNotMatch(s, /hidden/);
  assert.match(s, /read (its|the) SKILL\.md/i);
  assert.match(s, /write or improve/);
  assert.match(s, /reference\/skills\.md/);
  assert.match(skills.skillsReference(), /never put secrets/i);
  skills.setAutolearn(false);
  const off = skills.skillsSection();
  assert.match(off, /don't write new ones unless the user asks/);
  assert.doesNotMatch(off, /write or improve/);
  skills.setAutolearn(true);
  fs.rmSync(path.join(HOME, 'skills'), { recursive: true, force: true });
  assert.match(skills.skillsSection(), /No skills yet/);
});

test('the claude arguments carry --plugin-dir when the plugin folder is there', async () => {
  const { claudeArgs } = await import('../server/session.ts');
  const spec = { label: 'assistant', cwd: '/tmp/x', model: 'opus', effort: 'high', mcpServers: {}, allowTools: [], addDirs: ['/a'] };
  const without = claudeArgs(spec, { dir: '/s', sessionId: 'id', resume: false, pluginDir: null });
  assert.ok(!without.includes('--plugin-dir'));
  const args = claudeArgs(spec, { dir: '/s', sessionId: 'id', resume: false, pluginDir: '/home/x/skills-plugin' });
  const i = args.indexOf('--plugin-dir');
  assert.ok(i > 0, args.join(' '));
  assert.equal(args[i + 1], '/home/x/skills-plugin');
  assert.deepEqual(args.slice(args.indexOf('--add-dir'), args.indexOf('--add-dir') + 2), ['--add-dir', '/a']);
  assert.deepEqual(args.slice(-2), ['--session-id', 'id']);
  skills.syncPlugin();
  const { skillsPluginDir } = await import('../server/session.ts');
  assert.equal(skillsPluginDir(), paths.skillsPlugin);
});

test('the verbs skill_list and skill_check (acceptance 3 without a signed-in Claude: a folder as the master writes it)', async () => {
  const verbs = await import('../server/verbs.ts');
  const call = (verb: string, args: unknown) => verbs.callVerb(verb, args, { session: 'master', role: 'master', workerId: null }, 'rest') as Promise<any>;
  // What the master writes when told "remember how to make a Bright Path Academy video: …".
  write('skills/video-maker/SKILL.md', skillMd('video-maker', 'Makes a Bright Path Academy lesson video: script, slides, voice-over, edit, publish to the channel. Use when the user asks for a Bright Path Academy video.', 'metadata:\n  kriya-tools: [creative-studio]\n  kriya-source: learned\n  kriya-updated: "2026-11-29T10:00:00.000Z"\n', '# Lesson video\n\n1. Script with the hook first.\n2. Slides: run `${CLAUDE_SKILL_DIR}/scripts/slides.sh`.\n3. Voice-over in the brand voice.\n'));
  write('skills/video-maker/scripts/slides.sh', '#!/bin/sh\necho slides\n');
  const c = await call('skill_check', { name: 'video-maker' });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.match(c.note, /kriya:video-maker/);
  assert.ok(fs.existsSync(path.join(HOME, 'skills-plugin', 'skills', 'video-maker', 'SKILL.md')), 'linked into the plugin at once');
  const l = await call('skill_list', {});
  assert.deepEqual(l.skills.map((s: any) => [s.name, s.source, s.enabled, s.ok]), [['video-maker', 'learned', true, true]]);
  assert.equal(l.skills[0].updated, '2026-11-29T10:00:00.000Z');
  write('skills/video-maker/SKILL.md', skillMd('video-maker', 'x', '', 'password: hunter2-secret\n'));
  const bad = await call('skill_check', { name: 'video-maker' });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join('\n'), /password/);
});

// A skill that is no longer bundled (here old-skill, registered for the test): an install that has it exactly as it
// was copied in loses it; one the user edited (or added files to) keeps it.
const OLD_MAKE_A_VIDEO = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'skills', 'old-skill.SKILL.md'));
test('a retired bundled skill goes on upgrade when it is unchanged; an edited one stays', () => {
  skills.RETIRED_BUNDLED['old-skill'] = [crypto.createHash('sha256').update(OLD_MAKE_A_VIDEO).digest('hex')];
  const dir = path.join(HOME, 'skills', 'old-skill');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), OLD_MAKE_A_VIDEO);
  assert.deepEqual(skills.pruneRetiredBundled(log), ['old-skill']);
  assert.ok(!fs.existsSync(dir));
  assert.deepEqual(skills.pruneRetiredBundled(log), [], 'nothing left to do');
  // Edited by one byte: the user's now.
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), Buffer.concat([OLD_MAKE_A_VIDEO, Buffer.from('\nMy own step.\n')]));
  assert.deepEqual(skills.pruneRetiredBundled(log), []);
  assert.ok(fs.existsSync(path.join(dir, 'SKILL.md')));
  // Unchanged SKILL.md but a script added next to it: kept too.
  fs.writeFileSync(path.join(dir, 'SKILL.md'), OLD_MAKE_A_VIDEO);
  fs.mkdirSync(path.join(dir, 'scripts'));
  assert.deepEqual(skills.pruneRetiredBundled(log), []);
  fs.rmSync(dir, { recursive: true, force: true });
  // And it is never copied in again.
  skills.installBundled(log);
  assert.ok(!fs.existsSync(dir));
});

test('3d-studio: bundled occt.js passes by exact SHA-256 only; modified or user copy is flagged; learned copy preserved on upgrade', () => {
  freshBundled();
  // 1. Upgrade from 0.5.8 when the user already has a learned 3d-studio: must not overwrite it.
  const pre059 = ['audio-summary', 'canvas-app', 'meeting-coach-pack', 'put-it-online', 'write-a-skill'];
  for (const n of pre059) fs.cpSync(given(n), path.join(HOME, 'skills', n), { recursive: true });
  fs.mkdirSync(paths.state, { recursive: true });
  fs.writeFileSync(path.join(paths.state, 'skills-bundled.json'), JSON.stringify({ seen: pre059 }) + '\n');
  const learnedMd = skillMd('3d-studio', 'My custom learned 3D workflow.', 'metadata:\n  kriya-source: learned\n  kriya-updated: "2026-12-20T00:00:00.000Z"\n', '# Mine\n');
  write('skills/3d-studio/SKILL.md', learnedMd);
  assert.deepEqual(skills.installBundled(log), ['office-files'], 'only the skill that came after 0.5.8');
  assert.equal(fs.readFileSync(path.join(HOME, 'skills', '3d-studio', 'SKILL.md'), 'utf8'), learnedMd);
  assert.equal(skills.readSkill('3d-studio')!.source, 'learned');

  // 2. Fresh upgrade from 0.5.8 without an existing 3d-studio: copies it in and passes checkSkill cleanly.
  fs.rmSync(path.join(HOME, 'skills', '3d-studio'), { recursive: true, force: true });
  fs.writeFileSync(path.join(paths.state, 'skills-bundled.json'), JSON.stringify({ seen: pre059 }) + '\n');
  assert.deepEqual(skills.installBundled(log), ['3d-studio']);
  const ok = skills.checkSkill('3d-studio');
  assert.deepEqual(ok, { name: '3d-studio', ok: true, errors: [], warnings: [] });

  // 3. Modifying runtime/vendor/occt.js by even one byte breaks the SHA-256 allowlist and flags all 3 matches again.
  const occt = path.join(HOME, 'skills', '3d-studio', 'runtime', 'vendor', 'occt.js');
  const origBytes = fs.readFileSync(occt);
  fs.appendFileSync(occt, '\n// changed\n');
  const flagged = skills.checkSkill('3d-studio');
  assert.equal(flagged.ok, false);
  assert.match(flagged.errors.join('\n'), /runtime[\\/]vendor[\\/]occt\.js line 76: looks like a password/);
  assert.match(flagged.errors.join('\n'), /runtime[\\/]vendor[\\/]occt\.js line 107: looks like a card number/);
  assert.match(flagged.errors.join('\n'), /runtime[\\/]vendor[\\/]occt\.js line 113: looks like a card number/);

  // 4. A user skill with the exact same unmodified occt.js is still flagged (checker is not weakened for user skills).
  write('skills/my-cad/SKILL.md', skillMd('my-cad', 'My own CAD skill. Use when asked for CAD.'));
  fs.mkdirSync(path.join(HOME, 'skills', 'my-cad', 'runtime', 'vendor'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'skills', 'my-cad', 'runtime', 'vendor', 'occt.js'), origBytes);
  const userFlagged = skills.checkSkill('my-cad');
  assert.equal(userFlagged.ok, false);
  assert.match(userFlagged.errors.join('\n'), /occt\.js line 76: looks like a password/);
});

test('skill_check asks for a short description (what and when); a long one still works', () => {
  write('skills/wordy/SKILL.md', skillMd('wordy', `Makes the report. ${'Use when asked. '.repeat(30)}`));
  const c = skills.checkSkill('wordy');
  assert.equal(c.ok, true, 'a warning, never an error: the user’s own skills go on working');
  assert.match(c.warnings.join('\n'), /characters, and every session loads them/);
  write('skills/split/SKILL.md', skillMd('split', 'Makes the report for the team. Use on Fridays.', `when_to_use: "${'the weekly report; '.repeat(20)}"\n`));
  assert.match(skills.checkSkill('split').warnings.join('\n'), /when_to_use are \d+ characters/);
});

test('every skill Kriya ships has a short description: what it does and when', () => {
  for (const n of fs.readdirSync(path.join(REPO_ROOT, 'templates', 'skills'))) {
    const p = skills.parseSkillMd(fs.readFileSync(path.join(REPO_ROOT, 'templates', 'skills', n, 'SKILL.md'), 'utf8'));
    assert.ok(!('error' in p), n);
    const d = (p as any).data;
    assert.ok(String(d.description).length + String(d.when_to_use ?? '').length <= 200, `${n}: ${String(d.description).length}`);
    assert.match(d.description, /\bUse (?:when|for|to)\b/, n);
  }
});
