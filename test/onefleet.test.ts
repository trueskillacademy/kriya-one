import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fleetView, runsOnOf, servesFor } from '../server/onefleet.ts';
import { taskLine } from '../server/taskline.ts';

// FG1: GET /api/one/fleet (server/onefleet.ts), the Fleet map's data: Kriya One (instance, version, the machine its
// container runs on), the latest Kriya Host (KH1's rollout target) and each joined machine with what it serves (the
// saved services whose address is that machine), plus the one-line task of a worker (server/taskline.ts).

const joined = (id: string, label: string, o: Record<string, any> = {}) => ({
  id, label, online: true, lastSeen: '2026-12-07T12:00:00Z', revokedAt: null,
  info: { hostname: label, os: 'linux', arch: 'arm64', version: '0.4.11', url: 'http://10.0.0.10:8080', ...(o.info ?? {}) },
  caps: { gpus: [{ name: 'NVIDIA GB10', memMiB: 120000 }], ...(o.caps ?? {}) },
  ...Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'info' && k !== 'caps')),
});
const svc = (id: string, kind: string, typed: string, o: Record<string, unknown> = {}) => ({ id, kind, label: id, typed, url: typed, enabled: true, token: 'secret-token-value', ...o });
const SERVICES = [
  svc('qwen', 'llm', 'http://spark-c:8310', { model: 'Qwen4-35B-A3B' }),
  svc('asr', 'asr', 'http://spark-b.local:8171', { model: 'parakeet' }),
  svc('tts', 'tts', 'http://spark-b:8172'),
  svc('embed', 'embedding', 'http://SPARK-B:8180/v1', { model: 'bge-m3' }),
  svc('off', 'llm', 'http://spark-c:9999', { enabled: false, model: 'old' }),
  svc('ip', 'llm', 'http://10.0.0.99:8000', { model: 'somewhere' }),
  svc('here', 'image', 'http://localhost:7860', { label: 'Flux' }),
];

test('serves[]: the enabled saved services whose host is the machine (name, short name, any case), never a token', () => {
  const c = servesFor(joined('m-c', 'spark-c'), SERVICES, { runsOn: null });
  assert.deepEqual(c, [{ name: 'Qwen4-35B-A3B', kind: 'LLM', engine: 'local', for: 'local workers', endpoint: ':8310' }]);
  const b = servesFor(joined('m-b', 'spark-b'), SERVICES, { runsOn: null });
  assert.deepEqual(b.map((s: any) => [s.name, s.kind, s.for]), [['parakeet', 'speech', 'voice'], ['tts', 'speech', 'voice'], ['bge-m3', 'embed', 'search']]);
  assert.ok(b.every((s: any) => !('engine' in s)));
  assert.ok(!JSON.stringify([c, b]).includes('secret-token-value'));
  // localhost (and the container's host.docker.internal) is the machine Kriya One runs on.
  assert.deepEqual(servesFor(joined('m-m', 'spark-master'), SERVICES, { runsOn: 'm-m' }).map((s: any) => s.name), ['Flux']);
  assert.deepEqual(servesFor(joined('m-m', 'spark-master'), SERVICES, { runsOn: null }), []);
  assert.deepEqual(servesFor(joined('m-d', 'desk', { info: { hostname: 'desk.lan' } }), [svc('d', 'llm', 'http://desk:1234', { model: 'm' })], { runsOn: null }).map((s: any) => s.name), ['m'], 'the short host name matches');
});

test('runsOn: the joined machine that reaches Kriya One on loopback, or has the same host name; else null', () => {
  const ms = [joined('m-a', 'spark-a'), joined('m-m', 'spark-master', { info: { url: 'http://127.0.0.1:8080' } })];
  assert.equal(runsOnOf(ms, 'abc123container'), 'm-m');
  assert.equal(runsOnOf([joined('m-a', 'spark-a'), joined('m-z', 'zed', { info: { hostname: 'zed' } })], 'zed'), 'm-z');
  assert.equal(runsOnOf([joined('m-a', 'spark-a')], 'abc123container'), null);
});

test('fleetView: master, latest Host, machines (os, hw, Host version, online, serves); revoked ones left out', () => {
  const v = fleetView({
    machines: [
      joined('m-m', 'spark-master', { info: { url: 'http://localhost:8080' } }),
      joined('m-c', 'spark-c'),
      joined('m-mac', 'Abhi Mac Laptop', { online: false, info: { os: 'darwin', hostname: 'abhis-mbp' }, caps: { gpus: [] } }),
      joined('m-w', 'winbox', { info: { os: 'windows', arch: 'amd64', version: '0.4.12' }, caps: null }),
      joined('m-gone', 'gone', { revokedAt: '2026-12-01T00:00:00Z' }),
    ],
    services: SERVICES,
    latestHost: '0.4.14',
    version: '0.4.15-dev.2',
    instance: 'professional',
    hostname: 'container-id',
  });
  assert.deepEqual(v.master, { instance: 'professional', version: '0.4.15-dev.2', runsOn: 'm-m', runsOnName: 'spark-master' });
  assert.equal(v.latestHost, '0.4.14');
  assert.deepEqual(v.machines.map((m: any) => m.id), ['m-m', 'm-c', 'm-mac', 'm-w']);
  const [m, c, mac, win] = v.machines;
  assert.deepEqual(m, { id: 'm-m', name: 'spark-master', os: 'linux', arch: 'arm64', hw: 'GB10', online: true, lastSeen: '2026-12-07T12:00:00Z', hostVersion: '0.4.11', serves: [{ name: 'Flux', kind: 'image', for: '', endpoint: ':7860' }] });
  assert.equal(c.serves[0].engine, 'local');
  assert.equal(mac.os, 'mac');
  assert.equal(mac.online, false);
  assert.equal(mac.hw, null);
  assert.equal(win.os, 'windows');
  assert.equal(win.hostVersion, '0.4.12');
});

test('taskLine: the brief’s first line, Markdown marks off, secrets redacted, at most 120 characters', () => {
  assert.equal(taskLine('\n\n# Build the **Fleet map**\n\nThe rest'), 'Build the Fleet map');
  assert.equal(taskLine('- [ ] Rotate key sk-ant-api03-abcdefghijklmnopqrstuvwx today'), 'Rotate key [REDACTED] today');
  assert.equal(taskLine('Call it with Authorization: Bearer abcdefghijklmnop1234'), 'Call it with Authorization: Bearer [REDACTED]');
  assert.equal(taskLine('password=hunter22 then go'), 'password=[REDACTED] then go');
  const long = taskLine('word '.repeat(60));
  assert.ok(long.length <= 120, String(long.length));
  assert.ok(long.endsWith('…'));
  assert.equal(taskLine(''), '');
  assert.equal(taskLine(undefined), '');
});
