import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  buildStripItems,
  formatElapsed,
  formatRelative,
  normalizeEngine,
  normalizeState,
  RECENT_WINDOW_MS,
  stripCapacity,
} from '../web/app/worker-strip-model.js';

describe('NAT-WSTRIP1 worker-strip-model', () => {
  const NOW = Date.parse('2026-12-14T10:00:00.000Z');
  const ago = (sec: number) => new Date(NOW - sec * 1000).toISOString();

  test('normalizeEngine maps harness ids and labels to claude, agy, codex, local', () => {
    assert.equal(normalizeEngine({ harness: 'claude' }), 'claude');
    assert.equal(normalizeEngine({ harness: 'agy' }), 'agy');
    assert.equal(normalizeEngine({ harness: 'codex' }), 'codex');
    assert.equal(normalizeEngine({ harness: 'local' }), 'local');
    assert.equal(normalizeEngine({ harness: 'opencode' }), 'local');
    assert.equal(normalizeEngine({ harness: 'qwen' }), 'local');
    assert.equal(normalizeEngine({ harness: 'pi' }), 'local');
    assert.equal(normalizeEngine({ harnessLabel: 'Antigravity · Neon' }), 'agy');
    assert.equal(normalizeEngine({ harnessLabel: 'Codex · gpt-5.3' }), 'codex');
    assert.equal(normalizeEngine({ harnessLabel: 'Local · Qwen3' }), 'local');
    assert.equal(normalizeEngine({}), 'claude');
  });

  test('normalizeState maps worker statuses and waiting flags into 5 visual states', () => {
    assert.equal(normalizeState({ status: 'working', awaitingAnswer: true }), 'asks');
    assert.equal(normalizeState({ status: 'stalled' }), 'stalled');
    assert.equal(normalizeState({ status: 'working', waitingLabel: 'waiting for reset' }), 'stalled');
    assert.equal(normalizeState({ status: 'starting' }), 'working');
    assert.equal(normalizeState({ status: 'working' }), 'working');
    assert.equal(normalizeState({ status: 'idle' }), 'working');
    assert.equal(normalizeState({ status: 'done' }), 'finished');
    assert.equal(normalizeState({ status: 'failed' }), 'failed');
    assert.equal(normalizeState({ status: 'blocked' }), 'failed');
    assert.equal(normalizeState({ status: 'stopped' }), 'failed');
  });

  test('formatElapsed and formatRelative format crisp human durations', () => {
    assert.equal(formatElapsed(ago(8), NOW), '8s');
    assert.equal(formatElapsed(ago(125), NOW), '2m 05s');
    assert.equal(formatElapsed(ago(3725), NOW), '1h 02m');
    assert.equal(formatRelative(ago(4), NOW), 'just now');
    assert.equal(formatRelative(ago(42), NOW), '42s ago');
    assert.equal(formatRelative(ago(180), NOW), '3m ago');
    assert.equal(formatRelative(ago(7200), NOW), '2h ago');
  });

  test('buildStripItems combines sandbox workers, host workers and pending approvals, sorts by priority, and filters old finished items', () => {
    const workers = [
      { id: 'w-old-done', name: 'old-done', status: 'done', harness: 'claude', model: 'sonnet', createdAt: ago(3600), finishedAt: ago(RECENT_WINDOW_MS / 1000 + 60), progress: [] },
      { id: 'w-recent-done', name: 'recent-done', status: 'done', harness: 'agy', model: 'gemini-4-flash', createdAt: ago(400), finishedAt: ago(120), progress: [{ ts: ago(120), text: 'Digest ready' }] },
      { id: 'w-working', name: 'build-ui', status: 'working', harness: 'local', model: 'Qwen3-32B', createdAt: ago(300), progress: [{ ts: ago(15), text: 'Step 2 of 4' }] },
      { id: 'w-failed', name: 'sign-check', status: 'failed', harness: 'claude', model: 'sonnet', createdAt: ago(500), finishedAt: ago(300), result: { status: 'failed', summary: 'Certificate expired' } },
    ];
    const hostWorkers = {
      workers: [
        { id: 'hw-stalled', name: 'cuda-bench', status: 'stalled', harness: 'codex', model: 'gpt-5.3', machine: 'gpu-node', machineLabel: 'GPU Node', createdAt: ago(900), progress: [{ ts: ago(600), text: 'Compiling wheel' }] },
        { id: 'hw-asks', name: 'linux-pkg', status: 'working', awaitingAnswer: true, question: 'Proceed with install?', harness: 'claude', model: 'opus', machine: 'desk-box', machineLabel: 'Desk Box', createdAt: ago(600), progress: [{ ts: ago(40), text: 'Waiting on answer' }] },
        { id: 'hw-master', name: 'local-host-job', status: 'working', harness: 'agy', model: 'neon-high', machine: 'master', createdAt: ago(200), progress: [{ ts: ago(5), text: 'Running checks' }] },
      ],
      approvals: [
        { id: 'ap-1', createdAt: ago(30), hostWorker: { name: 'deploy-check', harness: 'claude', model: 'opus', machine: 'mac-mini', machineLabel: 'Build Mac' } },
      ],
    };

    const items = buildStripItems({ workers, hostWorkers, now: NOW });
    // Old finished worker excluded
    assert.equal(items.some((x) => x.id === 'w-old-done'), false);
    // Priority order: asks -> stalled -> working -> failed -> finished
    assert.deepEqual(
      items.map((x) => [x.id, x.state]),
      [
        ['ap-1', 'asks'],
        ['hw-asks', 'asks'],
        ['hw-stalled', 'stalled'],
        ['hw-master', 'working'],
        ['w-working', 'working'],
        ['w-failed', 'failed'],
        ['w-recent-done', 'finished'],
      ],
    );

    const hwAsks = items.find((x) => x.id === 'hw-asks')!;
    assert.equal(hwAsks.isHost, true);
    assert.equal(hwAsks.machine, 'Desk Box');
    assert.equal(hwAsks.summary, 'Proceed with install?');

    const hwMaster = items.find((x) => x.id === 'hw-master')!;
    assert.equal(hwMaster.isHost, true);
    assert.equal(hwMaster.machine, 'this machine');

    const localW = items.find((x) => x.id === 'w-working')!;
    assert.equal(localW.isHost, false);
    assert.equal(localW.machine, 'here');
    assert.equal(localW.engine, 'local');

    const failedW = items.find((x) => x.id === 'w-failed')!;
    assert.equal(failedW.summary, 'Certificate expired');

    const ap = items.find((x) => x.id === 'ap-1')!;
    assert.equal(ap.isHost, true);
    assert.equal(ap.hostIcon, 'laptop');
    assert.equal(ap.summary, 'Waiting for your approval');
  });

  test('stripCapacity computes how many icons fit in the chat strip width', () => {
    assert.equal(stripCapacity(320, false, false), 4);
    assert.equal(stripCapacity(400, false, false), 6);
    assert.equal(stripCapacity(460, false, false), 7);
    assert.equal(stripCapacity(390, true, true), 6);
    assert.equal(stripCapacity(320, true, true), 4);
  });
});
