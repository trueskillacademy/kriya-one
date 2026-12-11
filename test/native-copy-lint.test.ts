// C1: what Kriya One shows people speaks about one computer, not a container. scripts/lint-native-copy.mjs scans the
// strings of web/ and server/ (and the help pages' text) for Docker-era words; `npm run lint` runs it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-ignore: a plain .mjs script
import { RULES, filesToCheck, stringsOf, checkText, lint } from '../scripts/lint-native-copy.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ids = (file: string, src: string) => checkText(file, src).map((f: { rule: string }) => f.rule);

test('the repo has no Docker-era words in what people see (including web/app/)', () => {
  const files = filesToCheck();
  const found = lint(files);
  assert.deepEqual(found.map((f: any) => `${f.file}:${f.line} ${f.word}`), []);
  assert.ok(files.length > 100, 'it scans web/ and server/');
  assert.ok(files.some((f: string) => f === 'web/app/devterm.js'), 'NAT-TERM1: web/app/ files are covered by native copy lint');
});

test('npm run lint runs the copy lint, and its CLI exits 0 on the repo', () => {
  const pkg = JSON.parse(execFileSync('node', ['-p', 'JSON.stringify(require("./package.json"))'], { cwd: REPO, encoding: 'utf8' }));
  assert.match(pkg.scripts.lint, /node scripts\/lint-native-copy\.mjs/);
  const out = execFileSync('node', ['scripts/lint-native-copy.mjs'], { cwd: REPO, encoding: 'utf8' });
  assert.match(out, /0 findings/);
});

test('every banned idea has a rule with a native replacement', () => {
  const have = new Set(RULES.map((r: { id: string }) => r.id));
  for (const id of ['docker', 'container', 'volume', 'colima', 'wsl', 'registry', 'cli-update', 'cli-logs', 'image', 'jail']) assert.ok(have.has(id), id);
  for (const r of RULES) assert.ok(r.use.length > 5, `${r.id} says what to write instead`);
});

test('it reads string literals, not comments, code or regexes', () => {
  const src = [
    "// It runs in a container: a comment is not copy",
    "/* Docker volumes here too */",
    "const re = /docker run --rm/;",
    "const a = 'It runs in one container on this machine.';",
    'const b = `Check docker ps for ${name} now`;',
    'const c = "plain";',
  ].join('\n');
  const s = stringsOf(src).map((p: { text: string; line: number }) => [p.line, p.text]);
  assert.ok(s.some(([l, t]: [number, string]) => l === 4 && /one container/.test(t)));
  assert.ok(s.some(([l, t]: [number, string]) => l === 5 && /docker ps/.test(t)));
  assert.ok(!s.some(([, t]: [number, string]) => /comment is not copy|Docker volumes|docker run/.test(t)));
  assert.deepEqual(ids('x.js', src).sort(), ['container', 'docker']);
});

test('the native wording passes; the Docker wording does not', () => {
  const bad: Array<[string, string]> = [
    ["'It runs in one container on this machine.'", 'container'],
    ["'Start Docker Desktop first, then try again.'", 'docker'],
    ["'Your chats are kept on the home volume.'", 'volume'],
    ["'With your own Colima: colima start.'", 'colima'],
    ["'It uses Docker inside your WSL Linux.'", 'wsl'],
    ["'image ghcr.io/trueskillacademy/kriya-one:latest'", 'registry'],
    ["'To update, run kriya-one update in a terminal.'", 'cli-update'],
    ["'See kriya-one logs for why.'", 'cli-logs'],
    ["'Or press Update in Kriya One Server.'", 'cli'],
    ["'It comes with VS Code in the Kriya One image.'", 'image'],
    ["'not limited by the command jail'", 'jail'],
  ];
  for (const [lit, rule] of bad) assert.ok(ids('web/app/x.js', `const s = ${lit};`).includes(rule), `${lit} → ${rule}`);
  for (const ok of [
    "'Kriya runs on this computer.'",
    "'Your chats stay in the Kriya data folder.'",
    "'Update it from Settings → Updates.'",
    "'Its logs: Settings → System → Logs.'",
  ]) assert.deepEqual(ids('x.ts', `const s = ${ok};`), [], ok);
});

test('identifiers and technical names are not copy', () => {
  // A one-word string is a key or a value, not a sentence (runtime: 'container', a CSS class, an id).
  assert.deepEqual(ids('x.ts', "const r = { runtime: 'container', cls: 'docker' };"), []);
  // Addresses and paths that happen to contain the word.
  assert.deepEqual(ids('x.ts', "const u = 'Kriya maps host.docker.internal to this computer';"), []);
  assert.deepEqual(ids('x.ts', "const p = 'when /.dockerenv is there, it skips the sandbox';"), []);
});

test('help pages are read as prose, and a line can opt out', () => {
  assert.deepEqual(ids('web/help/x.md', '# Help\nStart Docker first.\n'), ['docker']);
  assert.deepEqual(ids('web/help/x.md', 'With Docker, workers reach everything. <!-- native-copy: allow (a joined machine) -->\n'), []);
  assert.deepEqual(ids('x.ts', "throw new Error('no legacy Docker kriya-one.env found'); // native-copy: allow (migration)"), []);
  // In a multi-line template the opt-out is on the word's own line.
  const tpl = 'const t = `line one\nWith Docker, it can. // native-copy: allow\nIn a container too.`;';
  const f = checkText('x.ts', tpl);
  assert.deepEqual(f.map((x: { line: number; rule: string }) => [x.line, x.rule]), [[3, 'container']]);
});
