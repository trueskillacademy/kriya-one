import { createMcpHandler, McpServer, requireScopes } from '@modelcontextprotocol/server';
import { store } from './person.mjs';
import { readStore, Say } from './verbs.mjs';

// The app's verbs (verbs.mjs) as MCP tools. The protocol, its versions and its checks are the official SDK's.

const ANSWER_MAX = 200_000;

const reading = readStore(store);
const words = (e) =>
  e instanceof Say ? e.message
    : e?.code === 'permission-denied' ? 'The signed-in person may not do that in this app.'
      : e?.code === 'not-found' ? 'That is not there.' : 'That did not work. Try again later.';

export function createMcp({ name, instructions, verbs, people }) {
  const run = (v) => async (input, ctx) => {
    try {
      const { db, uid, email, name: person } = await people.as(ctx.http.authInfo.extra.uid);
      const out = await v.run({ db, store: v.scope === 'read' ? reading : store, uid, email, name: person, say: (m) => { throw new Say(String(m).slice(0, 500)); } }, input);
      const text = JSON.stringify(out ?? { ok: true });
      if (text.length > ANSWER_MAX) throw new Say('That is too much at once. Ask for less.');
      return { content: [{ type: 'text', text }] };
    } catch (e) {
      // Which verb and what kind of error; never the input, the person or the data.
      if (!(e instanceof Say)) console.error(JSON.stringify({ severity: 'WARNING', event: 'verb', verb: v.name, kind: e?.code ?? e?.name ?? 'Error' }));
      return { isError: true, content: [{ type: 'text', text: words(e) }] };
    }
  };
  return createMcpHandler(() => {
    const server = new McpServer({ name, version: '1.0.0' }, instructions ? { instructions } : {});
    for (const v of verbs) server.registerTool(v.name, { title: v.title, description: v.description, inputSchema: v.input, annotations: { title: v.title, ...v.annotations }, scopeChallenge: requireScopes(v.scope) }, run(v));
    return server;
  });
}
