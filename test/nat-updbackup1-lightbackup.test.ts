// NAT-UPDBACKUP1 · the light backup taken before every update (scripts/update-backup.mjs). An update swapped only the
// app; a bad data migration could not be undone, and a full backup of a real 51 GB instance took over 10 minutes. Now
// every update path (Linux install.sh, the macOS / Windows app installers behind the Update button, the server's own
// updater) first copies the important pieces only: memory, skills, settings and env, automations, approvals, chat and
// session state, tool configs. Not canvas history, workspaces, uploads, caches, logs or engine transcripts: megabytes,
// seconds, the last 3 kept. "Roll back" restores that copy together with the previous app.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(REPO, 'scripts', 'update-backup.mjs');
const ub = await import(pathToFileURL(SCRIPT).href);

const put = (root: string, rel: string, body: string | Buffer, mode?: number) => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body);
  if (mode !== undefined) fs.chmodSync(f, mode);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

/** A fake instance (~/Kriya/<name>) shaped like a real one: the light pieces and the heavy ones beside them. */
function instance(): string {
  const inst = path.join(tmpDir('kriya-updbackup-'), 'Kriya', 't2-057-upd');
  put(inst, 'kriya-one.env', 'KRIYA_RUNTIME=native\nKRIYA_APP_ROOT=/x/app/current\nKRIYA_ONE_PORT=8811\n', 0o600);
  put(inst, 'agent/master/memory/MEMORY.md', '- [Prefs](prefs.md)\n');
  put(inst, 'agent/master/memory/prefs.md', 'likes short answers\n');
  put(inst, 'agent/master/workflows/daily.md', 'every morning\n');
  put(inst, 'agent/skills/pdf/SKILL.md', '# pdf\n');
  put(inst, 'agent/skills/pdf/scripts/run.py', 'print(1)\n');
  put(inst, 'agent/skills/pdf/node_modules/dep/index.js', 'x'.repeat(1000));
  put(inst, 'agent/.one/one.json', '{"engine":"claude"}\n');
  put(inst, 'agent/.one/secrets.json', '{"k":"v"}\n', 0o600);
  put(inst, 'agent/.one/hosts/settings.json', '{"ask":false}\n');
  put(inst, 'agent/state/state.json', '{"sessions":{}}\n');
  put(inst, 'agent/state/chat.jsonl', '{"from":"user","text":"hi"}\n');
  put(inst, 'agent/state/automations.json', '[{"id":"a1"}]\n');
  put(inst, 'agent/state/approvals.json', '[{"id":"p1"}]\n');
  put(inst, 'agent/state/secrets.env', 'X=1\n', 0o600);
  put(inst, 'agent/state/sessions/master/.claude/settings.json', '{}\n');
  put(inst, 'agent/state/sessions/master/.claude/projects/p/abc.jsonl', 'transcript\n'.repeat(100));
  put(inst, 'agent/state/sessions/master/.codex/sessions/2026/rollout.jsonl', 'rollout\n'.repeat(100));
  put(inst, 'agent/state/logs/today.log', 'log\n');
  put(inst, 'agent/tools/weather/tool.json', '{"name":"weather"}\n');
  put(inst, 'agent/tools/weather/node_modules/x/i.js', 'x');
  // The heavy parts, never in the light backup.
  put(inst, 'agent/canvas/history/1.html', '<p>old</p>');
  put(inst, 'agent/workspaces/proj/big.bin', Buffer.alloc(4096));
  put(inst, 'agent/uploads/photo.jpg', Buffer.alloc(4096));
  put(inst, 'agent/public/site/index.html', '<p>');
  put(inst, 'agent/.cache/ms-playwright/chrome', Buffer.alloc(4096));
  put(inst, 'logs/server.log', 'server log\n');
  put(inst, 'update-staging/downloads/kriya.tgz', Buffer.alloc(4096));
  return inst;
}

const rels = (m: { files: { path: string }[] }) => m.files.map((f) => f.path).sort();

describe('NAT-UPDBACKUP1: the light backup before an update', () => {
  test('create: the important pieces only, in seconds, with a manifest; the heavy parts left out', () => {
    const inst = instance();
    const t0 = Date.now();
    const m = ub.createBackup({ instDir: inst, fromVersion: '0.5.6', toVersion: '0.5.7', fromApp: '/x/app/0.5.6', reason: 'install.sh upgrade' });
    assert.ok(Date.now() - t0 < 5000, 'seconds, not minutes');
    assert.equal(m.format, 'kriya-update-backup-v1');
    assert.equal(m.fromVersion, '0.5.6');
    assert.equal(m.toVersion, '0.5.7');
    assert.equal(m.fromApp, '/x/app/0.5.6');
    assert.match(m.id, /^\d{8}T\d{6}Z-0\.5\.6$/);
    const got = rels(m);
    for (const want of [
      'kriya-one.env',
      'agent/master/memory/MEMORY.md',
      'agent/master/memory/prefs.md',
      'agent/master/workflows/daily.md',
      'agent/skills/pdf/SKILL.md',
      'agent/skills/pdf/scripts/run.py',
      'agent/.one/one.json',
      'agent/.one/secrets.json',
      'agent/.one/hosts/settings.json',
      'agent/state/state.json',
      'agent/state/chat.jsonl',
      'agent/state/automations.json',
      'agent/state/approvals.json',
      'agent/state/secrets.env',
      'agent/state/sessions/master/.claude/settings.json',
      'agent/tools/weather/tool.json',
    ]) assert.ok(got.includes(want), `${want} is in the light backup`);
    for (const f of got) {
      assert.doesNotMatch(f, /node_modules|\/canvas\/|workspaces|uploads|\/public\/|\.cache|\/logs\/|^logs\/|projects\/|\.codex\/sessions|update-staging|update-backups/, `${f} is not light`);
    }
    const dir = path.join(inst, 'update-backups', m.id);
    assert.equal(fs.statSync(path.join(inst, 'update-backups')).mode & 0o777, 0o700, 'the backups folder is private');
    assert.equal(read(path.join(dir, 'files'), 'agent/master/memory/prefs.md'), 'likes short answers\n');
    assert.equal(fs.statSync(path.join(dir, 'files', 'agent/.one/secrets.json')).mode & 0o777, 0o600, 'modes kept');
    const disk = JSON.parse(read(dir, 'manifest.json'));
    assert.equal(disk.id, m.id);
    assert.equal(disk.files.length, m.files.length);
    assert.ok(m.bytes > 0 && m.bytes < 64 * 1024, `${m.bytes} bytes`);
    assert.equal(typeof m.ms, 'number');
  });

  test('a file over the per-file limit is not copied but listed as skipped (and a restore leaves it alone)', () => {
    const inst = instance();
    put(inst, 'agent/state/huge.json', Buffer.alloc(2 * 1024 * 1024));
    const m = ub.createBackup({ instDir: inst, fromVersion: '0.5.6', maxFileBytes: 1024 * 1024 });
    assert.ok(!rels(m).includes('agent/state/huge.json'));
    assert.deepEqual(m.skipped.map((s: any) => [s.path, s.why]), [['agent/state/huge.json', 'too large']]);
    fs.writeFileSync(path.join(inst, 'agent/state/huge.json'), 'changed');
    ub.restoreBackup({ instDir: inst, id: m.id });
    assert.equal(read(inst, 'agent/state/huge.json'), 'changed', 'never moved away: it was not in the backup');
  });

  test('the last 3 are kept (KRIYA_UPDATE_BACKUPS_KEEP / keep), oldest removed first; list is newest first', () => {
    const inst = instance();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(ub.createBackup({ instDir: inst, fromVersion: `0.5.${i}`, now: new Date(Date.UTC(2026, 11, 18, 9, 0, i)) }).id);
    const list = ub.listBackups(inst);
    assert.deepEqual(list.map((b: any) => b.id), ids.slice(2).reverse());
    assert.equal(ub.latestBackup(inst).fromVersion, '0.5.4');
    ub.createBackup({ instDir: inst, fromVersion: '0.5.9', keep: 2, now: new Date(Date.UTC(2026, 11, 18, 9, 0, 9)) });
    assert.equal(ub.listBackups(inst).length, 2);
  });

  test('an interrupted backup (.partial) is never listed or restored, and is cleaned up by the next one', () => {
    const inst = instance();
    fs.mkdirSync(path.join(inst, 'update-backups', '20261218T000000Z-0.5.1.partial', 'files'), { recursive: true });
    assert.deepEqual(ub.listBackups(inst), []);
    assert.equal(ub.latestBackup(inst), null);
    ub.createBackup({ instDir: inst, fromVersion: '0.5.6' });
    assert.deepEqual(fs.readdirSync(path.join(inst, 'update-backups')).filter((d) => d.endsWith('.partial')), []);
  });

  test('restore: the light pieces exactly as they were; what the newer version added is moved aside, never deleted; the heavy parts untouched', () => {
    const inst = instance();
    const m = ub.createBackup({ instDir: inst, fromVersion: '0.5.6', toVersion: '0.5.7' });
    // What a bad data migration by the newer version did:
    fs.writeFileSync(path.join(inst, 'agent/master/memory/prefs.md'), 'MIGRATED (broken)\n');
    fs.rmSync(path.join(inst, 'agent/skills/pdf'), { recursive: true });
    put(inst, 'agent/state/automations.v2.json', '{"new":"format"}');
    fs.writeFileSync(path.join(inst, 'agent/state/automations.json'), '');
    // Outside the light pieces: a new canvas page, a new transcript: kept as they are.
    put(inst, 'agent/canvas/history/2.html', '<p>new</p>');
    put(inst, 'agent/state/sessions/master/.claude/projects/p/new.jsonl', 'new transcript\n');
    const r = ub.restoreBackup({ instDir: inst, id: m.id });
    assert.equal(r.ok, true);
    assert.equal(r.id, m.id);
    assert.equal(read(inst, 'agent/master/memory/prefs.md'), 'likes short answers\n');
    assert.equal(read(inst, 'agent/skills/pdf/SKILL.md'), '# pdf\n');
    assert.equal(read(inst, 'agent/state/automations.json'), '[{"id":"a1"}]\n');
    assert.ok(!fs.existsSync(path.join(inst, 'agent/state/automations.v2.json')), 'the newer format file is moved aside');
    const aside = r.movedAside as string;
    assert.ok(aside.startsWith(path.join(inst, 'update-backups')), aside);
    assert.equal(read(aside, 'agent/state/automations.v2.json'), '{"new":"format"}');
    assert.equal(read(aside, 'agent/master/memory/prefs.md'), 'MIGRATED (broken)\n');
    assert.equal(read(inst, 'agent/canvas/history/2.html'), '<p>new</p>');
    assert.equal(read(inst, 'agent/state/sessions/master/.claude/projects/p/new.jsonl'), 'new transcript\n');
    assert.ok(r.restored >= 3 && r.movedAsideCount >= 3, JSON.stringify(r));
    // Restoring again changes nothing more.
    const again = ub.restoreBackup({ instDir: inst, id: m.id });
    assert.equal(again.restored, 0);
    assert.equal(again.movedAsideCount, 0);
  });

  test('restore --dry-run says what would change and changes nothing', () => {
    const inst = instance();
    const m = ub.createBackup({ instDir: inst, fromVersion: '0.5.6' });
    fs.writeFileSync(path.join(inst, 'agent/master/memory/prefs.md'), 'changed\n');
    const r = ub.restoreBackup({ instDir: inst, id: m.id, dryRun: true });
    assert.equal(r.dryRun, true);
    assert.deepEqual(r.changes, ['agent/master/memory/prefs.md']);
    assert.equal(read(inst, 'agent/master/memory/prefs.md'), 'changed\n');
  });

  test('restore refuses an unknown id and a manifest path that leaves the instance', () => {
    const inst = instance();
    assert.throws(() => ub.restoreBackup({ instDir: inst, id: 'nope' }), /no update backup "nope"/);
    const m = ub.createBackup({ instDir: inst, fromVersion: '0.5.6' });
    const mf = path.join(inst, 'update-backups', m.id, 'manifest.json');
    const bad = JSON.parse(fs.readFileSync(mf, 'utf8'));
    bad.files.push({ path: '../../escape.txt', size: 1, mode: 0o644 });
    fs.writeFileSync(mf, JSON.stringify(bad));
    assert.throws(() => ub.restoreBackup({ instDir: inst, id: m.id }), /unsafe path/);
  });

  test('the CLI: create, list, latest --field, restore (what install.sh, install-app.sh / .ps1 and kriya-native.sh run)', () => {
    const inst = instance();
    const run = (...a: string[]) => spawnSync(process.execPath, [SCRIPT, ...a], { encoding: 'utf8' });
    const c = run('create', '--inst', inst, '--from-version', '0.5.6', '--to-version', '0.5.7', '--from-app', '/x/app/0.5.6', '--reason', 'test');
    assert.equal(c.status, 0, c.stderr);
    assert.match(c.stdout, /light backup of "t2-057-upd" before 0\.5\.6 → 0\.5\.7: \d+ files, [\d.]+ (KB|MB) in [\d.]+ s/);
    const l = run('list', '--inst', inst, '--json');
    assert.equal(l.status, 0, l.stderr);
    const list = JSON.parse(l.stdout);
    assert.equal(list.length, 1);
    assert.equal(run('latest', '--inst', inst, '--field', 'fromVersion').stdout.trim(), '0.5.6');
    assert.equal(run('latest', '--inst', inst, '--field', 'fromApp').stdout.trim(), '/x/app/0.5.6');
    fs.writeFileSync(path.join(inst, 'agent/master/memory/prefs.md'), 'x');
    const r = run('restore', '--inst', inst, '--id', 'latest');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /restored the light backup .* \(0\.5\.6\)/);
    assert.equal(read(inst, 'agent/master/memory/prefs.md'), 'likes short answers\n');
    const none = run('latest', '--inst', path.join(inst, 'nothing-here'), '--field', 'id');
    assert.equal(none.status, 3, 'exit 3: no backup');
  });
});
