import { createMcpHandler, McpServer, requireScopes } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { store } from './person.mjs';

// The app's verbs (verbs.mjs) as MCP tools. The protocol, its versions and its checks are the official SDK's.

const DOES = {
  read: { scope: 'read', annotations: { readOnlyHint: true, openWorldHint: false } },
  add: { scope: 'write', annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  change: { scope: 'write', annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false } },
  delete: { scope: 'write', annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } },
};
const ANSWER_MAX = 200_000;

/** What verbs.mjs says, looked at once at the start: a server with a wrong verb does not start. */
export function readVerbs(make) {
  const all = Object.entries(typeof make === 'function' ? make({ z }) : {});
  if (!all.length || all.length > 40) throw new Error('verbs.mjs: `verbs` must give 1 to 40 verbs');
  return all.map(([name, v]) => {
    const wrong = !/^[a-z][a-z0-9_]{1,48}$/.test(name) ? 'its name must be small letters, digits and _' : !Object.hasOwn(DOES, v?.does) ? '`does` must be read, add, change or delete'
      : ![v.title, v.description].every((t) => typeof t === 'string' && t.trim() && t.length <= 600) ? 'it needs a title and a description' : typeof v.run !== 'function' ? 'it needs run()' : null;
    if (wrong) throw new Error(`verbs.mjs: ${name}: ${wrong}`);
    return { name, title: v.title, description: v.description, ...DOES[v.does], input: z.strictObject(v.input ?? {}), run: v.run };
  });
}

class Say extends Error {}
const words = (e) =>
  e instanceof Say ? e.message
    : e?.code === 'permission-denied' ? 'The signed-in person may not do that in this app.'
      : e?.code === 'not-found' ? 'That is not there.' : 'That did not work. Try again later.';

export function createMcp({ name, instructions, verbs, people }) {
  const run = (v) => async (input, ctx) => {
    try {
      const { db, uid, email, name: person } = await people.as(ctx.http.authInfo.extra.uid);
      const out = await v.run({ db, store, uid, email, name: person, say: (m) => { throw new Say(String(m).slice(0, 500)); } }, input);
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
