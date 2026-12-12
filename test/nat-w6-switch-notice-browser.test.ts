import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// NAT-SW1 / SW3 in the chat: the engine switch's two lines, as the server writes them (master.ts engineSwitchLine
// and the "after this reply" note), shown in the existing event style (a muted centred line between rules), light
// and dark, desktop and phone width. Screenshots to KRIYA_SHOTS when set. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-nat-w6-notice-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.KRIYA_SHOTS ?? '';

// The texts from the server's own functions (this import needs a home of its own).
process.env.UPA_HOME = path.join(HOME, 'import-home');
const { engineSwitchLine } = await import('../server/master.ts');
const NOTICE = engineSwitchLine('agy', 'Gemini 4 Neon', 'medium', 6);
const PENDING = 'Switching to Antigravity after this reply: Claude Code finishes the turn it is on first.';

let server: ChildProcess;
let browser: Browser;

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  const t0 = Date.now() - 120_000;
  const msg = (i: number, role: string, text: string, meta?: Record<string, unknown>) => ({ id: crypto.randomUUID(), ts: new Date(t0 + i * 10_000).toISOString(), role, text, ...(meta ? { meta } : {}) });
  const chat = [
    msg(0, 'user', 'Count from 1 to 30, one number every 2 seconds.'),
    msg(1, 'event', PENDING, { kind: 'engine-switch', pending: true, from: 'claude', to: 'agy' }),
    msg(2, 'assistant', '1, 2, 3 … 30. DONE.'),
    msg(3, 'event', NOTICE, { kind: 'engine-switch', from: 'claude', to: 'agy', model: 'Gemini 4 Neon', effort: 'medium', carried: 6 }),
    msg(4, 'user', 'Reply SIX and name your engine'),
    msg(5, 'assistant', "SIX. I'm running on Antigravity (using Gemini 4 Neon, Medium)."),
  ];
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), chat.map((m) => JSON.stringify(m) + '\n').join(''));
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ masterHarness: 'agy', sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: 'notice-token', configHash: null, turn: null, threadId: null } } }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-w6notice-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none', UPA_MASTER_HARNESS: 'agy', UPA_MASTER_HARNESS_MODEL: 'Gemini 4 Neon' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-w6notice-${PORT}`, 'kill-server']);
});

describe('chat: the engine switch notice', { skip, concurrency: false }, () => {
  test('the server’s words', () => {
    assert.equal(NOTICE, 'Now on Antigravity (Gemini 4 Neon · medium) · new conversation, your last 6 messages carried over. Your memory files are kept.');
  });
  for (const scheme of ['light', 'dark'] as const) {
    for (const [size, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]] as const) {
      test(`${scheme} · ${size}: both lines as chat events, readable, nothing cut off`, { timeout: 60_000 }, async () => {
        const ctx = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor: 2 });
        const page = await ctx.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(BASE);
        const notice = page.locator('.msg.event', { hasText: 'Now on Antigravity' });
        await notice.waitFor();
        const pending = page.locator('.msg.event', { hasText: 'Switching to Antigravity after this reply' });
        await pending.waitFor();
        assert.equal((await notice.innerText()).trim(), NOTICE);
        assert.equal((await pending.innerText()).trim(), PENDING);
        for (const el of [notice, pending]) {
          const s = await el.evaluate((n) => {
            const cs = getComputedStyle(n);
            const probe = document.createElement('span');
            probe.style.color = getComputedStyle(document.documentElement).getPropertyValue('--ts-text-muted').trim();
            document.body.append(probe);
            const muted = getComputedStyle(probe).color;
            probe.remove();
            const r = n.getBoundingClientRect();
            return { color: cs.color, muted, error: n.classList.contains('error'), overflow: n.scrollWidth > n.clientWidth + 1, right: r.right, vw: innerWidth };
          });
          assert.equal(s.error, false, 'a notice, not an error');
          assert.equal(s.color, s.muted, 'the event style: muted text');
          assert.equal(s.overflow, false, 'wraps, no overflow');
          assert.ok(s.right <= s.vw, 'inside the screen');
        }
        // The order the user lived it: the note, the reply it waited for, then the switch.
        const order = await page.locator('#chat .msg, .chat .msg, .msg').evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.trim().slice(0, 24)));
        const iP = order.findIndex((t) => t.startsWith('Switching to Antigravity'));
        const iN = order.findIndex((t) => t.startsWith('Now on Antigravity'));
        assert.ok(iP >= 0 && iN > iP, JSON.stringify(order));
        assert.deepEqual(errors, []);
        if (SHOTS) {
          await notice.scrollIntoViewIfNeeded();
          await page.screenshot({ path: path.join(SHOTS, `nat-w6-switch-notice-${size}-${scheme}.png`) });
        }
        await ctx.close();
      });
    }
  }
});
