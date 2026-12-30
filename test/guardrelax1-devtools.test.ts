import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// GUARD-RELAX1 (a) · Web DevTools saves screenshots, traces and reports in the worker's OWN job folder. The tool runs
// outside the worker's sandbox, so its own checks are the wall: links are resolved, and nothing outside is written.
// The whole way with a real test browser: guardrelax1-devtools-browser.test.ts.

const ROOT = tmpDir('t2-gr1a-');
const HOME = path.join(ROOT, 'home');
const AGENT = path.join(HOME, 'Kriya', 'assistant', 'agent');
const JOB = path.join(AGENT, 'workspaces', 'job');
const OTHER = path.join(AGENT, 'workspaces', 'other');
const WS = path.join(ROOT, 'devtools-tmp', 's-1', 'files');
for (const k of Object.keys(process.env)) if (/^(KRIYA|UPA)_/.test(k) && !k.startsWith('KRIYA_TEST')) delete process.env[k];
Object.assign(process.env, { HOME, KRIYA_RUNTIME: 'native', UPA_HOME: AGENT, ...agentPorts(await freePort(2)) });
const put = (f: string, text: string) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, text), f);
for (const d of [JOB, WS, path.join(AGENT, 'master')]) fs.mkdirSync(d, { recursive: true });

/** The closed list: sign-ins, keys, the vault, memory, another worker's folder, Kriya's own state. */
const CLOSED = [
  put(path.join(HOME, '.claude', '.credentials.json'), 'keep'),
  put(path.join(HOME, '.ssh', 'id_test'), 'keep'),
  put(path.join(AGENT, 'state', 'vault', 'master.key'), 'keep'),
  put(path.join(AGENT, 'master', 'memory', 'MEMORY.md'), 'keep'),
  put(path.join(OTHER, 'a.png'), 'keep'),
  put(path.join(AGENT, 'state', 'state.json'), 'keep'),
  put(path.join(AGENT, '.one', 'x.json'), 'keep'),
  put(path.join(AGENT, 'tool-data', 'web-browser', 'profile', 'Cookies'), 'keep'),
];
const untouched = () => {
  for (const f of CLOSED) {
    assert.equal(fs.readFileSync(f, 'utf8'), 'keep', f);
    assert.deepEqual(fs.readdirSync(path.dirname(f)).filter((x) => /^(new|report)/.test(x)), [], path.dirname(f));
  }
};

const TOOL = path.resolve(import.meta.dirname, '..', 'tools', 'web-devtools');
const policy = await import(path.join(TOOL, 'lib', 'policy.mjs'));
const jf = await import(path.join(TOOL, 'lib', 'jobfiles.mjs'));
const tools = await import('../server/tools.ts');
const refuse = (name: string, args: object, job: string | null = JOB) => policy.refusal(name, args, { workspace: WS, job }) as string | null;
const SAVES: [string, (p: string) => object][] = [
  ['take_screenshot', (p) => ({ filePath: p })],
  ['performance_start_trace', (p) => ({ filePath: p })],
  ['performance_stop_trace', (p) => ({ filePath: p })],
  ['lighthouse_audit', (p) => ({ outputDirPath: p })],
];

describe('GUARD-RELAX1 a · what may be asked for', () => {
  test('screenshots, traces and reports: into the job folder, also a new folder in it', () => {
    for (const [n, a] of SAVES) for (const p of ['x.png', 'shots/deep/x.png']) assert.equal(refuse(n, a(path.join(JOB, p))), null, `${n} ${p}`);
    assert.equal(refuse('take_screenshot', { filePath: path.join(WS, 'x.png') }), null, 'its own folder as before');
  });

  test('refused: the closed list, a path that climbs out, a folder whose name only starts the same', () => {
    fs.mkdirSync(`${JOB}2`, { recursive: true });
    for (const [n, a] of SAVES) for (const p of [...CLOSED, `${JOB}/../other/new.png`, `${JOB}2/new.png`, path.join(HOME, 'new.png'), '/etc/new.png']) assert.match(String(refuse(n, a(p))), /folder/, `${n} ${p}`);
  });

  test('refused: a link in the job folder that leads out; one that stays inside is fine', () => {
    CLOSED.forEach((f, i) => {
      fs.symlinkSync(path.dirname(f), path.join(JOB, `dir${i}`));
      fs.symlinkSync(f, path.join(JOB, `file${i}.png`));
    });
    fs.symlinkSync(path.join(HOME, 'nowhere.png'), path.join(JOB, 'dangling.png'));
    fs.mkdirSync(path.join(JOB, 'real'), { recursive: true });
    fs.symlinkSync(path.join(JOB, 'real'), path.join(JOB, 'alias'));
    for (const [n, a] of SAVES) {
      CLOSED.forEach((f, i) => {
        assert.match(String(refuse(n, a(path.join(JOB, `dir${i}`, path.basename(f))))), /folder/, `${n} dir${i}`);
        assert.match(String(refuse(n, a(path.join(JOB, `dir${i}`, 'new', 'x.png')))), /folder/, `${n} dir${i}/new`);
        assert.match(String(refuse(n, a(path.join(JOB, `file${i}.png`)))), /folder/, `${n} file${i}`);
      });
      assert.match(String(refuse(n, a(path.join(JOB, 'dangling.png')))), /folder/, `${n} dangling`);
      assert.equal(refuse(n, a(path.join(JOB, 'alias', 'x.png'))), null);
    }
  });

  test('refused: reading from the job folder (uploads, heap snapshots), and everything when there is no job folder', () => {
    const f = put(path.join(JOB, 'in.png'), 'x');
    assert.match(String(refuse('upload_file', { uid: '1', filePaths: [f] })), /folder/);
    assert.match(String(refuse('upload_file', { uid: '1', filePath: f })), /folder/);
    assert.match(String(refuse('get_heapsnapshot_summary', { filePath: f })), /folder/);
    for (const [n, a] of SAVES) assert.match(String(refuse(n, a(path.join(JOB, 'x.png')), null)), /folder/);
  });
});

describe('GUARD-RELAX1 a · writing it', () => {
  const stage = (files: Record<string, string>) => {
    const d = fs.mkdtempSync(path.join(WS, 'job-'));
    for (const [n, t] of Object.entries(files)) put(path.join(d, n), t);
    return d;
  };
  const save = (dir: string, files: Record<string, string> = { 'new.png': 'shot' }, hooks?: object) => jf.saveInto(stage(files), dir, JOB, hooks) as string[];

  test('a new file, a new folder, and again over the worker\'s own earlier one', () => {
    const d = path.join(JOB, 'out', 'deep');
    assert.deepEqual(save(d), [path.join(d, 'new.png')]);
    assert.equal(fs.readFileSync(path.join(d, 'new.png'), 'utf8'), 'shot');
    save(d, { 'new.png': 'x' });
    assert.equal(fs.readFileSync(path.join(d, 'new.png'), 'utf8'), 'x', 'nothing of the longer one is left');
    assert.deepEqual(save(path.join(JOB, 'rep'), { 'report.html': 'h', 'report.json': '{}' }).map((f) => path.basename(f)).sort(), ['report.html', 'report.json']);
  });

  test('the write itself refuses too: outside, a link, a hard link to a file outside, a pipe', () => {
    for (const f of CLOSED) assert.throws(() => save(path.dirname(f)), /folder/, f);
    CLOSED.forEach((f, i) => {
      const d = path.join(JOB, `w${i}`);
      fs.mkdirSync(d);
      fs.symlinkSync(f, path.join(d, 'new.png'));
      assert.throws(() => save(d), /link/, `link to ${f}`);
      fs.rmSync(path.join(d, 'new.png'));
      fs.linkSync(f, path.join(d, 'new.png'));
      assert.throws(() => save(d), /link/, `hard link to ${f}`);
      fs.rmSync(path.join(d, 'new.png')); // the race below must not be refused for this
    });
    if (process.platform !== 'win32') {
      const d = path.join(JOB, 'pipe');
      fs.mkdirSync(d);
      spawnSync('mkfifo', [path.join(d, 'new.png')]);
      assert.throws(() => save(d), /not saved/); // and does not wait for a reader
    }
    untouched();
  });

  test('a folder swapped for a link between the check and the write gets nothing', () => {
    CLOSED.forEach((f, i) => {
      assert.equal(fs.statSync(f).nlink, 1);
      const d = path.join(JOB, `race${i}`);
      const name = path.basename(f);
      fs.mkdirSync(d);
      const swap = () => {
        fs.renameSync(d, `${d}-away`);
        fs.symlinkSync(path.dirname(f), d);
      };
      try {
        save(d, { [name]: 'stolen' }, { beforeOpen: swap });
      } catch (e) {
        assert.match((e as Error).message, /link|folder/);
      }
      fs.rmSync(d);
      fs.renameSync(`${d}-away`, d);
      try {
        save(d, { [name]: 'stolen' }, { beforeOpen: swap, byPath: true }); // as on macOS and Windows
      } catch (e) {
        assert.match((e as Error).message, /link|folder/);
      }
    });
    untouched();
  });
});

describe('GUARD-RELAX1 a · which folder the server names', () => {
  const SAVE = 'KRIYA_DEVTOOLS_SAVE_TO';
  const envFor = (folder: string) => (tools.mcpServersFor('t', ['web-devtools', 'web-browser'], { workerFolder: folder }) as Record<string, { env: Record<string, string> }>);
  test('a worker\'s own folder; never one that is, holds or lies in something closed', () => {
    tools.setOptIn('web-devtools', true);
    assert.equal(envFor(JOB)['web-devtools']!.env[SAVE], fs.realpathSync(JOB));
    assert.equal(envFor(JOB)['web-browser']!.env[SAVE], undefined, 'no other tool is told');
    const link = path.join(ROOT, 'link');
    fs.symlinkSync(path.join(AGENT, 'state'), link);
    for (const f of [HOME, AGENT, path.join(AGENT, 'workspaces'), path.join(AGENT, 'state'), path.join(AGENT, 'state', 'x'), path.join(AGENT, 'master'), path.join(AGENT, 'master', 'memory'), path.join(HOME, '.ssh'), '/', link, 'relative', path.join(ROOT, 'missing')]) assert.equal(envFor(f)['web-devtools']!.env[SAVE], undefined, f);
    assert.equal((tools.mcpServersFor('t', ['web-devtools']) as Record<string, { env: Record<string, string> }>)['web-devtools']!.env[SAVE], undefined, 'not a worker');
  });
  test('an untrusted worker gets nothing new', () => {
    assert.equal(jf.jobFolder({ [SAVE]: JOB }), JOB);
    assert.equal(jf.jobFolder({ [SAVE]: JOB, UPA_UNTRUSTED: '1' }), null);
    assert.equal(jf.jobFolder({ UPA_WORKER_FOLDER: JOB }), null);
    assert.equal(JSON.parse(fs.readFileSync(path.join(TOOL, 'manifest.json'), 'utf8')).untrustedSafe, false);
  });
});
