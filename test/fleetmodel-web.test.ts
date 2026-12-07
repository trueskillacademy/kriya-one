import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore: plain JS module of the panel
import { buildFleet, dur, engineCounts, engineOf, fleetSummary, MASTER_ID, needsUpdate, nodesFor, taskOf, verLt } from '../web/app/fleetmodel.js';

// FG1: the Fleet map's data mapping (web/app/fleetmodel.js, no DOM): the server's GET /api/one/fleet plus the panel's
// two worker lists become nodes (one per machine up to 8; past 8 busy machines and model servers keep theirs, idle and
// offline ones fold into "+N idle" and "N offline"), engine counts, the Host update hint and the task one-liner.

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const mach = (id: string, o: Record<string, unknown> = {}) => ({ id, name: id, os: 'linux', arch: 'arm64', online: true, lastSeen: null, hostVersion: '0.4.14', serves: [], ...o });
const hw = (id: string, machine: string, harness = 'claude', o: Record<string, unknown> = {}) => ({ id, name: id, status: 'working', machine, harness, model: 'opus', effort: 'medium', createdAt: ago(5), ...o });
const own = (id: string, harness = 'agy', o: Record<string, unknown> = {}) => ({ id, name: id, status: 'working', harness, model: 'gemini-4-hydrogen', effort: 'high', createdAt: ago(9), task: `Do ${id}\nmore lines`, ...o });

const FOURTEEN = [
  mach('spark-master'), mach('gpu-01', { arch: 'amd64' }), mach('build-01'), mach('studio-mini', { os: 'mac' }), mach('lab-01'),
  mach('spark-c', { serves: [{ name: 'Qwen4-35B-A3B', kind: 'LLM', engine: 'local', for: 'local workers', endpoint: ':8310' }] }),
  mach('spark-b', { serves: [{ name: 'speech', kind: 'speech', for: 'voice' }, { name: 'bge-m3', kind: 'embed', for: 'search' }] }),
  mach('desk', { hostVersion: '0.4.12' }), mach('lab-02'), mach('lab-03', { hostVersion: '0.4.13' }), mach('lab-04'), mach('nas-01', { hostVersion: '0.4.12' }),
  mach('mac-laptop', { os: 'mac', online: false, lastSeen: ago(300), hostVersion: '0.4.11' }), mach('pi-kiosk', { online: false, lastSeen: ago(2000), hostVersion: '0.4.10' }),
];
const fleet = (machines: unknown[], o: Record<string, unknown> = {}) => ({ master: { instance: 'professional', version: '0.4.15-dev.2', runsOn: 'spark-master' }, latestHost: '0.4.14', machines, ...o });
const HOST = [hw('a', 'spark-master'), hw('b', 'master'), hw('c', 'gpu-01', 'codex'), hw('d', 'gpu-01', 'codex'), hw('e', 'build-01', 'claude', { kind: 'task' }), hw('f', 'studio-mini'), hw('g', 'lab-01', 'local'), hw('x', 'lab-02', 'claude', { status: 'done' })];

test('more than 8 machines: busy ones and model servers keep their node, idle and offline fold into two groups (14 → 9 nodes)', () => {
  const f = buildFleet({ fleet: fleet(FOURTEEN), workers: [], hostWorkers: HOST });
  const nodes = nodesFor(f);
  assert.equal(nodes.length, 9);
  assert.deepEqual(nodes.slice(0, 7).map((n: any) => n.m.id), ['spark-master', 'gpu-01', 'build-01', 'studio-mini', 'lab-01', 'spark-c', 'spark-b']);
  const idle = nodes[7], off = nodes[8];
  assert.equal(idle.type, 'group');
  assert.equal(idle.label, '+5 idle');
  assert.deepEqual(idle.members.map((m: any) => m.id), ['desk', 'lab-02', 'lab-03', 'lab-04', 'nas-01']);
  assert.equal(off.label, '2 offline');
  assert.equal(off.offline, true);
  assert.deepEqual(off.members.map((m: any) => m.id), ['mac-laptop', 'pi-kiosk']);
});

test('8 or fewer machines: one node each, busy first, then model servers, idle, offline', () => {
  const eight = [mach('desk'), mach('off', { online: false }), mach('spark-c', { serves: [{ name: 'Qwen', kind: 'LLM', engine: 'local' }] }), mach('spark-master'), mach('a'), mach('b'), mach('c'), mach('gpu-01')];
  const f = buildFleet({ fleet: fleet(eight), workers: [], hostWorkers: [hw('1', 'gpu-01'), hw('2', 'spark-master')] });
  const nodes = nodesFor(f);
  assert.equal(nodes.length, 8);
  assert.ok(nodes.every((n: any) => n.type === 'machine'));
  assert.deepEqual(nodes.map((n: any) => n.m.id), ['spark-master', 'gpu-01', 'spark-c', 'desk', 'a', 'b', 'c', 'off']);
  assert.equal(nodesFor(buildFleet({ fleet: fleet([]), workers: [], hostWorkers: [] })).length, 0, 'no machine joined: no node (just Kriya One)');
});

test("host workers land on their machine; 'master' is the machine Kriya One runs on; unknown machines still show; finished ones don't count", () => {
  const f = buildFleet({ fleet: fleet(FOURTEEN), workers: [own('w1'), own('w2', 'claude', { status: 'done' })], hostWorkers: [...HOST, hw('z', 'ghost-box', 'claude', { machineLabel: 'Ghost box' })] });
  assert.deepEqual(f.on('spark-master').map((w: any) => w.id), ['a', 'b']);
  assert.deepEqual(f.on(MASTER_ID).map((w: any) => w.id), ['w1']);
  assert.equal(f.workers.length, 9);
  const ghost = f.machines.find((m: any) => m.id === 'ghost-box');
  assert.equal(ghost.name, 'Ghost box');
  assert.equal(ghost.online, true);
  // Without the server's view (the launchpad, an older server): the machines come from the host workers.
  const bare = buildFleet({ fleet: null, workers: [own('w1')], hostWorkers: [hw('a', 'master'), hw('c', 'gpu-01')] });
  assert.deepEqual(bare.machines.map((m: any) => m.id), ['master', 'gpu-01']);
  assert.equal(bare.machines[0].name, 'this machine');
});

test('engine per worker and the counts on a badge (icon × n, most first)', () => {
  assert.equal(engineOf({ harness: 'claude' }), 'claude');
  assert.equal(engineOf({}), 'claude');
  assert.equal(engineOf({ harness: 'codex' }), 'codex');
  assert.equal(engineOf({ harness: 'agy' }), 'agy');
  assert.equal(engineOf({ harness: 'local' }), 'local');
  for (const h of ['opencode', 'pi', 'qwen']) assert.equal(engineOf({ harness: h }), 'local', h);
  assert.equal(engineOf({ harness: 'claude', kind: 'task' }), 'task');
  const f = buildFleet({ fleet: fleet(FOURTEEN), workers: [], hostWorkers: [...HOST, hw('h', 'gpu-01', 'claude')] });
  assert.deepEqual(engineCounts(f.on('gpu-01')), [{ engine: 'codex', n: 2 }, { engine: 'claude', n: 1 }]);
  assert.deepEqual(engineCounts(f.on('build-01')), [{ engine: 'task', n: 1 }]);
  assert.deepEqual(engineCounts([]), []);
});

test('the Host update hint: behind the latest released Kriya Host (pre-releases and unknown versions are handled)', () => {
  assert.equal(verLt('0.4.11', '0.4.14'), true);
  assert.equal(verLt('0.4.14', '0.4.14'), false);
  assert.equal(verLt('0.4.15', '0.4.14'), false);
  assert.equal(verLt('0.4.9', '0.4.10'), true, 'numeric, not string order');
  assert.equal(verLt('0.4.15-dev.2', '0.4.15'), true, 'a pre-release is before its release');
  assert.equal(verLt('0.4.14', '0.4.15-dev.2'), true);
  assert.equal(needsUpdate({ hostVersion: '0.4.11' }, '0.4.14'), true);
  assert.equal(needsUpdate({ hostVersion: '0.4.14' }, '0.4.14'), false);
  assert.equal(needsUpdate({ hostVersion: null }, '0.4.14'), false);
  assert.equal(needsUpdate({ hostVersion: 'dev' }, '0.4.14'), false);
  assert.equal(needsUpdate({ hostVersion: '0.4.11' }, null), false);
  const f = buildFleet({ fleet: fleet(FOURTEEN), workers: [], hostWorkers: HOST });
  const idle = nodesFor(f).find((n: any) => n.id === 'g-idle');
  assert.equal(idle.members.filter((m: any) => needsUpdate(m, f.latestHost)).length, 3, 'desk, lab-03, nas-01: the group shows "3 ↑"');
});

test('the summary line, the task one-liner and the running time', () => {
  const f = buildFleet({ fleet: fleet(FOURTEEN), workers: [own('w1')], hostWorkers: HOST });
  assert.deepEqual(fleetSummary(f), { live: 8, online: 12, total: 14, text: '8 workers live · 12/14 machines online' });
  assert.equal(fleetSummary(buildFleet({ fleet: fleet([mach('a')]), workers: [own('w1')], hostWorkers: [] })).text, '1 worker live · 1/1 machine online');
  assert.equal(taskOf({ taskLine: 'Fix the docs' }), 'Fix the docs');
  assert.equal(taskOf({ task: '\n\n## Ship the **fleet map**\nthen more' }), 'Ship the fleet map');
  assert.equal(taskOf({ task: 'use key sk-ant-abcdefghijklmnopqrstuv now' }), 'use key [REDACTED] now');
  assert.equal(taskOf({}), '');
  assert.ok(taskOf({ task: 'x'.repeat(300) }).length <= 120);
  const now = Date.now();
  assert.equal(dur(new Date(now - 5 * 60_000).toISOString(), now), '5 m');
  assert.equal(dur(new Date(now - 78 * 60_000).toISOString(), now), '1 h 18 m');
  assert.equal(dur(null, now), '');
});
