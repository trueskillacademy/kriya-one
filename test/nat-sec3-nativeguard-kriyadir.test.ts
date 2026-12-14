import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { alwaysBlockedPaths } from '../server/nativeguard.ts';

// NAT-SEC3 follow-up (0.5.2): Kriya Host's guard (host/sandbox.go kriyaInstances) hides the other Kriya One instances
// under ~/Kriya, $KRIYA_DIR and ~/.config/kriya-one/*.dir. The native workers' guard (server/nativeguard.ts) searched
// only ~/Kriya and the .dir files: an instance kept under KRIYA_DIR (a `--data` folder, e.g. /srv/kriya) stayed
// readable to a native worker of another instance. It also counts an instance as one when only `.one` exists yet
// (a fresh instance), as the Go guard does.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-sec3-kd-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const mk = (...p: string[]) => fs.mkdirSync(path.join(...p), { recursive: true });

test('instances under $KRIYA_DIR are hidden from native workers (both layouts, a fresh one with only .one too)', () => {
  const home = path.join(tmp, 'home');
  const kd = path.join(tmp, 'srv', 'kriya'); // KRIYA_DIR outside the home folder
  mk(home);
  // The worker's own instance lives elsewhere.
  const agent = path.join(home, 'Kriya', 'mine', 'agent');
  mk(agent, 'state');
  // Another instance under KRIYA_DIR: native 0.5 layout.
  mk(kd, 'other', 'agent', 'state');
  fs.writeFileSync(path.join(kd, 'other', 'kriya-one.env'), 'KRIYA_RUNTIME=native\n');
  // A fresh one there with only agent/.one, and an older one with data/.one.
  mk(kd, 'fresh', 'agent', '.one');
  mk(kd, 'old', 'data', '.one');
  // Not an instance: a plain folder (stays visible).
  mk(kd, 'shared', 'notes');

  const blocked = alwaysBlockedPaths({ HOME: home, KRIYA_DIR: kd }, 'linux', agent);
  for (const must of [
    path.join(kd, 'other', 'kriya-one.env'),
    path.join(kd, 'other', 'agent', '.one'),
    path.join(kd, 'other', 'agent', 'state'),
    path.join(kd, 'other', 'agent', 'tool-data'),
    path.join(kd, 'other', 'agent', '.provision'),
    path.join(kd, 'fresh', 'agent', '.one'),
    path.join(kd, 'fresh', 'agent', 'state'),
    path.join(kd, 'old', 'data', '.one'),
    path.join(kd, 'old', 'data', 'state'),
    path.join(kd, 'vscode', 'data'),
  ]) {
    assert.ok(blocked.includes(must), `expected ${must} hidden`);
  }
  assert.ok(!blocked.some((b) => b.startsWith(path.join(kd, 'shared'))), 'a folder that is no instance stays visible');
});

test('a relative or empty KRIYA_DIR adds nothing; ~/Kriya is still searched', () => {
  const home = path.join(tmp, 'home2');
  mk(home, 'Kriya', 'one', 'agent', '.one');
  const agent = path.join(tmp, 'elsewhere', 'agent');
  for (const KRIYA_DIR of ['', 'relative/kriya']) {
    const blocked = alwaysBlockedPaths({ HOME: home, KRIYA_DIR }, 'linux', agent);
    assert.ok(blocked.includes(path.join(home, 'Kriya', 'one', 'agent', '.one')), `KRIYA_DIR=${JSON.stringify(KRIYA_DIR)}`);
    assert.ok(!blocked.some((b) => b.includes('relative') && /kriya-one\.env$|\.one$/.test(b)), 'a relative KRIYA_DIR is not searched for instances');
  }
});
