import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { tmpDir } from './harness.ts';
import { ensureDir } from '../server/one.ts';
import { disk } from '../server/ownfile.ts';

// Kriya One on a Mac with colima (macOS Virtualization.Framework, virtiofs), as a real Mac showed it (0.4.8-rc.5): a
// file keeps the uid that wrote it, but every folder reads as root's (0), and chown does nothing. 0.4.7 trusted its
// folder only when it read as the server's own uid, so each restart moved .one aside: the reporter's data folder had
// .one.untrusted-1796141165466 (the setup: password, setupDone, Antigravity), .one.untrusted-1796141405713 (empty) and
// an empty .one. Here lstat is that file sharing (ownfile.ts disk), the rest is the real disk.

const realLstat = disk.lstat;
afterEach(() => void (disk.lstat = realLstat));

/** colima's virtiofs under `root`: folders read as root's, files as written. */
function colima(root: string) {
  disk.lstat = (p: string) => {
    const s = fs.lstatSync(p);
    if (!s.isDirectory() || !path.resolve(p).startsWith(root)) return s;
    return Object.assign(Object.create(Object.getPrototypeOf(s)), s, { uid: 0, gid: 0 }) as fs.Stats;
  };
}
const put = (folder: string, j: unknown) => (fs.mkdirSync(folder, { recursive: true }), fs.writeFileSync(path.join(folder, 'one.json'), JSON.stringify(j)));
const read = (folder: string) => JSON.parse(fs.readFileSync(path.join(folder, 'one.json'), 'utf8'));
const SETUP = { password: { scrypt: { salt: 's', hash: 'h', N: 16384 } }, setupDone: true, name: 'Therapist', engine: { id: 'agy', model: '', effort: '' } };
const EMPTY = { password: null, setupDone: false, name: null, engine: null };

for (const [how, env] of [
  ['the entrypoint found chown does nothing (KRIYA_ONE_OWNERS=lost)', { KRIYA_ONE_OWNERS: 'lost' }],
  ['the server’s own probe (a folder it makes reads as root’s)', {}],
] as const) {
  test(`colima: the reporter’s data folder gets its setup back: ${how}`, () => {
    const home = tmpDir('colima-');
    colima(home);
    const d = path.join(home, '.one');
    put(`${d}.untrusted-1796141165466`, SETUP);
    fs.writeFileSync(path.join(`${d}.untrusted-1796141165466`, 'mail.json'), '{}');
    put(`${d}.untrusted-1796141405713`, EMPTY);
    put(d, EMPTY);
    const r = ensureDir(d, env);
    assert.equal(r.ownersKept, false, 'owners are not kept here');
    assert.equal(r.recovered, `${d}.untrusted-1796141165466`, 'the older folder, the one with the password, comes back');
    assert.equal(r.movedAside, '', 'nothing is moved aside');
    assert.equal(read(d).name, 'Therapist');
    assert.ok(read(d).password.scrypt, 'the password she chose');
    assert.equal(read(d).engine.id, 'agy', 'the engine she chose');
    assert.ok(fs.existsSync(path.join(d, 'mail.json')), 'the whole folder');
    const names = fs.readdirSync(home).sort();
    assert.ok(names.includes('.one.untrusted-1796141405713'), 'the newer empty one stays aside');
    assert.equal(names.filter((n) => n.startsWith('.one.replaced-')).length, 1, 'the empty one in use is kept');
    assert.equal(names.filter((n) => /^\.one\.untrusted-/.test(n)).length, 1, 'no new folder moved aside');
    // The next start (a restart, Docker or the Mac restarting): the same folder, still set up.
    const again = ensureDir(d, env);
    assert.equal(again.recovered, '');
    assert.equal(again.movedAside, '');
    assert.equal(read(d).name, 'Therapist');
  });

  test(`colima: a setup made here survives the restart that Finish does: ${how}`, () => {
    const home = tmpDir('colima-new-');
    colima(home);
    const d = path.join(home, '.one');
    assert.equal(ensureDir(d, env).movedAside, '', 'first start');
    put(d, SETUP); // Finish
    const r = ensureDir(d, env); // the restart onto Antigravity
    assert.equal(r.movedAside, '', 'the folder reads as root’s, and stays');
    assert.equal(read(d).name, 'Therapist');
    assert.deepEqual(fs.readdirSync(home).filter((n) => n !== '.one'), [], 'nothing moved aside, no probe left behind');
  });
}

test('Linux (owners kept): a folder of another account of the container (root) is still moved aside', () => {
  const home = tmpDir('linux-');
  const d = path.join(home, '.one');
  put(d, SETUP);
  // Only .one reads as root's (a plant); the parent keeps owners, so the probe says kept.
  disk.lstat = (p: string) => {
    const s = fs.lstatSync(p);
    return path.resolve(p) === d ? (Object.assign(Object.create(Object.getPrototypeOf(s)), s, { uid: 0 }) as fs.Stats) : s;
  };
  if (process.getuid?.() === 0) return; // as root, root's folder is the server's own
  const r = ensureDir(d, {});
  assert.equal(r.ownersKept, true);
  assert.match(r.movedAside, /\.one\.untrusted-\d+$/);
});
