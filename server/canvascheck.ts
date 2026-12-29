import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { CanvasError, checkCanvasApp, getItem, itemUrl, type CanvasAppStatus } from './canvas.ts';
import { holdState, lookLive, type Live } from './livecheck.ts';
import { getBrowser } from './review.ts';
import { hasChromium } from './runtime.ts';
import { newId, store } from './store.ts';
import { getTool } from './tools.ts';
import * as vscode from './vscode.ts';

// SB1 (0.4.16): the assistant can't see its own canvas (it's behind the Kriya sign-in) and couldn't read a canvas
// app's log, so every try needed the user to look and report back (a user's CRM app, Dec 2026). canvas_check loads an item
// the way the user's panel does (this server's own browser, signed in), and says what is on it: its text, whether it
// is blank, the script errors and failed requests, a screenshot, and for an app (start.sh) whether it runs and its log.

export interface SelfLoad {
  origin: string;
  cookie: { name: string; value: string } | null;
}
let self: (() => SelfLoad) | null = null;
/** How this server loads its own pages (http.ts selfLoad: its address and the sign-in cookie). */
export const setSelfLoad = (f: () => SelfLoad) => void (self = f);
export const selfLoad = () => self?.() ?? null;

// X20: cross-OS Chromium lookup (macOS Chrome/Edge/Brave/Chromium, Windows Chrome/Edge/Brave, Linux, Playwright cache).
const chromium = () => hasChromium();

export interface CheckResult {
  item_id: string;
  title: string;
  version: number;
  url: string;
  ok: boolean;
  /** What to do about it, in plain words (only when not ok). */
  problem?: string;
  app?: CanvasAppStatus;
  log?: string;
  text?: string;
  blank?: boolean;
  errors?: string[];
  failed_requests?: string[];
  screenshot?: string;
  screenshot_dark?: string;
  /** An app: does it show by itself what Kriya changes, and can Kriya set and read what it shows? */
  live?: Live;
  note?: string;
}

/** The same look at a tool's page or an item's, by its address. null: no browser here. */
export async function liveOf(url: string): Promise<Live | null> {
  if (!chromium() || !self) return null;
  return lookLive({ ...self(), url });
}

/** LIVEREV1: what goes wrong when a page of this server is opened: script errors, or nothing on it. null: no browser here. */
export async function wrongWith(url: string): Promise<string[] | null> {
  if (!chromium() || !self) return null;
  const s = self();
  const ctx = await (await getBrowser()).newContext({ viewport: { width: 1100, height: 760 } });
  const out: string[] = [];
  try {
    if (s.cookie) await ctx.addCookies([{ name: s.cookie.name, value: s.cookie.value, url: s.origin }]);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => out.push(String(e.message ?? e).slice(0, 200)));
    const r = await page.goto(new URL(url, s.origin).href, { waitUntil: 'load', timeout: 20_000 });
    if (r && r.status() >= 400) out.push(`The page answers ${r.status()}.`);
    await page.waitForTimeout(500);
    if (!(await page.evaluate(() => !!(document.body?.innerText ?? '').trim() || !!document.querySelector('img,canvas,svg,video,input,button')))) out.push('The page is empty.');
    return out;
  } finally {
    await ctx.close().catch(() => {});
  }
}

const IGNORE = /\/favicon\.ico(\?|$)/;

/** Look at item `id` (default: the focused one) as the user sees it. */
export async function checkItem(a: { item_id?: string; screenshot?: boolean; dark?: boolean }): Promise<CheckResult> {
  const id = a.item_id || store.state.canvas.focus;
  if (!id) throw new CanvasError('nothing on the canvas: give item_id');
  const item = getItem(id);
  const n = item.current;
  const url = itemUrl(item);
  const out: CheckResult = { item_id: item.id, title: item.title, version: n, url, ok: true };
  const v = item.versions.find((x) => x.n === n);
  if (item.kind === 'url') {
    const blocked = v?.frameBlocked;
    return { ...out, ok: !blocked, ...(blocked ? { problem: `the site refuses to be framed (${blocked}): the canvas shows a card; use the web-browser tool to show it` } : { note: 'an outside URL: shown in the frame as it is' }) };
  }
  if (item.kind === 'tool' && item.tool === vscode.SLUG && getTool(item.tool)?.source === 'builtin') return { ...out, ...(await vscode.look(item)) };
  if (v?.backend) {
    out.app = await checkCanvasApp(item.id, n);
    out.log = out.app.log;
    if (!out.app.ok) {
      out.ok = false;
      out.problem = `the app isn't working: ${out.app.error}. The canvas shows this error and the log. Fix the cause in your folder and canvas_show it again with item_id.`;
    }
  }
  if (!chromium() || !self) return { ...out, note: 'no browser here to render the page: only the app was checked' };
  const s = self();
  const b = await getBrowser();
  const shots: Record<string, string> = {};
  const errors: string[] = [];
  const failed: string[] = [];
  let text = '';
  let blank = false;
  for (const scheme of a.dark ? (['light', 'dark'] as const) : (['light'] as const)) {
    const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: scheme });
    try {
      if (s.cookie) await ctx.addCookies([{ name: s.cookie.name, value: s.cookie.value, url: s.origin }]);
      await holdState(ctx, item.state); // a page that says at its start what it shows must not change what the user chose
      const page = await ctx.newPage();
      if (scheme === 'light') {
        page.on('pageerror', (e) => errors.push(String(e.message ?? e).slice(0, 300)));
        page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text().slice(0, 300)));
        page.on('response', (r) => r.status() >= 400 && !IGNORE.test(r.url()) && failed.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname.replace(/^\/_c\/[\w-]{32}/, '')}`));
        page.on('requestfailed', (r) => !IGNORE.test(r.url()) && failed.push(`failed ${r.method()} ${new URL(r.url()).pathname.replace(/^\/_c\/[\w-]{32}/, '')}: ${r.failure()?.errorText ?? ''}`));
      }
      await page.goto(new URL(url, s.origin).href, { waitUntil: 'load', timeout: 20_000 });
      await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
      await page.waitForTimeout(300);
      if (scheme === 'light') {
        const seen = await page.evaluate(() => {
          const t = (document.body?.innerText ?? '').trim();
          const media = [...document.querySelectorAll('img,canvas,svg,video,input,button,textarea,select,iframe')].some((e) => {
            const r = (e as HTMLElement).getBoundingClientRect();
            return r.width > 4 && r.height > 4;
          });
          return { t, media };
        });
        text = seen.t.slice(0, 3000);
        blank = !seen.t && !seen.media;
      }
      fs.mkdirSync(paths.uploads, { recursive: true });
      const f = path.join(paths.uploads, `canvas-check-${item.id}-v${n}-${newId('')}${scheme === 'dark' ? '-dark' : ''}.png`);
      if (a.screenshot !== false) {
        fs.writeFileSync(f, await page.screenshot({ fullPage: false }));
        shots[scheme] = f;
      }
    } finally {
      await ctx.close().catch(() => {});
    }
  }
  out.text = text;
  out.blank = blank;
  out.errors = errors;
  out.failed_requests = [...new Set(failed)];
  if (shots.light) out.screenshot = shots.light;
  if (shots.dark) out.screenshot_dark = shots.dark;
  if (out.ok) {
    const why = blank ? 'the page is blank (no text, nothing visible)' : errors.length ? `the page has script errors: ${errors[0]}` : out.failed_requests.length ? `requests failed: ${out.failed_requests.slice(0, 3).join('; ')}` : '';
    if (why) {
      out.ok = false;
      out.problem = `${why}. ${out.failed_requests.some((f) => / \/(?!canvas\/)/.test(f)) ? 'A root-absolute path (/api/…) that 404s: use relative paths (fetch(\'api/…\')). ' : ''}Fix it and canvas_show again with item_id; don't tell the user it is done while it is blank.`;
    }
  }
  // An app (not a page of words, not one of Kriya's own tools): live both ways. A new one has to be; an older one gets a note.
  const tool = item.kind === 'tool' && item.tool ? getTool(item.tool) : null;
  if (out.ok && (tool ? tool.source === 'user' : v?.backend || (v?.source && !v.entry?.match(/\.(md|png|jpe?g|pdf|svg|gif|webp)$/i)))) {
    out.live = await lookLive({ ...s, url, state: item.state }).catch((e) => ({ data: 'not applicable' as const, state: 'not applicable' as const, note: `could not be looked at: ${(e as Error).message.split('\n')[0]}` }));
    if (out.live.problem) {
      const isNew = tool ? store.state.liveTools?.includes(tool.slug) : item.live;
      if (isNew || out.live.rounds) {
        out.ok = false;
        out.problem = `${isNew ? 'the app is not live: ' : ''}${out.live.problem}. ${isNew ? 'Every new app has to be (the canvas-app skill, "Live both ways")' : 'The canvas-app skill, "Live both ways", has more'}: put it right and check again before you say it is done.`;
      } else if (tool || v?.backend) out.note = `an older app that is not live: ${out.live.problem}. It works as before (what Kriya changes in its data still shows within about two seconds); offer to update it when the user wants.`;
    }
  }
  return out;
}
