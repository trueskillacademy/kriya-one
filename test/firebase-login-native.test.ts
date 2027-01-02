import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-FB1 · Settings → Sign-ins & accounts → Google Cloud on a Mac: "Could not start Firebase sign-in: Error: Cannot
// run login in non-interactive mode". firebase-tools before the two-step `login [auth_code]` refuse a login whose
// stdin isn't a terminal (command.js: !process.stdin.isTTY → nonInteractive), which a server started by launchd,
// systemd or Electron never has. The server now (1) runs firebase with an environment built from nothing (no CI or
// AI-agent markers), (2) on that refusal runs `firebase login --no-localhost --reauth --interactive` on a real
// pseudo-terminal (macOS /usr/bin/script, Linux Kriya's python PTY helper or util-linux script, Windows pipes with
// --interactive), reads the link, and types the pasted code into it, and (3) installs its own pinned firebase-tools
// with its own npm when there is no firebase on the computer at all.

const ROOT = tmpDir('fb-native-');
const NODE_DIR = path.dirname(process.execPath);
process.env.HOME = path.join(ROOT, 'home');
process.env.KRIYA_DIR = path.join(ROOT, 'Kriya');
process.env.UPA_HOME = path.join(ROOT, 'upa');
process.env.PATH = [NODE_DIR, '/usr/bin', '/bin'].join(path.delimiter);
delete process.env.UPA_SESSION_USER;
delete process.env.UPA_FIREBASE_BIN;
fs.mkdirSync(process.env.HOME, { recursive: true });

const fb = await import('../server/publishfirebase.ts');

const LOG = path.join(ROOT, 'calls.jsonl');
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** A firebase-tools 15.0-style CLI: no two-step; `login` on a non-terminal fails exactly like the Mac did. */
function legacyFirebase(file: string) {
  fs.writeFileSync(
    file,
    `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const env = Object.keys(process.env).filter((k) => /^(CI|GITHUB_ACTIONS|CLAUDECODE|AI_AGENT|FIREBASE_TOKEN|CODEX_CI)$/.test(k));
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ kind: 'legacy', args, tty: !!process.stdin.isTTY, env }) + '\\n');
if (args[0] === '--version') { console.log('15.0.0'); process.exit(0); }
if (args[0] !== 'login') process.exit(1);
let nonInteractive = !process.stdin.isTTY;
if (args.includes('--interactive')) nonInteractive = false;
if (nonInteractive || args.slice(1).some((a) => !a.startsWith('-'))) {
  console.error('Error: Cannot run login in non-interactive mode. See login:ci to generate a token for use in non-interactive environments.');
  process.exit(1);
}
if (!process.stdin.isTTY && process.platform !== 'win32') { console.error('expected a terminal'); process.exit(3); }
console.log('\\nTo sign in to the Firebase CLI:\\n\\n1. Take note of your session ID:\\n\\n   C0FFE\\n\\n2. Visit the URL below on any device and follow the instructions to get your code:\\n\\n   https://auth.firebase.tools/login?code_challenge=leg&session=c0ffe-uuid&attest=sig\\n\\n3. Paste or enter the authorization code below once you have it:\\n');
process.stdout.write('? Enter authorization code: ');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  const i = buf.search(/[\\r\\n]/);
  if (i < 0) return;
  const code = buf.slice(0, i).trim();
  fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ kind: 'code', code }) + '\\n');
  if (code !== 'GOOD-LEGACY-CODE-1') { console.error('\\nError: Unable to authenticate using the provided code. Please try again.'); process.exit(1); }
  const dir = path.join(process.env.XDG_CONFIG_HOME, 'configstore');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'firebase-tools.json'), JSON.stringify({ user: { email: 'legacy@example.test' }, tokens: { access_token: 'legacy-access-secret', refresh_token: 'legacy-refresh-secret', expires_at: Date.now() + 3600000 } }));
  console.log('\\n✔ Success! Logged in as legacy@example.test');
  process.exit(0);
});
`,
    { mode: 0o755 },
  );
  return file;
}

/** A firebase-tools 15.38-style CLI: the two-step login without a terminal (what Kriya pins). */
function modernFirebase(file: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const env = Object.keys(process.env).filter((k) => /^(CI|GITHUB_ACTIONS|CLAUDECODE|AI_AGENT|FIREBASE_TOKEN|CODEX_CI)$/.test(k));
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ kind: 'modern', args, tty: !!process.stdin.isTTY, env }) + '\\n');
const dir = path.join(process.env.XDG_CONFIG_HOME, 'configstore');
fs.mkdirSync(dir, { recursive: true });
if (args[0] === '--version') { console.log('15.38.1'); process.exit(0); }
if (args.length === 2) {
  fs.writeFileSync(path.join(dir, 'firebase-tools.json'), JSON.stringify({ tempLoginState: { sessionId: 'm', codeVerifier: 'v' } }));
  console.log('1. Take note of your session ID:\\n\\n   MOD12\\n\\n2. Visit the URL below on any device and follow the instructions to get your code:\\n\\n   https://auth.firebase.tools/login?code_challenge=m&session=mod12&attest=s\\n');
  process.exit(0);
}
fs.writeFileSync(path.join(dir, 'firebase-tools.json'), JSON.stringify({ user: { email: 'modern@example.test' }, tokens: { access_token: 'a', refresh_token: 'r', expires_at: Date.now() + 3600000 } }));
console.log('Success!');
`,
    { mode: 0o755 },
  );
  return file;
}

// ---------------------------------------------------------------- the environment

test('firebaseEnv: built from nothing: no CI / GitHub Actions / AI-agent markers or tokens; node on the PATH; private HOME/XDG', () => {
  const base = { PATH: '/usr/bin:/bin', CI: 'true', GITHUB_ACTIONS: 'true', CLAUDECODE: '1', AI_AGENT: 'x', CODEX_CI: '1', CURSOR_AGENT: '1', FIREBASE_TOKEN: 'tok', GOOGLE_APPLICATION_CREDENTIALS: '/k.json', LANG: 'en_US.UTF-8' } as NodeJS.ProcessEnv;
  const e = fb.firebaseEnv('/data/fbhome', { platform: 'linux', env: base, execPath: '/opt/node/bin/node', pty: true });
  for (const k of ['CI', 'GITHUB_ACTIONS', 'CLAUDECODE', 'AI_AGENT', 'CODEX_CI', 'CURSOR_AGENT', 'FIREBASE_TOKEN', 'GOOGLE_APPLICATION_CREDENTIALS']) assert.equal(k in e, false, k);
  assert.equal(e.PATH, '/opt/node/bin:/usr/bin:/bin');
  assert.equal(e.HOME, '/data/fbhome');
  assert.equal(e.XDG_CONFIG_HOME, '/data/fbhome/.config');
  assert.equal(e.TERM, 'xterm-256color');
  assert.equal(e.BROWSER, '/bin/false');
  assert.equal(e.LANG, 'en_US.UTF-8');
  const w = fb.firebaseEnv('C:\\K\\fb', { platform: 'win32', env: { Path: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows', PATHEXT: '.EXE;.CMD', CI: '1' } as NodeJS.ProcessEnv, execPath: 'C:\\K\\node\\node.exe' });
  assert.equal(w.USERPROFILE, 'C:\\K\\fb');
  assert.equal(w.SystemRoot, 'C:\\Windows', 'node on Windows needs SystemRoot');
  assert.equal(w.PATH, 'C:\\K\\node;C:\\Windows\\System32');
  assert.equal('CI' in w, false);
  assert.equal(w.BROWSER, 'none');
  for (const k of ['CI', 'GITHUB_ACTIONS', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'GEMINI_CLI', 'KIRO_AGENT_PATH']) assert.match(k, fb.NON_INTERACTIVE_ENV);
  assert.doesNotMatch('PATH', fb.NON_INTERACTIVE_ENV);
});

// ---------------------------------------------------------------- the pseudo-terminal: per OS, no shell injection

test('ptySpawnSpec: macOS script, Linux python PTY helper or util-linux script, none on Windows', () => {
  const bin = '/Users/ana/Kriya/cli/bin/firebase';
  const args = ['login', '--no-localhost', '--reauth', '--interactive'];
  assert.deepEqual(fb.ptySpawnSpec(bin, args, 'darwin', { script: '/usr/bin/script' }), { file: '/usr/bin/script', args: ['-q', '/dev/null', bin, ...args], framed: false });
  assert.equal(fb.ptySpawnSpec(bin, args, 'darwin', { script: null }), null);
  const py = fb.ptySpawnSpec(bin, args, 'linux', { python3: '/usr/bin/python3', script: '/usr/bin/script' })!;
  assert.equal(py.file, '/usr/bin/python3');
  assert.deepEqual(py.args.slice(0, 1), ['-I']);
  assert.match(py.args[1]!, /bin[\\/]kriya-devterm-pty$/);
  assert.deepEqual(py.args.slice(2), ['--', bin, ...args]);
  assert.equal(py.framed, true);
  assert.deepEqual(fb.ptySpawnSpec(bin, args, 'linux', { python3: null, script: '/usr/bin/script' }), {
    file: '/usr/bin/script',
    args: ['-q', '-e', '-c', `'${bin}' 'login' '--no-localhost' '--reauth' '--interactive'`, '/dev/null'],
    framed: false,
  });
  assert.equal(fb.ptySpawnSpec(bin, args, 'linux', { python3: null, script: null }), null);
  assert.equal(fb.ptySpawnSpec('C:\\fb\\firebase.cmd', args, 'win32', { script: '/usr/bin/script', python3: '/usr/bin/python3' }), null);
  // Windows: plain pipes with --interactive; a .cmd through cmd.exe with every argument quoted (spaces in the path).
  const w = fb.legacyLoginSpawn('C:\\Users\\Ana Lee\\Kriya\\cli\\firebase.cmd', 'win32', {}, { ComSpec: 'C:\\Windows\\system32\\cmd.exe' } as NodeJS.ProcessEnv);
  assert.equal(w.file, 'C:\\Windows\\system32\\cmd.exe');
  assert.deepEqual(w.args, ['/d', '/s', '/c', '""C:\\Users\\Ana Lee\\Kriya\\cli\\firebase.cmd" login --no-localhost --reauth --interactive"']);
  assert.equal(w.verbatim, true);
  assert.equal(w.pty, false);
  assert.deepEqual(fb.legacyLoginSpawn('C:\\fb\\firebase.exe', 'win32').args, ['login', '--no-localhost', '--reauth', '--interactive']);
});

test('util-linux script fallback: a real terminal, and quotes / $(…) / ; in the path or arguments stay literal', { skip: process.platform !== 'linux' || !fs.existsSync('/usr/bin/script') }, async () => {
  const dir = tmpDir("fb-pty-it's $(touch PWNED); x-");
  const probe = path.join(dir, 'probe');
  fs.writeFileSync(probe, `#!/usr/bin/env node\nconsole.log(JSON.stringify({ tty: !!process.stdin.isTTY, args: process.argv.slice(2) }));\n`, { mode: 0o755 });
  const evil = ["it's", '$(touch PWNED)', '`id`', 'a;b', '"q"'];
  const spec = fb.ptySpawnSpec(probe, evil, 'linux', { python3: null, script: '/usr/bin/script' })!;
  const out = await new Promise<string>((resolve) => {
    const c = spawn(spec.file, spec.args, { cwd: dir, env: { PATH: process.env.PATH!, TERM: 'xterm' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let o = '';
    c.stdout.on('data', (d) => (o += d));
    c.on('close', () => resolve(o));
  });
  const got = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  assert.equal(got.tty, true, 'firebase sees a terminal');
  assert.deepEqual(got.args, evil);
  assert.equal(fs.existsSync(path.join(dir, 'PWNED')), false);
});

// ---------------------------------------------------------------- the Mac's failure, end to end

test('an older firebase-tools that refuses non-interactive login: link shown via a real PTY, pasted code typed in, signed in', { skip: process.platform === 'win32' }, async () => {
  const home = tmpDir('fb-home-');
  const bin = legacyFirebase(path.join(ROOT, 'firebase-legacy'));
  process.env.CI = 'true';
  process.env.CLAUDECODE = '1';
  try {
    const started = await fb.startFirebaseLogin({ firebaseHome: home, firebaseBin: bin });
    assert.equal(started.sessionId, 'C0FFE');
    assert.equal(started.url, 'https://auth.firebase.tools/login?code_challenge=leg&session=c0ffe-uuid&attest=sig');
    const c = calls().filter((x) => x.kind === 'legacy');
    assert.deepEqual(c[0].args, ['login', '--no-localhost'], 'the two-step first');
    assert.deepEqual(c[1].args, ['login', '--no-localhost', '--reauth', '--interactive']);
    assert.equal(c[1].tty, true, 'the second run is on a real pseudo-terminal');
    assert.deepEqual([...c[0].env, ...c[1].env], [], 'no CI / agent markers reach firebase');
    // A code that starts with "-" is never typed (no option can be slipped in).
    await assert.rejects(fb.finishFirebaseLogin('--token=evil', { firebaseHome: home, firebaseBin: bin }), /does not look like the authorization code/);
    const done = await fb.finishFirebaseLogin('GOOD-LEGACY-CODE-1', { firebaseHome: home, firebaseBin: bin });
    assert.equal(done.account, 'legacy@example.test');
    assert.equal(done.accessToken, 'legacy-access-secret');
    assert.equal(calls().find((x) => x.kind === 'code')?.code, 'GOOD-LEGACY-CODE-1');
    assert.equal(fs.existsSync(fb.firebaseConfigFile(home)), false, 'tokens scrubbed from the CLI’s own file');
  } finally {
    delete process.env.CI;
    delete process.env.CLAUDECODE;
  }
});

test('older firebase-tools: a wrong code fails plainly (the code itself not echoed back); Cancel stops the waiting firebase', { skip: process.platform === 'win32' }, async () => {
  const home = tmpDir('fb-home2-');
  const bin = legacyFirebase(path.join(ROOT, 'firebase-legacy2'));
  await fb.startFirebaseLogin({ firebaseHome: home, firebaseBin: bin });
  await assert.rejects(fb.finishFirebaseLogin('WRONG-CODE-777', { firebaseHome: home, firebaseBin: bin }), (e: Error) => /did not complete/.test(e.message) && !e.message.includes('WRONG-CODE-777'));
  await fb.startFirebaseLogin({ firebaseHome: home, firebaseBin: bin });
  const before = calls().filter((x) => x.kind === 'code').length;
  fb.cancelFirebaseLogin();
  // After Cancel, a code goes the two-step way (no waiting firebase to type into): the old CLI refuses it.
  await assert.rejects(fb.finishFirebaseLogin('GOOD-LEGACY-CODE-1', { firebaseHome: home, firebaseBin: bin }), /did not complete/);
  assert.equal(calls().filter((x) => x.kind === 'code').length, before);
});

test('firebase-tools with the two-step login (the pinned 15.38): no terminal needed, nothing kept running', async () => {
  const home = tmpDir('fb-home3-');
  const bin = modernFirebase(path.join(ROOT, 'firebase-modern'));
  process.env.GITHUB_ACTIONS = 'true';
  try {
    const s = await fb.startFirebaseLogin({ firebaseHome: home, firebaseBin: bin });
    assert.equal(s.sessionId, 'MOD12');
    const d = await fb.finishFirebaseLogin('MODERN-CODE-123', { firebaseHome: home, firebaseBin: bin });
    assert.equal(d.account, 'modern@example.test');
    const m = calls().filter((x) => x.kind === 'modern');
    assert.deepEqual(m.map((x) => x.args), [['login', '--no-localhost'], ['login', '--no-localhost', 'MODERN-CODE-123']]);
    assert.deepEqual(m.flatMap((x) => x.env), []);
  } finally {
    delete process.env.GITHUB_ACTIONS;
  }
});

// ---------------------------------------------------------------- firebase-tools installed on demand

test('loginFirebaseBin: Kriya’s own firebase first, then the PATH, Homebrew and npm folders; else the bare name', () => {
  const env = { HOME: '/Users/ana', KRIYA_DIR: '/Users/ana/Kriya', PATH: '/usr/bin' } as NodeJS.ProcessEnv;
  const only = (...f: string[]) => (p: string) => f.includes(p);
  assert.equal(fb.managedFirebaseBin(env, 'darwin'), '/Users/ana/Kriya/cli/bin/firebase');
  assert.equal(fb.managedFirebaseBin({ USERPROFILE: 'C:\\Users\\ana' } as NodeJS.ProcessEnv, 'win32'), 'C:\\Users\\ana\\Kriya\\cli\\firebase.cmd');
  assert.equal(fb.loginFirebaseBin(undefined, 'darwin', env, only('/Users/ana/Kriya/cli/bin/firebase', '/opt/homebrew/bin/firebase')), '/Users/ana/Kriya/cli/bin/firebase');
  assert.equal(fb.loginFirebaseBin(undefined, 'darwin', env, only('/opt/homebrew/bin/firebase')), '/opt/homebrew/bin/firebase');
  assert.equal(fb.loginFirebaseBin(undefined, 'linux', env, only('/Users/ana/.npm-global/bin/firebase')), '/Users/ana/.npm-global/bin/firebase');
  assert.equal(fb.loginFirebaseBin(undefined, 'linux', env, only()), 'firebase');
  assert.equal(fb.loginFirebaseBin('/x/firebase', 'linux', env, only()), '/x/firebase');
});

test('canInstallFirebase: Kriya Native (or KRIYA_FIREBASE_AUTO_INSTALL=1), not with UPA_FIREBASE_BIN or a split server', () => {
  assert.equal(fb.canInstallFirebase({ KRIYA_RUNTIME: 'native' } as NodeJS.ProcessEnv), true);
  assert.equal(fb.canInstallFirebase({} as NodeJS.ProcessEnv), false);
  assert.equal(fb.canInstallFirebase({ KRIYA_FIREBASE_AUTO_INSTALL: '1' } as NodeJS.ProcessEnv), true);
  assert.equal(fb.canInstallFirebase({ KRIYA_RUNTIME: 'native', UPA_FIREBASE_BIN: '/f' } as NodeJS.ProcessEnv), false);
  assert.equal(fb.canInstallFirebase({ KRIYA_RUNTIME: 'native', KRIYA_FIREBASE_AUTO_INSTALL: '0' } as NodeJS.ProcessEnv), false);
  process.env.UPA_SESSION_USER = 'someone-else-for-test';
  try {
    assert.equal(fb.canInstallFirebase({ KRIYA_RUNTIME: 'native' } as NodeJS.ProcessEnv), false);
  } finally {
    delete process.env.UPA_SESSION_USER;
  }
});

test('firebaseInstallCmd: pinned firebase-tools into Kriya’s prefix with npm, no shell on POSIX, quoted cmd.exe on Windows', () => {
  assert.deepEqual(fb.firebaseInstallCmd('/K/node/bin/npm', '/Users/ana/Kriya/cli', 'darwin'), {
    file: '/K/node/bin/npm',
    args: ['install', '-g', '--prefix', '/Users/ana/Kriya/cli', '--no-audit', '--no-fund', '--loglevel', 'error', `firebase-tools@${fb.FIREBASE_TOOLS_VERSION}`],
    verbatim: false,
  });
  const w = fb.firebaseInstallCmd('C:\\Program Files\\Kriya One\\node\\npm.cmd', 'C:\\Users\\Ana Lee\\Kriya\\cli', 'win32', { ComSpec: 'cmd.exe' } as NodeJS.ProcessEnv);
  assert.equal(w.file, 'cmd.exe');
  assert.equal(w.args[3], `""C:\\Program Files\\Kriya One\\node\\npm.cmd" install -g --prefix "C:\\Users\\Ana Lee\\Kriya\\cli" --no-audit --no-fund --loglevel error firebase-tools@${fb.FIREBASE_TOOLS_VERSION}"`);
  assert.equal(w.verbatim, true);
});

test('installFirebaseTools (npm mocked): one install at a time, status while it runs, its bin folder put on the PATH', async () => {
  const env = { ...process.env } as NodeJS.ProcessEnv;
  let seen: { file: string; args: string[]; env: Record<string, string> } | null = null;
  let release!: () => void;
  let runs = 0;
  const run = async (file: string, args: string[], o: { env: Record<string, string> }) => {
    runs++;
    seen = { file, args, env: o.env };
    await new Promise<void>((r) => (release = r));
    modernFirebase(fb.managedFirebaseBin(env));
    return { code: 0, out: 'added 600 packages' };
  };
  const a = fb.installFirebaseTools({ npmBin: '/fake/npm', env, run });
  const b = fb.installFirebaseTools({ npmBin: '/fake/npm', env, run });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fb.firebaseInstallStatus().installing, true, 'the card says Preparing Firebase tools…');
  release();
  assert.equal(await a, fb.managedFirebaseBin(env));
  assert.equal(await b, await a);
  assert.equal(runs, 1);
  assert.equal(fb.firebaseInstallStatus().installing, false);
  assert.equal(seen!.file, '/fake/npm');
  assert.ok(seen!.args.includes(`firebase-tools@${fb.FIREBASE_TOOLS_VERSION}`));
  assert.equal(seen!.env.NPM_CONFIG_PREFIX, path.join(process.env.KRIYA_DIR!, 'cli'));
  assert.equal(seen!.env.PATH.split(path.delimiter)[0], NODE_DIR, 'npm (a node script) finds node');
  assert.equal(env.PATH!.split(path.delimiter)[0], fb.managedFirebaseDir(env), 'publish/deploy commands and workers find firebase');
  fs.rmSync(path.join(process.env.KRIYA_DIR!, 'cli'), { recursive: true, force: true });
  await assert.rejects(fb.installFirebaseTools({ npmBin: '/fake/npm', env, run: async () => ({ code: 1, out: 'npm ERR! code ENOTFOUND\nnpm ERR! network request failed' }) }), /couldn’t set up the Firebase tools on this computer \(npm couldn’t reach the internet/);
  assert.match(fb.firebaseInstallStatus().error ?? '', /Firebase tools/);
});

test('no firebase anywhere: Sign in installs Kriya’s own first, then shows the link; without permission to install, the plain message', async () => {
  const home = tmpDir('fb-home4-');
  fs.rmSync(path.join(process.env.KRIYA_DIR!, 'cli'), { recursive: true, force: true });
  // (find: what the server would find; this machine may have a firebase of its own next to node.)
  const none = () => null;
  await assert.rejects(fb.startFirebaseLogin({ firebaseHome: home, find: none }), /requires the Firebase CLI installed on this computer/);
  let installs = 0;
  const s = await fb.startFirebaseLogin({
    firebaseHome: home,
    find: none,
    install: async () => {
      installs++;
      return modernFirebase(fb.managedFirebaseBin());
    },
  });
  assert.equal(installs, 1);
  assert.equal(s.sessionId, 'MOD12');
  assert.equal(fb.loginFirebaseBin(), fb.managedFirebaseBin());
});

test('Windows (no pseudo-terminal): an older firebase that refuses non-interactive login → Kriya’s pinned two-step firebase-tools instead', async () => {
  const home = tmpDir('fb-home5-');
  fs.rmSync(path.join(process.env.KRIYA_DIR!, 'cli'), { recursive: true, force: true });
  // An old global firebase first on the PATH (as %APPDATA%\\npm would be).
  const oldDir = tmpDir('fb-old-');
  legacyFirebase(path.join(oldDir, 'firebase'));
  const savedPath = process.env.PATH;
  process.env.PATH = [oldDir, savedPath].join(path.delimiter);
  try {
    assert.equal(fb.loginFirebaseBin(), path.join(oldDir, 'firebase'));
    let installs = 0;
    const s = await fb.startFirebaseLogin({ firebaseHome: home, platform: 'win32', install: async () => (installs++, modernFirebase(fb.managedFirebaseBin())) });
    assert.equal(installs, 1);
    assert.equal(s.sessionId, 'MOD12', 'the link from the pinned two-step firebase, no terminal needed');
  } finally {
    process.env.PATH = savedPath;
  }
});

// Settings, Firebase / Google on Windows: "spawn EINVAL" (GET /api/one/accounts/firebase gave 500). Node starts no .cmd itself.
test('Windows: the version of firebase.cmd is asked through cmd.exe, and a start that fails is no error of the page', async () => {
  const bin = 'C:\\Users\\Ana Lee\\Kriya\\cli\\firebase.cmd';
  let seen: { file: string; args: string[]; o: { windowsVerbatimArguments?: boolean } } | undefined;
  const exec = (answer: (done: (e: Error | null, out: string) => void) => void) =>
    ((file: string, args: string[], o: object, done: (e: Error | null, out: string) => void) => {
      if (/\.cmd$/i.test(file)) throw Object.assign(new Error('spawn EINVAL'), { code: 'EINVAL' }); // as Node does
      seen = { file, args, o };
      answer(done);
      return {};
    }) as unknown as typeof import('node:child_process').execFile;
  fb._resetCliCache();
  const was = process.env.UPA_FIREBASE_BIN;
  process.env.UPA_FIREBASE_BIN = bin;
  try {
    assert.deepEqual(await fb.checkFirebaseCli(bin, { platform: 'win32', exec: exec((d) => d(null, '15.1.0\r\n')) }), { available: true, version: '15.1.0' });
    assert.match(seen!.file, /cmd\.exe$/i);
    assert.deepEqual(seen!.args, ['/d', '/s', '/c', `""${bin}" --version"`]);
    assert.equal(seen!.o.windowsVerbatimArguments, true);
    fb._resetCliCache();
    assert.deepEqual(await fb.checkFirebaseCli(bin, { platform: 'win32', exec: exec((d) => d(new Error('no'), '')) }), { available: false, version: null });
  } finally {
    fb._resetCliCache();
    if (was === undefined) delete process.env.UPA_FIREBASE_BIN;
    else process.env.UPA_FIREBASE_BIN = was;
  }
});
