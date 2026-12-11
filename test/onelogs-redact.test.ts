import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-QA2 defect 1: Settings → System → Logs (server/onelogs.ts readLogs) must never show the first-run setup code,
// neither after "setup code:" nor in the `/setup?code=ABCD-EFGH` link the same line prints; other `?code=` (OAuth)
// values are hidden too, like one.ts scrubLogLine.

const HOME = tmpDir('kriya-onelogs-');
const LOGS = path.join(HOME, 'logs');
fs.mkdirSync(LOGS, { recursive: true });
process.env.UPA_HOME = path.join(HOME, 'agent');
process.env.KRIYA_LOGS_DIR = LOGS;
const onelogs = await import('../server/onelogs.ts');

test('readLogs hides the setup code in "/setup?code=ABCD-EFGH" and after "setup code:"', () => {
  fs.writeFileSync(
    path.join(LOGS, 'server.log'),
    [
      'kriya-one: first-run setup code: ABCD-EFGH  (open http://127.0.0.1:8810/setup on this machine: no code needed; from other devices /setup?code=ABCD-EFGH)',
      'GET http://192.168.1.5:8810/setup?code=ABCD-EFGH 200',
      'oauth callback https://example.test/cb?state=s1&code=sEcReT.value-123 ok',
      'kriya-one: listening on 8810',
    ].join('\n') + '\n',
  );
  const r = onelogs.readLogs(50);
  assert.equal(r.source, 'files');
  const text = r.lines.map((l) => l.text).join('\n');
  assert.doesNotMatch(text, /ABCD-EFGH/);
  assert.doesNotMatch(text, /sEcReT/);
  assert.match(text, /\/setup\?code=\[hidden\]/);
  assert.match(text, /setup code: \[hidden\]/);
  assert.match(text, /&code=\[hidden\] ok/);
  assert.match(text, /state=s1/, 'other query values stay readable');
  assert.match(text, /listening on 8810/);
});

// NAT-QA2 defect 3b: a Claude sign-in that can't start says so in plain English, never tmux's or the socket's words.
test('plainStartError: no raw tmux / socket text reaches the setup user', async () => {
  const { plainStartError } = await import('../server/claudelogin.ts');
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const raw of ['error connecting to /tmp/tmux-1000/kriya-signin-upa (Permission denied)', 'no server running on /tmp/tmux-1000/x', 'tmux: not found', '']) {
      const m = plainStartError('Claude', raw);
      assert.match(m, /^Claude sign-in couldn't start: /);
      assert.doesNotMatch(m, /tmux|socket|\/tmp|ENOENT|EACCES/i, m);
    }
    assert.match(plainStartError('Claude', 'connect: Permission denied'), /refused Kriya a private connection/);
  } finally {
    console.warn = warn;
  }
});
