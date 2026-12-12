import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// E2E-BR1 · scripts/e2e-browser-walkthrough.mjs (the release's real-device browser walkthrough, docs/RELEASING.md
// step 5b): its pass rules and its sign-in, without a real engine. The deterministic CI side of the same bug class
// (a Kriya tool started the way sessions start it can write tool-data/<slug>, every engine × darwin/linux/win32) is
// test/nat-td1-tool-data.test.ts.

const REPO = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(REPO, 'scripts', 'e2e-browser-walkthrough.mjs');
const w = await import(SCRIPT);

test('the prompt and the reply check are the release’s: example.com → IANA', () => {
  assert.match(w.PROMPT, /https:\/\/example\.com/);
  assert.match(w.PROMPT, /More information/);
  assert.deepEqual(w.ENGINES, ['claude', 'codex', 'agy']);
  for (const ok of ['The page title is "IANA-managed Reserved Domains"', 'Example Domains is the first heading']) assert.match(ok, w.REPLY_RE);
  assert.doesNotMatch('I could not open the browser: EPERM', w.REPLY_RE);
});

test('the turn passes only with browser_open and a click that did not fail, whatever the engine calls the tools', () => {
  const claude = [{ tool: 'mcp__web-browser__browser_open', text: 'example.com' }, { tool: 'mcp__web-browser__browser_act', text: 'click More information' }];
  assert.deepEqual([w.judgeSteps(claude).opened, w.judgeSteps(claude).clicked, w.judgeSteps(claude).failed.length], [true, true, 0]);
  const agy = [{ tool: 'browser_open', text: '' }, { tool: 'browser_act', text: '' }];
  assert.equal(w.judgeSteps(agy).clicked, true);
  // NAT-TD1 as it was: browser_open failed (EPERM): no pass.
  const broken = [{ tool: 'mcp__web-browser__browser_open', text: 'example.com', ok: false }];
  const j = w.judgeSteps(broken);
  assert.equal(j.opened, false);
  assert.equal(j.failed.length, 1);
  assert.equal(w.judgeSteps([{ tool: 'WebFetch', text: 'example.com' }]).opened, false, 'a web fetch is not the browser');
});

test('tool-data written: browserd.log, or the files the tool writes on every page, newer than the run', () => {
  const home = tmpDir('kriya-e2e-br-');
  assert.deepEqual(w.toolDataWritten(home, 0).written, []);
  const dir = path.join(home, 'tool-data', 'web-browser');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'browserd.log'), 'old');
  const old = Date.now() / 1000 - 3600;
  fs.utimesSync(path.join(dir, 'browserd.log'), old, old);
  const since = Date.now() - 1000;
  assert.deepEqual(w.toolDataWritten(home, since), { dir, browserdLog: false, written: [] });
  fs.writeFileSync(path.join(dir, 'active.json'), '{}');
  assert.deepEqual(w.toolDataWritten(home, since).written, ['active.json']);
  fs.appendFileSync(path.join(dir, 'browserd.log'), 'new');
  assert.equal(w.toolDataWritten(home, since).browserdLog, true);
});

test('sign-in from the install: its env file and the settings key make the server’s own cookie', () => {
  const inst = tmpDir('kriya-e2e-inst-');
  fs.writeFileSync(path.join(inst, 'kriya-one.env'), `UPA_PORT=8810\nKRIYA_ONE_PORT=8810\nUPA_HOME="${inst}/agent"\n`);
  assert.deepEqual(w.readEnvFile(path.join(inst, 'kriya-one.env')), { UPA_PORT: '8810', KRIYA_ONE_PORT: '8810', UPA_HOME: `${inst}/agent` });
  // server/http.ts authCookie: HMAC-SHA256(config.password = one.json's cookieKey, "upa-auth").
  assert.equal(w.cookieValue('k'.repeat(43)), crypto.createHmac('sha256', 'k'.repeat(43)).update('upa-auth').digest('hex'));
  assert.match(fs.readFileSync(path.join(REPO, 'server', 'http.ts'), 'utf8'), /createHmac\('sha256', config\.password\)\.update\('upa-auth'\)/);
});

test('--list with no instance prints the plan and changes nothing; with no instance and no --list it refuses', () => {
  const l = spawnSync(process.execPath, [SCRIPT, '--list'], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } });
  assert.equal(l.status, 0, l.stderr);
  assert.match(l.stdout, /engines claude, codex, agy, 180 s each/);
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /which Kriya\?/);
});

test('it is a release step on every OS, for every signed-in engine (docs/RELEASING.md)', () => {
  const doc = fs.readFileSync(path.join(REPO, 'docs', 'RELEASING.md'), 'utf8');
  assert.match(doc, /scripts\/e2e-browser-walkthrough\.mjs/);
  assert.match(doc, /macOS, Windows and Linux/);
  assert.match(doc, /test\/nat-td1-tool-data\.test\.ts/);
});
