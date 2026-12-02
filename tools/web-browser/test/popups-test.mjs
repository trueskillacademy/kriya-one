// The words behind the pop-up handling (lib/popups.mjs, item N18): how a consent banner's buttons rank (decline first,
// "Accept all" last), which controls close an overlay (never its call-to-action), what kind a layer is, and when the
// agent's own words mean the pop-up (left alone). The browser side: popups.browser.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.WEB_BROWSER_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-popups-unit-'));
const P = await import('../lib/popups.mjs');
const kind = (l) => P.consentRank(l)?.kind ?? null;

// consent buttons
for (const l of ['Reject All', 'Reject all cookies', 'Decline', 'Deny', 'Deny all', 'Refuse all', 'I do not agree', 'I disagree', "Don't accept", 'Continue without accepting', 'Disagree to all', 'No, thank you', 'Reject optional cookies', 'Alle ablehnen', 'Tout refuser', 'Reject non-essential cookies', 'No, thanks'])
  assert.equal(kind(l), 'reject', l);
for (const l of ['Only essential', 'Accept only necessary cookies', 'Necessary cookies only', 'Use necessary cookies only', 'Allow essential cookies', 'Required only', 'Strictly necessary only', 'Only allow essential cookies'])
  assert.equal(kind(l), 'essential', l);
for (const l of ['Close', '×', 'Dismiss', 'Close banner']) assert.equal(kind(l), 'close', l);
for (const l of ['Confirm my choices', 'Save preferences', 'Save & exit', 'Allow selection', 'Save']) assert.equal(kind(l), 'save', l);
for (const l of ['Cookies Settings', 'Manage preferences', 'Customize', 'More options', 'Let me choose', 'Manage options']) assert.equal(kind(l), 'manage', l);
for (const l of ['Accept All Cookies', 'Accept all', 'Allow all', 'Got it', 'OK', 'I agree', 'Agree and close', 'Accept']) assert.equal(kind(l), 'accept', l);
for (const l of ['Buy now', 'Subscribe', '', 'A very long label that goes on and on and on and is certainly not a button of a banner at all'])
  assert.equal(kind(l), null, l);
assert.ok(P.consentRank('Reject All').score > P.consentRank('Only essential').score && P.consentRank('Only essential').score > P.consentRank('Close').score && P.consentRank('Close').score > P.consentRank('Accept all').score, 'decline > essential > close > accept');

// overlay close controls, never a call-to-action
for (const l of ['×', '✕', 'Close', 'Dismiss', 'No thanks', 'No, thanks', 'Not now', 'Maybe later', 'Continue on web', 'Stay on the website', 'Close dialog', 'Minimize', '–', 'Skip'])
  assert.ok(P.closeRank(l) > 0, l);
for (const l of ['Subscribe', 'Sign up', 'Open in app', 'Get the app', 'Start a conversation', 'Try it now', 'Shop the sale', 'Claim my 10% off', 'Accept', 'Continue', 'Yes'])
  assert.equal(P.closeRank(l), 0, l);
assert.ok(P.closeRank('', 'modal-close aria:') > 0, 'an unlabelled button with a close class');
assert.equal(P.closeRank('', 'btn-primary'), 0);
assert.ok(P.closeRank('×') > P.closeRank('No thanks'), '× first');

// what a layer is
assert.equal(P.classify('We use cookies to improve your experience', ''), 'consent');
assert.equal(P.classify('', 'onetrust-banner-sdk'), 'consent');
assert.equal(P.classify('Join our newsletter. Get 10% off. Enter your email', ''), 'newsletter');
assert.equal(P.classify('Flash sale: 20% off everything', ''), 'promo');
assert.equal(P.classify('Our app is better: get the app', ''), 'app');
assert.equal(P.classify('Hi there! How can we help?', ''), 'chat');
assert.equal(P.classify('', 'intercom-launcher'), 'chat');
assert.equal(P.classify('New: Start with AI', ''), 'ai');
assert.equal(P.classify('Saved', 'toast'), 'toast');
assert.equal(P.classify('Choose a store', ''), null);
assert.equal(P.classify('x'.repeat(3000) + ' 20% off', ''), null, 'a whole page is not a pop-up');

// the agent's words mean the pop-up: left alone
const nl = { kind: 'newsletter', name: 'Join our newsletter', controls: [{ label: 'Subscribe', close: 0 }, { label: '×', close: 100 }] };
assert.equal(P.wanted(nl, 'type me@x.com into the newsletter email box'), true);
assert.equal(P.wanted(nl, 'click Subscribe'), true);
assert.equal(P.wanted(nl, 'click Buy now'), false);
assert.equal(P.wanted({ kind: 'consent', name: '', controls: [] }, 'click Accept all in the cookie banner'), true);
assert.equal(P.wanted({ kind: 'consent', name: '', controls: [] }, 'click Buy now'), false);
assert.equal(P.wanted(nl, ''), false);

// memory per site (www. and case folded)
P.remember('WWW.Example.com', { consent: { label: 'Reject All', choice: 'declined' } });
assert.equal(P.recall('example.com').consent.label, 'Reject All');
assert.equal(P.recall('other.example'), null);
assert.equal(P.enabled(), true, 'on by default');
process.env.KRIYA_BROWSER_POPUPS = '0';
assert.equal(P.enabled(), false, 'KRIYA_BROWSER_POPUPS=0 turns it off');
delete process.env.KRIYA_BROWSER_POPUPS;

console.log('popups-test: all passed');
