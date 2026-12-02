import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
// @ts-ignore: plain JS module of the panel
import { activeHostWorkers, activeWorkers, S, workersTitle } from '../web/app/state.js';

// R7b: the header's workers chip (web/app/master-status.js, canvas.js) counts host workers on machines joined with
// Kriya Host and its tooltip names each machine (machineLabel from the server's view), not "on the host".

const hw = (id: string, status: string, machine: string, machineLabel = machine) => ({ id, status, machine, machineLabel });
beforeEach(() => {
  S.workers = [];
  S.hostWorkers = { note: null, workers: [], approvals: [] };
});

test('one working host worker on a joined machine: counted, the machine named', () => {
  S.hostWorkers.workers = [hw('hw1', 'working', 'build-box')];
  assert.equal(activeHostWorkers(), 1);
  assert.equal(activeWorkers(), 1);
  assert.equal(workersTitle(), 'Workers running: 0 in this agent, 1 on build-box');
});

test('several machines, each with its count; the label wins over the id; finished ones are not counted', () => {
  S.workers = [{ id: 'w1', status: 'working' }, { id: 'w2', status: 'done' }];
  S.hostWorkers.workers = [hw('hw1', 'working', 'build-box'), hw('hw2', 'idle', 'deskpc', 'desk'), hw('hw3', 'starting', 'build-box'), hw('hw4', 'done', 'deskpc', 'desk')];
  assert.equal(activeWorkers(), 4);
  assert.equal(workersTitle(), 'Workers running: 1 in this agent, 2 on build-box, 1 on desk');
});

test('no machine (the launchpad’s own host, "master") stays "on the host"; none running: no host part', () => {
  S.hostWorkers.workers = [{ id: 'hw1', status: 'working', machine: 'master', machineLabel: 'master' }, { id: 'hw2', status: 'working' }];
  assert.equal(workersTitle(), 'Workers running: 0 in this agent, 2 on the host');
  S.hostWorkers.workers = [hw('hw1', 'stopped', 'build-box')];
  assert.equal(workersTitle(), 'Workers running: 0 in this agent');
});
