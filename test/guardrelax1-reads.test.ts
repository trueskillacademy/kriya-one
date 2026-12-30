import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// GUARD-RELAX1 (b) · A worker can read the how-tos (master/reference/) and the skills (agent/skills/) that briefs and
// tool notes point to. Read only, by a closed list, and nothing that holds a secret, state or the user's data. Real
// commands in the Linux guard; macOS by its profile's text, Windows by its plan (neither was run there).

const ROOT = tmpDir('t2-gr1b-');
const HOME = path.join(ROOT, 'home');
const AGENT = path.join(HOME, 'Kriya', 'assistant', 'agent');
const REF = path.join(AGENT, 'master', 'reference');
const SKILLS = path.join(AGENT, 'skills');
const JOB = path.join(AGENT, 'workspaces', 'job');
const PORT = await freePort(2);
for (const k of Object.keys(process.env)) if (/^(KRIYA|UPA)_/.test(k) && !k.startsWith('KRIYA_TEST')) delete process.env[k];
Object.assign(process.env, { HOME, KRIYA_RUNTIME: 'native', UPA_HOME: AGENT, ...agentPorts(PORT), UPA_CLAUDE_BIN: '/bin/true', UPA_TMUX_SOCKET: `t2-gr1b-${PORT}`, TMUX_TMPDIR: ROOT, UPA_GUARD_LLM_SCAN: '0' });
const put = (f: string, text: string) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, text), f);
const skill = (name: string, body = 'How it is done.') => put(path.join(SKILLS, name, 'SKILL.md'), `---\nname: ${name}\ndescription: What it does, and when to use it here.\n---\n${body}\n`);
const TEMPLATES = path.resolve(import.meta.dirname, '..', 'templates', 'skills');

fs.mkdirSync(JOB, { recursive: true });
put(path.join(AGENT, 'tools', 'mine', 'manifest.json'), JSON.stringify({ name: 'mine', description: 'The user’s own words', mcp: { command: 'node', args: ['mcp.mjs'] } }));
put(path.join(AGENT, 'tools', 'mine', 'mcp.mjs'), '');
for (const f of ['canvas.md', 'workers.md', 'making-tools.md', 'tools/web-browser.md', 'tools/mail.md', 'tools/mine.md', 'own-note.md', 'data.json']) put(path.join(REF, f), `text of ${f}`);
fs.cpSync(path.join(TEMPLATES, 'write-a-skill'), path.join(SKILLS, 'write-a-skill'), { recursive: true });
skill('learned');
put(path.join(SKILLS, 'learned', 'scripts', 'run.sh'), 'echo hi');
// Left out: a secret, state, a link, too big to check, switched off, not a skill.
skill('secret', 'password: hunter22secret');
skill('secretbeside');
put(path.join(SKILLS, 'secretbeside', 'scripts', 'x.sh'), 'TOKEN=abcdefghijklmnop1234');
skill('withstate');
put(path.join(SKILLS, 'withstate', 'state', 'log.txt'), 'x');
skill('withenv');
put(path.join(SKILLS, 'withenv', '.env'), 'X=1');
skill('withlink');
fs.symlinkSync(path.join(AGENT, 'state'), path.join(SKILLS, 'withlink', 'more'));
skill('toobig');
put(path.join(SKILLS, 'toobig', 'big.txt'), 'x'.repeat(300 * 1024));
skill('personal', 'Send it to someone.real@mail-provider.net');
skill('phone', 'Call +44 20 7946 0958 first.');
skill('saved', 'Use zz-saved-value-9 here.');
skill('off');
put(path.join(SKILLS, '.updates', 'canvas-app', 'SKILL.md'), 'x');
put(path.join(ROOT, 'elsewhere', 'SKILL.md'), '---\nname: linked\ndescription: What it does, and when to use it here.\n---\nx\n');
fs.symlinkSync(path.join(ROOT, 'elsewhere'), path.join(SKILLS, 'linked'));
put(path.join(AGENT, 'state', 'skills.json'), JSON.stringify({ disabled: ['off'] }));

const OPEN = [...['canvas.md', 'workers.md', 'making-tools.md', 'tools/web-browser.md', 'tools/mail.md'].map((f) => path.join(REF, f)), path.join(SKILLS, 'write-a-skill', 'SKILL.md'), path.join(SKILLS, 'learned', 'SKILL.md'), path.join(SKILLS, 'learned', 'scripts', 'run.sh')];
const LEFT_OUT = [...['tools/mine.md', 'own-note.md', 'data.json'].map((f) => path.join(REF, f)), ...['secret', 'secretbeside', 'withstate', 'withenv', 'withlink', 'toobig', 'personal', 'phone', 'saved', 'off', 'linked', '.updates/canvas-app'].map((n) => path.join(SKILLS, n, 'SKILL.md'))];
/** Stays closed: sign-ins, keys, vault, memory, other workers' folders, Kriya's own state. */
const CLOSED = [
  put(path.join(HOME, '.ssh', 'id_test'), 'k'),
  put(path.join(HOME, '.codex', 'auth.json'), 'k'),
  put(path.join(AGENT, 'state', 'vault', 'master.key'), 'k'),
  put(path.join(AGENT, 'state', 'secrets.env'), 'A=k\nB=zz-saved-value-9\n'),
  put(path.join(AGENT, 'state', 'state.json.old'), 'k'),
  put(path.join(AGENT, '.one', 'x.json'), 'k'),
  put(path.join(AGENT, 'tool-data', 'gmail', 'token.json'), 'k'),
  put(path.join(AGENT, 'master', 'memory', 'MEMORY.md'), 'k'),
  put(path.join(AGENT, 'master', 'CLAUDE.md'), 'k'),
  put(path.join(AGENT, 'master', 'drafts', 'd.md'), 'k'),
  put(path.join(AGENT, 'workspaces', 'other', 'a.txt'), 'k'),
];

const eg = await import('../server/engineguard.ts');
const ng = await import('../server/nativeguard.ts');
const reads = await import('../server/workerreads.ts');
const workers = await import('../server/workers.ts');
const { store } = await import('../server/store.ts');
const toolsMod = await import('../server/tools.ts');
const master = await import('../server/master.ts');
store.load();
toolsMod.loadTools();
after(async () => {
  // A worker stopped as it starts can still open its session a moment later: wait for it, then end them all.
  await new Promise((r) => setTimeout(r, 1500));
  spawnSync('tmux', ['-L', `t2-gr1b-${PORT}`, 'kill-server'], { stdio: 'ignore' });
});

let n = 0;
const ctx = (more: object = {}) => {
  const name = `w-r${++n}`;
  return { engine: 'claude' as const, name, cwd: JOB, addDirs: [], stateDir: path.join(AGENT, 'state', 'sessions', name), bin: process.execPath, howTos: true, ...more };
};
const linuxGuard = process.platform === 'linux' && ng.nativeGuardStatus(false).available;
const real = (p: string) => fs.realpathSync(p);

describe('GUARD-RELAX1 b · real commands in the Linux guard', { skip: linuxGuard ? false : 'needs bubblewrap' }, () => {
  const probe = (g: ReturnType<typeof eg.engineGuard>, files: string[], where: 'engine' | 'shell') => {
    const script = put(path.join(JOB, 'probe.cjs'), `const fs = require('fs'); const out = {};
for (const f of ${JSON.stringify(files)}) { const o = out[f] = {};
try { o.read = fs.readFileSync(f, 'utf8').length > 0; } catch (e) { o.read = e.code; }
try { fs.appendFileSync(f, 'x'); o.write = true; } catch (e) { o.write = e.code; }
try { fs.writeFileSync(require('path').dirname(f) + '/planted', 'x'); o.beside = true; } catch (e) { o.beside = e.code; } }
console.log(JSON.stringify(out));`);
    const argv = where === 'engine' ? g.wrapArgv([process.execPath, script]) : g.wrapArgv([g.env.SHELL!, '-c', `'${process.execPath}' '${script}'`]);
    const r = spawnSync(argv[0]!, argv.slice(1), { cwd: JOB, encoding: 'utf8', timeout: 30_000, env: { ...process.env, ...g.env } as NodeJS.ProcessEnv });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout) as Record<string, { read: true | string; write: true | string; beside: true | string }>;
  };
  for (const where of ['engine', 'shell'] as const)
    test(`${where}: the how-tos and skills can be read, never written; the rest is not there`, () => {
      const got = probe(eg.engineGuard(ctx()), [...OPEN, ...LEFT_OUT, ...CLOSED], where);
      for (const f of OPEN) assert.equal(got[f]!.read, true, `${f}: ${got[f]!.read}`);
      for (const f of [...LEFT_OUT, ...CLOSED]) assert.ok(['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR'].includes(String(got[f]!.read)), `${f} read: ${got[f]!.read}`);
      for (const f of [...OPEN, ...LEFT_OUT, ...CLOSED]) for (const w of [got[f]!.write, got[f]!.beside]) assert.ok(['ENOENT', 'EACCES', 'EPERM', 'EROFS', 'ENOTDIR'].includes(String(w)), `${f} written: ${w}`);
    });
  test('the brand’s colours and fonts (design-tokens.json, DS1) lie beside them: read, never written', () => {
    const tokens = put(path.join(AGENT, 'design-tokens.json'), '{}');
    try {
      for (const where of ['engine', 'shell'] as const) {
        const got = probe(eg.engineGuard(ctx()), [tokens, ...OPEN], where);
        for (const f of [tokens, ...OPEN]) assert.equal(got[f]!.read, true, `${where} ${f}: ${got[f]!.read}`);
        assert.ok(['EACCES', 'EPERM', 'EROFS'].includes(String(got[tokens]!.write)), String(got[tokens]!.write));
      }
    } finally {
      fs.rmSync(tokens);
    }
  });
  test('a session that is not a normal worker gets nothing of it', () => {
    for (const where of ['engine', 'shell'] as const) {
      const got = probe(eg.engineGuard(ctx({ howTos: undefined })), OPEN, where);
      for (const f of OPEN) assert.equal(got[f]!.read, 'ENOENT', f);
    }
  });
  test('started by Kriya: a worker gets it, an untrusted one gets nothing new', async () => {
    const plan = async (more: object) => {
      const r = workers.spawnWorker({ name: `t2-${++n}`, task: 'x', folder: JOB, harness: 'claude', tools: [], ...more } as Parameters<typeof workers.spawnWorker>[0]) as { worker_id: string };
      const d = path.join(AGENT, 'state', 'sessions', `w-${r.worker_id}`, 'conf');
      for (let i = 0; i < 200 && !fs.existsSync(path.join(d, 'native-guard-engine.json')); i++) await new Promise((res) => setTimeout(res, 50));
      const ro = ['native-guard-engine.json', 'native-guard.json'].map((f) => (JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')) as { ro: string[] }).ro.filter((p) => p.startsWith(AGENT)));
      await workers.stopWorker(r.worker_id);
      return ro;
    };
    assert.deepEqual(await plan({ untrusted: true }), [[], []]);
    const want = reads.workerReads().sort();
    assert.ok(want.length >= 6);
    for (const ro of await plan({})) assert.deepEqual(ro.sort(), want);
  });
});

describe('GUARD-RELAX1 b · what is opened', () => {
  test('exactly the closed list', () => {
    const want = [...['canvas.md', 'workers.md', 'making-tools.md', 'tools/web-browser.md', 'tools/mail.md'].map((f) => path.join(REF, f)), path.join(SKILLS, 'learned'), path.join(SKILLS, 'write-a-skill')];
    assert.deepEqual(reads.workerReads().sort(), want.map(real).sort());
  });
  test('a how-to Kriya writes is on the list, or it is decided here that it is not', () => {
    assert.deepEqual(Object.keys(master.referenceFiles()).filter((f) => !f.startsWith('tools/')).sort(), [...reads.HOW_TOS].sort());
  });
  test('the how-tos hold none of the user’s secrets or names', () => {
    put(path.join(AGENT, 'state', 'secrets.env'), 'MY_KEY=zz-secret-value-1\nB=zz-saved-value-9\n');
    const files = master.referenceFiles();
    for (const f of reads.HOW_TOS) assert.ok(!/zz-secret-value-1|MY_KEY/.test(files[f] ?? ''), f);
  });
  test('a folder that is a link opens nothing', () => {
    for (const d of [REF, SKILLS]) {
      fs.renameSync(d, `${d}-away`);
      fs.symlinkSync(path.join(AGENT, 'state'), d);
      try {
        assert.deepEqual(reads.workerReads().filter((p) => !p.startsWith(d === REF ? real(SKILLS) : real(REF))), [], d);
      } finally {
        fs.rmSync(d);
        fs.renameSync(`${d}-away`, d);
      }
    }
    const f = path.join(REF, 'canvas.md');
    fs.renameSync(f, `${f}-away`);
    fs.symlinkSync(path.join(AGENT, 'master', 'memory', 'MEMORY.md'), f);
    assert.ok(!reads.workerReads().some((p) => /canvas\.md|MEMORY/.test(p)));
    fs.rmSync(f);
    fs.renameSync(`${f}-away`, f);
  });
});

test('GUARD-RELAX1 b · the macOS profile (its text; not run on a Mac): read only, nothing closed', () => {
  const { enginePlan, shellPlan } = eg.sessionGuardPlans(ctx({ engine: 'agy' }), process.env, { platform: 'darwin' });
  for (const p of [enginePlan!, shellPlan]) {
    const allow = ng.buildSeatbeltProfile(p).split('\n').filter((l) => l.startsWith('(allow'));
    for (const f of reads.workerReads()) {
      assert.ok(allow.includes(`(allow file-read* (subpath "${f}"))`), f);
      assert.ok(!allow.some((l) => l.includes('file-write') && l.includes(`"${f}"`)), f);
    }
    for (const f of [...LEFT_OUT, ...CLOSED, REF, SKILLS, path.join(AGENT, 'master'), AGENT]) assert.ok(!allow.some((l) => l.includes(`"${f}"`) || l.includes(`"${path.dirname(f)}"`)), f);
  }
});

test('GUARD-RELAX1 b · the Windows plan (not run on Windows): read only, nothing closed', () => {
  const U = 'C:\\Users\\Admin';
  const env = { USERPROFILE: U, HOME: U, LOCALAPPDATA: `${U}\\AppData\\Local`, APPDATA: `${U}\\AppData\\Roaming`, KRIYA_RUNTIME: 'native' };
  const win = (p: string) => path.win32.join(U, path.relative(real(HOME), fs.existsSync(path.dirname(p)) ? path.join(real(path.dirname(p)), path.basename(p)) : p).replace(/\//g, '\\'));
  const agentHome = win(AGENT);
  const howTos = reads.workerReads().map(win);
  const c = { ...ctx(), cwd: win(JOB), stateDir: path.win32.join(agentHome, 'state', 'sessions', 'w-x'), bin: undefined };
  const { enginePlan, shellPlan } = eg.sessionGuardPlans(c, env, { platform: 'win32', agentHome, home: U, masterDir: path.win32.join(agentHome, 'master'), shellRw: [win(JOB)], howTos, existing: (ps) => ps });
  for (const p of [enginePlan!, shellPlan]) {
    const can = (f: string, dirs: string[]) => dirs.some((g) => ng.within(f, g)) && !ng.isBlockedPath(f, p.blocked);
    for (const f of howTos) {
      assert.ok(can(f, p.ro), f);
      assert.ok(!can(f, [...p.rw, ...p.runtimeRw]), f);
    }
    for (const f of [...LEFT_OUT.filter((x) => !x.includes('/linked/')), ...CLOSED]) assert.ok(!can(win(f), [...p.ro, ...p.rw, ...p.runtimeRw]), `${p.role} ${win(f)}`);
  }
});
