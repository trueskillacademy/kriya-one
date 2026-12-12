import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-SW6 (Kriya Lab run 3): after Codex → Antigravity the master went idle but still showed "Codex default", and
// after Claude Code → Codex it showed Claude's "Haiku 5.5": every engine of the master shares sessions/master, and
// each read status.json whoever wrote it. Each engine now reads only its own.
process.env.UPA_HOME = path.join(tmpDir('upa-rc050-status-'), 'home');
process.env.UPA_TMUX_SOCKET = `upa-test-rc050-status-${process.pid}`;
const { newHarnessSession } = await import('../server/harness.ts');
const { paths } = await import('../server/config.ts');
const DIR = paths.session('master');
fs.mkdirSync(DIR, { recursive: true });
const write = (o: object) => fs.writeFileSync(path.join(DIR, 'status.json'), JSON.stringify(o));
const CLAUDE = { model: { id: 'claude-haiku-5-5', display_name: 'Haiku 5.5' }, context_window: { used_percentage: 41 } };
const CODEX = { harness: 'codex', model: { id: 'Codex default', display_name: 'Codex default' } };
const AGY = { harness: 'agy', model: { id: 'Gemini 4 Neon', display_name: 'Gemini 4 Neon' }, context_window: { used_percentage: 12 } };

test('NAT-SW6: Codex and Antigravity show only their own status (model, context %), never the previous engine’s', async () => {
  const codex = newHarnessSession('codex', 'master');
  const agy = newHarnessSession('agy', 'master');
  write(CODEX);
  assert.equal((await agy.view()).model, null, 'Antigravity after Codex: no "Codex default"');
  assert.equal((await codex.view()).model, 'Codex default');
  write(CLAUDE);
  assert.equal((await codex.view()).model, null, 'Codex after Claude Code: no "Haiku 5.5"');
  assert.equal((await agy.view()).contextPct, null, 'nor its context %');
  write(AGY);
  assert.equal((await agy.view()).model, 'Gemini 4 Neon');
  assert.equal((await agy.view()).contextPct, 12);
  assert.equal((await codex.view()).model, null);
});

test('NAT-SW6: Claude Code reads its own statusline file, not one Codex or Antigravity wrote', () => {
  const claude = newHarnessSession('claude', 'master') as unknown as { status(): { model?: { display_name?: string } } | null };
  write(CLAUDE);
  assert.equal(claude.status()?.model?.display_name, 'Haiku 5.5');
  write(CODEX);
  assert.equal(claude.status(), null);
  write(AGY);
  assert.equal(claude.status(), null);
});
