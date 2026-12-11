import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore: plain .mjs harness module
import { resolveChromium, runNativeE2E } from '../scripts/native-e2e-harness.mjs';

const CHROME = resolveChromium();
const skip = !CHROME ? 'no Chromium found' : false;

test('NAT-QA1: full Kriya Native E2E journey with realistic mock Claude (CLAUDE.md + SAY: + Stop hook + voice setup + Settings/Chat/DevTerm audit)', { skip, timeout: 180_000 }, async () => {
  const res = await runNativeE2E({
    chromiumPath: CHROME,
    screenshotsDir: process.env.NAT_E2E_SHOTS || '',
  });
  assert.equal(res.ok, true);
  assert.equal(res.masterLoadedClaudeMd, true, 'master must load master/CLAUDE.md');
  assert.equal(res.masterHasSayRule, true, 'master/CLAUDE.md must contain SAY: spoken reply rules');
  assert.equal(res.masterSettingSources, null, 'NAT-CLAUDE1: master must NOT pass --setting-sources user');
  assert.equal(res.stopHookFired, true, 'real Stop hook must fire');
  assert.match(res.extractedSay, /Everything is set up and ready to help/, 'SAY: extracted into chat.jsonl meta.say');
  assert.deepEqual(res.consoleErrors, []);
  assert.deepEqual(res.pageErrors, []);
  assert.deepEqual(res.networkErrors, []);
  assert.deepEqual(res.nullLeaks, []);
  assert.deepEqual(res.copyLeaks, []);
  assert.deepEqual(res.overflowIssues, []);
});
