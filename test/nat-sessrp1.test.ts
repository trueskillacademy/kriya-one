// NAT-SESSRP1: Claude Code files a session's transcript under ~/.claude/projects/<its cwd, the REAL path, with every
// non-alphanumeric as '-'>/<id>.jsonl (getcwd gives the physical path). Kriya looked under path.resolve(cwd), so with
// a data folder reached through a symlink (macOS /tmp → /private/tmp, or a Kriya folder on another disk) it never
// found the transcript, restarted Claude with --session-id instead of --resume, and Claude answered
// "Session ID … is already in use". transcriptPath() now uses fs.realpathSync (path.resolve when the folder is gone).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { transcriptPath } from '../server/session.ts';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nat-sessrp1-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const key = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-');

describe('NAT-SESSRP1: transcriptPath follows the symlink to the real folder, as Claude Code does', () => {
  // The data folder really lives in <tmp>/real-data; the user reaches it as <tmp>/link-data (a symlink).
  const real = path.join(tmp, 'real-data');
  const link = path.join(tmp, 'link-data');
  const cwdViaLink = path.join(link, 'Kriya', 'assistant', 'agent', 'master');
  const cwdReal = path.join(real, 'Kriya', 'assistant', 'agent', 'master');
  const configDir = path.join(tmp, 'claude-config');
  fs.mkdirSync(cwdReal, { recursive: true });
  fs.symlinkSync(real, link);

  test('the path Kriya looks at is the one Claude Code writes (realpath of cwd)', () => {
    // What Claude Code writes: its cwd is the physical path.
    const written = path.join(configDir, 'projects', key(fs.realpathSync(cwdViaLink)), 'sid-1.jsonl');
    fs.mkdirSync(path.dirname(written), { recursive: true });
    fs.writeFileSync(written, '{"type":"user"}\n');
    assert.equal(transcriptPath(cwdViaLink, 'sid-1', configDir), written);
    // → Kriya sees the transcript and resumes (the --resume / --session-id choice is fileExists(transcriptPath(…))).
    assert.ok(fs.existsSync(transcriptPath(cwdViaLink, 'sid-1', configDir)));
  });

  test('a folder reached without a symlink is unchanged', () => {
    assert.equal(transcriptPath(cwdReal, 'sid-2', configDir), path.join(configDir, 'projects', key(cwdReal), 'sid-2.jsonl'));
  });

  test('a folder that does not exist (yet) falls back to path.resolve', () => {
    const gone = path.join(tmp, 'no-such', 'folder');
    assert.equal(transcriptPath(gone, 'sid-3', configDir), path.join(configDir, 'projects', key(gone), 'sid-3.jsonl'));
  });

  test('a transcript an older build left under the symlinked spelling is still found', () => {
    const old = path.join(configDir, 'projects', key(path.resolve(cwdViaLink)), 'sid-4.jsonl');
    fs.mkdirSync(path.dirname(old), { recursive: true });
    fs.writeFileSync(old, '{}\n');
    assert.equal(transcriptPath(cwdViaLink, 'sid-4', configDir), old);
  });
});
