import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
// @ts-ignore plain JS
import { clientChecks, conformance } from '../sdk/js/conformance.mjs';
// @ts-ignore plain JS
import { Kriya } from '../sdk/js/kriya.mjs';
import { startKriya } from './sdkserver.ts';

// The real server against what the SDK's client and its fake count on (sdk/js/conformance.mjs: the same list runs
// against sdk/js/fake-kriya.mjs). Speech and `claude` are stand-ins; the server, its sessions and its MCP address are real.

const GRACE = 3000;
const TOOL = 1200;
let kriya: Awaited<ReturnType<typeof startKriya>>;
let choice: any;
let other: any;
before(async () => {
  kriya = await startKriya('sdkclient', { KRIYA_SDK_GRACE_MS: String(GRACE), KRIYA_SDK_TOOL_MS: String(TOOL), KRIYA_SDK_WORKERS: '12', KRIYA_VOICE_MOCK_ASR_MS: '200' });
  const [a, b] = await kriya.models();
  choice = { engine: 'claude', model: a, effort: 'low' };
  other = { engine: 'claude', model: b, effort: 'low' };
});
after(() => kriya?.end());

describe('the real server', { concurrency: 6 }, () => {
  const k = () => ({ url: kriya.url, makeKey: kriya.makeKey, removeKey: kriya.removeKey, choice, other, toolMs: TOOL, graceMs: GRACE });
  for (const [name, f] of Object.entries({ ...conformance(k), ...clientChecks(k) })) test(name, { timeout: 60_000 }, f as () => Promise<void>);
});

test('Kriya restarts: what was asked is told lost, the client comes back by itself and the worker goes on', { timeout: 60_000 }, async () => {
  const { key } = await kriya.makeKey('Restart', ['worker']);
  const c = new Kriya({ url: kriya.url, key, reconnectBaseMs: 100, reconnectMaxMs: 400 });
  await c.worker.start({ ...choice, instructions: '' });
  const lost = assert.rejects(c.worker.send('slow 20000'), (e: any) => e.code === 'worker_failed' || e.code === 'disconnected');
  await new Promise<void>((r) => void c.on('worker.state', (s: any) => s.state === 'busy' && r()));
  const back = new Promise((r) => c.once('reconnected', r));
  await kriya.down();
  await kriya.up();
  await back;
  await lost;
  assert.equal((await c.worker.send('say on we go')).text, 'on we go');
  c.close();
});

test('no key and no crash in the log', () => assert.doesNotMatch(kriya.log(), /ksk_|Unhandled|TypeError/));
