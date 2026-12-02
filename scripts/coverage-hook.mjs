// Browser-side coverage for `npm run coverage` (scripts/coverage.mjs): preloaded into every Node process of a
// coverage run (NODE_OPTIONS=--import), it does nothing except in a browser test's own process. There it wraps
// playwright-core's chromium so that every page a test opens records V8's precise JavaScript coverage
// (page.coverage, Chromium only), and writes it out when the page, its context or the browser closes:
// $KRIYA_COVERAGE_DIR/browser/<pid>-<n>.json = { result: [{ url, hash (sha1 of the script's source), functions }] }.
// The collector matches a script to a repo file by that hash, so only files served byte for byte are counted.
// A test needs no change; without KRIYA_COVERAGE_DIR this file is never loaded.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.KRIYA_COVERAGE_DIR;
const main = path.basename(process.argv[1] ?? '');

if (DIR && /browser/.test(main) && /\.(ts|mjs|js)$/.test(main)) {
  let pw = null;
  try {
    pw = await import('playwright-core');
  } catch {
    /* no Playwright here: nothing to record */
  }
  const chromium = pw?.chromium ?? pw?.default?.chromium;
  if (chromium) {
    const out = path.join(DIR, 'browser', process.env.KRIYA_COVERAGE_SUB ?? '');
    fs.mkdirSync(out, { recursive: true });
    let n = 0;
    const started = new WeakMap(); // page → the promise of startJSCoverage
    const open = new Set();

    const start = (page) => {
      if (!started.has(page)) {
        open.add(page);
        started.set(page, page.coverage.startJSCoverage({ resetOnNavigation: false }).catch(() => void open.delete(page)));
        const close = page.close.bind(page);
        page.close = async (...a) => (await stop(page), close(...a));
      }
      return started.get(page);
    };
    const stop = async (page) => {
      if (!open.delete(page)) return;
      try {
        await started.get(page);
        const entries = await page.coverage.stopJSCoverage();
        const result = entries
          .filter((e) => e.source && /^https?:/.test(e.url))
          .map((e) => ({ url: e.url, hash: createHash('sha1').update(e.source).digest('hex'), functions: e.functions }));
        if (result.length) fs.writeFileSync(path.join(out, `${process.pid}-${++n}.json`), JSON.stringify({ result }));
      } catch {
        /* the page is gone: its coverage with it */
      }
    };
    const wrapContext = (ctx) => {
      if (ctx.__kriyaCov) return ctx;
      ctx.__kriyaCov = true;
      for (const p of ctx.pages()) start(p);
      ctx.on('page', start);
      const newPage = ctx.newPage.bind(ctx);
      // Wait for the coverage to be on before the test navigates the page.
      ctx.newPage = async (...a) => {
        const p = await newPage(...a);
        await start(p);
        return p;
      };
      const close = ctx.close.bind(ctx);
      ctx.close = async (...a) => (await Promise.all(ctx.pages().map(stop)), close(...a));
      return ctx;
    };
    const wrapBrowser = (b) => {
      for (const c of b.contexts()) wrapContext(c);
      const newContext = b.newContext.bind(b);
      b.newContext = async (...a) => wrapContext(await newContext(...a));
      const newPage = b.newPage.bind(b);
      b.newPage = async (...a) => {
        const p = await newPage(...a);
        wrapContext(p.context());
        await start(p);
        return p;
      };
      const close = b.close.bind(b);
      b.close = async (...a) => (await Promise.all(b.contexts().flatMap((c) => c.pages()).map(stop)), close(...a));
      return b;
    };
    for (const [name, wrap] of [['launch', wrapBrowser], ['connectOverCDP', wrapBrowser], ['launchPersistentContext', wrapContext]]) {
      const orig = chromium[name]?.bind(chromium);
      if (orig) chromium[name] = async (...a) => wrap(await orig(...a));
    }
  }
}
