import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// WIN9, Kriya One's side: a Windows PC runs Codex and Antigravity workers when its Kriya Host says it does, and then
// the usual reasons apply; until then the reason names Windows.
process.env.HOSTS_ROOT = tmpDir('kriya-win9-');
const hostlink = await import('../server/hosts/hostlink.ts');
const pc = (jobs: string[], signedIn = true) => ({ label: 'office-pc', info: { os: 'windows', arch: 'amd64' } as any, caps: { jobs, engines: ['codex', 'agy'].map((id) => ({ id, found: true, signedIn })) } as any });

test('switched on there: ready; signed out: the usual reason; off: it says so', () => {
  for (const [k, name] of [['codex', 'Codex'], ['agy', 'Antigravity']] as const) {
    assert.equal(hostlink.jobReadiness(pc(['claude', 'codex', 'agy', 'task']), k), null);
    assert.match(hostlink.jobReadiness(pc(['claude', 'codex', 'agy', 'task'], false), k)!, /is not signed in/);
    assert.match(hostlink.jobReadiness(pc(['claude', 'task']), k)!, new RegExp(`^${name} host workers don't run on Windows machines yet`));
  }
});
