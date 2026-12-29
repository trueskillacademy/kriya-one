import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createBackup, restoreBackup } from '../server/updatebackup.mjs';
import { tmpDir } from './harness.ts';

// BACKUP1: over its limit, the light backup before an update keeps what matters (memory, settings, sign-ins, chats,
// automations, approvals, skills, tools and app data) and leaves out drafts, workspaces and other big folders; its log
// says what. Once a large install's 21,897 files were left out, memory among them.

const KB = 1024;
function instance() {
  const inst = tmpDir('backup1');
  const put = (rel: string, size = 40) => {
    const f = path.join(inst, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, rel.padEnd(size, '.'));
  };
  const matters = [
    'kriya-one.env', 'agent/.one/one.json', 'agent/.one/vault.json', 'agent/state/state.json', 'agent/state/secrets.env', 'agent/state/automations.json', 'agent/state/approvals.json',
    'agent/master/CLAUDE.md', 'agent/master/memory/MEMORY.md', 'agent/master/memory/people/anna.md', 'agent/master/workflows/weekly.md', 'agent/master/.claude/settings.json',
    'agent/skills/zebra/SKILL.md', 'agent/tools/calendar/manifest.json', 'agent/tools/calendar/data/events.json', 'agent/tools/zoo/manifest.json',
  ];
  for (const m of matters) put(m, 2 * KB);
  // Before “memory” and before “state” in the alphabet, and far more than the limit.
  for (let i = 0; i < 60; i++) put(`agent/master/drafts/film/${String(i).padStart(3, '0')}.bin`, 10 * KB);
  for (let i = 0; i < 20; i++) put(`agent/master/archive/${i}.bin`, 10 * KB);
  put('agent/master/notes/today.md', KB);
  return { inst, matters };
}

test('over the limit: all that matters is in, drafts and big folders are what is left out, small folders first', () => {
  const { inst, matters } = instance();
  const b = createBackup({ instDir: inst, fromVersion: '1', toVersion: '2', maxTotalBytes: 100 * KB });
  const has = new Set(b.files.map((f) => f.path));
  assert.deepEqual(matters.filter((m) => !has.has(m)), [], 'nothing that matters is missing');
  assert.ok(has.has('agent/master/notes/today.md'), 'a small folder before a big one');
  assert.ok(b.bytes <= 100 * KB);
  assert.ok(b.skipped.length > 60 && b.skipped.every((s) => /^agent\/master\/(drafts|archive)\//.test(s.path)), 'only drafts and the big folder');
  assert.ok(b.skipped.every((s) => s.why === 'over the total limit'));
});

test('going back: memory is as it was; what was left out stays as it is now', () => {
  const { inst } = instance();
  const b = createBackup({ instDir: inst, fromVersion: '1', toVersion: '2', maxTotalBytes: 100 * KB });
  const memory = path.join(inst, 'agent/master/memory/MEMORY.md');
  const was = fs.readFileSync(memory, 'utf8');
  const draft = path.join(inst, b.skipped.at(-1)!.path);
  fs.writeFileSync(memory, 'changed by the new version');
  fs.writeFileSync(draft, 'worked on after the update');
  restoreBackup({ instDir: inst, id: b.id });
  assert.equal(fs.readFileSync(memory, 'utf8'), was);
  assert.equal(fs.readFileSync(draft, 'utf8'), 'worked on after the update');
});

test('the log says what was left out, by folder, in one short line; and says it when something that matters is among it', () => {
  const { inst } = instance();
  const run = (limit: number) => {
    const r = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../server/updatebackup.mjs'), 'create', '--inst', inst, '--from-version', '1', '--to-version', '2', '--max-bytes', String(limit)], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const out = run(100 * KB);
  assert.match(out, /Left out, because the backup stops at 100\.0 KB: agent\/master\/drafts \(\d+ files, [\d.]+ KB\)/);
  assert.match(out, /They stay where they are/);
  assert.ok(out.length < 900, `short: ${out.length}`);
  assert.doesNotMatch(out, /WARNING/);
  assert.match(run(10 * KB), /WARNING: memory, settings, chats or app data are among them/);
  assert.doesNotMatch(run(1024 * 1024 * KB), /Left out/);
});
