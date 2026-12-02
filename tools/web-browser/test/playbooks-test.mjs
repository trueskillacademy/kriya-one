// browser_open's playbook hint (lib/playbooks.mjs): the agent's playbook_hint verb names the playbooks for the site the
// page landed on; no hint (and no delay) for other pages, outside upa, on an error or a slow answer.
//   node tools/web-browser/test/playbooks-test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { playbookNote } from '../lib/playbooks.mjs';

const LINE = 'playbooks: Download Form 26AS (company, pb_00000000aa); read one first (playbook_get)';
const seen = [];
// The agent's verb, as the seeded launchpad answers it: playbooks for incometax.gov.in and its subdomains.
const upa = async (verb, args) => {
  seen.push([verb, args]);
  const host = new URL(args.url).hostname;
  return { line: host === 'incometax.gov.in' || host.endsWith('.incometax.gov.in') ? LINE : '' };
};

test('a page on a site with playbooks: the result names them on a line of its own', async () => {
  assert.equal(await playbookNote(upa, 'https://eportal.incometax.gov.in/iec/foservices/#/login'), `\n${LINE}`);
  assert.deepEqual(seen.at(-1), ['playbook_hint', { url: 'https://eportal.incometax.gov.in/iec/foservices/#/login' }]);
});

test('no hint elsewhere, for non-web pages, outside upa, on an error or when the agent is slow', async () => {
  assert.equal(await playbookNote(upa, 'https://example.test/'), '');
  const n = seen.length;
  assert.equal(await playbookNote(upa, 'about:blank'), '');
  assert.equal(await playbookNote(upa, '?'), '');
  assert.equal(seen.length, n, 'not even asked');
  assert.equal(await playbookNote(async () => { throw new Error('not running inside upa (UPA_API/UPA_TOKEN missing)'); }, 'https://incometax.gov.in/'), '');
  const t0 = Date.now();
  assert.equal(await playbookNote(() => new Promise(() => {}), 'https://incometax.gov.in/', 100), '');
  assert.ok(Date.now() - t0 < 1000);
});
