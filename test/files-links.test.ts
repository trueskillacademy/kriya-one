import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// Kriya's folders behind a link (macOS: /var is /private/var): its files are served, and a link leading out still is not.
const top = fs.realpathSync(tmpDir('files-links-'));
const put = (...p: string[]) => {
  const f = path.join(top, ...p);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, 'x');
  return f;
};
for (const f of [['home', 'uploads', 'a.txt'], ['home', 'state', 'state.json'], ['home', '.one', 'one.json'], ['home', '.ssh', 'id'], ['shared', 'b.txt'], ['outside', 'c.txt'], ['shared-2', 'd.txt'], ['work', 'w1', 'e.txt']]) put(...f);
fs.symlinkSync(top, path.join(top, 'link'));
const via = (...p: string[]) => path.join(top, 'link', ...p);
process.env.UPA_HOME = via('home');
process.env.UPA_FILE_ROOTS = via('shared');
const { allowedFile, secretFile } = await import('../server/files.ts');
const { store } = await import('../server/store.ts');

test('a folder of Kriya’s behind a link: its files are allowed by either name', () => {
  for (const f of [['home', 'uploads', 'a.txt'], ['shared', 'b.txt']]) {
    assert.equal(allowedFile(via(...f)), via(...f));
    assert.equal(allowedFile(path.join(top, ...f)), path.join(top, ...f));
  }
});

test('a link leading out of an allowed folder stays refused, and so does everything beside it', () => {
  fs.symlinkSync(path.join(top, 'outside', 'c.txt'), path.join(top, 'shared', 'file-link'));
  fs.symlinkSync(path.join(top, 'outside'), path.join(top, 'home', 'uploads', 'dir-link'));
  for (const f of [via('shared', 'file-link'), via('home', 'uploads', 'dir-link', 'c.txt'), via('outside', 'c.txt'), via('shared-2', 'd.txt'), via('shared', '..', 'outside', 'c.txt'), path.join(top, 'outside', 'c.txt'), top, '/etc/passwd']) assert.equal(allowedFile(f), null, f);
});

test('Kriya’s own secrets stay refused by every name', () => {
  fs.symlinkSync(path.join(top, 'home', 'state'), path.join(top, 'shared', 'state-link'));
  for (const f of [['home', 'state', 'state.json'], ['home', '.one', 'one.json'], ['home', '.ssh', 'id'], ['shared', 'state-link', 'state.json']]) for (const at of [via(...f), path.join(top, ...f)]) assert.equal(allowedFile(at), null, at);
  assert.equal(secretFile(path.join(top, 'home', 'state', 'state.json')), true);
});

test('a folder swapped for a link later opens nothing; nor does a worker’s folder that is a link', () => {
  fs.renameSync(path.join(top, 'shared'), path.join(top, 'shared-old'));
  fs.symlinkSync(path.join(top, 'outside'), path.join(top, 'shared'));
  assert.equal(allowedFile(via('shared', 'c.txt')), null);
  fs.symlinkSync(path.join(top, 'outside'), path.join(top, 'work', 'w2'));
  store.state.workers.push({ id: 'w1', folder: path.join(top, 'work', 'w1'), extraDirs: [] } as any, { id: 'w2', folder: path.join(top, 'work', 'w2'), extraDirs: [] } as any);
  assert.ok(allowedFile(path.join(top, 'work', 'w1', 'e.txt')));
  assert.equal(allowedFile(path.join(top, 'work', 'w2', 'c.txt')), null);
});
