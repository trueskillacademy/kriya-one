import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { classifyFailure, CodexParser, NOT_SIGNED_IN, turnOutcome, type Followed } from '../server/codexproto.ts';
import { limitHit } from '../server/limits.ts';

// NAT-CDX1 (the founder's Mac, step THREE): Codex under the macOS Seatbelt guard couldn't validate TLS, every HTTPS
// call failed, and the chat said "Codex is not signed in … (Codex said: workspace routing discovery failed)" while
// Settings said signed in: codexproto's AUTH matched "refresh token" in the stderr line "Failed to refresh token:
// error sending request for url (https://auth.openai.com/oauth/token)". Now: network/TLS/DNS → "Codex can't reach its
// servers (network/TLS)", a sign-in the server refused → not signed in, plan/quota → its plan. Only exports that
// existed before the fix are imported here, so on the old code these tests fail on what they assert.
// Fixtures: test/fixtures/codex-failures (README there): the Mac's real files, and real codex-cli runs on a Linux arm64 test machine.

const FX = path.join(import.meta.dirname, 'fixtures', 'codex-failures');
const read = (n: string) => fs.readFileSync(path.join(FX, n), 'utf8');
const NETWORK_WORDS = /^Codex can't reach its servers \(network\/TLS\)/;

/** A followed turn from a fixture's turn.jsonl / turn.err, as followTurn hands it to turnOutcome. */
function followed(jsonl: string, stderr: string, code = 1): Followed {
  const parser = new CodexParser();
  for (const l of jsonl.split('\n').filter(Boolean)) parser.feed(l);
  return { reason: 'done', parser, code, stderr };
}

test('the Mac, step THREE (real turn.jsonl + turn.err): a network/TLS failure, never "not signed in"', () => {
  const o = turnOutcome(followed(read('mac-guard-codex-THREE.turn.jsonl'), read('mac-guard-codex-THREE.turn.err')));
  assert.equal(o.ok, false);
  assert.notEqual(o.kind, 'signed-out', o.error);
  assert.equal(o.kind, 'network');
  assert.match(o.error!, NETWORK_WORDS);
  assert.doesNotMatch(o.error!, /not signed in/i);
  // What Codex said, in the message: the turn's own last words.
  assert.match(o.error!, /\(Codex said: workspace routing discovery failed\)$/);
  // The same turn once the token was refreshed outside (the diagnosis): no refresh line left, still network.
  const after = turnOutcome(followed(read('mac-guard-codex-THREE.turn.jsonl'), read('mac-guard-codex-THREE.turn.err').split('\n').filter((l) => !/refresh token/i.test(l)).join('\n')));
  assert.equal(after.kind, 'network');
  assert.match(after.error!, NETWORK_WORDS);
});

test('real codex-cli runs: no connection (a dead proxy) is network; a 401 from the server is the sign-in', () => {
  const p = new CodexParser();
  for (const l of read('network.turn.jsonl').split('\n').filter(Boolean)) p.feed(l);
  const net = classifyFailure(p.error ?? '', read('network.turn.err'));
  assert.equal(net.kind, 'network');
  assert.match(net.error, NETWORK_WORDS);
  const auth = turnOutcome(followed(read('auth401.turn.jsonl'), read('auth401.turn.err')));
  assert.equal(auth.kind, 'signed-out');
  assert.ok(auth.error!.startsWith(NOT_SIGNED_IN), auth.error);
  assert.match(auth.error!, /401 Unauthorized/);
});

test('each kind: DNS / TLS / refused → network; 401, invalid_grant, a reused refresh token → sign-in; plan and quota; limits as before', () => {
  const kind = (m: string, e = '') => classifyFailure(m, e).kind;
  // network: codex doctor's words on the Mac, the transport errors it prints
  assert.equal(kind('', 'reachability ChatGPT inference URL TLS handshake or certificate validation failed (required)'), 'network');
  assert.equal(kind('', 'ERROR codex_models_manager::manager: failed to refresh available models: Connection failed: error sending request'), 'network');
  assert.equal(kind('', 'failed to connect to websocket: IO error: Connection refused (os error 61), url: wss://chatgpt.com/backend-api/codex/responses'), 'network');
  assert.equal(kind('', 'error sending request for url (https://chatgpt.com/backend-api/me): dns error: failed to lookup address information: nodename nor servname provided, or not known'), 'network');
  // sign-in: the server said so
  assert.equal(kind('', 'ERROR: unexpected status 401 Unauthorized: token expired'), 'signed-out');
  assert.equal(kind('', 'Failed to refresh token: 400 Bad Request: {"error":"invalid_grant"}'), 'signed-out');
  assert.equal(kind('', 'Failed to refresh token: refresh_token_reused'), 'signed-out');
  // "refresh token" with nothing about the network: still the sign-in
  assert.equal(kind('', 'Failed to refresh token: the stored login has no refresh token'), 'signed-out');
  // a 401 wins over network words in other lines (the server answered)
  assert.equal(kind('', 'Reconnecting... (Connection failed: error sending request)\nunexpected status 401 Unauthorized'), 'signed-out');
  // plan / quota (OpenAI's own wording)
  const plan = classifyFailure('', 'You exceeded your current quota, please check your plan and billing details. (insufficient_quota)');
  assert.equal(plan.kind, 'plan');
  assert.match(plan.error, /^Codex's plan or quota doesn't allow this request/);
  assert.equal(kind("The 'gpt-5.5-pro' model is not supported when using Codex with a ChatGPT account."), 'plan');
  // usage limits: unchanged, worded for limits.ts
  const now = Date.UTC(2026, 11, 12, 10, 0, 0);
  const l = classifyFailure("You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), or try again in 1 minute.", '', NOT_SIGNED_IN, now);
  assert.equal(l.kind, 'limit');
  assert.deepEqual(limitHit(l.error, now), { resetsAt: now / 1000 + 60 });
  assert.equal(kind('stream error: 429 Too Many Requests'), 'limit');
  assert.equal(kind('model not found: gpt-9'), 'error');
});
