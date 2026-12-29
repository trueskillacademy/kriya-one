// A stand-in for the model API on localhost: it keeps the requests and plays a script (tool calls, then a text). It proves
// the gate's own plumbing, and shows the exact start-up request, without a sign-in or a token spent.
import http from 'node:http';

export async function stub(script = ['OK']) {
  const requests = [];
  let step = 0;
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    if (req.method !== 'POST' || !req.url.startsWith('/v1/messages')) return res.writeHead(404).end();
    const body = JSON.parse(raw);
    if (req.url.includes('count_tokens')) return res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}');
    const main = !!body.tools?.length || JSON.stringify(body).length > 5000;
    if (main) requests.push(body);
    const s = main ? (script[Math.min(step++, script.length - 1)] ?? 'OK') : 'OK';
    const block = typeof s === 'string' ? { type: 'text', text: '' } : { type: 'tool_use', id: `toolu_${step}`, name: s.name, input: {} };
    const delta = typeof s === 'string' ? { type: 'text_delta', text: s } : { type: 'input_json_delta', partial_json: JSON.stringify(s.input) };
    const ev = [
      ['message_start', { message: { id: `msg_${step}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }],
      ['content_block_start', { index: 0, content_block: block }], ['content_block_delta', { index: 0, delta }], ['content_block_stop', { index: 0 }],
      ['message_delta', { delta: { stop_reason: typeof s === 'string' ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } }], ['message_stop', {}],
    ];
    res.writeHead(200, { 'content-type': 'text/event-stream' }).end(ev.map(([type, d]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`).join(''));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => (server.closeAllConnections(), server.close()) };
}
