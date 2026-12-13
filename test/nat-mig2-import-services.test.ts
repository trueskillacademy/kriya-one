// NAT-MIG2: moving to 0.5, a services.json copied from 0.4 was reset to {} (0.5's real store is .one/registry.json,
// and services.json is written from it). Now its services join the registry: at the server's start (services.json, or
// services-import.json left by `kriya-native.sh import-services` while it was stopped), through the local command
// (kriya-one services import), and from a backup's .one/services.json.
// test/fixtures/nat-mig2-services-0.4.19.json is the file Kriya One 0.4.19 writes (its own oneservices.ts
// servicesJson, in the container: localhost → host.docker.internal), with fixture tokens.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const OLD = JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'nat-mig2-services-0.4.19.json'), 'utf8'));
const svc = await import('../server/oneservices.ts');
const eff = (typed: string) => {
  const u = new URL(typed.trim());
  if (['host.docker.internal', 'host.containers.internal', 'gateway.docker.internal'].includes(u.hostname)) u.hostname = '127.0.0.1';
  return u.toString().replace(/\/+$/, '');
};

function boot(files: Map<string, unknown>) {
  let applied = 0;
  svc.init({
    read: <T>(n: string) => (files.has(n) ? (JSON.parse(JSON.stringify(files.get(n))) as T) : null),
    write: (n, d) => void files.set(n, JSON.parse(JSON.stringify(d))),
    remove: (n) => void files.delete(n),
    effectiveUrl: eff,
    apply: () => void applied++,
    healthMs: 0,
  });
  return { applied: () => applied };
}

test('a 0.4 services.json next to an empty registry: its services join the registry at start (not reset to {})', () => {
  const files = new Map<string, unknown>([['services.json', OLD]]);
  const b = boot(files);
  const reg = files.get('registry.json') as { services: { id: string; kind: string; url: string; typed: string; token?: string; model?: string; voice?: string; default: boolean }[] };
  assert.deepEqual(reg.services.map((s) => s.id).sort(), ['asr', 'embedding', 'image', 'llm', 'tts']);
  const by = Object.fromEntries(reg.services.map((s) => [s.id, s]));
  // Docker's name for this computer is this computer natively.
  assert.equal(by.asr!.url, 'http://127.0.0.1:8178');
  assert.equal(by.llm!.url, 'http://127.0.0.1:11434');
  assert.equal(by.tts!.url, 'http://192.0.2.20:8880');
  assert.equal(by.tts!.token, 'tts-token-fixture-0001', 'the token comes along');
  assert.equal(by.tts!.voice, 'af_heart');
  assert.equal(by.llm!.model, 'qwen3-coder:30b');
  assert.ok(reg.services.every((s) => s.default));
  assert.equal(b.applied(), 0, 'nothing applied during init (one.ts applies right after)');
  // What one.ts then writes as services.json has them all.
  assert.deepEqual(Object.keys(svc.servicesJson(true).services).sort(), ['asr', 'embedding', 'image', 'llm', 'tts']);
  svc.stop();
});

test('the next start imports nothing again; a service removed in Settings does not come back', () => {
  const files = new Map<string, unknown>([['services.json', OLD]]);
  boot(files);
  files.set('services.json', svc.servicesJson(true));
  boot(files);
  assert.equal((files.get('registry.json') as { services: unknown[] }).services.length, 5);
  svc.remove('image');
  files.set('services.json', svc.servicesJson(true)); // one.ts applyVoice after the change
  boot(files);
  assert.equal(svc.get('image'), null);
  svc.stop();
});

test('kriya-one services import into a registry that has services: new ones added, the same address left, no default taken', () => {
  const files = new Map<string, unknown>();
  boot(files);
  svc.upsert({ url: 'http://localhost:9000', kind: 'asr', label: 'My ASR' }, 'user');
  svc.upsert({ url: 'http://127.0.0.1:11434', kind: 'llm', label: 'Ollama here' }, 'user');
  const r = svc.importServices(OLD);
  assert.deepEqual(r.present, ['llm']);
  assert.deepEqual(r.added.sort(), ['asr-2', 'embedding', 'image', 'tts']);
  assert.deepEqual(r.skipped, []);
  assert.equal(svc.defaultOf('asr')!.label, 'My ASR', 'the default chosen here stays');
  assert.equal(svc.get('llm')!.label, 'Ollama here');
  assert.deepEqual(svc.importServices(OLD).added, [], 'idempotent');
  svc.stop();
});

test('a registry.json (0.4 had one too) is taken; a broken entry is skipped with why; not a services.json is refused', () => {
  const files = new Map<string, unknown>();
  boot(files);
  const r = svc.importServices({ services: [{ id: 'tts', kind: 'tts', url: 'http://host.docker.internal:8880', typed: 'http://localhost:8880' }, { id: 'bad', kind: 'nope', url: 'http://x' }, { id: 'ftp', kind: 'asr', url: 'ftp://x' }] });
  assert.deepEqual(r.added, ['tts']);
  assert.equal(svc.get('tts')!.url, 'http://localhost:8880', 'the address as typed (registry.json keeps it)');
  assert.deepEqual(r.skipped.map((k) => k.id), ['bad', 'ftp']);
  assert.throws(() => svc.importServices({ hello: 1 }), /not a services\.json/);
  svc.stop();
});

test('services-import.json (kriya-native.sh import-services while stopped) is imported at start, then removed', () => {
  const files = new Map<string, unknown>([[svc.IMPORT_FILE, OLD], ['services.json', { services: {} }]]);
  boot(files);
  assert.equal(files.has(svc.IMPORT_FILE), false);
  assert.equal((files.get('registry.json') as { services: unknown[] }).services.length, 5);
  svc.stop();
});

test('kriya-native.sh import-services FILE: a stopped instance gets .one/services-import.json (0600); not a services.json is refused', () => {
  const kdir = tmpDir('kriya-mig2-');
  const old = path.join(kdir, 'old-services.json');
  fs.writeFileSync(old, JSON.stringify(OLD));
  const sh = (...a: string[]) => spawnSync('sh', [path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), ...a], { encoding: 'utf8', env: { ...process.env, KRIYA_NO_NODE_DOWNLOAD: '1' } });
  const r = sh('import-services', old, '--name', 'moved', '--data', kdir, '--app-root', REPO, '--port', '29871');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /not running: its services are imported when it starts/);
  const dest = path.join(kdir, 'moved', 'agent', '.one', 'services-import.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(dest, 'utf8')), OLD);
  assert.equal(fs.statSync(dest).mode & 0o777, 0o600);
  fs.writeFileSync(old, '{"nope": true}');
  const bad = sh('import-services', old, '--name', 'moved', '--data', kdir, '--app-root', REPO, '--port', '29871');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /is not a services\.json/);
  assert.notEqual(sh('import-services', '--name', 'x').status, 0, 'FILE is required');
});

test('the backup restore route imports a restored .one/services.json; the local command has services import', () => {
  const bk = fs.readFileSync(path.join(REPO, 'server', 'onebackup.ts'), 'utf8');
  assert.match(bk, /result\.restored\.includes\('\.one\/services\.json'\)[\s\S]{0,400}svc\.importServices\(data\)/);
  const cli = fs.readFileSync(path.join(REPO, 'server', 'onecli-run.ts'), 'utf8');
  assert.match(cli, /if \(sub === 'import'\) \{[\s\S]{0,600}call\('POST', '\/cli\/services\/import', \{ data \}\)/);
  const one = fs.readFileSync(path.join(REPO, 'server', 'one.ts'), 'utf8');
  assert.match(one, /p === '\/cli\/services\/import' && method === 'POST'/);
  assert.match(one, /remove: \(n\) => fs\.rmSync\(file\(n\), \{ force: true \}\)/);
});
