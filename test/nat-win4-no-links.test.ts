import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-WIN4 · On oldwindows (Windows 10 19045, 0.5.0+ba9d6d0, the NAT-WIN3 fix in: "native guard self-check: ok") the
// founder's first Antigravity turn ended with (test/fixtures/oldwindows-win4/chat-turn-ended.jsonl, verbatim):
//   The turn ended early: Antigravity: Wraps: (3) The path cannot be traversed because it contains an untrusted mount
//   point. … Failed to start: open C:\Users\Admin\Kriya\assistant\agent\state\sessions\master\agy\.gemini\
//   antigravity-cli\installation_id: The path cannot be traversed because it contains an untrusted mount point..
// and the start-up probe said "agy unknown" (fixtures/oldwindows-win4/server-log.txt). That is Windows'
// ERROR_UNTRUSTED_MOUNT_POINT (448; NTSTATUS 0xC00004BE): agy runs under kriya-win-guard (the engine role: restricted token + Job Object), and the session
// HOME's .gemini\antigravity-cli was an NTFS junction (agy.ts linkAgyHome: symlinkSync(…, 'junction') on win32)
// made by the server under the user's medium-integrity token: an untrusted mount point the guarded agy may not cross.
//
// Linux has no RedirectionGuard, so the simulation is: the Windows code path (platform 'win32' injected) runs against
// an fs that throws on any link creation (symlinkSync, linkSync), and the result is walked with lstat for links.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = path.join(REPO, 'test', 'fixtures', 'oldwindows-win4');
const ROOT = tmpDir('upa-nat-win4-');
process.env.UPA_HOME = path.join(ROOT, 'agent');
process.env.KRIYA_RUNTIME = 'native';
fs.mkdirSync(path.join(process.env.UPA_HOME, 'state'), { recursive: true });

const agy = await import('../server/agy.ts');
const nolinks = await import('../server/nolinks.ts');
const skills = await import('../server/skills.ts');
const { paths } = await import('../server/config.ts');
const { homeLinkSelfCheck } = await import('../server/guardinvariant.ts');
const engineconf = await import('../server/engineconf.ts');

/** RedirectionGuard on Linux: an fs on which making a link of any kind is the failure under test. */
function noLinkFs() {
  const made: string[] = [];
  const spy = new Proxy(fs, {
    get(t, k: string) {
      if (k === 'symlinkSync' || k === 'linkSync' || k === 'symlink' || k === 'link') {
        return (...a: unknown[]) => {
          made.push(`${k}(${a.map(String).join(', ')})`);
          throw Object.assign(new Error(`the path cannot be traversed because it contains an untrusted mount point (${k} on the win32 path)`), { code: 'EUNTRUSTED' });
        };
      }
      return (t as unknown as Record<string, unknown>)[k];
    },
  }) as typeof fs;
  return { spy, made };
}

/** A real home laid out as agy 1.5.x leaves it on Windows (file store: NAT-AGY2), plus what else a profile holds. */
function realHome(name: string) {
  const h = path.join(ROOT, name);
  const a = path.join(h, '.gemini', 'antigravity-cli');
  fs.mkdirSync(path.join(a, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(a, 'builtin', 'skills'), { recursive: true });
  fs.mkdirSync(path.join(h, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(h, 'Documents'), { recursive: true });
  fs.mkdirSync(path.join(h, '.ssh'), { recursive: true });
  fs.writeFileSync(path.join(a, 'antigravity-oauth-token'), 'token-v1');
  fs.writeFileSync(path.join(a, 'installation_id'), 'b1e5d3c0-install');
  fs.writeFileSync(path.join(a, 'antigravity-csrf-token'), 'per-run');
  fs.writeFileSync(path.join(a, 'conversations', 'c-1.pb'), 'the user’s own conversation');
  fs.writeFileSync(path.join(h, '.gemini', 'settings.json'), '{"theme":"dark"}');
  fs.writeFileSync(path.join(h, '.gemini', 'GEMINI.md'), 'the user’s own rules');
  fs.writeFileSync(path.join(h, '.gemini', 'oauth_creds.json'), 'the gemini CLI’s, not agy’s');
  fs.writeFileSync(path.join(h, '.gemini', 'config', 'mcp_config.json'), '{"user":"own"}');
  fs.writeFileSync(path.join(h, '.gitconfig'), '[user]\n\tname = Admin\n');
  fs.writeFileSync(path.join(h, 'Documents', 'x.txt'), 'private');
  return { home: h, auth: a, token: path.join(a, 'antigravity-oauth-token') };
}

const token = (home: string) => path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
const read = (f: string) => fs.readFileSync(f, 'utf8');
const older = (f: string, s = 60) => {
  const t = new Date(Date.now() - s * 1000);
  fs.utimesSync(f, t, t);
};

describe('NAT-WIN4: on Windows a guarded engine never has to cross a junction or symlink', () => {
  test('the real oldwindows failure: agy opened installation_id through the session HOME’s junction', () => {
    const line = JSON.parse(read(path.join(FIX, 'chat-turn-ended.jsonl'))) as { text: string };
    assert.match(line.text, /untrusted mount point/);
    assert.match(line.text, /state\\sessions\\master\\agy\\\.gemini\\antigravity-cli\\installation_id/);
    assert.match(read(path.join(FIX, 'server-log.txt')), /native guard on \(appcontainer, job-object=on, restricted-token=on\)/);
    assert.match(read(path.join(FIX, 'server-log.txt')), /agy unknown/);
  });

  test('win32: the agy session HOME is made with no link at all; agy’s sign-in, identity and settings are copies', () => {
    const r = realHome('real-a');
    const home = path.join(paths.session('master'), 'agy');
    const { spy, made } = noLinkFs();
    agy.prepareAgyHome(r.home, home, 'win32', spy);
    assert.deepEqual(made, [], 'no symlink or junction is made on the Windows path');
    assert.deepEqual(nolinks.findLinks(home), []);
    // The exact path agy opened on oldwindows: every component a real folder or file, none a reparse point.
    let p = home;
    for (const c of ['.gemini', 'antigravity-cli', 'installation_id']) {
      p = path.join(p, c);
      assert.ok(!fs.lstatSync(p).isSymbolicLink(), `${p} is no link`);
    }
    assert.equal(read(p), 'b1e5d3c0-install');
    assert.equal(read(token(home)), 'token-v1', 'the sign-in (AGY_CLI_FORCE_FILE_TOKEN_STORAGE’s file)');
    assert.equal(read(path.join(home, '.gemini', 'settings.json')), '{"theme":"dark"}');
    assert.equal(read(path.join(home, '.gitconfig')), '[user]\n\tname = Admin\n');
    assert.ok(fs.statSync(path.join(home, '.gemini', 'config')).isDirectory());
    // Only those: not the conversations (each session keeps its own), not a run's csrf token, not the user's rules,
    // not the Gemini CLI's credentials, not the rest of the profile.
    for (const n of [['.gemini', 'antigravity-cli', 'conversations', 'c-1.pb'], ['.gemini', 'antigravity-cli', 'antigravity-csrf-token'], ['.gemini', 'GEMINI.md'], ['.gemini', 'oauth_creds.json'], ['.gemini', 'config', 'mcp_config.json'], ['Documents'], ['.ssh']]) {
      assert.ok(!fs.existsSync(path.join(home, ...n)), n.join('/'));
    }
    // Twice is fine, and still no link.
    agy.prepareAgyHome(r.home, home, 'win32', spy);
    assert.deepEqual(made, []);
  });

  test('macOS and Linux keep the links (the real ~/.gemini/antigravity-cli, shared conversations)', () => {
    const r = realHome('real-posix');
    const home = path.join(paths.session('w-posix'), 'agy');
    agy.prepareAgyHome(r.home, home, 'linux');
    assert.equal(fs.readlinkSync(path.join(home, '.gemini', 'antigravity-cli')), r.auth);
  });

  test('NAT-AGY6 parity on win32: the probe HOME and every session HOME hold the very same sign-in, through sign-out and sign-in', () => {
    const r = realHome('real-parity');
    const probe = path.join(paths.session('.agy-probe'), 'agy');
    const master = path.join(paths.session('master'), 'agy');
    const worker = path.join(paths.session('w-1'), 'agy');
    for (const h of [probe, master, worker]) agy.prepareAgyHome(r.home, h, 'win32');
    for (const h of [probe, master, worker]) assert.equal(read(token(h)), 'token-v1', h);
    // Sign out (Kriya removes agy's token files in the real home): no copy keeps a session signed in.
    fs.rmSync(r.token);
    for (const h of [probe, master, worker]) agy.prepareAgyHome(r.home, h, 'win32');
    for (const h of [probe, master, worker]) assert.ok(!fs.existsSync(token(h)), `${h} signed out too`);
    // Sign in again: every HOME gets the new one.
    fs.writeFileSync(r.token, 'token-v2');
    for (const h of [probe, master, worker]) agy.prepareAgyHome(r.home, h, 'win32');
    for (const h of [probe, master, worker]) assert.equal(read(token(h)), 'token-v2');
    // The probe launch builds its HOME the session’s way (the HOME its env names is the one prepared).
    const l = agy.agyProbe('agy', ['models'], r.home);
    assert.equal(l.env.HOME, probe);
  });

  test('a token agy refreshed in a session goes back to the real file (the next probe and session see it); never after a sign-out', () => {
    const r = realHome('real-refresh');
    const master = path.join(paths.session('master-r'), 'agy');
    const probe = path.join(paths.session('.agy-probe-r'), 'agy');
    agy.prepareAgyHome(r.home, master, 'win32');
    older(r.token, 120);
    older(token(master), 120);
    fs.writeFileSync(token(master), 'token-refreshed'); // agy rewrote its copy during the turn
    assert.equal(agy.syncAgyHomeBack(r.home, master, 'win32'), true);
    assert.equal(read(r.token), 'token-refreshed');
    agy.prepareAgyHome(r.home, probe, 'win32');
    assert.equal(read(token(probe)), 'token-refreshed');
    // Signed out while a turn ran: the session's refresh does not sign the user back in.
    fs.rmSync(r.token);
    fs.writeFileSync(token(master), 'token-refreshed-again');
    assert.equal(agy.syncAgyHomeBack(r.home, master, 'win32'), false);
    assert.ok(!fs.existsSync(r.token));
    // Nothing goes back on macOS / Linux (the session's file is the real one, linked).
    assert.equal(agy.syncAgyHomeBack(r.home, master, 'linux'), false);
  });

  test('installation_id first made in a session becomes the shared one; an existing one is never replaced', () => {
    const r = realHome('real-install');
    fs.rmSync(path.join(r.auth, 'installation_id'));
    const h = path.join(paths.session('w-inst'), 'agy');
    agy.prepareAgyHome(r.home, h, 'win32');
    fs.writeFileSync(path.join(h, '.gemini', 'antigravity-cli', 'installation_id'), 'made-by-agy');
    agy.syncAgyHomeBack(r.home, h, 'win32');
    assert.equal(read(path.join(r.auth, 'installation_id')), 'made-by-agy');
    fs.writeFileSync(path.join(h, '.gemini', 'antigravity-cli', 'installation_id'), 'another');
    agy.syncAgyHomeBack(r.home, h, 'win32');
    assert.equal(read(path.join(r.auth, 'installation_id')), 'made-by-agy');
  });

  test('a session HOME from 0.5.0 (junctions to the real profile) is cleaned: the links go, never what they point at', () => {
    const r = realHome('real-legacy');
    const home = path.join(paths.session('master-legacy'), 'agy');
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
    fs.writeFileSync(path.join(home, '.gemini', 'GEMINI.md'), 'worker rules');
    // What 0.5.0's linkAgyHome left (junctions on Windows; directory symlinks stand in for them here).
    fs.symlinkSync(r.auth, path.join(home, '.gemini', 'antigravity-cli'));
    fs.symlinkSync(path.join(r.home, 'Documents'), path.join(home, 'Documents'));
    fs.symlinkSync(path.join(r.home, '.ssh'), path.join(home, '.ssh'));
    fs.symlinkSync(path.join(r.home, '.gitconfig'), path.join(home, '.gitconfig'));
    agy.prepareAgyHome(r.home, home, 'win32');
    assert.deepEqual(nolinks.findLinks(home), []);
    assert.ok(!fs.existsSync(path.join(home, 'Documents')) && !fs.existsSync(path.join(home, '.ssh')));
    assert.equal(read(path.join(home, '.gemini', 'GEMINI.md')), 'worker rules', 'the session’s own files stay');
    assert.equal(read(token(home)), 'token-v1');
    // The real profile is untouched.
    assert.equal(read(path.join(r.auth, 'conversations', 'c-1.pb')), 'the user’s own conversation');
    assert.equal(read(path.join(r.home, 'Documents', 'x.txt')), 'private');
    assert.equal(read(r.token), 'token-v1');
    assert.equal(read(path.join(r.home, '.gitconfig')), '[user]\n\tname = Admin\n');
  });

  test('JAIL2 on Windows: a session HOME is the server’s (no uids there), so it is no longer moved aside every turn', () => {
    // oldwindows server.log, a fresh 0.5.0 install (nothing from before 0.4.14): the master's HOME was moved aside on its
    // first turn, and would be on every turn (Windows: getuid undefined, stat uid 0). Its conversations live there now.
    assert.match(read(path.join(FIX, 'server-log.txt')), /agy master: its session home from before 0\.4\.14 was moved aside \(JAIL2\)/);
    const dir = paths.session('w-jail2');
    const home = path.join(dir, 'agy');
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli', 'conversations'), { recursive: true });
    fs.writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'conversations', 'c-9.pb'), 'turn 1');
    assert.equal(engineconf.ownedByServer(home, undefined), true, 'no getuid (Windows): the server’s');
    assert.equal(engineconf.lockAgyHome(dir, { ours: (p) => engineconf.ownedByServer(p, undefined) }), false);
    assert.equal(read(path.join(home, '.gemini', 'antigravity-cli', 'conversations', 'c-9.pb')), 'turn 1', 'the conversation stays for --conversation');
    // Where there are uids, someone else's HOME still goes aside (JAIL2 as before).
    assert.equal(engineconf.ownedByServer(home, () => 4242), false);
    assert.equal(engineconf.ownedByServer(path.join(ROOT, 'missing'), undefined), false);
  });

  test('Codex on win32: auth.json is copied into CODEX_HOME, never linked; a refresh goes back only while signed in', () => {
    const d = path.join(ROOT, 'codex');
    const src = path.join(d, 'real', 'auth.json');
    const dst = path.join(d, 'session', 'auth.json');
    fs.mkdirSync(path.dirname(src), { recursive: true });
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(src, '{"tokens":"v1"}');
    const { spy, made } = noLinkFs();
    assert.equal(nolinks.placeSignInFile(src, dst, 'win32', spy), 'copy');
    assert.deepEqual(made, []);
    assert.ok(!fs.lstatSync(dst).isSymbolicLink());
    assert.equal(read(dst), '{"tokens":"v1"}');
    // A link left by an older start is replaced by the copy, its target untouched.
    fs.rmSync(dst);
    fs.symlinkSync(src, dst);
    assert.equal(nolinks.placeSignInFile(src, dst, 'win32', spy), 'copy');
    assert.ok(!fs.lstatSync(dst).isSymbolicLink());
    assert.equal(read(src), '{"tokens":"v1"}');
    older(src, 120);
    fs.writeFileSync(dst, '{"tokens":"v2"}');
    assert.equal(nolinks.syncFileBack(dst, src), true);
    assert.equal(read(src), '{"tokens":"v2"}');
    fs.rmSync(src);
    fs.writeFileSync(dst, '{"tokens":"v3"}');
    assert.equal(nolinks.syncFileBack(dst, src), false, 'signed out meanwhile: not signed back in');
    assert.ok(!fs.existsSync(src));
    // No sign-in: nothing placed, and a stale copy goes.
    assert.equal(nolinks.placeSignInFile(src, dst, 'win32'), 'none');
    assert.ok(!fs.existsSync(dst));
    // Elsewhere still the link.
    fs.writeFileSync(src, '{"tokens":"v4"}');
    assert.equal(nolinks.placeSignInFile(src, dst, 'linux'), 'link');
    assert.equal(fs.readlinkSync(dst), src);
  });

  test('skills on win32 (Claude Code’s --plugin-dir, Codex’s .agents/skills) are copies, not junctions', () => {
    const name = 'nat-win4-skill';
    const sk = path.join(paths.skills, name);
    fs.mkdirSync(path.join(sk, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(sk, 'SKILL.md'), '---\nname: nat-win4-skill\ndescription: x\n---\nv1\n');
    fs.writeFileSync(path.join(sk, 'scripts', 'run.ps1'), 'Write-Output 1');
    const dir = path.join(ROOT, 'plugin', 'skills');
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(sk, path.join(dir, name)); // what 0.5.0 made (a junction)
    fs.mkdirSync(path.join(dir, 'gone-skill'));
    skills.linkSkills(dir, [name], true);
    assert.deepEqual(nolinks.findLinks(dir), []);
    assert.equal(read(path.join(dir, name, 'SKILL.md')), read(path.join(sk, 'SKILL.md')));
    assert.equal(read(path.join(dir, name, 'scripts', 'run.ps1')), 'Write-Output 1');
    assert.ok(!fs.existsSync(path.join(dir, 'gone-skill')));
    assert.ok(fs.existsSync(path.join(sk, 'SKILL.md')), 'the skill itself is untouched');
    // An edited skill is copied again.
    fs.writeFileSync(path.join(sk, 'SKILL.md'), '---\nname: nat-win4-skill\ndescription: x\n---\nv2\n');
    skills.linkSkills(dir, [name], true);
    assert.match(read(path.join(dir, name, 'SKILL.md')), /v2/);
  });

  test('the start-up self-check: legacy links in session HOMEs are removed, any that remain are said loudly', () => {
    const r = realHome('real-check');
    const old = path.join(paths.session('w-old'), 'agy');
    fs.mkdirSync(path.join(old, '.gemini'), { recursive: true });
    fs.symlinkSync(r.auth, path.join(old, '.gemini', 'antigravity-cli'));
    const lines: string[] = [];
    const out = homeLinkSelfCheck({ platform: 'win32', prepare: () => agy.prepareAgyHome(r.home, path.join(paths.session('.agy-probe'), 'agy'), 'win32'), log: (l) => lines.push(l) });
    assert.deepEqual(out, [], lines.join('\n'));
    assert.ok(!fs.lstatSync(path.join(old, '.gemini', 'antigravity-cli'), { throwIfNoEntry: false })?.isSymbolicLink());
    assert.ok(lines.some((l) => /removed \d+ link.*w-old[\\/]agy[\\/]\.gemini[\\/]antigravity-cli/.test(l)), lines.join('\n'));
    assert.ok(lines.some((l) => /home check: ok/.test(l)), lines.join('\n'));
    // A link it can't remove (here: one in the skills folder, which the self-check only reads) is loud.
    const sd = path.join(paths.skillsPlugin, 'skills');
    fs.mkdirSync(sd, { recursive: true });
    fs.symlinkSync(r.auth, path.join(sd, 'stray'));
    const loud: string[] = [];
    const bad = homeLinkSelfCheck({ platform: 'win32', log: (l) => loud.push(l) });
    assert.equal(bad.length, 1);
    assert.match(loud.join('\n'), /!!! .*NAT-WIN4.*stray/s);
    fs.rmSync(path.join(sd, 'stray'));
    // Not Windows: nothing to check (links are how macOS and Linux share the sign-in).
    assert.deepEqual(homeLinkSelfCheck({ platform: 'linux', log: () => {} }), []);
  });
});
