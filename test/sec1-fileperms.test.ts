import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

// SEC1: Claude Code's own Read is denied on the server's state, .one and the browser profile; and the server's .one
// being a mount point that isn't trusted is never renamed aside, only its contents (EBUSY: the crash loop a Mac hit).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = tmpDir('kriya-perms-');
Object.assign(process.env, { KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_AGENT_NAME: 'Asha' });
const jail = await import('../server/jail.ts');
const { ensureDir } = await import('../server/one.ts');
const { disk } = await import('../server/ownfile.ts');

const realLstat = disk.lstat;
afterEach(() => void (disk.lstat = realLstat));

test("Claude Code's Read is denied on the server's state, .one and the browser profile", () => {
  const deny = jail.claudeDenyRules('/home/agent', '/agent');
  for (const r of ['Read(//agent/state/**)', 'Read(//agent/.one/**)', 'Read(//agent/tool-data/web-browser/profile/**)', 'Edit(//agent/state/**)']) assert.ok(deny.includes(r), r);
  assert.ok(!deny.some((r) => r.startsWith('Write(')), 'Edit(...) covers Write without redundant Write(...) warnings');
});

test(".one on a mount point that isn't trusted: its contents are moved aside, never the mount (EBUSY)", () => {
  if (process.getuid?.() === 0) return;
  const home = tmpDir('mnt-');
  const d = path.join(home, '.one');
  fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'one.json'), '{"setupDone":true}');
  const parentDev = fs.lstatSync(home).dev;
  // .one reads as root's and on another device than its parent: a mount point.
  disk.lstat = (p: string) => {
    const s = fs.lstatSync(p);
    return path.resolve(p) === d ? (Object.assign(Object.create(Object.getPrototypeOf(s)), s, { uid: 0, dev: parentDev + 1 }) as fs.Stats) : s;
  };
  const r = ensureDir(d, {});
  assert.match(r.movedAside, /\.one\.untrusted-\d+$/);
  assert.ok(fs.statSync(d).isDirectory(), '.one is still there (the mount point)');
  assert.deepEqual(fs.readdirSync(d), [], 'and empty');
  assert.equal(fs.readFileSync(path.join(r.movedAside, 'one.json'), 'utf8'), '{"setupDone":true}');
});

test('.one whose rename fails with EBUSY (a mount point the device check missed): contents moved, no crash', () => {
  if (process.getuid?.() === 0) return;
  const home = tmpDir('busy-');
  const d = path.join(home, '.one');
  fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'secrets.json'), '{}');
  disk.lstat = (p: string) => {
    const s = fs.lstatSync(p);
    return path.resolve(p) === d ? (Object.assign(Object.create(Object.getPrototypeOf(s)), s, { uid: 0 }) as fs.Stats) : s;
  };
  const realRename = fs.renameSync;
  (fs as { renameSync: typeof fs.renameSync }).renameSync = (a, b) => {
    if (path.resolve(String(a)) === d) throw Object.assign(new Error(`EBUSY: resource busy or locked, rename '${a}'`), { code: 'EBUSY' });
    return realRename(a, b);
  };
  try {
    const r = ensureDir(d, {});
    assert.match(r.movedAside, /\.one\.untrusted-\d+$/);
    assert.deepEqual(fs.readdirSync(d), []);
    assert.ok(fs.existsSync(path.join(r.movedAside, 'secrets.json')));
  } finally {
    (fs as { renameSync: typeof fs.renameSync }).renameSync = realRename;
  }
});
