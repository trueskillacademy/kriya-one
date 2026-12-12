import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-WIN3 + NAT-PRB1 · the invariant: no guard plan grants, or starts in, a blocked path. Built with the REAL plan
// builder (engineguard.ts sessionGuardPlans, as every session start builds them) and the REAL blocked lists
// (nativeguard.ts alwaysBlockedPaths, plus kriya-win-guard's own defaults on Windows), for every engine × {master,
// worker, probe} × {darwin, linux, win32}. On oldwindows (752c2be) every chat ended with
//   kriya-win-guard: blocked secret path: grant "C:\Users\Admin\Kriya\assistant\agent\state\native-tmp\master" is
//   inside "c:\users\admin\kriya\assistant\agent\state".

const tmp = tmpDir('upa-rc050-inv-');
const POSIX_HOME = path.join(tmp, 'Users', 'admin');
const POSIX_AGENT = path.join(POSIX_HOME, 'Kriya', 'assistant', 'agent');
fs.mkdirSync(path.join(POSIX_AGENT, 'state'), { recursive: true });
process.env.UPA_HOME = POSIX_AGENT;
process.env.KRIYA_RUNTIME = 'native';

const { layoutRefusals, layoutContexts, planRefusals, winGuardDefaults } = await import('../server/guardinvariant.ts');
const { sessionGuardPlans } = await import('../server/engineguard.ts');
const { alwaysBlockedPaths, resolveNativeGuardPlan } = await import('../server/nativeguard.ts');

const WIN_HOME = 'C:\\Users\\Admin';
const WIN_AGENT = 'C:\\Users\\Admin\\Kriya\\assistant\\agent';
const WIN_ENV = { USERPROFILE: WIN_HOME, HOME: WIN_HOME, LOCALAPPDATA: `${WIN_HOME}\\AppData\\Local`, APPDATA: `${WIN_HOME}\\AppData\\Roaming`, UPA_HOME: WIN_AGENT, KRIYA_RUNTIME: 'native' };
const POSIX_ENV = { ...process.env, HOME: POSIX_HOME, UPA_HOME: POSIX_AGENT, KRIYA_RUNTIME: 'native' };

test('the real blocked lists still block the agent’s state on every platform (what makes the invariant matter)', () => {
  for (const platform of ['darwin', 'linux'] as const) assert.ok(alwaysBlockedPaths(POSIX_ENV, platform, POSIX_AGENT).includes(path.join(POSIX_AGENT, 'state')), platform);
  assert.ok(alwaysBlockedPaths(WIN_ENV, 'win32', WIN_AGENT).some((b) => b.toLowerCase() === `${WIN_AGENT}\\state`.toLowerCase()));
  assert.ok(winGuardDefaults(WIN_ENV, WIN_AGENT).includes(`${WIN_AGENT}\\state`));
});

test('the checker sees the oldwindows refusal: a tmp grant in state\\native-tmp is refused, case-insensitively', () => {
  const plan = resolveNativeGuardPlan({ id: 'master', cwd: `${WIN_AGENT}\\master`, tmpDir: `${WIN_AGENT}\\..\\agent\\other` }, { role: 'shell' }, WIN_ENV, 'win32', WIN_AGENT);
  const old = { ...plan, tmpDir: `${WIN_AGENT}\\state\\native-tmp\\master`, rw: [...plan.rw, `${WIN_AGENT}\\state\\native-tmp\\master`] };
  const r = planRefusals(old, [], WIN_ENV, WIN_AGENT);
  assert.ok(r.some((l) => /tmp .*state\\native-tmp\\master is inside the blocked .*\\state$/i.test(l)), r.join('\n'));
  // The Windows guard's own lowercase spelling of the agent's home is the same folder.
  const lower = { ...old, blocked: [WIN_AGENT.toLowerCase() + '\\state'] };
  assert.ok(planRefusals(lower, [], {}, WIN_AGENT).length > 0);
});

for (const platform of ['darwin', 'linux', 'win32'] as const) {
  test(`NAT-WIN3 invariant on ${platform}: no engine × {master, worker, probe} plan grants or starts in a blocked path`, () => {
    const win = platform === 'win32';
    const r = layoutRefusals(platform, win ? WIN_AGENT : POSIX_AGENT, win ? WIN_ENV : POSIX_ENV, win ? WIN_HOME : POSIX_HOME);
    assert.deepEqual(r, []);
  });
}

test('the layout under test is the real one: tmp beside state, the session’s own folder a runtime grant, Claude’s argv inside it', () => {
  const { ctx, argv, target } = layoutContexts('claude', 'master', WIN_AGENT, 'win32');
  const { shellPlan, enginePlan } = sessionGuardPlans(ctx, WIN_ENV, { ...target, home: WIN_HOME });
  assert.equal(shellPlan.tmpDir, `${WIN_AGENT}\\native-tmp\\master`);
  assert.ok(enginePlan);
  assert.ok(enginePlan.runtimeRw.some((g) => g.toLowerCase() === `${WIN_AGENT}\\state\\sessions\\master`.toLowerCase()), enginePlan.runtimeRw.join('\n'));
  assert.ok(argv.some((a) => a.endsWith('state\\sessions\\master\\conf\\settings.json')));
  // Without the runtime grant the Windows guard would refuse Claude Code's own --settings: the opening is needed, and
  // it opens only that session's folder, never the vault or another session's.
  assert.ok(planRefusals({ ...enginePlan, runtimeRw: [] }, argv, WIN_ENV, WIN_AGENT).length > 0);
  for (const bad of [`${WIN_AGENT}\\state\\vault\\master.key`, `${WIN_AGENT}\\state\\secrets.env`, `${WIN_AGENT}\\state\\sessions\\other\\conf\\mcp.json`]) {
    assert.ok(planRefusals(enginePlan, ['type', bad], WIN_ENV, WIN_AGENT).length > 0, bad);
  }
});

test('the probes (NAT-PRB1) and the workers keep their state folder as a runtime grant, their cwd outside state', () => {
  for (const engine of ['codex', 'agy'] as const) {
    const { ctx, target } = layoutContexts(engine, 'probe', POSIX_AGENT, 'darwin');
    const { enginePlan } = sessionGuardPlans(ctx, POSIX_ENV, { ...target, home: POSIX_HOME });
    assert.ok(enginePlan!.runtimeRw.includes(ctx.stateDir));
    assert.ok(!ctx.cwd.startsWith(path.join(POSIX_AGENT, 'state')));
  }
});

test('the startup self-check runs the same invariant on this machine’s layout and says so', async () => {
  const { guardSelfCheck } = await import('../server/guardinvariant.ts');
  const lines: string[] = [];
  const r = guardSelfCheck((l) => lines.push(l));
  assert.deepEqual(r, [], lines.join('\n'));
  assert.deepEqual(lines, []);
});
