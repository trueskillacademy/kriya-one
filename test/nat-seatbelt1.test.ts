// NAT-SEATBELT1: inside the macOS Seatbelt guard a guarded `git` exited 128 ("unable to access '~/.gitconfig':
// Operation not permitted") because the profile's (deny default) also denied reading the user's git config. The
// profile now allows exactly a read of ~/.gitconfig, ~/.config/git/config and ~/.config/git/ignore (as literals: never their folders,
// never a write), while every git secret (~/.git-credentials, ~/.config/git/credentials, …) stays denied.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as ng from '../server/nativeguard.ts';

const { buildSeatbeltProfile, resolveNativeGuardPlan, sbplQuote } = ng;

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nat-seatbelt1-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function planFor(home: string) {
  const agent = path.join(home, 'Kriya', 'assistant', 'agent');
  const work = path.join(home, 'Projects', 'app');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(path.join(agent, 'state'), { recursive: true });
  return resolveNativeGuardPlan({ id: 'w-git', cwd: work }, {}, { HOME: home, PATH: process.env.PATH }, 'darwin', agent, REPO);
}

const readOnlyLiteral = (p: string) => `(literal ${sbplQuote(p)})`;
// The profile lists both spellings of a path under /tmp, /var, /etc (macOS: /private/tmp …), like every other rule, in
// both directions: os.tmpdir() on a Mac is realpath'd to /private/var/folders/…, and the product adds /var/folders/…
// (0.5.7 Mac gate: the one-way helper failed 2/5 there).
const variants = (p: string) => {
  const m = /^(\/private)?\/(tmp|var|etc)(\/|$)/.exec(p);
  if (!m) return [p];
  return m[1] ? [p, p.slice('/private'.length)] : [p, `/private${p}`];
};
const literals = (...ps: string[]) => ps.flatMap(variants).map(readOnlyLiteral).join(' ');

describe('NAT-SEATBELT1: Seatbelt lets a guarded git read the user git config (and nothing more)', () => {
  test('the git config file list is exactly ~/.gitconfig, ~/.config/git/config and ~/.config/git/ignore', () => {
    // ignore: 0.5.7 Mac gate, `git status` warned it could not read ~/.config/git/ignore (read-only literal, like the rest).
    assert.deepEqual([...((ng as Record<string, unknown>).SEATBELT_GIT_CONFIG_FILES as string[] ?? [])], ['.gitconfig', '.config/git/config', '.config/git/ignore']);
  });

  test('the variants helper mirrors the product: both spellings, either way round', () => {
    assert.deepEqual(variants('/var/folders/x'), ['/var/folders/x', '/private/var/folders/x']);
    assert.deepEqual(variants('/private/var/folders/x'), ['/private/var/folders/x', '/var/folders/x']);
    assert.deepEqual(variants('/Users/a/.gitconfig'), ['/Users/a/.gitconfig']);
  });

  test('profile allows file-read* of exactly the git config literals, never write, never their folders', () => {
    const home = path.join(tmp, 'home1');
    fs.mkdirSync(path.join(home, '.config', 'git'), { recursive: true });
    fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = T\n');
    const profile = buildSeatbeltProfile(planFor(home));
    const lines = profile.split('\n');
    const gc = path.join(home, '.gitconfig');
    const xdg = path.join(home, '.config', 'git', 'config');
    const ign = path.join(home, '.config', 'git', 'ignore');

    const allowLine = lines.find((l) => l.startsWith('(allow file-read* ') && l.includes(readOnlyLiteral(gc)));
    assert.ok(allowLine, `expected a read allow for ${gc}\n${profile}`);
    assert.equal(allowLine, `(allow file-read* ${literals(gc, xdg, ign)})`, 'exactly the three literals, read-only');

    // Nothing broader: no write on them, no subpath of home / ~/.config / ~/.config/git.
    for (const p of [gc, xdg, ign]) {
      assert.ok(!lines.some((l) => l.includes('file-write') && l.includes(sbplQuote(p))), `no write rule on ${p}`);
    }
    for (const dir of [home, path.join(home, '.config'), path.join(home, '.config', 'git')]) {
      assert.ok(!profile.includes(`(subpath ${sbplQuote(dir)})`), `no subpath grant on ${dir}`);
    }

    // The git secrets stay denied, and the deny comes after the allow (SBPL: the last matching rule wins).
    const allowIdx = lines.indexOf(allowLine);
    for (const secret of ['.git-credentials', '.config/git/credentials', '.cache/git/credential', '.git-credential-cache', '.netrc']) {
      const deny = `(deny file-read* file-write* (subpath ${sbplQuote(path.join(home, secret))}))`;
      const denyIdx = lines.indexOf(deny);
      assert.ok(denyIdx > allowIdx, `${secret} must stay denied after the git config allow`);
    }
  });

  test('a symlinked ~/.gitconfig (dotfiles repo) also allows exactly its target file, not the dotfiles folder', () => {
    const home = path.join(tmp, 'home2');
    const dots = path.join(home, 'dotfiles');
    fs.mkdirSync(dots, { recursive: true });
    fs.writeFileSync(path.join(dots, 'gitconfig'), '[core]\n');
    fs.writeFileSync(path.join(dots, 'other-secret'), 'x');
    fs.symlinkSync(path.join(dots, 'gitconfig'), path.join(home, '.gitconfig'));
    const profile = buildSeatbeltProfile(planFor(home));
    assert.ok(profile.includes(readOnlyLiteral(path.join(dots, 'gitconfig'))), 'target file readable');
    assert.ok(!profile.includes(`(subpath ${sbplQuote(dots)})`), 'not the dotfiles folder');
    assert.ok(!profile.includes(sbplQuote(path.join(dots, 'other-secret'))));
  });

  test('a ~/.gitconfig symlinked into a blocked secret folder is not allowed through the link', () => {
    const home = path.join(tmp, 'home3');
    fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
    fs.writeFileSync(path.join(home, '.ssh', 'id_ed25519'), 'PRIVATE');
    fs.symlinkSync(path.join(home, '.ssh', 'id_ed25519'), path.join(home, '.gitconfig'));
    const profile = buildSeatbeltProfile(planFor(home));
    assert.ok(!profile.includes(readOnlyLiteral(path.join(home, '.ssh', 'id_ed25519'))), 'never allow a blocked target');
  });

  test('profile from options (no plan) has the same read-only git config allow', () => {
    const home = path.join(tmp, 'home4');
    const work = path.join(home, 'w');
    fs.mkdirSync(work, { recursive: true });
    const profile = buildSeatbeltProfile({ cwd: work, home, agentHome: path.join(home, 'Kriya', 'a', 'agent'), env: { HOME: home } });
    assert.ok(profile.includes(`(allow file-read* ${literals(path.join(home, '.gitconfig'), path.join(home, '.config', 'git', 'config'), path.join(home, '.config', 'git', 'ignore'))})`));
  });
});
