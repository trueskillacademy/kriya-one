#!/usr/bin/env node
// A stand-in for `claude` in Kriya Universe's tests with a whole Kriya One: an input box like the TUI. A prompt (bracketed
// paste + Enter) plays one request over the two test apps through the server's real MCP address: Kriya (it has app_work)
// divides it, an app's worker (it has do) does its part. FAKE_PACE stretches the pauses. No model, no login.
import fs from 'node:fs';
import path from 'node:path';

process.title = 'claude';
const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
if (args.includes('--version')) console.log('2.1.354 (Claude Code)'), process.exit(0);
if (args.includes('--input-format')) {
  // Kriya asks which models there are (server/claudemodels.ts).
  process.stdin.once('data', (d) => {
    const { request_id } = JSON.parse(String(d));
    const models = [{ value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', supportedEffortLevels: ['low', 'medium', 'high'] }, { value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6', supportedEffortLevels: ['low', 'medium', 'high'] }];
    console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: { models } } }));
    process.exit(0);
  });
} else if (!arg('--mcp-config')) process.exit(0);
else tui();

function tui() {
  const sid = arg('--session-id') ?? arg('--resume');
  const state = process.env.UPA_STATE;
  const mcp = JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8').replace(/\$\{(\w+)\}/g, (_, k) => process.env[k] ?? '')).mcpServers.upa;
  const pace = Number(process.env.FAKE_PACE) || 1;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms * pace));
  let rpc = 0;
  async function ask(method, params) {
    const r = await fetch(mcp.url, { method: 'POST', headers: { ...mcp.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method, params }) });
    const t = await r.text();
    const data = t.match(/^data: (.*)$/m)?.[1] ?? t;
    return JSON.parse(data).result;
  }
  const call = async (name, input) => {
    const r = await ask('tools/call', { name, arguments: input });
    const t = r?.content?.map((c) => c.text).join('') ?? '';
    process.stdout.write(`● ${name}(${JSON.stringify(input).slice(0, 90)})\n  ⎿ ${t.slice(0, 90)}\n`);
    try {
      return JSON.parse(t);
    } catch {
      return t;
    }
  };
  async function turn(prompt) {
    const tools = (await ask('tools/list', {})).tools.map((t) => t.name);
    fs.writeFileSync(path.join(state, 'fake-tools.json'), JSON.stringify(tools));
    if (tools.includes('app_work')) {
      await sleep(300);
      const a = await call('app_work', { name: 'sales table and notes', parts: [{ app: 'test', task: 'Put in the sales by region' }] });
      await call('app_work', { name: 'sales table and notes', facts: String(a?.results?.[0]?.from_the_worker ?? ''), parts: [{ app: 'test', task: 'Mark the best region' }, { app: 'test2', task: 'Write a short summary' }] });
      return 'The table is filled in, the best region is marked, and the summary is in the notes.';
    }
    if (tools.includes('finish')) {
      // An ordinary worker at work, for something to watch in the Workers app.
      const files = ['src/checkout.ts', 'src/cart.ts', 'test/checkout.test.ts', 'src/prices.ts'];
      for (let i = 0; i < 240; i++) {
        const f = files[i % 4];
        process.stdout.write([`● Read(${f})\n  ⎿ Read ${120 + i * 7} lines\n\n`, `● Update(${f})\n  ⎿ Updated ${f} with ${3 + i} additions\n     ${40 + i} -  const total = items.reduce((a, x) => a + x.price, 0);\n     ${40 + i} +  const total = round(items.reduce((a, x) => a + x.price * x.count, 0));\n\n`, `● Bash(node --test ${f})\n  ⎿ ✔ adds up the prices of all items (${2 + i} ms)\n    ✔ rounds to two places\n\n`][i % 3]);
        await sleep(400);
      }
      return 'Done.';
    }
    const act = async (label, commands, ms = 500) => (await sleep(ms), await call('do', { rev: 999, label, commands }));
    if (/sales by region/.test(prompt)) {
      await act('Adding the regions', [{ op: 'add', text: 'North', value: 420 }, { op: 'add', text: 'South', value: 310 }]);
      await act('Adding the rest', [{ op: 'add', text: 'West', value: 265 }, { op: 'add', text: 'East', value: 198 }]);
      return 'Four regions, the total is 1193. North is the best with 420.';
    }
    if (/Mark the best/.test(prompt)) return await act('Marking North', [{ op: 'mark', id: 'L1', on: true }], 900), 'North is marked.';
    await act('Writing the first line', [{ op: 'add', text: 'Sales came to 1193 in the quarter.' }]);
    await act('Writing the rest', [{ op: 'add', text: 'North leads with 420, which is 35% of all sales.' }, { op: 'add', text: 'East is the smallest with 198.' }], 900);
    return 'The summary has three lines.';
  }
  const rule = '─'.repeat(60);
  const box = () => process.stdout.write(rule + '\n❯ \n' + rule + '\n  Sonnet 5.6\n');
  process.stdout.write(' Claude Code (a stand-in for tests)\n\n');
  box();
  process.stdin.setRawMode?.(true);
  process.stdout.write('\x1b[?2004h');
  let buf = '';
  let prompt = '';
  let pasting = false;
  process.stdin.on('data', async (d) => {
    buf += String(d);
    for (;;) {
      const mark = pasting ? '\x1b[201~' : '\x1b[200~';
      const at = buf.indexOf(mark);
      const cr = pasting ? -1 : buf.indexOf('\r');
      if (at !== -1 && (cr === -1 || at < cr)) {
        prompt += buf.slice(0, at);
        buf = buf.slice(at + 6);
        pasting = !pasting;
        continue;
      }
      if (cr === -1) return;
      prompt += buf.slice(0, cr);
      buf = buf.slice(cr + 1);
      const text = prompt.trim();
      prompt = '';
      if (!text) continue;
      process.stdout.write('✢ Thinking… (1s)\n');
      const reply = await turn(text).catch((e) => `error: ${e.message}`);
      process.stdout.write(`● ${reply}\n\n`);
      box();
      fs.writeFileSync(path.join(state, 'status.json'), JSON.stringify({ session_id: sid, model: { id: 'sonnet', display_name: 'Sonnet' }, cost: { total_cost_usd: 0 }, context_window: { used_percentage: 1 } }));
      fs.writeFileSync(path.join(state, 'stop.json'), JSON.stringify({ session_id: sid, last_assistant_message: reply }));
    }
  });
}
