import fs from 'node:fs';
import path from 'node:path';
import { selfLoad } from './canvascheck.ts';
import { paths } from './config.ts';
import { allowedFile } from './files.ts';
import { noteUntrusted } from './guard.ts';
import type { Route } from './os.ts';
import { madeTool } from './osnewapp.ts';
import { cleanPins, cleanViewport, formatAppReview, renderReview, type ReviewViewport } from './review.ts';
import { newId } from './store.ts';
import { getTool } from './tools.ts';
import { askReview } from './universe.ts';
import { loadApps } from './universeapps.ts';
import { UniverseError } from './universebridge.ts';
import { wrapUntrusted } from './untrusted.ts';
import { knownRedactor } from './workers.ts';

// The comments a person leaves on an app window of the OS view (web/universe/pointnotes.js): POST /api/os/review makes
// one message of them. Point & say's own pins, message and screenshot (review.ts); a page on the Whiteboard is sent as
// always, as a review of its canvas item (canvas.ts submitReview).
//
// What the app is, where its folder or file is and what to do with it is written here, never taken from the app. What the
// app's page says of itself comes last, marked as outside content; secrets Kriya knows are taken out of it and of the picture.

const MAX_SHOTS = 4;
// The page as the person sees it, drawn once more: nothing runs in it and nothing else is opened in it.
const TOOL_CSP = "script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'";
const OWN_CSP = `default-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; ${TOOL_CSP}`;

interface Target {
  name: string;
  about: string[];
  act: string;
  /** Where the page can be loaded from, for its styles and pictures; `prefix`: it may be another page below it. */
  url: string;
  prefix: string;
  csp: string;
}

/** What was reviewed: `app` is the window's id, `tool:<slug>` for an installed tool. */
function targetOf(app: string, file: unknown, itemId: unknown): Target {
  if (app.startsWith('tool:')) {
    const t = getTool(app.slice(5));
    if (!t || t.error) throw new UniverseError(404, 'no_app', 'This app is not installed any more.');
    const own = t.source === 'user';
    const item = typeof itemId === 'string' && /^[\w-]{1,40}$/.test(itemId) ? ` It is open on the canvas as item ${itemId}.` : '';
    return {
      name: t.name,
      about: [`It is the tool “${t.slug}”${madeTool(t.slug) ? ', made here with Add New App' : own ? ', made here' : ', which comes with Kriya'}. Its folder: ${t.dir}${own ? '' : ' (read-only)'}.${item}`],
      act: own
        ? `Change the app’s source in ${t.dir} (css paths and texts below say where; keep the person’s data in its state folder), then reload_tools and check it.`
        : `This tool comes with Kriya, so its folder is not changed (an update replaces it). What its own settings or state can do, do; for the rest say so and offer a copy of their own in ${path.join(paths.userTools, t.slug)}, which takes its place.`,
      url: `/tools/${t.slug}/app/`,
      prefix: `/tools/${t.slug}/app/`,
      csp: TOOL_CSP,
    };
  }
  const a = loadApps().find((x) => x.id === app);
  if (!a) throw new UniverseError(404, 'no_app', 'There is no such app.');
  const base = { name: a.name, url: '/ui/universe/frame.html', prefix: '/ui/universe/', csp: OWN_CSP };
  if (a.kind === 'app') {
    const f = typeof file === 'string' && path.isAbsolute(file) ? allowedFile(file) : null;
    return {
      ...base,
      about: [f ? `The open file: ${f}` : 'A new file that has no name yet is open in it.'],
      act: `The comments are about the file, not about the app: change it with app_open (app “${a.id}”${f ? ', this file' : ''}), app_look and app_do. The places below use the app’s own names (slide and thing, sheet and cell, paragraph).`,
    };
  }
  return {
    ...base,
    about: ['It is a part of Kriya itself.'],
    act: 'Where a comment asks for something this app or your tools can do (a setting, a file, a worker), do it. How the app itself looks and works is Kriya’s own code, which you can’t change: say so for those numbers.',
  };
}

/** Text between tags and in fields without the secrets Kriya knows; styles and pictures stay as they are. */
export function redactHtml(html: string, redact: (s: string) => string): string {
  return html
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh[^>]*>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style\s*>|(\svalue=")([^"]*)"|>([^<]+)(?=<)/gi, (all, value, v, text) => (value ? `${value}${redact(v)}"` : text ? `>${redact(text)}` : all));
}

const running = new Map<string, Promise<unknown>>(); // the same review sent again while the first is still at work

async function submit(b: any) {
  const id = String(b?.id ?? '');
  if (!/^[\w:.-]{1,100}$/.test(id)) throw new UniverseError(400, 'bad_request', 'Give the review an id.');
  const t = targetOf(String(b?.app ?? ''), b?.file, b?.item);
  const viewport = cleanViewport(b?.viewport);
  const redact = knownRedactor();
  const pins = cleanPins(b?.pins, viewport);
  if (!pins.length) throw new UniverseError(400, 'bad_request', 'There is no comment to send.');
  for (const p of pins) {
    if (p.where) p.where = redact(p.where);
    for (const e of [p.el, ...(p.inside ?? [])]) {
      if (!e) continue;
      e.text = redact(e.text ?? '');
      for (const k of Object.keys(e.attrs ?? {})) e.attrs![k] = redact(e.attrs![k]!);
    }
  }
  const { images, error } = await shots(b, t, viewport, pins, redact);
  const title = typeof b.title === 'string' ? redact(b.title.replace(/\s+/g, ' ').trim().slice(0, 200)) : '';
  const m = formatAppReview({ name: t.name, about: t.about, act: t.act, pins, viewport, images, imageError: error, elements: b.elements === true, title: title === t.name ? '' : title });
  let words = m.text;
  if (m.app) {
    const source = `the app “${t.name}”, what stood under the pins`;
    const w = wrapUntrusted(source, m.app, { html: false });
    noteUntrusted('master', source, m.app, w, Date.now(), w.text);
    words += `\n\n${w.text}`;
  }
  const spoken = pins.some((p) => p.spoken);
  await askReview({ id, via: spoken ? 'voice' : 'typed', said: m.chat, words, files: images.map((f) => ({ path: f, name: path.basename(f) })) });
  return { ok: true, images, imageError: error };
}

/** The pictures: one of what is on the screen, more where a pin is further down (each `shots` entry names its pins). */
async function shots(b: any, t: Target, viewport: ReviewViewport, pins: ReturnType<typeof cleanPins>, redact: (s: string) => string) {
  const images: string[] = [];
  let error: string | null = null;
  const list = (Array.isArray(b.shots) ? b.shots : []).slice(0, MAX_SHOTS).filter((s: any) => typeof s?.html === 'string' && s.html.length > 20);
  if (!list.length) return { images, error: b.elements === true ? 'the app gave no picture of its page' : 'the app’s page can’t be read from outside' };
  const self = selfLoad();
  if (!self) return { images, error: 'the server is still starting' };
  const review = newId('r');
  for (const [i, s] of list.entries()) {
    const shown = pins.filter((p) => !p.hidden && (p.shot ?? 1) === i + 1);
    try {
      const at = typeof s.path === 'string' ? s.path.replace(/^\/_c\/[\w-]{32}(?=\/)/, '') : '';
      const png = await renderReview({
        url: new URL(at.startsWith(t.prefix) && !at.includes('..') ? at : t.url, self.origin).href,
        snapshot: redactHtml(s.html, redact),
        viewport: { ...cleanViewport(s.viewport ?? viewport), w: viewport.w, h: viewport.h, dpr: viewport.dpr },
        pins: shown,
        cookie: self.cookie,
        csp: t.csp,
      });
      fs.mkdirSync(paths.uploads, { recursive: true });
      const file = path.join(paths.uploads, `review-app-${review}${i ? `-${i + 1}` : ''}.png`);
      fs.writeFileSync(file, png);
      images.push(file);
      for (const p of shown) p.shot = images.length;
    } catch (e) {
      error = `the screenshot failed: ${String((e as Error).message ?? e).split('\n')[0]!.slice(0, 200)}`;
      for (const p of shown) delete p.shot;
    }
  }
  return { images, error: images.length ? null : error };
}

export const route: Route = async (req, res, url, _who, json, readJson) => {
  if (url.pathname !== '/api/os/review') return false;
  if (req.method !== 'POST') throw new UniverseError(405, 'method', 'POST');
  // As the canvas's own: a page with its pictures in it can be several MB.
  const b = await readJson(req, 32 * 1024 * 1024);
  const id = String(b?.id ?? '');
  let p = running.get(id);
  if (!p) {
    p = submit(b).finally(() => setTimeout(() => running.delete(id), 60_000).unref());
    running.set(id, p);
    p.catch(() => running.delete(id)); // not sent: tried again it is a new try
  }
  json(res, 200, await p);
  return true;
};
