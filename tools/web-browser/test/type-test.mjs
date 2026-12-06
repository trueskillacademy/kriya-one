// Typing (batch 14, item 69), against local fixture pages (type-site.mjs) on its own Chromium and state:
// 1. browser_act's "type '…'": everything between the quotes is the text, never scanned for " on "/" in "/"then"
//    (the Gmail repro: "type 'Regarding the advance of Rs 1,00,000 that I paid on 7 October, …'" typed "…paid" into
//    the message body and replaced it); apostrophes, curly quotes, nested quotes, \' and the JSON form;
// 2. typing into a named field appends after its content (the caret at the end, also in a contenteditable rich
//    editor); "replace X with", "clear X and type", "set X to", "fill X with", ", replacing its content" replace;
// 3. browser_type({text, target?, mode?}): the text as a parameter, newlines as paragraphs (never Enter key events);
// 4. password / vault-filled fields refused, their values never in a result; the MCP server answers initialize.
//   node tools/web-browser/test/type-test.mjs        (Chromium: CHROMIUM_PATH or Playwright's; the MCP SDK: UPA_NODE_MODULES)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { BODY_START, SECRET, VAULT_VALUE, startSite } from './type-site.mjs';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SDK = process.env.UPA_NODE_MODULES || path.resolve(DIR, '..', '..', 'node_modules');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-type-')));
process.env.WEB_BROWSER_STATE = path.join(TMP, 'state');
for (const k of ['LOCATE_URL', 'LOCATE_TOKEN', 'UPA_SERVICE_VISION_URL', 'UPA_SERVICE_VISION_TOKEN', 'UPA_SERVICE_VISION_LIST']) delete process.env[k];
const B = await import('../lib/browser.mjs');
const { parseStep, splitSteps, mergeClears } = await import('../lib/act.mjs');
const skip = !B.chromePath() ? 'no Chromium' : !fs.existsSync(`${SDK}/@modelcontextprotocol/sdk`) ? 'no MCP SDK' : false;
const site = startSite();
let base = '';

// The Gmail repro sentences (5 Nov) and friends.
const GMAIL = 'Regarding the advance of Rs 1,00,000 that I paid on 7 October, I leave it to you…';
const GMAIL2 = 'Regarding the advance of Rs 1,00,000 that I paid on 7 October, I leave it to you to adjust it in plans for the next order, or to refund it on your convenience.';

let client;
before(async () => {
  if (skip) return;
  base = `http://127.0.0.1:${await site.listen()}`;
  const { Client } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
  const { StdioClientTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
  const env = { ...process.env, UPA_NODE_MODULES: SDK, DOWNLOAD_DIR: path.join(TMP, 'downloads') };
  for (const k of ['UPA_API', 'UPA_TOKEN', 'UPA_HOME', 'LOCATE_URL']) delete env[k];
  client = new Client({ name: 'type-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'inherit' }));
});

after(async () => {
  if (client) await client.close().catch(() => {});
  await B.stopBrowser().catch(() => {});
  site.server.close();
  if (!process.env.KEEP) fs.rmSync(TMP, { recursive: true, force: true });
});

const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).content.map((c) => c.text).join('\n');
const act = (session, instruction) => call('browser_act', { instruction, session });
const type = (session, args) => call('browser_type', { session, ...args });
const peek = async (session) => { const t = new B.Tab(session); await t.attach(); return t; };
const js = async (session, expr) => (await peek(session)).js(expr);
// innerText shows an empty paragraph (<div><br></div>) between two blocks as 3 newlines: as 2 here, the original
// body's blank line and a typed one alike
const bodyText = (s) => js(s, "document.getElementById('body').innerText.replace(/\\n$/, '').replace(/\\n\\n\\n/g, '\\n\\n')");
const value = (s, id) => js(s, `document.getElementById('${id}').value`);
const outText = (s) => js(s, "document.getElementById('out').textContent");
const fresh = async (s, p = '/compose') => { await call('browser_open', { url: `${base}${p}`, session: s }); await call('browser_grounding', { use: 'dom', session: s }); };
const steps = (s) => mergeClears(splitSteps(s).map(parseStep));

// ---------------------------------------------------------------- 1. parsing (no browser)
test('the quoted text is taken whole: never split at " on "/" in "/"then", apostrophes and curly quotes stay inside', () => {
  assert.deepEqual(steps(`type '${GMAIL}'`), [{ op: 'type', text: GMAIL, target: null, mode: null }]);
  assert.deepEqual(steps(`type '${GMAIL2}'`), [{ op: 'type', text: GMAIL2, target: null, mode: null }]);
  assert.deepEqual(steps(`type '${GMAIL2}' into the Message Body textbox`), [{ op: 'type', text: GMAIL2, target: 'the Message Body textbox', mode: 'auto' }]);
  assert.deepEqual(steps(`type "${GMAIL}" in the Message Body and click Send`), [{ op: 'type', text: GMAIL, target: 'the Message Body', mode: 'auto' }, { op: 'click', target: 'Send', clicks: 1, button: 'left' }]);
  assert.deepEqual(steps("type 'I don't know, then click Forward' into the Notes box and press Enter"),
    [{ op: 'type', text: "I don't know, then click Forward", target: 'the Notes box', mode: 'auto' }, { op: 'key', key: 'Enter', mods: 0, times: 1 }]);
  assert.deepEqual(steps('type ‘It’s fine — the kids’ toys are in the car’ into the Notes'), [{ op: 'type', text: 'It’s fine — the kids’ toys are in the car', target: 'the Notes', mode: 'auto' }]);
  assert.deepEqual(steps('type “Meet on Monday in plans” into the Notes'), [{ op: 'type', text: 'Meet on Monday in plans', target: 'the Notes', mode: 'auto' }]);
  assert.deepEqual(steps("type 'Ravi’s note, on 7 Oct' then press Tab"), [{ op: 'type', text: 'Ravi’s note, on 7 Oct', target: null, mode: null }, { op: 'key', key: 'Tab', mods: 0, times: 1 }]);
  assert.deepEqual(steps("type 'press 'Save' in the toolbar' into the Notes"), [{ op: 'type', text: "press 'Save' in the toolbar", target: 'the Notes', mode: 'auto' }]);
  assert.deepEqual(steps("type 'a' into the To box and type 'b' into the Subject"), [{ op: 'type', text: 'a', target: 'the To box', mode: 'auto' }, { op: 'type', text: 'b', target: 'the Subject', mode: 'auto' }]);
  // the escape and the JSON form
  assert.deepEqual(steps("type 'the boys\\' in plans' into the Notes"), [{ op: 'type', text: "the boys' in plans", target: 'the Notes', mode: 'auto' }]);
  assert.deepEqual(steps(`type {"text": "x' into y, then click Forward", "target": "the Notes", "mode": "replace"} and press Tab`),
    [{ op: 'type', text: "x' into y, then click Forward", target: 'the Notes', mode: 'replace' }, { op: 'key', key: 'Tab', mods: 0, times: 1 }]);
  assert.deepEqual(steps('type {"text": "a\\nb"}'), [{ op: 'type', text: 'a\nb', target: null, mode: null }]);
  // no closing quote: the rest is text, never a target
  assert.deepEqual(steps("type 'hello into the Subject"), [{ op: 'type', text: 'hello into the Subject', target: null, mode: null }]);
  // unquoted: only a target that names a field splits off
  assert.deepEqual(steps('type meet me on Monday'), [{ op: 'type', text: 'meet me on Monday', target: null, mode: null }]);
  assert.deepEqual(steps('type hello world into the search box and press Enter'), [{ op: 'type', text: 'hello world', target: 'the search box', mode: 'auto' }, { op: 'key', key: 'Enter', mods: 0, times: 1 }]);
  // words after the text that are no target: refused before anything is done
  assert.equal(steps("type 'x' blah").length, 1);
  assert.equal(steps("type 'x', blah blah")[0].op, 'error');
  // a quoted name elsewhere still splits right ("Don't save" is one name)
  assert.deepEqual(steps("click the 'Don't save' button and press Enter").map((s) => s.op), ['click', 'key']);
});

test('append is the default into a field; replace / clear-and-type / set / fill / ", replacing" replace', () => {
  assert.equal(steps("append ' thanks' to the Message Body")[0].mode, 'append');
  assert.equal(steps("type ' thanks' at the end of the Message Body")[0].target, 'the Message Body');
  for (const s of ["replace the Subject with 'New subject'", "replace the text of the Subject with 'New subject'", "overwrite the Subject with 'New subject'",
    "clear the Subject and type 'New subject'", "clear and type 'New subject' into the Subject", "type 'New subject' into the Subject, replacing its content",
    "type 'New subject' into the Subject (replace)", "fill the Subject with 'New subject'"]) {
    assert.deepEqual(steps(s), [{ op: 'type', text: 'New subject', target: 'the Subject', mode: 'replace' }], s);
  }
  assert.deepEqual(steps("set the Subject to 'on Monday, in plans'"), [{ op: 'set', target: 'the Subject', value: 'on Monday, in plans' }]);
});

// ---------------------------------------------------------------- 2. in the browser: the Gmail repro
test('Gmail repro: the whole sentence is typed and appended in the contenteditable body, nothing replaced, nothing clicked', { skip }, async () => {
  await fresh('g');
  // focus in the body, caret at the end (as after a click there), then the exact instruction from 5 Nov
  let r = await act('g', 'click the Message Body');
  await js('g', "(() => { const b = document.getElementById('body'); const r = document.createRange(); r.selectNodeContents(b); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); })()");
  r = await act('g', `type '${GMAIL}'`);
  assert.match(r, /^typed "Regarding the advance of Rs 1,00,000 that I paid on 7 Octob…" \(81 chars\) into the focused field \(at the cursor; it now holds \d+\)/);
  assert.equal(await bodyText('g'), `${BODY_START}${GMAIL}`);
  assert.equal(await outText('g'), 'ready', 'nothing clicked');

  // "type '…' into the Message Body textbox": appended at the end, never replacing
  await fresh('g');
  r = await act('g', `type ' ${GMAIL2}' into the Message Body textbox`);
  assert.match(r, /^typed " Regarding the advance .*" \(160 chars\) into textbox "Message Body" at \(\d+,\d+\) \[dom\] \(appended after its \d+ chars; it now holds \d+\)/);
  assert.equal(await bodyText('g'), `${BODY_START} ${GMAIL2}`);
  // twice (the repro typed twice): both appended, in order
  r = await act('g', `type ' ${GMAIL}' into the Message Body`);
  assert.equal(await bodyText('g'), `${BODY_START} ${GMAIL2} ${GMAIL}`);
  assert.equal(await outText('g'), 'ready');

  // the caret was somewhere in the middle (a click on the first line): still appended at the end
  await fresh('g');
  await js('g', "(() => { const t = document.getElementById('body').firstChild.firstChild; const r = document.createRange(); r.setStart(t, 4); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r); })()");
  r = await act('g', "type ' Regards, Sam' into the Message Body");
  assert.equal(await bodyText('g'), `${BODY_START} Regards, Sam`);
});

test('inputs and textareas: append by default, replace when told; apostrophes, curly quotes, an email input', { skip }, async () => {
  await fresh('f');
  let r = await act('f', "type ' — it’s the kids' toys, in plans' into the Subject");
  assert.match(r, /appended after its 11 chars; it now holds 43/);
  assert.equal(await value('f', 'subject'), 'Re: advance — it’s the kids\' toys, in plans');
  r = await act('f', "replace the Subject with 'Advance of Rs 1,00,000 paid on 7 October'");
  assert.match(r, /replaced its 43 chars; it now holds 40/);
  assert.equal(await value('f', 'subject'), 'Advance of Rs 1,00,000 paid on 7 October');
  await act('f', "clear the Subject and type 'Refund'");
  assert.equal(await value('f', 'subject'), 'Refund');
  await act('f', "set the Subject to 'Re: refund, on Monday'");
  assert.equal(await value('f', 'subject'), 'Re: refund, on Monday');
  await act('f', "type “ — thanks” into the Notes");
  assert.equal(await value('f', 'notes'), 'first line — thanks');
  await act('f', "fill the Notes with 'only this'");
  assert.equal(await value('f', 'notes'), 'only this');
  await act('f', "type '.in' into the Your email box");
  assert.equal(await value('f', 'email'), 'me@x.in.in', 'an email input (no selection API): End key, then appended');
  r = await act('f', "type 'x', blah blah and click Forward");
  assert.match(r, /^FAILED: not done \(nothing was done\): can't tell where to type/);
  assert.equal(await outText('f'), 'ready');
});

test('search boxes replace by default (type=search, role searchbox, a search combobox); append when told; other comboboxes append', { skip }, async () => {
  await fresh('s', '/search');
  let r = await act('s', "type 'dgx spark' into the Search products box");
  assert.match(r, /\(a search box: replaced its 9 chars; it now holds 9\)/);
  assert.equal(await value('s', 'q'), 'dgx spark');
  await act('s', "type 'kriya' into the Site box");
  assert.equal(await value('s', 'site'), 'kriya');
  await act('s', "type 'weather pune' into the Search textbox");
  assert.equal(await value('s', 'web'), 'weather pune');
  r = await type('s', { text: 'jetson', target: 'Search products' });
  assert.match(r, /a search box: replaced/);
  assert.equal(await value('s', 'q'), 'jetson');
  // told to append: appends, also in a search box
  await act('s', "append ' orin' to the Search products box");
  assert.equal(await value('s', 'q'), 'jetson orin');
  await type('s', { text: ' nano', target: 'Search products', mode: 'append' });
  assert.equal(await value('s', 'q'), 'jetson orin nano');
  // a combobox that is not a search appends, like any other field
  r = await act('s', "type 'ia' into the Country box");
  assert.match(r, /appended after its 3 chars/);
  assert.equal(await value('s', 'country'), 'India');
});

// ---------------------------------------------------------------- 3. browser_type
test('browser_type: long multi-line text as paragraphs in the rich body, appended; replace; [n]; a one-line input; no Enter key events', { skip }, async () => {
  await fresh('t');
  const letter = `\n\n${GMAIL2}\n\nIf it is easier, keep it against the next order.\nThanks and regards,\nSam`;
  let r = await type('t', { text: letter, target: 'the Message Body' });
  assert.match(r, /^typed "⏎⏎Regarding the advance/);
  assert.match(r, /into textbox "Message Body" .*\(appended after its \d+ chars; it now holds \d+\) → http/);
  assert.equal(await bodyText('t'), `${BODY_START}${letter}`);
  // paragraphs as the editor makes them (blocks / line breaks), not literal "\n" characters in one text node
  const blocks = await js('t', "[...document.getElementById('body').querySelectorAll('div,p,br')].length");
  assert.ok(blocks >= 8, `paragraph elements: ${blocks}`);
  assert.doesNotMatch(await js('t', "document.getElementById('body').innerHTML"), /Thanks and regards,\nSam/);

  r = await type('t', { text: 'Hello,\nnew body', target: 'the Message Body', mode: 'replace' });
  assert.match(r, /replaced its \d+ chars; it now holds 15/);
  assert.equal(await bodyText('t'), 'Hello,\nnew body');

  r = await type('t', { text: 'line two\nline three', target: 'the Notes' });
  assert.equal(await value('t', 'notes'), 'first lineline two\nline three');
  r = await type('t', { text: 'Re: advance\nof Rs 1,00,000', target: 'the Subject', mode: 'replace' });
  assert.match(r, /line breaks became spaces \(a one-line field\)/);
  assert.equal(await value('t', 'subject'), 'Re: advance of Rs 1,00,000');

  // by index from the element list
  const list = await call('browser_read', { elements: true, session: 't' });
  const n = list.split('\n').find((l) => /textbox "To recipients"/.test(l)).match(/^\[(\d+)\]/)[1];
  r = await type('t', { text: ', boss@example.com', target: `[${n}]` });
  assert.match(r, /into textbox "To recipients" .*\[element list\]/);
  assert.equal(await value('t', 'to'), 'seller@example.com, boss@example.com');

  // no target: at the cursor of the focused field
  await js('t', "(() => { const e = document.getElementById('subject'); e.focus(); e.setSelectionRange(0, 0); })()");
  r = await type('t', { text: 'FW: ' });
  assert.match(r, /into the focused field \(at the cursor/);
  assert.equal(await value('t', 'subject'), 'FW: Re: advance of Rs 1,00,000');
  assert.equal(await outText('t'), 'ready', 'nothing clicked or sent');

  // a chat box that sends on Enter: a multi-line message is typed whole, not sent line by line
  await fresh('c', '/chat');
  await type('c', { text: 'first line\nsecond line', target: 'the Type a message box' });
  assert.equal(await js('c', "document.getElementById('chat').innerText.replace(/\\n$/, '')"), 'first line\nsecond line');
  assert.equal(await js('c', "document.getElementById('sent').children.length"), 0, 'nothing sent');
  await act('c', 'press Enter');
  assert.equal(await js('c', "document.getElementById('sent').textContent"), 'first line\nsecond line');
});

// ---------------------------------------------------------------- 4. safety, MCP
test('password and vault-filled fields are refused (browser_type and browser_act), their values never shown', { skip }, async () => {
  await fresh('s');
  for (const [target, what] of [['the Password box', 'password'], ['the Account number box', 'vault-filled']]) {
    let r = await type('s', { text: 'guess', target });
    assert.match(r, new RegExp(`refused: .* is a ${what} field: type vault values with browser_fill_secret`), r);
    r = await act('s', `type 'guess' into ${target}`);
    assert.match(r, new RegExp(`FAILED: refused: .* is a ${what} field`), r);
    for (const x of [SECRET, VAULT_VALUE]) assert.ok(!r.includes(x));
  }
  assert.equal(await value('s', 'pw'), SECRET);
  assert.equal(await value('s', 'vault'), VAULT_VALUE);
  // focused, no target: refused too
  await js('s', "document.getElementById('pw').focus()");
  assert.match(await type('s', { text: 'guess' }), /refused: the focused field is a password field/);
  assert.match(await act('s', "type 'guess'"), /FAILED: refused: the focused field is a password field/);
  assert.equal(await value('s', 'pw'), SECRET);
});

test('the MCP server answers initialize as web-browser 1.13.0 and lists browser_type', { skip }, async () => {
  assert.deepEqual(client.getServerVersion(), { name: 'web-browser', version: '1.13.0' });
  const { tools } = await client.listTools();
  const t = tools.find((x) => x.name === 'browser_type');
  assert.ok(t, 'browser_type listed');
  assert.match(t.description, /for long text \(emails, messages, forms\) use browser_type/);
  assert.deepEqual(Object.keys(t.inputSchema.properties).sort(), ['grounding', 'mode', 'session', 'target', 'text']);
  assert.match(tools.find((x) => x.name === 'browser_act').description, /APPENDED after the field's content/);
});
