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

// NAT-WIN4 · the second half of the invariant on Windows: what a plan grants must also be reachable. oldwindows
// (0.5.0+ba9d6d0, self-check ok) still failed every Antigravity turn: the session HOME the agy engine plan grants
// (state\sessions\master\agy) held NTFS junctions to the real profile, and agy under kriya-win-guard may not cross them
// ("The path cannot be traversed because it contains an untrusted mount point", ERROR_UNTRUSTED_MOUNT_POINT). So on
// win32 every engine × {master, worker, probe} session HOME that the engine plan grants is built here the Windows way
// (platform injected, an fs that refuses to make any link) and must contain no junction or symlink; so must the
// skills folders Claude Code (--plugin-dir) and Codex (.agents/skills) read.
test('NAT-WIN4 invariant on win32: no granted session HOME (or skills folder) holds a junction or symlink the engine must cross', async () => {
  const { prepareAgyHome } = await import('../server/agy.ts');
  const { findLinks, placeSignInFile } = await import('../server/nolinks.ts');
  const { linkSkills } = await import('../server/skills.ts');
  const made: string[] = [];
  const noLinkFs = new Proxy(fs, {
    get: (t, k: string) => (k === 'symlinkSync' || k === 'linkSync' ? (...a: unknown[]) => void made.push(`${k} ${a.join(' ')}`) : (t as unknown as Record<string, unknown>)[k]),
  }) as typeof fs;
  // The user's real profile, as on oldwindows: agy's file sign-in and identity, Codex's auth.json.
  const real = path.join(tmp, 'real-profile');
  fs.mkdirSync(path.join(real, '.gemini', 'antigravity-cli'), { recursive: true });
  fs.writeFileSync(path.join(real, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 't');
  fs.writeFileSync(path.join(real, '.gemini', 'antigravity-cli', 'installation_id'), 'i');
  fs.mkdirSync(path.join(real, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(real, '.codex', 'auth.json'), '{}');
  fs.mkdirSync(path.join(real, 'Documents'), { recursive: true });
  let homes = 0;
  for (const engine of ['claude', 'codex', 'agy'] as const) {
    for (const kind of ['master', 'worker', 'probe'] as const) {
      // The Windows plan grants exactly these HOMEs (runtimeRw) …
      const w = layoutContexts(engine, kind, WIN_AGENT, 'win32');
      const { enginePlan } = sessionGuardPlans(w.ctx, WIN_ENV, { ...w.target, home: WIN_HOME });
      for (const d of w.ctx.engineDirs ?? []) assert.ok(enginePlan!.runtimeRw.some((g) => g.toLowerCase() === d.toLowerCase()), `${engine} ${kind}: ${d} is granted`);
      // … and the same layout, built here the Windows way, holds no link.
      const p = layoutContexts(engine, kind, POSIX_AGENT, 'linux');
      for (const home of p.ctx.engineDirs ?? []) {
        if (engine === 'agy') prepareAgyHome(real, home, 'win32', noLinkFs);
        if (engine === 'codex') {
          fs.mkdirSync(home, { recursive: true });
          placeSignInFile(path.join(real, '.codex', 'auth.json'), path.join(home, 'auth.json'), 'win32', noLinkFs);
        }
        assert.deepEqual(findLinks(home), [], `${engine} ${kind}: ${home}`);
        homes++;
      }
    }
  }
  assert.equal(homes, 6, 'agy and codex × master, worker, probe');
  // Claude Code's --plugin-dir and Codex's .agents/skills: copies of the skills on Windows.
  const skill = path.join(POSIX_AGENT, 'skills', 'inv-skill');
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: inv-skill\ndescription: x\n---\n');
  for (const d of [path.join(POSIX_AGENT, 'skills-plugin', 'skills'), path.join(POSIX_AGENT, 'master', '.agents', 'skills')]) {
    fs.mkdirSync(d, { recursive: true });
    linkSkills(d, ['inv-skill'], true);
    assert.deepEqual(findLinks(d), [], d);
  }
  assert.deepEqual(made, [], 'nothing on the Windows path made a link');
});
