import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// Kriya One's own vault (server/onevault.ts), in-process: the cipher (AES-256-GCM, the entry and field bound in), the
// key file, the site check, authenticator codes, one-time code rules, and localwork.ts answering the agent side's
// launchpad calls here (vault.ts / vaultweb.ts / otp.ts keep calling launchpad('POST', '/vault/reveal', …)).

const HOME = tmpDir('kriya-onevault-');
for (const k of ['UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_VAULT_KEY_FILE']) delete process.env[k];
Object.assign(process.env, { KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_AGENT_NAME: 'Asha' });
const one = await import('../server/one.ts');
one.init();
const v = await import('../server/onevault.ts');
const company = await import('../server/localwork.ts');
const { totpNow, parseTotp, base32Encode } = await import('../server/totp.ts');

const SECRET = `S3cret-${Math.random().toString(36).slice(2, 10)}`;
const KEY32 = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const dir = path.join(HOME, '.one');
const everything = () => fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile()).map((f) => fs.readFileSync(path.join(dir, f), 'latin1')).join('\n');
const who = { session: 'master', browser_session: 'main' };

test('TOTP codes match RFC 6238 (server/totp.ts)', () => {
  // RFC 6238 test vector (SHA1, 8 digits, T = 59 s): 94287082.
  assert.equal(totpNow({ secret: base32Encode(Buffer.from('12345678901234567890')), digits: 8, period: 30, algorithm: 'SHA1' }, 59_000).code, '94287082');
});

test('a round trip: sealed on disk, opened for the page; the key is 32 bytes, 0600, the server\'s own', () => {
  const e = v.create({ name: 'Income Tax', domains: 'incometax.example.test, *.tax.example.test', fields: [{ label: 'PAN', value: 'ABCDE1234F' }, { label: 'Password', value: SECRET }] });
  assert.deepEqual(e.fields, [{ label: 'PAN', set: true }, { label: 'Password', set: true }]);
  assert.ok(!everything().includes(SECRET) && !everything().includes('ABCDE1234F'), 'no value in the clear in any file');
  const key = fs.statSync(path.join(dir, 'vault.key'));
  assert.equal(key.size, 32);
  assert.equal(key.mode & 0o777, 0o600);
  assert.equal(key.uid, process.getuid!());
  const r = v.reveal({ entry: 'income tax', field: 'password', host: 'incometax.example.test', ...who });
  assert.equal(r.value, SECRET);
  assert.equal(v.reveal({ entry: e.id, field: 'PAN', host: 'www.tax.example.test', ...who }).value, 'ABCDE1234F', 'a subdomain of a *. site');
  // The page sees "set", the agent's list only names and labels.
  assert.ok(!JSON.stringify([v.list(), v.agentList()]).includes(SECRET));
  assert.deepEqual(v.agentList().entries[0]!.fields, ['PAN', 'Password']);
});

test('a value bound to its entry and field: moved elsewhere in the file, it does not open', () => {
  const file = path.join(dir, 'vault.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [pan, pw] = raw.entries[0].fields;
  const swapped = { ...raw, entries: [{ ...raw.entries[0], fields: [{ ...pw, label: 'PAN' }, { ...pan, label: 'Password' }] }] };
  one.writeOwn('vault.json', swapped);
  assert.throws(() => v.reveal({ entry: 'Income Tax', field: 'Password', host: 'incometax.example.test', ...who }), /can't be opened/);
  one.writeOwn('vault.json', raw);
  assert.equal(v.reveal({ entry: 'Income Tax', field: 'Password', host: 'incometax.example.test', ...who }).value, SECRET);
});

test('the site, the entry and the field are checked; check_only releases nothing; refusals are audited, never a value', () => {
  assert.throws(() => v.reveal({ entry: 'Income Tax', field: 'Password', host: 'evil.example.test', ...who }), (e: any) => e.status === 403 && /not one of/.test(e.message));
  assert.throws(() => v.reveal({ entry: 'Income Tax', field: 'Password', host: 'incometax.example.test.evil.test', ...who }), (e: any) => e.status === 403);
  assert.throws(() => v.reveal({ entry: 'Nope', field: 'Password', host: 'incometax.example.test', ...who }), (e: any) => e.status === 404 && /Kriya One settings → Vault/.test(e.message));
  assert.throws(() => v.reveal({ entry: 'Income Tax', field: 'PIN', host: 'incometax.example.test', ...who }), (e: any) => e.status === 404 && /it has PAN, Password/.test(e.message));
  assert.deepEqual(v.reveal({ entry: 'Income Tax', field: 'Password', host: 'incometax.example.test', check_only: true, ...who }), { ok: true, entry: 'Income Tax', field: 'Password' });
  const log = v.auditLog();
  assert.deepEqual(log.slice(0, 4).map((r) => r.result).reverse(), ['refused: wrong site', 'refused: wrong site', 'refused: unknown entry', 'refused: unknown field']);
  assert.equal(log[0]!.agentName, 'Asha');
  assert.ok(!JSON.stringify(log).includes(SECRET));
});

test('localwork.ts answers the agent side in-process in Kriya One: the vault verbs are on, next to the local task board (onework.ts)', async () => {
  assert.equal(company.vaultEnabled(), true);
  const got = await company.workApi('POST', '/vault/reveal', { entry: 'Income Tax', field: 'PAN', host: 'incometax.example.test', ...who });
  assert.equal(got.value, 'ABCDE1234F');
  assert.deepEqual((await company.workApi('GET', '/vault')).entries.map((e: any) => e.name), ['Income Tax']);
  await assert.rejects(company.workApi('POST', '/vault/reveal', { entry: 'Income Tax', field: 'PAN', host: 'x.test' }), (e: any) => e instanceof company.WorkError && e.status === 403);
  // ws/one-board: the board is Kriya One's own too, answered by onework.ts (not the vault).
  assert.ok(await company.workApi('GET', '/board'));
  const verbs = await import('../server/verbs.ts');
  for (const n of ['vault_list', 'vault_fill', 'vault_check', 'vault_http_auth', 'vault_unlock_pdf', 'otp_fill', 'browser_handoff']) assert.notEqual((verbs.VERBS as any)[n].enabled?.() ?? true, false, n);
  assert.equal((verbs.VERBS as any).task_list.enabled(), true);
  // The master is told about the vault, with Kriya One's settings as where it lives.
  const s = company.workSection();
  assert.match(s, /^## Your task board and vocabulary/);
  assert.match(s, /\n## Vault and one-time codes/);
  assert.match(s, /in Kriya One's\s+vault/);
  assert.match(s, /reference\/vault\.md/);
  assert.match(company.vaultReference(), /browser_check_secret\(\{entry, field, target\}\)/);
  assert.match(s, /SMS is not in Kriya One yet/);
  assert.doesNotMatch(s, /task_pass|task_note|launchpad/);
});

test('authenticator fields: the secret never leaves, only its code, and only while the user has codes on', () => {
  assert.throws(() => v.create({ name: 'Bank', domains: 'bank.example.test', fields: [{ label: '2FA', type: 'totp', value: 'not base32!' }] }), /base32/);
  v.create({ name: 'Bank', domains: 'bank.example.test', fields: [{ label: 'Password', value: SECRET }, { label: '2FA', type: 'totp', value: `otpauth://totp/Bank:asha?secret=${KEY32}&issuer=Bank` }] });
  assert.deepEqual(v.agentList().entries.find((e) => e.name === 'Bank')!.totp, ['2FA']);
  assert.ok(!everything().includes(KEY32));
  const at = { entry: 'Bank', field: '2FA', host: 'bank.example.test', ...who };
  assert.throws(() => v.reveal(at), (e: any) => e.status === 403 && /authenticator codes are off/.test(e.message));
  v.saveOtp({ totp: { on: true } });
  const r = v.reveal(at);
  assert.equal(r.type, 'totp');
  assert.equal(r.value, totpNow(parseTotp(KEY32)).code);
  assert.match(r.value, /^\d{6}$/);
  assert.ok(r.valid_for >= 1 && r.valid_for <= 30);
  assert.throws(() => v.reveal({ ...at, purpose: 'check' }), /only be typed as a code/);
  assert.equal(v.auditLog()[0]!.result, 'refused: an authenticator secret is not compared');
});

test('one-time codes from email: off until the user names a sender for the site; SMS is not in Kriya One', () => {
  assert.throws(() => v.otpAllow({ source: 'email', host: 'bank.example.test' }), (e: any) => e.status === 403 && /email is off/.test(e.message));
  v.saveOtp({ email: { on: true, rules: [{ site: 'bank.example.test', sender: 'otp@bank.example.test', kind: 'code' }] }, totp: { on: true } });
  assert.deepEqual(v.otpAllow({ source: 'email', host: 'www.bank.example.test' }), { ok: true, site: 'bank.example.test', sender: 'otp@bank.example.test', kind: 'code' });
  assert.throws(() => v.otpAllow({ source: 'email', host: 'other.example.test' }), /hasn't allowed email codes/);
  assert.throws(() => v.otpSms({ host: 'bank.example.test' }), (e: any) => e.status === 403 && /not in Kriya One/.test(e.message));
  assert.throws(() => v.saveOtp({ sms: { on: true } }), /phone app/);
  assert.equal(v.otpSettings().email.on, true, 'a refused save changes nothing');
});

test('the key: a damaged or missing one is never replaced while values are sealed with it', () => {
  const f = path.join(dir, 'vault.key');
  const good = fs.readFileSync(f);
  v._resetKey();
  fs.writeFileSync(f, good.subarray(0, 16));
  assert.throws(() => v.reveal({ entry: 'Bank', field: 'Password', host: 'bank.example.test' }), /damaged/);
  v._resetKey();
  fs.rmSync(f);
  assert.throws(() => v.reveal({ entry: 'Bank', field: 'Password', host: 'bank.example.test' }), /missing/);
  assert.ok(!fs.existsSync(f), 'no new key made');
  fs.writeFileSync(f, good, { mode: 0o600 });
  v._resetKey();
  assert.equal(v.reveal({ entry: 'Bank', field: 'Password', host: 'bank.example.test' }).value, SECRET);
});

test('secure dictation saves a value for one site; edits keep values; delete removes', () => {
  const s = v.saveDictated({ host: 'shop.example.test', value: 'dictated-pw', session: 'panel' });
  assert.deepEqual(s, { ok: true, entry: 'shop.example.test', field: 'Password' });
  assert.equal(v.reveal({ entry: 'shop.example.test', field: 'Password', host: 'shop.example.test' }).value, 'dictated-pw');
  const id = v.list().find((e) => e.name === 'Bank')!.id;
  v.update(id, { name: 'My bank', fields: [{ label: 'Password' }, { label: 'Code', was: '2FA', type: 'totp' }] });
  assert.equal(v.reveal({ entry: 'My bank', field: 'Password', host: 'bank.example.test' }).value, SECRET);
  assert.equal(v.reveal({ entry: 'My bank', field: 'Code', host: 'bank.example.test' }).type, 'totp');
  v.remove(id);
  assert.throws(() => v.reveal({ entry: 'My bank', field: 'Password', host: 'bank.example.test' }), /no vault entry/);
  assert.ok(!fs.readFileSync(path.join(dir, 'vault-audit.jsonl'), 'utf8').includes('dictated-pw'));
});

