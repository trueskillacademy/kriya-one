import assert from 'node:assert/strict';
import type http from 'node:http';
import { test } from 'node:test';
import { loginLocation, loginNotice } from '../server/relogin.ts';
import { renderLogin } from '../server/brand.ts';

// Item 88 (b21): the panel's password page says why it shows and which password it wants (server/relogin.ts). The

const req = (cookie?: string) => ({ headers: cookie === undefined ? {} : { cookie } }) as http.IncomingMessage;
const page = (q: string) => loginNotice(new URL(`http://x/login${q}`));

test('a page request with the session cookie still sent (ended, forged) says "expired"; without one, plain /login', () => {
  assert.equal(loginLocation(req(), 'kriya_auth_a'), '/login');
  assert.equal(loginLocation(req('other=1'), 'kriya_auth_a'), '/login');
  assert.equal(loginLocation(req('kriya_auth_ab=s.x.y'), 'kriya_auth_a'), '/login', 'another agent’s cookie');
  assert.equal(loginLocation(req('kriya_auth_a='), 'kriya_auth_a'), '/login', 'an empty one');
  assert.equal(loginLocation(req('x=1; kriya_auth_a=s.e30.sig'), 'kriya_auth_a'), '/login?expired=1');
});

test('the notice: wrong password, expired, nothing', () => {
  assert.equal(page('?failed=1'), 'That password is not right.');
  assert.match(page('?expired=1')!, /expired\. Open it again from Kriya/);
  assert.equal(page(''), null);
});

test('the page names the password it wants and asks a launchpad around it to sign in again', () => {
  const html = renderLogin(undefined, page('?expired=1'));
  assert.match(html, /not your Kriya account password/);
  assert.match(html, /role="alert">Your sign-in to this assistant expired/);
  assert.match(html, /window\.parent\.postMessage\(\{ type: 'upa:lp-reauth' \}, '\*'\)/);
  assert.match(renderLogin(undefined, true), /That password is not right/);
  assert.doesNotMatch(renderLogin(), /role="alert"/, 'no notice: no error line');
});
