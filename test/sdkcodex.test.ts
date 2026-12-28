import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
// @ts-ignore plain JS
import { Kriya } from '../sdk/js/kriya.mjs';
import { tmpDir } from './harness.ts';
import { REPO, startKriya } from './sdkserver.ts';

// An app's worker on Codex: the real server and the real session (server/codex.ts, server/codexlock.ts); `codex` is played by
// fixtures/fake-codex.mjs. What the real Codex does with it: test/live/codex-live-test.
const skip = process.platform !== 'linux' && 'Codex runs apps on Linux only (codexlock.ts)';

let k: Awaited<ReturnType<typeof startKriya>>;
let engine: any;
before(async () => {
  if (skip) return;
  // First on the PATH under its own name: a Codex of this computer's owner is never asked.
  const bin = tmpDir('kriya-sdkcodex-bin-');
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nexec ${process.execPath} ${path.join(REPO, 'test', 'fixtures', 'fake-codex.mjs')} "$@"\n`, { mode: 0o755 });
  k = await startKriya('sdkcodex', { UPA_CODEX_BIN: path.join(bin, 'codex'), PATH: `${bin}:${process.env.PATH}` }, (home) => {
    const own = path.join(path.dirname(home), 'home', '.codex');
    fs.mkdirSync(own, { recursive: true });
    fs.writeFileSync(path.join(own, 'auth.json'), '{"made":"up"}');
  });
  const { key } = await k.makeKey('Lists', ['worker']);
  for (let i = 0; i < 60 && !engine?.ready; i++) {
    const r = (await (await fetch(`${k.url}/api/sdk/v1/engines`, { headers: { authorization: `Bearer ${key}` } })).json()) as any;
    engine = r.engines.find((e: any) => e.id === 'codex');
    if (!engine?.ready) await new Promise((ok) => setTimeout(ok, 500));
  }
});
after(() => k?.end());

async function app(name: string) {
  const { key } = await k.makeKey(name, ['worker']);
  const notes: string[] = [];
  const c = new Kriya({ url: k.url, key });
  c.registerTool({ name: 'add_note', description: 'Adds a note.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }, (a: any) => (notes.push(a.text), 'noted'));
  await c.worker.start({ engine: 'codex', model: engine.models[0].id, effort: engine.efforts[0] ?? '', instructions: 'Be ZEBRA.' });
  return { c, notes, say: async (t: string) => (await c.worker.send(t)).text as string };
}

test('the app’s own tool works, Kriya’s own do not, and Codex’s own tools are off', { skip, timeout: 60_000 }, async () => {
  assert.equal(engine?.ready, true, engine?.why);
  const a = await app('Notes');
  assert.equal(await a.say('FAKE tool add_note {"text":"one"}\nFAKE say Done.'), 'Done.');
  assert.deepEqual(a.notes, ['one']);
  for (const t of ['spawn_worker', 'memory_write', 'finish', 'erase']) await a.say(`FAKE tool ${t} {"text":"x","name":"x","task":"x"}`);
  assert.deepEqual(a.notes, ['one']);
  const toml = await a.say('FAKE config');
  assert.deepEqual([...toml.matchAll(/^\[mcp_servers\.(\w+)\]/gm)].map((m) => m[1]), ['upa']);
  for (const f of ['shell_tool', 'unified_exec', 'view_image', 'multi_agent', 'apps']) assert.match(toml, new RegExp(`^${f} = false$`, 'm'));
  assert.match(toml, /^sandbox_mode = "read-only"$/m);
  assert.match(toml, /^web_search = "disabled"$/m);
  a.c.close();
});

test('something that is not its own tool: the turn is stopped', { skip, timeout: 60_000 }, async () => {
  const a = await app('Red team');
  for (const what of ['command_execution completed', 'file_change completed', 'collab_tool_call in_progress', 'web_search completed', 'mcp_tool_call completed other']) await assert.rejects(a.say(`FAKE item ${what}\nFAKE say went on`), (e: Error) => !/went on/.test(e.message), what);
  a.c.close();
});

test('“Too many requests” is said to be busy, a used-up plan is said to be that', { skip, timeout: 60_000 }, async () => {
  const a = await app('Limits');
  await assert.rejects(a.say('FAKE busy'), /busy right now. Try again in a few minutes/);
  await assert.rejects(a.say('FAKE limit'), /plan’s limit is reached/);
  a.c.close();
});
