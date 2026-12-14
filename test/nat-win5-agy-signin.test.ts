import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-WIN5 · two Antigravity sign-in bugs on the Windows 10 test PC "oldwindows" (Kriya One 0.5.0, agy 1.5.30).
//
// BUG A · "Sign in with Google" opened Chrome with no page loaded. Two launches of the same kind did it:
//   1. agy itself: Kriya ran agy's TUI for the sign-in and pressed Enter on "Continue with Google"; agy 1.5.30 then
//      opens the browser by itself ("Your browser should open automatically", rundll32 url.dll,FileProtocolHandler on
//      Windows; it ignores BROWSER, which Kriya set to "none"), from a hidden, console-less process with pipes.
//   2. Kriya's own "Open the Google sign-in" button: POST /api/one/open-external ran `rundll32.exe
//      url.dll,FileProtocolHandler <url>` with execFile({ windowsHide: true }): rundll32 hands its own show state
//      (SW_HIDE) to FileProtocolHandler → ShellExecute(nShowCmd = SW_HIDE), and the URL goes through rundll32's
//      command-line parsing (ANSI) on the way.
//   Now: agy 1.5.28+ signs in with `agy login --no-browser` (agy never opens a browser; it prints the link and reads
//   the code), and Kriya opens the link itself: Electron's shell.openExternal when the desktop shell is there (the
//   panel asks the server to check the URL against the allowlist first), else a fixed PowerShell line that hands the
//   URL, read from an environment variable (never on any command line), to ShellExecute with a normal window.
//
// BUG B · agy was signed in on the PC (Windows Credential Manager, target gemini:antigravity), Kriya said "not
//   signed in": Kriya's agy keeps its sign-in in agy's file store (NAT-AGY2), which the guarded sessions read. Now,
//   when the guarded probe says no and the user's own agy (`agy models`, unguarded, its default store) says yes,
//   Settings offers "Use the Antigravity sign-in on this PC": Kriya copies agy's own Credential Manager entry into
//   agy's file store, asks again the guarded way, keeps it only when the guarded agy is signed in with it (else puts
//   everything back), and confirms with one short guarded test reply on the smallest model.
//   NAT-AGY6 stays: the user's own agy never decides a session's sign-in; only the guarded probe does.

const ROOT = tmpDir('upa-nat-win5-');
const REAL_HOME = path.join(ROOT, 'real-home');
const CREDMAN = path.join(ROOT, 'credman', 'gemini-antigravity'); // "Windows Credential Manager": outside HOME
const CONTROL = path.join(ROOT, 'control.json');
const LOG = path.join(ROOT, 'agy-calls.jsonl');
const BIN = path.join(ROOT, 'bin', 'agy');
const AUTH_DIR = path.join(REAL_HOME, '.gemini', 'antigravity-cli');
const TOKEN = path.join(AUTH_DIR, 'antigravity-oauth-token');
// The real link agy 1.5.30 prints (`agy login --no-browser`), its PKCE challenge and state replaced by look-alikes.
const OAUTH_URL =
  'https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=884354919052-36trc1jjb3tguiac32ov6cod268c5blh.apps.googleusercontent.com&code_challenge=Zx9mQ2-7aB_kL0pR4sT8uV1wX3yZ5cD6eF7gH8iJ9kL&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fflexible-api&state=4CbbZS7-Zz72L-T2MXIqX6xV7lwUogr3wzUcf2h0';

fs.mkdirSync(path.dirname(BIN), { recursive: true });
fs.mkdirSync(path.dirname(CREDMAN), { recursive: true });
fs.writeFileSync(
  BIN,
  `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const argv = process.argv.slice(2);
const ctl = fs.existsSync(${JSON.stringify(CONTROL)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(CONTROL)}, 'utf8')) : {};
const force = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === 'true';
const file = path.join(process.env.HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
const credman = ${JSON.stringify(CREDMAN)};
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ argv, home: process.env.HOME, force, guarded: process.env.FAKE_GUARD === '1' }) + '\\n');
// agy's file store holds a sign-in only when it is one agy can use (here: JSON with a refresh_token).
const fileOk = () => { try { return !!JSON.parse(fs.readFileSync(file, 'utf8')).refresh_token; } catch { return false; } };
const signedIn = () => (!force && fs.existsSync(credman)) || fileOk();
if (argv[0] === '--help') {
  console.log('Usage of agy:\\n\\nAvailable subcommands:\\n  help            Show help for subcommands\\n' + (ctl.old ? '' : '  login           Sign in to your account\\n  logout          Sign out and clear saved credentials\\n') + '  models          List available models');
  process.exit(0);
}
if (argv[0] === '--version') { console.log(ctl.old ? '1.5.16' : '1.5.30'); process.exit(0); }
if (argv[0] === 'models') {
  if (!signedIn()) { console.error('Error: Please sign in to view available models. Launch the CLI without arguments to sign in.'); process.exit(1); }
  console.log('gemini-4-neon-high\\tGemini 4 Neon (High)\\ngemini-4-hydrogen-low\\tGemini 4 Hydrogen (Low)\\nclaude-opus-5-5-high\\tClaude Opus 5.5 (High)');
  process.exit(0);
}
if (argv[0] === 'login' && argv[1] === '--no-browser') {
  console.log('Open this URL in a browser to sign in with Google:\\n\\n  ' + ${JSON.stringify(OAUTH_URL)} + '\\n\\nPaste the authorization code (or full callback URL) and press Enter:');
  process.stdin.once('data', (d) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ access_token: 'a', refresh_token: 'r-' + String(d).trim() }));
    console.log('Signed in.');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 60000);
  return;
}
if (argv[0] === '-p') {
  if (!signedIn()) { console.error('not signed in'); process.exit(1); }
  console.log(ctl.badReply ? 'something else' : 'KRIYA-OK');
  process.exit(0);
}
if (argv.length === 0) {
  // agy's TUI: "Continue with Google" opens the browser by itself (the OS launcher), then waits for a code.
  fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ browserOpenedByAgy: true }) + '\\n');
  console.log('Select login method:\\n > 1. Continue with Google');
  setTimeout(() => process.exit(1), 60000);
  return;
}
console.error('fake agy: unsupported ' + argv.join(' '));
process.exit(2);
`,
  { mode: 0o755 },
);

process.env.UPA_HOME = path.join(ROOT, 'home');
process.env.UPA_AGY_BIN = BIN;
process.env.UPA_AGY_HOME = REAL_HOME;
process.env.UPA_TMUX_SOCKET = `upa-test-nat-win5-${process.pid}`;
for (const k of ['AGY_ADC_AUTH', 'GOOGLE_APPLICATION_CREDENTIALS', 'AGY_LLM_GATEWAY_API_KEY', 'AGY_LLM_GATEWAY_URL', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'UPA_SECRETS_FILE']) delete process.env[k];

const one = await import('../server/one.ts');
const agy = await import('../server/agy.ts');
const engines = await import('../server/enginelogin.ts');

const control = (c: Record<string, unknown>) => fs.writeFileSync(CONTROL, JSON.stringify(c));
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const signInInTerminal = (blob = JSON.stringify({ access_token: 'cm-a', refresh_token: 'cm-r' })) => fs.writeFileSync(CREDMAN, blob);
/** The import's reader with Credential Manager stood in for by a file: copies agy's entry, as the PowerShell reader does. */
const fakeReader = async (dest: string) => {
  if (!fs.existsSync(CREDMAN)) return 'none' as const;
  fs.copyFileSync(CREDMAN, dest);
  return 'ok' as const;
};
/** The guarded probe, recorded: every agy run that decides the sign-in goes through it (FAKE_GUARD marks it). */
const guardedRuns: string[][] = [];
const guardedProbe = (bin: string, args: string[]) => {
  const l = agy.agyProbe(bin, args);
  guardedRuns.push(args);
  return { ...l, env: { ...l.env, FAKE_GUARD: '1' }, guarded: true };
};
const reset = async () => {
  await engines.act('agy', 'cancel', {}).catch(() => {});
  for (const f of [CREDMAN, CONTROL, LOG]) fs.rmSync(f, { force: true });
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  guardedRuns.length = 0;
  engines.setAgyProbeLaunch(null);
  engines.setOsStore(null);
  engines.setAgyStoreReader(null);
};
afterEach(reset);
after(() => void spawnSync('tmux', ['-L', `kriya-signin-${process.env.UPA_TMUX_SOCKET}`, 'kill-server'], { stdio: 'ignore' }));

// ---------------------------------------------------------------- BUG A: the browser Kriya opens

test('BUG A repro: the Windows command that opens the sign-in link never puts the URL on a command line, and shows the window', () => {
  const env = { SystemRoot: 'C:\\Windows' };
  const c = one.buildExternalBrowserCmd(OAUTH_URL, 'win32', env);
  // Before: { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] }, run with windowsHide: rundll32
  // passes its SW_HIDE to FileProtocolHandler → ShellExecute, and the URL rides rundll32's (ANSI) command line.
  assert.notEqual(c.file.toLowerCase().replace(/^.*\\/, ''), 'rundll32.exe', 'no rundll32 url.dll,FileProtocolHandler');
  assert.ok(!c.args.some((a) => /FileProtocolHandler/i.test(a)));
  assert.equal(c.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'Windows PowerShell by its full path (never a PATH lookup)');
  // The URL is in no argument at all (no quoting, no parser between Kriya and ShellExecute): one env var carries it.
  for (const a of c.args) for (const piece of ['accounts.google.com', '&', '%3A', 'code_challenge']) assert.ok(!a.includes(piece), `the URL is not on the command line (${piece} in ${a})`);
  assert.deepEqual(c.env, { [one.OPEN_URL_ENV]: OAUTH_URL });
  // The fixed script: ShellExecute (UseShellExecute) with a normal window, the URL read from the env var, nothing else.
  const script = c.args[c.args.indexOf('-Command') + 1]!;
  assert.equal(script, one.OPEN_URL_PS);
  assert.match(script, new RegExp(`\\$env:${one.OPEN_URL_ENV}`));
  assert.match(script, /UseShellExecute\s*=\s*\$true/);
  assert.match(script, /WindowStyle\s*=\s*\[System\.Diagnostics\.ProcessWindowStyle\]::Normal/);
  assert.ok(!/Invoke-Expression|iex\b|cmd(\.exe)?\s*\/c|Start-Process/i.test(script), 'no shell string, no wildcard path resolution');
  assert.deepEqual(c.args.slice(0, 4), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass']);
  // macOS and Linux keep their launchers (the URL as one argument).
  assert.deepEqual(one.buildExternalBrowserCmd(OAUTH_URL, 'darwin'), { file: 'open', args: [OAUTH_URL] });
  assert.deepEqual(one.buildExternalBrowserCmd(OAUTH_URL, 'linux'), { file: 'xdg-open', args: [OAUTH_URL] });
});

const pwsh = [process.env.KRIYA_TEST_PWSH, path.join(os.homedir(), '.cache', 'kriya-formal', 'pwsh', 'pwsh'), 'pwsh'].find((p) => p && spawnSync(p, ['-NoProfile', '-Command', '1'], { stdio: 'ignore' }).status === 0);
test('BUG A: the PowerShell line hands the exact URL (long, &, %, =) to the OS URL handler as one argument', { skip: !pwsh && 'no pwsh here' }, () => {
  // pwsh on Linux: ProcessStartInfo(UseShellExecute) opens a URL with xdg-open; a fake one records what it got.
  const dir = fs.mkdtempSync(path.join(ROOT, 'open-'));
  const got = path.join(dir, 'got.txt');
  fs.writeFileSync(path.join(dir, 'xdg-open'), `#!/bin/sh\nprintf '%s\\n' "$#" "$1" > '${got}'\n`, { mode: 0o755 });
  const c = one.buildExternalBrowserCmd(OAUTH_URL, 'win32', {});
  const script = c.args[c.args.indexOf('-Command') + 1]!;
  execFileSync(pwsh!, ['-NoProfile', '-NonInteractive', '-Command', script], { env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, ...c.env }, timeout: 60_000 });
  for (let i = 0; i < 50 && !fs.existsSync(got); i++) spawnSync('sleep', ['0.1']);
  const [argc, arg] = fs.readFileSync(got, 'utf8').split('\n');
  assert.equal(argc, '1', 'one argument');
  assert.equal(arg, OAUTH_URL, 'byte for byte');
  // No URL: the line exits non-zero and opens nothing.
  fs.rmSync(got);
  const r = spawnSync(pwsh!, ['-NoProfile', '-NonInteractive', '-Command', script], { env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir }, timeout: 60_000 });
  assert.notEqual(r.status, 0);
  assert.ok(!fs.existsSync(got));
});

test('BUG A: open-external keeps the host allowlist, passes the URL env to the launcher, and checks without opening for the desktop shell', async () => {
  const seen: Array<{ file: string; args: string[]; env?: Record<string, string> }> = [];
  const launcher = async (file: string, args: string[], env?: Record<string, string>) => void seen.push({ file, args, env });
  const r = await one.openExternalAuthUrl(OAUTH_URL, { platform: 'win32', launcher, activeUrls: [] });
  assert.equal(r.url, OAUTH_URL);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.env?.[one.OPEN_URL_ENV], OAUTH_URL);
  // check: the URL is validated (allowlist) and given back for Electron's shell.openExternal; nothing is launched.
  const c = await one.openExternalAuthUrl(OAUTH_URL, { platform: 'win32', launcher, activeUrls: [], check: true });
  assert.deepEqual(c, { ok: true, url: OAUTH_URL, opened: false });
  assert.equal(seen.length, 1, 'check launches nothing');
  await assert.rejects(one.openExternalAuthUrl('https://evil.example/o/oauth2/auth?x=1', { platform: 'win32', launcher, activeUrls: [], check: true }), /not allowed/);
  await assert.rejects(one.openExternalAuthUrl('https://evil.example/o/oauth2/auth?x=1', { platform: 'win32', launcher, activeUrls: [] }), /not allowed/);
  assert.equal(seen.length, 1);
});

test('BUG A: the panel opens a sign-in link through the desktop shell when it is there (after the server checks it), else the server', () => {
  const ui = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'one', 'ui.js'), 'utf8');
  const fn = ui.slice(ui.indexOf('export function openAuthUrl'), ui.indexOf('export function authLink'));
  assert.ok(fn.length > 0, 'openAuthUrl exists');
  assert.match(fn, /kriyaDesktop/);
  assert.match(fn, /check: true/);
  assert.ok(fn.indexOf('check: true') < fn.indexOf('.openExternal('), 'the server checks the URL (allowlist) before the shell opens it');
  assert.match(ui.slice(ui.indexOf('export function authLink')), /openAuthUrl\(/);
});

test('BUG A repro: Kriya’s agy sign-in never lets agy open the browser itself (agy 1.5.28+: `agy login --no-browser`)', async () => {
  // agy's help decides: a build with `agy login` signs in with --no-browser, an older one (1.5.16) runs the TUI.
  assert.deepEqual(engines.agyLoginArgs('Available subcommands:\n  login           Sign in to your account\n  logout   Sign out'), ['login', '--no-browser']);
  assert.deepEqual(engines.agyLoginArgs('Available subcommands:\n  models          List available models'), []);
  assert.match(engines.buildAgyStartCmd(BIN, '/usr/bin', ['login', '--no-browser']), /AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true '[^']*\/bin\/agy' 'login' '--no-browser';/);
  // The whole sign-in, with the fake agy (tmux here; Windows spawns it directly with pipes, the same args).
  const f = await engines.act('agy', 'start', {});
  assert.equal(f.status, 'waiting-code', f.screen);
  assert.equal(f.url, OAUTH_URL, 'the link exactly as agy printed it');
  assert.equal(f.openHere, true, 'the panel opens it (agy does not)');
  const started = calls().filter((c) => c.argv);
  assert.ok(started.some((c) => c.argv[0] === 'login' && c.argv[1] === '--no-browser' && c.force), JSON.stringify(started));
  assert.ok(!calls().some((c) => c.browserOpenedByAgy), 'agy never opened a browser by itself');
  assert.deepEqual(engines.activeLoginUrls().filter((u) => u.includes('accounts.google.com')), [OAUTH_URL], 'open-external allows exactly this link');
  const done = await engines.act('agy', 'code', { code: '4/0AbCdEfGhIjKl' });
  assert.equal(done.signedIn, true);
  assert.match(fs.readFileSync(TOKEN, 'utf8'), /r-4\/0AbCdEfGhIjKl/);
});

test('BUG A: an agy without `agy login` (1.5.16) still signs in with its TUI, and the panel does not open the link twice', async () => {
  control({ old: true });
  const f = await engines.act('agy', 'start', {});
  assert.ok(calls().some((c) => c.argv?.length === 0), 'the TUI');
  assert.notEqual(f.openHere, true);
});

// ---------------------------------------------------------------- BUG B: a sign-in only in Credential Manager

test('BUG B repro: agy signed in only in Windows Credential Manager reads "not signed in" and Kriya offers to use it (Windows only)', async () => {
  signInInTerminal();
  engines.setOsStore({ platform: 'win32' });
  engines.setAgyProbeLaunch(guardedProbe);
  const f = await engines.poll('agy');
  assert.equal(f.signedIn, false, 'the guarded probe decides: Kriya’s sessions can’t use it yet');
  assert.equal(f.importable, true, 'offered: Use the Antigravity sign-in on this PC');
  assert.match(f.note!, /Windows Credential Manager/);
  assert.match(f.note!, /Use the Antigravity sign-in on this PC/);
  // NAT-AGY-MAC1: macOS offers it too (its Keychain; test/nat-agy-mac1-signin.test.ts); Linux: the note only (its store may be locked).
  for (const platform of ['linux'] as const) {
    engines.setOsStore({ platform });
    engines.setAgyProbeLaunch(guardedProbe); // a fresh answer
    const m = await engines.poll('agy');
    assert.equal(m.signedIn, false);
    assert.notEqual(m.importable, true, platform);
    assert.equal(m.note, engines.agyKeychainNote(platform));
  }
});

test('BUG B: "Use the Antigravity sign-in on this PC" copies it into agy’s file store, the guarded agy confirms it, and a guarded test reply checks it', async () => {
  signInInTerminal();
  engines.setOsStore({ platform: 'win32' });
  engines.setAgyStoreReader(fakeReader);
  engines.setAgyProbeLaunch(guardedProbe);
  assert.equal((await engines.poll('agy')).importable, true);
  const r = await engines.act('agy', 'import', {});
  assert.equal(r.signedIn, true, r.error);
  assert.equal(fs.readFileSync(TOKEN, 'utf8'), fs.readFileSync(CREDMAN, 'utf8'), 'agy’s own entry, byte for byte, in agy’s file store');
  if (process.platform !== 'win32') assert.equal(fs.statSync(TOKEN).mode & 0o777, 0o600);
  assert.ok(!fs.readdirSync(AUTH_DIR).some((n) => /kriya-import|before-import/.test(n)), 'no temp or backup file left');
  // Checked with a test reply: guarded, the smallest model, one short prompt.
  assert.equal(r.checked?.ok, true, JSON.stringify(r.checked));
  assert.equal(r.checked?.model, 'gemini-4-hydrogen-low');
  const chat = guardedRuns.find((a) => a[0] === '-p');
  assert.ok(chat, 'the test reply ran through the guarded probe');
  assert.deepEqual(chat, ['-p', engines.AGY_TEST_PROMPT, '--model', 'gemini-4-hydrogen-low']);
  assert.ok(calls().filter((c) => c.argv?.[0] === '-p').every((c) => c.guarded && c.force), 'no chat outside the guard');
  // The poll after it keeps saying so (until the next check).
  const p = await engines.poll('agy');
  assert.equal(p.signedIn, true);
  assert.equal(p.checked?.ok, true);
  assert.equal(p.importable, undefined);
});

test('BUG B: an import the guarded agy can’t use is put back exactly as it was (nothing half-imported)', async () => {
  // agy's entry in a form its file store doesn't take; a file sign-in of agy's own was already there (metadata only).
  signInInTerminal('not a token agy’s file store takes');
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  fs.writeFileSync(TOKEN, '{"project":"p-1"}');
  const before = fs.statSync(TOKEN).mtimeMs;
  engines.setOsStore({ platform: 'win32' });
  engines.setAgyStoreReader(fakeReader);
  engines.setAgyProbeLaunch(guardedProbe);
  const r = await engines.act('agy', 'import', {});
  assert.equal(r.signedIn, false);
  assert.match(r.error!, /couldn’t use|could not use/i);
  assert.match(r.error!, /Sign in with Google/);
  assert.equal(fs.readFileSync(TOKEN, 'utf8'), '{"project":"p-1"}', 'the file as it was');
  assert.ok(fs.statSync(TOKEN).mtimeMs >= before);
  assert.deepEqual(fs.readdirSync(AUTH_DIR).sort(), ['antigravity-oauth-token']);
  // The probe's copy (NAT-WIN4 sync-back) can't bring the rejected token back on the next probe.
  engines.setAgyProbeLaunch(guardedProbe);
  assert.equal((await engines.poll('agy')).signedIn, false);
  assert.equal(fs.readFileSync(TOKEN, 'utf8'), '{"project":"p-1"}');
  // Nothing in Credential Manager: said plainly, nothing written.
  fs.rmSync(CREDMAN);
  fs.rmSync(TOKEN);
  const none = await engines.act('agy', 'import', {});
  assert.equal(none.signedIn, false);
  assert.match(none.error!, /no Antigravity sign-in in Windows Credential Manager/i);
  assert.ok(!fs.existsSync(TOKEN));
});

test('BUG B: import is Windows and macOS only (NAT-AGY-MAC1), and refused while Kriya is already signed in', async () => {
  engines.setAgyStoreReader(fakeReader);
  signInInTerminal();
  engines.setOsStore({ platform: 'linux' });
  await assert.rejects(engines.act('agy', 'import', {}), /Windows and macOS/);
  engines.setOsStore({ platform: 'win32' });
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  fs.writeFileSync(TOKEN, JSON.stringify({ refresh_token: 'kriya-own' }));
  engines.setAgyProbeLaunch(guardedProbe);
  await assert.rejects(engines.act('agy', 'import', {}), /already signed in/);
  assert.match(fs.readFileSync(TOKEN, 'utf8'), /kriya-own/, 'Kriya’s own sign-in is never replaced');
});

test('NAT-AGY6 invariant: the user’s own agy never decides a session’s sign-in; only the guarded probe does, and it never chats unguarded', async () => {
  signInInTerminal();
  engines.setOsStore({ platform: 'win32' });
  engines.setAgyProbeLaunch(guardedProbe);
  // Outside the guard agy says yes; guarded it says no: the answer is no, every time it is asked.
  assert.equal(await engines.signedIn('agy'), false);
  assert.equal((await engines.poll('agy')).signedIn, false);
  assert.equal((await engines.agyModels(true)).signedIn, false);
  const unguarded = calls().filter((c) => c.argv && !c.guarded);
  // What ran outside the guard: only `agy models` with agy's default store, in the real HOME (the offer's question).
  assert.ok(unguarded.length >= 1);
  for (const c of unguarded) {
    assert.deepEqual(c.argv, ['models'], 'nothing but `agy models` outside the guard');
    assert.equal(c.force, false, JSON.stringify(unguarded));
    assert.equal(c.home, REAL_HOME);
  }
  assert.ok(guardedRuns.some((a) => a[0] === 'models'), 'the decision came from the guarded probe');
  // A guard that can't start: no answer (never agy outside it), no test reply, no import.
  engines.setAgyProbeLaunch((bin, args) => ({ file: bin, args, env: {}, guarded: false, refused: 'kriya-win-guard.exe not found' }));
  fs.rmSync(LOG, { force: true });
  assert.equal(await engines.signedIn('agy'), null, 'no answer');
  assert.match((await engines.poll('agy')).note ?? '', /kriya-win-guard\.exe not found/);
  engines.setAgyStoreReader(fakeReader);
  const imp = await engines.act('agy', 'import', {});
  assert.notEqual(imp.signedIn, true);
  assert.ok(!fs.existsSync(TOKEN), 'nothing kept without a guarded yes');
  const t = await engines.act('agy', 'test', {});
  assert.notEqual(t.checked?.ok, true);
  assert.ok(!calls().some((c) => c.argv?.[0] === '-p'), 'no chat at all without the guard');
});

test('BUG B: "Check with a test reply" when signed in: guarded, the smallest model, bounded, and a wrong reply says so', async () => {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  fs.writeFileSync(TOKEN, JSON.stringify({ refresh_token: 'kriya-own' }));
  engines.setAgyProbeLaunch(guardedProbe);
  const ok = await engines.act('agy', 'test', {});
  assert.equal(ok.signedIn, true);
  assert.equal(ok.checked?.ok, true);
  assert.equal(typeof ok.checked?.ms, 'number');
  control({ badReply: true });
  const bad = await engines.act('agy', 'test', {});
  assert.equal(bad.checked?.ok, false);
  assert.match(bad.checked?.said ?? '', /something else/);
  // The smallest model: one that carries "low" effort on the lightest family first; none known: agy's default.
  assert.equal(engines.pickTestModel([{ id: 'gemini-4-neon-high', label: 'x' }, { id: 'gemini-4-hydrogen-low', label: 'y' }, { id: 'gpt-oss-120b-medium', label: 'z' }]), 'gemini-4-hydrogen-low');
  assert.equal(engines.pickTestModel([{ id: 'gemini-4-neon-high', label: 'x' }, { id: 'gemini-3-flash-lite', label: 'y' }]), 'gemini-3-flash-lite');
  assert.equal(engines.pickTestModel([]), null);
});

test('BUG B: the Credential Manager reader is one PowerShell line that parses, reads only agy’s own entry, and never prints it', { skip: !pwsh && 'no pwsh here' }, () => {
  const s = engines.AGY_CRED_READ_PS;
  assert.ok(!s.includes('\n'), 'one line (no here-string on a command line)');
  const parsed = spawnSync(pwsh!, ['-NoProfile', '-NonInteractive', '-Command', '$e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput($env:S, [ref]$null, [ref]$e); $e.Count'], { env: { ...process.env, S: s }, encoding: 'utf8' });
  assert.equal(parsed.stdout.trim(), '0', `parse errors: ${parsed.stdout}${parsed.stderr}`);
  assert.match(s, /CredRead\('gemini:antigravity', 1, 0/, 'agy’s generic credential, by its exact target, and nothing else');
  assert.ok(!/CredEnumerate|CredWrite|CredDelete/i.test(s), 'reads one entry; never lists, writes or deletes');
  assert.ok(!/Write-Output|Write-Host|\[Console\]::Out|Out-File|Set-Content/i.test(s), 'the secret goes to the file only, never to the output');
  assert.match(s, new RegExp(`\\$env:${engines.AGY_IMPORT_ENV}`));
  assert.match(s, /\[IO\.File\]::WriteAllBytes\(\$dest, \$b\)/);
  // go-keyring's encodings, and a blob stored as wide chars, become the bytes agy stored.
  const json = '{"refresh_token":"r"}';
  assert.equal(engines.keyringBlobBytes(Buffer.from(json)).toString(), json);
  assert.equal(engines.keyringBlobBytes(Buffer.from(json, 'utf16le')).toString(), json);
  assert.equal(engines.keyringBlobBytes(Buffer.from(`go-keyring-base64:${Buffer.from(json).toString('base64')}`)).toString(), json);
  assert.equal(engines.keyringBlobBytes(Buffer.from(`go-keyring-encoded:${Buffer.from(json).toString('hex')}`)).toString(), json);
  assert.equal(engines.agyTokenName('1.5.16'), 'jetski-standalone-oauth-token');
  assert.equal(engines.agyTokenName('1.5.30'), 'antigravity-oauth-token');
  assert.equal(engines.agyTokenName(null), 'antigravity-oauth-token');
});
