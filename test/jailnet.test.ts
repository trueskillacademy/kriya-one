import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// JAIL-NET (0.4.14): the command jail's network list as the server keeps it (server/jailnet.ts). Every ENABLED service
// in Settings → Models & services (any kind) is allowed to commands, exactly its host:port (IP literals and
// host.docker.internal too); a disabled one is not. Settings → Security & logins → Command jail → "Extra hosts commands
// may reach" adds more (the user's field, the assistant only with approval). The server writes the list to
// state/jail-net.json (its own file, read by kriya-jail at every command, jail/policy.go readNetFile), so a change
// applies to the next command. An upgrade from 0.4.13 with services saved needs nothing: the list is written at boot.

const HOME = tmpDir('kriya-jailnet-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
delete process.env.KRIYA_JAIL_HOSTS;
// A 0.4.13 instance: its services file as 0.4.13 wrote it (no jail list anywhere).
const ONE = path.join(HOME, '.one');
fs.mkdirSync(ONE, { recursive: true, mode: 0o700 });
const entry = (id: string, kind: string, url: string, enabled = true) => ({ id, kind, label: kind, url, typed: url, default: true, enabled, health_path: '/health', addedBy: 'user', addedAt: '2026-11-20T10:00:00.000Z' });
fs.writeFileSync(
  path.join(ONE, 'registry.json'),
  JSON.stringify({ version: 1, migrated: true, services: [entry('asr', 'asr', 'http://host.docker.internal:8150'), entry('asr2', 'asr', 'http://192.168.1.15:8197'), entry('llm', 'llm', 'http://10.10.1.2:8260'), entry('img', 'image', 'https://gpu.example.org'), entry('old', 'tts', 'http://192.168.1.40:8000', false)] }),
  { mode: 0o600 },
);

const svc = await import('../server/oneservices.ts');
const { readOwn, writeOwn } = await import('../server/one.ts');
const jailnet = await import('../server/jailnet.ts');
const { oneSetting } = await import('../server/onesettingsreg.ts');
svc.init({ read: readOwn, write: writeOwn, healthMs: 0 });
jailnet.init({ read: readOwn, write: writeOwn, services: svc.list });
svc.onChange(() => jailnet.refresh());

const netFile = path.join(HOME, 'state', 'jail-net.json');
const written = () => JSON.parse(fs.readFileSync(netFile, 'utf8')) as { version: number; hosts: string[] };

test('an upgrade from 0.4.13: the saved services are on the list at boot, with no action; a disabled one is not', () => {
  const w = written();
  assert.equal(w.version, 1);
  for (const h of ['host.docker.internal:8150', '192.168.1.15:8197', '10.10.1.2:8260', 'gpu.example.org:443']) assert.ok(w.hosts.includes(h), `${h} in ${w.hosts}`);
  assert.ok(!w.hosts.includes('192.168.1.40:8000'), 'a disabled service stays refused');
  // The jail reads it as the agent user (state/ is 1775 upa:agent): readable by all, written by the server only.
  assert.equal(fs.statSync(netFile).mode & 0o777, 0o644);
});

test('serviceHosts: exactly host:port, the scheme’s port when none is typed, enabled entries only, no IPv6 or loopback', () => {
  const e = (url: string, enabled = true) => ({ ...entry('x', 'other', url, enabled) }) as never;
  assert.deepEqual(jailnet.serviceHosts([e('http://192.168.1.15:8197/v1'), e('https://api.example.com'), e('http://plain.lan'), e('http://Host.Docker.Internal:8150'), e('http://10.0.0.9:1', false), e('http://[fd00::1]:8000'), e('http://127.0.0.1:11434')]), ['192.168.1.15:8197', 'api.example.com:443', 'plain.lan:80', 'host.docker.internal:8150']);
});

test('the list follows Models & services live: turning a service off or on, adding one', async () => {
  svc.setEnabled('llm', false);
  assert.ok(!written().hosts.includes('10.10.1.2:8260'), 'off: refused at the next command');
  svc.setEnabled('llm', true);
  assert.ok(written().hosts.includes('10.10.1.2:8260'));
  svc.upsert({ kind: 'embedding', url: 'http://192.168.1.77:9001' }, 'user');
  assert.ok(written().hosts.includes('192.168.1.77:9001'));
});

test('Extra hosts commands may reach: the setting round-trips, asks for approval, refuses bad entries', async () => {
  const s = oneSetting('security.jail.extraHosts');
  assert.ok(s, 'registered');
  assert.equal(s!.approval, 'ask');
  assert.equal(s!.category, 'security');
  await s!.set!('192.168.1.20:9000, ollama.lan:11434\n*.internal.example.com');
  assert.deepEqual(await s!.get(), ['192.168.1.20:9000', 'ollama.lan:11434', '*.internal.example.com']);
  for (const h of ['192.168.1.20:9000', 'ollama.lan:11434', '*.internal.example.com']) assert.ok(written().hosts.includes(h));
  assert.deepEqual(readOwn<{ extraHosts: string[] }>('jail.json')?.extraHosts, ['192.168.1.20:9000', 'ollama.lan:11434', '*.internal.example.com'], 'saved per instance');
  for (const bad of ['http://x.example.com/path', '127.0.0.1:7800', 'localhost:3000', '10.0.0.1:99999', 'a b', '[::1]:80', '*', '*.com', 'x;rm -rf']) {
    await assert.rejects(async () => s!.set!(bad), /extra host/i, bad);
  }
  assert.deepEqual(await s!.get(), ['192.168.1.20:9000', 'ollama.lan:11434', '*.internal.example.com'], 'a refused value changes nothing');
  await s!.set!('');
  assert.deepEqual(await s!.get(), []);
});

test('the effective list for the Command jail card: built in, the container’s KRIYA_JAIL_HOSTS, the services, the extra hosts', () => {
  process.env.KRIYA_JAIL_HOSTS = 'pkg.corp.example:8443';
  jailnet.setExtraHosts('192.168.1.20:9000');
  const v = jailnet.view();
  assert.ok(v.services.some((x) => x.host === '192.168.1.15:8197' && x.label), 'services with their names');
  assert.deepEqual(v.extra, ['192.168.1.20:9000']);
  assert.deepEqual(v.env, ['pkg.corp.example:8443']);
  assert.equal(v.full, false);
  assert.ok(Array.isArray(v.builtIn));
  // KRIYA_JAIL_HOSTS keeps working: the jail itself adds it (policy.go), and the file carries only the server's part.
  assert.ok(!written().hosts.includes('pkg.corp.example:8443'));
  process.env.KRIYA_JAIL_NET = 'full';
  assert.equal(jailnet.view().full, true);
  delete process.env.KRIYA_JAIL_NET;
  delete process.env.KRIYA_JAIL_HOSTS;
});

test('the jailed session gets the list’s path (KRIYA_JAIL_NET_FILE)', async () => {
  const { jailEnv } = await import('../server/jail.ts');
  const env = jailEnv({ cwd: path.join(HOME, 'workspaces', 'j1'), addDirs: [] }, { wanted: true, on: true, abi: 6, network: true, reason: '' });
  assert.equal(env.KRIYA_JAIL_NET_FILE, netFile);
});

test('the assistant’s CLAUDE.md says where the jail’s list is, and not to invent settings', async () => {
  const { jailSection } = await import('../server/master.ts');
  const t = jailSection(true);
  assert.match(t, /Settings → Security & logins → Command jail/);
  assert.match(t, /Models & services/);
  assert.match(t, /never invent/i);
  assert.equal(jailSection(false), '');
});
