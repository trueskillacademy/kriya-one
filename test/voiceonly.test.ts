import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buttonLabel, cancellable, lastExchange, phaseHint, phaseLine, phaseOf, PHASES, swipeCancels, tapAction } from '../web/voiceonlylib.js';

// Voice-only mode's state machine (0.4.11 MV2, web/voiceonlylib.js): the phase from the recorder, the reply and the
// assistant; what a tap does in each; the state line and hint; when a swipe cancels; the last exchange shown small.
// The screen in the panel: test/mobilevoice-browser.test.ts.

test('the phase: recording wins, then sending, speaking, thinking, a failed take, else ready', () => {
  assert.equal(phaseOf({}), 'ready');
  assert.equal(phaseOf({ voiceState: 'rec', speaking: true, thinking: true }), 'listening');
  assert.equal(phaseOf({ voiceState: 'busy', thinking: true }), 'sending');
  assert.equal(phaseOf({ speaking: true, thinking: true }), 'speaking');
  assert.equal(phaseOf({ thinking: true, failed: true }), 'thinking');
  assert.equal(phaseOf({ failed: true }), 'error');
});

test('a tap: start when ready, after an error, over the thinking or the reply; send while listening; nothing while sending', () => {
  const want = { ready: 'start', listening: 'send', sending: 'none', thinking: 'start', speaking: 'start', error: 'start' } as const;
  for (const p of PHASES) assert.equal(tapAction(p), want[p], p);
});

test('a full cycle as the screen sees it: ready → listening → sending → thinking → speaking → ready', () => {
  const steps = [
    [{}, 'ready', 'start'],
    [{ voiceState: 'rec' }, 'listening', 'send'],
    [{ voiceState: 'busy' }, 'sending', 'none'],
    [{ thinking: true }, 'thinking', 'start'],
    [{ speaking: true }, 'speaking', 'start'],
    [{}, 'ready', 'start'],
  ] as const;
  for (const [s, phase, tap] of steps) {
    assert.equal(phaseOf(s), phase);
    assert.equal(tapAction(phaseOf(s)), tap);
  }
});

test('the state line, the hint and the button name', () => {
  assert.equal(phaseLine('listening', 64.4), '// listening · 1:04');
  assert.equal(phaseLine('ready', 99), '// ready');
  assert.equal(phaseLine('error'), '// not sent');
  assert.equal(phaseHint('listening'), 'Tap to send');
  assert.equal(phaseHint('speaking'), 'Tap to interrupt and talk');
  assert.equal(buttonLabel('ready'), 'Tap to talk');
  assert.equal(buttonLabel('listening'), 'Tap to send (listening)');
  assert.equal(buttonLabel('sending'), 'Sending…');
  // NAT-HANDSFREE1: voice-only mode Hands-free tab hints & calibrating state
  assert.match(phaseHint('ready', { mode: 'hands-free' }), /talk|pause/i);
  assert.match(phaseHint('listening', { mode: 'hands-free' }), /pause|send/i);
  assert.equal(phaseLine('ready', 0, { calibrating: true }), '// calibrating');
  assert.match(phaseHint('ready', { mode: 'hands-free', calibrating: true }), /Calibrating background noise/i);
});

test('cancel (× or swipe) only while there is something to cancel; a swipe is long and one way, never up', () => {
  assert.equal(cancellable('listening'), true);
  assert.equal(cancellable('sending'), true);
  assert.equal(cancellable('speaking'), true);
  assert.equal(cancellable('ready'), false);
  assert.equal(cancellable('thinking'), false);
  assert.equal(swipeCancels({ dx: 120, dy: 10 }), true, 'sideways');
  assert.equal(swipeCancels({ dx: -120, dy: 10 }), true, 'the other way');
  assert.equal(swipeCancels({ dx: 5, dy: 140 }), true, 'down');
  assert.equal(swipeCancels({ dx: 5, dy: -140 }), false, 'up: a scroll');
  assert.equal(swipeCancels({ dx: 60, dy: 0 }), false, 'too short');
  assert.equal(swipeCancels({ dx: 100, dy: 90 }), false, 'diagonal');
  assert.equal(swipeCancels({ dx: 150, dy: 0 }, 'ready'), false, 'nothing to cancel');
});

test('the last exchange: the user\'s newest message and the newest reply after it (its SAY line)', () => {
  assert.deepEqual(lastExchange([]), { said: '', heard: '' });
  const chat = [
    { role: 'user', text: 'old question' },
    { role: 'assistant', text: 'old answer' },
    { role: 'user', text: 'what is next' },
    { role: 'event', text: 'tool ran' },
    { role: 'assistant', text: 'A long **markdown** reply.', meta: { say: 'The short spoken line.' } },
  ];
  assert.deepEqual(lastExchange(chat), { said: 'The short spoken line.', heard: 'what is next' });
  assert.deepEqual(lastExchange([{ role: 'user', text: 'only me' }]), { said: '', heard: 'only me' });
  // Asked, no reply yet: the older reply isn't paired with the new question.
  assert.deepEqual(lastExchange([{ role: 'assistant', text: 'Good morning.' }, { role: 'user', text: 'what now' }]), { said: '', heard: 'what now' });
  assert.deepEqual(lastExchange([{ role: 'assistant', text: 'Good morning.' }]), { said: 'Good morning.', heard: '' });
});
