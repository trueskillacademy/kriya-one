// NAT-BROWSER1 (0.5.3) · the server side of "if no browser is found, Kriya installs one" (server/browserinstall.ts),
// with a fake installer: the view Setup and /healthz show (ready with which browser, installing, failed with why,
// missing), the verb the tool's first browser_open calls (it answers "installing" when the download takes longer than
// its wait, and the install goes on), and that every install / upgrade path runs the install-if-missing step.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';
import { browserView, installBrowser, installForTool, type Deps } from '../server/browserinstall.ts';
import { VERBS } from '../server/verbs.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KRIYA = { path: '/c/ms-playwright/chromium-1248/chrome-linux-arm64/chrome', kind: 'kriya' as const, name: 'Chromium' };

type FakeDeps = Deps & { calls: number; have: typeof KRIYA | null };
function deps(over: Partial<Deps> = {}): FakeDeps {
  const d: FakeDeps = {
    calls: 0,
    have: null,
    stateDir: tmpDir('kriya-browser1-'),
    find: (): typeof KRIYA | null => d.have,
    install: async () => {
      d.calls++;
      d.have = KRIYA;
    },
    verify: async () => ({ ok: true }),
    ...over,
  };
  return d;
}

test('the view: missing → (install) → ready with which browser; a system browser is shown as such', async () => {
  const d = deps();
  const v0 = browserView(d);
  assert.equal(v0.state, 'missing');
  assert.equal(v0.path, null);
  const r = await installBrowser({ deps: d });
  assert.equal(r.state, 'ready');
  assert.equal(d.calls, 1);
  const v1 = browserView(d);
  assert.equal(v1.state, 'ready');
  assert.equal(v1.label, 'Kriya’s own Chromium');
  assert.equal(v1.kind, 'kriya');
  const sys = deps();
  sys.have = { path: '/usr/bin/google-chrome', kind: 'system', name: 'Google Chrome' } as never;
  assert.equal(browserView(sys).label, 'Google Chrome (installed on this computer)');
});

test('a failed install: the view says failed and why; Retry (force) runs it again', async () => {
  let n = 0;
  const d = deps({ install: async () => { n++; throw new Error('the download failed (exit 1): connect ECONNREFUSED'); } });
  const r = await installBrowser({ deps: d });
  assert.equal(r.state, 'failed');
  const v = browserView(d);
  assert.equal(v.state, 'failed');
  assert.match(v.why!, /ECONNREFUSED/);
  await installBrowser({ deps: d }); // automatic: not again within the pause
  assert.equal(n, 1);
  await installBrowser({ deps: d, force: true });
  assert.equal(n, 2);
});

test('the verb browser_install: for tools only; "installing" when the download outlasts its wait, ready after', async () => {
  const v = VERBS.browser_install;
  assert.ok(v && v.forTools && v.roles.length === 0, 'a tools-only verb');
  let release!: () => void;
  const d = deps();
  d.install = () => new Promise<void>((r) => (release = () => ((d.have = KRIYA), r())));
  const first = await installForTool({ deps: d, waitMs: 30 });
  assert.equal(first.state, 'installing');
  assert.equal(browserView(d).state, 'installing');
  release();
  const done = await installForTool({ deps: d, waitMs: 1000 });
  assert.equal(done.state, 'ready');
});

test('install and upgrade run the install-if-missing step (kriya-native.sh, kriya-native.ps1)', () => {
  const sh = fs.readFileSync(path.join(REPO, 'deploy/one/kriya-native.sh'), 'utf8');
  const fn = (name: string) => sh.slice(sh.indexOf(`${name}() {`), sh.indexOf('\n}\n', sh.indexOf(`${name}() {`)));
  assert.match(fn('cmd_install'), /cmd_start\n\s+ensure_browser\n/);
  assert.match(fn('cmd_restart'), /cmd_start\n\s+ensure_browser\n/);
  assert.match(fn('ensure_browser'), /tools\/web-browser\/bin\/ensure-browser\.mjs" --home "\$INSTDIR\/agent" \|\| warn/);
  // the checkout has CRLF line ends there (.gitattributes eol=crlf, for Windows PowerShell 5.1)
  const ps = fs.readFileSync(path.join(REPO, 'deploy/one/kriya-native.ps1'), 'utf8').replace(/\r\n/g, '\n');
  const block = (k: string) => ps.slice(ps.indexOf(`    '${k}' {`), ps.indexOf(`\n    }\n`, ps.indexOf(`    '${k}' {`)));
  assert.match(block('install'), /Install-KriyaBrowser \$root \$nodeBin \$instDir -Background\n[\s\S]*Invoke-KriyaNative\n\s+Install-KriyaBrowser \$root \$nodeBin \$instDir -Background:\$NoWait/);
  assert.match(block('restart'), /\$Command = 'start'; Invoke-KriyaNative\n\s+Install-KriyaBrowser/);
  assert.ok(fs.existsSync(path.join(REPO, 'tools/web-browser/bin/ensure-browser.mjs')));
});
