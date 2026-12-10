import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  cleanHealthCaps,
  cleanStoredLimits,
  DEFAULT_TASKS_MAX,
  machineHealthView,
  parseMachineLimits,
  parseMemoryMax,
  parseTasksMax,
} from '../server/hosts/limits.ts';

describe('HW-CAP server limits & health evaluation', () => {
  test('liberal defaults: TasksMax=4096, MemoryMax=off, healthy status', () => {
    assert.equal(DEFAULT_TASKS_MAX, 4096);
    const v = machineHealthView({
      caps: {
        cpus: 20,
        load: [1.5, 1.2, 0.9],
        health: cleanHealthCaps({
          conntrackCount: 1693,
          conntrackMax: 262144,
          conntrackPct: 0.6,
          workers: [{ job: 'hwaaa1', procs: 14, rssMB: 320 }],
          workerProcs: 14,
          workerRssMB: 320,
          scopeAvailable: true,
          tasksMax: 4096,
        }),
      },
      limits: null,
    });
    assert.equal(v.status, 'ok');
    assert.deepEqual(v.warnings, []);
    assert.equal(v.limits.tasksMax, null);
    assert.equal(v.limits.memoryMax, null);
    assert.equal(v.limits.effectiveTasksMax, 4096);
    assert.equal(v.limits.effectiveMemoryMax, null);
    assert.equal(v.scopeAvailable, true);
    assert.equal(v.workerProcs, 14);
    assert.equal(v.workerRssMB, 320);
  });

  test('power-user limits parsing and validation', () => {
    assert.equal(parseTasksMax(null), null);
    assert.equal(parseTasksMax(''), null);
    assert.equal(parseTasksMax(0), null);
    assert.equal(parseTasksMax(1024), 1024);
    assert.equal(parseTasksMax('2048'), 2048);
    assert.throws(() => parseTasksMax(10), /between 64 and 65536/);
    assert.throws(() => parseTasksMax(100000), /between 64 and 65536/);
    assert.throws(() => parseTasksMax(12.5), /whole number/);

    assert.equal(parseMemoryMax(null), null);
    assert.equal(parseMemoryMax(''), null);
    assert.equal(parseMemoryMax('off'), null);
    assert.equal(parseMemoryMax('80%'), '80%');
    assert.equal(parseMemoryMax('32g'), '32G');
    assert.equal(parseMemoryMax('4096m'), '4096M');
    assert.throws(() => parseMemoryMax('5%'), /between 10% and 95%/);
    assert.throws(() => parseMemoryMax('99%'), /between 10% and 95%/);
    assert.throws(() => parseMemoryMax('128M'), /at least 256M/);
    assert.throws(() => parseMemoryMax('bad'), /percentage/);

    assert.deepEqual(parseMachineLimits({ tasksMax: 1024, memoryMax: '24g' }), { tasksMax: 1024, memoryMax: '24G' });
    assert.equal(parseMachineLimits({ tasksMax: null, memoryMax: '' }), null);
    assert.equal(cleanStoredLimits({ tasksMax: 5, memoryMax: 'invalid' }), null);
  });

  test('health warnings trigger on high load, conntrack %, and worker process count', () => {
    const warn = machineHealthView({
      caps: {
        cpus: 8,
        load: [18.5, 14.0, 10.0], // 2.3x CPUs -> warn
        health: cleanHealthCaps({
          conntrackCount: 210000,
          conntrackMax: 262144,
          conntrackPct: 80.1, // >= 75% -> warn
          workers: [{ job: 'hwrun1', procs: 2200, rssMB: 1800 }], // >= 50% of 4096 -> warn
          workerProcs: 2200,
          workerRssMB: 1800,
          scopeAvailable: true,
          tasksMax: 4096,
        }),
      },
      limits: null,
    });
    assert.equal(warn.status, 'warn');
    assert.equal(warn.warnings.length, 3);
    assert.deepEqual(
      warn.warnings.map((w) => w.kind),
      ['load', 'conntrack', 'procs'],
    );

    const crit = machineHealthView({
      caps: {
        cpus: 8,
        load: [35.0, 28.0, 20.0], // >= 4x CPUs -> critical
        health: cleanHealthCaps({
          conntrackCount: 245000,
          conntrackMax: 262144,
          conntrackPct: 93.5, // >= 90% -> critical
          workers: [{ job: 'hwboom1', procs: 3600, rssMB: 4096 }], // >= 85% of 4096 -> critical
          workerProcs: 3600,
          workerRssMB: 4096,
          scopeAvailable: true,
          tasksMax: 4096,
        }),
      },
      limits: null,
    });
    assert.equal(crit.status, 'critical');
    assert.ok(crit.warnings.every((w) => w.severity === 'critical'));
  });

  test('custom power-user limits tighten warning threshold and override host defaults', () => {
    const v = machineHealthView({
      caps: {
        cpus: 8,
        load: [1.0],
        health: cleanHealthCaps({
          workers: [{ job: 'hwjob1', procs: 450, rssMB: 512 }],
          workerProcs: 450,
          workerRssMB: 512,
          scopeAvailable: true,
          tasksMax: 4096,
        }),
      },
      limits: { tasksMax: 512, memoryMax: '16G' },
    });
    assert.equal(v.limits.effectiveTasksMax, 512);
    assert.equal(v.limits.effectiveMemoryMax, '16G');
    // 450 >= 85% of 512 (435) -> critical
    assert.equal(v.status, 'critical');
    assert.equal(v.warnings[0]?.kind, 'procs');
  });
});
