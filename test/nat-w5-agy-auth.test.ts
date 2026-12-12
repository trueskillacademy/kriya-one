import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Wave 5 founder bugs, Workstream B (Antigravity & engine auth), in process against a fake `agy` that keeps its
// sign-in the way agy 1.5.16+ does: the OS keyring first (here a file outside HOME standing in for the macOS login
// Keychain, which the engine sandbox never opens) and agy's own file, ~/.gemini/antigravity-cli/antigravity-oauth-token,
// which is the only store when AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set.
//
// NAT-AGY2: Settings said "● signed in" (the probe: unguarded `agy models` in the real HOME, Keychain readable) while
//   the master's agy (session HOME, Seatbelt without securityd) asked for an OAuth login. Now the probe runs agy
//   exactly as a session does (agy.ts agyProbe: the session-style HOME, AGY_AUTH_ENV, the engine guard), so a
//   Keychain-only sign-in reads "not signed in" with why, and a sign-in made by Kriya lands in the file both read.
// NAT-AGY3: Sign out ran the TUI's /logout and failed with "still signed in (sign out in agy itself with /logout)".
//   Now `agy logout` (both stores), the file removed on builds without it, and Force sign out when one is left.
// NAT-AGY1: the context % of an agy turn is its last model call (prompt + answer) against the model's window.

const ROOT = tmpDir('upa-nat-w5-agy-');
const REAL_HOME = path.join(ROOT, 'real-home');
const KEYCHAIN = path.join(ROOT, 'keychain', 'agy-token'); // the "OS keyring": outside HOME, by user not by HOME
const CONTROL = path.join(ROOT, 'control.json');
const LOG = path.join(ROOT, 'agy-calls.jsonl');
const BIN = path.join(ROOT, 'bin', 'agy');
const TOKEN = path.join(REAL_HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');

fs.mkdirSync(path.dirname(BIN), { recursive: true });
fs.mkdirSync(path.dirname(KEYCHAIN), { recursive: true });
fs.writeFileSync(
  BIN,
  `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const argv = process.argv.slice(2);
const ctl = fs.existsSync(${JSON.stringify(CONTROL)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(CONTROL)}, 'utf8')) : {};
const force = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === 'true';
const file = path.join(process.env.HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
const keychain = ${JSON.stringify(KEYCHAIN)};
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ argv, home: process.env.HOME, force }) + '\\n');
const signedIn = () => ctl.envAuth || (!force && fs.existsSync(keychain)) || fs.existsSync(file);
if (argv[0] === '--help') {
  console.log('Usage of agy:\\n\\nAvailable subcommands:\\n  help            Show help for subcommands\\n' + (ctl.noLogout ? '' : '  login           Sign in to your account\\n  logout          Sign out and clear saved credentials\\n') + '  models          List available models');
  process.exit(0);
}
if (argv[0] === 'models') {
  console.log('Fetching available models...');
  if (!signedIn()) { console.error('Error: Please sign in to view available models. Launch the CLI without arguments to sign in.'); process.exit(1); }
  console.log('gemini-4-neon-high\\tGemini 4 Neon (High)\\nclaude-opus-5-5-high\\tClaude Opus 5.5 (High)');
  process.exit(0);
}
if (argv[0] === 'logout') {
  if (force) { if (!ctl.stubborn) fs.rmSync(file, { force: true }); }
  else fs.rmSync(keychain, { force: true });
  console.log('Signed out.');
  process.exit(0);
}
console.error('fake agy: unsupported ' + argv.join(' '));
process.exit(2);
`,
  { mode: 0o755 },
);

process.env.UPA_HOME = path.join(ROOT, 'home');
process.env.UPA_AGY_BIN = BIN;
process.env.UPA_AGY_HOME = REAL_HOME;
process.env.UPA_TMUX_SOCKET = `upa-test-nat-w5-agy-${process.pid}`;
for (const k of ['AGY_ADC_AUTH', 'GOOGLE_APPLICATION_CREDENTIALS', 'AGY_LLM_GATEWAY_API_KEY', 'AGY_LLM_GATEWAY_URL', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'UPA_SECRETS_FILE']) delete process.env[k];

const proto = await import('../server/agyproto.ts');
const agy = await import('../server/agy.ts');
const engines = await import('../server/enginelogin.ts');
const { engineAllowlist } = await import('../server/engineguard.ts');
const { harnessInfo } = await import('../server/harness.ts');
const { paths } = await import('../server/config.ts');

const control = (c: Record<string, unknown>) => fs.writeFileSync(CONTROL, JSON.stringify(c));
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const signInWithKriya = () => (fs.mkdirSync(path.dirname(TOKEN), { recursive: true }), fs.writeFileSync(TOKEN, '{"fake":"token"}', { mode: 0o600 }));
const signInInTerminalKeychain = () => fs.writeFileSync(KEYCHAIN, 'keychain item');
const reset = () => {
  for (const f of [TOKEN, KEYCHAIN, CONTROL, LOG]) fs.rmSync(f, { force: true });
  delete process.env.AGY_ADC_AUTH;
  engines.setAgyProbeLaunch(null);
};
afterEach(reset);

// ---------------------------------------------------------------- NAT-AGY2: one credential view

test('NAT-AGY2: every agy Kriya runs keeps the sign-in in agy’s file store (the engine guard has no Keychain)', () => {
  assert.equal(proto.AGY_AUTH_ENV.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, 'true');
  assert.equal(proto.AGY_AUTH_ENV.AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
  // The interactive sign-in / sign-out, the probe and the tmux turn line all carry it.
  assert.deepEqual(engines.AGY_ENV(), { HOME: REAL_HOME, ...proto.AGY_AUTH_ENV });
  assert.match(engines.buildAgyStartCmd(BIN, '/usr/bin'), /AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true '.*\/bin\/agy'/);
  assert.match(proto.turnScript({ bin: 'agy', dir: '/s/w', cwd: '/w', realHome: '/h', conversationId: null, install: false }), /AGY_CLI_DISABLE_AUTO_UPDATE=true AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true HOME='\/s\/w\/agy' "\$agy_b"/);
  // Why: the agy engine plan opens ~/.gemini (its file store) but never securityd, on every platform.
  const allow = engineAllowlist('agy', '/Users/asha');
  assert.equal(allow.keychain, false);
  assert.ok(allow.rw.includes('/Users/asha/.gemini'));
  assert.equal(proto.agyAuthDir('/Users/asha/'), '/Users/asha/.gemini/antigravity-cli');
  assert.ok(proto.isAgyTokenFile('antigravity-oauth-token') && proto.isAgyTokenFile('jetski-standalone-oauth-token'));
  assert.ok(!proto.isAgyTokenFile('antigravity-csrf-token') && !proto.isAgyTokenFile('installation_id') && !proto.isAgyTokenFile('settings.json'));
});

test('NAT-AGY2: the status probe runs agy as a session does: a session-style HOME linking the same sign-in, the same env, the same guard', () => {
  signInWithKriya();
  const p = agy.agyProbe(BIN, ['models']);
  // Not native here (no guard): the argv is agy itself; natively it is the agy engine plan's wrap (engineguard.ts).
  assert.deepEqual([p.file, ...p.args], [BIN, 'models']);
  assert.equal(p.guarded, false);
  const probeHome = p.env.HOME!;
  assert.equal(probeHome, path.join(paths.session('.agy-probe'), 'agy'));
  assert.equal(p.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, 'true');
  // A session HOME made the session's way sees the very same token file through its link.
  const sessionHome = proto.sessionHome(paths.session('w-nat'));
  agy.prepareAgyHome(REAL_HOME, sessionHome);
  const inProbe = fs.realpathSync(path.join(probeHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'));
  const inSession = fs.realpathSync(path.join(sessionHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'));
  assert.equal(inProbe, fs.realpathSync(TOKEN));
  assert.equal(inSession, inProbe);
  // The session's own config and rules stay its own (never links to the real ones).
  assert.ok(!fs.lstatSync(path.join(sessionHome, '.gemini', 'config')).isSymbolicLink());
  assert.deepEqual(agy.agyRunEnv(sessionHome), { ...proto.AGY_AUTH_ENV, HOME: sessionHome, ...(process.platform === 'win32' ? { USERPROFILE: sessionHome } : {}) });
});

test('NAT-AGY2 repro: a sign-in only in the Keychain is "not signed in" for Kriya (the master could not use it), with why', async () => {
  signInInTerminalKeychain();
  // What the old probe saw (unguarded, real HOME, keyring first): signed in. The master's agy could not read it.
  assert.equal(engines.readProbe(0, 'gemini-4-neon-high\tGemini 4 Neon (High)'), true);
  assert.equal(await engines.signedIn('agy'), false, 'no false "● signed in"');
  const probe = calls().find((c) => c.argv[0] === 'models' && c.force);
  assert.ok(probe, 'the probe asked agy with the file store forced');
  assert.equal(probe.home, path.join(paths.session('.agy-probe'), 'agy'), 'in a session-style HOME, not the real one');
  const f = await engines.poll('agy');
  assert.equal(f.signedIn, false);
  assert.equal(f.note, engines.agyKeychainNote());
  assert.match(f.note!, /own sign-in is in [\s\S]*sign in once from Kriya/i);
  // The models and quota follow the same answer: none.
  assert.deepEqual((await engines.agyModels()).models, []);
});

test('NAT-AGY2: a sign-in made with Kriya (agy’s file) is signed in for the probe and for every session HOME', async () => {
  signInWithKriya();
  const m = await engines.agyModels(true);
  assert.equal(m.signedIn, true);
  assert.deepEqual(m.models.map((x) => x.id), ['gemini-4-neon-high', 'claude-opus-5-5-high']);
  assert.equal((await engines.poll('agy')).note, undefined);
});

// ---------------------------------------------------------------- NAT-AGY3: sign out that works

test('NAT-AGY3: Sign out runs `agy logout` for both stores, ends signed out with no error, and signing in again works at once', async () => {
  signInWithKriya();
  signInInTerminalKeychain();
  assert.equal((await engines.agyModels(true)).signedIn, true);
  fs.rmSync(LOG, { force: true });
  const f = await engines.act('agy', 'logout', {});
  assert.equal(f.signedIn, false);
  assert.equal(f.error, undefined, 'no "last action failed"');
  assert.equal(f.forceable, undefined);
  const outs = calls().filter((c) => c.argv[0] === 'logout');
  assert.deepEqual(outs.map((c) => c.force), [true, false], 'the file store, then the keyring (a terminal sign-in)');
  assert.ok(!fs.existsSync(TOKEN) && !fs.existsSync(KEYCHAIN));
  assert.ok(!calls().some((c) => c.argv.length === 0), 'never the TUI and its /logout');
  // Signed in again right away.
  signInWithKriya();
  assert.equal((await engines.agyModels(true)).signedIn, true);
});

test('NAT-AGY3: agy 1.5.16 has no `agy logout`: Sign out removes agy’s file store (where Kriya’s sign-in is)', async () => {
  control({ noLogout: true });
  signInWithKriya();
  const f = await engines.act('agy', 'logout', {});
  assert.equal(f.signedIn, false);
  assert.equal(f.error, undefined);
  assert.ok(!fs.existsSync(TOKEN));
  assert.ok(fs.existsSync(path.dirname(TOKEN)), 'only the sign-in file, never agy’s conversations');
  assert.ok(!calls().some((c) => c.argv[0] === 'logout'));
});

test('NAT-AGY3: a sign-out that leaves a sign-in offers Force sign out, which removes it; then sign in again', async () => {
  control({ stubborn: true }); // agy's logout says "Signed out." but its file stays
  signInWithKriya();
  fs.writeFileSync(path.join(path.dirname(TOKEN), 'installation_id'), 'keep me');
  const f = await engines.act('agy', 'logout', {});
  assert.equal(f.signedIn, true);
  assert.equal(f.forceable, true);
  assert.match(f.error!, /still has a saved sign-in \(its sign-out said: Signed out\.\)\. Force sign out removes it/);
  assert.doesNotMatch(f.error!, /\/logout/, 'never "sign out in agy itself with /logout"');
  const g = await engines.act('agy', 'force-logout', {});
  assert.equal(g.signedIn, false);
  assert.equal(g.error, undefined);
  assert.ok(!fs.existsSync(TOKEN));
  assert.equal(fs.readFileSync(path.join(path.dirname(TOKEN), 'installation_id'), 'utf8'), 'keep me', 'agy’s other files stay');
  signInWithKriya();
  assert.equal((await engines.agyModels(true)).signedIn, true);
});

test('NAT-AGY3: signed in through the environment (AGY_ADC_AUTH): the answer names it, no Force offered', async () => {
  control({ envAuth: true });
  process.env.AGY_ADC_AUTH = '1';
  const f = await engines.act('agy', 'force-logout', {});
  assert.equal(f.signedIn, true);
  assert.equal(f.forceable, false);
  assert.match(f.error!, /through AGY_ADC_AUTH/);
  assert.deepEqual(engines.agyEnvAuth({ GOOGLE_APPLICATION_CREDENTIALS: '/k.json', PATH: '/bin' }), ['GOOGLE_APPLICATION_CREDENTIALS']);
});

test('NAT-AGY3: the route takes force-logout for every engine', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'one.ts'), 'utf8');
  // NAT-WIN5 adds Antigravity's import (Use the Antigravity sign-in on this PC) and test (a guarded test reply).
  assert.match(src, /\(start\|code\|key\|cancel\|logout\|force-logout\|install\|import\|test\)/);
});

// ---------------------------------------------------------------- NAT-AGY1: a real context %

// agy 1.5.28's own events (a resumed turn with a tool call, trimmed): each model call's usage on its agent_response
// step, the turn's sum on the result.
const REAL_TURN = [
  { event: 'step_update', step_update: { conversation_id: 'c1', step_index: 2, state: 'DONE', step_type: 'user_input' } },
  { event: 'step_update', step_update: { conversation_id: 'c1', step_index: 4, state: 'DONE', step_type: 'agent_response', text_delta: '', usage: { input_tokens: 2449, output_tokens: 116, thinking_tokens: 75, cache_read_tokens: 7200, total_tokens: 2565 } } },
  { event: 'step_update', step_update: { conversation_id: 'c1', step_index: 5, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'echo kriya' } } } },
  { event: 'step_update', step_update: { conversation_id: 'c1', step_index: 5, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'echo kriya' } } } },
  { event: 'step_update', step_update: { conversation_id: 'c1', step_index: 6, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'do' } },
  { event: 'step_update', step_update: { conversation_id: 'c1', step_index: 6, state: 'DONE', step_type: 'agent_response', text_delta: 'ne', usage: { input_tokens: 2200, output_tokens: 106, thinking_tokens: 104, cache_read_tokens: 7600, total_tokens: 2306 } } },
  { event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: 'done', num_turns: 2, usage: { input_tokens: 14052, output_tokens: 244, thinking_tokens: 199, cache_read_tokens: 14800, total_tokens: 14296 } } },
].map((e) => JSON.stringify(e));

test('NAT-AGY1: the context is the turn’s last model call (uncached + cached prompt + answer), not the turn’s sum', () => {
  const p = new proto.AgyParser();
  for (const l of REAL_TURN) p.feed(l);
  assert.deepEqual(p.lastCall, { input: 2200, cached: 7600, output: 106 });
  assert.equal(proto.agyContextTokens(p.lastCall!), 9906);
  assert.equal(proto.agyContextPct(p.lastCall, 'gemini-4-neon-high'), 1); // 9906 of 1M
  assert.equal(proto.agyContextPct(p.lastCall, 'Claude Opus 5.5 (High)'), 5); // 9906 of 200k
  assert.equal(p.usage!.input_tokens, 14052, 'the cumulative usage is kept for the token counts');
  // A build with no per-call usage: the result's (more than the context: compacts early, never late).
  const q = new proto.AgyParser();
  q.feed(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'hi', usage: { input_tokens: 9403, output_tokens: 22, cache_read_tokens: 0 } } }));
  assert.deepEqual(q.lastCall, { input: 9403, cached: 0, output: 22 });
  assert.equal(proto.agyContextPct(null, 'gemini-4-neon-high'), null);
  assert.equal(proto.agyContextPct({ input: 0, cached: 0, output: 0 }, ''), null);
  assert.equal(proto.agyContextPct({ input: 5_000_000, cached: 0, output: 0 }, ''), 100, 'capped');
});

test('NAT-AGY1: the model windows (Gemini 1M, Claude 200k, GPT, unknown the safe 200k); agy reports a context %', () => {
  for (const m of ['', 'Antigravity default', 'gemini-4-hydrogen-high', 'Gemini 4 Carbon (Medium)', 'gemini-pro-orchestrator', 'Orchestrator (Neon)']) assert.equal(proto.agyContextWindow(m), 1_000_000, m);
  for (const m of ['claude-opus-5-5-high', 'Claude Sonnet 5.5 (Low)']) assert.equal(proto.agyContextWindow(m), 200_000, m);
  assert.equal(proto.agyContextWindow('gpt-oss-120b-medium'), 131_072);
  assert.equal(proto.agyContextWindow('gpt-5.5'), 400_000);
  assert.equal(proto.agyContextWindow('some-new-model'), 200_000);
  // 72% on Gemini 4 crosses the master's 70%.
  assert.equal(proto.agyContextPct({ input: 72_000, cached: 647_800, output: 200 }, 'gemini-4-neon-high'), 72);
  assert.equal(harnessInfo('agy').caps.contextPct, true);
  assert.equal(harnessInfo('codex').caps.contextPct, false);
});
