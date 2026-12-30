import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// For the tests of the OS view's shell (osstrip-, oscanvasfront- and oshometap-browser): a whole throwaway Kriya with workers at
// work, here and on another machine; a computer's page and a phone's, with a finger. UNIVERSE_SHOTS=<folder>: pictures.

const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
const job = (id: string, name: string, o: object = {}) => ({ id, name, task: `Do ${name}`, approach: '', verification: '', folder: '/tmp', harness: 'claude', model: 'opus', effort: 'high', tools: [], extraDirs: [], status: 'working', progress: [{ ts: ago(20), text: `${name}: a step` }], result: null, pending: [], briefSent: true, nudges: 0, costUsd: 0, createdAt: ago(300), finishedAt: null, ...o });
const host = (id: string, name: string, o: object = {}) => ({ ...job(id, name), machine: 'build-box', machineLabel: 'Build Box', awaitingAnswer: false, question: null, contextPct: 10, attach: '', allow: [], ...o });
const page = (t: string) => `<!doctype html><title>${t}</title><h1>${t}</h1><input id="typed">`;

/** workers: false: a Kriya with none at all. asks: Kriya's own session is there, to ask for an approval (k.master). */
export async function shell({ workers = true, asks = false } = {}) {
  let hosts: any[] = [];
  const hostApi = http.createServer(async (q, r) => {
    for await (const _ of q);
    const m = q.url!.match(/^\/host-workers\/([\w-]+)/);
    const w = m && hosts.find((x) => x.id === m[1]);
    const b = q.url === '/host-workers' ? { host_workers: hosts } : w ? { ...w, screen: 'its screen\n' } : null;
    r.writeHead(b ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(b ?? { error: 'none' }));
  });
  await new Promise<void>((r) => hostApi.listen(0, '127.0.0.1', r));
  process.env.UPA_TEST_HOST_API = `http://127.0.0.1:${(hostApi.address() as AddressInfo).port}`;
  if (workers) hosts = [host('hw-asks', 'package-check', { awaitingAnswer: true, question: 'May I run the check?' }), host('hw-far', 'gpu-test', { harness: 'codex', status: 'stalled' })];
  const k = await kriyaOne({ testApps: false, prepare: (home: string) => {
    const f = path.join(home, 'state', 'state.json');
    const s = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (asks) s.sessions.master = { ...s.sessions['w-wtax1'] };
    if (!workers) s.workers = [];
    else s.workers.push(job('w-one', 'site-draft'), job('w-two', 'invoice-list', { harness: 'local', harnessLabel: 'Local · Qwen' }), job('w-three', 'translate', { harness: 'agy' }), job('w-four', 'daily-news', { status: 'done', finishedAt: ago(100), result: { status: 'done', summary: 'Four new items' } }), job('w-five', 'sign-test', { status: 'failed', finishedAt: ago(90), result: { status: 'failed', summary: 'No key' } }));
    fs.writeFileSync(f, JSON.stringify(s));
  } });
  delete process.env.UPA_TEST_HOST_API;
  const touch: BrowserContext = await k.ctx.browser()!.newContext({ storageState: await k.ctx.storageState(), viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, reducedMotion: 'reduce', permissions: ['microphone'] });
  touch.setDefaultTimeout(8000);
  const bad: string[] = [];
  const until = async (f: () => Promise<unknown>, what: string, ms = 9000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 60))) if (await f().catch(() => false)) return;
    assert.fail(`never: ${what}`);
  };
  const shot = async (p: Page, name: string) => {
    if (!process.env.UNIVERSE_SHOTS) return;
    for (const mode of ['light', 'dark']) {
      await p.evaluate((m) => (document.documentElement.dataset.theme = m), mode);
      await p.waitForTimeout(250);
      await p.screenshot({ path: `${process.env.UNIVERSE_SHOTS}/${name}-${mode}.png` });
    }
    await p.evaluate(() => (document.documentElement.dataset.theme = 'light'));
  };
  const watch = (p: Page) => {
    p.on('pageerror', (e) => bad.push(e.message));
    p.on('console', (m) => m.type() === 'error' && bad.push(m.text()));
  };
  const desk = async () => {
    const p = await k.ctx.newPage();
    watch(p);
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('#kriya textarea');
    return p;
  };
  const phone = async () => {
    const p = await touch.newPage();
    watch(p);
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('#conv textarea', { state: 'attached' });
    await p.waitForSelector('.wg');
    return p;
  };
  const front = (p: Page) => p.evaluate(() => document.querySelector('.win.front:not(.off)')?.id.replace('win-', '') ?? null);
  const show = async (title: string, more = {}) => {
    const r = await k.agent('canvas_show', { title, html: page(title), ...more });
    assert.ok(r.item_id, JSON.stringify(r));
    return r.item_id as string;
  };
  const onBoard = async (p: Page, title: string) => (await front(p)) === 'whiteboard' && (await p.locator('#item-tabs > button.active .t').textContent()) === title;
  const narrow = async (p: Page) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing wider than the screen');

  return {
    k, touch, bad, until, shot, desk, phone, front, show, onBoard, narrow,
    /** The workers of the other machine say something new. */
    hosts: (f: (all: any[]) => any[]) => void (hosts = f(hosts)),
    async close() {
      await k.close();
      hostApi.close();
    },
  };
}
