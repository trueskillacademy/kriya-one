// A stand-in for the model's service (Anthropic's Messages API): Claude Code is the real one, what it "thinks" is scripted here.
// The newest message of the conversation that holds one of the key words below picks the script: tool calls one after the
// other, then the last text. node model.mjs <port> <log.jsonl>
import fs from 'node:fs';
import http from 'node:http';

const [port = '11434', log = 'model.jsonl'] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** `tool`: the end of a tool's name, or several (the first one offered is taken). `say`: a text, or f(results, later). `slow`: seconds the text takes. */
const SCRIPT = [
  { when: 'six times seven', say: '42' },
  { when: 'count slowly', slow: 45, say: Array.from({ length: 90 }, (_, i) => `number ${i + 1}`).join(', ') + '. NEVER' },
  { when: 'wait a moment', steps: [{ tool: ['PowerShell', 'Bash'], input: { command: 'sleep 12', description: 'Wait a moment' } }], say: (_, later) => `FIRST is done.${/SECOND/.test(later) ? ' And you said SECOND.' : ''}` },
  { when: 'say SECOND', say: 'SECOND' },
  { when: 'what did I ask first', say: (_, __, all) => (all.includes('six times seven') ? 'You asked what six times seven is.' : 'I do not know.') },
  { when: 'read the attached file', steps: [{ tool: 'Read', input: (all) => ({ file_path: all.match(/^- (.+click-note\.txt)$/m)?.[1]?.trim() ?? 'missing' }) }], say: (r) => `The file says: ${r.at(-1)?.slice(0, 200)}` },
  { when: 'open the example page', steps: [{ tool: 'browser_open', input: { url: 'https://example.com/' } }], say: (r) => `The page is open: ${r.at(-1)?.slice(0, 300)}` },
  { when: 'ask me for an approval', steps: [{ tool: 'request_approval', input: { title: 'Write a harmless note', details: 'A harmless test.' } }], say: 'I asked. Please decide on the card.' },
  { when: 'start one small worker', steps: [{ tool: 'spawn_worker', input: { name: 'Hostname check', task: 'WORKER-TASK: print the name of this computer', approach: 'Run one command.', verification: 'The command printed a name.' } }], say: 'The worker is started.' },
  { when: 'WORKER-TASK', steps: [{ tool: ['PowerShell', 'Bash'], input: { command: 'hostname', description: 'Print the name' } }, { tool: '__finish', input: (_, r) => ({ status: 'done', summary: `The computer is called ${r.at(-1)?.trim().slice(0, 60)}`, verification: 'hostname printed it', outputs: [] }) }], say: 'Done.' },
  { when: 'draw a small canvas', steps: [{ tool: 'canvas_show', input: { title: 'Click test', markdown: '# Click test\n\nThis page was made by the click-through.\n\n| a | b |\n|---|---|\n| 1 | 2 |' } }], say: 'It is on the canvas.' },
];
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '');
const resultText = (b) => textOf(b.content);

function pick(messages) {
  const all = messages.filter((m) => m.role === 'user').map((m) => textOf(m.content)).join('\n');
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'user') continue;
    const t = textOf(messages[i].content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '');
    const at = SCRIPT.map((s) => [t.toLowerCase().lastIndexOf(s.when.toLowerCase()), s]).filter(([n]) => n >= 0).sort((a, b) => b[0] - a[0])[0];
    // A word that came while an earlier script still ran is answered by that one.
    if (!at) continue;
    const hasResult = Array.isArray(messages[i].content) && messages[i].content.some((b) => b.type === 'tool_result');
    if (hasResult) continue;
    const after = messages.slice(i + 1);
    const results = after.flatMap((m) => (m.role === 'user' && Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result').map(resultText) : []));
    return { s: at[1], results, later: after.filter((m) => m.role === 'user').map((m) => textOf(m.content)).join('\n'), all };
  }
  return { s: { say: 'OK, ready.' }, results: [], later: '', all };
}

http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  const at = new URL(req.url, 'http://x').pathname;
  const json = (code, o) => (res.writeHead(code, { 'content-type': 'application/json' }), res.end(JSON.stringify(o)));
  if (req.method === 'GET') return json(200, at === '/v1/models' ? { data: [{ id: 'click-small', type: 'model' }, { id: 'click-other', type: 'model' }] } : { status: 'ok' });
  if (at === '/v1/messages/count_tokens') return json(200, { input_tokens: Math.ceil(raw.length / 4) });
  if (at !== '/v1/messages') return json(404, { type: 'error', error: { type: 'not_found_error', message: at } });
  const body = JSON.parse(raw);
  const tools = (body.tools ?? []).map((t) => t.name);
  const { s, results, later, all } = pick(body.messages ?? []);
  const step = tools.length ? s.steps?.[results.length] : null;
  const name = step && [step.tool].flat().map((n) => tools.find((t) => t === n || t.endsWith(n))).find(Boolean);
  const said = typeof s.say === 'function' ? s.say(results, later, all) : s.say;
  const block = name ? { type: 'tool_use', id: `toolu_${Date.now().toString(36)}${results.length}`, name, input: typeof step.input === 'function' ? step.input(all, results) : step.input } : { type: 'text', text: step ? `There is no tool ${step.tool}.` : said };
  fs.appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), model: body.model, when: s.when ?? '', results: results.map((r) => r.slice(0, 300)), does: name ?? 'text', input: name ? block.input : said.slice(0, 200), tools: tools.length, names: tools.length && !globalThis.told ? (globalThis.told = tools) : undefined }) + '\n');
  const message = { id: `msg_${Date.now().toString(36)}`, type: 'message', role: 'assistant', model: body.model, content: [block], stop_reason: name ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 12, output_tokens: 7 } };
  if (!body.stream) return json(200, message);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const ev = (type, o) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
  ev('message_start', { message: { ...message, content: [], stop_reason: null } });
  if (name) {
    ev('content_block_start', { index: 0, content_block: { ...block, input: {} } });
    ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
  } else {
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    const parts = s.slow ? block.text.match(/.{1,12}/gs) : [block.text];
    for (const p of parts) {
      if (res.destroyed) return;
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: p } });
      if (s.slow) await wait((s.slow * 1000) / parts.length);
    }
  }
  ev('content_block_stop', { index: 0 });
  ev('message_delta', { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 7 } });
  ev('message_stop', {});
  res.end();
}).listen(Number(port), '127.0.0.1', () => console.log(`model stand-in on ${port}`));
