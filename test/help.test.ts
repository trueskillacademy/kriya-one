import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';
import { excerpt, helpEntries, helpHighlighted, markHelpSeen, parseGuide, parseHelpHref, searchHelp, slug, tocOf } from '../web/help/helplib.js';
import { STEPS } from '../web/help/steps.js';

// Kriya One's in-app Help (web/help/, server/help.ts): the first-run highlight's logic (per user, the first open
// kept), the guide's parsing, search and links, the bundled content's integrity (10 steps, a WebP screenshot each, every
// "More in the guide" and internal link pointing at a real section), and the server side in process: the per-user
// record in state/help-seen.json and the agent's help_lookup.

const REPO = path.resolve(import.meta.dirname, '..');
const GUIDE = fs.readFileSync(path.join(REPO, 'web', 'help', 'guide.md'), 'utf8');
const SECTIONS = parseGuide(GUIDE);

// ---------------------------------------------------------------- the first-run highlight

test('the Help button is highlighted until that user opens Help once; the first open is kept', () => {
  assert.equal(helpHighlighted(null, 'owner'), true, 'no record: highlighted');
  assert.equal(helpHighlighted({}, 'owner'), true);
  assert.equal(helpHighlighted('garbage', 'owner'), true, 'a broken record counts as never opened');
  const t1 = new Date('2026-11-30T08:00:00Z');
  const b1 = markHelpSeen({}, 'owner', t1);
  assert.deepEqual(b1, { owner: '2026-11-30T08:00:00.000Z' });
  assert.equal(helpHighlighted(b1, 'owner'), false, 'opened once: no highlight');
  assert.equal(helpHighlighted(b1, 'u_abc123'), true, 'another user still sees it');
  const b2 = markHelpSeen(b1, 'owner', new Date('2026-12-01T08:00:00Z'));
  assert.equal(b2.owner, '2026-11-30T08:00:00.000Z', 'opening it again keeps the first time');
  const b3 = markHelpSeen(b2, 'u_abc123', t1);
  assert.deepEqual(Object.keys(b3).sort(), ['owner', 'u_abc123']);
  assert.notEqual(b3, b2, 'a new record, the old one untouched');
  assert.deepEqual(markHelpSeen(['x'], 'owner', t1), { owner: t1.toISOString() }, 'an array is not a record');
});

// ---------------------------------------------------------------- the guide

test('slug, sections and the table of contents', () => {
  assert.equal(slug('Talk and voice'), 'talk-and-voice');
  assert.equal(slug('Files & Outputs'), 'files-and-outputs');
  assert.equal(slug('Other devices (HTTPS)'), 'other-devices-https');
  const s = parseGuide('Intro text.\n\n## One\nA\n### Part\nB\n```\n## not a heading\n```\n## One\nC\n### Two\n## Two\n');
  assert.deepEqual(s.map((x) => [x.id, x.level, x.parent]), [['intro', 2, 'intro'], ['one', 2, 'one'], ['part', 3, 'one'], ['one-2', 2, 'one-2'], ['two-2', 3, 'one-2'], ['two', 2, 'two']], 'a ## section owns its slug');
  assert.match(s[2]!.body, /## not a heading/, 'a heading inside a code fence is text');
  assert.deepEqual(tocOf(s), [{ id: 'one', title: 'One', parts: [{ id: 'part', title: 'Part' }] }, { id: 'one-2', title: 'One', parts: [{ id: 'two-2', title: 'Two' }] }, { id: 'two', title: 'Two', parts: [] }]);
});

test('help links: the steps, a step, the guide, a section; anything else is not a help link', () => {
  assert.deepEqual(parseHelpHref('/help'), { view: 'steps', id: '' });
  assert.deepEqual(parseHelpHref('/help#step-talk'), { view: 'steps', id: 'talk' });
  assert.deepEqual(parseHelpHref('/help#guide'), { view: 'guide', id: '' });
  assert.deepEqual(parseHelpHref('/help#memory'), { view: 'guide', id: 'memory' });
  assert.deepEqual(parseHelpHref('#help/skills'), { view: 'guide', id: 'skills' });
  for (const x of ['/helpx', 'https://example.com/help#memory', '/setup#settings/voice', '/help#<script>', null, '']) assert.equal(parseHelpHref(x), null, String(x));
});

test('search: a question finds the right step or section first', () => {
  const entries = helpEntries(STEPS, SECTIONS);
  const top3 = (q: string) => searchHelp(entries, q).slice(0, 3).map((h) => h.id);
  const has = (q: string, ...ids: string[]) => {
    const got = top3(q);
    for (const id of ids) assert.ok(got.includes(id), `"${q}" → ${id} in the top 3 (${got.join(', ')})`);
  };
  has('how do I talk to it?', 'step-talk');
  has('approve', 'step-approvals', 'approvals');
  has('where is my memory', 'step-memory');
  has('how do I add a skill', 'step-skills', 'adding-a-skill');
  has('pair my phone', 'phone');
  has('keyboard shortcuts', 'keyboard-shortcuts');
  assert.ok(searchHelp(entries, 'vault').some((h) => h.id === 'vault-secrets-and-one-time-codes' || h.id === 'security-and-logins'), 'the vault is found');
  assert.deepEqual(searchHelp(entries, 'how do I'), [], 'only stop words: nothing');
  assert.deepEqual(searchHelp(entries, 'zzqx'), []);
  assert.match(excerpt('One two three. The microphone needs HTTPS here.', 'microphone'), /microphone needs HTTPS/);
});

// ---------------------------------------------------------------- the content

test('Getting started: 10 steps, short, each with a prompt, a WebP screenshot and a guide section that exists', () => {
  assert.equal(STEPS.length, 10, 'at most 10 steps (and we use them all)');
  assert.equal(new Set(STEPS.map((s) => s.id)).size, 10, 'unique ids');
  const ids = new Set(SECTIONS.map((s) => s.id));
  for (const s of STEPS) {
    assert.match(s.id, /^[a-z0-9-]+$/);
    assert.ok(s.title.length <= 40, `${s.id}: a short title`);
    assert.ok((s.text.match(/[.!?](\s|$)/g) ?? []).length <= 3 && s.text.length <= 230, `${s.id}: one or two lines (${s.text.length} characters)`);
    assert.ok(s.prompt.length > 10 && s.prompt.length <= 120, `${s.id}: a prompt to try`);
    assert.ok(s.alt.length > 10, `${s.id}: alt text`);
    assert.ok(s.more && ids.has(s.more), `${s.id}: "More in the guide" → #${s.more} exists`);
    assert.equal(SECTIONS.find((x) => x.id === s.more)!.level, 2, `${s.id}: "More in the guide" → a whole section`);
    const img = fs.readFileSync(path.join(REPO, 'web', 'help', 'img', `${s.id}.webp`));
    assert.equal(img.subarray(0, 4).toString('latin1'), 'RIFF', `${s.id}.webp is RIFF`);
    assert.equal(img.subarray(8, 12).toString('latin1'), 'WEBP', `${s.id}.webp is WebP`);
    assert.ok(img.length < 200 * 1024, `${s.id}.webp is optimised (${img.length} bytes)`);
  }
  // The talk shortcut is Tab, F8 the second key (KB5; web/shortcuts-map.js DEFAULTS); F8 is still the clicker map's global key.
  const talk = STEPS.find((s) => s.id === 'talk')!;
  assert.match(talk.text, /Tab.*F8/);
  assert.deepEqual(talk.keys, ['Tab', 'F8']);
  const map = fs.readFileSync(path.join(REPO, 'web', 'clicker-map.js'), 'utf8');
  assert.match(map, /input: key\('F8'\), gesture: 'press', action: 'talk', global: true/, 'F8 is still the global talk key');
});

test('the guide: its sections, and every internal link goes to one', () => {
  const ids = new Set(SECTIONS.map((s) => s.id));
  for (const want of ['the-screen', 'chat', 'talk-and-voice', 'canvas', 'canvas-apps', 'approvals', 'memory', 'files-and-outputs', 'skills', 'workers', 'settings', 'devices', 'clicker', 'automations-and-the-task-board', 'keyboard-shortcuts', 'first-run-setup', 'troubleshooting']) {
    assert.ok(ids.has(want), `a section #${want}`);
  }
  const toc = tocOf(SECTIONS);
  for (const t of toc) assert.doesNotMatch(t.id, /-\d+$/, `${t.title}: a section's own slug (#${t.id})`);
  assert.ok(toc.length >= 12, `a table of contents (${toc.length} sections)`);
  for (const [, id] of GUIDE.matchAll(/\]\(#([a-z0-9-]+)\)/g)) assert.ok(ids.has(id!), `the link #${id} goes to a section`);
  for (const [, href] of GUIDE.matchAll(/\]\((\/[^)]*)\)/g)) assert.ok(parseHelpHref(href!), `${href} is a help link`);
  assert.doesNotMatch(GUIDE, /Esc[^\n]*interrupt/i, 'Esc does not interrupt a turn (only the button and the clicker do)');
  assert.match(GUIDE, /\*\*F8\*\*/);
});

// ---------------------------------------------------------------- the server, in process

test('server: the highlight per user in state/help-seen.json, and help_lookup', async () => {
  const HOME = tmpDir('kriya-help-');
  process.env.UPA_HOME = HOME;
  process.env.KRIYA_MODE = 'one';
  const help = await import('../server/help.ts');
  assert.equal(help.userKey(undefined), 'owner');
  assert.equal(help.userKey('u_0a1b2c'), 'u_0a1b2c');
  assert.equal(help.userKey('../../etc'), 'owner', 'only a staff uid is its own key');
  assert.equal(help.highlighted(undefined), true, 'a fresh install: highlighted');
  assert.deepEqual(help.markSeen(undefined), { highlight: false });
  assert.equal(help.highlighted(undefined), false);
  assert.equal(help.highlighted('u_0a1b2c'), true, 'per user');
  const rec = JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'help-seen.json'), 'utf8'));
  assert.deepEqual(Object.keys(rec), ['owner']);
  help.markSeen(undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'help-seen.json'), 'utf8')), rec, 'the first open is kept');

  const r = help.lookup('how do I add a skill?') as any;
  assert.ok(r.results.length >= 1 && r.results.length <= 3);
  const links = r.results.map((x: any) => x.link);
  assert.ok(links.includes('/help#step-skills') && links.includes('/help#adding-a-skill'), JSON.stringify(links));
  assert.ok(r.results.every((x: any) => x.title && x.excerpt && /^(Getting started, step \d+|All features guide)$/.test(x.kind)));
  assert.match(r.hint, /Markdown link/);
  const toc = help.lookup(undefined) as any;
  assert.equal(toc.steps.length, 10);
  assert.ok(toc.guide.some((g: any) => g.link === '/help#memory'));
  assert.match(help.helpSection(), /help_lookup/);
  // OD1: the assistant knows its own instance name (never display name, never repo paths) and the real phone-access command.
  const prevName = process.env.KRIYA_ONE_NAME;
  process.env.KRIYA_ONE_NAME = 'assistant';
  const hs = help.helpSection();
  assert.match(hs, /--name assistant/);
  assert.match(hs, /curl -fsSL https:\/\/getkriya\.in\/install\.sh \| sh -s -- --name assistant --https tailscale/);
  assert.doesNotMatch(hs, /deploy\/one\/reach\.sh/);
  process.env.KRIYA_ONE_NAME = 'work';
  assert.match(help.helpSection(), /curl -fsSL https:\/\/getkriya\.in\/install\.sh \| sh -s -- --name work --https tailscale/);
  const phoneHelp = help.lookup('open kriya from my phone tailscale') as any;
  assert.ok(phoneHelp.results.length >= 1, 'finds Open Kriya from other devices');
  const joined = phoneHelp.results.map((x: any) => `${x.title} ${x.excerpt}`).join('\n');
  assert.match(joined, /--name work --https tailscale|Turn on phone access/);
  assert.doesNotMatch(joined, /deploy\/one\/reach\.sh/);
  if (prevName === undefined) delete process.env.KRIYA_ONE_NAME;
  else process.env.KRIYA_ONE_NAME = prevName;
});

test('the UI and docs match what Kriya One does (found while writing the help)', () => {
  const read = (f: string) => fs.readFileSync(path.join(REPO, f), 'utf8');
  // Esc doesn't interrupt a turn (it closes things, cancels a recording, silences speech), so the button doesn't say so.
  const btn = read('web/index.html').match(/<button id="btn-interrupt"[^>]*>/)?.[0] ?? '';
  assert.ok(btn, 'the Interrupt button');
  assert.doesNotMatch(btn, /Esc/);
  // The docs list no bundled skill that isn't shipped (make-a-video was unbundled in 0.4.2).
  assert.ok(!fs.existsSync(path.join(REPO, 'templates/skills/make-a-video')));
  for (const f of ['docs/SKILLS.md', 'docs/USING.md']) assert.doesNotMatch(read(f), /make-a-video/, f);
  for (const skill of fs.readdirSync(path.join(REPO, 'templates/skills'))) {
    for (const f of ['docs/SKILLS.md', 'docs/USING.md']) assert.ok(read(f).includes(`\`${skill}\``), `${f} lists ${skill}`);
  }
  // The Tools view names Kriya One's secrets store in Kriya One, state/secrets.env otherwise.
  const tools = read('web/app/tools.js').match(/S\.mode === 'one'\n\s*\? h\('p'[^\n]*\.one\/secrets\.json[^\n]*\n\s*: h\('p'[^\n]*state\/secrets\.env/);
  assert.ok(tools, 'the Tools view is mode-aware about secrets');
});
