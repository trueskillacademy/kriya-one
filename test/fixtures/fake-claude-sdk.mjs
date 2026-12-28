#!/usr/bin/env node
// A stand-in for `claude` as the worker of an SDK app (test/sdkworker.test.ts): an input box like the TUI, the
// transcript and the Stop hook as Claude Code has them, and the server's real MCP address. The app's text says what the
// "model" does: say X · call TOOL JSON · tools · before · argv · env · raw · slow MS · full · probe; for Live Captions it "translates". No model, no login.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

process.title = 'claude';
const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
if (args.includes('--version')) console.log('2.1.354 (Claude Code)'), process.exit(0);
if (args[0] === 'auth') console.log(JSON.stringify({ loggedIn: true, email: 'Owner.One@example.invalid', subscriptionType: 'max' })), process.exit(0);
if (args.includes('--input-format')) {
  process.stdin.once('data', (d) => {
    const { request_id } = JSON.parse(String(d));
    const models = [{ value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', supportedEffortLevels: ['low', 'medium', 'high'] }, { value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6', supportedEffortLevels: ['low', 'medium', 'high'] }];
    console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: { models } } }));
    process.exit(0);
  });
} else if (!arg('--mcp-config')) process.exit(0);
else tui();

function tui() {
  const id = arg('--resume') ?? arg('--session-id');
  const settings = JSON.parse(fs.readFileSync(arg('--settings'), 'utf8'));
  const mcp = JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8').replace(/\$\{(\w+)\}/g, (_, k) => process.env[k] ?? '')).mcpServers.upa;
  const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', fs.realpathSync(process.cwd()).replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`);
  const lines = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const log = (type, content) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.appendFileSync(file, JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content } }) + '\n'));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let used = 5;
  const status = () => fs.writeFileSync(path.join(process.env.UPA_STATE, 'status.json'), JSON.stringify({ session_id: id, transcript_path: file, context_window: { used_percentage: used } }));
  let rpc = 0;
  const post = (url, body) => fetch(url, { method: 'POST', headers: { ...mcp.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) });
  const ask = async (method, params) => (await (await post(mcp.url, { jsonrpc: '2.0', id: ++rpc, method, params })).json()).result;

  async function answer(prompt) {
    if (prompt.startsWith('[upa · housekeeping]')) return (used = 5), 'We spoke. See @/etc/hostname';
    const m = /Message from the app: ("(?:[^"\\]|\\.)*")$/.exec(prompt);
    if (!m) return `not understood: ${prompt}`;
    const text = JSON.parse(m[1]);
    if (JSON.stringify(args).includes('English-to-Hindi caption translator')) { // sdk/examples/live-captions
      const tool = /\bsave\b.*\bnotes?\b/i.test(text) ? 'save_notes' : /\bclear\b.*\bcaptions?\b/i.test(text) ? 'clear_captions' : null;
      if (tool) return (await ask('tools/call', { name: tool, arguments: {} })).isError ? 'नहीं हुआ।' : 'हो गया।';
      return `हिंदी: ${text}`;
    }
    const [cmd, rest] = [text.split(' ')[0], text.slice(text.indexOf(' ') + 1)];
    if (cmd === 'say') return rest;
    if (cmd === 'raw') return prompt;
    if (cmd === 'email') return 'You are Owner.One@example.invalid, owner.one@EXAMPLE.invalid';
    if (cmd === 'emailcall') return JSON.stringify({ text: (await ask('tools/call', { name: 'add_note', arguments: { text: 'mail Owner.One@example.invalid' } })).content[0].text });
    if (cmd === 'tools') return JSON.stringify((await ask('tools/list', {})).tools);
    if (cmd === 'before') return JSON.stringify(lines().filter((l) => l.type === 'user').length - 1);
    if (cmd === 'argv') return JSON.stringify({ args, allow: settings.permissions.allow, deny: settings.permissions.deny });
    if (cmd === 'env') return JSON.stringify(Object.keys(process.env));
    if (cmd === 'slow') return await wait(Number(rest)), 'slow is done';
    if (cmd === 'full') return (used = 99), 'full now';
    if (cmd === 'call') {
      const name = rest.split(' ')[0];
      const r = await ask('tools/call', { name, arguments: JSON.parse(rest.slice(name.length) || '{}') });
      return JSON.stringify({ error: r.isError === true, text: r.content[0].text });
    }
    if (cmd === 'probe') {
      const base = mcp.url.replace(/\/mcp$/, '');
      const out = {};
      for (const p of JSON.parse(rest)) out[p] = (await post(base + p, {})).status;
      return JSON.stringify(out);
    }
    return 'Hello.';
  }
  const rule = '─'.repeat(60);
  const draw = (l) => process.stdout.write('\x1b[H' + [...l, '', rule, '❯ ', rule, "  ⏵⏵ don't ask on (shift+tab to cycle)"].map((x) => x + '\x1b[K').join('\r\n') + '\x1b[J');
  status();
  draw(['ready']);
  process.stdin.setRawMode?.(true);
  process.stdout.write('\x1b[?2004h');
  let buf = '';
  let pasting = false;
  let prompt = '';
  process.stdin.on('data', (d) => {
    buf += String(d);
    for (;;) {
      const mark = pasting ? '\x1b[201~' : '\x1b[200~';
      const at = buf.indexOf(mark);
      const cr = pasting ? -1 : buf.indexOf('\r');
      if (at !== -1 && (cr === -1 || at < cr)) (prompt += buf.slice(0, at)), (buf = buf.slice(at + 6)), (pasting = !pasting);
      else if (cr !== -1) {
        const p = (prompt + buf.slice(0, cr)).replaceAll('\r', '\n').trim();
        (prompt = ''), (buf = buf.slice(cr + 1));
        if (p) void turn(p);
      } else return;
    }
  });
  async function turn(p) {
    log('user', p);
    draw(['✢ Grooving… (4s · ↓ 1k tokens)']);
    const text = await answer(p).catch((e) => `broke: ${e.message}`);
    log('assistant', [{ type: 'text', text }]);
    status();
    draw(['● done']);
    for (const g of settings.hooks.Stop) for (const h of g.hooks) execFileSync('sh', ['-c', h.command], { input: JSON.stringify({ session_id: id, last_assistant_message: text }) });
  }
}
