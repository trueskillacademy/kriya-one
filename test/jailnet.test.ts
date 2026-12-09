import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// NETOPEN (0.4.17, 9 Dec 2026): commands reach any website. There is no allow-list, no "Extra hosts commands may reach"
// setting and no state/jail-net.json any more (it was JAIL-NET, 0.4.14). server/jailnet.ts only says so for the
// Command jail card; the proxy (jail/proxy.go) keeps refusing the cloud metadata addresses, link-local, other
// sessions' loopback servers (JAIL4) and Kriya's own ports.

const HOME = tmpDir('kriya-jailnet-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
const jailnet = await import('../server/jailnet.ts');
const { oneSetting } = await import('../server/onesettingsreg.ts');
const { jailSection } = await import('../server/master.ts');

test('the Command jail card says commands can reach any website; no list, no extra hosts', () => {
  const v = jailnet.view() as Record<string, unknown>;
  assert.equal(v.open, true);
  assert.equal(v.message, 'Commands can reach any website.');
  for (const k of ['builtIn', 'extra', 'services', 'env']) assert.equal(k in v, false, `${k} is gone`);
});

test('the extra-hosts setting and the server-written list are gone', () => {
  assert.ok(!oneSetting('security.jail.extraHosts'));
  assert.equal('setExtraHosts' in jailnet, false);
  assert.equal('refresh' in jailnet, false);
  assert.equal(fs.existsSync(path.join(HOME, 'state', 'jail-net.json')), false);
});

test('the assistant is told commands reach any website, and not to point at an allow-list or a setting', () => {
  const t = jailSection(true);
  assert.match(t, /any website/);
  assert.doesNotMatch(t, /extraHosts|Extra hosts|403 from the jail|Models & services/);
  assert.match(t, /metadata/);
  assert.equal(jailSection(false), '');
});

test('the jailed session no longer gets a list path or extra hosts', async () => {
  process.env.KRIYA_JAIL_HOSTS = 'old.example';
  const { jailEnv } = await import('../server/jail.ts');
  const env = jailEnv({ cwd: path.join(HOME, 'workspaces', 'j1'), addDirs: [] }, { wanted: true, on: true, abi: 6, network: true, reason: '' });
  assert.equal(env.KRIYA_JAIL_NET_FILE, undefined);
  assert.equal(env.KRIYA_JAIL_HOSTS, undefined);
  delete process.env.KRIYA_JAIL_HOSTS;
});
