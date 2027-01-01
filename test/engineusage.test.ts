import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { tmpDir } from './harness.ts';

// What is used of Codex's and Antigravity's limits (server/engineusage.ts), on a clock of its own: after a turn, hourly when
// it is old, each engine for itself; a check that fails, signed out, machines that are away or have an older Kriya Host.

const HOME = tmpDir('upa-engusage-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
process.env.UPA_CODEX_AUTH_DIR = path.join(HOME, 'codex-auth');
process.env.UPA_AGY_HOME = path.join(HOME, 'agy-home');
process.env.UPA_CLAUDE_BIN = '/bin/false';
process.env.UPA_AGY_BIN = '/nonexistent/agy';
process.env.UPA_CODEX_BIN = path.join(HOME, 'codex');
const usage = await import('../server/engineusage.ts');
const { setOneHostLink } = await import('../server/onehostlink.ts');
const { codexLimits } = await import('../server/codexproto.ts');
const { geminiLimits, parseAgyUsage } = await import('../server/agyproto.ts');

const MIN = 60_000;
const START = Date.UTC(2027, 0, 1, 9, 0);
const limit = (usedPct: number, minutes = 300, resetsAt: number | null = null) => ({ minutes, usedPct, resetsAt });
type E = 'codex' | 'agy';
let t = START;
let here: Record<E, boolean | null>;
let says: Record<E, ReturnType<typeof limit>[]>;
let asked: string[];
let file: any;
type M = { id: string; label: string; on: boolean; codex?: boolean; agy?: boolean; says?: any; fails?: string; version?: string };
let ms: M[];
const boot = () => usage.init({ read: () => structuredClone(file), write: (_n, d) => void (file = structuredClone(d)), now: () => t, signedIn: (e) => here[e], ask: async (e) => (asked.push(`here ${e}`), usage.got(e, says[e])) });
beforeEach(() => {
  usage.stop();
  t = START;
  here = { codex: false, agy: true };
  says = { codex: [limit(6)], agy: [limit(1)] };
  asked = [];
  file = null;
  ms = [];
  setOneHostLink({
    machines: () => ms.map((m) => ({ id: m.id, label: m.label, info: { version: m.version ?? '1' }, caps: { engines: [{ id: 'codex', found: m.codex !== undefined, signedIn: m.codex }, { id: 'agy', found: m.agy !== undefined, signedIn: m.agy }] } })),
    online: (id) => ms.find((m) => m.id === id)!.on,
    call: async (id, op, a) => {
      const m = ms.find((x) => x.id === id)!;
      asked.push(`${id} ${op} ${a.engine}`);
      if (m.fails) throw new Error(m.fails);
      return m.says;
    },
  });
  boot();
});
const flush = async () => void (await new Promise((r) => setImmediate(r)));

test('read once after the start, then only when an hour old, each engine on its own', async () => {
  here.codex = true;
  await usage.tick();
  assert.deepEqual(asked.sort(), ['here agy', 'here codex']);
  asked = [];
  t += 30 * MIN;
  usage.got('codex', [limit(9)]); // it was read for another reason meanwhile
  t += 29 * MIN;
  await usage.tick();
  assert.deepEqual(asked, [], 'neither is an hour old');
  t += MIN;
  await usage.tick();
  assert.deepEqual(asked, ['here agy'], 'only the one that is');
  t += 30 * MIN;
  await usage.tick();
  assert.deepEqual(asked, ['here agy', 'here codex']);
  boot();
  await usage.tick();
  assert.equal(asked.length, 4, 'and after a restart, though the kept numbers are young');
});

test('a limit that became new since it was read is read again at once', async () => {
  says.agy = [limit(80, 300, (START + 20 * MIN) / 1000)];
  await usage.tick();
  t += 19 * MIN;
  await usage.tick();
  assert.equal(asked.length, 1);
  t += 2 * MIN;
  says.agy = [limit(0)];
  await usage.tick();
  assert.equal(asked.length, 2);
  assert.equal(usage.view('agy').limits[0]!.usedPct, 0);
});

test('after a worker ran: that engine only, once for turns in a row; before the start nothing', async () => {
  usage.ran('agy');
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    here.codex = true;
    usage.start();
    await flush();
    asked = [];
    t += 10 * MIN;
    says.agy = [limit(40)];
    usage.ran('agy');
    usage.ran('agy');
    usage.ran('claude');
    assert.deepEqual(asked, [], 'a moment after the turn');
    mock.timers.tick(5000);
    await flush();
    assert.deepEqual(asked, ['here agy']);
    assert.deepEqual(usage.view('agy'), { limits: [limit(40)], at: t });
    t += 1000;
    usage.ran('agy');
    mock.timers.tick(50_000);
    await flush();
    assert.equal(asked.length, 1, 'not twice in a minute');
    mock.timers.tick(10_000);
    await flush();
    assert.equal(asked.length, 2);
  } finally {
    usage.stop();
    mock.timers.reset();
  }
});

test('a check that fails: the last numbers stay with their time, late is said, and it is tried again after 10 minutes', async () => {
  await usage.tick();
  const was = usage.view('agy');
  says.agy = [];
  t += 60 * MIN;
  await usage.tick();
  await usage.tick();
  assert.equal(asked.length, 2, 'not every minute');
  assert.deepEqual(usage.view('agy'), was);
  t += 16 * MIN;
  assert.deepEqual(usage.view('agy'), { ...was, late: true });
  says.agy = [limit(3)];
  await usage.tick();
  assert.deepEqual(usage.view('agy'), { limits: [limit(3)], at: t });
  here.agy = null; // the sign-in can't be told for the moment
  t += 60 * MIN;
  await usage.tick();
  assert.equal(usage.view('agy').limits.length, 1);
});

test('signed out here and nowhere else: no numbers, in plain words', async () => {
  await usage.tick();
  here.agy = false;
  t += 60 * MIN;
  await usage.tick();
  assert.deepEqual(usage.view('agy'), { limits: [], why: 'Not signed in.' });
  assert.equal(file.agy.last, undefined);
  here.agy = null;
  assert.equal(usage.view('agy').why, 'No numbers yet.');
});

test('not here, but on a joined machine: read there and named; offline, its numbers stay with their time', async () => {
  ms = [{ id: 'mac', label: 'Studio Mac', on: false, codex: true }];
  await usage.tick();
  assert.deepEqual(usage.view('codex'), { limits: [], why: 'No numbers yet.' });
  Object.assign(ms[0]!, { on: true, says: { limits: [{ ...limit(6, 43_200, 1_799_647_306), account: 'x' }, { usedPct: 'many' }], email: 'x' } });
  t += MIN;
  await usage.tick(); // it connected a minute later: asked then, not in an hour
  const at = t;
  assert.deepEqual(usage.view('codex'), { limits: [limit(6, 43_200, 1_799_647_306)], at, machine: 'Studio Mac' });
  assert.ok(!JSON.stringify(file).includes('account') && !JSON.stringify(file).includes('email'), 'only numbers are kept');
  ms[0]!.on = false;
  t += 2 * 60 * MIN;
  asked = [];
  await usage.tick();
  assert.ok(!asked.some((a) => a.startsWith('mac')));
  assert.deepEqual(usage.view('codex'), { limits: [limit(6, 43_200, 1_799_647_306)], at, machine: 'Studio Mac', late: true });
  Object.assign(ms[0]!, { on: true, codex: false });
  t += MIN;
  await usage.tick();
  assert.deepEqual(usage.view('codex'), { limits: [], why: 'Not signed in.' }, 'signed out there');
});

test('several machines: where a worker ran last, else the one shown; away: the next one; this computer before all', async () => {
  ms = [{ id: 'a', label: 'A', on: true, codex: true, says: { limits: [limit(10)] } }, { id: 'b', label: 'B', on: true, codex: true, says: { limits: [limit(20)] } }];
  const look = async () => ((t += 61 * MIN), await usage.tick(), usage.view('codex').machine);
  assert.equal(await look(), 'A');
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  usage.start();
  await flush();
  usage.ran('codex', 'b');
  mock.timers.tick(MIN);
  await flush();
  usage.stop();
  mock.timers.reset();
  assert.equal(usage.view('codex').machine, 'B');
  assert.equal(await look(), 'B');
  ms[1]!.fails = 'timed out';
  assert.equal(await look(), 'B', 'one failed check does not bring the numbers of another account');
  ms[1]!.on = false;
  assert.equal(await look(), 'A');
  ms = [ms[1]!];
  await look();
  assert.equal(usage.view('codex').machine, undefined, 'the machine is not joined any more');
  here.codex = true;
  assert.equal(await look(), undefined);
  assert.equal(usage.view('codex').limits[0]!.usedPct, 6);
});

test('an older Kriya Host: asked once, said plainly, the next machine is used, and it is asked again once updated', async () => {
  ms = [{ id: 'a', label: 'Old box', on: true, codex: true, fails: 'unknown call "engineusage"' }];
  await usage.tick();
  assert.deepEqual(usage.view('codex'), { limits: [], why: 'Update Kriya Host on Old box to see it.' });
  t += 61 * MIN;
  await usage.tick();
  assert.equal(asked.filter((x) => x.startsWith('a ')).length, 1);
  ms.push({ id: 'b', label: 'B', on: true, codex: true, says: { limits: [limit(20)] } });
  t += 11 * MIN;
  await usage.tick();
  assert.equal(usage.view('codex').machine, 'B');
  ms = [{ id: 'a', label: 'Old box', on: true, codex: true, version: '2', says: { limits: [limit(30)] } }];
  t += 61 * MIN;
  await usage.tick();
  assert.equal(usage.view('codex').machine, 'Old box');
});

test('what the engines say: Codex’s limits, short one first; Gemini’s as used, not as left', () => {
  const line = (o: object) => `{"id":1,"result":{}}\n{"method":"x"}\n${JSON.stringify({ id: 2, ...o })}\n`;
  const w = (usedPercent: number, windowDurationMins: number | null, resetsAt: number | null) => ({ usedPercent, windowDurationMins, resetsAt });
  assert.deepEqual(codexLimits(line({ result: { accountId: 'x', rateLimits: { primary: w(27, 10_080, 5), secondary: w(6, 300, null) } } })), { limits: [limit(6), limit(27, 10_080, 5)], why: null });
  assert.deepEqual(codexLimits(line({ error: { code: -32600, message: 'codex account authentication required to read rate limits' } })), { limits: [], why: 'codex account authentication required to read rate limits' });
  assert.deepEqual(codexLimits(line({ result: { rateLimits: { primary: null, secondary: null } } })).limits, []);
  assert.equal(codexLimits('').why, 'it did not answer');
  const u = parseAgyUsage(JSON.stringify({ status: 'SUCCESS', command: { data: { groups: [{ name: 'Claude and GPT models', buckets: [{ window: '5h', remaining_fraction: 0.1 }] }, { name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: 0.9949682, reset_time: '2027-01-07T02:26:58Z' }, { window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] }] } } }));
  assert.deepEqual(geminiLimits(u), [limit(0), limit(0.5, 10_080, 1_799_288_818)]);
  assert.deepEqual(geminiLimits(null), []);
});

test('Codex on this computer, as Kriya runs it: only initialize and the limits are asked, and the registry has its line', async () => {
  fs.mkdirSync(process.env.UPA_CODEX_AUTH_DIR!, { recursive: true });
  fs.writeFileSync(path.join(process.env.UPA_CODEX_AUTH_DIR!, 'auth.json'), '{"made":"up"}');
  const log = path.join(HOME, 'asked');
  fs.writeFileSync(process.env.UPA_CODEX_BIN!, `#!/bin/sh
case "$1" in
  --version) echo 'codex-cli 0.166.0' ;;
  login) echo 'Logged in using ChatGPT' ;;
  app-server) while read -r l; do echo "$l" >> '${log}'; case "$l" in *'"id":2'*) echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":6,"windowDurationMins":300,"resetsAt":1799647306}}}}' ;; esac; done; echo ended >> '${log}' ;;
esac
`, { mode: 0o755 });
  const engines = await import('../server/enginelogin.ts');
  const reg = await import('../server/engineregistry.ts');
  engines.setCodexProbeLaunch((file, args) => ({ file, args, env: {}, guarded: false }));
  const files = new Map<string, any>();
  setOneHostLink(null);
  reg.init({ read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n, d) => void files.set(n, structuredClone(d)), models: () => [] });
  const r = (await reg.refresh('test')).find((x) => x.id === 'codex')!;
  assert.match(r.quota!.line, /^5-hour window 94% left \(resets \d\d:\d\d UTC\)$/);
  assert.deepEqual(usage.view('codex').limits, [limit(6, 300, 1_799_647_306)]);
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.deepEqual(lines.slice(0, -1).map((l) => JSON.parse(l).method), ['initialize', 'initialized', 'account/rateLimits/read']);
  assert.equal(lines.at(-1), 'ended');
  await reg.refresh('timer');
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 4, 'the next check does not read it again');
});
