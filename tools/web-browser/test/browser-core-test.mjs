// The web-browser tool's tricky cases over stdio, as a session calls them, against the local test site (site.mjs) on
// its own Chromium and state: dialogs, HTTP login, uploads, print to PDF, unlocking a PDF, a hover menu, date pickers,
// a custom select, sliders, drag and drop, infinite scroll, a paginated table to XLSX/CSV, permission prompts, and a
// session that expires mid-task. A fake agent server stands in for the vault verbs (it types like the real one, over
// CDP; the real HTTP-login and PDF verbs are tested in test/vaultweb-browser.test.ts). Needs Chromium.
//   node tools/web-browser/test/browser-core-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { startSite } from './site.mjs';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SDK = process.env.UPA_NODE_MODULES || path.resolve(DIR, '..', '..', 'node_modules');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-core-')));
const SHARED = path.join(TMP, 'shared');
process.env.WEB_BROWSER_STATE = path.join(TMP, 'state');
const { chromePath, stopBrowser } = await import('../lib/browser.mjs');
const skip = !chromePath() ? 'no Chromium' : !fs.existsSync(`${SDK}/@modelcontextprotocol/sdk`) ? 'no MCP SDK' : false;
const PASSWORD = `pw-${Math.random().toString(36).slice(2, 10)}`;
const site = startSite({ password: PASSWORD });
let base = '';

// The fake agent server: the vault (entries switchable per test), vault_fill typing over CDP, the HTTP-login and PDF
// verbs answering as the real ones do.
const calls = [];
const vault = { entries: [] };
const values = { Username: 'demo', Password: PASSWORD };
const agent = http.createServer(async (req, res) => {
  let b = '';
  for await (const c of req) b += c;
  const body = JSON.parse(b || '{}');
  const verb = req.url.replace('/api/agent/', '');
  calls.push({ verb, body });
  const send = (x, s = 200) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(x));
  if (verb === 'vault_list') return send({ entries: vault.entries });
  if (verb === 'vault_fill') {
    const { connectUrl, placement } = await import('../lib/sockcdp.mjs'); // the browser has no port: its broker's socket (SEC1)
    const ws = connectUrl(placement(path.join(TMP, 'state')).socket, `kriya-browser:page/${body.target_id}`);
    await new Promise((r) => (ws.onopen = r));
    await new Promise((r) => { ws.onmessage = r; ws.send(JSON.stringify({ id: 1, method: 'Input.insertText', params: { text: values[body.field] } })); });
    ws.close();
    return send({ ok: true, text: `filled ${body.field} of ${body.entry}` });
  }
  if (verb === 'vault_http_auth') return send({ ok: true, text: `logged in to 127.0.0.1 (HTTP login) with “${body.entry}”` });
  if (verb === 'vault_unlock_pdf') return send({ ok: true, text: `unlocked “${path.basename(body.path)}” with the ${body.field} of “${body.entry}”`, data: Buffer.from('%PDF-1.4 unlocked').toString('base64') });
  if (verb === 'playbook_hint') return send({ line: '' });
  send({ error: 'no such verb' }, 404);
});

let client;
before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(SHARED, 'Docs'), { recursive: true });
  fs.writeFileSync(path.join(SHARED, 'Docs', 'cv.txt'), 'my cv');
  fs.writeFileSync(path.join(SHARED, 'Docs', 'scan.pdf'), '%PDF-1.4 scan');
  fs.writeFileSync(path.join(SHARED, 'Docs', '.env'), 'SECRET=1');
  fs.writeFileSync(path.join(SHARED, 'Docs', 'id_rsa'), 'key');
  fs.writeFileSync(path.join(SHARED, 'Docs', 'locked.pdf'), '%PDF-1.7 locked');
  fs.writeFileSync(path.join(TMP, 'outside.txt'), 'outside');
  base = `http://127.0.0.1:${await site.listen()}`;
  await new Promise((r) => agent.listen(0, '127.0.0.1', r));
  const { Client } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
  const { StdioClientTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
  const env = { ...process.env, UPA_NODE_MODULES: SDK, UPA_SHARED_DIR: SHARED, DOWNLOAD_DIR: path.join(TMP, 'downloads'), UPA_API: `http://127.0.0.1:${agent.address().port}`, UPA_TOKEN: 'tool-token' };
  for (const k of ['LOCATE_URL', 'UPA_SERVICE_VISION_URL', 'UPA_HOME', 'WEB_BROWSER_FILE_ROOTS']) delete env[k];
  client = new Client({ name: 'browser-core-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'inherit' }));
});

after(async () => {
  if (client) await client.close().catch(() => {});
  await stopBrowser().catch(() => {});
  agent.close();
  site.server.close();
  if (!process.env.KEEP) fs.rmSync(TMP, { recursive: true, force: true });
});

const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).content.map((c) => c.text).join('\n');
const out = async () => (await call('browser_read', { query: '' })).split('\n').slice(1).join('\n');
const read = async (q) => (await call('browser_read', { query: q })).split('\n').slice(1).join('\n');
const open = (p) => call('browser_open', { url: `${base}${p}` });
const act = (instruction) => call('browser_act', { instruction });

test('dialogs: an alert is reported, a confirm and a prompt wait for an answer, risky ones say to ask the user', { skip }, async () => {
  await open('/dialogs');
  let r = await act('click Show alert');
  assert.match(r, /Site said: “Saved!”/);
  assert.match(await read('after alert'), /after alert/, 'the page went on');

  r = await act('click Delete file');
  assert.match(r, /Site asks: “Delete this file permanently\?” \(OK\/Cancel\)/);
  assert.match(r, /ask the user before accepting/);
  r = await call('browser_read');
  assert.match(r, /Site asks: “Delete this file/, 'other verbs say the page is waiting');
  r = await act('dismiss the dialog');
  assert.match(r, /dismissed the confirm “Delete this file permanently\?”/);
  assert.match(await read('kept'), /kept/);

  r = await act('click More results');
  assert.match(r, /Site asks: “Show more results\?”/);
  assert.doesNotMatch(r, /ask the user/);
  r = await act('accept the dialog');
  assert.match(r, /accepted the confirm/);
  assert.match(await read('more'), /more/);

  r = await act('click Ask name');
  assert.match(r, /a text answer, suggested “guest”/);
  r = await act("type 'Ravi' into the prompt");
  assert.match(r, /answered “Ravi” to the prompt “Your name\?”/);
  assert.match(await read('Hello'), /Hello Ravi/);

  await act('click Edit form');
  r = await open('/');
  assert.match(r, /Site asks whether to leave this page/);
  r = await act('accept the dialog');
  assert.match(r, /accepted the "leave this page\?" dialog/);
  assert.match(await call('browser_read'), /Test site/);
});

test('HTTP login: answered from the vault entry for the site, else reported plainly', { skip }, async () => {
  vault.entries = [];
  let r = await open('/basic');
  assert.match(r, /This site asks for a username and password \(HTTP login\)/);
  vault.entries = [{ name: 'Members', sites: ['127.0.0.1'], fields: ['Username', 'Password'] }];
  r = await open('/basic');
  assert.match(r, /logged in to 127\.0\.0\.1 \(HTTP login\) with “Members”/);
  const c = calls.filter((x) => x.verb === 'vault_http_auth').at(-1);
  assert.equal(c.body.entry, 'Members');
  assert.equal(c.body.url, `${base}/basic`);
  assert.match(c.body.target_id, /^[A-F0-9]{32}$/);
  vault.entries = [];
});

test('upload: a visible file input, a hidden one behind a button; paths outside the roots and secrets refused', { skip }, async () => {
  await open('/upload');
  let r = await call('browser_upload', { target: 'Resume', path: path.join(SHARED, 'Docs', 'cv.txt') });
  assert.match(r, /attached cv\.txt \(5 B\) to .* via its file input \(the page has: cv\.txt\)/);
  assert.match(await read('resume:'), /resume: cv\.txt 5/);
  r = await call('browser_upload', { target: 'the Upload document button', path: [path.join(SHARED, 'Docs', 'cv.txt'), path.join(SHARED, 'Docs', 'scan.pdf')] });
  assert.match(r, /via the file chooser it opened \(the page has: cv\.txt, scan\.pdf\)/);
  assert.match(await read('document:'), /document: cv\.txt, scan\.pdf/);
  assert.match(await call('browser_upload', { target: 'Resume', path: path.join(TMP, 'outside.txt') }), /refused: .* outside the folders/);
  assert.match(await call('browser_upload', { target: 'Resume', path: path.join(SHARED, 'Docs', '.env') }), /looks like a secret/);
  assert.match(await call('browser_upload', { target: 'Resume', path: path.join(SHARED, 'Docs', 'id_rsa') }), /looks like a secret/);
  assert.match(await call('browser_upload', { target: 'Resume', path: '/etc/hostname' }), /refused/);
});

test('print the page to PDF; unlock a protected PDF through the agent server', { skip }, async () => {
  await open('/table');
  let r = await call('browser_print_pdf', { name: 'invoices page' });
  const file = r.match(/→ (.+\.pdf)$/)?.[1];
  assert.equal(file, path.join(SHARED, 'Outputs', 'invoices page.pdf'));
  assert.equal(fs.readFileSync(file).subarray(0, 5).toString(), '%PDF-');
  r = await call('browser_unlock_pdf', { path: path.join(SHARED, 'Docs', 'locked.pdf'), entry: 'Income tax portal', field: 'Date of birth' });
  assert.match(r, /unlocked “locked\.pdf” with the Date of birth of “Income tax portal” → .*locked \(unlocked\)\.pdf/);
  assert.equal(fs.readFileSync(path.join(SHARED, 'Docs', 'locked (unlocked).pdf'), 'utf8'), '%PDF-1.4 unlocked');
  const c = calls.filter((x) => x.verb === 'vault_unlock_pdf').at(-1);
  assert.equal(c.body.path, path.join(SHARED, 'Docs', 'locked.pdf'));
  assert.match(await call('browser_unlock_pdf', { path: path.join(SHARED, 'Docs', 'cv.txt'), entry: 'x', field: 'y' }), /not a PDF/);
});

test('a hover-only menu, three levels deep, in one go', { skip }, async () => {
  await open('/menu');
  let r = await act('menu e-File > Income Tax Returns > View Form 26AS');
  assert.match(r, /hovered .*e-file.*hovered .*income tax returns.*clicked .*view form 26as/i);
  assert.match(r, /picked=26as/);
  await open('/menu');
  r = await act('hover e-File, hover Income Tax Returns and click File Income Tax Return');
  assert.match(r, /picked=file-itr/);
});

test('dates: a native date input, a typed DD/MM/YYYY field, a calendar-only picker', { skip }, async () => {
  await open('/dates');
  let r = await act('set the Start date to 15/08/2024');
  assert.match(r, /set .* to 2024-08-15/);
  r = await act('set the Date of birth to 15 Aug 1990');
  assert.match(r, /typed 15\/08\/1990 into/);
  assert.match(await read('dob'), /dob 15\/08\/1990/);
  r = await act('pick date 2026-03-05 in the Travel date');
  assert.match(r, /picked 2026-03-05 on the calendar/);
  assert.match(await read('travel'), /travel 05\/03\/2026/);
  r = await act('set the Travel date to 1 Dec 2026');
  assert.match(await read('travel'), /travel 01\/12\/2026/, r);
});

test('a searchable custom dropdown, a native and a custom slider', { skip }, async () => {
  await open('/select');
  let r = await act("select 'India' from the Country dropdown");
  assert.match(r, /picked "india"/);
  assert.match(await read('Chosen'), /Chosen: India$/m);
  r = await act('set Country to Norway');
  assert.match(await read('Chosen'), /Chosen: Norway$/m, r);

  await open('/sliders');
  r = await act('set the Volume slider to 70');
  assert.match(r, /set the slider .* to 70/);
  assert.match(await read('volume'), /volume 70/);
  r = await act('set the Brightness slider to 33');
  assert.match(r, /to 33$|to 33 →/);
  assert.match(await read('brightness'), /brightness 33/);
});

test('drag and drop a card onto a column', { skip }, async () => {
  await open('/drag');
  const r = await act('drag Card A onto the Done column');
  assert.match(r, /dragged .*card a.* onto .*done column/i);
  assert.match(await read('→'), /Card A → done/);
});

test('infinite scroll: until an item is on screen, or N times', { skip }, async () => {
  await open('/feed');
  let r = await act("scroll until 'Item 57' is visible");
  assert.match(r, /scrolled to .*item 57.* \(after loading more \d+ times?\)/i);
  await open('/feed');
  r = await act('scroll down 3 times');
  assert.match(r, /scrolled down 3 times .*the page loaded more/);
  assert.match(await act("scroll until 'Item 999' is visible (at most 3)"), /FAILED: .*Item 999/);
});

/** The rows of the first sheet of an .xlsx (our own writer: inline strings and numbers). */
function xlsxRows(file) {
  const buf = fs.readFileSync(file);
  for (let o = 0; o < buf.length - 30; ) {
    if (buf.readUInt32LE(o) !== 0x04034b50) break;
    const size = buf.readUInt32LE(o + 18), nl = buf.readUInt16LE(o + 26), el = buf.readUInt16LE(o + 28);
    const name = buf.subarray(o + 30, o + 30 + nl).toString();
    const data = buf.subarray(o + 30 + nl + el, o + 30 + nl + el + size);
    if (name === 'xl/worksheets/sheet1.xml') {
      const x = zlib.inflateRawSync(data).toString();
      return [...x.matchAll(/<row [^>]*>(.*?)<\/row>/g)].map((m) => [...m[1].matchAll(/<c [^>]*>(?:<v>(.*?)<\/v>|<is><t[^>]*>(.*?)<\/t><\/is>)<\/c>/g)].map((c) => c[1] ?? c[2]));
    }
    o += 30 + nl + el + size;
  }
  return null;
}

test('a paginated table to XLSX (all pages) and CSV (a page limit); only the path and count come back', { skip }, async () => {
  await open('/table');
  let r = await call('browser_extract_table', { which: 'Invoices', all_pages: true, out: 'invoices.xlsx' });
  assert.equal(r, `saved 27 rows + a header from 3 pages → ${path.join(SHARED, 'Outputs', 'invoices.xlsx')}`);
  const rows = xlsxRows(path.join(SHARED, 'Outputs', 'invoices.xlsx'));
  assert.deepEqual(rows[0], ['Invoice', 'Client', 'Amount', 'Status']);
  assert.equal(rows.length, 28);
  assert.deepEqual(rows[27], ['INV-027', 'Client A', '1975', 'Paid']);
  await open('/table');
  r = await call('browser_extract_table', { which: '2', all_pages: true, max_pages: 2, out: path.join(SHARED, 'inv.csv') });
  assert.match(r, /saved 20 rows \+ a header from 2 pages \(stopped at max_pages 2: there are more\) → .*inv\.csv$/);
  const csv = fs.readFileSync(path.join(SHARED, 'inv.csv'), 'utf8').trim().split('\r\n');
  assert.equal(csv.length, 21);
  assert.equal(csv[1], 'INV-001,Client A,1000.00,Due');
  assert.match(await call('browser_extract_table', { which: 'Payroll' }), /no table matches "Payroll" \(there are 2: 1\. Other; 2\. Invoices\)/);
  assert.match(await call('browser_extract_table', { out: '/etc/x.csv' }), /refused/);
});

test('permission prompts: denied by default without a prompt; a per-site rule allows location', { skip }, async () => {
  await open('/perms');
  await act('click Enable notifications');
  assert.match(await read('notifications'), /notifications denied/);
  await act('click Share location');
  assert.match(await read('location'), /location error 1/);
  await act('click Show states');
  assert.match(await read('notifications='), /notifications=denied geolocation=denied camera=denied microphone=denied/);
  const site = new URL(base).host;
  let r = await call('browser_permissions', { site, permission: 'location', setting: 'allow', latitude: 12.97, longitude: 77.59 });
  assert.match(r, new RegExp(`${site.replace(/\./g, '\\.')}: geolocation allowed \\(at 12\\.97,77\\.59\\)`));
  await open('/perms');
  await act('click Share location');
  assert.match(await read('location'), /location 12\.97,77\.59/);
  await act('click Enable notifications');
  assert.match(await read('notifications'), /notifications denied/, 'only location was allowed');
  r = await call('browser_permissions', { site, permission: 'geolocation', setting: 'default' });
  assert.match(r, /no site rules/);
  assert.match(await call('browser_permissions'), /every other site: notifications, geolocation, camera, microphone, clipboard denied/);
});

test('an expired session: logged in again from the vault and back on the page; else reported plainly', { skip }, async () => {
  vault.entries = [{ name: 'Test app', sites: ['127.0.0.1'], fields: ['Username', 'Password'] }];
  let r = await open('/app/reports');
  assert.match(r, /logged in again with the vault entry “Test app” and went back to .*\/app\/reports/);
  assert.match(await call('browser_read'), /Signed in\. Page \/app\/reports/);
  assert.ok(!r.includes(PASSWORD));
  // the site drops the session; the next click lands on the login page and is repaired
  await fetch(`${base}/expire`);
  r = await act('click Other report');
  assert.match(r, /session on 127\.0\.0\.1 had expired: logged in again .* the site took you on to .*\/app\/other/);
  assert.deepEqual(calls.filter((x) => x.verb === 'vault_fill').slice(-2).map((x) => x.body.field), ['Username', 'Password']);
  // no vault entry: said plainly
  vault.entries = [];
  await fetch(`${base}/expire`);
  r = await act('click Refresh');
  assert.match(r, /Your session on 127\.0\.0\.1 has expired \(it sent you to its login page\)\. There is no vault entry/);
  // opening a login page on purpose is not an expiry
  r = await open('/login');
  assert.doesNotMatch(r, /expired/);
});
