import fs from 'node:fs';

// Point & say: a review of a canvas item made with pins and boxes (web/review.js). This file turns one into the
// screenshot (headless Chromium renders the item the way the panel shows it, with the pins drawn on) and into the one
// message the master gets. formatReview is pure, for the tests.

export interface ElementInfo {
  tag: string;
  id?: string | null;
  classes?: string[];
  path?: string;
  text?: string;
  rect?: { x: number; y: number; w: number; h: number };
  attrs?: Record<string, string>;
}

export interface ReviewPin {
  n: number;
  note: string;
  spoken?: boolean;
  // Where on the item's viewport, in CSS px (at the scroll position the review was sent at) and normalised 0…1.
  x: number;
  y: number;
  nx: number;
  ny: number;
  box?: { x: number; y: number; w: number; h: number; nx: number; ny: number; nw: number; nh: number } | null;
  el?: ElementInfo | null;
  inside?: ElementInfo[];
}

export interface ReviewViewport {
  w: number;
  h: number;
  dpr?: number;
  dark?: boolean;
  sx?: number;
  sy?: number;
}

/** How the screenshot was made: from the page's own DOM (same origin), from its URL (cross-origin), or not at all. */
export type ReviewMode = 'snapshot' | 'url' | 'none';

export interface Review {
  id: string;
  ts: string;
  version: number;
  pins: ReviewPin[];
  viewport: ReviewViewport;
  mode: ReviewMode;
  // Element info came from inside the page (the canvas bridge); false for cross-origin pages: coordinates only.
  elements: boolean;
  image: string | null;
  imageError?: string | null;
}

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const clamp01 = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 10000) / 10000;

function cleanEl(e: any): ElementInfo | null {
  if (!e || typeof e !== 'object' || typeof e.tag !== 'string') return null;
  const r = e.rect && typeof e.rect === 'object' ? { x: Math.round(num(e.rect.x)), y: Math.round(num(e.rect.y)), w: Math.round(num(e.rect.w)), h: Math.round(num(e.rect.h)) } : undefined;
  const attrs: Record<string, string> = {};
  if (e.attrs && typeof e.attrs === 'object') for (const [k, v] of Object.entries(e.attrs).slice(0, 8)) if (typeof v === 'string' && /^[\w-]{1,24}$/.test(k)) attrs[k] = v.slice(0, 160);
  return {
    tag: e.tag.slice(0, 24).toLowerCase(),
    id: str(e.id, 80) || null,
    classes: Array.isArray(e.classes) ? e.classes.filter((c: unknown) => typeof c === 'string').slice(0, 6).map((c: string) => c.slice(0, 60)) : [],
    path: str(e.path, 300),
    text: str(e.text, 200),
    ...(r ? { rect: r } : {}),
    ...(Object.keys(attrs).length ? { attrs } : {}),
  };
}

/** Accept what the panel sent, dropping anything malformed. */
export function cleanPins(list: unknown, vp: ReviewViewport): ReviewPin[] {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 40).map((p: any, i) => {
    const x = num(p?.x);
    const y = num(p?.y);
    const b = p?.box && typeof p.box === 'object' ? p.box : null;
    const box = b ? { x: Math.round(num(b.x)), y: Math.round(num(b.y)), w: Math.round(num(b.w)), h: Math.round(num(b.h)) } : null;
    return {
      n: Number.isInteger(p?.n) ? p.n : i + 1,
      note: str(p?.note, 2000).trim(),
      ...(p?.spoken === true ? { spoken: true } : {}),
      x: Math.round(x),
      y: Math.round(y),
      nx: clamp01(vp.w ? x / vp.w : 0),
      ny: clamp01(vp.h ? y / vp.h : 0),
      box: box && box.w > 0 && box.h > 0 ? { ...box, nx: clamp01(box.x / (vp.w || 1)), ny: clamp01(box.y / (vp.h || 1)), nw: clamp01(box.w / (vp.w || 1)), nh: clamp01(box.h / (vp.h || 1)) } : null,
      el: cleanEl(p?.el),
      inside: Array.isArray(p?.inside) ? p.inside.slice(0, 8).map(cleanEl).filter(Boolean) : [],
    } as ReviewPin;
  });
}

export function cleanViewport(v: any): ReviewViewport {
  return {
    w: Math.max(1, Math.min(8000, Math.round(num(v?.w, 1280)))),
    h: Math.max(1, Math.min(8000, Math.round(num(v?.h, 800)))),
    dpr: Math.max(1, Math.min(2, num(v?.dpr, 1))),
    dark: v?.dark === true,
    sx: Math.max(0, Math.round(num(v?.sx))),
    sy: Math.max(0, Math.round(num(v?.sy))),
  };
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** `<button#approve.btn.primary> "Approve"` */
export function elLabel(e: ElementInfo | null | undefined): string {
  if (!e) return '';
  const tag = `<${e.tag}${e.id ? `#${e.id}` : ''}${(e.classes ?? []).slice(0, 3).map((c) => `.${c}`).join('')}>`;
  const text = e.text ? ` "${e.text.length > 80 ? e.text.slice(0, 79) + '…' : e.text}"` : '';
  const a = e.attrs ?? {};
  const extra = ['aria-label', 'alt', 'href', 'src', 'name', 'placeholder'].filter((k) => a[k]).map((k) => `${k}="${a[k].slice(0, 80)}"`).join(' ');
  return `${tag}${text}${extra ? ` (${extra})` : ''}`;
}

/** The review as one line of JSON for tools (the notes are in the lines above, so they go first when it's long). */
function reviewData(r: Review) {
  const data = (notes: boolean) =>
    JSON.stringify({ review: r.id, version: r.version, viewport: r.viewport, mode: r.mode, pins: r.pins.map((p) => ({ n: p.n, ...(notes ? { note: p.note } : {}), x: p.x, y: p.y, nx: +p.nx.toFixed(4), ny: +p.ny.toFixed(4), box: p.box ?? null, el: p.el?.path ?? null })) });
  const full = data(true);
  return full.length <= 6000 ? full : data(false);
}

/** The inbox item for a review: its tag (from) and text. */
export function formatReview(item: { id: string; title: string }, r: Review): { from: string; text: string; chat: string } {
  const spoken = r.pins.some((p) => p.spoken);
  const vp = r.viewport;
  const where =
    r.mode === 'snapshot'
      ? 'Element info and screenshot from the page itself, as the user sees it.'
      : r.elements
        ? 'Element info from the page.'
        : 'Cross-origin page: coordinates only (no element info).';
  const shot =
    r.image
      ? `Screenshot with the pins drawn${r.mode === 'url' ? ' (rendered on the server from the URL, not the user\'s session: it may differ from what they see)' : ''}: ${r.image}`
      : `No screenshot${r.imageError ? ` (${r.imageError})` : ''}.`;
  const lines = [
    `Point & say review of canvas item ${item.id} "${item.title}" v${r.version}: ${r.pins.length} pin${r.pins.length === 1 ? '' : 's'}. Viewport ${vp.w}×${vp.h} px at scroll ${vp.sx ?? 0},${vp.sy ?? 0}${vp.dark ? ', dark mode' : ''}. ${where}`,
    shot,
    '',
  ];
  for (const p of r.pins) {
    const off = p.x < 0 || p.y < 0 || p.x > vp.w || p.y > vp.h ? ' (scrolled off screen when sent)' : '';
    const at = p.box
      ? `Box ${pct(p.box.nx)}–${pct(p.box.nx + p.box.nw)} × ${pct(p.box.ny)}–${pct(p.box.ny + p.box.nh)} (${p.box.x},${p.box.y} ${p.box.w}×${p.box.h} px)${off}${p.el ? ` around ${elLabel(p.el)}` : ''}`
      : `Point at ${pct(p.nx)}, ${pct(p.ny)} (${p.x}, ${p.y} px)${off}${p.el ? ` on ${elLabel(p.el)}` : ''}`;
    const css = p.el?.path ? ` · css: ${p.el.path}` : '';
    const rect = p.el?.rect ? ` · element box ${p.el.rect.x},${p.el.rect.y} ${p.el.rect.w}×${p.el.rect.h}` : '';
    const inside = p.inside?.length ? ` · contains: ${p.inside.map(elLabel).join(', ')}` : '';
    lines.push(`${p.n}. ${at}${css}${rect}${inside}`);
    lines.push(`   Note${p.spoken ? ' (spoken)' : ''}: ${p.note || '(no note: look at what is marked)'}`);
  }
  lines.push(
    '',
    `How to act: change exactly these elements in the item's source, publish a new version of ${item.id} (canvas_show with item_id "${item.id}"; the pins stay on v${r.version} for comparison), then reply with a numbered summary (1 …, 2 …)${spoken ? ', starting with a SAY line' : ''}.`,
    `Review data: ${reviewData(r)}`,
  );
  const chat = [`Review · ${r.pins.length} pin${r.pins.length === 1 ? '' : 's'}`, ...r.pins.map((p) => `${p.n}. ${p.note || '(no note)'}${p.el ? `  · ${elLabel(p.el).slice(0, 60)}` : ''}`)].join('\n');
  return { from: `canvas ${item.id} "${item.title}" v${r.version} review${spoken ? ' (spoken)' : ''}`, text: lines.join('\n'), chat };
}

// ---- the screenshot ----

type Browser = import('playwright-core').Browser;
let browser: Promise<Browser> | null = null;
let idleT: NodeJS.Timeout | null = null;

function chromiumPath(): string | undefined {
  for (const p of [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium']) if (p && fs.existsSync(p)) return p;
  return undefined; // playwright-core's own (PLAYWRIGHT_BROWSERS_PATH)
}

export async function getBrowser(): Promise<Browser> {
  if (idleT) clearTimeout(idleT);
  // Close it again after two quiet minutes: reviews come in bursts.
  idleT = setTimeout(() => closeReviewBrowser(), 120_000);
  idleT.unref();
  if (!browser) {
    const { chromium } = await import('playwright-core');
    browser = chromium.launch({ executablePath: chromiumPath(), args: ['--disable-dev-shm-usage', '--hide-scrollbars'] });
    browser.catch(() => (browser = null));
  }
  return browser;
}

export async function closeReviewBrowser() {
  const b = browser;
  browser = null;
  if (b) await (await b.catch(() => null))?.close().catch(() => {});
}

export interface RenderArgs {
  url: string; // absolute
  snapshot?: string | null; // the page's serialised DOM, served at `url` instead of fetching it
  viewport: ReviewViewport;
  pins: ReviewPin[];
  cookie?: { name: string; value: string } | null;
}

/** A PNG of the item at the panel's viewport size, with the pins and boxes drawn on. */
export async function renderReview(a: RenderArgs): Promise<Buffer> {
  const b = await getBrowser();
  const vp = a.viewport;
  const ctx = await b.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: vp.dpr ?? 1, colorScheme: vp.dark ? 'dark' : 'light' });
  try {
    if (a.cookie) await ctx.addCookies([{ name: a.cookie.name, value: a.cookie.value, url: new URL(a.url).origin }]);
    const page = await ctx.newPage();
    if (a.snapshot) {
      let served = false;
      await page.route(
        (u) => !served && u.href === a.url,
        (route) => {
          served = true;
          return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: a.snapshot! });
        },
      );
    }
    await page.goto(a.url, { waitUntil: 'load', timeout: 20_000 });
    await page.waitForLoadState('networkidle', { timeout: a.snapshot ? 3000 : 6000 }).catch(() => {});
    await page.evaluate(
      async ({ pins, sx, sy, snapshot }) => {
        await (document as any).fonts?.ready;
        if (snapshot) {
          for (const el of document.querySelectorAll<HTMLElement>('[data-upa-scroll]')) {
            const [t, l] = (el.dataset.upaScroll ?? '0,0').split(',').map(Number);
            el.scrollTop = t || 0;
            el.scrollLeft = l || 0;
          }
          window.scrollTo(sx, sy);
        }
        const layer = document.createElement('div');
        layer.setAttribute('style', 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;font:700 15px/1 system-ui,sans-serif');
        const AMBER = '#F5A524';
        for (const p of pins) {
          if (p.box) {
            const bx = document.createElement('div');
            bx.setAttribute('style', `position:absolute;left:${p.box.x}px;top:${p.box.y}px;width:${p.box.w}px;height:${p.box.h}px;border:3px solid ${AMBER};border-radius:6px;background:rgba(245,165,36,.12);box-shadow:0 0 0 2px rgba(10,14,30,.55)`);
            layer.append(bx);
          }
          const cx = p.box ? p.box.x : p.x;
          const cy = p.box ? p.box.y : p.y;
          const dot = document.createElement('div');
          dot.textContent = String(p.n);
          dot.setAttribute('style', `position:absolute;left:${cx - 15}px;top:${cy - 15}px;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;background:${AMBER};color:#0B1030;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.45)`);
          layer.append(dot);
        }
        document.documentElement.append(layer);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      },
      { pins: a.pins.map((p) => ({ n: p.n, x: p.x, y: p.y, box: p.box ? { x: p.box.x, y: p.box.y, w: p.box.w, h: p.box.h } : null })), sx: vp.sx ?? 0, sy: vp.sy ?? 0, snapshot: !!a.snapshot },
    );
    return await page.screenshot({ type: 'png', timeout: 15_000 });
  } finally {
    await ctx.close().catch(() => {});
  }
}
