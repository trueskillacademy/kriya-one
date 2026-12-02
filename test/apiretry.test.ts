import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiErrors, apiErrorView, backoffMs, digestExtras, isApiErrorText } from '../server/apiretry.ts';

// Item 93: the bounded "continue" after a turn that ended on an API error, and what the watchdog digest says.

test('retries are bounded, back off exponentially, and a normal turn ends the streak', () => {
  process.env.UPA_API_ERROR_RETRIES = '3';
  process.env.UPA_API_ERROR_BACKOFF_MS = '1000';
  const e = new ApiErrors();
  const a = e.hit('w1', 'API Error: 500');
  assert.ok(a.retry && a.delayMs === 1000 && /automatic retry 1 of 3/.test(a.prompt));
  const b = e.hit('w1', 'API Error: 500');
  assert.ok(b.retry && b.delayMs === 2000);
  assert.ok(e.hit('w1', 'API Error: 529').retry);
  assert.deepEqual(e.hit('w1', 'API Error: 529'), { retry: false, n: 3, max: 3 });
  assert.equal(apiErrorView(e.get('w1'))!.gaveUp, true);
  e.ok('w1');
  assert.ok(e.hit('w1', 'API Error: 500').retry, 'a fresh streak after a normal turn');
  assert.equal(e.get('w1')!.total, 5);
  assert.equal(backoffMs(30), 10 * 60_000, 'capped');
  delete process.env.UPA_API_ERROR_RETRIES;
  delete process.env.UPA_API_ERROR_BACKOFF_MS;
});

test('the digest: retrying or given up is flagged, recovered is a note, undelivered queued messages are flagged', () => {
  const e = new ApiErrors();
  e.hit('w', 'API Error: Connection error.');
  assert.match(digestExtras({ apiError: apiErrorView(e.get('w')), status: 'working' }).flags[0], /API error \(last: API Error: Connection error\.\); automatic "continue" 1 of 3 in progress/);
  e.ok('w');
  assert.deepEqual(digestExtras({ apiError: apiErrorView(e.get('w')), status: 'working' }), { flags: [], info: ['recovered from API error (last: API Error: Connection error.) by automatic "continue"'] });
  assert.deepEqual(digestExtras({ queued: 2, status: 'idle' }).flags, ['2 messages queued for it but not delivered (status idle)']);
  assert.deepEqual(digestExtras({ queued: 2, status: 'working' }).flags, [], 'in a turn: delivered when it ends');
  assert.deepEqual(digestExtras({ queued: 1, status: 'idle', waitingLabel: 'waiting for reset (15:00)' }).flags, []);
  assert.deepEqual(digestExtras({}), { flags: [], info: [] });
});

test('isApiErrorText: the Stop hook reply that is only the error line', () => {
  assert.ok(isApiErrorText('API Error: 500 {"type":"error"}'));
  assert.ok(!isApiErrorText('API Error (500) · Retrying in 3 seconds… (attempt 2/10)'));
  assert.ok(!isApiErrorText('Fixed the API Error: it was a typo.'));
});
