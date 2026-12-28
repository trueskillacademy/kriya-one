// The smallest app of the Kriya SDK: a worker with one tool. Node 24 or newer, nothing to install.
//   KRIYA_URL=http://localhost:8810 KRIYA_KEY=ksk_… node hello.mjs "Remember to buy milk"
const url = process.env.KRIYA_URL ?? 'http://localhost:8810';
const notes = [];

// Which model? The one chosen last for this app, else the first that is ready.
const r = await fetch(`${url}/api/sdk/v1/engines`, { headers: { authorization: `Bearer ${process.env.KRIYA_KEY}` } });
const list = await r.json();
if (!r.ok) throw new Error(list.error.message);
const first = list.engines.find((e) => e.ready);
if (!list.last && !first) throw new Error('No AI provider is ready in Kriya.');
const { engine, model, effort } = list.last ?? { engine: first.id, model: first.models[0].id, effort: first.efforts[0] ?? '' };

const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/api/sdk/v1/connect`);
const send = (m) => ws.send(JSON.stringify(m));
ws.onopen = () => send({ type: 'hello', key: process.env.KRIYA_KEY, version: 1 });
ws.onmessage = ({ data }) => {
  const m = JSON.parse(data);
  if (m.type === 'welcome') {
    send({ type: 'tools.declare', tools: [{ name: 'add_note', description: 'Saves one note.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] });
    send({ type: 'worker.start', engine, model, effort, instructions: 'Save what the user wants to remember with add_note. Then answer in one short sentence.' });
  }
  if (m.type === 'worker.state' && m.state === 'ready' && !ws.asked) (ws.asked = true), send({ type: 'worker.send', id: '1', text: process.argv[2] ?? 'Remember to buy milk' });
  if (m.type === 'worker.state' && m.state === 'error') console.error(m.message), ws.close();
  if (m.type === 'tool.call') {
    // Your own code does the work. Check the arguments: they come from an AI.
    if (typeof m.args.text !== 'string') return send({ type: 'tool.result', callId: m.callId, ok: false, error: 'text is missing' });
    notes.push(m.args.text);
    send({ type: 'tool.result', callId: m.callId, ok: true, result: { saved: notes.length } });
  }
  if (m.type === 'worker.done') console.log(`Worker: ${m.text}\nNotes: ${JSON.stringify(notes)}`), ws.close();
  if (m.type === 'worker.failed' || m.type === 'error') console.error(m.message), ws.close();
};
