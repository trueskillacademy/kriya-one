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
  assert.match(w.PROMPT, /Learn more/);
  assert.doesNotMatch(w.PROMPT, /More information/);
  assert.deepEqual(w.ENGINES, ['claude', 'codex', 'agy']);
  for (const ok of ['The page title is "IANA-managed Reserved Domains"', 'Example Domains is the first heading']) assert.match(ok, w.REPLY_RE);
  assert.doesNotMatch('I could not open the browser: EPERM', w.REPLY_RE);
});

test('the turn passes only with browser_open and a click that did not fail, whatever the engine calls the tools', () => {
  const claude = [{ tool: 'mcp__web-browser__browser_open', text: 'example.com' }, { tool: 'mcp__web-browser__browser_act', text: 'click Learn more' }];
  assert.deepEqual([w.judgeSteps(claude).opened, w.judgeSteps(claude).clicked, w.judgeSteps(claude).failed.length], [true, true, 0]);
  // Antigravity, as its activity names Kriya's tools since ACT1 (0.5.0 RC3), and its older mcp_<server>_<tool>.
  const agy = [{ tool: 'mcp__web-browser__browser_open', text: 'web-browser.browser_open · {"url":"https://example.com"}' }, { tool: 'mcp_web-browser_browser_act', text: '' }];
  assert.deepEqual([w.judgeSteps(agy).opened, w.judgeSteps(agy).clicked], [true, true]);
  // NAT-TD1 as it was: browser_open failed (EPERM): no pass.
  const broken = [{ tool: 'mcp__web-browser__browser_open', text: 'example.com', ok: false }];
  const j = w.judgeSteps(broken);
  assert.equal(j.opened, false);
  assert.equal(j.failed.length, 1);
  assert.equal(w.judgeSteps([{ tool: 'WebFetch', text: 'example.com' }]).opened, false, 'a web fetch is not the browser');
});

test('RC3: agy\'s own built-in browser and RC2\'s "call_mcp_tool" are not Kriya\'s web browser', () => {
  const own = [{ tool: 'browser_click_element', text: '' }, { tool: 'open_browser_url', text: '' }, { tool: 'browser_get_dom', text: '', ok: false }];
  const j = w.judgeSteps(own);
  assert.deepEqual([j.opened, j.clicked, j.browser.length, j.failed.length], [false, false, 0, 0]);
  assert.equal(w.judgeSteps([{ tool: 'call_mcp_tool', text: 'call_mcp_tool' }]).browser.length, 0);
  assert.equal(w.browserVerb({ tool: 'mcp__web-browser__browser_act' }), 'browser_act');
  assert.equal(w.browserVerb({ tool: 'mcp__web-devtools__new_page' }), null);
});

test('RC3: the engine\'s tool errors are this turn\'s, in words (agy\'s error object, its MCP call named server.tool)', () => {
  const home = tmpDir('kriya-e2e-err-');
  const dir = path.join(home, 'state', 'sessions', 'master');
  fs.mkdirSync(dir, { recursive: true });
  const step = (t: number, state: string, info: object) => JSON.stringify({ k: 'ev', t, e: { event: 'step_update', step_update: { step_index: 3, state, step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', ...info } } } });
  const params = { Arguments: { url: 'https://example.com' }, ServerName: 'web-browser', ToolName: 'browser_open' };
  fs.writeFileSync(
    path.join(dir, 'steps.jsonl'),
    [
      JSON.stringify({ k: 'turn', at: 1000, prompt: 'yesterday' }),
      step(1500, 'ERROR', { parameters: params, error: { type: 'TOOL_ERROR', message: "EPERM: operation not permitted, open '/x/tool-data/web-browser/browserd.log'" } }),
      JSON.stringify({ k: 'turn', at: 5000, prompt: 'this run' }),
      step(6000, 'ERROR', { parameters: params, error: { type: 'TOOL_ERROR', message: 'net::ERR_NAME_NOT_RESOLVED' } }),
    ].join('\r\n') + '\r\n',
  );
  const errs = w.engineToolErrors(home, 'agy', 5000);
  assert.deepEqual(errs, ['web-browser.browser_open: net::ERR_NAME_NOT_RESOLVED']);
  assert.equal(w.engineToolErrors(home, 'agy', 0).length, 2);
  assert.ok(w.engineToolErrors(home, 'agy', 0).every((x: string) => !/\[object Object\]/.test(x)));
  assert.equal(w.errorWords({ type: 'x', message: 'boom' }), 'boom');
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
  // A port number only ever written to the fixture's env file and read back: nothing listens on it.
  const port = String(w.DEFAULT_PORT + 37);
  fs.writeFileSync(path.join(inst, 'kriya-one.env'), `UPA_PORT=${port}\nKRIYA_ONE_PORT=${port}\nUPA_HOME="${inst}/agent"\n`);
  assert.deepEqual(w.readEnvFile(path.join(inst, 'kriya-one.env')), { UPA_PORT: port, KRIYA_ONE_PORT: port, UPA_HOME: `${inst}/agent` }); // parallel-safe: never bound
  // server/http.ts authCookie: HMAC-SHA256(config.password = one.json's cookieKey, "upa-auth").
  assert.equal(w.cookieValue('k'.repeat(43)), crypto.createHmac('sha256', 'k'.repeat(43)).update('upa-auth').digest('hex'));
  assert.match(fs.readFileSync(path.join(REPO, 'server', 'http.ts'), 'utf8'), /createHmac\('sha256', config\.password\)\.update\('upa-auth'\)/);
});

test('RC3: --instance on Windows: a CRLF kriya-one.env as kriya-native.ps1 writes it, and the port when it names none', () => {
  const inst = tmpDir('kriya-e2e-win-');
  const agent = 'C:\\Users\\Admin\\Kriya\\assistant\\agent';
  // kriya-native.ps1 cmdInstall: UTF-8 without a BOM, "\r\n" line ends, a comment line first.
  const lines = ['# Kriya One Native "assistant" — generated by kriya-native.ps1 on 2026-12-13 09:28', 'KRIYA_RUNTIME=native', 'KRIYA_ONE_PORT=8811', 'KRIYA_ONE_BIND=127.0.0.1', `UPA_HOME=${agent}`, 'UPA_PORT=8811'];
  fs.writeFileSync(path.join(inst, 'kriya-one.env'), lines.join('\r\n') + '\r\n');
  const env = w.readEnvFile(path.join(inst, 'kriya-one.env'));
  assert.deepEqual([env.KRIYA_ONE_PORT, env.UPA_PORT, env.UPA_HOME], ['8811', '8811', agent]);
  let t = w.resolveTarget({ instance: inst, key: 'k' });
  assert.deepEqual([t.url, t.home, t.cookiePort], ['http://127.0.0.1:8811', agent, '8811']);
  // A BOM (an editor's save) and no port at all: 8810, as kriya-native.ps1 and the desktop app default.
  fs.writeFileSync(path.join(inst, 'kriya-one.env'), '\uFEFFKRIYA_RUNTIME=native\r\nKRIYA_ONE_NAME=assistant\r\n');
  t = w.resolveTarget({ instance: inst, key: 'k' });
  assert.deepEqual([t.url, t.home, t.cookiePort], ['http://127.0.0.1:8810', path.join(inst, 'agent'), '8810']);
  assert.equal(w.readEnvFile(path.join(inst, 'kriya-one.env')).KRIYA_RUNTIME, 'native');
  // No env file at all: still the default, never "http://127.0.0.1:undefined".
  t = w.resolveTarget({ instance: tmpDir('kriya-e2e-none-'), key: 'k' });
  assert.equal(t.url, 'http://127.0.0.1:8810');
  assert.doesNotMatch(t.url, /undefined/);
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
  assert.match(doc, /Learn more/);
  assert.match(doc, /--auto/);
  assert.match(doc, /macOS, Windows and Linux/);
  assert.match(doc, /test\/nat-td1-tool-data\.test\.ts/);
});

test('NAT-E2EWALK2: discoverDefaultInstance finds Mac/Windows native installs and --help prints copy-paste commands', () => {
  assert.equal(typeof w.discoverDefaultInstance, 'function', 'discoverDefaultInstance must be exported');
  const fakeHome = tmpDir('kriya-e2e-auto-');
  const inst = path.join(fakeHome, 'Kriya', 'assistant');
  fs.mkdirSync(inst, { recursive: true });
  fs.writeFileSync(path.join(inst, 'kriya-one.env'), 'KRIYA_ONE_PORT=8810\n');
  assert.equal(w.discoverDefaultInstance({ homedir: fakeHome, platform: 'darwin', env: {} }), inst);
  assert.equal(w.discoverDefaultInstance({ homedir: fakeHome, platform: 'win32', env: {} }), inst);

  const h = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } });
  assert.equal(h.status, 0, h.stderr);
  assert.match(h.stdout, /--auto/);
  assert.match(h.stdout, /macOS/i);
  assert.match(h.stdout, /Windows/i);
});
