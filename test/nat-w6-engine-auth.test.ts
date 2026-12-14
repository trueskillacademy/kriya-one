import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Wave 6, Workstream B: truthful engine sign-in on real machines. The stores here are modelled on what the real
// machines showed (nat-sim-vs-real-gaps REPORT §4 C1–C7):
//   - the OS credential store is ONE per OS user, outside every HOME (store.json), holding agy's go-keyring item
//     (Windows Credential Manager "gemini:antigravity", LegacyGeneric; macOS Keychain service gemini / account
//     antigravity) next to another app's item that must never be touched;
//   - a fake `cmdkey` (Windows) and `security` (macOS) over that store, platform-injected (enginelogin setOsStore);
//   - agy 1.5.26 for Windows: no `login`/`logout` subcommand, no token file for a terminal sign-in, the file store only
//     with AGY_CLI_FORCE_FILE_TOKEN_STORAGE (C4: 1.5.29 for Windows reads it in NewCompositeTokenStorage);
//   - Codex 0.154+: `cli_auth_credentials_store` file | keyring | auto, `codex login status`.
// Probe-vs-session parity for agy, Codex and Claude: "signed in" in Settings means a session can use it.
// Real captures behind the fixtures' text: agy 1.5.26 on oldwindows rejects `agy login` with "unexpected argument
// 'login'" and lists its store as LegacyGeneric:target=gemini:antigravity (shared/host-jobs/nat-sim-vs-real-gaps §2
// Example 5); the founder's Mac runs agy 1.5.28 while Settings showed the pin 1.5.16 (mac-engine-switch-test REPORT,
// "Harness versions"); `codex login status` → "Logged in using ChatGPT" exit 0 (mac-engine-switch-test
// codex-diagnosis.md §2) and, on a Linux test machine's real codex-cli 0.154.0 with an empty CODEX_HOME, a "WARNING: proceeding…"
// line then "Not logged in", exit 1.

const ROOT = tmpDir('upa-nat-w6-auth-');
const REAL_HOME = path.join(ROOT, 'real-home');
const STORE = path.join(ROOT, 'os-store', 'store.json'); // the OS user's credential store
const CONTROL = path.join(ROOT, 'control.json');
const LOG = path.join(ROOT, 'calls.jsonl');
const BIN = path.join(ROOT, 'bin');
const AGY = path.join(BIN, 'agy');
const CODEX = path.join(BIN, 'codex');
const CMDKEY = path.join(BIN, 'cmdkey');
const SECURITY = path.join(BIN, 'security');
const TOKEN = path.join(REAL_HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
const CODEX_HOME = path.join(ROOT, 'codex-home');
const OTHER = 'git:https://github.com'; // another app's item: never touched

fs.mkdirSync(BIN, { recursive: true });
fs.mkdirSync(path.dirname(STORE), { recursive: true });
fs.mkdirSync(CODEX_HOME, { recursive: true });
const pre = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const argv = process.argv.slice(2);
const ctl = fs.existsSync(${JSON.stringify(CONTROL)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(CONTROL)}, 'utf8')) : {};
const STORE = ${JSON.stringify(STORE)};
const store = () => (fs.existsSync(STORE) ? JSON.parse(fs.readFileSync(STORE, 'utf8')) : {});
const save = (s) => fs.writeFileSync(STORE, JSON.stringify(s));
const log = (o) => fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify(o) + '\\n');
`;
fs.writeFileSync(
  AGY,
  `${pre}
const force = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === 'true' && ctl.honourForce !== false;
const file = path.join(process.env.HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
log({ bin: 'agy', argv, home: process.env.HOME, userprofile: process.env.USERPROFILE ?? null, force });
const keyring = () => !!store()['gemini:antigravity'];
const signedIn = () => (!force && keyring()) || fs.existsSync(file);
if (argv[0] === '--version') { console.log(ctl.version || '1.5.26'); process.exit(0); }
if (argv[0] === '--help') {
  console.log('Usage of agy:\\n\\nAvailable subcommands:\\n  help            Show help for subcommands\\n' + (ctl.noLogout ? '' : '  logout          Sign out and clear saved credentials\\n') + '  models          List available models');
  process.exit(0);
}
if (argv[0] === 'models') {
  if (!signedIn()) { console.error('Error: Please sign in to view available models. Launch the CLI without arguments to sign in.'); process.exit(1); }
  console.log('gemini-4-neon-high\\tGemini 4 Neon (High)'); process.exit(0);
}
if (argv[0] === 'logout' && !ctl.noLogout) {
  if (force) fs.rmSync(file, { force: true }); else { const s = store(); delete s['gemini:antigravity']; save(s); }
  console.log('Signed out.'); process.exit(0);
}
console.error("error: unexpected argument '" + argv[0] + "' found"); process.exit(2);
`,
  { mode: 0o755 },
);
// Windows cmdkey over the store: /list:<target> and /delete:<target> (generic credentials show as LegacyGeneric).
fs.writeFileSync(
  CMDKEY,
  `${pre}
log({ bin: 'cmdkey', argv });
const a = argv[0] || '';
const t = a.replace(/^\\/(list|delete):/i, '');
const key = t.replace(/^LegacyGeneric:target=/i, '');
if (/^\\/list:/i.test(a)) {
  if (store()[key]) console.log('\\nCurrently stored credentials for ' + t + ':\\n\\n    Target: LegacyGeneric:target=' + key + '\\n    Type: Generic \\n    User: antigravity\\n    Local machine persistence\\n');
  else console.log('\\nCurrently stored credentials for ' + t + ':\\n\\n* NONE *');
  process.exit(0);
}
if (/^\\/delete:/i.test(a)) {
  const s = store();
  // ctl.legacyOnly: this Windows only takes the LegacyGeneric:target= spelling for a generic credential.
  if (!s[key] || (ctl.legacyOnly && !/^LegacyGeneric:/i.test(t))) { console.log('\\nCMDKEY: Element not found.'); process.exit(1); }
  delete s[key]; save(s); console.log('\\nCMDKEY: Credential deleted successfully.'); process.exit(0);
}
process.exit(1);
`,
  { mode: 0o755 },
);
// macOS security: find-/delete-generic-password -s <service> -a <account>; exit 44 when there is no such item.
fs.writeFileSync(
  SECURITY,
  `${pre}
log({ bin: 'security', argv });
const at = (f) => argv[argv.indexOf(f) + 1];
const key = at('-s') + ':' + at('-a');
if (argv.includes('-w')) { console.error('never asked for a secret'); process.exit(3); }
const s = store();
if (!s[key]) { console.error('security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.'); process.exit(44); }
if (argv[0] === 'find-generic-password') { console.log('keychain: "login.keychain-db"\\nclass: "genp"\\n    "svce"<blob>="' + at('-s') + '"'); process.exit(0); }
if (argv[0] === 'delete-generic-password') { delete s[key]; save(s); console.log('password has been deleted.'); process.exit(0); }
process.exit(1);
`,
  { mode: 0o755 },
);
// Codex 0.154+: the store from -c cli_auth_credentials_store=… else $CODEX_HOME/config.toml, else file. keyring:
// the OS store's "codex" item; file: $CODEX_HOME/auth.json (a "bad" one is not a sign-in Codex can use).
fs.writeFileSync(
  CODEX,
  `${pre}
const home = process.env.CODEX_HOME;
const over = argv.map((x, i) => (argv[i - 1] === '-c' ? x : null)).filter(Boolean).find((x) => x.startsWith('cli_auth_credentials_store='));
const conf = fs.existsSync(path.join(home, 'config.toml')) ? fs.readFileSync(path.join(home, 'config.toml'), 'utf8') : '';
const mode = (over ?? (/^cli_auth_credentials_store\\s*=.*$/m.exec(conf) ?? [''])[0]).replace(/^.*=\\s*/, '').replace(/"/g, '') || 'file';
log({ bin: 'codex', argv, home, mode });
const auth = path.join(home, 'auth.json');
const fileIn = () => fs.existsSync(auth) && fs.readFileSync(auth, 'utf8').includes('chatgpt');
const keyIn = () => !!store()['codex:' + home];
const signedIn = () => (mode === 'file' ? fileIn() : mode === 'keyring' ? keyIn() : keyIn() || fileIn());
const sub = argv.filter((x, i) => x !== '-c' && argv[i - 1] !== '-c');
if (sub[0] === 'login' && sub[1] === 'status') {
  if (signedIn()) { console.log('Logged in using ChatGPT'); process.exit(0); }
  console.log('Not logged in'); process.exit(1);
}
if (sub[0] === 'logout') {
  if (mode !== 'keyring') fs.rmSync(auth, { force: true });
  if (mode !== 'file') { const s = store(); delete s['codex:' + home]; save(s); }
  console.log('Successfully logged out'); process.exit(0);
}
if (sub[0] === 'login' && sub[1] === '--with-api-key') { fs.writeFileSync(auth, '{"chatgpt":false,"key":"api"}'); console.log('Successfully logged in'); process.exit(0); }
console.error('fake codex: unsupported ' + argv.join(' ')); process.exit(2);
`,
  { mode: 0o755 },
);

process.env.UPA_HOME = path.join(ROOT, 'home');
process.env.UPA_AGY_BIN = AGY;
process.env.UPA_AGY_HOME = REAL_HOME;
process.env.UPA_CODEX_BIN = CODEX;
process.env.UPA_CODEX_AUTH_DIR = CODEX_HOME;
process.env.UPA_TMUX_SOCKET = `upa-test-nat-w6-auth-${process.pid}`;
for (const k of ['AGY_ADC_AUTH', 'GOOGLE_APPLICATION_CREDENTIALS', 'AGY_LLM_GATEWAY_API_KEY', 'AGY_LLM_GATEWAY_URL', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'UPA_SECRETS_FILE', 'CLAUDE_CONFIG_DIR']) delete process.env[k];

const proto = await import('../server/agyproto.ts');
const agy = await import('../server/agy.ts');
const engines = await import('../server/enginelogin.ts');
const guard = await import('../server/engineguard.ts');
const { configToml } = await import('../server/codexproto.ts');
const install = await import('../server/engineinstall.ts');
const { paths } = await import('../server/config.ts');

const control = (c: Record<string, unknown>) => fs.writeFileSync(CONTROL, JSON.stringify(c));
const calls = (bin?: string) => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((c) => !bin || c.bin === bin);
const store = () => (fs.existsSync(STORE) ? JSON.parse(fs.readFileSync(STORE, 'utf8')) : {});
const putStore = (s: Record<string, boolean>) => fs.writeFileSync(STORE, JSON.stringify(s));
const signInWithKriya = () => (fs.mkdirSync(path.dirname(TOKEN), { recursive: true }), fs.writeFileSync(TOKEN, '{"fake":"token"}', { mode: 0o600 }));
const signInInTerminal = () => putStore({ ...store(), 'gemini:antigravity': true }); // agy outside Kriya: the OS store
const asOs = (platform: NodeJS.Platform) => engines.setOsStore({ platform, bins: { cmdkey: CMDKEY, security: SECURITY, secretTool: path.join(BIN, 'secret-tool') } });
const codexAuth = path.join(CODEX_HOME, 'auth.json');
const reset = () => {
  for (const f of [TOKEN, STORE, CONTROL, LOG, codexAuth, path.join(CODEX_HOME, 'config.toml')]) fs.rmSync(f, { force: true });
  putStore({ [OTHER]: true });
  engines.setAgyProbeLaunch(null);
  engines.setCodexProbeLaunch(null);
  engines.setOsStore(null);
};
reset();
afterEach(reset);

// ---------------------------------------------------------------- NAT-AGY5 (C1): the Windows Credential Manager sign-in

test('NAT-AGY5 repro (C1): agy 1.5.26 for Windows, no `agy logout`: Sign out leaves the Credential Manager entry and now says so, offering Force', async () => {
  asOs('win32');
  control({ noLogout: true, version: '1.5.26' });
  signInWithKriya();
  signInInTerminal();
  const f = await engines.act('agy', 'logout', {});
  assert.equal(f.signedIn, false, 'Kriya’s own sign-in (agy’s file) is gone');
  assert.ok(!fs.existsSync(TOKEN));
  // Before: no error, no forceable, "signed out", while a terminal's agy stayed signed in. Now it is said, and Force offered.
  assert.equal(f.forceable, true, 'Force sign out is offered for the entry left in Credential Manager');
  assert.equal(f.forceStore, 'Windows Credential Manager');
  assert.match(f.note!, /still signed in: its sign-in is in Windows Credential Manager[\s\S]*only Antigravity’s own entry, gemini:antigravity/);
  assert.equal(store()['gemini:antigravity'], true, 'a plain Sign out never touches the OS store: Force does, after the confirm');
  assert.ok(!calls('cmdkey').some((c) => /^\/delete:/i.test(c.argv[0])));
});

test('NAT-AGY5: Force sign out removes agy’s own Credential Manager entry (cmdkey /delete:gemini:antigravity) and nothing else', async () => {
  asOs('win32');
  control({ noLogout: true });
  signInInTerminal();
  const g = await engines.act('agy', 'force-logout', {});
  assert.equal(g.signedIn, false);
  assert.equal(g.error, undefined);
  assert.equal(g.forceable, undefined);
  assert.deepEqual(store(), { [OTHER]: true }, 'only gemini:antigravity removed; the other entry stays');
  const dels = calls('cmdkey').filter((c) => /^\/delete:/i.test(c.argv[0]));
  assert.deepEqual(dels.map((c) => c.argv), [['/delete:gemini:antigravity']]);
  assert.ok(calls('cmdkey').every((c) => /gemini:antigravity$/.test(c.argv[0])), 'cmdkey is only ever pointed at agy’s target');
  // A terminal's agy agrees: signed out.
  assert.equal((await engines.agyModels(true)).signedIn, false);
  assert.equal(engines.agyNote(), undefined);
});

test('NAT-AGY5: a Windows whose cmdkey wants the LegacyGeneric spelling: the second, exact spelling removes it', async () => {
  asOs('win32');
  control({ noLogout: true, legacyOnly: true });
  signInInTerminal();
  const g = await engines.act('agy', 'force-logout', {});
  assert.equal(g.error, undefined);
  assert.deepEqual(store(), { [OTHER]: true });
  assert.deepEqual(calls('cmdkey').filter((c) => /^\/delete:/i.test(c.argv[0])).map((c) => c.argv[0]), ['/delete:gemini:antigravity', '/delete:LegacyGeneric:target=gemini:antigravity']);
});

test('NAT-AGY5: macOS: Force removes agy’s Keychain item only (security delete-generic-password -s gemini -a antigravity), never reading a secret', async () => {
  asOs('darwin');
  control({ noLogout: true });
  signInInTerminal();
  const f = await engines.act('agy', 'logout', {});
  assert.equal(f.forceable, true);
  assert.equal(f.forceStore, 'the macOS Keychain');
  const g = await engines.act('agy', 'force-logout', {});
  assert.equal(g.error, undefined);
  assert.deepEqual(store(), { [OTHER]: true });
  const sec = calls('security');
  assert.ok(sec.some((c) => c.argv.join(' ') === 'delete-generic-password -s gemini -a antigravity'));
  assert.ok(sec.every((c) => !c.argv.includes('-w')), 'never -w: the secret is never read');
});

test('NAT-AGY5: the OS-store commands per platform name exactly agy’s go-keyring item (service gemini, user antigravity)', () => {
  const bins = { cmdkey: 'cmdkey', security: 'security', secretTool: 'secret-tool' };
  const w = engines.agyOsStoreCmds('win32', bins);
  assert.deepEqual([w.has, ...w.del].map((c) => c.args.join(' ')), ['/list:gemini:antigravity', '/delete:gemini:antigravity', '/delete:LegacyGeneric:target=gemini:antigravity']);
  const m = engines.agyOsStoreCmds('darwin', bins);
  assert.deepEqual([m.has, ...m.del].map((c) => c.args.join(' ')), ['find-generic-password -s gemini -a antigravity', 'delete-generic-password -s gemini -a antigravity']);
  const l = engines.agyOsStoreCmds('linux', bins);
  assert.deepEqual([l.has, ...l.del].map((c) => `${c.file} ${c.args.join(' ')}`), ['secret-tool search service gemini username antigravity', 'secret-tool clear service gemini username antigravity']);
  assert.deepEqual(proto.AGY_KEYRING, { service: 'gemini', user: 'antigravity' });
});

test('NAT-AGY5: a sign-in through the environment is never "forced" out of an OS store', async () => {
  asOs('win32');
  control({ noLogout: true });
  signInInTerminal();
  process.env.AGY_ADC_AUTH = '1';
  try {
    const f = await engines.act('agy', 'force-logout', {});
    assert.equal(f.forceable, undefined);
    assert.equal(store()['gemini:antigravity'], true);
    assert.ok(!calls('cmdkey').some((c) => /^\/delete:/i.test(c.argv[0])));
  } finally {
    delete process.env.AGY_ADC_AUTH;
  }
});

// ---------------------------------------------------------------- NAT-AGY6

test('NAT-AGY6 (C2, C3): the note names this platform’s store (never "keychain" on Windows) and says to sign in once from Kriya', async () => {
  asOs('win32');
  signInInTerminal();
  const f = await engines.poll('agy');
  assert.equal(f.signedIn, false);
  // NAT-WIN5: on Windows the note offers the sign-in on this PC (Use the Antigravity sign-in on this PC) or Google's.
  assert.match(f.note!, /^Antigravity is signed in on this PC, in Windows Credential Manager, which Kriya’s sandbox can’t read\. Use the Antigravity sign-in on this PC [\s\S]*or sign in with Google here\./);
  assert.equal(f.importable, true);
  assert.doesNotMatch(f.note!, /keychain/i);
  // NAT-AGY-MAC1: macOS offers its Keychain sign-in too ("Use the Antigravity sign-in on this Mac").
  assert.match(engines.agyKeychainNote('darwin'), /in the macOS Keychain, which Kriya’s sandbox can’t read\. Use the Antigravity sign-in on this Mac /);
  assert.match(engines.agyKeychainNote('linux'), /desktop keyring \(Secret Service\)/);
  // Signed in once from Kriya: the note goes away.
  signInWithKriya();
  assert.equal((await engines.agyModels(true)).signedIn, true);
  assert.equal(engines.agyNote(), undefined);
});

test('NAT-AGY6 (C7): a guard that can’t start refuses the probe: never agy run outside it, and Settings says it can’t check', async () => {
  const refuse = () => {
    const e = new Error('Kriya’s sandbox (bubblewrap) is not usable here: install bubblewrap');
    e.name = 'NativeGuardUnavailableError';
    throw e;
  };
  const p = agy.agyProbe(AGY, ['models'], REAL_HOME, refuse as never);
  assert.equal(p.guarded, false);
  assert.match(p.refused!, /bubblewrap/);
  // In Settings: signed in "not known", with why; agy is not asked (no false "signed in" from outside the guard).
  signInInTerminal();
  engines.setAgyProbeLaunch((bin, args) => agy.agyProbe(bin, args, REAL_HOME, refuse as never));
  const m = await engines.agyModels(true);
  assert.equal(m.signedIn, null);
  assert.match(engines.agyNote()!, /^Kriya can’t check the Antigravity sign-in: the check couldn’t start in Kriya’s sandbox here \(Kriya’s sandbox \(bubblewrap\)/);
  assert.ok(!calls('agy').some((c) => c.argv[0] === 'models'), 'agy never ran');
});

test('NAT-AGY6 (C5): sign-in, sign-out and the outside check run agy with USERPROFILE = its home on Windows', () => {
  assert.deepEqual(proto.agyHomeEnv('C:\\Kriya\\agy', 'win32'), { HOME: 'C:\\Kriya\\agy', USERPROFILE: 'C:\\Kriya\\agy' });
  assert.deepEqual(proto.agyHomeEnv('/h', 'linux'), { HOME: '/h' });
  assert.deepEqual(engines.AGY_ENV(), { ...proto.agyHomeEnv(REAL_HOME), ...proto.AGY_AUTH_ENV });
  assert.deepEqual(agy.agyRunEnv('/s/agy'), { ...proto.AGY_AUTH_ENV, ...proto.agyHomeEnv('/s/agy') });
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'enginelogin.ts'), 'utf8');
  assert.doesNotMatch(src, /\{ HOME: config\.agyHome, AGY_CLI_DISABLE_AUTO_UPDATE/, 'no agy env with HOME alone');
});

// ---------------------------------------------------------------- NAT-AGY7: the version that really ran

test('NAT-AGY7: the version shown is the one the probe ran (agy updated itself), the pin second', async () => {
  control({ version: '1.5.28' });
  signInWithKriya();
  await engines.agyModels(true);
  assert.equal(engines.agyKnownVersion(), '1.5.28');
  const v = calls('agy').find((c) => c.argv[0] === '--version');
  assert.equal(v.home, path.join(paths.session('.agy-probe'), 'agy'), 'the probe’s own binary, run as the probe runs it');
  assert.equal(v.force, true);
  assert.equal(engines.VERSION.agy, proto.AGY_VERSION);
  assert.equal(engines.readAgyVersion('Antigravity CLI 1.5.29 (abc)'), '1.5.29');
  assert.match(proto.AGY_AUTO_UPDATE_NOTE, /updates itself when you use it outside Kriya; Kriya’s own runs never update it/);
});

// ---------------------------------------------------------------- NAT-CDX2 (C6): Codex's store

test('NAT-CDX2: every Codex sign-in, sign-out and probe Kriya runs forces the file store; so does each session’s config.toml', async () => {
  assert.deepEqual(engines.CODEX_FILE_STORE, ['-c', 'cli_auth_credentials_store="file"']);
  assert.match(engines.buildCodexStartCmd(CODEX, '/usr/bin'), /login --device-auth '-c' 'cli_auth_credentials_store="file"'/);
  assert.match(configToml({ sandbox: 'danger-full-access', upaUrl: 'http://x/mcp', tokenEnv: 'UPA_TOKEN' }), /^cli_auth_credentials_store = "file"$/m);
  // A user whose own config says keyring: Kriya's sign-in still lands in the file a session links.
  fs.writeFileSync(path.join(CODEX_HOME, 'config.toml'), 'cli_auth_credentials_store = "keyring"\n');
  const f = await engines.act('codex', 'key', { key: 'sk-test-0123456789abcdefABCDEF' });
  assert.ok(fs.existsSync(codexAuth));
  assert.ok(calls('codex').filter((c) => c.argv[0] === 'login').every((c) => c.mode === 'file'));
  await engines.act('codex', 'logout', {});
  assert.ok(calls('codex').filter((c) => c.argv[0] === 'logout').every((c) => c.mode === 'file'));
  assert.equal(f.signedIn, true);
});

test('NAT-CDX2: the Codex probe runs as a session does: a session-style CODEX_HOME linking the same auth.json, the file store, the guard', async () => {
  fs.writeFileSync(codexAuth, '{"chatgpt":true}');
  const p = engines.codexProbe(CODEX, ['login', 'status']);
  const home = path.join(paths.session('.codex-probe'), 'codex');
  assert.equal(p.env.CODEX_HOME, home);
  assert.deepEqual(p.args.slice(-2), engines.CODEX_FILE_STORE);
  assert.equal(fs.realpathSync(path.join(home, 'auth.json')), fs.realpathSync(codexAuth), 'the auth.json a session links in');
  const s = await engines.codexStatus(true);
  assert.deepEqual({ signedIn: s.signedIn, account: s.account }, { signedIn: true, account: 'ChatGPT account' });
  const probe = calls('codex').find((c) => c.argv.includes('status'));
  assert.equal(probe.home, home);
  assert.equal(probe.mode, 'file');
});

test('NAT-CDX2 repro: a sign-in only in the keyring (cli_auth_credentials_store = "keyring") is "not signed in" for Kriya, with why', async () => {
  asOs('darwin');
  fs.writeFileSync(path.join(CODEX_HOME, 'config.toml'), 'cli_auth_credentials_store = "keyring"\n');
  putStore({ ...store(), [`codex:${CODEX_HOME}`]: true });
  const s = await engines.codexStatus(true);
  assert.equal(s.signedIn, false);
  assert.match(s.note!, /^Codex’s own sign-in is in the macOS Keychain, which Kriya’s sandbox can’t read: sign in once from Kriya/);
  const f = await engines.poll('codex');
  assert.equal(f.signedIn, false);
  assert.equal(f.note, s.note);
  // Sign out offers Force for the keyring sign-in; Force asks Codex's own logout (its own entry only).
  const o = await engines.act('codex', 'logout', {});
  assert.equal(o.forceable, true);
  assert.equal(o.forceStore, 'the macOS Keychain');
  const g = await engines.act('codex', 'force-logout', {});
  assert.equal(g.error, undefined);
  assert.deepEqual(store(), { [OTHER]: true });
});

test('NAT-CDX2: auth.json there but Codex can’t use it in a session ("Not logged in"): not signed in (it used to be "signed in")', async () => {
  fs.writeFileSync(codexAuth, '{"broken":true}');
  assert.equal(engines.codexSignedIn(), true, 'the old check: the file exists');
  assert.equal(await engines.signedIn('codex'), false, 'what a session sees');
  assert.deepEqual(engines.readCodexStatus(0, 'Logged in using an API key - sk-proj-***ABCD\n'), { signedIn: true, account: 'OpenAI API key' });
  assert.deepEqual(engines.readCodexStatus(1, 'WARNING: proceeding\nNot logged in\n'), { signedIn: false, account: null });
});

test('NAT-CDX2: a guard that can’t start: Codex’s sign-in is "not known" with why, never asked outside the guard', async () => {
  fs.writeFileSync(codexAuth, '{"chatgpt":true}');
  const refuse = () => {
    throw Object.assign(new Error('Seatbelt is not usable'), { name: 'NativeGuardUnavailableError' });
  };
  engines.setCodexProbeLaunch((bin, args) => engines.codexProbe(bin, args, CODEX_HOME, refuse as never));
  const s = await engines.codexStatus(true);
  assert.equal(s.signedIn, null);
  assert.match(s.note!, /can’t check the Codex sign-in: the check couldn’t start in Kriya’s sandbox here \(Seatbelt is not usable\)/);
  assert.ok(!calls('codex').length);
});

// ---------------------------------------------------------------- Claude Code: probe-vs-session parity

test('Claude parity: what Settings looks for is what the session can open, on Linux/Windows (file) and macOS (Keychain)', () => {
  // Linux / Windows: the credentials file the probe checks is unblocked for the claude engine plan, its folder writable.
  for (const platform of ['linux', 'win32'] as const) {
    const a = guard.engineAllowlist('claude', '/home/asha', {}, platform);
    assert.ok(a.secrets.includes(path.join('/home/asha', '.claude', '.credentials.json')), platform);
    assert.ok(a.rw.includes(path.join('/home/asha', '.claude')), platform);
    assert.equal(a.keychain, false);
  }
  // macOS: the probe asks the Keychain for "Claude Code-credentials" (metadata only); the session reaches the Keychain
  // because Claude Code's process is not wrapped there (engineWrapWanted), and its plan says keychain.
  assert.equal(install.CLAUDE_KEYCHAIN_SERVICE, 'Claude Code-credentials');
  assert.equal(guard.engineWrapWanted('claude', 'darwin', {}), false);
  assert.equal(guard.engineAllowlist('claude', '/Users/asha', {}, 'darwin').keychain, true);
  // agy and Codex: never the Keychain for the engine, so their probes force the file store (above).
  for (const p of ['darwin', 'win32', 'linux'] as const) for (const e of ['agy', 'codex'] as const) assert.equal(guard.engineAllowlist(e, '/h', {}, p).keychain, false);
});

test('Claude parity repro: with CLAUDE_CONFIG_DIR the probe reads its .credentials.json, and now the session’s guard opens it too', () => {
  const dir = path.join(ROOT, 'claude-cfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.credentials.json'), '{"claudeAiOauth":{"accessToken":"mock"}}');
  const env = { CLAUDE_CONFIG_DIR: dir, HOME: '/home/asha' };
  assert.equal(install.hasClaudeCredentials({ env, platform: 'linux' }), true, 'Settings: signed in');
  const a = guard.engineAllowlist('claude', '/home/asha', env, 'linux');
  assert.ok(a.rw.includes(dir), 'the session can open the config dir it signs in from');
  assert.ok(a.secrets.includes(path.join(dir, '.credentials.json')), 'and its sign-in is unblocked for the engine');
});

