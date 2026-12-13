// RE-00 (REPORT nat-sim-vs-real-gaps §5, §8): the Lab is only evidence for the release if it runs the same thing. The
// Lab's master session and a release twin's (the RELEASE artefact of the same commit, started with the release shell's
// own backend command, lib/fixtures.mjs) must have the same guard plans, harness env (names, and values hashed after
// the instance's own name/folder/port/socket are put back to placeholders), HOME layout, pane argv and harness argv.
// Run first: every other REAL-ENV result leans on it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { PARITY_ALLOWED, TWIN, startReleaseTwin, stopReleaseTwin } from '../lib/fixtures.mjs';
import { CHEAP, OUT, get, labUp, needs, record } from '../lib/lab.mjs';

const ART = process.env.REAL_ENV_RELEASE_ARTIFACT || '';
let twin = null;
let twinError = null;

before(async () => {
  if (!ART || !(await labUp())) return;
  try {
    twin = await startReleaseTwin(ART, { engine: 'claude', model: CHEAP.claude });
  } catch (e) {
    twinError = e;
  }
});
after(() => {
  if (twin && process.env.REAL_ENV_KEEP_TWIN !== '1') stopReleaseTwin(ART);
});

const snapshot = (q = '') => get(`/parity-snapshot${q}`);

test('RE-00a the Lab\'s master runs inside the native guard (plans present, harness found)', async (t) => {
  if (!needs(t, await labUp(), 'the Lab is not running')) return;
  const lab = await snapshot();
  fs.writeFileSync(path.join(OUT, 're00-lab-snapshot.json'), JSON.stringify(lab, null, 2));
  // run.mjs --unguarded-host (a host whose guard can't work): no plan files by design; host.native-guard says why
  const unguarded = process.env.REAL_ENV_UNGUARDED === '1';
  record('re00.lab-guarded', (unguarded || !!lab.shellPlan) && !!lab.harnessArgv, { unguarded, shellPlan: !!lab.shellPlan, enginePlan: !!lab.enginePlan, harnessArgv: lab.harnessArgv?.slice(0, 3), envNames: lab.envNames.length });
  if (!unguarded) assert.ok(lab.shellPlan, 'the Lab master has a native-guard shell plan');
  assert.ok(lab.harnessArgv, 'the Lab master harness process was found');
  assert.ok(!lab.envNames.some((n) => /^KRIYA_LAB_|^REAL_ENV_|^ELECTRON_RUN_AS_NODE$|^NODE_OPTIONS$/.test(n)), `no Lab/test variable reaches the harness: ${lab.envNames.filter((n) => /LAB|REAL_ENV|ELECTRON|NODE_OPTIONS/.test(n))}`);
});

test('RE-00b Lab and release twin: same guard plans, env, HOME layout and argv', async (t) => {
  if (!needs(t, !!ART, 'no release artefact (--release / REAL_ENV_RELEASE_ARTIFACT)')) return;
  if (!needs(t, await labUp(), 'the Lab is not running')) return;
  if (twinError) {
    record('re00.parity', false, { error: twinError.message.slice(0, 600) });
    throw twinError;
  }
  const lab = await snapshot();
  const rel = await snapshot(`?instance=${TWIN.name}&data=${encodeURIComponent(TWIN.dataDir)}&appRoot=${encodeURIComponent(twin.inst.appRoot)}`);
  fs.writeFileSync(path.join(OUT, 're00-release-snapshot.json'), JSON.stringify(rel, null, 2));
  const { diffSnapshots } = await import('../sidecar/guard.mjs');
  const diffs = diffSnapshots(lab, rel).filter((d) => d.path !== 'instance');
  const allowed = diffs.filter((d) => PARITY_ALLOWED.some((a) => a.path.test(d.path)));
  const bad = diffs.filter((d) => !allowed.includes(d));
  fs.writeFileSync(path.join(OUT, 're00-diff.json'), JSON.stringify({ twinCommand: twin.command, allowed, bad }, null, 2));
  record('re00.parity', bad.length === 0, { twinCommand: twin.command, compared: ['shellPlan', 'enginePlan', 'env', 'envNames', 'home', 'homeLayout', 'paneArgv', 'harnessArgv'], allowed: allowed.map((d) => d.path), differences: bad.slice(0, 20) });
  assert.deepEqual(bad, [], 'the Lab differs from the release twin where it must not');
});
