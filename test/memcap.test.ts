import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// MEMCAP1 item 1 (server/memcap.ts): the memory index has a size it should stay under (default 5,000 tokens, a setting).
// Whichever way memory/MEMORY.md was written, the assistant hears of it: which lines are too long, what could go to
// MEMORY-ARCHIVE.md. Kriya never changes the file itself and never refuses a write.

const HOME = tmpDir('kriya-memcap-');
Object.assign(process.env, { UPA_HOME: path.join(HOME, 'agent'), UPA_SERVICES_FILE: path.join(HOME, 'services.json') });
fs.writeFileSync(path.join(HOME, 'services.json'), '{"services":{}}');
const { paths } = await import('../server/config.ts');
const { store } = await import('../server/store.ts');
store.load();
const cap = await import('../server/memcap.ts');
const guard = await import('../server/guard.ts');
const memlog = await import('../server/memlog.ts');
const { oneSetting } = await import('../server/onesettingsreg.ts');
const mem = await import('../server/memsearch.ts');
const saved = new Map<string, unknown>();
cap.init({ read: <T>(n: string) => (saved.get(n) as T) ?? null, write: (n, d) => void saved.set(n, d) });
after(() => (mem._reset(), memlog._reset()));

fs.mkdirSync(paths.memory, { recursive: true });
fs.mkdirSync(paths.state, { recursive: true });
const INDEX = path.join(paths.memory, 'MEMORY.md');
const line = (i: number, n = 90) => `- [fact ${i}](fact-${i}.md): ${'word '.repeat(Math.ceil(n / 5)).slice(0, n)}`;
const write = (lines: string[]) => fs.writeFileSync(INDEX, `# Memory index\n\n${lines.join('\n')}\n`);
const many = (n: number) => Array.from({ length: n }, (_, i) => line(i));
memlog.scan('start');

test('a small index: nothing to say; no index at all: nothing either', () => {
  assert.equal(cap.pendingNote().note, '');
  write(many(5));
  assert.equal(cap.pendingNote().note, '');
  assert.equal(cap.check().level, 'ok');
});

test('the setting: 5,000 tokens by default, a whole number from 1,000 to 20,000', async () => {
  const s = oneSetting('memory.indexTokens')!;
  assert.equal(await s.get(), 5000);
  assert.equal(s.approval, 'ask');
  await s.set!(8000);
  assert.equal(await s.get(), 8000);
  await assert.rejects(async () => s.set!(10), /1,000 to 20,000/);
  await assert.rejects(async () => s.set!('a lot'), /1,000 to 20,000/);
  await s.set!(null);
  assert.equal(await s.get(), 5000);
});

test('near the limit: a warning with the sizes', () => {
  write(many(140));
  const c = cap.check();
  assert.equal(c.level, 'near');
  assert.match(cap.pendingNote().note, /^\[memory index\] .*close to its limit/);
});

test('over it: the exact lines that are too long, and what could move to the archive', () => {
  write([...many(170), `- [long](long.md): ${'detail '.repeat(90)}`, '- [move](move.md): FINISHED in October: the shop moved']);
  const { note } = cap.pendingNote();
  assert.match(note, /over its limit/);
  assert.match(note, /line 173 \(\d{3} characters\): "- \[long\]/);
  assert.match(note, /line 174: "- \[move\]\(move\.md\): FINISHED/);
  assert.match(note, /MEMORY-ARCHIVE\.md/);
  assert.match(note, /ask the user/i);
  assert.match(note, /Kriya changed nothing/);
});

test('it never touches the file, and says it once until the index grows', () => {
  const before = fs.readFileSync(INDEX, 'utf8');
  const p = cap.pendingNote();
  assert.notEqual(p.note, '', 'a turn that failed is told again');
  p.commit();
  assert.equal(cap.pendingNote().note, '');
  fs.writeFileSync(INDEX, before.replace(`${line(3)}\n`, '')); // smaller, still over
  assert.equal(cap.pendingNote().note, '');
  fs.appendFileSync(INDEX, `${line(900)}\n${line(901)}\n`);
  assert.notEqual(cap.pendingNote().note, '');
  cap.pendingNote().commit();
  assert.ok(!fs.existsSync(path.join(paths.memory, 'MEMORY-ARCHIVE.md')), 'Kriya makes no archive by itself');
});

test('a Write or Edit of the index is told at once by the hook, and not again before the next turn', () => {
  fs.appendFileSync(INDEX, `${line(902)}\n`);
  const r = guard.toolEvent('master', { tool: 'Edit', path: INDEX });
  assert.match(r.context ?? '', /over its limit/);
  assert.equal(cap.pendingNote().note, '');
  assert.equal(guard.toolEvent('master', { tool: 'Edit', path: path.join(paths.memory, 'fact-1.md') }).context, undefined);
});

test('a write no hook sees (a shell command, the panel, another program) is told before the next turn', () => {
  fs.appendFileSync(INDEX, `${line(903)}\n`);
  assert.match(cap.pendingNote().note, /over its limit/);
});

test('back under it: quiet, and a later overrun is told again', () => {
  write(many(5));
  assert.equal(cap.pendingNote().note, '');
  write(many(200));
  assert.match(cap.pendingNote().note, /over its limit/);
});

test('memory_search finds what is in the archive', async () => {
  fs.writeFileSync(path.join(paths.memory, 'MEMORY-ARCHIVE.md'), '# Memory archive\n\n## Courier\n\nWe chose the courier Bluebird because it collects on Saturdays.\n');
  const r = await mem.search({ query: 'courier Bluebird Saturdays' });
  assert.match(JSON.stringify(r), /MEMORY-ARCHIVE\.md/);
  assert.match(JSON.stringify(r), /collects on Saturdays/);
});
