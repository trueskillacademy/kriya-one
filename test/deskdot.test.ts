import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

// web/deskdot.js: the panel hands Kriya Desktop's dot a caption of each new reply (or an approval waiting) through
// window.UPADesk.dot.caption; in any other browser it does nothing.

const { captionOf, deskCaption, plainLine } = await import(path.join(import.meta.dirname, '..', 'web', 'deskdot.js'));

test('a reply becomes one plain line (its spoken form first); approvals waiting too; other messages not', () => {
  assert.equal(captionOf({ role: 'assistant', text: '**Done.** See [the doc](https://x).\n\n```js\nx\n```' }), 'Done. See the doc.');
  assert.equal(captionOf({ role: 'assistant', text: 'long text', meta: { say: 'Your meeting is at three.' } }), 'Your meeting is at three.');
  assert.equal(captionOf({ role: 'event', text: 'x', meta: { kind: 'approval', approval: { status: 'pending', title: 'Send the mail to Priya' } } }), 'Approval needed: Send the mail to Priya');
  assert.equal(captionOf({ role: 'user', text: 'hello' }), '');
  assert.equal(captionOf({ role: 'event', text: 'x', meta: { kind: 'approval', approval: { status: 'approved', title: 't' } } }), '');
  assert.equal(captionOf({ role: 'assistant', text: 'x'.repeat(500) }).length, 300);
  assert.equal(plainLine('  a\n\n b  '), 'a b');
});

test('sent to UPADesk.dot.caption in Kriya Desktop only', () => {
  const got: string[] = [];
  const desk = { UPADesk: { dot: { caption: (t: string) => got.push(t) } } };
  assert.equal(deskCaption({ role: 'assistant', text: 'Hi' }, desk), true);
  assert.deepEqual(got, ['Hi']);
  assert.equal(deskCaption({ role: 'user', text: 'Hi' }, desk), false);
  assert.equal(deskCaption({ role: 'assistant', text: 'Hi' }, {}), false, 'a browser: nothing');
  assert.equal(deskCaption({ role: 'assistant', text: 'Hi' }, { UPADesk: { run() {} } }), false, 'an older Kriya Desktop without the dot');
  assert.equal(deskCaption({ role: 'assistant', text: 'Hi' }, { UPADesk: { dot: { caption: () => { throw new Error('x'); } } } }), false);
});
