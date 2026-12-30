import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseGuide } from '../web/help/helplib.js';
// @ts-expect-error a page's own script
import { tick } from '../web/universe/newapp/agents.js';
// @ts-expect-error a page's own script
import { OFFERED } from '../web/help/offered.js';

// "AI agents can use this app" is offered or not by one switch: OFFERED in web/help/offered.js. Off means: not
// in the form, the guide or the notes of a version. An app that has it goes on (osnewapp-agents.test.ts).

const read = (...f: string[]) => fs.readFileSync(path.join(import.meta.dirname, '..', ...f), 'utf8');
const SAID = /AI agents/;
const all = (offered?: boolean) => parseGuide(read('web', 'help', 'guide.md'), offered).map((s: any) => `${s.title}\n${s.body}`).join('\n');

test('the form: with the switch, and only for the web app', () => {
  assert.match(tick('web', false, true), SAID);
  assert.equal(tick('web', true, false), '');
  assert.equal(tick('desk', true, true), '');
  assert.equal(tick('web', false) !== '', OFFERED, 'what is shown follows the switch');
});
test('the guide: with the switch; the rest of it is the same, and no mark is left in it', () => {
  assert.match(all(true), /Tick this in \*\*Add New App\*\*/);
  assert.match(all(true), /A web app has a tick box/);
  assert.doesNotMatch(all(false), /AI agents|tick box for|\/mcp|See or take back access/);
  assert.match(all(false), /\*\*Build it\*\*\.\n+ {2}On a Mac there is a third kind/, 'the lines around it stay together');
  for (const on of [true, false]) assert.doesNotMatch(all(on), /<!-- \/?agents/);
  assert.equal(all(), all(OFFERED));
});
test('the notes of the newest version say nothing of it while it is off', () => {
  for (const f of [['CHANGELOG.md'], ['docs', 'WHATS-NEW.md']]) {
    const newest = read(...f).split(/^## /m)[1]!;
    assert.ok(OFFERED || !SAID.test(newest), `${f.at(-1)} still says it`);
  }
});
