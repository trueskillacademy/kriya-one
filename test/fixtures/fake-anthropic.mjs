#!/usr/bin/env node
// A fake Anthropic Messages endpoint (what a local LLM server behind the `local` harness speaks, docs/HARNESSES.md):
// POST /v1/messages answers with a canned reply, streamed (SSE) when the request asks for it. A request that offers
// tools gets the scripted tool calls first, one per round trip ("steps": the next one after each tool_result), then the
// final text; a request without tools (a title, a summary) gets the text. GET / and /health answer 200 (the reachability
// check). Every request is logged (method, path, model, which auth headers it carried, never their values beyond a
// prefix) to FAKE_ANTHROPIC_LOG, so a test can check what reached it. A step or a reply with `when` applies only to a
// conversation whose first user message contains that text (a master's turns differ: a chat message, a watchdog
// check, the compaction prompt); `replies: [{when, text}]` picks the final text the same way.
//
//   FAKE_ANTHROPIC_PORT=0 FAKE_ANTHROPIC_LOG=/tmp/log.jsonl FAKE_ANTHROPIC_STEPS='[{"name":"mcp__upa__progress","input":{"text":"hi"}}]' node fake-anthropic.mjs
//
// Prints "listening <port>" when ready. Importable too: start({ port, log, steps, text }) → { port, close }.
import fs from 'node:fs';
import http from 'node:http';

function sse(res, events) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
}

/** The reply as a full message and as the stream of events Claude Code reads. */
function reply(model, content, stopReason) {
  const id = `msg_fake_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const usage = { input_tokens: 12, output_tokens: 7 };
  const message = { id, type: 'message', role: 'assistant', model, content, stop_reason: stopReason, stop_sequence: null, usage };
  const events = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 12, output_tokens: 1 } } }]];
  content.forEach((block, index) => {
    if (block.type === 'text') {
      events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }]);
      // In two pieces, as a real stream would.
      const half = Math.ceil(block.text.length / 2);
      for (const part of [block.text.slice(0, half), block.text.slice(half)]) if (part) events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: part } }]);
    } else {
      events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } }]);
      events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } }]);
    }
    events.push(['content_block_stop', { type: 'content_block_stop', index }]);
  });
  events.push(['message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 7 } }]);
  events.push(['message_stop', { type: 'message_stop' }]);
  return { message, events };
}

/** How many tool calls this conversation has made so far: the tool_result blocks in it. */
const toolResults = (messages) =>
  (messages ?? []).reduce((n, m) => n + (Array.isArray(m.content) ? m.content.filter((c) => c?.type === 'tool_result').length : 0), 0);

/** The first user message's text (a string, or its text blocks). */
const firstText = (messages) => {
  const c = (messages ?? []).find((m) => m.role === 'user')?.content;
  return typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '';
};

export function start({ port = 0, host = '127.0.0.1', log = '', steps = [], replies = [], text = 'Done: the fake model answered.', models = ['fake-local'] } = {}) {
  const record = (o) => log && fs.appendFileSync(log, JSON.stringify({ ts: Date.now(), ...o }) + '\n');
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, 'http://x');
    const auth = String(req.headers.authorization ?? '');
    const entry = {
      method: req.method,
      path: url.pathname,
      // Which credential came, by its shape only: a test checks that no Claude login reached the local model.
      authorization: auth ? auth.slice(0, 18) : null,
      xApiKey: req.headers['x-api-key'] ? String(req.headers['x-api-key']).slice(0, 10) : null,
      oauth: /sk-ant-oat/.test(auth) || /sk-ant-oat/.test(String(req.headers['x-api-key'] ?? '')),
    };
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health' || url.pathname === '/v1/models')) {
      record(entry);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(url.pathname === '/v1/models' ? { data: models.map((id) => ({ id, type: 'model' })) } : { status: 'ok', model: 'fake-local' }));
    }
    if (req.method === 'POST' && url.pathname === '/v1/messages/count_tokens') {
      record(entry);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ input_tokens: Math.ceil(raw.length / 4) }));
    }
    if (req.method !== 'POST' || url.pathname !== '/v1/messages') {
      record(entry);
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: `no ${url.pathname}` } }));
    }
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'invalid JSON' } }));
    }
    const tools = (body.tools ?? []).map((t) => t.name);
    const done = toolResults(body.messages);
    const first = firstText(body.messages);
    const applies = (x) => !x.when || first.includes(x.when);
    // The next scripted call, if this request offers that tool.
    const step = tools.length ? steps.filter(applies)[done] : undefined;
    const final = replies.find(applies)?.text ?? text;
    const usable = step && tools.includes(step.name);
    const content = usable ? [{ type: 'tool_use', id: `toolu_fake_${done}_${Date.now().toString(36)}`, name: step.name, input: step.input ?? {} }] : [{ type: 'text', text: final }];
    record({ ...entry, model: body.model, stream: !!body.stream, tools: tools.length, toolResults: done, answered: usable ? step.name : 'text', prompt: first.slice(0, 4000) });
    const r = reply(body.model ?? 'fake-local', content, usable ? 'tool_use' : 'end_turn');
    if (body.stream) return sse(res, r.events);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(r.message));
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve({ port: server.address().port, close: () => new Promise((r) => (server.closeAllConnections?.(), server.close(r))) })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await start({
    port: Number(process.env.FAKE_ANTHROPIC_PORT ?? 0),
    host: process.env.FAKE_ANTHROPIC_HOST ?? '127.0.0.1',
    log: process.env.FAKE_ANTHROPIC_LOG ?? '',
    steps: JSON.parse(process.env.FAKE_ANTHROPIC_STEPS ?? '[]'),
    text: process.env.FAKE_ANTHROPIC_TEXT ?? undefined,
  });
  console.log(`listening ${s.port}`);
}
