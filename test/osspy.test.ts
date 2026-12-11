import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { tmpDir } from './harness.ts';

// NAT-QA2 OS-Spy (server/osspy.ts, desktop/lib.mjs): opt-in QA record of OS-boundary calls. Off unless
// KRIYA_QA_OS_SPY is an absolute .jsonl path; OAuth query values never logged; a refused URL never recorded.

const DIR = tmpDir('kriya-osspy-');
process.env.UPA_HOME = path.join(DIR, 'agent');
const spy = await import('../server/osspy.ts');
const desk = await import(pathToFileURL(path.join(import.meta.dirname, '..', 'desktop', 'lib.mjs')).href);
const lines = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

for (const [name, impl] of [
  ['server', { file: spy.spyFile, redact: spy.redactUrl, rec: (k: string, d: Record<string, unknown>, env: NodeJS.ProcessEnv) => spy.osSpy(k as 'openExternal', d, 'server', env), dry: spy.osSpyDry }],
  ['desktop', { file: desk.osSpyFile, redact: desk.osSpyRedact, rec: (k: string, d: Record<string, unknown>, env: NodeJS.ProcessEnv) => desk.osSpy(k, d, env), dry: desk.osSpyDry }],
] as const) {
  test(`${name}: unset / relative / non-.jsonl → no-op; set → one line`, () => {
    const f = path.join(DIR, `${name}.jsonl`);
    for (const v of [undefined, '', 'rel/spy.jsonl', path.join(DIR, `${name}.txt`)]) {
      const env = v === undefined ? {} : { KRIYA_QA_OS_SPY: v };
      assert.equal(impl.file(env), '');
      impl.rec('openExternal', { url: 'x' }, env);
    }
    assert.deepEqual(lines(f), []);
    assert.equal(fs.existsSync(path.join(DIR, `${name}.txt`)), false);
    impl.rec('pickFolder', { via: 't' }, { KRIYA_QA_OS_SPY: f });
    const got = lines(f);
    assert.equal(got.length, 1);
    assert.equal(got[0].kind, 'pickFolder');
    assert.equal(got[0].source, name);
    assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  });

  test(`${name}: redact keeps parameter names only; dry needs both vars`, () => {
    assert.equal(impl.redact('https://claude.ai/oauth/authorize?code=true&state=s3cr3t', {}), 'https://claude.ai/oauth/authorize?code&state');
    assert.equal(impl.redact('not a url', {}), '(unparsable)');
    assert.equal(impl.redact('https://a.test/x?code=1', { KRIYA_QA_OS_SPY_FULL_URL: '1' }), 'https://a.test/x?code=1');
    assert.equal(impl.dry({ KRIYA_QA_OS_SPY_DRY: '1' }), false);
    assert.equal(impl.dry({ KRIYA_QA_OS_SPY: path.join(DIR, 'd.jsonl') }), false);
    assert.equal(impl.dry({ KRIYA_QA_OS_SPY: path.join(DIR, 'd.jsonl'), KRIYA_QA_OS_SPY_DRY: '1' }), true);
  });
}

test('openExternalAuthUrl: a refused URL is never recorded; an allowed one is, without query values', async () => {
  const f = path.join(DIR, 'one.jsonl');
  process.env.KRIYA_QA_OS_SPY = f;
  try {
    const one = await import('../server/one.ts');
    await assert.rejects(one.openExternalAuthUrl('https://evil.example/x', { activeUrls: [], launcher: async () => {} }));
    assert.deepEqual(lines(f), []);
    const ok = 'https://claude.ai/oauth/authorize?code=true&state=s3cr3t';
    await one.openExternalAuthUrl(ok, { activeUrls: [ok], platform: 'linux', launcher: async () => {} });
    const got = lines(f);
    assert.equal(got.length, 1);
    assert.equal(got[0].kind, 'openExternal');
    assert.equal(got[0].url, 'https://claude.ai/oauth/authorize?code&state');
    assert.doesNotMatch(JSON.stringify(got), /s3cr3t/);

    // the dry folder picker never replaces an injected runner
    process.env.KRIYA_QA_OS_SPY_DRY = '1';
    const r = await one.pickNativeFolder({ platform: 'linux', runner: async () => ({ ok: true, stdout: '/picked/by/runner\n', stderr: '', code: 0 }) });
    assert.deepEqual(r, { ok: true, path: '/picked/by/runner' });
  } finally {
    delete process.env.KRIYA_QA_OS_SPY;
    delete process.env.KRIYA_QA_OS_SPY_DRY;
  }
});

test('desktop/main.mjs: every shell.openExternal( is preceded by its osSpy record', () => {
  const src = fs.readFileSync(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
  const calls = [...src.matchAll(/shell\.openExternal\(/g)];
  assert.ok(calls.length >= 1);
  for (const m of calls) assert.match(src.slice(Math.max(0, m.index - 400), m.index), /osSpy\('openExternal'/);
});
