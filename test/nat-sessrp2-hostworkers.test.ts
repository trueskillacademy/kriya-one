// NAT-SESSRP1 follow-up (0.5.7 integration): server/hosts/hostworkers.ts had its own transcriptPath copy that still used
// path.resolve(cwd). Claude Code files a transcript under the REAL path of its cwd, so a host worker whose folder is
// reached through a symlink (macOS /tmp → /private/tmp, a folder on another disk) restarted with --session-id instead
// of --resume ("Session ID … is already in use"). Both host-worker checks now follow the symlink: the local one
// (fs.realpathSync) and the remote one over ssh (`cd <folder> && pwd -P` on that machine).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { claudeTranscriptPath, remoteTranscriptTest } from '../server/claudetranscript.ts';
import { transcriptPath } from '../server/session.ts';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nat-sessrp2-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const key = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-');

describe('NAT-SESSRP1 for host workers: the transcript of a symlinked worker folder is found (local and over ssh)', () => {
  const real = path.join(tmp, 'real-work');
  const link = path.join(tmp, 'link-work');
  const folderViaLink = path.join(link, 'proj');
  const folderReal = path.join(real, 'proj');
  const claudeHome = path.join(tmp, 'home', '.claude');
  fs.mkdirSync(folderReal, { recursive: true });
  fs.symlinkSync(real, link);
  const written = path.join(claudeHome, 'projects', key(folderReal), 'sid-1.jsonl');
  fs.mkdirSync(path.dirname(written), { recursive: true });
  fs.writeFileSync(written, '{"type":"user"}\n');

  test('local: the path is the one Claude Code writes (realpath), and session.ts agrees', () => {
    assert.equal(claudeTranscriptPath(claudeHome, folderViaLink, 'sid-1'), written);
    assert.equal(transcriptPath(folderViaLink, 'sid-1', claudeHome), written);
  });

  test('local: an older transcript filed under the symlinked spelling is still found; a missing folder falls back to path.resolve', () => {
    const old = path.join(claudeHome, 'projects', key(folderViaLink), 'sid-old.jsonl');
    fs.mkdirSync(path.dirname(old), { recursive: true });
    fs.writeFileSync(old, '{}\n');
    assert.equal(claudeTranscriptPath(claudeHome, folderViaLink, 'sid-old'), old);
    const gone = path.join(tmp, 'gone', 'x');
    assert.equal(claudeTranscriptPath(claudeHome, gone, 's'), path.join(claudeHome, 'projects', key(gone), 's.jsonl'));
  });

  const runRemote = (cmd: string) => execFileSync('sh', ['-c', `${cmd} && echo @resume || echo @fresh`], { encoding: 'utf8' }).trim();

  test('remote (the ssh script): resumes when Claude wrote under the real path of a symlinked folder', () => {
    assert.equal(runRemote(remoteTranscriptTest(claudeHome, folderViaLink, 'sid-1')), '@resume');
    assert.equal(runRemote(remoteTranscriptTest(claudeHome, folderReal, 'sid-1')), '@resume');
  });

  test('remote: an old symlinked-spelling transcript still resumes; no transcript → fresh; odd characters are quoted', () => {
    assert.equal(runRemote(remoteTranscriptTest(claudeHome, folderViaLink, 'sid-old')), '@resume');
    assert.equal(runRemote(remoteTranscriptTest(claudeHome, folderViaLink, 'sid-none')), '@fresh');
    const odd = path.join(tmp, "it's $(touch pwned) dir");
    fs.mkdirSync(odd, { recursive: true });
    const f = path.join(claudeHome, 'projects', key(odd), 'sid-odd.jsonl');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '{}\n');
    assert.equal(runRemote(remoteTranscriptTest(claudeHome, odd, 'sid-odd')), '@resume');
    assert.ok(!fs.existsSync('pwned') && !fs.existsSync(path.join(tmp, 'pwned')));
  });

  test('hostworkers.ts uses the shared helpers (no path.resolve-only copy left)', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'hosts', 'hostworkers.ts'), 'utf8');
    assert.doesNotMatch(src, /path\.resolve\(cwd\)\.replace\(/);
    assert.match(src, /remoteTranscriptTest\(/);
    assert.match(src, /claudeTranscriptPath\(/);
  });
});
