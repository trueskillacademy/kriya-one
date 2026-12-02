// Launch headless Chromium at $CHROMIUM_PATH through playwright-core (as the tools and server/review.ts do), render a
// page and screenshot it. Extra Chromium flags as arguments (smoke-image.sh passes --no-zygote under QEMU).
//   node chromium-check.mjs [--flag …]
const { chromium } = await import(`${process.env.UPA_NODE_MODULES || new URL('../../node_modules', import.meta.url).pathname}/playwright-core/index.mjs`);
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox', ...process.argv.slice(2)] });
const p = await b.newPage();
await p.setContent('<h1 id=h>kriya ✓</h1>');
const png = await p.screenshot();
console.log(`Chromium ${b.version()}, "${await p.textContent('#h')}", ${png.length} byte PNG`);
await b.close();
