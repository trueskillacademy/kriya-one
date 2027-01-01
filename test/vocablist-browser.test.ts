import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { agentServer, launchChromium, needsChromium, openPanel, type AgentServer } from './fixtures.ts';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// R11 in a real Chromium: (a) a list approval (vocab_suggest's words) is ONE card with a tick box per word; unticking
// two makes the button "Approve 37 of 39" and the decision carries them (unticked), and the decided card strikes
// them out; (b) Settings → Vocabulary → Import a list: a pasted Markdown table previewed ("3 words: 2 new…"), a bad
// line named, then imported into the list. Light and dark (SCREENSHOT_DIR: the screenshots).

const skip = needsChromium;
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const shot = async (p: Page, name: string, sel?: string) => {
  if (!SHOTS) return;
  if (sel) await p.locator(sel).first().screenshot({ path: path.join(SHOTS, name) });
  else await p.screenshot({ path: path.join(SHOTS, name) });
};
let browser: Browser;

const words = ['Kriya', 'Acme Bakes', 'Granite', 'Manish', 'Dropbox', 'TSV', 'Bright Path', 'Spark', 'Whisper', 'Parakeet', 'Ollama', 'Qwen', 'Gortex', 'Tailscale', 'Krishanth', 'Asha', 'Zonos', 'Kokoro', 'Canary', 'Riva', 'Moshi', 'Sesame', 'Orpheus', 'Piper', 'Silero', 'Vosk', 'Coqui', 'Bark', 'Fish Speech', 'Chatterbox', 'Dia', 'Kyutai', 'Mimi', 'Voxtral', 'Phi', 'Gemma', 'Mistral', 'Llama', 'Proof'];
const list = words.map((w, i) => ({ label: w, ...(i % 3 === 0 ? { detail: `sounds like ${w.toLowerCase()}a` } : {}) }));

describe('(a) a list approval: one card, a tick box per word', { skip }, () => {
  const HOME = tmpDir('upa-vocablist-panel-');
  let server: AgentServer;
  let PORT = 0;
  before(async () => {
    PORT = await freePort(2);
    const at = new Date().toISOString();
    const a = { id: 'avocab1', title: `Add ${words.length} words to the vocabulary`, details: `Add these ${words.length} words to your words for speech recognition (untick any you don't want).\nChange or remove them later in Kriya One settings → Vocabulary.`, itemId: null, version: null, status: 'pending', comment: null, createdAt: at, decidedAt: null, chatId: 'm-avocab1', list, warnings: ['⚠ “Proof” touches “approve”, a word approvals are decided with by voice: speech could hear one as the other. Untick it unless you are sure.'] };
    server = await agentServer({ home: HOME, port: PORT, state: { approvals: [a] }, chat: [{ id: 'm-seed', ts: at, role: 'assistant', text: 'Here is your list as one approval.' }, { id: a.chatId, ts: at, role: 'event', text: a.title, meta: { kind: 'approval', approval: a } }] });
    browser ??= await launchChromium();
  });
  after(async () => {
    await server?.stop();
  });

  test('untick two, approve: "Approve 37 of 39", the decision carries them, the decided card strikes them out', { timeout: 90_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
    const p = await openPanel(ctx, `http://127.0.0.1:${PORT}`, { ready: '.card.approval' });
    const card = p.locator('.card.approval.pending');
    assert.equal(await card.locator('.ticklist li input[type=checkbox]').count(), 39);
    assert.equal(await card.locator('button.primary').textContent(), 'Approve all 39');
    assert.match((await card.locator('.warn').textContent())!, /“Proof” touches “approve”/);
    assert.equal(await card.locator('button:has-text("Deny")').count(), 1);
    await shot(p, 'R11-approval-list-light.png', '.card.approval');
    await p.emulateMedia({ colorScheme: 'dark' });
    await p.waitForTimeout(200);
    await shot(p, 'R11-approval-list-dark.png', '.card.approval');
    await p.emulateMedia({ colorScheme: 'light' });
    // "All" off and on again.
    await card.locator('.ticklist legend input').uncheck();
    assert.equal(await card.locator('button.primary').isDisabled(), true, 'nothing ticked: no approve');
    await card.locator('.ticklist legend input').check();
    await card.locator('.ticklist li').nth(1).locator('input').uncheck();
    await card.locator('.ticklist li').nth(38).locator('input').uncheck();
    assert.equal(await card.locator('button.primary').textContent(), 'Approve 37 of 39');
    assert.equal(await card.locator('.ticklist legend input').evaluate((e) => (e as HTMLInputElement).indeterminate), true);
    await card.locator('button.primary').click();
    await p.waitForSelector('.card.approval.approved');
    const s = (await (await fetch(`http://127.0.0.1:${PORT}/api/state`)).json()) as any;
    const msg = s.chat.find((m: any) => m.id === 'm-avocab1');
    assert.deepEqual([msg.meta.approval.status, msg.meta.approval.unticked], ['approved', [1, 38]]);
    const done = p.locator('.card.approval.approved');
    assert.match((await done.textContent())!, /approved 37 of 39/);
    await done.locator('details.ticklist summary').click();
    assert.deepEqual(await done.locator('li.left s').allTextContents(), ['Acme Bakes', 'Proof']);
    await shot(p, 'R11-approval-list-decided-light.png', '.card.approval');
    await ctx.close();
  });
});

describe('(b) Settings → Vocabulary → Import a list', { skip }, () => {
  const ROOT = tmpDir('kriya-vocabimport-');
  const HOME = path.join(ROOT, 'agent');
  const PASSWORD = 'vocab import password';
  let PORT = 0;
  let BASE = '';
  let SOCKET = '';
  let server: ChildProcess | null = null;
  let out = '';
  let cookie = '';
  const FAKE = path.join(ROOT, 'fake-claude.mjs');
  const CLAUDE_DIR = path.join(ROOT, 'claude');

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
    assert.ok(r.status < 300, `${p}: ${r.status} ${await r.text()}`);
  }

  before(async () => {
    PORT = await freePort(2);
    BASE = `http://127.0.0.1:${PORT}`;
    SOCKET = `upa-test-vocabimport-${PORT}`;
    fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
    fs.mkdirSync(CLAUDE_DIR, { recursive: true });
    fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');
    const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET };
    for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
    server = spawn('node', [path.join(import.meta.dirname, '..', 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stderr!.on('data', (d) => (out += d));
    await new Promise<void>((resolve, reject) => {
      server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
      server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
    });
    const code = out.match(/setup code: ([\w-]+)/)?.[1];
    assert.ok(code, 'the setup code in the log');
    await post('/api/one/setup/password', { code, password: PASSWORD });
    await post('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' });
    await post('/api/one/setup/finish', {});
    await post('/api/one/vocab', { terms: [{ term: 'Kriya', sounds: ['Kria'] }] });
    browser ??= await launchChromium();
  });
  after(async () => {
    if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
    spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
    fs.rmSync(ROOT, { recursive: true, force: true });
  });

  test('a pasted table: previewed, a bad line named, then imported into the list (light and dark)', { timeout: 90_000 }, async () => {
    const errors: string[] = [];
    for (const scheme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ viewport: { width: 1100, height: 1000 }, colorScheme: scheme });
      const p = await ctx.newPage();
      p.on('pageerror', (e) => errors.push(e.message));
      await p.goto(`${BASE}/login`);
      await p.fill('input[type=password]', PASSWORD);
      await p.press('input[type=password]', 'Enter');
      await p.waitForURL((u) => !u.pathname.startsWith('/login'));
      await p.goto(`${BASE}/setup#settings/voice/vocab`);
      await p.waitForSelector('#vocab .vocab-import summary');
      await p.click('#vocab .vocab-import summary');
      const box = p.locator('#vocab .vocab-import textarea');
      if (scheme === 'light') {
        await box.fill('Granite: grenade\nBad <b>: x');
        await p.waitForSelector('#vocab .vocab-import p.err');
        assert.match((await p.textContent('#vocab .vocab-import p.err'))!, /line 2: a word is 1 to 60 characters/);
        assert.equal(await p.locator('#vocab .vocab-import button.primary').isDisabled(), true);
      }
      const rows = scheme === 'light' ? ['| Kriya | Discria |', '| Acme Bakes | acne bakes |', '| Granite | grenade |'] : ['| Kriya | Discria |', '| Dropbox | drop box |', '| Manish | man ish |'];
      await box.fill(['| Word | Sounds like |', '|---|---|', ...rows].join('\n'));
      await p.waitForFunction(() => /^3 words: 2 new/.test(document.querySelector('#vocab .vocab-import p[aria-live]')?.textContent ?? ''));
      assert.equal(await p.locator('#vocab .vocab-import button.primary').textContent(), 'Import 3 words');
      await shot(p, `R11-settings-import-${scheme}.png`, '#vocab');
      await p.click('#vocab .vocab-import button.primary');
      await p.waitForFunction(() => /Imported: 2 new, /.test(document.querySelector('#vocab .msg')?.textContent ?? ''));
      await shot(p, `R11-settings-imported-${scheme}.png`, '#vocab');
      await ctx.close();
    }
    const v = (await (await fetch(`${BASE}/api/one/vocab`, { headers: { cookie } })).json()) as any;
    assert.deepEqual(v.terms.map((t: any) => t.term), ['Kriya', 'Acme Bakes', 'Granite', 'Dropbox', 'Manish']);
    assert.deepEqual(v.terms[0].sounds, ['Kria', 'Discria']);
    assert.deepEqual(errors, []);
  });
});

after(async () => {
  await browser?.close().catch(() => {});
});
