import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readScreen, ScreenAge, STALE_BUSY_MS, unstick } from '../server/screen.ts';

// Screens captured with tmux capture-pane -p -J from Claude Code 2.1.314 (paths shortened, content replaced), #43:
// a master quoting a worker's "esc to interrupt" in a digest read as working for 6 hours and refused every message.
const screen = (name: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'screens', `${name}.txt`), 'utf8');
const RULE = '─'.repeat(60);
const box = [RULE, '❯ ', RULE, '  assistant · Opus 5.5 · $0.12 · context 3%', "  ⏵⏵ don't ask on (shift+tab to cycle)"].join('\n');

test('idle: a finished reply quoting spinner lines and "esc to interrupt" (real screen)', () => {
  const r = readScreen(screen('idle-reply-quotes-spinner'), true);
  assert.equal(r.status, 'idle');
  assert.equal(r.trustPrompt, undefined);
});

test('idle: the incident shape, a digest quoting a worker note, with or without a done line under it', () => {
  const digest = [
    '● Watchdog digest (14:02)',
    '  - kriya-b3-handoffs: note "still running the full suite: ✻ Rendering carousel… (12s · esc to interrupt)"',
    '  - kriya-b3-automations: · Pollinating… (7m 16s · ↓ 3.9k tokens)',
    '    esc to interrupt',
  ];
  for (const tail of [['', '✻ Baked for 42s · done 11:53 AM', ''], ['']]) {
    const text = ['❯ what are the workers doing?', ...digest, ...tail, box].join('\n');
    assert.equal(readScreen(text, true).status, 'idle', tail.join('|'));
  }
});

test('idle: real idle screens (startup, after a done line, after an idle compaction)', () => {
  for (const name of ['idle-startup', 'idle-done-line', 'idle-compacted']) assert.equal(readScreen(screen(name), true).status, 'idle', name);
});

test('working: real current spinners (with and without "esc to interrupt" in the footer, a queued message)', () => {
  const want: Record<string, string> = {
    'working-spinner-footer-esc': '· Tinkering…',
    'working-spinner-long-bash': '✶ Forging…',
    'working-spinner-tip': '· Scurrying…',
    'working-queued-message': '✢ Tinkering…',
  };
  for (const [name, activity] of Object.entries(want)) {
    const r = readScreen(screen(name), true);
    assert.equal(r.status, 'working', name);
    assert.equal(r.activity, activity, name);
  }
});

test('working: the older spinner, "(… · esc to interrupt)" on the spinner line itself, with a todo list under it', () => {
  for (const spin of ['✻ Rendering carousel… (12s · esc to interrupt)', '· Thinking… (esc to interrupt)', '✶ Compacting conversation… (esc to interrupt · ctrl+t to show todos)']) {
    const text = ['● Bash(ls)', '  ⎿  a.txt', '', spin, '  ⎿  ☐ Draft the brochure', '     ☒ Pick the photos', '', box].join('\n');
    assert.equal(readScreen(text, true).status, 'working', spin);
  }
});

test('working: only "esc to interrupt" in the footer under the box counts, not in the input or a reply', () => {
  const footer = [RULE, '❯ ', RULE, "  ⏵⏵ don't ask on (shift+tab to cycle) · esc to interrupt"].join('\n');
  assert.equal(readScreen(`● done\n\n${footer}`, true).status, 'working');
  assert.equal(readScreen(`● press esc to interrupt\n${[RULE, '❯ how do I esc to interrupt', RULE].join('\n')}`, true).status, 'idle');
});

test('dialogs: trust, external imports and permission prompts (real screens)', () => {
  const trust = readScreen(screen('dialog-trust'), true);
  assert.equal(trust.status, 'attention');
  assert.equal(trust.trustPrompt, true);
  const imports = readScreen(screen('dialog-external-imports'), true);
  assert.equal(imports.status, 'attention');
  assert.equal(imports.importsPrompt, true);
  assert.equal(imports.waitingFor, 'External CLAUDE.md imports prompt');
  const perm = readScreen(screen('dialog-permission'), true);
  assert.equal(perm.status, 'attention');
  assert.equal(perm.waitingFor, 'Do you want to proceed?');
});

test('dialog words in a reply never make a dialog, even with a ❯ list quoted under them', () => {
  const reply = [
    '● Claude asked "Do you trust the files in this folder?" and "Allow external CLAUDE.md file imports?" then:',
    '  Do you want to proceed?',
    '  ❯ 1. Yes',
    '    2. No',
  ].join('\n');
  const r = readScreen(`${reply}\n\n${box}`, true);
  assert.equal(r.status, 'idle');
  assert.equal(r.trustPrompt, undefined);
  assert.equal(r.importsPrompt, undefined);
});

test('safety net: working on a screen unchanged for the stale time, after the Stop hook fired, is idle', () => {
  const stuck = readScreen(screen('working-spinner-tip'), true);
  assert.equal(stuck.status, 'working');
  const age = new ScreenAge();
  const t0 = 1_000_000;
  assert.equal(age.unchangedFor('a', t0), 0);
  assert.equal(age.unchangedFor('a', t0 + 5000), 5000);
  assert.equal(age.unchangedFor('b', t0 + 6000), 0);
  assert.equal(unstick(stuck, STALE_BUSY_MS, true).status, 'idle');
  assert.equal(unstick(stuck, STALE_BUSY_MS, true).staleBusy, true);
  // Not yet stale, or no Stop hook since the turn was sent: still working.
  assert.equal(unstick(stuck, STALE_BUSY_MS - 1, true).status, 'working');
  assert.equal(unstick(stuck, STALE_BUSY_MS * 10, false).status, 'working');
  // Only "working" is overridden.
  const dialog = readScreen(screen('dialog-permission'), true);
  assert.equal(unstick(dialog, STALE_BUSY_MS * 10, true), dialog);
});
