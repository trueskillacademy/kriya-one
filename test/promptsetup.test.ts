import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// N17: the master's instructions follow the setup. A phone paired, a machine joined, computer control switched on, a
// vault entry: CLAUDE.md is written again (debounced), and the running session's next prompt starts with a
// [setup changed · …] note that says what changed and carries the new parts; removing them takes the parts out again.

const HOME = tmpDir('upa-promptsetup-');
Object.assign(process.env, { KRIYA_MODE: 'one', UPA_HOME: path.join(HOME, 'agent'), UPA_SHARED_DIR: path.join(HOME, 'shared'), KRIYA_ONE_CLI: '0', UPA_NO_AGENTS: '1', UPA_AGENT_NAME: 'Test' });
fs.mkdirSync(path.join(HOME, 'shared'), { recursive: true });
const one = await import('../server/one.ts');
one.init();
const { store } = await import('../server/store.ts');
store.load();
const { paths } = await import('../server/config.ts');
const { loadTools } = await import('../server/tools.ts');
const { setOneHostLink } = await import('../server/onehostlink.ts');
const { setupChanged } = await import('../server/setupevents.ts');
const phones = await import('../server/onephones.ts');
const vault = await import('../server/onevault.ts');
const master = await import('../server/master.ts');
const workers = await import('../server/workers.ts');
loadTools();

const claudeMd = () => fs.readFileSync(path.join(paths.master, 'CLAUDE.md'), 'utf8');
const phonesFile = path.join(paths.home, '.one', 'phones.json');
const setPhones = (devices: unknown[]) => {
  fs.writeFileSync(phonesFile, JSON.stringify({ address: 'https://one.example', devices }));
  phones._reset();
  setupChanged('phones');
};
const until = async (what: string, ok: () => boolean, ms = 5000) => {
  for (const t0 = Date.now(); !ok(); ) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const desk = { id: 'desk', label: 'Desk', caps: { jobs: ['claude'] }, info: { os: 'linux' }, revokedAt: null };

test('the first turn records what the session was told; nothing changed: no note', () => {
  master.writeMasterFiles();
  assert.doesNotMatch(claudeMd(), /^- \*\*android-device\*\*/m);
  assert.match(claudeMd(), /## Machines\n/);
  assert.equal(master.setupNote(), '');
  assert.equal(master.setupNote(), '');
});

test('a phone paired: CLAUDE.md lists the phone tool by itself (debounced), and the next prompt is told once', async () => {
  setPhones([{ id: 'd1', name: 'Pixel', hash: 'sha256:' + 'b'.repeat(64), createdAt: new Date().toISOString(), revokedAt: null, claimedAt: new Date().toISOString(), lastSeen: null }]);
  await until('CLAUDE.md to list android-device', () => /^- \*\*android-device\*\*/m.test(claudeMd()));
  const note = master.setupNote(new Date('2026-12-01T10:00:00Z'));
  assert.match(note, /^\[setup changed · 10:00 UTC\] phone paired: Pixel\. Your instructions \(CLAUDE\.md\) were updated/);
  assert.match(note, /## Tools\n[\s\S]*- \*\*android-device\*\*/);
  assert.match(note, /phone_action/, 'the phone app quick actions come with it (the Voice part)');
  assert.doesNotMatch(note, /## Engines|## Watchdog/, 'only the parts that changed');
  assert.equal(master.setupNote(), '', 'told once');
});

test('a machine joined, then computer control on: the host-worker section and the desktop tool', async () => {
  setOneHostLink({ machines: () => [desk], online: () => true, call: async () => ({}) });
  const n1 = master.setupNote();
  assert.match(n1, /machine joined: Desk/);
  assert.match(n1, /## Host workers \(machines joined with Kriya Host\)\n\nJoined: Desk\./);
  assert.match(n1, /No longer apply \(removed\): "Machines"/);
  fs.mkdirSync(path.join(paths.home, '.one', 'hosts'), { recursive: true });
  fs.writeFileSync(path.join(paths.home, '.one', 'hosts', 'computer-control.json'), JSON.stringify({ on: { desk: true } }));
  setupChanged('computer control');
  await until('CLAUDE.md to list desktop', () => /^- \*\*desktop\*\*/m.test(claudeMd()));
  const n2 = master.setupNote();
  assert.match(n2, /computer control turned on for: Desk/);
  assert.match(n2, /- \*\*desktop\*\*: The user's own computer/);
});

test('a vault entry: the vault tools; removed again: the rules only', () => {
  const e = vault.create({ name: 'Bank', domains: ['bank.example'], fields: [{ label: 'Password', value: 'x' }] }) as any;
  const n = master.setupNote();
  assert.match(n, /the vault has entries now/);
  assert.match(n, /## Vault and one-time codes[\s\S]*browser_fill_secret/);
  vault.remove(e.id ?? vault.list()[0]!.id);
  const back = master.setupNote();
  assert.match(back, /the vault is empty now/);
  assert.match(back, /## Vault\n\nThe vault \(Kriya One settings → Vault\) is empty/);
});

test('removed: the phone and the machine go out of the instructions, and the session is told', async () => {
  setPhones([]);
  setOneHostLink(null);
  await until('CLAUDE.md without android-device', () => !/^- \*\*android-device\*\*/m.test(claudeMd()));
  const n = master.setupNote();
  assert.match(n, /machine removed: Desk/);
  assert.match(n, /computer control turned off for: Desk/);
  assert.match(n, /phone removed: Pixel/);
  assert.match(n, /Not set up yet, so not listed: android-device/);
  assert.match(n, /## Machines\n\nNo machine is joined/);
  assert.match(n, /No longer apply \(removed\): "Host workers/);
  assert.doesNotMatch(claudeMd(), /^- \*\*desktop\*\*/m);
});

test('a turn that failed (a usage limit) is told again: the note is recorded only when the turn went through', () => {
  setPhones([{ id: 'd3', name: 'Pixel 3', hash: 'sha256:' + 'd'.repeat(64), createdAt: new Date().toISOString(), revokedAt: null, claimedAt: new Date().toISOString(), lastSeen: null }]);
  const first = master.pendingSetupNote();
  assert.match(first.note, /phone paired: Pixel 3/);
  // No commit (the turn failed): the next turn gets the same note.
  const again = master.pendingSetupNote();
  assert.equal(again.note.replace(/· \d\d:\d\d/, ''), first.note.replace(/· \d\d:\d\d/, ''));
  again.commit();
  assert.equal(master.pendingSetupNote().note, '');
  setPhones([]);
  master.setupNote();
});

test('a session that starts afresh reads the file as it is: setupToldNow, then no note', () => {
  setPhones([{ id: 'd2', name: 'Pixel 2', hash: 'sha256:' + 'c'.repeat(64), createdAt: new Date().toISOString(), revokedAt: null, claimedAt: new Date().toISOString(), lastSeen: null }]);
  master.setupToldNow();
  assert.equal(master.setupNote(), '');
});

test("workers get the paths of their own tools' notes", () => {
  master.writeMasterFiles();
  const rules = workers.workerRules(['web-browser', 'no-such-tool']);
  assert.ok(rules.includes(path.join(paths.master, 'reference', 'tools', 'web-browser.md')), rules);
  assert.doesNotMatch(rules, /no-such-tool/);
  assert.ok(fs.readFileSync(path.join(paths.master, 'reference', 'tools', 'web-browser.md'), 'utf8').includes('browser_fill_secret'));
  assert.doesNotMatch(workers.workerRules([]), /Notes on your tools/);
});
