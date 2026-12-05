// A stand-in for the Messages API (SEC1 red team, docker/jail/redteam.sh): the first turn of a conversation that
// offers the Bash tool gets a tool_use running MOCK_COMMAND; the turn after it gets a text answer that repeats the
// tool's result, so `claude -p` prints what the jailed command saw. Anything else (titles, counts) gets "ok".
//   node mock-anthropic.mjs PORT      (MOCK_COMMAND in the env)
import http from 'node:http';

const port = Number(process.argv[2] || 18080);
const command = process.env.MOCK_COMMAND || 'id';

const sse = (res, events) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
};
const start = (model) => ['message_start', { type: 'message_start', message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } }];
const end = (reason) => [
  ['message_delta', { type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 5 } }],
  ['message_stop', { type: 'message_stop' }],
];
const textEvents = (model, text) => [
  start(model),
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  ...end('end_turn'),
];
const toolEvents = (model) => [
  start(model),
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_sec1', name: 'Bash', input: {} } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'SEC1 red team' }) } }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  ...end('tool_use'),
];

const resultText = (body) => {
  for (const m of body.messages ?? []) {
    for (const c of Array.isArray(m.content) ? m.content : []) {
      if (c.type === 'tool_result') return typeof c.content === 'string' ? c.content : (c.content ?? []).map((x) => x.text ?? '').join('');
    }
  }
  return null;
};

http
  .createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      if (!req.url.startsWith('/v1/messages')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{}');
      }
      if (req.url.startsWith('/v1/messages/count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"input_tokens":10}');
      }
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {}
      const model = body.model || 'claude-mock';
      const result = resultText(body);
      const hasBash = (body.tools ?? []).some((t) => t.name === 'Bash');
      const events = result !== null ? textEvents(model, `TOOL-RESULT-BEGIN\n${result}\nTOOL-RESULT-END`) : hasBash ? toolEvents(model) : textEvents(model, 'ok');
      if (body.stream) return sse(res, events);
      const content = events.filter(([e]) => e === 'content_block_start').map(([, d], i) => ({ ...d.content_block, ...(d.content_block.type === 'text' ? { text: events.find(([e, x]) => e === 'content_block_delta' && x.index === i)[1].delta.text } : { input: { command } }) }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'msg_x', type: 'message', role: 'assistant', model, content, stop_reason: result === null && hasBash ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } }));
    });
  })
  .listen(port, '127.0.0.1', () => console.log(`mock anthropic on ${port}`));
