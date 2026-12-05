import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

// SEC1 on Docker Desktop (Mac/Windows, 0.4.12): a bind mount there ("fakeowner") shows owners and modes but enforces
// neither for a non-root user, so the agent user (the engines, MCP servers, app backends) could read state.json,
// .one and the browser profile. The installer puts those on Docker volumes there (deploy/one/install.sh); the
// entrypoint probes, as the agent user, whether they are protected (KRIYA_ONE_PERMS) and the Command jail card says
// so; Claude Code's own Read is denied on them; and the server's .one being a mount point (a volume) is never
// renamed aside (EBUSY: the crash loop the Mac prototype hit).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = tmpDir('kriya-perms-');
for (const k of ['KRIYA_ONE_PERMS', 'KRIYA_ONE_PERMS_OPEN', 'KRIYA_ONE_VOLUMES']) delete process.env[k];
Object.assign(process.env, { KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_AGENT_NAME: 'Asha' });
const jail = await import('../server/jail.ts');
const { ensureDir } = await import('../server/one.ts');
const { disk } = await import('../server/ownfile.ts');
const { filesState } = await import('../web/one/cards/filestate.js');

const realLstat = disk.lstat;
afterEach(() => void (disk.lstat = realLstat));

test("Claude Code's Read is denied on the server's state, .one and the browser profile", () => {
  const deny = jail.claudeDenyRules('/home/agent', '/agent');
  for (const r of ['Read(//agent/state/**)', 'Read(//agent/.one/**)', 'Read(//agent/tool-data/web-browser/profile/**)', 'Edit(//agent/state/**)', 'Write(//agent/state/**)']) assert.ok(deny.includes(r), r);
});

test('file protection as the entrypoint probed it (KRIYA_ONE_PERMS), and on Docker volumes or not', () => {
  assert.deepEqual(jail.fileProtection({ KRIYA_ONE_PERMS: 'enforced', KRIYA_ONE_VOLUMES: '1' }), { state: 'on', open: [], volumes: true });
  assert.deepEqual(jail.fileProtection({ KRIYA_ONE_PERMS: 'enforced' }), { state: 'on', open: [], volumes: false });
  assert.deepEqual(jail.fileProtection({ KRIYA_ONE_PERMS: 'unenforced', KRIYA_ONE_PERMS_OPEN: '/agent/state,/agent/.one' }), { state: 'off', open: ['/agent/state', '/agent/.one'], volumes: false });
  // Outside the image (tests, a dev server): nothing probed.
  assert.equal(jail.fileProtection({}).state, 'unknown');
  // A value the entrypoint never writes is not "on".
  assert.equal(jail.fileProtection({ KRIYA_ONE_PERMS: 'yes' }).state, 'unknown');
});

test('the Command jail card says honestly whether files are protected', () => {
  const on = filesState({ state: 'on', open: [], volumes: true })!;
  assert.equal(on.tone, 'ok');
  assert.match(on.label, /File protection: on/);
  assert.match(on.line, /Docker volumes/);
  const off = filesState({ state: 'off', open: ['/agent/state', '/agent/.one'], volumes: false })!;
  assert.equal(off.tone, 'down');
  assert.match(off.label, /File protection: off/);
  assert.match(off.line, /doesn.t enforce file permissions/);
  assert.match(off.line, /\/agent\/state, \/agent\/\.one/);
  assert.match(off.line, /only the command jail/);
  assert.match(off.line, /kriya-one update/);
  assert.equal(filesState(undefined), null, 'an older server: no line');
  assert.equal(filesState({ state: 'unknown', open: [], volumes: false }), null);
  const card = fs.readFileSync(path.join(REPO, 'web', 'one', 'cards', 'security.js'), 'utf8');
  assert.match(card, /filesState\(S\.jail\?\.files\)/);
  assert.match(card, /data-files/);
});

test('the server status carries the file protection with the jail', () => {
  assert.ok('files' in jail.jailStatus(true));
  const src = fs.readFileSync(path.join(REPO, 'server', 'session.ts'), 'utf8');
  // Deny rules also when the files aren't protected (the jail may be off there too).
  assert.match(src, /fileProtection\(\)\.state === 'off'/);
});

test(".one on a Docker volume (a mount point) that isn't trusted: its contents are moved aside, never the mount (EBUSY)", () => {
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

test('the entrypoint probes as the agent user (no groups, no capabilities), not by chown+stat; browser-user trusts a profile volume', () => {
  const ep = fs.readFileSync(path.join(REPO, 'docker', 'entrypoint'), 'utf8');
  assert.match(ep, /setpriv --reuid=agent --regid=agent --clear-groups --inh-caps=-all cat/);
  assert.match(ep, /for d in "\$A\/state" "\$A\/\.one" "\$A\/tool-data\/web-browser\/profile"/);
  assert.match(ep, /export KRIYA_ONE_PERMS KRIYA_ONE_PERMS_OPEN KRIYA_ONE_VOLUMES/);
  // After browser-user (the profile's owner set) and before the server starts.
  assert.ok(ep.indexOf('perm_open "$pd"') > ep.indexOf('docker/browser-user "$A"'));
  assert.ok(ep.indexOf('perm_open "$pd"') < ep.indexOf('--reuid=upa'));
  const bu = fs.readFileSync(path.join(REPO, 'docker', 'browser-user'), 'utf8');
  assert.match(bu, /mountpoint -q "\$P"/);
});
