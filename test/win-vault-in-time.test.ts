import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { tmpDir } from './harness.ts';

// The vault's key through server/runintime.ts, as on Windows (PowerShell, DPAPI): whatever PowerShell does, late, broken or
// gone, a saved secret is neither lost nor in the log. On a Windows PC the first test uses the real PowerShell; elsewhere a
// stand-in with the same scripts' input and output.

const HOME = tmpDir('kriya-vaulttime-');
for (const k of ['UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_VAULT_KEY_FILE', 'KRIYA_POWERSHELL_BIN']) delete process.env[k];
Object.assign(process.env, { KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_AGENT_NAME: 'Asha', KRIYA_RUNTIME: 'native', KRIYA_VAULT_KEYSTORE: 'dpapi' });
const one = await import('../server/one.ts');
one.init();
const v = await import('../server/onevault.ts');
const kc = await import('../server/keychain.ts');
const { answerOf, runInTime } = await import('../server/runintime.ts');

const WIN = process.platform === 'win32';
const dir = path.join(HOME, '.one');
const blob = path.join(dir, 'vault.key.dpapi');
const SECRET = 'S3cret-in-time';
const who = { session: 'master', browser_session: 'main' };
const reveal = () => v.reveal({ entry: 'Shop', field: 'Password', host: 'shop.example.test', ...who }).value;

/** PowerShell's part: hex → blob, blob → hex. `how`: what goes wrong after it has said its answer. */
const STAND_IN = `const s=require('fs').readFileSync(0,'utf8').trim();const un=process.argv[1].includes('Unprotect');
process.stdout.write(un?Buffer.from(s,'base64').reverse().toString('hex'):Buffer.from(s,'hex').reverse().toString('base64'));
if(process.argv[2]==='late')setTimeout(()=>{},9000);if(process.argv[2]==='fails')process.exit(1)`;
let clock = Date.now();
const standIn = (how: string) => (_f: string, args: string[], input?: string) => {
  const r = runInTime(process.execPath, ['-e', STAND_IN, args.at(-1)!, how], { timeout: how === 'late' ? 700 : 8000, input }, (clock += 11 * 60_000));
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, error: r.error };
};

const said: string[] = [];
const real = { log: console.log, error: console.error, warn: console.warn };
for (const k of ['log', 'error', 'warn'] as const) console[k] = (...a: unknown[]) => void said.push(a.map(String).join(' '));
after(() => void (Object.assign(console, real), kc.setKeychainRunner(null)));
beforeEach(() => void v._resetKey());

let key = '';
test('saved, then read by a Kriya that started again: the real PowerShell on Windows', () => {
  if (!WIN) kc.setKeychainRunner(standIn(''));
  v.create({ name: 'Shop', domains: 'shop.example.test', fields: [{ label: 'Password', value: SECRET }] });
  assert.ok(fs.existsSync(blob), 'the key is with Windows');
  assert.ok(!fs.existsSync(path.join(dir, 'vault.key')), 'and in no file');
  v._resetKey();
  assert.equal(reveal(), SECRET);
  key = kc.dpapiStore(blob).get()!.toString('hex');
  assert.equal(key.length, 64);
});

for (const how of ['late', 'fails'])
  test(`PowerShell ${how === 'late' ? 'says the key and does not end in time' : 'says the key and fails'}: nothing is lost, and the person is told to try again`, () => {
    const before = [fs.readFileSync(blob, 'utf8'), fs.readFileSync(path.join(dir, 'vault.json'), 'utf8')];
    if (WIN) kc.setKeychainRunner((_f, _a, _i) => ({ status: how === 'late' ? null : 1, stdout: key, stderr: '', error: how === 'late' ? new Error('powershell.exe did not answer in time') : undefined }));
    else kc.setKeychainRunner(standIn(how));
    assert.throws(reveal, (e: Error) => /can’t be read right now/.test(e.message) && /Nothing is lost/.test(e.message) && !/backup/.test(e.message) && !e.message.includes(key.slice(0, 8)));
    assert.deepEqual([fs.readFileSync(blob, 'utf8'), fs.readFileSync(path.join(dir, 'vault.json'), 'utf8')], before);
    assert.ok(!fs.existsSync(path.join(dir, 'vault.key')), 'no new key over saved values');
    kc.setKeychainRunner(WIN ? null : standIn(''));
    assert.equal(reveal(), SECRET, 'the next try opens it');
  });

test('an answer that arrives damaged: an error that quotes nothing of it', () => {
  for (const s of [`x{"o":"${key}"}`, `{"o":${key}`, `{"o":"${key}`, 'null', '[]']) {
    const r = answerOf(s);
    assert.ok(r.error, s.slice(0, 5));
    assert.equal(r.stdout, '');
    for (let i = 0; i + 4 <= key.length; i++) assert.ok(!String(r.error).includes(key.slice(i, i + 4)), String(r.error));
  }
});

test('the log has neither the key nor the secret', () => {
  const all = said.join('\n') + fs.readFileSync(path.join(dir, 'vault-audit.jsonl'), 'utf8');
  assert.match(all, /vault key/);
  for (const s of [key, key.slice(0, 12), Buffer.from(key, 'hex').toString('base64'), SECRET]) assert.ok(!all.includes(s));
});
