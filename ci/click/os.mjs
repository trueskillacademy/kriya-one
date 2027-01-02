import { must, sleep, until } from './lib.mjs';

/** The OS view is whole: icons, widgets with something in them, the bar, Kriya's window; all on the screen. */
export async function osReady(p) {
  await p.waitForSelector('#icons .d-ico', { timeout: 30_000 });
  await p.waitForSelector('#widgets .wg', { timeout: 20_000 });
  await p.waitForSelector('#dock [data-id]');
  await p.waitForSelector('#kriya .kw, .kw', { state: 'visible', timeout: 20_000 });
  await sleep(1500);
  const o = await p.evaluate(() => {
    const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 20 && r.height > 20 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight; };
    const all = (s) => [...document.querySelectorAll(s)];
    return { icons: all('#icons .d-ico').filter(seen).map((e) => e.title), pictures: all('#icons .d-ico').filter((e) => e.querySelector('svg, img')).length, widgets: all('#widgets .wg').filter(seen).map((e) => [e.dataset.w, e.innerText.trim().length]), dock: all('#dock [data-id]').filter(seen).length, kriya: all('.kw').filter(seen).length, wide: document.documentElement.scrollWidth > innerWidth };
  });
  must(o.icons.length >= 5 && o.pictures >= o.icons.length, `icons: ${JSON.stringify(o.icons)}, with a picture ${o.pictures}`);
  must(o.widgets.length >= 2 && o.widgets.every(([w, n]) => w === 'clock' || n > 2), `widgets: ${JSON.stringify(o.widgets)}`);
  must(o.dock >= 5, `the bar has ${o.dock} buttons`);
  must(o.kriya >= 1, 'Kriya’s window is not there');
  must(!o.wide, 'the page is wider than the screen');
  return `icons: ${o.icons.join(', ')}; widgets: ${o.widgets.map(([w]) => w).join(', ')}; ${o.dock} in the bar; Kriya’s window is there`;
}
export const dockApps = (p) => p.locator('#dock [data-id]').evaluateAll((l) => l.filter((b) => b.dataset.id !== 'desk').map((b) => ({ id: b.dataset.id, name: b.getAttribute('aria-label') ?? b.title })));
/** Kriya's window in one of its forms: the icon has only the button that opens the window again; the forms are in the window. */
export async function kriyaForm(p, f) {
  const grow = p.locator('#kriya .k-grow');
  if (await grow.isVisible()) await p.locator('#kriya .k-mini').hover(), await grow.click();
  await p.locator(`#kriya [data-form="${f}"]`).click();
  await sleep(700);
  return p.locator('.kw').first().boundingBox();
}
/** Types to Kriya in her window in the OS view, or in Classic; waits for the answer. */
export async function tell(p, text, { answer, ms = 90_000, send = 'Enter' } = {}) {
  const classic = new URL(p.url()).pathname === '/';
  const box = p.locator(classic ? '#input' : '#kriya .k-ask textarea').first();
  await box.click();
  await p.keyboard.type(text);
  if (send === 'Enter') await p.keyboard.press('Enter');
  else await p.locator(classic ? '#send' : '#kriya .k-send').first().click();
  if (!answer) return '';
  const t0 = Date.now();
  const log = p.locator(classic ? '#messages' : '#kriya .k-log').first();
  return until(`an answer like ${answer}`, async () => {
    const t = await log.innerText();
    const after = t.slice(t.lastIndexOf(text.slice(0, 40)) + text.length);
    return answer.test(after) && `${after.replace(/\s+/g, ' ').trim().slice(0, 300)} (after ${Math.round((Date.now() - t0) / 1000)} s)`;
  }, ms).catch(async (e) => {
    throw new Error(`${e.message}. The chat shows: ${(await log.innerText()).slice(-500)}`);
  });
}

/** What a window shows: its words, or for an app that draws itself (a sheet, slides) how much of it is drawn. Empty or half-drawn: an error. */
export async function windowShows(p, id, ms = 30_000) {
  const win = p.locator(`#win-${id.replace(':', '-')}`);
  await win.waitFor({ state: 'visible' });
  return until('the window has something in it', async () => {
    must(!(await win.locator('.win-body > .msg').count()), 'it says that it did not start');
    const frame = win.locator('iframe').first();
    let text = (await win.locator('.win-body').innerText()).trim();
    let parts = 0;
    if (await frame.count()) {
      const b = frame.contentFrame().locator('body');
      text += ` ${(await b.innerText()).trim()}`;
      parts = await b.evaluate((e) => [...e.querySelectorAll('canvas, svg, button, input, [contenteditable]')].filter((x) => x.getBoundingClientRect().width > 8 && x.getBoundingClientRect().height > 8).length);
    }
    const drawn = (await frame.count()) ? await frame.contentFrame().locator('canvas').evaluateAll((l) => l.some((c) => c.width > 200 && c.height > 200 && new Set(c.getContext('2d')?.getImageData(0, 0, 200, 200).data ?? []).size > 3)).catch(() => false) : false;
    return (text.trim().length > 15 || parts >= 3 || drawn) && `${await win.locator('.win-name').innerText()}: ${text.replace(/\s+/g, ' ').trim().slice(0, 220)}${parts ? ` (${parts} drawn parts)` : ''}`;
  }, ms);
}
