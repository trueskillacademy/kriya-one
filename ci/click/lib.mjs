// Steps of the click-through: each one clicks as a person would, says what it saw, and leaves a picture. A step that fails
// does not end the run. results.json and the pictures are the artifact.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const { chromium } = createRequire(path.join(process.env.CLICK_MODULES ?? import.meta.dirname, 'package.json'))('playwright-core');
export const OUT = process.env.CLICK_OUT ?? path.resolve('click-out');
export const STATE = process.env.CLICK_STATE ?? path.resolve('click-state'); // the password and the sign-in: never in the artifact
export const BASE = process.env.CLICK_BASE ?? 'http://127.0.0.1:8810';
export const MODEL = process.env.CLICK_MODEL ?? 'http://127.0.0.1:11434';
fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const COOKIES = path.join(STATE, 'signin.json');
const FILE = path.join(OUT, 'results.json');
const results = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : [];
// A step that failed makes its program end red, and so does a program in which no step ran.
const mine = new Map();
process.on('exit', (code) => {
  const bad = [...mine].filter(([, r]) => r === 'FAIL').map(([id]) => id);
  if (!mine.size) console.log('FAIL: no step ran');
  if (bad.length) console.log(`FAIL: ${bad.length} of ${mine.size} steps: ${bad.join(', ')}`);
  if (!code && (bad.length || !mine.size)) process.exitCode = 1;
});
const write = () => fs.writeFileSync(FILE, JSON.stringify(results, null, 1));

export async function start({ size = { width: 1536, height: 864 }, signedIn = true, exe, dark = false } = {}) {
  const browser = await chromium.launch({ headless: true, ...(exe || process.env.CLICK_CHROME ? { executablePath: exe ?? process.env.CLICK_CHROME } : { channel: process.env.CLICK_CHANNEL ?? 'chrome' }) });
  const ctx = await browser.newContext({ viewport: size, colorScheme: dark ? 'dark' : 'light', ...(signedIn && fs.existsSync(COOKIES) ? { storageState: COOKIES } : {}) });
  ctx.setDefaultTimeout(8_000);
  const heard = [];
  const quiet = { on: false };
  const note = (kind, text) => !quiet.on && heard.push({ kind, text: String(text).slice(0, 400) });
  ctx.on('page', (p) => {
    p.on('pageerror', (e) => note('page error', e.stack ?? e.message));
    p.on('console', (m) => m.type() === 'error' && note('console', `${m.text()} ${m.location().url.replace(BASE, '')}`));
    p.on('requestfailed', (r) => r.failure()?.errorText !== 'net::ERR_ABORTED' && note('request', `${r.method()} ${r.url().replace(BASE, '')} ${r.failure()?.errorText}`));
    p.on('response', (r) => r.status() >= 400 && note('http', `${r.status()} ${r.request().method()} ${r.url().replace(BASE, '')}`));
  });
  const S = { seen: [], browser, ctx, page: await ctx.newPage(), heard, quiet };
  /** One step. does(p) → what was seen; it throws when that is not what was expected. */
  S.step = async (id, clicked, expected, does, { shot = true, page } = {}) => {
    heard.length = 0;
    const t0 = Date.now();
    const r = { id, clicked, expected, seen: '', result: 'OK', at: new Date().toISOString(), ms: 0, faults: [] };
    try {
      r.seen = String((await does(page ?? S.page)) ?? 'as expected').slice(0, 900);
    } catch (e) {
      r.result = 'FAIL';
      r.seen = String(e.message).replace(/\u001b\[\d+m/g, '').slice(0, 1200);
    }
    S.seen.push(r.seen);
    r.ms = Date.now() - t0;
    r.faults = [...new Map(heard.map((h) => [h.kind + h.text, h])).values()].slice(0, 12);
    if (r.result === 'OK' && r.faults.some((f) => f.kind === 'page error')) r.result = 'FAIL', (r.seen += ' | the page threw an error');
    if (shot) {
      r.shot = `${id}.jpg`;
      await (page ?? S.page).screenshot({ path: path.join(OUT, 'shots', r.shot), type: 'jpeg', quality: 70, timeout: 15_000 }).catch((e) => (r.shot = `none: ${e.message.slice(0, 80)}`));
    }
    const was = results.findIndex((x) => x.id === id);
    if (was >= 0) results[was] = r;
    else results.push(r);
    mine.set(id, r.result);
    write();
    console.log(`${r.result.padEnd(4)} ${id} (${r.ms} ms): ${r.seen.slice(0, 260).replace(/\s+/g, ' ')}${r.faults.length ? ` | ${r.faults.map((f) => `${f.kind}: ${f.text.slice(0, 160).replace(/\s+/g, ' ')}`).join(' | ')}` : ''}`);
    return r.result === 'OK';
  };
  S.keep = () => ctx.storageState({ path: COOKIES });
  S.end = async () => (await S.keep().catch(() => {}), await browser.close());
  return S;
}
/** A step that is not done by a page. */
export function note(id, clicked, expected, ok, seen, shot) {
  const r = { id, clicked, expected, seen: String(seen).slice(0, 1500), result: ok === null ? 'skipped' : ok ? 'OK' : 'FAIL', at: new Date().toISOString(), ms: 0, faults: [], ...(shot ? { shot } : {}) };
  const was = results.findIndex((x) => x.id === id);
  if (was >= 0) results[was] = r;
  else results.push(r);
  mine.set(id, r.result);
  write();
  console.log(`${r.result.padEnd(4)} ${id}: ${r.seen.slice(0, 400).replace(/\s+/g, ' ')}`);
}
export const must = (ok, text) => {
  if (!ok) throw new Error(text);
};
/** Until f() gives something, or what it said last. */
export async function until(what, f, ms = 30_000, every = 500) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try {
      const v = await f();
      if (v) return v;
    } catch (e) {
      last = e.message;
    }
    if (Date.now() > end) throw new Error(`not within ${ms / 1000} s: ${what}${last ? ` (${last.slice(0, 200)})` : ''}`);
    await sleep(every);
  }
}
