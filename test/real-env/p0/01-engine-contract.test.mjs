// RE-01 per-engine contract + RE-02 probe-vs-session parity (REPORT nat-sim-vs-real-gaps §5.1, C1-C4).
// For each engine this machine has (claude, codex, agy), in the real Lab:
//   - the panel's engine card (version, available, signed in) after a fresh probe;
//   - the sign-in question asked INSIDE the master's own guard plan with the master's env (what the harness sees),
//     and outside, as a person's terminal asks it: probe, session and terminal must agree (C1: agy said "signed out"
//     inside the guard while it was signed in);
//   - one real minimal turn on the cheapest model at effort low (REAL_ENV_TOKENS=1);
//   - a stream-shape snapshot: the shape of the chat messages and session view the turn produced (keys and roles,
//     never text) in stream-snapshots/<engine>.json, compared with the previous run's when there is one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tokensAllowed } from '../lib/budget.mjs';
import { CHEAP, EFFORT, OUT, get, labUp, masterOn, needs, post, realTurn, record, shot } from '../lib/lab.mjs';

const ENGINES = (process.env.REAL_ENV_ENGINES || 'claude,codex,agy').split(',').filter(Boolean);
const SNAP_DIR = path.join(OUT, 'stream-snapshots');
fs.mkdirSync(SNAP_DIR, { recursive: true });

/** The shape of a value: keys and types, arrays by their first element (no text, no numbers). */
function shape(v, depth = 0) {
  if (depth > 5) return '…';
  if (Array.isArray(v)) return v.length ? [shape(v[0], depth + 1)] : [];
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape(v[k], depth + 1)]));
  return v === null ? 'null' : typeof v;
}

async function onEngine(id) {
  const m = await get('/sessions/master');
  if (m.engine === id && ['idle', 'attention'].includes(m.status)) return { switched: false };
  const t0 = Date.now();
  await post('/engine/switch', { engine: id, model: CHEAP[id], effort: EFFORT, wait: false });
  const switchMs = Date.now() - t0;
  await shot(`contract-${id}-after-switch`);
  return { switched: true, switchMs };
}

for (const id of ENGINES) {
  test(`RE-01 ${id}: card, sign-in inside the guard = probe = terminal, one real turn, stream shape`, { timeout: 1_800_000 }, async (t) => {
    if (!needs(t, await labUp(), 'the Lab is not running')) return;
    const card = (await get(`/engines/${id}?fresh=1`)) ?? {};
    record(`contract.${id}.card`, card.available === true, { version: card.version, available: card.available, signedIn: card.signedIn, why: card.why, models: card.models, guard: card.guard, probe: card.probe });
    if (!needs(t, card.available === true, `${id} is not available here (${card.why ?? 'not installed'})`)) return;
    assert.ok(card.version, `${id}: the panel shows a version`);
    if (!needs(t, card.signedIn === true, `${id} is not signed in on this machine (sign in by hand, then re-run)`)) return;

    // the master on this engine (a real switch through the panel API)
    const sw = await onEngine(id);
    // a master that never goes idle after the switch is a finding of its own (RE-06, p0/07): recorded, and the
    // contract goes on (the turn below is what a person would send next)
    const master = await masterOn(id, { test: 'engine-contract', timeoutMs: 240_000 }).catch(async (e) => ({ ...(await get('/sessions/master')), stuckError: e.message }));
    // the SessionView's model label must name this engine's model (not the previous engine's)
    record(`contract.${id}.master`, !master.stuckError, { switched: sw.switched, switchMs: sw.switchMs ?? 0, model: master.model, status: master.status, stuck: !!master.stuckError });
    // a label naming another engine (status.json left by the previous harness: the model label is read from it)
    const OTHER = { claude: /Codex|GPT|Gemini|Antigravity/i, codex: /Haiku|Sonnet|Opus|Fable|Gemini|Antigravity/i, agy: /Haiku|Sonnet|Opus|Fable|Codex|GPT/i };
    const otherLabel = !!OTHER[id]?.test(master.model ?? '');
    record(`contract.${id}.model-label`, !otherLabel, { model: master.model });
    const late = [];
    if (master.stuckError) late.push(`the master never went idle on ${id} after the switch (status ${master.status})`);
    if (otherLabel) late.push(`the master's model label names another engine's model (${master.model})`);

    // RE-02: the sign-in question inside the master's own guard, and outside
    const inside = await post(`/engines/${id}/status-in-session-guard`, { session: 'master' });
    const outside = await post(`/engines/${id}/status-outside`, {});
    const agree = card.signedIn === inside.signedIn && inside.signedIn === outside.signedIn;
    record(`parity.${id}.probe-session-terminal`, agree, { probe: card.signedIn, inSessionGuard: inside.signedIn, terminal: outside.signedIn, wrapped: inside.wrapped, plan: inside.plan, insideSaid: inside.said, insideExit: inside.exit, outsideExit: outside.exit });
    assert.equal(inside.signedIn, true, `${id}: signed in for the panel but the harness's own guard says ${inside.signedIn} (${inside.said})`);
    assert.ok(agree, `${id}: probe ${card.signedIn}, inside the guard ${inside.signedIn}, terminal ${outside.signedIn}`);

    // one real turn + stream shape
    if (!tokensAllowed()) assert.deepEqual(late, [], `${id}: ${late.join('; ')}`);
    if (!needs(t, tokensAllowed(), 'real turns are off (REAL_ENV_TOKENS=1 to spend tokens)')) return;
    const turn = await realTurn(id, { test: 'engine-contract' });
    await shot(`contract-${id}-after-turn`);
    const hist = await get('/one-state');
    const lastUser = [...hist.history].reverse().find((x) => x.role === 'user');
    const snap = {
      engine: id,
      version: card.version,
      roles: hist.history.slice(-6).map((x) => x.role),
      messageShape: shape(hist.history.at(-1)),
      sessionShape: shape(hist.master),
      usageKeys: Object.keys(turn.usage ?? {}).sort(),
      replyNonEmpty: !!turn.reply,
      userMessageFound: !!lastUser,
    };
    const file = path.join(SNAP_DIR, `${id}.json`);
    const prevFile = process.env.REAL_ENV_PREV_OUT ? path.join(process.env.REAL_ENV_PREV_OUT, 'stream-snapshots', `${id}.json`) : '';
    let drift = null;
    if (prevFile && fs.existsSync(prevFile)) {
      const prev = JSON.parse(fs.readFileSync(prevFile, 'utf8'));
      drift = JSON.stringify(prev.sessionShape) === JSON.stringify(snap.sessionShape) && JSON.stringify(prev.usageKeys) === JSON.stringify(snap.usageKeys) ? 'same' : 'changed';
    }
    fs.writeFileSync(file, JSON.stringify(snap, null, 2) + '\n');
    record(`contract.${id}.stream-shape`, snap.replyNonEmpty && snap.usageKeys.length > 0, { usageKeys: snap.usageKeys, roles: snap.roles, drift, ms: turn.ms, costDeltaUsd: turn.costDeltaUsd, contextPct: turn.contextPct });
    if (!snap.usageKeys.length) late.push('the session wrote no usage (status.json) after a real turn');
    assert.deepEqual(late, [], `${id}: ${late.join('; ')}`);
  });
}
