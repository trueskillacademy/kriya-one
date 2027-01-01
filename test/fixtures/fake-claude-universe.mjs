#!/usr/bin/env node
// A stand-in for `claude` in the OS view's tests with a whole Kriya One: an input box like the TUI. A prompt (bracketed
// paste + Enter) plays one request over the two test apps through the server's real MCP address: Kriya works in them
// itself (app_open, app_do). FAKE_PACE stretches the pauses. No model, no login. For the chat's own parts: "think N" thinks
// for N seconds, "steps" makes three steps of its own kind (in the transcript, as Claude Code writes them), Escape ends a turn.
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
  // The transcript, where Kriya reads the steps (server/session.ts runTurn).
  const book = path.join(state, `transcript-${sid}.jsonl`); // in the throwaway's own folder: status.json says where
  const status = () => fs.writeFileSync(path.join(state, 'status.json'), JSON.stringify({ session_id: sid, transcript_path: book, model: { id: 'sonnet', display_name: 'Sonnet' }, cost: { total_cost_usd: 0 }, context_window: { used_percentage: used } }));
  const note = (type, content) => fs.appendFileSync(book, JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content } }) + '\n');
  // What comes while it works: read at the next step, or run as a turn of its own, as Claude Code does.
  const queue = [];
  let busy = false;
  let steps = 0;
  const step = async (name, input, ms, ok = true) => {
    const id = `tool-${Date.now()}-${++steps}`;
    note('assistant', [{ type: 'tool_use', id, name, input }]);
    await sleep(ms);
    note('user', [{ type: 'tool_result', tool_use_id: id, content: ok ? 'ok' : 'failed', is_error: !ok }]);
    for (const q of queue.splice(0)) fs.appendFileSync(book, JSON.stringify({ type: 'attachment', timestamp: new Date().toISOString(), attachment: { type: 'queued_command', prompt: q } }) + '\n');
  };
  let ended = 0; // Escape was pressed: what still runs of that turn says nothing any more
  let used = 41;
  const call = async (name, input) => {
    const r = await ask('tools/call', { name, arguments: input });
    const t = r?.content?.map((c) => c.text).join('') ?? '';
    fs.appendFileSync(path.join(state, 'fake-calls.jsonl'), JSON.stringify([name, input, t]) + '\n');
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
    if (/asked to compact the conversation/.test(prompt)) return (await sleep(600), (used = 6), 'Summary: we talked about steps and a photo.');
    const think = prompt.match(/\bthink (\d+)/)?.[1];
    if (think) return await sleep(think * 1000), 'I have thought about it.';
    if (/\bsteps\b/.test(prompt)) {
      status();
      await step('Bash', { description: 'List the photos of the garden', command: 'ls' }, 1500);
      await step('Read', { file_path: '/shared/Garden plan.md' }, 1500, false);
      await step('Bash', { description: 'Record the release hold', command: 'date' }, 1500);
      return 'The plan has **three beds**. I noted the hold.';
    }
    if (/Attached files:/.test(prompt)) return `I have your file: ${prompt.match(/Attached files:\s*- (.*)/)[1].split('/').pop()}.`;
    if (!tools.includes('app_do')) return 'Hello.';
    const act = async (app, label, commands, ms = 500) => (await sleep(ms), await call('app_do', { app, rev: 999, label, commands }));
    if (/quarter/i.test(prompt)) {
      // Sheet: open the file the person named, totals, then a chart (apps/sheet/guide.js).
      const name = prompt.match(/[\w-]+\.(?:xlsx|csv)/)?.[0];
      let { rev } = await call('app_open', { app: 'sheet', ...(name ? { file: name } : {}) });
      const label = 'Totals and chart';
      const step = async (l, commands) => {
        const r = await call('app_do', { app: 'sheet', rev, label: l, commands });
        rev = r?.rev ?? rev;
        return r;
      };
      if (!name) await step('Sales table', [{ op: 'set', at: 'A1', rows: [['Region', 'October', 'November', 'December'], ['North', 412, 455, 498], ['South', 388, 402, 431], ['East', 295, 318, 340], ['West', 460, 471, 502], ['Export', 160, 174, 190]] }, { op: 'width', cols: 'B:D', px: 92 }]);
      await step(label, [{ op: 'set', at: 'E1', rows: [['Quarter']] }, { op: 'fill', at: 'E2:E6', formula: '=SUM(B2:D2)' }, { op: 'set', at: 'A7', value: 'Total' }, { op: 'fill', at: 'B7:E7', formula: '=SUM(B2:B6)' }, { op: 'format', at: 'A1:E1', bold: true }, { op: 'format', at: 'A7:E7', bold: true, fill: '#FEF3DC' }, { op: 'format', at: 'B2:E7', num: '#,##0' }, { op: 'width', cols: 'B:E', px: 92 }]);
      const r = await step(label, [{ op: 'chart', kind: 'column', title: 'Quarter sales by region', x: 'A2:A6', y: ['E1:E6'] }]);
      return !r?.stepId && !r?.rev ? `Not done: ${JSON.stringify(r)}` : 'Every region and month has its total, and the chart is beside the table.';
    }
    if (!/sales/.test(prompt)) return 'Hello.';
    await call('app_open', { app: 'test' });
    await act('test', 'Adding the regions', [{ op: 'add', text: 'North', value: 420 }, { op: 'add', text: 'South', value: 310 }]);
    await act('test', 'Adding the rest', [{ op: 'add', text: 'West', value: 265 }, { op: 'add', text: 'East', value: 198 }]);
    await call('app_open', { app: 'test2' });
    await act('test2', 'Writing the first line', [{ op: 'add', text: 'Sales came to 1193 in the quarter.' }]);
    await act('test2', 'Writing the rest', [{ op: 'add', text: 'North leads with 420, which is 35% of all sales.' }, { op: 'add', text: 'East is the smallest with 198.' }], 900);
    return 'The table is filled in, and the summary is in the notes.';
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
      if (cr === -1) {
        if (!pasting && /\x1b(?!\[)/.test(buf)) {
          buf = '';
          ended++;
          queue.length = 0;
          busy = false;
          process.stdout.write('\x1b[1A\x1b[2K  ⎿ Interrupted by user\n\n'); // the line that said Thinking goes, as in Claude Code
          box();
        }
        return;
      }
      prompt += buf.slice(0, cr);
      buf = buf.slice(cr + 1);
      const text = prompt.trim();
      prompt = '';
      if (!text) continue;
      if (busy) queue.push(text);
      else void run(text);
    }
  });
  async function run(text, late = false) {
    busy = true;
    process.stdout.write('✢ Thinking… (1s)\n');
    const mine = ended;
    if (!late && !/sent while you work/.test(text)) fs.rmSync(book, { force: true }); // each turn's own steps only; a message handed over belongs to the turn before it
    status(); // says where the transcript is
    note('user', text);
    const reply = await turn(text).catch((e) => `error: ${e.message}`);
    if (mine !== ended) return;
    process.stdout.write(`● ${reply}\n\n`);
    box();
    status();
    fs.writeFileSync(path.join(state, 'stop.json'), JSON.stringify({ session_id: sid, last_assistant_message: reply }));
    busy = false;
    if (queue.length) setTimeout(() => !busy && queue.length && void run(queue.shift(), true), 300);
  }
}
