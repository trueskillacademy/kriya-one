import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// NAT-MEETPACK1 in a real Chromium against a real Kriya One server: the Meeting Coach window (/coach, what the tray's
// "Meeting Coach" opens) with no pairing step. 1) It signs in with the panel's own cookie and token (the coach
// WebSocket says "This computer"), lists the context packs, starts a session, records the (fake) microphone and sends
// it to Kriya's own speech-to-text (POST /api/voice/transcribe → the default ASR server, a fake one here), shows what
// it heard, and stops; nothing was paired. 2) The live view with nudges, a question to the master and its answer, the
// names hidden as tags on the wire and shown as names (the coach's server side mocked: the worker engine is Claude
// Code, which this test does not run). Light and dark (SCREENSHOT_DIR).

const skip = needsChromium;
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const shot = async (p: Page, name: string) => {
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, name), fullPage: true });
};

/** The start screen takes no click on a button that has only just appeared (web/shared/kriya-start.js). */
async function pressStart(p: any) {
  await p.waitForSelector('[data-act=start]');
  await p.waitForTimeout(450);
  await p.click('[data-act=start]');
}

describe('NAT-MEETPACK1 the Meeting Coach window', { skip }, () => {
  const ROOT = tmpDir('kriya-meetpack-ui-');
  const HOME = path.join(ROOT, 'agent');
  const PASSWORD = 'meetpack ui password';
  let BASE = '';
  let SOCKET = '';
  let server: ChildProcess | null = null;
  let out = '';
  let cookie = '';
  let browser: Browser;
  // The default speech-to-text server Kriya uses (Settings → Voice → servers): the coach window never talks to it.
  const asrHits: { bytes: number; type: string }[] = [];
  const speech = http.createServer((req, res) => {
    if (req.url === '/health') return void res.writeHead(200).end('ok');
    if (req.url === '/v1/voices') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"voices":[{"id":"aria"}],"default":"aria"}');
    if (req.url === '/v1/tts') return void res.writeHead(200, { 'content-type': 'audio/wav' }).end(Buffer.alloc(64));
    if (req.url === '/v1/transcribe' && req.method === 'POST') {
      const c: Buffer[] = [];
      req.on('data', (d) => c.push(d));
      return void req.on('end', () => {
        const body = Buffer.concat(c);
        asrHits.push({ bytes: body.length, type: String(req.headers['content-type'] ?? '') });
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"text":"We need it by March, and the budget is tight."}');
      });
    }
    res.writeHead(404).end();
  });

  const navigate = (p: string): Promise<string> =>
    new Promise((resolve, reject) =>
      http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
        let s = '';
        r.setEncoding('utf8');
        r.on('data', (c) => (s += c));
        r.on('end', () => resolve(s));
      }).on('error', reject));
  async function post(p: string, body: unknown) {
    const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
    const r = await fetch(BASE + p, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    const text = await r.text();
    assert.ok(r.status < 300, `${p}: ${r.status} ${text}`);
    return text ? JSON.parse(text) : null;
  }
  async function signIn(p: Page) {
    await p.goto(`${BASE}/login`);
    await p.fill('input[type=password]', PASSWORD);
    await p.press('input[type=password]', 'Enter');
    await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  }

  before(async () => {
    await new Promise<void>((r) => speech.listen(0, '127.0.0.1', () => r()));
    const SPEECH = `http://127.0.0.1:${(speech.address() as { port: number }).port}`;
    const PORT = await freePort(2);
    BASE = `http://127.0.0.1:${PORT}`;
    SOCKET = `upa-test-meetpack-${PORT}`;
    const FAKE = path.join(ROOT, 'fake-claude.mjs');
    const CLAUDE_DIR = path.join(ROOT, 'claude');
    fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
    fs.mkdirSync(CLAUDE_DIR, { recursive: true });
    // Claude "signed in" (a credentials file): the coach's engine is Claude Code (the fake one above, which never answers).
    fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{}');
    const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET };
    for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
    server = spawn('node', [path.join(import.meta.dirname, '..', 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stderr!.on('data', (d) => (out += d));
    await new Promise<void>((resolve, reject) => {
      server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
      server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
    });
    const code = out.match(/setup code: ([\w-]+)/)?.[1];
    await post('/api/one/setup/password', { code, password: PASSWORD });
    await post('/api/one/brand', { name: 'Mangala', org: 'Practice' });
    await post('/api/one/setup/finish', {});
    // Kriya's default speech-to-text: a speech server (Settings → Voice), as a user sets it up once for everything.
    await post('/api/one/voice', { mode: 'servers', asr: { url: SPEECH }, tts: { url: SPEECH, voice: 'aria' } });
    // A context pack (the assistant makes them in the chat; the scripts route here).
    await post('/api/one/coach/packs', { name: 'Acme renewal', techniques: ['SPIN questions', 'Anchor on value'] });
    browser = await launchChromium({ mic: true });
  });
  after(async () => {
    await browser?.close().catch(() => {});
    if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
    spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
    speech.close();
    fs.rmSync(ROOT, { recursive: true, force: true });
  });

  test('no pairing: signs in as "This computer", lists the packs, starts, uses the server’s speech-to-text, stops', { timeout: 120_000 }, async () => {
    const errors: string[] = [];
    const ctx = await browser.newContext({ viewport: { width: 420, height: 820 }, colorScheme: 'light', permissions: ['microphone'] });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    const wsSent: any[] = [];
    const wsGot: any[] = [];
    p.on('websocket', (w) => {
      if (!w.url().includes('/api/coach/ws')) return;
      w.on('framesent', (f) => wsSent.push(JSON.parse(String(f.payload))));
      w.on('framereceived', (f) => wsGot.push(JSON.parse(String(f.payload))));
    });
    await signIn(p);
    await p.goto(`${BASE}/coach`);
    await p.waitForSelector('[data-coach-conn=on]', { timeout: 15_000 });
    // The panel's own WebSocket: no auth message, no token, no code: "This computer" at once.
    assert.equal(wsSent.filter((m) => m.type === 'auth').length, 0);
    const options = await p.$$eval('[data-coach-pack] option', (o) => o.map((x) => x.textContent));
    assert.deepEqual(options, ['No context pack', 'Acme renewal']);
    await p.selectOption('[data-coach-pack]', { label: 'Acme renewal' });
    await shot(p, 'MEETPACK1-coach-setup-light.png');
    await pressStart(p);
    // session.start with the pack, Kriya's default engine (none named): the server starts the coach worker.
    await p.waitForFunction(() => document.querySelector('[data-coach-live]') && !document.querySelector('[data-coach-live]')!.hasAttribute('hidden'));
    for (let i = 0; i < 100 && !wsSent.some((m) => m.type === 'session.start'); i++) await p.waitForTimeout(100);
    const start = wsSent.find((m) => m.type === 'session.start');
    assert.ok(start, JSON.stringify(wsSent));
    assert.match(start.packId, /^p[a-f0-9]{8}$/);
    assert.equal(await p.isVisible('[data-coach-setup]'), false, 'the form goes while a session runs');
    assert.equal(start.model, undefined);
    // The fake microphone (a tone) is recorded in pieces and sent to Kriya's speech-to-text, which asks the default ASR.
    await p.click('[data-coach-live] details summary');
    await p.waitForSelector('[data-coach-heard] li', { timeout: 40_000 });
    assert.match((await p.textContent('[data-coach-heard]'))!, /We need it by March/);
    assert.ok(asrHits.length >= 1 && asrHits[0]!.bytes > 1000, JSON.stringify(asrHits));
    const sessions = path.join(HOME, '.one', 'coach', 'sessions');
    const rec = JSON.parse(fs.readFileSync(path.join(sessions, `${start.sessionId}.json`), 'utf8'));
    assert.equal(rec.deviceName, 'This computer');
    assert.equal(rec.packName, 'Acme renewal');
    await shot(p, 'MEETPACK1-coach-listening-light.png');
    await p.click('[data-act=stop]');
    await p.waitForFunction(() => /Session ended/.test(document.querySelector('[data-coach-live]')?.textContent ?? ''), null, { timeout: 15_000 });
    // Nothing was paired.
    const coachFile = path.join(HOME, '.one', 'coach.json');
    assert.equal(fs.existsSync(coachFile) ? JSON.parse(fs.readFileSync(coachFile, 'utf8')).devices.length : 0, 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the connection drops in a meeting: what was heard meanwhile reaches the real server, and Stop ends it', { timeout: 120_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 420, height: 820 }, permissions: ['microphone'] });
    const p = await ctx.newPage();
    const sent: any[] = [];
    let up = true;
    let cut = () => {};
    await p.routeWebSocket(/\/api\/coach\/ws/, (ws) => {
      if (!up) return void ws.close();
      const real = ws.connectToServer();
      ws.onMessage((m) => (sent.push(JSON.parse(String(m))), real.send(m)));
      cut = () => (real.close(), ws.close());
    });
    let said = 'Before the drop.';
    await p.route('**/api/voice/transcribe', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: said }) }));
    await signIn(p);
    await p.goto(`${BASE}/coach`);
    await p.waitForSelector('[data-coach-conn=on]');
    await pressStart(p);
    for (let i = 0; i < 100 && !sent.some((m) => m.type === 'session.start'); i++) await p.waitForTimeout(100);
    const file = path.join(HOME, '.one', 'coach', 'sessions', `${sent.find((m) => m.type === 'session.start').sessionId}.json`);
    for (let i = 0; i < 100 && !fs.existsSync(file); i++) await p.waitForTimeout(100);
    up = false;
    said = 'While it was gone.';
    cut();
    await p.waitForSelector('[data-coach-conn=off]', { state: 'attached' });
    await p.click('[data-coach-live] details summary');
    await p.waitForSelector('[data-coach-heard] li:has-text("While it was gone.")', { timeout: 40_000 });
    await p.click('[data-act=stop]'); // sends what is left, then the stop: both into nothing
    up = true;
    await p.waitForFunction(() => /Session ended/.test(document.querySelector('[data-coach-live]')?.textContent ?? ''), null, { timeout: 30_000 });
    assert.match(JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')).pushes), /While it was gone\./);
    await ctx.close();
  });

  test('nudges, a question to the master and its answer; names hidden on the wire (light and dark)', { timeout: 90_000 }, async () => {
    for (const scheme of ['light', 'dark'] as const) {
      const errors: string[] = [];
      const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, colorScheme: scheme, permissions: ['microphone'] });
      const p = await ctx.newPage();
      p.on('pageerror', (e) => errors.push(e.message));
      await signIn(p);
      const sent: any[] = [];
      // The coach's server side, scripted (the real one needs Claude Code for its worker).
      await p.routeWebSocket(/\/api\/coach\/ws/, (ws) => {
        ws.send(JSON.stringify({ type: 'auth.ok', deviceId: 'mlocal', local: true }));
        ws.onMessage((raw) => {
          const m = JSON.parse(String(raw));
          sent.push(m);
          const sid = m.sessionId;
          if (m.type === 'session.start') {
            ws.send(JSON.stringify({ type: 'session.ready', sessionId: sid, workerId: 'w1' }));
            ws.send(JSON.stringify({ type: 'status', sessionId: sid, state: 'idle' }));
            ws.send(JSON.stringify({ type: 'nudges', sessionId: sid, seq: 0, items: [{ kind: 'caution', text: 'Don’t commit to a March date before checking with [Person A].', priority: 2 }] }));
            ws.send(JSON.stringify({ type: 'master.asked', sessionId: sid, question: 'What discount may I offer [Person B]?' }));
            ws.send(JSON.stringify({ type: 'master.answer', sessionId: sid, text: 'Up to 10% for a two-year term.' }));
            ws.send(JSON.stringify({ type: 'nudges', sessionId: sid, seq: 0, master: true, items: [{ kind: 'technique', text: 'Offer 10% if [Person B] signs for two years.', technique: 'Anchor on value', why: 'Kriya says sales allows it', priority: 1 }, { kind: 'ask', text: 'What would make March work for your team?', technique: 'SPIN questions', priority: 2 }] }));
          }
          if (m.type === 'transcript.push' || m.type === 'nudge.request') ws.send(JSON.stringify({ type: 'nudges', sessionId: sid, seq: m.seq, now: true, items: [{ kind: 'reflect', text: 'Reflect back the budget worry before you answer.', priority: 1 }] }));
          if (m.type === 'session.stop') {
            ws.send(JSON.stringify({ type: 'note.draft', sessionId: sid, text: 'Client call with [Person B] of Acme: renewal, March deadline, budget tight. Next: send the two-year offer.' }));
            ws.send(JSON.stringify({ type: 'status', sessionId: sid, state: 'stopped' }));
          }
        });
      });
      await p.route('**/api/voice/transcribe', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: 'Ravi from Acme says the budget is tight.' }) }));
      await p.goto(`${BASE}/coach`);
      await p.waitForSelector('[data-coach-conn=on]');
      await p.click('summary:has-text("Privacy and voice")');
      await p.fill('input[placeholder^="e.g. Asha"]', 'Ravi, Acme');
      await p.fill('input[placeholder^="e.g. Acme renewal"]', 'Acme renewal call');
      await pressStart(p);
      await p.waitForSelector('[data-coach-nudge][data-kind=technique]', { timeout: 10_000 }).catch(async (e) => {
        throw new Error(`${e.message}\nsent: ${JSON.stringify(sent)}\npage: ${await p.textContent('#coach')}`);
      });
      // The tags come back as the names on this screen only.
      assert.match((await p.textContent('[data-coach-live]'))!, /Offer 10% if Acme signs for two years/);
      assert.match((await p.textContent('[data-coach-asked]'))!, /Asked Kriya: What discount may I offer Acme\?/);
      assert.match((await p.textContent('[data-coach-answer]'))!, /Kriya answered: Up to 10%/);
      // The question comes first, then its answer (0.5.7: the answer used to be shown above it).
      const order = await p.$$eval('[data-coach-asked], [data-coach-answer]', (els) => els.map((e) => (e.hasAttribute('data-coach-asked') ? 'asked' : 'answer')));
      assert.deepEqual(order, ['asked', 'answer']);
      // Something heard, then Suggest now: the push carries the tags, never the names.
      await p.click('[data-coach-live] details summary');
      await p.waitForSelector('[data-coach-heard] li', { timeout: 30_000 }).catch(async (e) => {
        throw new Error(`${e.message}\npage: ${await p.textContent('#coach')}`);
      });
      await p.click('[data-act=now]');
      await p.waitForSelector('[data-coach-nudge][data-kind=reflect]');
      const push = sent.find((m) => m.type === 'transcript.push');
      assert.ok(push, JSON.stringify(sent.map((m) => m.type)));
      assert.equal(push.now, true);
      assert.equal(push.lines[0].text, '[Person A] from [Person B] says the budget is tight.');
      assert.equal(push.lines[0].speaker, 'them', 'the microphone only: it hears the room');
      await shot(p, `MEETPACK1-coach-nudges-${scheme}.png`);
      await p.click('[data-act=stop]');
      await p.waitForSelector('[data-coach-note]');
      assert.match((await p.textContent('[data-coach-note]'))!, /Client call with Acme of Acme|Client call with Acme/);
      await shot(p, `MEETPACK1-coach-note-${scheme}.png`);
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });

  test('Settings → Meeting Coach: Open the Meeting Coach first; pairing is under “Older Mac app” (light and dark)', { timeout: 60_000 }, async () => {
    for (const scheme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, colorScheme: scheme });
      const p = await ctx.newPage();
      await signIn(p);
      await p.goto(`${BASE}/setup#settings/coach/coach`);
      await p.waitForSelector('#coach [data-act=open-coach]');
      assert.equal(await p.isVisible('#coach [data-act=pair]'), false, 'pairing folded away');
      const popup = p.waitForEvent('popup');
      await p.click('#coach [data-act=open-coach]');
      const w = await popup;
      await w.waitForSelector('[data-coach-conn=on]');
      assert.equal(new URL(w.url()).pathname, '/coach');
      await w.close();
      if (SHOTS) await p.locator('#coach').screenshot({ path: path.join(SHOTS, `MEETPACK1-settings-coach-${scheme}.png`) });
      await ctx.close();
    }
  });
});
