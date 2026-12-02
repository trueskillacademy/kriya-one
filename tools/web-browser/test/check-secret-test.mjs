// browser_check_secret over stdio, like a session calls it: with a target the tool locates it and hands the agent
// server only its position (the server reads the text there itself), with `text` it passes that text; the answer is
// the server's one word, nothing of the page. A fake agent server stands in for vault_check. Needs Chromium.
//   node tools/web-browser/test/check-secret-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SDK = process.env.UPA_NODE_MODULES || path.resolve(DIR, '..', '..', 'node_modules');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-check-'));
// Its own browser state (lib/browser.mjs reads it on import), so the tool's real browser is never touched.
process.env.WEB_BROWSER_STATE = path.join(TMP, 'state');
const { chromePath, stopBrowser } = await import('../lib/browser.mjs');
const skip = !chromePath() ? 'no Chromium' : !fs.existsSync(`${SDK}/@modelcontextprotocol/sdk`) ? 'no MCP SDK' : false;
const MESSAGE = 'Blue Lotus 42';

const calls = [];
const agent = http.createServer(async (req, res) => {
  let b = '';
  for await (const c of req) b += c;
  calls.push({ url: req.url, body: JSON.parse(b || '{}') });
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, matches: true, text: 'matches' }));
});
const site = http.createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>Portal</title><h1>Log in</h1><p>Your secure access message:</p><p id="msg" style="font-size:28px">${MESSAGE}</p>`));

let client;
before(async () => {
  if (skip) return;
  await new Promise((r) => agent.listen(0, '127.0.0.1', r));
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const { Client } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
  const { StdioClientTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
  const env = { ...process.env, UPA_NODE_MODULES: SDK, DOWNLOAD_DIR: path.join(TMP, 'downloads'), UPA_API: `http://127.0.0.1:${agent.address().port}`, UPA_TOKEN: 'tool-token' };
  for (const k of ['LOCATE_URL', 'UPA_SERVICE_VISION_URL']) delete env[k];
  client = new Client({ name: 'check-secret-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'ignore' }));
});

after(async () => {
  if (client) {
    await client.callTool({ name: 'browser_close', arguments: {} }).catch(() => {});
    await client.close().catch(() => {});
  }
  await stopBrowser().catch(() => {});
  agent.close();
  site.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

const call = async (name, args) => (await client.callTool({ name, arguments: args })).content.map((c) => c.text).join('\n');

test('a target: located on the page, only its position goes to the agent server; the answer is one word', { skip }, async () => {
  assert.ok((await client.listTools()).tools.some((t) => t.name === 'browser_check_secret'));
  await call('browser_open', { url: `http://127.0.0.1:${site.address().port}/` });
  const r = await call('browser_check_secret', { entry: 'Income tax portal', field: 'Secure access message', target: MESSAGE });
  assert.equal(r, 'matches');
  const c = calls.find((x) => x.url === '/api/agent/vault_check');
  assert.ok(c, 'asked the agent server');
  assert.equal(c.body.entry, 'Income tax portal');
  assert.equal(c.body.field, 'Secure access message');
  assert.equal(c.body.browser_session, 'main');
  assert.match(c.body.target_id, /^[A-Za-z0-9]{8,64}$/);
  assert.ok(Array.isArray(c.body.at) && c.body.at.length === 2, 'a position');
  assert.equal(c.body.text, undefined);
  assert.ok(!JSON.stringify(c.body).includes(MESSAGE), 'not the page text');
  // Described by its label: the place of the text after "Your secure access message:", not of the label.
  assert.equal(await call('browser_check_secret', { entry: 'Income tax portal', field: 'Secure access message', target: 'the secure access message' }), 'matches');
  const [x, y] = calls.at(-1).body.at;
  assert.ok(y > c.body.at[1] - 5 && y < c.body.at[1] + 5 && Math.abs(x - c.body.at[0]) < 200, `the message itself (${x},${y} vs ${c.body.at})`);
});

test('a text instead of a target is passed as is; both or neither is refused without asking', { skip }, async () => {
  const n = calls.length;
  assert.equal(await call('browser_check_secret', { entry: 'Income tax portal', field: 'Secure access message', text: 'blue lotus 42' }), 'matches');
  assert.equal(calls.at(-1).body.text, 'blue lotus 42');
  assert.equal(calls.at(-1).body.at, undefined);
  assert.match(await call('browser_check_secret', { entry: 'x', field: 'y' }), /either target .* or text/);
  assert.match(await call('browser_check_secret', { entry: 'x', field: 'y', target: 'a', text: 'b' }), /either target .* or text/);
  assert.equal(calls.filter((x) => x.url === '/api/agent/vault_check').length, calls.slice(0, n).filter((x) => x.url === '/api/agent/vault_check').length + 1);
});
