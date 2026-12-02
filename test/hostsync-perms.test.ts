import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// R17 (0.4.10): a joined machine's job folder copied back into the shared folder (server/hosts/tar.ts unpack, called
// by hostlink.syncOut). The master (the agent's uid, in its container) made the folder and its sub-folders before the
// start; the copy-back runs as the server's uid and wrote a temp file next to every file, so in a sub-folder the
// master made 0755 every file failed with EACCES ("open '…/web/.bench.html.kriya-7-….tmp'"), even unchanged ones.
// Here a folder this process can't write (0555) stands for "made by another uid": the same EACCES on open(O_CREAT).

const tar = await import('../server/hosts/tar.ts');
const root = tmpDir('upa-hostsync-');
const MB = 64 * 2 ** 20;

/** A tar of `dir` as the host sends it back (same walk/pack as the launchpad's syncin, so mtimes in whole seconds). */
async function tarOf(dir: string) {
  const { entries } = tar.walk(dir, { maxBytes: MB });
  const parts: Buffer[] = [];
  for await (const b of tar.pack(entries)) parts.push(b);
  return Buffer.concat(parts);
}

/** `rel` → content files under `dir`, mtime set to `t` (seconds), like a copy the host kept unchanged. */
function write(dir: string, files: Record<string, string>, t = 1_760_000_000) {
  for (const [rel, s] of Object.entries(files)) {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, s);
    fs.utimesSync(f, t, t);
  }
}

const locked: string[] = [];
const lock = (d: string) => (fs.chmodSync(d, 0o555), locked.push(d));
after(() => {
  for (const d of locked) fs.chmodSync(d, 0o755);
});

const TEN = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`web/${i ? `page${i}` : '.bench'}.html`, `<p>${i}</p>\n`]));

describe('copy-back into a folder the master prepared (R17)', { concurrency: false }, () => {
  test('unchanged files in a sub-folder the server cannot write: nothing fails, nothing is written', async () => {
    const shared = path.join(root, 'a-shared');
    const host = path.join(root, 'a-host');
    write(shared, TEN);
    write(host, { ...TEN, 'report.md': '# done\n' });
    lock(path.join(shared, 'web'));
    const r = await tar.unpack(Readable.from([await tarOf(host)]), shared, { maxBytes: MB });
    assert.deepEqual(r.skipped, [], 'no file skipped');
    assert.equal(r.unchanged, 10, 'the 10 files in web/ are unchanged');
    assert.equal(r.files, 1, 'only report.md written');
    assert.equal(fs.readFileSync(path.join(shared, 'report.md'), 'utf8'), '# done\n');
    assert.deepEqual(fs.readdirSync(path.join(shared, 'web')).filter((n) => n.endsWith('.tmp')), [], 'no temp file left');
  });

  test('same bytes, another mtime (a host that did not keep it): still unchanged, by content', async () => {
    const shared = path.join(root, 'b-shared');
    const host = path.join(root, 'b-host');
    write(shared, TEN);
    write(host, TEN, 1_760_000_500);
    lock(path.join(shared, 'web'));
    const r = await tar.unpack(Readable.from([await tarOf(host)]), shared, { maxBytes: MB });
    assert.deepEqual(r.skipped, []);
    assert.equal(r.unchanged, 10);
  });

  test('a changed file there: written in place when the file itself is writable; else a clear per-file failure', async () => {
    const shared = path.join(root, 'c-shared');
    const host = path.join(root, 'c-host');
    write(shared, { 'web/app.js': 'old();\n', 'web/ro.js': 'old();\n' });
    fs.chmodSync(path.join(shared, 'web/app.js'), 0o666);
    fs.chmodSync(path.join(shared, 'web/ro.js'), 0o444);
    write(host, { 'web/app.js': 'new(); // longer\n', 'web/ro.js': 'new();!\n', 'web/new.js': 'x\n' }, 1_760_000_900);
    lock(path.join(shared, 'web'));
    const r = await tar.unpack(Readable.from([await tarOf(host)]), shared, { maxBytes: MB });
    assert.equal(fs.readFileSync(path.join(shared, 'web/app.js'), 'utf8'), 'new(); // longer\n');
    assert.equal(r.files, 1);
    assert.equal(r.skipped.length, 2, r.skipped.join('\n'));
    for (const s of r.skipped) {
      assert.match(s, /^web\/(ro|new)\.js \(/);
      assert.match(s, /EACCES|permission/i);
      assert.match(s, /web\/ is not writable/);
    }
    assert.equal(fs.readFileSync(path.join(shared, 'web/ro.js'), 'utf8'), 'old();\n');
  });

  test('openUp: the job folder made writable for the copy-back when it is prepared (folders this uid owns)', () => {
    const shared = path.join(root, 'd-shared');
    write(shared, { 'web/a.html': 'a', 'web/deep/b.html': 'b', 'top.txt': 't' });
    fs.chmodSync(path.join(shared, 'web/deep'), 0o555);
    fs.chmodSync(path.join(shared, 'web'), 0o555);
    const r = tar.openUp(shared);
    assert.deepEqual(r.left, []);
    assert.deepEqual(r.fixed.sort(), ['web', 'web/deep']);
    for (const d of ['web', 'web/deep']) assert.equal(fs.statSync(path.join(shared, d)).mode & 0o770, 0o770, d);
    // Not this uid's (another uid passed): handed to the owner's chmod (the session user, through sudo in the
    // container); what it fixed counts, what stays is told.
    lock(path.join(shared, 'web'));
    const asked: string[][] = [];
    const r2 = tar.openUp(shared, (dirs) => (asked.push(dirs.map((d) => path.relative(shared, d))), false), -1);
    assert.deepEqual(asked, [['web']]);
    assert.deepEqual(r2.left, ['web']);
    const r3 = tar.openUp(shared, (dirs) => (dirs.forEach((d) => fs.chmodSync(d, 0o775)), true), -1);
    assert.deepEqual([r3.fixed, r3.left], [['web'], []]);
  });

  test('folders the copy-back makes are group-writable (the master writes in them afterwards)', async () => {
    const shared = path.join(root, 'e-shared');
    const host = path.join(root, 'e-host');
    write(host, { 'out/x/y.txt': 'y' });
    fs.mkdirSync(shared);
    const old = process.umask(0o002);
    try {
      await tar.unpack(Readable.from([await tarOf(host)]), shared, { maxBytes: MB });
    } finally {
      process.umask(old);
    }
    for (const d of ['out', 'out/x']) assert.equal(fs.statSync(path.join(shared, d)).mode & 0o070, 0o070, d);
  });
});
