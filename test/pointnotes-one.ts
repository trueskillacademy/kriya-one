import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// A Kriya One for the tests of comments in an app window (pointnotes-*-browser): a Calendar tool, an app made with Add New
// App, and a file for each office app.

const FIX = path.join(import.meta.dirname, 'fixtures', 'pointnotes');
const load = (f: string) => import(path.join(import.meta.dirname, '..', 'web', 'universe', 'apps', f));
const SHOTS = process.env.POINT_SHOTS;

export async function pointKriya() {
  Object.assign(process.env, { KRIYA_VOICE_MOCK: '1', KRIYA_VOICE_AUTOSETUP: '0' }); // speech to text without a model
  const k = await kriyaOne({ prepare: (home) => {
    for (const t of ['calendar', 'guests']) fs.cpSync(path.join(FIX, t), path.join(home, 'tools', t), { recursive: true });
    fs.cpSync(path.join(FIX, '..', 'calculator'), path.join(home, 'tools', 'calculator'), { recursive: true });
    const state = path.join(home, 'state', 'state.json');
    const st = JSON.parse(fs.readFileSync(state, 'utf8'));
    st.sessions.master = { sessionId: '00000000-0000-4000-8000-000000000001', token: 'replaced-at-start', configHash: null, turn: null };
    fs.writeFileSync(state, JSON.stringify(st));
    fs.writeFileSync(path.join(home, '.one', 'osnewapps.json'), JSON.stringify([{ id: 'na1', kind: 'tool', tool: true, slug: 'guests', name: 'Guest list', want: 'A guest list', glyph: 'users', colour: 'blue', state: 'ready', why: null, workerId: null, itemId: null, accepted: true, more: null, without: false, open: null, createdAt: '2026-12-01T10:00:00.000Z' }]));
  } });
  const files = path.join(k.home, 'universe', 'files');
  fs.mkdirSync(files, { recursive: true });
  fs.writeFileSync(path.join(files, 'sales.csv'), `Shop,Units,Price\n${Array.from({ length: 60 }, (_, i) => `Shop ${i + 1},${i * 3},${i + 10}`).join('\n')}`);
  fs.writeFileSync(path.join(files, 'review.docx'), (await load('document/blank.js')).blankDocx());
  fs.writeFileSync(path.join(files, 'talk.pptx'), (await load('presentation/blank.js')).blankPptx());
  const inbox = (): any[] => JSON.parse(fs.readFileSync(path.join(k.home, 'state', 'state.json'), 'utf8')).inbox ?? [];
  const reviews = () => inbox().filter((m) => /Point & say review/.test(m.text)).map((m) => m.text as string);
  const until = async (f: () => unknown, what: string, ms = 10_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 60))) if (await Promise.resolve(f()).catch(() => false)) return;
    assert.fail(`never: ${what}`);
  };
  return {
    ...k, files, reviews, until,
    chat: () => (fs.existsSync(path.join(k.home, 'state', 'chat.jsonl')) ? fs.readFileSync(path.join(k.home, 'state', 'chat.jsonl'), 'utf8').trim().split('\n') : []).map((l) => JSON.parse(l)),
    async desk() {
      const p = await k.page('/universe');
      await p.locator('.d-ico[data-id="tool:calendar"]').waitFor();
      return p;
    },
    async tool(p: Page, slug: string, ready: string) {
      await p.locator('.d-ico', { hasText: slug === 'guests' ? 'Guest list' : slug === 'calculator' ? 'Calculator' : 'Calendar' }).dblclick();
      const w = p.locator(`#win-tool-${slug}`);
      const f = w.locator('iframe').contentFrame();
      await f.locator(ready).first().waitFor();
      return { w, f };
    },
    async file(p: Page, name: string, app: string, ready: string) {
      await p.locator('#dock [data-id="files"]').click();
      await p.locator('#win-files .f-it', { hasText: name }).click();
      await p.locator('#win-files .f-prev .btn.go').click();
      const w = p.locator(`#win-${app}`);
      const f = w.locator('iframe').contentFrame();
      await f.locator(ready).first().waitFor();
      return { w, f };
    },
    /** Review mode on, its page asked. */
    async start(w: Locator) {
      await w.locator('[data-win="point"]').click();
      await w.page().getByRole('menuitem', { name: /^Send notes/ }).click();
      await w.locator('.pn-bar').waitFor();
      await w.page().waitForTimeout(300);
    },
    /** A pin at this spot of `at` (px from its corner), with its comment. */
    async pin(p: Page, at: Locator, note: string, { x = 12, y = 10 } = {}) {
      const b = (await at.boundingBox())!;
      const n = await p.locator('.win.front .pn-chip').count();
      await p.mouse.click(b.x + x, b.y + y);
      await p.locator('.pn-text:visible').waitFor();
      await p.keyboard.type(note);
      await until(async () => (await p.locator('.win.front .pn-chip').count()) === n + 1, 'one more pin');
      await p.waitForTimeout(150);
      await p.keyboard.press('Enter');
      await p.locator('.pn-note:visible').waitFor({ state: 'detached' });
    },
    async send(w: Locator) {
      const had = reviews().length;
      await w.locator('.pn-send').click();
      await w.locator('.pn-bar').waitFor({ state: 'detached', timeout: 30_000 });
      await until(() => reviews().length === had + 1, 'the message to Kriya');
      return reviews().at(-1)!;
    },
    /** The pictures a message names. */
    pictures: (text: string) => [...text.matchAll(/\/\S+?\/uploads\/[\w.-]+\.png/g)].map((m) => m[0]),
    shot: async (p: Page, name: string) => void (SHOTS && (fs.mkdirSync(SHOTS, { recursive: true }), await p.screenshot({ path: path.join(SHOTS, `${name}.png`) }))),
    keepPicture: (file: string, name: string) => void (SHOTS && fs.copyFileSync(file, path.join(SHOTS, `${name}.png`))),
  };
}
/** Width and height of a PNG. */
export const pngSize = (f: string) => { const b = fs.readFileSync(f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
