import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-AGY-MAC1 · On a Mac (field, 14 Dec), `agy login` in Terminal keeps the sign-in in the login Keychain; Kriya's
// engines run agy in the Seatbelt guard, which blocks /usr/bin/security and securityd ("operation not permitted"), so
// Kriya said "not signed in". Fixed by hand: `agy login` with the Keychain blocked, so agy's composite token storage
// falls back to its file store (~/.gemini/antigravity-cli/antigravity-oauth-token). Now:
//   · Settings → Sign-ins → Antigravity "Sign in with Google" on macOS runs the sign-in inside the same sandbox as the
//     sessions (the guarded probe launch): agy can't reach the Keychain and writes its file store, whatever env it
//     honours;
//   · a Keychain-only sign-in offers "Use the Antigravity sign-in on this Mac" (like Windows): Kriya reads agy's own
//     Keychain item (gemini / antigravity, macOS may ask to allow it), copies it into the file store and keeps it only
//     when the guarded agy then says signed in; the note ("signed in only in the macOS Keychain…") is shown in the box.
// Secrets never reach a log or the page. A fake agy models the Keychain as a file outside HOME that only an
// unsandboxed agy reaches (FAKE_GUARD marks the sandbox), and ignores AGY_CLI_FORCE_FILE_TOKEN_STORAGE like the field's.

const ROOT = tmpDir('upa-agy-mac1-');
const REAL_HOME = path.join(ROOT, 'real-home');
const KEYCHAIN = path.join(ROOT, 'keychain', 'gemini-antigravity');
const LOG = path.join(ROOT, 'agy-calls.jsonl');
const BIN = path.join(ROOT, 'bin', 'agy');
const SECURITY = path.join(ROOT, 'bin', 'security');
const SEC_LOG = path.join(ROOT, 'security-calls.jsonl');
const AUTH_DIR = path.join(REAL_HOME, '.gemini', 'antigravity-cli');
const TOKEN = path.join(AUTH_DIR, 'antigravity-oauth-token');
const SECRET = 'r-SECRET-REFRESH-TOKEN-do-not-log';
const OAUTH_URL = 'https://accounts.google.com/o/oauth2/auth?client_id=x.apps.googleusercontent.com&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=abc123';

fs.mkdirSync(path.dirname(BIN), { recursive: true });
fs.mkdirSync(path.dirname(KEYCHAIN), { recursive: true });
fs.writeFileSync(
  BIN,
  `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const argv = process.argv.slice(2);
const guarded = process.env.FAKE_GUARD === '1';
const file = path.join(process.env.HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
const keychain = ${JSON.stringify(KEYCHAIN)};
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ argv, home: process.env.HOME, guarded }) + '\\n');
const fileOk = () => { try { return !!JSON.parse(fs.readFileSync(file, 'utf8')).refresh_token; } catch { return false; } };
// agy 1.5.30's composite storage: the Keychain first when it can reach it (the sandbox blocks it), else its file.
const signedIn = () => (!guarded && fs.existsSync(keychain)) || fileOk();
if (argv[0] === '--help') { console.log('Available subcommands:\\n  login           Sign in to your account\\n  logout          Sign out\\n  models          List available models'); process.exit(0); }
if (argv[0] === '--version') { console.log('1.5.30'); process.exit(0); }
if (argv[0] === 'models') {
  if (!signedIn()) { console.error('Error: Please sign in to view available models.'); process.exit(1); }
  console.log('gemini-4-hydrogen-low\\tGemini 4 Hydrogen (Low)'); process.exit(0);
}
if (argv[0] === 'login' && argv[1] === '--no-browser') {
  console.log('Open this URL in a browser to sign in with Google:\\n\\n  ' + ${JSON.stringify(OAUTH_URL)} + '\\n\\nPaste the authorization code (or full callback URL) and press Enter:');
  process.stdin.once('data', (d) => {
    const tok = JSON.stringify({ access_token: 'a', refresh_token: 'r-' + String(d).trim() });
    if (!guarded) fs.writeFileSync(keychain, tok); // a Terminal-like run: the Keychain
    else { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, tok); } // Keychain blocked: the file store
    console.log('Signed in.'); process.exit(0);
  });
  setTimeout(() => process.exit(1), 60000);
  return;
}
if (argv[0] === '-p') { if (!signedIn()) process.exit(1); console.log('KRIYA-OK'); process.exit(0); }
process.exit(2);
`,
  { mode: 0o755 },
);
// /usr/bin/security, standing in: find-generic-password -s gemini -a antigravity [-w] on the "Keychain" file.
fs.writeFileSync(
  SECURITY,
  `#!${process.execPath}
const fs = require('node:fs');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(SEC_LOG)}, JSON.stringify(a) + '\\n');
if (a[0] !== 'find-generic-password' || a[a.indexOf('-s') + 1] !== 'gemini' || a[a.indexOf('-a') + 1] !== 'antigravity') process.exit(2);
if (process.env.FAKE_SEC_DENY === '1') { console.error('security: SecKeychainSearchCopyNext: User interaction is not allowed.'); process.exit(51); }
if (!fs.existsSync(${JSON.stringify(KEYCHAIN)})) { console.error('security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.'); process.exit(44); }
if (a.includes('-w')) process.stdout.write('go-keyring-base64:' + fs.readFileSync(${JSON.stringify(KEYCHAIN)}).toString('base64') + '\\n');
else console.log('keychain: "/Users/u/Library/Keychains/login.keychain-db"\\nclass: "genp"');
process.exit(0);
`,
  { mode: 0o755 },
);

process.env.UPA_HOME = path.join(ROOT, 'home');
process.env.UPA_AGY_BIN = BIN;
process.env.UPA_AGY_HOME = REAL_HOME;
process.env.UPA_TMUX_SOCKET = `upa-test-agy-mac1-${process.pid}`;
for (const k of ['AGY_ADC_AUTH', 'GOOGLE_APPLICATION_CREDENTIALS', 'AGY_LLM_GATEWAY_API_KEY', 'AGY_LLM_GATEWAY_URL', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'UPA_SECRETS_FILE']) delete process.env[k];

const agy = await import('../server/agy.ts');
const engines = await import('../server/enginelogin.ts');

const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const guardedProbe = (bin: string, args: string[]) => {
  const l = agy.agyProbe(bin, args);
  return { ...l, env: { ...l.env, FAKE_GUARD: '1' }, guarded: true };
};
const signInInTerminal = (tok = JSON.stringify({ access_token: 'kc-a', refresh_token: SECRET })) => fs.writeFileSync(KEYCHAIN, tok);
const logs: string[] = [];
const origLog = console.log;
console.log = (...a: unknown[]) => (logs.push(a.map(String).join(' ')), origLog(...a));
const reset = async () => {
  await engines.act('agy', 'cancel', {}).catch(() => {});
  for (const f of [KEYCHAIN, LOG, SEC_LOG]) fs.rmSync(f, { force: true });
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  delete process.env.FAKE_SEC_DENY;
  engines.setAgyProbeLaunch(null);
  engines.setOsStore(null);
  engines.setAgyStoreReader(null);
};
afterEach(reset);
after(() => {
  console.log = origLog;
  spawnSync('tmux', ['-L', `kriya-signin-${process.env.UPA_TMUX_SOCKET}`, 'kill-server'], { stdio: 'ignore' });
});

test('macOS: "Sign in with Google" runs agy login inside the engine sandbox, so the sign-in lands in agy’s file store and the sessions can use it', async () => {
  engines.setOsStore({ platform: 'darwin', bins: { security: SECURITY } });
  engines.setAgyProbeLaunch(guardedProbe);
  assert.equal(engines.agyLoginSandboxed('darwin'), true);
  assert.equal(engines.agyLoginSandboxed('linux'), false);
  const f = await engines.act('agy', 'start', {});
  assert.equal(f.status, 'waiting-code', f.screen);
  assert.equal(f.url, OAUTH_URL);
  const login = calls().find((c) => c.argv?.[0] === 'login');
  assert.ok(login?.guarded, `the sign-in ran in the sandbox: ${JSON.stringify(calls())}`);
  const done = await engines.act('agy', 'code', { code: '4/0AbCdEfGh' });
  assert.equal(done.signedIn, true, done.error ?? done.screen);
  assert.ok(fs.existsSync(TOKEN), 'the file store has it');
  assert.ok(!fs.existsSync(KEYCHAIN), 'never the Keychain');
});

test('Linux and Windows keep their sign-in as before (no sandboxed login: the file-store env is enough there)', async () => {
  engines.setOsStore({ platform: 'linux' });
  engines.setAgyProbeLaunch(guardedProbe);
  await engines.act('agy', 'start', {});
  const login = calls().find((c) => c.argv?.[0] === 'login');
  assert.ok(login && !login.guarded, JSON.stringify(calls()));
});

test('a Keychain-only sign-in (agy login in Terminal) is said in the box and offers "Use the Antigravity sign-in on this Mac"', async () => {
  signInInTerminal();
  engines.setOsStore({ platform: 'darwin', bins: { security: SECURITY } });
  engines.setAgyProbeLaunch(guardedProbe);
  const f = await engines.poll('agy');
  assert.equal(f.signedIn, false, 'the sandboxed agy decides');
  assert.equal(f.importable, true);
  assert.equal(f.importWhere, 'Mac');
  assert.match(f.note!, /macOS Keychain/);
  assert.match(f.note!, /on this Mac/);
  assert.ok(logs.some((l) => /signed in only in the macOS Keychain/.test(l)), 'the log line is there too');
  // Windows keeps its own wording.
  engines.setOsStore({ platform: 'win32' });
  engines.setAgyProbeLaunch(guardedProbe);
  const w = await engines.poll('agy');
  assert.equal(w.importWhere, 'PC');
});

test('"Use the Antigravity sign-in on this Mac" reads agy’s own Keychain item, copies it to the file store, keeps it only when the sandboxed agy accepts it; no secret in any log', async () => {
  signInInTerminal();
  engines.setOsStore({ platform: 'darwin', bins: { security: SECURITY } });
  engines.setAgyProbeLaunch(guardedProbe);
  logs.length = 0;
  const r = await engines.act('agy', 'import', {});
  assert.equal(r.signedIn, true, r.error);
  assert.equal(fs.readFileSync(TOKEN, 'utf8'), fs.readFileSync(KEYCHAIN, 'utf8'), 'the bytes agy stored, go-keyring prefix and newline removed');
  assert.equal(fs.statSync(TOKEN).mode & 0o777, 0o600);
  assert.ok(!fs.readdirSync(AUTH_DIR).some((n) => /kriya-import|before-import/.test(n)));
  const sec = fs.readFileSync(SEC_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(sec.every((a: string[]) => a[0] === 'find-generic-password' && a.includes('gemini') && a.includes('antigravity')), 'only agy’s own item');
  assert.ok(!logs.some((l) => l.includes(SECRET)), 'the secret is never logged');
  assert.ok(!JSON.stringify(r).includes(SECRET), 'nor answered to the page');
  assert.equal(r.checked?.ok, true, 'checked with a sandboxed test reply');
});

test('Mac import: a token the sandboxed agy rejects is put back as it was; "not allowed" and "none" are said plainly', async () => {
  signInInTerminal('not a token agy’s file store takes');
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  fs.writeFileSync(TOKEN, '{"project":"p-1"}');
  engines.setOsStore({ platform: 'darwin', bins: { security: SECURITY } });
  engines.setAgyProbeLaunch(guardedProbe);
  const bad = await engines.act('agy', 'import', {});
  assert.equal(bad.signedIn, false);
  assert.match(bad.error!, /macOS Keychain/);
  assert.equal(fs.readFileSync(TOKEN, 'utf8'), '{"project":"p-1"}', 'as it was');
  fs.rmSync(TOKEN);
  signInInTerminal();
  process.env.FAKE_SEC_DENY = '1';
  engines.setAgyProbeLaunch(guardedProbe);
  const denied = await engines.act('agy', 'import', {});
  assert.equal(denied.signedIn, false);
  assert.match(denied.error!, /Allow|allow/);
  assert.ok(!fs.existsSync(TOKEN));
  delete process.env.FAKE_SEC_DENY;
  fs.rmSync(KEYCHAIN);
  engines.setAgyProbeLaunch(guardedProbe);
  const none = await engines.act('agy', 'import', {}).catch((e) => ({ signedIn: false, error: (e as Error).message }));
  assert.equal(none.signedIn, false);
  assert.match(none.error!, /no Antigravity sign-in in the macOS Keychain|Sign in with Google/i);
});

test('the box: the Mac wording on the import button', () => {
  const ui = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'one', 'cards', 'engine.js'), 'utf8');
  assert.match(ui, /importWhere/);
  assert.match(ui, /Use the Antigravity sign-in on this \$\{/);
});
