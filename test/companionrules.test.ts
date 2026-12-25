import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INSTRUCTIONS, isCarryOn, isSpokenYes, isStop, parseReply, plainStep, voiceAllowed } from '../server/companionrules.ts';

const ask = (action: string, title = 'Send the mail to Asha?', details = '') => ({ title, details, outward: { action, target: 'Mail' } });

test('voice: sending only; deleting, paying and every kind not known need a click', () => {
  for (const a of ['mail.send', 'desktop.send']) assert.equal(voiceAllowed(ask(a)), true, a);
  for (const a of ['desktop.delete', 'files.delete', 'desktop.pay', 'desktop.install', 'desktop.unknown', 'social.publish', 'shop.create_item', 'evil.send', 'send', '']) assert.equal(voiceAllowed(ask(a)), false, a);
  assert.equal(voiceAllowed({ title: 'x', details: '' }), false, 'no action at all');
  // A question that talks of deleting or paying is not only a sending one, whatever its action says.
  assert.equal(voiceAllowed(ask('mail.send', 'Delete all files?')), false);
  assert.equal(voiceAllowed(ask('mail.send', 'Send it?', 'Then pay the invoice')), false);
});

test('the spoken yes: "approve" and "yes, send it", nothing more', () => {
  for (const s of ['approve', 'Approve.', 'Yes, send it!', 'yes send it please', 'Kriya, approve', 'Yes, approve']) assert.equal(isSpokenYes(s), true, s);
  for (const s of ['yes', 'ok', 'send it', 'do not approve', 'don’t approve', 'yes send it to Ravi instead', 'approve that later', '', null, 7]) assert.equal(isSpokenYes(s), false, String(s));
});

test('stop and carry on said as a sentence', () => {
  for (const s of ['stop', 'Stop!', 'Kriya, stop', 'stop it', 'Stop, stop.']) assert.equal(isStop(s), true, s);
  for (const s of ['stop the music after this song', 'don’t stop', 'bus stop']) assert.equal(isStop(s), false, s);
  assert.equal(isCarryOn('Carry on.'), true);
  assert.equal(isCarryOn('carry on with the second one'), false);
});

test('the reply: the file line taken out, no request says nothing', () => {
  assert.deepEqual(parseReply('Done. The total is 2,450.\nFILE: /home/a/Budget 2026.xlsx'), { text: 'Done. The total is 2,450.', path: '/home/a/Budget 2026.xlsx' });
  assert.deepEqual(parseReply('Done.'), { text: 'Done.', path: null });
  for (const s of ['NO_REQUEST', ' NO_REQUEST. ', '`NO_REQUEST`', '']) assert.equal(parseReply(s), null, s);
});

test('steps in plain words; the helper calls are left out', () => {
  const t = (name: string, summary: string, path?: string) => plainStep({ name, summary, path });
  assert.equal(t('Read', 'Read /home/a/very…', '/home/a/x/Budget.xlsx'), 'Reading Budget.xlsx');
  assert.equal(t('Edit', 'Edit C:\\Users\\a\\Budget.csv', 'C:\\Users\\a\\Budget.csv'), 'Changing Budget.csv');
  assert.equal(t('Bash', '$ Add the rent row'), 'Add the rent row');
  assert.equal(t('WebSearch', 'Search flight prices'), 'Looking up flight prices');
  assert.equal(t('WebFetch', 'Fetch https://www.example.com/a?b=c'), 'Reading example.com');
  assert.equal(t('mcp__desktop__desktop_click', 'desktop.desktop_click {"target":"[3]"}'), 'Clicking');
  assert.equal(t('mcp__web-browser__browser_open', 'x'), 'Using the web browser');
  for (const n of ['TodoWrite', 'ToolSearch', 'mcp__upa__request_approval', 'mcp__upa__progress']) assert.equal(t(n, 'x'), null, n);
  assert.equal(t('SomethingNew', 'x'), 'Working');
});

test('the worker writes for a small window: nothing is read aloud', () => {
  assert.doesNotMatch(INSTRUCTIONS, /aloud|as you would say|spoken repl/i);
  assert.match(INSTRUCTIONS, /only shown as text/);
});
