import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { cleanPins, cleanViewport, elLabel, formatReview, type Review } from '../server/review.ts';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// Point & say on the server: the review message format (pure) and POST /api/canvas/<id>/review on a real server with
// the login on (the headless render signs in with the session cookie).

const pin = (o: Partial<any> = {}) => ({ n: 1, note: 'make this green and bigger', x: 538, y: 130, ...o });
const approve = { tag: 'button', id: 'approve', classes: ['btn', 'primary'], path: 'main > div.actions > #approve', text: 'Approve', rect: { x: 520, y: 110, w: 120, h: 40 } };

describe('the review message', () => {
  const vp = cleanViewport({ w: 1280, h: 720, sx: 0, sy: 40, dpr: 2, dark: true });
  const pins = cleanPins(
    [
      pin({ el: approve }),
      pin({ n: 2, note: 'swap these two cards', spoken: true, x: 128, y: 216, box: { x: 128, y: 216, w: 576, h: 216 }, el: { tag: 'section', classes: ['cards'], path: 'main > section.cards', text: 'Card A Card B' }, inside: [{ tag: 'div', classes: ['card'], text: 'Card A' }, { tag: 'div', classes: ['card'], text: 'Card B' }] }),
      pin({ n: 3, note: '', x: 1300, y: 10 }),
    ],
    vp,
  );
  const r: Review = { id: 'r-1', ts: '2026-10-24T10:00:00Z', version: 3, pins, viewport: vp, mode: 'snapshot', elements: true, image: '/home/u/uploads/review-c1-v3-r-1.png' };
  const m = formatReview({ id: 'c1', title: 'Landing page' }, r);

  test('one inbox item, tagged with the item, version and "review", and (spoken) when a note was said', () => {
    assert.equal(m.from, 'canvas c1 "Landing page" v3 review (spoken)');
    assert.equal(formatReview({ id: 'c1', title: 'Landing page' }, { ...r, pins: [pins[0]] }).from, 'canvas c1 "Landing page" v3 review');
  });

  test('per pin: number, note, normalised and pixel position, box, the element under it', () => {
    const lines = m.text.split('\n');
    assert.equal(lines[0], 'Point & say review of canvas item c1 "Landing page" v3: 3 pins. Viewport 1280×720 px at scroll 0,40, dark mode. Element info and screenshot from the page itself, as the user sees it.');
    assert.equal(lines[1], 'Screenshot with the pins drawn: /home/u/uploads/review-c1-v3-r-1.png');
    assert.equal(lines[3], '1. Point at 42.0%, 18.1% (538, 130 px) on <button#approve.btn.primary> "Approve" · css: main > div.actions > #approve · element box 520,110 120×40');
    assert.equal(lines[4], '   Note: make this green and bigger');
    assert.equal(lines[5], '2. Box 10.0%–55.0% × 30.0%–60.0% (128,216 576×216 px) around <section.cards> "Card A Card B" · css: main > section.cards · contains: <div.card> "Card A", <div.card> "Card B"');
    assert.equal(lines[6], '   Note (spoken): swap these two cards');
    assert.equal(lines[7], '3. Point at 100.0%, 1.4% (1300, 10 px) (scrolled off screen when sent)');
    assert.equal(lines[8], '   Note: (no note: look at what is marked)');
    assert.match(m.text, /How to act: change exactly these elements in the item's source, publish a new version of c1 \(canvas_show with item_id "c1"; the pins stay on v3 for comparison\), then reply with a numbered summary \(1 …, 2 …\), starting with a SAY line\./);
    const data = JSON.parse(m.text.match(/^Review data: (.*)$/m)![1]);
    assert.deepEqual(data.pins[1].box, { x: 128, y: 216, w: 576, h: 216, nx: 0.1, ny: 0.3, nw: 0.45, nh: 0.3 });
    assert.equal(data.pins[0].el, 'main > div.actions > #approve');
    assert.equal(m.chat.split('\n')[0], 'Review · 3 pins');
  });

  test('cross-origin pages are labelled: coordinates only, the screenshot rendered from the URL', () => {
    const x = formatReview({ id: 'c2', title: 'Site' }, { ...r, pins: cleanPins([pin()], vp), mode: 'url', elements: false });
    assert.match(x.text, /Cross-origin page: coordinates only \(no element info\)\./);
    assert.match(x.text, /Screenshot with the pins drawn \(rendered on the server from the URL, not the user's session: it may differ from what they see\)/);
    const none = formatReview({ id: 'c2', title: 'Site' }, { ...r, mode: 'none', image: null, imageError: 'the screenshot failed: no browser' });
    assert.match(none.text, /^No screenshot \(the screenshot failed: no browser\)\.$/m);
  });

  test('what the panel sends is cleaned: no junk, notes and element text capped, pins capped at 40', () => {
    const c = cleanPins([{ x: 'a', y: null, note: 7, el: { tag: 'DIV', id: 5, attrs: { 'bad key!': 'x', href: 'https://a.example' } } }, ...Array(50).fill(pin())], vp);
    assert.equal(c.length, 40);
    assert.deepEqual({ x: c[0].x, y: c[0].y, note: c[0].note, n: c[0].n }, { x: 0, y: 0, note: '', n: 1 });
    assert.equal(c[0].el!.tag, 'div');
    assert.deepEqual(c[0].el!.attrs, { href: 'https://a.example' });
    assert.equal(elLabel(c[0].el), '<div> (href="https://a.example")');
    assert.deepEqual(cleanViewport({ w: 99999, h: -5, dpr: 9 }), { w: 8000, h: 1, dpr: 2, dark: false, sx: 0, sy: 0 });
  });
});

// ---- the endpoint ----

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const HOME = tmpDir('upa-review-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'review-test-token';
const PASSWORD = `pw-${Math.random().toString(36).slice(2)}`; // no default password: a random one per run
let server: ChildProcess;
let COOKIE = '';

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: PASSWORD, UPA_TMUX_SOCKET: `upa-rtest-${PORT}`, UPA_TOOLS: 'none' }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const r = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
  COOKIE = (r.headers.get('set-cookie') ?? '').split(';')[0];
});

after(() => {
  server?.kill();
  spawnSync('tmux', ['-L', `upa-rtest-${PORT}`, 'kill-server']);
});

const ui = async (p: string, body?: unknown) => {
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie: COOKIE, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const agent = async (verb: string, args: unknown) =>
  (await (await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) })).json()) as any;
const inbox = async () => {
  for (let i = 0; i < 30; i++) {
    const s = JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8'));
    if (s.inbox?.length) return s.inbox as any[];
    await new Promise((r) => setTimeout(r, 100));
  }
  return [];
};

test('POST /api/canvas/<id>/review: a screenshot of the page as sent, kept on the version, one chat message and one inbox item', { timeout: 60_000 }, async (t) => {
  const { item_id: id } = await agent('canvas_show', { title: 'Plan', html: '<h1 id="t" style="margin:0;height:200px;background:#0a0">Original</h1><p>body</p>' });
  assert.equal((await ui(`/api/canvas/${id}/review`, { pins: [] })).status, 400, 'a review needs a pin');
  // The page as the user sees it (changed by script after load): that is what gets rendered, signed in, with the pin.
  const snapshot = { html: '<!doctype html><html><body style="margin:0"><h1 id="t" style="margin:0;height:200px;background:#00f;color:#fff">Changed by script</h1></body></html>', path: `/canvas/${id}/v1/index.html` };
  const r = await ui(`/api/canvas/${id}/review`, { version: 1, viewport: { w: 400, h: 300, dpr: 1 }, snapshot, elements: true, pins: [{ n: 1, note: 'bigger', x: 300, y: 250, el: { tag: 'h1', id: 't', path: '#t', text: 'Changed by script' } }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const items = await inbox();
  assert.equal(items.length, 1);
  assert.equal(items[0].from, `canvas ${id} "Plan" v1 review`);
  assert.match(items[0].text, /1\. Point at 75\.0%, 83\.3% \(300, 250 px\) on <h1#t> "Changed by script" · css: #t/);
  const state = await ui(`/api/canvas/${id}`);
  assert.equal(state.body.versions[0].review.pins[0].note, 'bigger');
  assert.equal(state.body.versions[0].review.pins[0].el, '#t');
  const chat = (await ui('/api/state')).body.chat.at(-1);
  assert.equal(chat.meta.kind, 'canvas');
  assert.equal(chat.text, 'Review · 1 pin\n1. bigger  · <h1#t> "Changed by script"');
  if (!CHROME) return t.skip('no Chromium: the screenshot part is not checked');
  assert.ok(r.body.image && fs.existsSync(r.body.image), r.body.imageError ?? 'image');
  assert.deepEqual(chat.meta.attachments, [{ path: r.body.image, name: path.basename(r.body.image) }]);
  const png = fs.readFileSync(r.body.image);
  assert.equal(png.readUInt32BE(16), 400);
  assert.equal(png.readUInt32BE(20), 300);
  // A snapshot path outside the item is not used to load anything else.
  const r2 = await ui(`/api/canvas/${id}/review`, { viewport: { w: 300, h: 200 }, snapshot: { html: snapshot.html, path: '/api/state' }, pins: [{ x: 10, y: 10 }] });
  assert.equal(r2.status, 200);
  assert.ok(r2.body.image);
});
