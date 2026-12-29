import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { before, beforeEach, test } from 'node:test';
import { tmpDir } from './harness.ts';

// The files of a Live review (server/livereviewcopy.ts): code and data apart, changes and undo, and the step into the real app.

const HOME = tmpDir('livereview-copy-');
const FIX = path.join(import.meta.dirname, 'fixtures', 'livereview', 'calendar');
let c: typeof import('../server/livereviewcopy.ts');
let n = 0;
let root = '';
let at = '';
let h: InstanceType<typeof c.History>;
let work = '';
const read = (d: string, f: string) => fs.readFileSync(path.join(d, f), 'utf8');
const write = (d: string, f: string, t: string) => (fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }), fs.writeFileSync(path.join(d, f), t));
/** Every file of a folder with its content. */
const all = (d: string) => Object.fromEntries((fs.readdirSync(d, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(d, f)).isFile()).sort().map((f) => [f, read(d, f)]));

before(async () => {
  process.env.UPA_HOME = HOME;
  c = await import('../server/livereviewcopy.ts');
});
beforeEach(async () => {
  c._test.step = null;
  root = path.join(HOME, 'tools', `cal${++n}`);
  at = path.join(HOME, 'live-review', `r${n}`);
  work = path.join(at, 'work');
  fs.cpSync(FIX, root, { recursive: true });
  write(root, 'state/events.json', '[{"id":1,"title":"Dentist","day":4}]');
  write(root, '.gitignore', 'cache/\n');
  write(root, 'cache/x.bin', 'kept');
  write(root, '.env', 'KEY=secret');
  h = new c.History(path.join(at, 'history.git'));
  await c.copyCode(h, { slug: `cal${n}`, root, kind: 'tool' }, work);
});
const change = async (f: string, from: string, to: string, msg = f) => {
  const t = read(work, f);
  assert.ok(t.includes(from), `${f} has ${from}`);
  write(work, f, t.replace(from, to));
  return (await h.commit(work, msg))!;
};

test('the worker gets the code, never the data or a key; the copy gets the data, not the key', async () => {
  assert.deepEqual(['app.js', 'index.html', 'start.mjs', 'style.css'].filter((f) => !fs.existsSync(path.join(work, f))), []);
  for (const f of ['state', 'cache', '.env', '.git']) assert.equal(fs.existsSync(path.join(work, f)), false, f);
  const home = path.join(at, 'run');
  const s = { slug: `cal${n}`, root, kind: 'tool' as const };
  fs.mkdirSync(path.join(HOME, 'tool-data', s.slug), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'tool-data', s.slug, 'note'), 'n');
  await c.copyData(h, s, home, path.join(at, 'tmp'));
  const to = path.join(home, 'tools', s.slug);
  assert.match(read(to, 'state/events.json'), /Dentist/);
  assert.equal(read(to, 'cache/x.bin'), 'kept');
  assert.equal(read(home, `tool-data/${s.slug}/note`), 'n');
  assert.equal(fs.existsSync(path.join(to, '.env')), false);
  await h.checkout(to, 'run', 'HEAD');
  write(to, 'state/events.json', 'changed in the copy');
  assert.match(read(root, 'state/events.json'), /Dentist/);
});

test('code goes over a running copy and leaves its data', async () => {
  const to = path.join(at, 'run', 'tools', 'x');
  await h.checkout(to, 'run', 'HEAD');
  write(to, 'state/a', 'mine');
  write(work, 'new.js', '1');
  fs.rmSync(path.join(work, 'style.css'));
  await h.commit(work, 'two');
  await h.checkout(to, 'run', 'HEAD');
  assert.equal(read(to, 'new.js'), '1');
  assert.equal(fs.existsSync(path.join(to, 'style.css')), false);
  assert.equal(read(to, 'state/a'), 'mine');
});

test('an app that leads out of its folder is not copied', () => {
  const s = { slug: `cal${n}`, root, kind: 'tool' as const };
  assert.equal(c.whyNoCopy(s), null);
  fs.symlinkSync('/etc', path.join(root, 'out'));
  assert.match(c.whyNoCopy(s)!, /outside it \(out\)/);
});

test('undo: an early change alone when it is clean, with the later ones that build on it when not', async () => {
  const a = await change('style.css', 'font-size: 22px', 'font-size: 30px', 'a');
  const b = await change('app.js', "let view = 'month'", "let view = 'list'", 'b');
  const d = await change('style.css', 'font-size: 30px', 'font-size: 40px', 'c');
  const line = [{ id: 'a', rev: a }, { id: 'b', rev: b }, { id: 'c', rev: d }];
  assert.deepEqual(await h.undoPlan(work, line, 'b'), ['b']);
  assert.deepEqual(await h.undoPlan(work, line, 'a'), ['a', 'c']);
  assert.match(read(work, 'style.css'), /font-size: 40px/, 'planning changes nothing');
  assert.equal(await h.revert(work, [d, a]), null);
  await h.commit(work, 'undo');
  assert.match(read(work, 'style.css'), /font-size: 22px/);
  assert.match(read(work, 'app.js'), /let view = 'list'/);
});

test('half done work is gone after clean', async () => {
  write(work, 'app.js', 'broken');
  write(work, 'left/over.js', 'x');
  await h.clean(work);
  assert.match(read(work, 'app.js'), /let view/);
  assert.equal(fs.existsSync(path.join(work, 'left')), false);
});

test('what an app may use can not be changed in a review; how it looks can', () => {
  const was = c.guarded(work);
  const m = JSON.parse(was['manifest.json']!);
  write(work, 'manifest.json', JSON.stringify({ ...m, name: 'Planner', secrets: ['OTHER'], csp: { connect: ['https://x.example'] }, mcp: { command: 'sh' }, app: { start: '../../x.mjs' } }));
  write(work, 'app.json', '{"publish":true}');
  assert.deepEqual(c.protect(work, was).sort(), ['app', 'app.json', 'csp', 'mcp', 'secrets']);
  const now = JSON.parse(read(work, 'manifest.json'));
  assert.deepEqual([now.name, now.secrets, now.csp, now.mcp, now.app.start], ['Planner', ['CALENDAR_KEY'], undefined, undefined, 'start.mjs']);
  assert.equal(fs.existsSync(path.join(work, 'app.json')), false);
});

test('the real app changed meanwhile: found by content, brought in when it fits', async () => {
  const base = await h.head(work);
  await change('style.css', 'font-size: 22px', 'font-size: 30px');
  assert.equal(await h.treeOf(root), await h.treeAt(work, base), 'unchanged so far');
  write(root, 'state/events.json', '[]');
  assert.equal(await h.treeOf(root), await h.treeAt(work, base), 'data is no change of the app');
  write(root, 'app.js', read(root, 'app.js').replace("let view = 'month'", "let view = 'list'"));
  const theirs = await h.commitTree(work, await h.treeOf(root), base);
  assert.deepEqual((await h.changed(work, base, theirs)).map((x) => x.file), ['app.js']);
  assert.equal(await h.bringIn(work, theirs), null);
  await h.commit(work, 'theirs');
  assert.match(read(work, 'app.js'), /'list'/);
  assert.match(read(work, 'style.css'), /30px/);
  write(root, 'style.css', read(root, 'style.css').replace('font-size: 22px', 'font-size: 10px'));
  const clash = await h.commitTree(work, await h.treeOf(root), base);
  assert.deepEqual(await h.bringIn(work, clash), ['style.css']);
  assert.match(read(work, 'style.css'), /30px/, 'as before');
});

test('put: cut off at any step, the old app is there again, whole; else the new one', async () => {
  const base = await h.head(work);
  write(work, 'app.js', '// new');
  write(work, 'deep/er.js', '1');
  fs.rmSync(path.join(work, 'style.css'));
  await h.commit(work, 'new');
  const files = await h.changed(work, base, 'HEAD');
  const old = all(root);
  const go = (k: string, check = async (): Promise<string | null> => null) => {
    const from = path.join(at, `d${k}`);
    write(from, 'events.json', '["new form"]');
    return c.put({ root, from: work, files, data: [{ at: path.join(root, 'state'), from }], backup: path.join(at, `b${k}`), journal: path.join(at, 'journal.json'), check });
  };
  const steps: string[] = [];
  // As a power cut: nothing of `put` runs any more, only what the next start does.
  for (let i = 0; ; i++) {
    let k = 0;
    const cut = Object.assign(new Error('cut'), { cut: true });
    const journal = path.join(at, 'journal.json');
    let kept: string | null = null;
    let during: Record<string, string> | null = null;
    c._test.step = (s) => {
      if (!steps.includes(s)) steps.push(s);
      if (k++ === i) {
        kept = fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8') : null;
        during = all(root);
        throw cut;
      }
    };
    const e = await go(String(i)).then(() => null, (x) => x);
    c._test.step = null;
    if (!e) break;
    assert.equal(e, cut);
    assert.ok(during);
    const back = c.mend(journal);
    if (steps[i] === 'done') { // all of it is there, and nothing is to be put back
      assert.equal(back, false);
      break;
    }
    assert.deepEqual(all(root), old, `after ${steps[i]}`);
    void kept;
  }
  assert.ok(steps.length >= 8, steps.join());
  const now = all(root);
  assert.equal(now['app.js'], '// new');
  assert.equal(now['deep/er.js'], '1');
  assert.equal(now['style.css'], undefined);
  assert.equal(now['state/events.json'], '["new form"]');
  assert.equal(now['cache/x.bin'], 'kept');
});

test('put: a real kill halfway, mended by the next start; a failed check puts the old one back', async () => {
  const base = await h.head(work);
  write(work, 'app.js', '// new');
  write(work, 'index.html', '<p>new</p>');
  await h.commit(work, 'new');
  const files = await h.changed(work, base, 'HEAD');
  const old = all(root);
  const journal = path.join(at, 'journal.json');
  for (const stop of ['journal', 'file app.js', 'file index.html', 'checked']) {
    const code = `const c = await import(${JSON.stringify(path.resolve(import.meta.dirname, '../server/livereviewcopy.ts'))});
      c._test.step = (s) => { if (s === ${JSON.stringify(stop)}) process.kill(process.pid, 'SIGKILL'); };
      await c.put({ root: ${JSON.stringify(root)}, from: ${JSON.stringify(work)}, files: ${JSON.stringify(files)}, backup: ${JSON.stringify(path.join(at, `k-${stop}`))}, journal: ${JSON.stringify(journal)}, check: async () => null });`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, UPA_HOME: HOME }, encoding: 'utf8' });
    assert.equal(r.signal, 'SIGKILL', r.stderr);
    if (stop.startsWith('file')) assert.notDeepEqual(all(root), old, 'it really was halfway');
    assert.equal(c.mend(journal), true);
    assert.deepEqual(all(root), old, stop);
    assert.equal(c.mend(journal), false);
  }
  await assert.rejects(c.put({ root, from: work, files, backup: path.join(at, 'z'), journal, check: async () => 'it does not start' }), /does not start/);
  assert.deepEqual(all(root), old);
});
