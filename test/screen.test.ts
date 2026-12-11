import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promptStillPending, readScreen } from '../server/screen.ts';

const RULE = '─'.repeat(60);
const box = (input = '') => [RULE, `❯ ${input}`, RULE, '  assistant · Opus · $0.12 · context 3%'].join('\n');

test('idle: an empty input box', () => {
  assert.equal(readScreen(`Welcome\n\n${box()}`, true).status, 'idle');
});

test('working: the spinner line says esc to interrupt', () => {
  const r = readScreen(`● Bash(ls)\n✻ Rendering carousel… (12s · esc to interrupt)\n\n${box()}`, true);
  assert.equal(r.status, 'working');
  assert.equal(r.activity, '✻ Rendering carousel…');
});

// Claude Code 2.1.3xx no longer says "esc to interrupt": the spinner is a glyph, a verb with "…" and (time · tokens).
// Seen on a joined machine while a host worker was mid-turn (#42: messages were queued instead of typed in).
test('working: the current spinner line, without esc to interrupt', () => {
  const screen = [
    '  Searched for 1 pattern (ctrl+o to expand)',
    '',
    '✢ Grooving… (46s · ↓ 3.6k tokens)',
    "  ⎿  Tip: Use /btw to ask a quick side question without interrupting Claude's current work",
    '',
    `${'─'.repeat(60)} host worker kriya-autocompact ─`,
    '❯ ',
    RULE,
    '  host worker kriya-autocompact · Opus 5.5 · $5.67 · context 22%',
    '  ⏵⏵ don\'t ask on · 1 shell',
    '',
    '  ● main',
    '  ◯ general-purpose  Items 39+40 voice replay/routing                    28s · ↓ 60.3k tokens',
  ].join('\n');
  const r = readScreen(screen, true);
  assert.equal(r.status, 'working');
  assert.equal(r.activity, '✢ Grooving…');
  for (const spin of ['· Doodling… (1m 19s · ↓ 5.2k tokens · thought for 3s)', '✻ Forging… (1m 47s · ↓ 6.2k tokens · still thinking with medium effort)', '* Hashing… (1h 2m 3s)', '✽ Flambéing…']) {
    assert.equal(readScreen(`● Bash(ls)\n${spin}\n\n${box()}`, true).status, 'working', spin);
  }
});

test('idle: a finished turn\'s summary line, a "Waiting for" note and replies with "…" are not a spinner', () => {
  for (const line of ['✻ Baked for 42s · done 11:53 AM', '✻ Churned for 3m 33s · done 12:09 PM · 1 shell still running', '✻ Waiting for 2 background agents to finish', '● Waiting for the full run…', '  - and so on…']) {
    assert.equal(readScreen(`${line}\n\n${box()}`, true).status, 'idle', line);
  }
});

test('trust prompt for a new folder', () => {
  const r = readScreen('Do you trust the files in this folder?\n❯ 1. Yes, proceed\n  2. No, exit', true);
  assert.equal(r.status, 'attention');
  assert.equal(r.trustPrompt, true);
});

test('trust words in a reply above an idle input box are not a trust prompt', () => {
  const r = readScreen(`● a first-run prompt, such as "do you trust this folder?", appearing early\n${box()}`, true);
  assert.equal(r.status, 'idle');
  assert.equal(r.trustPrompt, undefined);
});

test('a dialog (under its own rule) below the last input box needs attention; an old question above it does not', () => {
  const live = readScreen(`${box()}\n${RULE}\n Bash command\n Do you want to proceed?\n ❯ 1. Yes\n   2. No`, true);
  assert.equal(live.status, 'attention');
  assert.equal(live.waitingFor, 'Do you want to proceed?');
  const old = readScreen(` Do you want to proceed?\n ❯ 1. Yes\n\n${box()}`, true);
  assert.equal(old.status, 'idle');
});

test('exited when claude is not running', () => {
  assert.equal(readScreen(box(), false).status, 'exited');
});

test('starting before the first input box appears', () => {
  assert.equal(readScreen('Loading…', true).status, 'starting');
});

test('pasted text still in the input box', () => {
  assert.equal(promptStillPending(box('[Pasted text #1 +12 lines]')), true);
  assert.equal(promptStillPending(box()), false);
});

test('the rule above the input box may carry the session name', () => {
  const named = [`${'─'.repeat(80)} assistant ─`, '❯ Try "write a test for <filepath>"', RULE].join('\n');
  assert.equal(readScreen(named, true).status, 'idle');
});

// Claude Code 2.1.318+: a stored claude.ai login that reached its time limit (or expired, or was revoked) ends the turn
// with this line and no Stop hook; the session would sit as "working" (item 82). The turn's last reply only.
test('login expired: the last reply says the login reached its time limit', () => {
  for (const line of ['Login reached its time limit · Please run /login', 'Login expired · Please run /login', 'OAuth token revoked · Please run /login', 'API Error: 401 Login reached its time limit · Please run /login']) {
    const r = readScreen(`❯ do the task\n  ⎿  ${line}\n\n${box()}`, true);
    assert.equal(r.status, 'idle', line);
    assert.equal(r.loginExpired, true, line);
    assert.equal(r.waitingFor, 'Claude login expired');
  }
  const failed = readScreen(`● Failed to authenticate: this login reached its time limit and cannot be renewed. Run \`claude auth login\` to sign in again\n\n${box()}`, true);
  assert.equal(failed.loginExpired, true);
  // An older line, with a later reply under it, doesn't count; nor does a reply that quotes it, nor a working session.
  assert.equal(readScreen(`  ⎿  Login expired · Please run /login\n\n❯ go on\n● Done, all good.\n\n${box()}`, true).loginExpired, undefined);
  assert.equal(readScreen(`● The log said "Login expired · Please run /login" yesterday; it works now.\n\n${box()}`, true).loginExpired, undefined);
  assert.equal(readScreen(`  ⎿  Login expired · Please run /login\n✢ Grooving… (3s · ↓ 1k tokens)\n\n${box()}`, true).status, 'working');
});

test('signed out: Claude Code says "Not logged in" below the input box', () => {
  const r = readScreen(`${box()}  Not logged in · Run /login`, true);
  assert.equal(r.status, 'idle');
  assert.equal(r.signedOut, true);
  assert.match(r.waitingFor!, /^Not signed in to Claude: sign in/);
  const reply = readScreen(`❯ hi\n  ⎿  Not logged in · Please run /login\n\n${box()}  Not logged in · Run /login`, true);
  assert.equal(reply.signedOut, true);
  // An old "Not logged in" reply from before the sign-in, above the box, doesn't count.
  assert.equal(readScreen(`  ⎿  Not logged in · Please run /login\n\n${box()}`, true).signedOut, undefined);
});

// Item 93: Claude Code ends a turn on an API error (after its own retries) with no Stop hook; the screen says so.
test('apiError: the last reply ends on "API Error: …" (no Stop hook comes)', () => {
  for (const line of [
    '  ⎿  API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"},"request_id":"req_011"}',
    '  ⎿  API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
    '  ⎿  API Error: Connection error.',
    '● API Error: Request timed out.',
    'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"messages: text content blocks must be non-empty"}}',
  ]) {
    const r = readScreen(`❯ [master] go on\n\n● Bash(npm test)\n  ⎿  ok\n${line}\n\n${box()}`, true);
    assert.equal(r.status, 'idle', line);
    assert.match(r.apiError ?? '', /^API Error\b/, line);
  }
});

test('apiError: not while Claude Code still retries, not an old one above the last prompt, not quoted in a reply', () => {
  const retrying = readScreen(`❯ go\n  ⎿  API Error (500 Internal server error) · Retrying in 4 seconds… (attempt 3/10)\n✶ Cogitating… (2m 3s · ↓ 1.2k tokens)\n\n${box()}`, true);
  assert.equal(retrying.status, 'working');
  assert.equal(retrying.apiError, undefined);
  assert.equal(readScreen(`  ⎿  API Error: Connection error.\n\n❯ [upa] continue\n● Picked up where I left off; all done.\n\n${box()}`, true).apiError, undefined);
  assert.equal(readScreen(`❯ what happened?\n● The log said "API Error: 500" earlier; it works now.\n\n${box()}`, true).apiError, undefined);
  // A login that expired is its own case (loginExpired), not a retryable API error.
  const login = readScreen(`❯ go\n  ⎿  API Error: 401 Login reached its time limit · Please run /login\n\n${box()}`, true);
  assert.equal(login.loginExpired, true);
  assert.equal(login.apiError, undefined);
});

// macOS launchd / C locale + Claude Code v2.1.345: ASCII `>` prompt with minimal/no `────` box rule above it.
test('macOS Claude Code v2.1.345: ASCII > prompt with no rule above it and footer right below reads as idle', () => {
  const macScreen = [
    'Claude Code v2.1.345',
    'Opus 5.5 · Claude Max',
    '~/Kriya/assistant/agent/master',
    '',
    '> Try "how do I log an error?"',
    '  assistant · Opus 5.5 · $0 · context 0%',
    "  ⏵⏵ don't ask on (shift+tab to cycle)",
  ].join('\n');
  assert.equal(readScreen(macScreen, true).status, 'idle');

  // Same shape with Unicode ❯ and no rule above it
  const macUnicode = [
    'Claude Code v2.1.345',
    '',
    '❯ Try "how do I log an error?"',
    '  assistant · Opus 5.5 · $0 · context 0%',
    "  ⏵⏵ don't ask on",
  ].join('\n');
  assert.equal(readScreen(macUnicode, true).status, 'idle');

  // ASCII ---- rules around an ASCII > prompt (even without a footer)
  const asciiRule = '-'.repeat(60);
  const asciiBox = [asciiRule, '> ', asciiRule].join('\n');
  assert.equal(readScreen(`Welcome\n\n${asciiBox}`, true).status, 'idle');
  assert.equal(promptStillPending([asciiRule, '> [Pasted text #1 +5 lines]', asciiRule].join('\n')), true);
  assert.equal(promptStillPending(asciiBox), false);
});

test('macOS Claude Code v2.1.345: working detection (spinner above or footer esc to interrupt) with no rule around > prompt', () => {
  const withSpinner = [
    '● Bash(ls)',
    '✢ Grooving… (12s · ↓ 1.2k tokens)',
    '> ',
    '  assistant · Opus 5.5 · $0.05 · context 2%',
    "  ⏵⏵ don't ask on (shift+tab to cycle)",
  ].join('\n');
  const r1 = readScreen(withSpinner, true);
  assert.equal(r1.status, 'working');
  assert.equal(r1.activity, '✢ Grooving…');

  const withFooterEsc = [
    '● Bash(ls)',
    '> ',
    '  assistant · Opus 5.5 · $0.05 · context 2%',
    "  ⏵⏵ don't ask on (shift+tab to cycle) · esc to interrupt",
  ].join('\n');
  assert.equal(readScreen(withFooterEsc, true).status, 'working');
});

test('ASCII > markdown quotes never mis-trigger idle, and dialogs with plan mode text still need attention', () => {
  // Markdown blockquote in output with no footer and no input box stays "starting", never "idle".
  const markdownOnly = [
    '● Here is a quote from the docs:',
    '> This is a markdown blockquote',
    '> Another quoted line',
    'Loading…',
  ].join('\n');
  assert.equal(readScreen(markdownOnly, true).status, 'starting');

  // Earlier ASCII rule + > blockquote in scrollback does not shadow the real rule-less prompt at the bottom.
  const scrollbackQuote = [
    '● Summary:',
    '----------------',
    '> quoted markdown text',
    '● Done.',
    '> ',
    '  assistant · Opus 5.5 · $0.10 · context 4%',
    "  ⏵⏵ don't ask on (shift+tab to cycle)",
  ].join('\n');
  assert.equal(readScreen(scrollbackQuote, true).status, 'idle');
  assert.equal(promptStillPending(scrollbackQuote), false);

  // Numbered dialog options mentioning "plan mode" or ASCII "> 1." still read as attention, not idle.
  const planDialog = [
    'Do you want to proceed?',
    '❯ 1. Yes',
    '  2. No, switch to plan mode',
  ].join('\n');
  assert.equal(readScreen(planDialog, true).status, 'attention');

  const asciiTrust = [
    'Do you trust the files in this folder?',
    '> 1. Yes, proceed',
    '  2. No, exit',
  ].join('\n');
  const rTrust = readScreen(asciiTrust, true);
  assert.equal(rTrust.status, 'attention');
  assert.equal(rTrust.trustPrompt, true);
});
