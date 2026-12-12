import assert from 'node:assert/strict';
import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { turnRecorder } from '../server/enginesteps.ts';
import { agentPorts, freePort, killTracked, spawnTracked, tmpDir } from './harness.ts';

// NAT-AGY4 · The Agent console of an assistant on Antigravity, in headless Chromium against the real server
// (UPA_MASTER_HARNESS=agy; no turn runs): the master's steps.jsonl holds the REAL captured turns (Codex "THREE", then
// Antigravity's tool call, test/fixtures/real), as Kriya's own recorder keeps them. Every kind of line is styled,
// both turns stay (scrollback), new lines appear as the file grows, compact hides the detail and is kept, and Claude
// Code's console (its real pane, same prompt) is mirrored as it is. Light and dark; screenshots to $SCREENSHOT_DIR.

const REPO = path.resolve(import.meta.dirname, '..');
const FX = path.join(import.meta.dirname, 'fixtures', 'real');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-agy4-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const SOCKET = `upa-agy4-${PORT}`;
const PROMPT = 'List the files in your working folder, then reply DONE';
const STEPS = path.join(HOME, 'state', 'sessions', 'master', 'steps.jsonl');
const lines = (f: string) => fs.readFileSync(path.join(FX, f), 'utf8').split('\n').filter((l) => l.trim());

let server: ChildProcess;
let browser: Browser;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.dirname(STEPS), { recursive: true });
  const at = Date.now() - 10 * 60_000;
  const codex = turnRecorder(STEPS, at, 'Reply THREE and name your engine');
  codex.line(JSON.stringify({ kriya: { engine: 'codex', model: '', effort: 'medium' } }), at);
  lines('codex-THREE.turn.jsonl').forEach((l, i) => codex.line(l, at + 1000 + i * 1800));
  codex.end(1, at + 25_600);
  const at2 = at + 5 * 60_000;
  const agy = turnRecorder(STEPS, at2, PROMPT);
  agy.line(JSON.stringify({ kriya: { engine: 'agy', model: '', effort: 'medium' } }), at2);
  lines('agy-toolcall.turn.jsonl').forEach((l, i) => agy.line(l, at2 + 500 + i * 420));
  agy.end(0, at2 + 16_800);
  server = spawnTracked('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: SOCKET, UPA_TOOLS: 'none', UPA_MASTER_HARNESS: 'agy', UPA_AGY_BIN: '/nonexistent/agy', UPA_AGY_HOME: path.join(HOME, 'agent-home') },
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
  await killTracked(server);
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

async function openConsole(dark: boolean, init?: (p: Page) => Promise<void>) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: dark ? 'dark' : 'light' });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await init?.(page);
  await page.goto(BASE);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
  await page.evaluate(async () => (await import('/ui/app/canvas.js' as any)).setView('console'));
  await page.locator('.term-wrap pre.term').waitFor();
  return Object.assign(page, { errors });
}
const shot = async (p: Page, name: string) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.screenshot({ path: path.join(SHOTS, name) });
};
const lum = (rgb: string) => {
  const [r, g, b] = (rgb.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number).map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

describe('the verbose Agent console of an assistant on Antigravity', { skip }, () => {
  for (const dark of [false, true]) {
    const mode = dark ? 'dark' : 'light';
    test(`${mode}: every kind of line styled and readable, both turns kept, the switch marked`, { timeout: 60_000 }, async () => {
      const page = await openConsole(dark);
      const term = page.locator('.term-wrap pre.term.term-rich');
      await until('the styled console', async () => (await term.locator('.acl-tool').count()) > 0);
      assert.match(await page.locator('[data-console-lead]').innerText(), /Antigravity/);
      const text = (await term.textContent()) ?? '';
      assert.match(text, /❯ Reply THREE and name your engine[\s\S]*⇄ Engine switch: Codex → Antigravity[\s\S]*❯ List the files in your working folder, then reply DONE/);
      const kinds: Record<string, RegExp> = {
        'acl-turn': /^╭─ [\d:]+ · Codex/,
        'acl-prompt': new RegExp(`^❯ ${PROMPT}$`),
        'acl-meta': /^◇ Antigravity conversation bd5b631b/,
        'acl-think': /^✻ Thought for 4\.3s · 52 thinking tokens/,
        'acl-usage': /^ {2}∑ call 1 · Antigravity default model · in 2,314 \+ cached 15,228 · out 94 · thinking 52 · context 1\.8% · 4\.3s/,
        'acl-tool': /^⏺ run_command · \$ ls -la/,
        'acl-result': /^ {2}⎿ exit 0 · 0\.8s · 8 lines/,
        'acl-out': /^ {2}│ total 48/,
        'acl-text': /^● Files and folders in/,
        'acl-retry': /^↻ Reconnecting 2\/5: workspace routing discovery failed/,
        'acl-warn': /^⚠ Falling back from WebSockets/,
        'acl-err': /^✗ Turn failed: workspace routing discovery failed/,
        'acl-mark': /^⇄ Engine switch: Codex → Antigravity/,
      };
      const bg = await term.evaluate((el) => getComputedStyle(el).backgroundColor);
      for (const [cls, re] of Object.entries(kinds)) {
        const all = (await term.locator(`.${cls}`).allInnerTexts()).map((t) => t.replace(/\n$/, ''));
        assert.ok(all.some((t) => re.test(t)), `.${cls} ${re}: ${JSON.stringify(all.slice(0, 3))}`);
        const fg = await term.locator(`.${cls}`).first().evaluate((el) => getComputedStyle(el).color);
        const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
        assert.ok((a! + 0.05) / (b! + 0.05) >= 4.5, `.${cls} ${fg} on ${bg} reads (≥ 4.5:1)`);
      }
      assert.equal(await term.locator('.acl-retry').count(), 9, 'every Codex retry');
      // The text block's continuation lines belong to it.
      assert.ok((await term.locator('.acl-text').allInnerTexts()).some((t) => /^\s+DONE\s*$/.test(t)));
      await page.evaluate(() => {
        const t = document.querySelector('.term-wrap pre.term')!;
        t.scrollTop = t.scrollHeight;
      });
      await shot(page, `agy4-console-agy-verbose-${mode}.png`);
      await page.evaluate(() => (document.querySelector('.term-wrap pre.term')!.scrollTop = 0));
      await shot(page, `agy4-console-agy-verbose-top-${mode}.png`);
      assert.deepEqual(page.errors, []);
      await page.context().close();
    });
  }

  test('compact hides the detail (output, usage, session facts) and is kept; verbose is the default', { timeout: 60_000 }, async () => {
    const page = await openConsole(true);
    const term = page.locator('.term-wrap pre.term');
    const btn = page.locator('[data-console-mode]');
    await until('the styled console', async () => (await term.locator('.acl-usage').count()) > 0);
    assert.equal((await btn.innerText()).trim(), 'Verbose');
    assert.equal(await btn.getAttribute('aria-pressed'), 'true');
    assert.ok(await term.locator('.acl-usage').first().isVisible());
    await btn.click();
    assert.equal((await btn.innerText()).trim(), 'Compact');
    for (const cls of ['acl-usage', 'acl-out', 'acl-meta']) assert.equal(await term.locator(`.${cls}`).first().isVisible(), false, `.${cls} hidden`);
    for (const cls of ['acl-tool', 'acl-result', 'acl-text', 'acl-prompt', 'acl-err', 'acl-turn']) assert.ok(await term.locator(`.${cls}`).first().isVisible(), `.${cls} shown`);
    await page.evaluate(() => {
      const t = document.querySelector('.term-wrap pre.term')!;
      t.scrollTop = t.scrollHeight;
    });
    await shot(page, 'agy4-console-agy-compact-dark.png');
    await page.reload();
    await page.waitForSelector('#messages .msg', { state: 'attached' });
    await page.evaluate(async () => (await import('/ui/app/canvas.js' as any)).setView('console'));
    await until('compact kept', async () => (await page.locator('[data-console-mode]').innerText()).trim() === 'Compact');
    await page.locator('[data-console-mode]').click();
    assert.equal((await page.locator('[data-console-mode]').innerText()).trim(), 'Verbose');
    assert.deepEqual(page.errors, []);
    await page.context().close();
  });

  test('live: lines appear as the turn streams (the steps file grows), the reader at the bottom follows', { timeout: 60_000 }, async () => {
    const page = await openConsole(false);
    const term = page.locator('.term-wrap pre.term');
    await until('the styled console', async () => (await term.locator('.acl-tool').count()) > 0);
    const at = Date.now();
    const rec = turnRecorder(STEPS, at, 'Reply SIX and name your engine');
    rec.line(JSON.stringify({ kriya: { engine: 'agy', model: '', effort: 'medium' } }), at);
    await until('the new prompt', async () => /❯ Reply SIX and name your engine/.test((await term.textContent()) ?? ''), 8000);
    // The real turn's lines, a few at a time: the tool call, then the text as its deltas arrive.
    const src = lines('agy-toolcall.turn.jsonl');
    const tool = src.findIndex((l) => /"state":"DONE","step_type":"tool"/.test(l));
    src.slice(0, tool + 1).forEach((l) => rec.line(l));
    await until('the tool call and its output', async () => /⏺ run_command · \$ ls -la\n {2}⎿ exit 0/.test(((await term.textContent()) ?? '').split('Reply SIX')[1] ?? ''), 8000).catch(async (e) => {
      throw new Error(`${e.message}:\n${(await term.textContent())?.split('Reply SIX')[1]}`);
    });
    src.slice(tool + 1, tool + 6).forEach((l) => rec.line(l));
    await until('the text so far', async () => /● Files and folders in `\/U[\s\S]*$/.test(((await term.textContent()) ?? '').split('Reply SIX')[1] ?? ''), 8000);
    assert.ok(await page.evaluate(() => {
      const t = document.querySelector('.term-wrap pre.term')!;
      return t.scrollHeight - t.scrollTop - t.clientHeight < 40;
    }), 'still at the bottom');
    src.slice(tool + 6).forEach((l) => rec.line(l));
    rec.end(0);
    await until('the turn done', async () => /╰─ Turn done · [\d.]+s · 2 model calls/.test(((await term.textContent()) ?? '').split('Reply SIX')[1] ?? ''), 8000);
    assert.deepEqual(page.errors, []);
    await page.context().close();
  });

  for (const dark of [false, true]) {
    const mode = dark ? 'dark' : 'light';
    test(`${mode}: Claude Code's console for the same prompt (its real pane) is mirrored as it is, no toggle`, { timeout: 60_000 }, async () => {
      const pane = fs.readFileSync(path.join(FX, 'claude-toolcall.pane.txt'), 'utf8');
      const page = await openConsole(dark, async (p) => {
        await p.route('**/api/master/screen', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ screen: pane }) }));
      });
      await page.evaluate(async () => {
        const { S } = await import('/ui/app/state.js' as any);
        // The server runs on Antigravity: its status events keep saying so; this page shows Claude Code's pane.
        let m = { ...S.master, harness: 'claude' };
        Object.defineProperty(S, 'master', { configurable: true, get: () => m, set: (v) => (m = { ...v, harness: 'claude' }) });
        (await import('/ui/app/canvas.js' as any)).setView('console');
      });
      const term = page.locator('.term-wrap pre.term');
      await until('the Claude pane', async () => /Claude Code v2\.1\.346/.test((await term.textContent()) ?? ''));
      assert.equal(await term.locator('.acl').count(), 0, 'plain text');
      assert.equal(await page.locator('[data-console-mode]').isVisible(), false);
      await page.evaluate(() => {
        const t = document.querySelector('.term-wrap pre.term')!;
        t.scrollTop = t.scrollHeight;
      });
      await shot(page, `agy4-console-claude-${mode}.png`);
      assert.deepEqual(page.errors, []);
      await page.context().close();
    });
  }
});
