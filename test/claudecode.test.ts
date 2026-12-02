import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CLAUDE_CODE_VERSION, compareVersions, installedVersion, parseVersion, versionNote } from '../server/claudecode.ts';

// The bundled Claude Code version (item 82): one constant, and everything that installs Claude Code uses it.

const REPO = path.resolve(import.meta.dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(REPO, f), 'utf8');

test('the agent image and CI install the pinned version', () => {
  assert.match(CLAUDE_CODE_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(/^ARG CLAUDE_CODE_VERSION=(.*)$/m.exec(read('docker/agent.Dockerfile'))?.[1], CLAUDE_CODE_VERSION, 'docker/agent.Dockerfile ARG default');
  assert.match(read('docker/agent.Dockerfile'), /npm install -g @anthropic-ai\/claude-code@\$\{CLAUDE_CODE_VERSION\}/);
  assert.match(read('.github/workflows/ci.yml'), /ARG CLAUDE_CODE_VERSION=/, 'CI reads the Dockerfile ARG (equal to the constant, above)');
});

test('versions: parse, compare, and the note for an older machine', () => {
  assert.equal(parseVersion('2.1.322 (Claude Code)\n'), '2.1.322');
  assert.equal(parseVersion('command not found'), null);
  assert.equal(compareVersions('2.1.302', '2.1.322'), -1);
  assert.equal(compareVersions('2.1.322', '2.1.322'), 0);
  assert.equal(compareVersions('2.2.0', '2.1.322'), 1);
  assert.equal(compareVersions('2.1.40', '2.1.302'), -1, 'numbers, not strings');
  assert.match(versionNote('2.1.302'), new RegExp(`^older than ${CLAUDE_CODE_VERSION.replace(/\./g, '\\.')}`));
  assert.equal(versionNote(CLAUDE_CODE_VERSION), '');
  assert.equal(versionNote(null), '');
});

test('installedVersion asks the binary given by path, and caches it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-version-'));
  const bin = path.join(dir, 'fake-claude');
  fs.writeFileSync(bin, '#!/bin/sh\necho "9.8.7 (Claude Code)"\n', { mode: 0o755 });
  assert.equal(await installedVersion(bin, 1000), '9.8.7');
  fs.writeFileSync(bin, '#!/bin/sh\necho "9.8.8 (Claude Code)"\n', { mode: 0o755 });
  assert.equal(await installedVersion(bin, 2000), '9.8.7', 'cached');
  assert.equal(await installedVersion(bin, 2000 + 3600_000), '9.8.8', 'looked up again after an hour');
  assert.equal(await installedVersion(path.join(dir, 'missing'), 1000), null);
});
