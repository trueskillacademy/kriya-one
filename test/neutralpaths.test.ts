import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// The code is public: its documents name no real person's home folder (INTEGRATOR-NOTES.md once did). Made-up names are fine;
// a new one is added here.

const REPO = path.resolve(import.meta.dirname, '..');
const MADE_UP = new Set(['agent', 'a', 'u', 'x', 'me', 'you', 'user', 'ana', 'ann', 'alice', 'asha', 'kriyatest', 'First', 'José', 'Shared', 'Public']);
const documents = (dir: string): string[] => fs.readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? documents(path.join(dir, e.name)) : e.name.endsWith('.md') ? [path.join(dir, e.name)] : []));
const files = [...fs.readdirSync(REPO).filter((f) => f.endsWith('.md')), ...documents('docs'), ...documents('web/help')];

test('no document names a person’s home folder', () => {
  assert.ok(files.includes('INTEGRATOR-NOTES.md') && files.length > 20, `${files.length} documents`);
  const found = files.flatMap((f) => [...fs.readFileSync(path.join(REPO, f), 'utf8').matchAll(/(?<![\w.])(?:\/home\/|\/Users\/|[A-Z]:\\Users\\)([\p{L}][\p{L}\w.-]*)/gu)].filter((m) => !MADE_UP.has(m[1]!)).map((m) => `${f}: ${m[0]}`));
  assert.deepEqual(found, []);
});

test('the Windows starter’s example of a split path uses the made-up name of that path', () => {
  const t = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.ps1'), 'utf8');
  const [, folder, word] = t.match(/\/TR .*C:\\Users\\([^\\]+)\\[\s\S]{0,200}?Invalid argument\/option - '(\w+)'/)!;
  assert.ok(folder!.split(' ').includes(word!), `${word} is not in "${folder}"`);
});
