import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { kriyaOne } from './universe-one.ts';

// CHECKSLOW1: canvas_check (server/livecheck.ts) on apps whose data takes its time. One that asks for its data again and
// never draws it does not pass, however late the answer is; one that draws it does; and the look ends, whatever the app does.
const FIX = path.resolve(import.meta.dirname, 'fixtures/taskbook');
const good = fs.readFileSync(path.join(FIX, 'index.html'), 'utf8').replace("HOW = 'plain'", "HOW = 'listens'");
const never = good.replace('UPA.onData(load)', "UPA.onData(() => fetch('api/items'))");
// Something small that is there at once comes before the data.
const first = (html: string) => html.replace("await (await fetch('api/items')).json()", "(await fetch('api/hello'), await (await fetch('api/items')).json())").replace("UPA.onData(() => fetch('api/items'))", "UPA.onData(async () => (await fetch('api/hello'), fetch('api/items')))");
const NEVER = 60_000;
const APPS: Record<string, { html: string; ms: number; again?: number; ok: boolean; why?: RegExp }> = {
  'draws-400': { html: good, ms: 400, ok: true },
  'draws-1500': { html: good, ms: 1500, ok: true },
  'draws-4000': { html: good, ms: 4000, ok: true },
  'draws-second': { html: first(good), ms: 900, ok: true },
  'polls': { html: `${good}<script>setInterval(() => fetch('api/hello'), 150)</script>`, ms: 700, ok: true },
  'hangs-on': { html: `${good}<script>fetch('api/wait')</script>`, ms: 400, ok: true },
  'never-400': { html: never, ms: 400, ok: false, why: /doesn’t show what changed/ },
  'never-1500': { html: never, ms: 1500, ok: false, why: /doesn’t show what changed/ },
  'never-4000': { html: never, ms: 4000, ok: false, why: /doesn’t show what changed/ },
  'never-second': { html: first(never), ms: 900, ok: false, why: /doesn’t show what changed/ },
  'no-answer': { html: good, ms: 100, again: NEVER, ok: false, why: /did not answer within/ },
};

describe('canvas_check: an app whose data is slow', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  before(async () => {
    k = await kriyaOne({ engine: true, testApps: false, prepare: (home: string) => {
      for (const [slug, a] of Object.entries(APPS)) {
        const dir = path.join(home, 'tools', slug);
        fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
        // again: how long every answer after the first few takes (the ordinary look, and the start of the live one).
        const start = fs.readFileSync(path.join(FIX, 'start.mjs'), 'utf8')
          .replace("if (p === '/api/items') return", `if (p === '/api/hello') return send('application/json', '{}');\n  if (p === '/api/wait') return void setTimeout(() => send('application/json', '{}'), ${NEVER});\n  if (p === '/api/items') await new Promise((r) => setTimeout(r, ++asked > 2 ? ${a.again ?? a.ms} : ${a.ms}));\n  if (p === '/api/items') return`)
          .replace('createServer(', 'let asked = 0;\ncreateServer(');
        fs.writeFileSync(path.join(dir, 'start.mjs'), start);
        fs.writeFileSync(path.join(dir, 'index.html'), a.html);
        fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ slug, name: slug, description: 'A list.', summary: 'A list.', app: { start: 'start.mjs' }, secrets: [], workers: false }));
        fs.writeFileSync(path.join(dir, 'state', 'items.json'), JSON.stringify([{ id: 1, text: 'Water the plants' }]));
      }
    } });
    const master = () => JSON.parse(fs.readFileSync(path.join(k.home, 'state', 'state.json'), 'utf8')).sessions.master?.token;
    for (let i = 0; i < 200 && !master(); i++) await new Promise((r) => setTimeout(r, 100));
    await k.master('reload_tools', {});
  });
  after(async () => void (await k?.close()));

  for (const [slug, a] of Object.entries(APPS)) test(`${slug}: ${a.ok ? 'passes' : 'does not pass'}`, async () => {
    const item = await k.master('canvas_open_tool', { tool: slug, focus: false });
    const from = Date.now();
    const r = await k.master('canvas_check', { item_id: item.item_id, screenshot: false });
    const took = Date.now() - from;
    console.log(`${slug}: ${took} ms`);
    assert.deepEqual([r.ok, r.live?.data, r.live?.state], [a.ok, a.ok ? 'ok' : 'missing', 'ok'], JSON.stringify(r));
    if (a.ok) assert.equal(r.live.note, undefined, 'it was seen drawn');
    if (a.why) assert.match(r.problem, a.why);
    assert.ok(took < 45_000, `${took} ms`);
  });
});
