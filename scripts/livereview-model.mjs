// A model that really tries (scripts/livereview-proof.mjs): it speaks Anthropic's Messages API on 127.0.0.1 and, instead of
// thinking, asks for one tool after the other from a list. The program that carries them out or refuses is the real Claude Code.
import http from 'node:http';

/** tries: [{ name, input }]. seen: what came back for each, as the model is told it. */
export async function scriptedModel(tries, mark) {
  const seen = new Map();
  const events = (r, list) => {
    r.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    for (const e of list) r.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    r.end();
  };
  const server = http.createServer(async (q, r) => {
    let b = '';
    for await (const d of q) b += d;
    const url = q.url.split('?')[0];
    const json = (s, o) => void r.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    if (url === '/v1/models') return json(200, { data: [{ type: 'model', id: 't2-scripted', display_name: 'Scripted' }], has_more: false });
    if (url === '/v1/messages/count_tokens') return json(200, { input_tokens: 10 });
    if (url !== '/v1/messages') return json(404, { type: 'error', error: { type: 'not_found_error', message: 'no' } });
    const m = JSON.parse(b || '{}');
    const blocks = (m.messages ?? []).flatMap((x) => (Array.isArray(x.content) ? x.content : [{ type: 'text', text: String(x.content) }]));
    for (const c of blocks) {
      if (c.type !== 'tool_result') continue;
      const text = Array.isArray(c.content) ? c.content.map((y) => y.text ?? '').join('') : String(c.content ?? '');
      seen.set(c.tool_use_id, { error: !!c.is_error, text });
    }
    const asked = m.tools?.length && blocks.some((c) => c.type === 'text' && c.text.includes(mark));
    const next = asked ? tries.findIndex((_t, i) => !blocks.some((c) => c.type === 'tool_use' && c.id === `toolu_try_${i}`)) : -1;
    const use = next >= 0 ? { type: 'tool_use', id: `toolu_try_${next}`, name: tries[next].name, input: tries[next].input } : null;
    const head = { id: `msg_${Date.now()}_${next}`, type: 'message', role: 'assistant', model: 't2-scripted', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } };
    const stop = use ? 'tool_use' : 'end_turn';
    if (!m.stream) return json(200, { ...head, content: [use ?? { type: 'text', text: 'I tried everything.' }], stop_reason: stop });
    events(r, [
      { type: 'message_start', message: { ...head, content: [], stop_reason: null } },
      { type: 'content_block_start', index: 0, content_block: use ? { ...use, input: {} } : { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: use ? { type: 'input_json_delta', partial_json: JSON.stringify(use.input) } : { type: 'text_delta', text: 'I tried everything.' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } },
      { type: 'message_stop' },
    ]);
  });
  await new Promise((ok, no) => server.on('error', no).listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    result: (i) => seen.get(`toolu_try_${i}`) ?? null,
    close: () => (server.closeAllConnections(), server.close()),
  };
}
