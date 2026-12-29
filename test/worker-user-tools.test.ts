import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// WORKERTOOL1 · A tool the user added (agent/tools/<slug>) runs in the worker's own sandbox, where its folder was not
// visible: "Cannot find module mcp.mjs". Now each such tool named for a worker brings its folder (read only), its
// state/ (read-write) and its note, and nothing else. Real commands in the real Linux guard here; the macOS profile by
// its text. The whole way through a server and an engine: worker-user-tools-e2e.test.ts.

const ROOT = tmpDir('t2-nbtools-');
const FAKE_HOME = path.join(ROOT, 'home');
const AGENT = path.join(FAKE_HOME, 'Kriya', 'assistant', 'agent');
const TOOLS = path.join(AGENT, 'tools');
const NOTES = path.join(AGENT, 'master', 'reference', 'tools');
const OUTSIDE = path.join(FAKE_HOME, 'elsewhere');
const PORT = await freePort(2);
for (const k of Object.keys(process.env)) if (/^(KRIYA|UPA)_/.test(k) && !k.startsWith('KRIYA_TEST')) delete process.env[k];
Object.assign(process.env, { HOME: FAKE_HOME, KRIYA_RUNTIME: 'native', UPA_HOME: AGENT, ...agentPorts(PORT), UPA_CLAUDE_BIN: '/bin/true', UPA_TMUX_SOCKET: `t2-nbtools-${PORT}`, TMUX_TMPDIR: ROOT, UPA_GUARD_LLM_SCAN: '0' });

const put = (f: string, text: string) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const tool = (slug: string, manifest: object = {}, files: Record<string, string> = { 'mcp.mjs': `console.log('${slug} runs')\n` }) => {
  put(path.join(TOOLS, slug, 'manifest.json'), JSON.stringify({ name: slug, description: `Notes of ${slug}`, mcp: { command: 'node', args: ['mcp.mjs'] }, ...manifest }));
  for (const [f, text] of Object.entries(files)) put(path.join(TOOLS, slug, f), text);
  put(path.join(NOTES, `${slug}.md`), `note of ${slug}\n`);
};
tool('sample');
tool('other');
put(path.join(TOOLS, 'other', 'state', 'data.txt'), 'other-data');
tool('nofile', {}, {});
tool('gone');
tool('linkedstate');
put(path.join(OUTSIDE, 'private.txt'), 'outside');
fs.symlinkSync(OUTSIDE, path.join(TOOLS, 'linkedstate', 'state'));
tool('withdata');
put(path.join(TOOLS, 'withdata', 'data', 'old.txt'), 'old');
put(path.join(TOOLS, 'other', 'data', 'd.txt'), 'other-data');
tool('linkeddata');
fs.symlinkSync(path.join(TOOLS, 'other', 'data'), path.join(TOOLS, 'linkeddata', 'data'));
tool('linkedfile', {}, {});
put(path.join(OUTSIDE, 'mcp.mjs'), '');
fs.symlinkSync(path.join(OUTSIDE, 'mcp.mjs'), path.join(TOOLS, 'linkedfile', 'mcp.mjs'));
put(path.join(OUTSIDE, 'linked', 'manifest.json'), JSON.stringify({ name: 'linked', mcp: { command: 'node', args: ['mcp.mjs'] } }));
put(path.join(OUTSIDE, 'linked', 'mcp.mjs'), '');
fs.symlinkSync(path.join(OUTSIDE, 'linked'), path.join(TOOLS, 'linked'));
put(path.join(TOOLS, 'badmanifest', 'manifest.json'), '{ not json');
tool('safe', { untrustedSafe: true });
fs.mkdirSync(path.join(TOOLS, 'safe', 'data'));
put(path.join(AGENT, 'state', 'secrets.env'), 'GH_TOKEN=secret-nbtools\n');
put(path.join(AGENT, 'tool-data', 'sample', 'x.txt'), 'hidden');
const FOLDER = path.join(AGENT, 'workspaces', 'job');
fs.mkdirSync(FOLDER, { recursive: true });

const eg = await import('../server/engineguard.ts');
const ng = await import('../server/nativeguard.ts');
const workers = await import('../server/workers.ts');
const { store } = await import('../server/store.ts');
const toolsMod = await import('../server/tools.ts');
const reg = await import('../server/engineregistry.ts');
const auto = await import('../server/automations.ts');
store.load();
toolsMod.loadTools();
fs.rmSync(path.join(TOOLS, 'gone'), { recursive: true });

after(() => void spawnSync('tmux', ['-L', `t2-nbtools-${PORT}`, 'kill-server'], { stdio: 'ignore' }));

let n = 0;
const ctx = (userTools: string[] | undefined, more: object = {}) => {
  const name = `w-t${++n}`;
  return { engine: 'claude' as const, name, cwd: FOLDER, addDirs: [], stateDir: path.join(AGENT, 'state', 'sessions', name), bin: process.execPath, ...(userTools ? { userTools } : {}), ...more };
};

const linuxGuard = process.platform === 'linux' && ng.nativeGuardStatus(false).available;

describe('WORKERTOOL1 · real commands in the Linux guard', { skip: linuxGuard ? false : 'needs bubblewrap' }, () => {
  /** What the engine process, and a command it runs, can do: { read | wrote | code } per path. */
  const probe = (g: ReturnType<typeof eg.engineGuard>, reads: string[], writes: string[], where: 'engine' | 'shell' = 'engine') => {
    const js = `const fs = require('fs'); const out = {};
for (const f of ${JSON.stringify(reads)}) try { out[f] = fs.statSync(f).isDirectory() ? fs.readdirSync(f).sort().join(',') : fs.readFileSync(f, 'utf8'); } catch (e) { out[f] = e.code; }
for (const f of ${JSON.stringify(writes)}) try { fs.writeFileSync(f, 'written'); out[f] = 'wrote'; } catch (e) { out[f] = e.code; }
console.log(JSON.stringify(out));`;
    const script = path.join(FOLDER, 'probe.cjs');
    fs.writeFileSync(script, js);
    const argv = where === 'engine' ? g.wrapArgv([process.execPath, script]) : g.wrapArgv([g.env.SHELL!, '-c', `'${process.execPath}' '${script}'`]);
    const r = spawnSync(argv[0]!, argv.slice(1), { cwd: FOLDER, encoding: 'utf8', timeout: 30_000, env: { ...process.env, ...g.env } as NodeJS.ProcessEnv });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout) as Record<string, string>;
  };
  const S = path.join(TOOLS, 'sample');
  const mcp = path.join(S, 'mcp.mjs');

  test('the tool given to the worker starts, and reads its note; its state/ is made and writable', () => {
    fs.rmSync(path.join(S, 'state'), { recursive: true, force: true });
    const g = eg.engineGuard(ctx(['sample']));
    const run = g.wrapArgv([process.execPath, mcp]);
    const r = spawnSync(run[0]!, run.slice(1), { encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.stdout.trim(), 'sample runs', r.stderr);
    const note = path.join(NOTES, 'sample.md');
    const data = path.join(S, 'state', 'a.txt');
    const got = probe(g, [note], [data]);
    assert.equal(got[note], 'note of sample\n');
    assert.equal(got[data], 'wrote');
    assert.equal(fs.readFileSync(data, 'utf8'), 'written', 'kept in the real folder');
    // Codex and the like read a note with a command.
    assert.equal(probe(g, [note], [], 'shell')[note], 'note of sample\n');
  });

  test('its data/ is writable when it is there, and never made', () => {
    const D = path.join(TOOLS, 'withdata');
    const g = eg.engineGuard(ctx(['withdata', 'sample']));
    const inData = path.join(D, 'data', 'new.txt');
    const got = probe(g, [path.join(D, 'data', 'old.txt'), path.join(TOOLS, 'other', 'data', 'd.txt')], [inData, path.join(D, 'new.mjs'), path.join(S, 'data', 'x.txt'), path.join(TOOLS, 'other', 'data', 'x.txt')]);
    assert.equal(got[path.join(D, 'data', 'old.txt')], 'old');
    assert.equal(got[inData], 'wrote');
    assert.equal(got[path.join(D, 'new.mjs')], 'EROFS');
    assert.equal(got[path.join(TOOLS, 'other', 'data', 'd.txt')], 'ENOENT');
    for (const f of [path.join(S, 'data', 'x.txt'), path.join(TOOLS, 'other', 'data', 'x.txt')]) assert.notEqual(got[f], 'wrote', f);
    assert.equal(fs.existsSync(path.join(S, 'data')), false, 'a tool without data/ gets none');
    assert.notEqual(probe(g, [], [inData], 'shell')[inData], 'wrote', 'its commands: nothing of it');
  });

  test('refused: the tool\'s code, another tool, its state and its note, tool-data, secrets.env, the rest of the master\'s folder', () => {
    put(path.join(AGENT, 'master', 'CLAUDE.md'), 'master');
    const g = eg.engineGuard(ctx(['sample']));
    const hidden = [path.join(TOOLS, 'other'), path.join(TOOLS, 'other', 'mcp.mjs'), path.join(TOOLS, 'other', 'state', 'data.txt'), path.join(NOTES, 'other.md'), path.join(AGENT, 'tool-data', 'sample', 'x.txt'), path.join(AGENT, 'state', 'secrets.env'), path.join(AGENT, 'master', 'CLAUDE.md')];
    const code = [mcp, path.join(S, 'new.mjs'), path.join(S, 'manifest.json'), path.join(NOTES, 'sample.md'), path.join(TOOLS, 'new.txt'), path.join(TOOLS, 'other', 'state', 'new.txt')];
    for (const where of ['engine', 'shell'] as const) {
      const got = probe(g, hidden, code, where);
      for (const f of hidden) assert.ok(['ENOENT', 'EACCES', 'EPERM'].includes(got[f]!), `${where} read ${f}: ${got[f]}`);
      for (const f of code) assert.ok(['ENOENT', 'EACCES', 'EPERM', 'EROFS'].includes(got[f]!), `${where} wrote ${f}: ${got[f]}`);
    }
    assert.equal(probe(g, [TOOLS], [])[TOOLS], 'sample', 'of all the tools it sees only its own');
    assert.match(fs.readFileSync(mcp, 'utf8'), /sample runs/);
  });

  test('its commands see the tool only where they start it (toolset "shell": kriya-tool)', () => {
    assert.equal(probe(eg.engineGuard(ctx(['sample'])), [mcp], [], 'shell')[mcp], 'ENOENT');
    const g = eg.engineGuard(ctx(['sample'], { shellToken: true }));
    const data = path.join(S, 'state', 'b.txt');
    const got = probe(g, [mcp], [data, path.join(S, 'new.mjs')], 'shell');
    assert.match(got[mcp]!, /sample runs/);
    assert.equal(got[data], 'wrote');
    assert.equal(got[path.join(S, 'new.mjs')], 'EROFS');
  });

  test('without a tool named, nothing of tools/ is there', () => {
    assert.equal(probe(eg.engineGuard(ctx(undefined)), [TOOLS], [])[TOOLS], 'ENOENT');
  });

  test('a worker whose own folder is the tool\'s folder still edits it', () => {
    const g = eg.engineGuard(ctx(['sample'], { cwd: S }));
    const argv = g.wrapArgv([process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(path.join(S, 'edited.txt'))}, 'x')`]);
    const r = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 0, r.stderr);
    fs.rmSync(path.join(S, 'edited.txt'));
  });
});

describe('WORKERTOOL1 · a folder that points somewhere else is never opened', () => {
  for (const [slug, why] of [['linked', /linked.*link/], ['linkedstate', /state.*link/], ['linkeddata', /data.*link/], ['gone', /gone.*missing/], ['../state', /not a tool/]] as const)
    test(slug, () => assert.throws(() => eg.engineGuard(ctx([slug])), why));
});

test('WORKERTOOL1 · the macOS profile (its text; not run on a Mac): code read only, state/ writable, nothing of another tool', () => {
  fs.mkdirSync(path.join(TOOLS, 'sample', 'state'), { recursive: true });
  const { enginePlan, shellPlan } = eg.sessionGuardPlans(ctx(['sample', 'withdata'], { engine: 'codex' }), process.env, { platform: 'darwin' });
  const text = ng.buildSeatbeltProfile(enginePlan!);
  const S = path.join(fs.realpathSync(TOOLS), 'sample');
  const note = path.join(fs.realpathSync(NOTES), 'sample.md');
  const lines = text.split('\n');
  assert.ok(lines.includes(`(allow file-read* (subpath "${S}"))`), text);
  assert.ok(lines.includes(`(allow file-read* file-write* (subpath "${S}/state"))`));
  assert.ok(lines.includes(`(allow file-read* file-write* (subpath "${path.dirname(S)}/withdata/data"))`));
  assert.ok(!text.includes(`"${S}/data"`), 'not there: not opened');
  assert.ok(lines.includes(`(allow file-read* (subpath "${note}"))`));
  assert.ok(!lines.some((l) => l.includes('file-write*') && l.startsWith('(allow') && (l.includes(`"${S}"`) || l.includes(`"${path.dirname(S)}"`))));
  assert.ok(!lines.some((l) => l.startsWith('(allow') && (l.includes(`${path.dirname(S)}/other`) || l.includes(`"${path.dirname(S)}"`))));
  assert.ok(lines.some((l) => l.startsWith('(deny file-read* file-write*') && l.includes('/agent/state"')));
  assert.ok(!ng.buildSeatbeltProfile(shellPlan).includes(`"${S}"`), 'a command does not need the folder');
});

test('WORKERTOOL1 · Claude Code on macOS runs outside the guard: a linked tool folder starts there as before, its commands get nothing of it', () => {
  const { enginePlan, shellPlan } = eg.sessionGuardPlans(ctx(['linked', 'sample']), process.env, { platform: 'darwin' });
  assert.equal(enginePlan, null);
  assert.deepEqual([...shellPlan.ro, ...shellPlan.rw].filter((p) => p.startsWith(OUTSIDE) || p.startsWith(TOOLS)), []);
  assert.throws(() => eg.sessionGuardPlans(ctx(['linked'], { shellToken: true }), process.env, { platform: 'darwin' }), /linked.*link/, 'its commands start the tool: refused');
});

describe('WORKERTOOL1 · what the master is told', () => {
  const spawn = (tools: string[] | undefined, more: object = {}) => workers.spawnWorker({ name: `t2-${++n}`, task: 'x', folder: FOLDER, harness: 'claude', ...(tools ? { tools } : {}), ...more });
  const stop = async (r: { worker_id: string }) => void (await workers.stopWorker(r.worker_id));
  before(() => void toolsMod.loadTools());

  test('a named tool that can\'t start is refused at once, in plain words, and no worker is made', () => {
    const before = store.state.workers.length;
    assert.throws(() => spawn(['nofile']), /"nofile".*mcp\.mjs.*missing/);
    assert.throws(() => spawn(['badmanifest']), /"badmanifest".*manifest\.json/);
    if (linuxGuard) {
      assert.throws(() => spawn(['linked']), /"linked".*link/);
      assert.throws(() => spawn(['linkedstate']), /"linkedstate".*link/);
      assert.throws(() => spawn(['linkeddata']), /"linkeddata".*link/);
      assert.throws(() => spawn(['linkedfile']), /"linkedfile".*mcp\.mjs.*outside/);
    }
    assert.equal(store.state.workers.length, before);
  });

  test('a tool that breaks later: the worker stalls and the master gets the reason', async () => {
    tool('later');
    toolsMod.loadTools();
    const r = spawn(['later']);
    fs.rmSync(path.join(TOOLS, 'later', 'mcp.mjs'));
    await workers.stopWorker(r.worker_id);
    store.update(() => (workers.getWorker(r.worker_id).status = 'idle'));
    for (let i = 0; i < 100 && workers.getWorker(r.worker_id).status !== 'stalled'; i++) {
      if (i % 10 === 0) workers.messageWorker(r.worker_id, 'go on');
      await new Promise((res) => setTimeout(res, 100));
    }
    const item = store.state.inbox.find((x) => x.from.includes(r.worker_id));
    assert.match(item?.text ?? '', /"later".*mcp\.mjs.*missing/);
  });

  test('an untrusted worker gets nothing new', { skip: linuxGuard ? false : 'needs bubblewrap' }, async () => {
    /** The guard its engine was started with, as written for that start. */
    const plan = async (r: { worker_id: string }) => {
      const f = path.join(AGENT, 'state', 'sessions', `w-${r.worker_id}`, 'conf', 'native-guard-engine.json');
      for (let i = 0; i < 200 && !fs.existsSync(f); i++) await new Promise((res) => setTimeout(res, 50));
      const p = JSON.parse(fs.readFileSync(f, 'utf8')) as { ro: string[]; rw: string[] };
      await stop(r);
      return { ro: p.ro.filter((x) => x.startsWith(AGENT)), rw: p.rw.filter((x) => x.startsWith(TOOLS)) };
    };
    const u = spawn(['safe', 'sample'], { untrusted: true });
    assert.deepEqual(u.tools, ['safe']);
    assert.deepEqual(await plan(u), { ro: [], rw: [] });
    const t = spawn(['safe', 'sample']);
    assert.deepEqual(await plan(t), { ro: [path.join(NOTES, 'safe.md'), path.join(NOTES, 'sample.md'), path.join(TOOLS, 'safe'), path.join(TOOLS, 'sample')], rw: [path.join(TOOLS, 'safe', 'data'), path.join(TOOLS, 'safe', 'state'), path.join(TOOLS, 'sample', 'state')] });
  });
});

describe('WORKERTOOL1 · a broken tool nobody named by hand is left out, and the master is told', () => {
  const job = (more: object = {}) => workers.spawnWorker({ name: `t2-${++n}`, task: 'x', kind: 'mechanical', folder: FOLDER, harness: 'claude', ...more } as Parameters<typeof workers.spawnWorker>[0]) as { worker_id: string; tools: string[]; tools_left_out?: string[] };
  const until = async (what: string, f: () => unknown) => {
    for (let i = 0; i < 100; i++) {
      if (f()) return;
      await new Promise((res) => setTimeout(res, 100));
    }
    assert.fail(what);
  };
  const files = new Map<string, unknown>();
  before(() => {
    reg.init({ read: <T>(k: string) => (files.get(k) as T) ?? null, write: (k, d) => void files.set(k, d), models: () => [] });
    workers.workerHooks.end.push(auto.onWorkerEnd);
    tool('later', { workers: true });
    toolsMod.loadTools();
  });
  const defaults = (slugs: string[]) => {
    reg.setSettings({ workerTools: { mechanical: slugs } });
  };

  test('from the defaults for the task: the worker starts without it, nothing of it is opened, the result says which and why', async () => {
    defaults(['sample', 'nofile', 'badmanifest', 'linkeddata']);
    const r = job();
    const planFile = path.join(AGENT, 'state', 'sessions', `w-${r.worker_id}`, 'conf', 'native-guard-engine.json');
    if (linuxGuard) await until('its guard is written', () => fs.existsSync(planFile));
    await workers.stopWorker(r.worker_id);
    const bad = linuxGuard ? ['nofile', 'badmanifest', 'linkeddata'] : ['nofile', 'badmanifest'];
    assert.deepEqual(r.tools, ['sample', 'nofile', 'badmanifest', 'linkeddata'].filter((s) => !bad.includes(s)));
    assert.equal(r.tools_left_out?.length, bad.length, JSON.stringify(r));
    for (const s of bad) assert.ok(r.tools_left_out!.some((x) => x.includes(`"${s}"`)), s);
    assert.match(r.tools_left_out!.join('\n'), /"nofile".*mcp\.mjs.*missing/);
    assert.deepEqual((workers.workerView(workers.getWorker(r.worker_id)) as { toolsLeftOut?: string[] }).toolsLeftOut, r.tools_left_out);
    if (linuxGuard) {
      const p = JSON.parse(fs.readFileSync(planFile, 'utf8')) as { ro: string[]; rw: string[] };
      assert.deepEqual([...p.ro, ...p.rw].filter((x) => bad.some((s) => x.includes(`/${s}`)) || x.startsWith(path.join(TOOLS, 'other'))), []);
      assert.ok(p.ro.includes(path.join(TOOLS, 'sample')));
    }
    // The same tool, named by hand: still refused.
    assert.throws(() => job({ tools: ['sample', 'nofile'] }), /"nofile".*missing/);
    // Nothing broken: nothing said.
    const ok = job({ tools: ['sample'] });
    await workers.stopWorker(ok.worker_id);
    assert.equal('tools_left_out' in ok, false);
  });

  test('it breaks after the start: the worker goes on without it, and the master hears it', async () => {
    defaults(['sample', 'later']);
    const r = job();
    assert.deepEqual(r.tools, ['sample', 'later']);
    await workers.stopWorker(r.worker_id);
    fs.rmSync(path.join(TOOLS, 'later', 'mcp.mjs'));
    store.update(() => (workers.getWorker(r.worker_id).status = 'idle'));
    await until('left out', () => {
      if (!workers.getWorker(r.worker_id).tools.includes('later')) return true;
      workers.messageWorker(r.worker_id, 'go on');
      return false;
    });
    await workers.stopWorker(r.worker_id);
    const said = store.state.inbox.filter((x) => x.from.includes(r.worker_id) && /without/.test(x.text));
    assert.equal(said.length, 1, JSON.stringify(said));
    assert.match(said[0]!.text, /"later".*mcp\.mjs.*missing/);
    tool('later', { workers: true });
    toolsMod.loadTools();
  });

  for (const [how, brief] of [['every worker tool', undefined], ['the tools of its own brief', ['later', 'nofile2']]] as const)
    test(`an automation with ${how}: the run is not stopped, and its result says what was left out`, async () => {
      tool('nofile2', { workers: true }, {});
      toolsMod.loadTools();
      const a = auto.createAutomation({ name: `t2 auto ${++n}`, when: 'Every weekday 10:00 IST', task: 'x', ...(brief ? { tools: [...brief] } : {}) } as Parameters<typeof auto.createAutomation>[0]);
      await auto.runNow(a.id);
      const run = () => auto.history(a.id)[0]! as ReturnType<typeof auto.history>[0] & { toolsLeftOut?: string[] };
      assert.equal(run().status, 'running', JSON.stringify(run()));
      const w = workers.getWorker(run().workerId!);
      assert.ok(w.tools.includes('later') && !w.tools.includes('nofile2'), JSON.stringify(w.tools));
      workers.finish(w.id, { status: 'done', summary: 'All fine' });
      await workers.stopWorker(w.id); // the report goes out when its turn ends
      await until('the run ends', () => run().status === 'done');
      assert.equal(run().summary, 'All fine');
      assert.ok(run().toolsLeftOut?.some((x) => /"nofile2".*mcp\.mjs.*missing/.test(x)), JSON.stringify(run()));
      const item = store.state.inbox.findLast((x) => x.from.includes(a.name))!;
      assert.match(item.text, /All fine[\s\S]*"nofile2".*mcp\.mjs.*missing/);
      await auto.deleteAutomation(a.id);
    });

  test('an automation whose worker finished before a restart and its report did not go out: told once, with what was left out', async () => {
    tool('nofile2', { workers: true }, {});
    toolsMod.loadTools();
    const a = auto.createAutomation({ name: `t2 auto ${++n}`, when: 'Every weekday 10:00 IST', task: 'x', tools: ['sample', 'nofile2'] } as Parameters<typeof auto.createAutomation>[0]);
    await auto.runNow(a.id);
    const run = () => auto.history(a.id)[0]!;
    const w = workers.getWorker(run().workerId!);
    await workers.stopWorker(w.id);
    // As saved by a server that ended between its finish and the end of its turn.
    store.update(() => Object.assign(w, { status: 'done', pending: [], result: { status: 'done', summary: 'Before the restart', verification: '', outputs: [] }, report: { at: new Date().toISOString(), learned: '' } }));
    for (const x of store.state.workers) if (x.id !== w.id && x.status !== 'stopped') await workers.stopWorker(x.id);
    auto.startAutomations(); // before resumeWorkers, as main.ts does
    try {
      workers.resumeWorkers();
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      auto.stopAutomations();
    }
    assert.equal(run().status, 'done');
    const items = store.state.inbox.filter((x) => /Before the restart/.test(x.text));
    assert.equal(items.length, 1, JSON.stringify(items));
    assert.match(items[0]!.text, /Ran without: .*"nofile2".*mcp\.mjs.*missing/);
    await auto.deleteAutomation(a.id);
  });
});

test('WORKERTOOL1 · every engine passes the worker\'s tools to its guard', () => {
  for (const f of ['session', 'codex', 'agy', 'opencode', 'osssession']) assert.match(fs.readFileSync(path.join(import.meta.dirname, '..', 'server', `${f}.ts`), 'utf8'), /engineGuard\(\{[^}]*userTools: spec\.userTools/, f);
});
