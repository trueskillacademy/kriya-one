// Block 3: the rest of the list. node block3.mjs desk|office|apps|newapp|newapp-after|settings-express|settings-advanced|look
import fs from 'node:fs';
import path from 'node:path';
import { BASE, must, note, OUT, sleep, start, STATE, until } from './lib.mjs';
import { dockApps, osReady, tell, windowShows } from './os.mjs';

const part = process.argv[2];
const S = await start();
const { step, page: p } = S;
const os = async () => (await p.goto(`${BASE}/universe`), osReady(p));
const win = (id) => p.locator(`#win-${id.replace(':', '-')}`);
const open = async (id) => {
  if (!(await win(id).isVisible().catch(() => false))) await p.click(`#dock [data-id="${id}"]`);
  return windowShows(p, id);
};
const box = async (id) => win(id).boundingBox();
const free = [620, 700]; // the desktop, beside the icons and widgets
const menu = async (name) => {
  await p.mouse.click(...free, { button: 'right' });
  await p.getByRole('menuitem', { name }).click();
};
/** Kriya's window in one of its forms: the icon has only the button that opens the window again; the forms are in the window. */
const form = async (f) => {
  const grow = p.locator('#kriya .k-grow');
  if (await grow.isVisible()) await p.locator('#kriya .k-mini').hover(), await grow.click();
  const b = p.locator(`#kriya [data-form="${f}"]`);
  await b.click();
  await sleep(700);
  return p.locator('.kw').first().boundingBox();
};
const frameText = (id) => win(id).locator('iframe').first().contentFrame().locator('body').innerText();

if (part === 'desk') {
  await step('4-01-desk', 'Opened the OS view', 'Whole', os);
  await step('4-02-move', 'Files: pulled its window at the title bar', 'It stands where it was let go', async () => {
    await open('files');
    await sleep(900); // it grows out of its icon
    const a = await box('files');
    await p.mouse.move(a.x + a.width / 2, a.y + 16);
    await p.mouse.down();
    await p.mouse.move(a.x + a.width / 2 - 90, a.y + 70, { steps: 8 });
    await p.mouse.up();
    await sleep(600);
    const b = await box('files');
    must(Math.abs(b.x - a.x + 90) < 12, `from ${JSON.stringify(a)} to ${JSON.stringify(b)}`);
    return `x ${Math.round(a.x)} to ${Math.round(b.x)}, y ${Math.round(a.y)} to ${Math.round(b.y)}`;
  });
  await step('4-03-resize', 'Files: pulled its lower right corner', 'It gets smaller', async () => {
    const a = await box('files');
    await p.mouse.move(a.x + a.width - 3, a.y + a.height - 3);
    await p.mouse.down();
    await p.mouse.move(a.x + a.width - 153, a.y + a.height - 103, { steps: 8 });
    await p.mouse.up();
    await sleep(600);
    const b = await box('files');
    must(a.width - b.width > 100 && a.height - b.height > 60, `from ${JSON.stringify(a)} to ${JSON.stringify(b)}`);
    return `${Math.round(a.width)} x ${Math.round(a.height)} to ${Math.round(b.width)} x ${Math.round(b.height)}`;
  });
  await step('4-04-minimise', 'Files: Minimise, then its icon in the bar', 'Away, and back at the same place', async () => {
    const a = await box('files');
    await win('files').locator('[data-win=min]').click();
    await win('files').waitFor({ state: 'hidden' });
    await p.click('#dock [data-id=files]');
    await win('files').waitFor({ state: 'visible' });
    await sleep(500);
    const b = await box('files');
    must(Math.abs(a.x - b.x) < 4 && Math.abs(a.width - b.width) < 4, 'another place');
  });
  await step('4-05-fill', 'Files: Fill the desktop, and back', 'As large as the desktop, then as before', async () => {
    const a = await box('files');
    await win('files').locator('[data-win=fill]').click();
    await sleep(600);
    const b = await box('files');
    await win('files').locator('[data-win=fill]').click();
    await sleep(600);
    const c = await box('files');
    must(b.width > a.width + 200 && Math.abs(c.width - a.width) < 6, `${a.width}, ${b.width}, ${c.width}`);
  });
  await step('4-06-show-desktop', 'Opened AI Workforce too, then Show desktop, and once more', 'Both away, then both back', async () => {
    await open('workforce');
    await p.click('#dock [data-id=desk]');
    await sleep(700);
    must(!(await win('files').isVisible()) && !(await win('workforce').isVisible()), 'a window is still there');
    await p.click('#dock [data-id=desk]');
    await sleep(700);
    must((await win('files').isVisible()) && (await win('workforce').isVisible()), 'not both are back');
  });
  await step('4-07-close', 'Closed both', 'The free desktop', async () => {
    await win('workforce').locator('[data-win=close]').click();
    await win('files').locator('[data-win=close]').click();
    await sleep(600);
  });
  await step('4-08-focus', 'Focus on', 'The widgets go away', async () => {
    await p.click('#focus');
    await p.locator('.wg[data-w=clock]').waitFor({ state: 'hidden' });
  });
  await step('4-09-focus-off', 'Focus off', 'The widgets are back', async () => (await p.click('#focus'), await p.locator('.wg[data-w=clock]').waitFor({ state: 'visible' })));
  await step('4-10-menu', 'Right click on the desktop', 'The menu', async () => {
    await p.mouse.click(...free, { button: 'right' });
    await p.getByRole('menuitem').first().waitFor();
    return (await p.getByRole('menuitem').allInnerTexts()).join(', ');
  });
  await p.keyboard.press('Escape');
  await step('4-11-icon-menu', 'Right click on an icon', 'Its menu', async () => {
    await p.locator('.d-ico[data-id=sheet]').click({ button: 'right' });
    await p.getByRole('menuitem').first().waitFor();
    return (await p.getByRole('menuitem').allInnerTexts()).join(', ');
  });
  await p.keyboard.press('Escape');
  await step('4-12-wallpaper', 'Change wallpaper: the third one; reloaded', 'It stays', async () => {
    await menu('Change wallpaper');
    await p.locator('.wall-b').nth(2).click();
    await sleep(900);
    const a = await p.getAttribute('#area', 'data-scene');
    await p.keyboard.press('Escape');
    await p.reload();
    await osReady(p);
    const b = await p.getAttribute('#area', 'data-scene');
    must(a === b && a !== 'valley', `${a}, after the reload ${b}`);
    return b;
  });
  await step('4-13-widget', 'Removed a widget by its menu and added it again', 'Gone, then back', async () => {
    await p.locator('.wg[data-w=autos]').click({ button: 'right' });
    await p.getByRole('menuitem', { name: 'Remove' }).click();
    await p.locator('.wg[data-w=autos]').waitFor({ state: 'detached' });
    await menu('Add widget');
    await p.getByRole('button', { name: /Next automations: Wide/ }).click();
    await p.locator('.wg[data-w=autos]').waitFor();
  });
  await p.keyboard.press('Escape');
  for (const [f, ok] of [['left', (b) => b.x < 20 && b.height > 500], ['right', (b) => b.x + b.width > 1500 && b.height > 500], ['mini', (b) => b.width < 120], ['float', (b) => b.width > 250 && b.height < 700]])
    await step(`4-14-kriya-${f}`, `Kriya’s window: the form “${f}”`, 'It takes that place', async () => {
      const b = await form(f);
      must(ok(b), `it stands at ${JSON.stringify(b)}`);
      return JSON.stringify(b);
    });
  await step('4-15-small-window', 'Made the browser window small: 900 x 600', 'Everything in reach, nothing wider than the screen', async () => {
    await p.setViewportSize({ width: 900, height: 600 });
    await sleep(900);
    must(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'wider than the screen');
  });
  await step('4-16-large-window', 'Full size: 1920 x 1080', 'The desktop fills it', async () => {
    await p.setViewportSize({ width: 1920, height: 1080 });
    return osReady(p);
  });
}
if (part === 'office') {
  await step('5-0-office-start', 'Opened the OS view, fixed Kriya’s window to the left', 'Her text field is there', async () => {
    await os();
    await form('left');
    await p.locator('#kriya .k-ask textarea').first().click();
  });
  for (const [app, seen, edited] of [['sheet', null, null], ['document', /made by the click-through/, /edited later/], ['presentation', /Click talk|Second slide/, /edited later/]]) {
    await step(`5-1-${app}-make`, `Asked Kriya for a small ${app}`, 'It is made in the open window', async () => {
      const said = await tell(p, `Please make a small ${app}.`, { answer: new RegExp(`The ${app} is made`), ms: 90_000 });
      must(!/"error"|not_saved/.test(said), said);
      await sleep(1500);
      if (seen) await until('the words in the window', async () => seen.test(await frameText(app)), 8_000);
      return said;
    });
    await step(`5-2-${app}-edit`, `Asked Kriya to change the ${app}`, 'The change is in the window', async () => {
      const said = await tell(p, `Please edit the ${app}.`, { answer: new RegExp(`The ${app} is changed`), ms: 90_000 });
      must(!/"error"|not_saved/.test(said), said);
      await sleep(1500);
      if (edited) await until('the change in the window', async () => edited.test(await frameText(app)), 8_000);
      return said;
    });
    await step(`5-3-${app}-reopen`, `Closed ${app}, found its file in Files, opened it with a double click`, 'The saved file with the change', async () => {
      await win(app).locator('[data-win=close]').click();
      await win(app).waitFor({ state: 'hidden' });
      await open('files');
      const ext = { sheet: 'xlsx', document: 'docx', presentation: 'pptx' }[app];
      const file = win('files').locator('button.f-it, .f-it').filter({ hasText: `.${ext}` }).first();
      if (!(await file.isVisible().catch(() => false))) {
        const places = await win('files').innerText();
        for (const f of await win('files').locator('.f-it:has(.folder)').all()) {
          await f.dblclick().catch(() => {});
          await sleep(700);
          if (await file.isVisible().catch(() => false)) break;
        }
        if (!(await file.isVisible().catch(() => false))) throw new Error(`no .${ext} in Files: ${places.replace(/\s+/g, ' ').slice(0, 400)}`);
      }
      const name = await file.innerText();
      await file.dblclick();
      const r = await windowShows(p, app);
      if (edited) await until('the change in the window', async () => edited.test(await frameText(app)), 10_000);
      await sleep(1000);
      return `${name.replace(/\s+/g, ' ')}: ${r}`;
    });
    await win(app).locator('[data-win=close]').click().catch(() => {});
    await win('files').locator('[data-win=close]').click().catch(() => {});
  }
}
if (part === 'apps') {
  await os();
  await step('6-01-canvas', 'Asked Kriya for a canvas page, opened the Whiteboard', 'The page shows there', async () => {
    await tell(p, 'Please draw a small canvas.', { answer: /on the canvas/, ms: 60_000 });
    await open('whiteboard');
    await sleep(2500);
    return (await win('whiteboard').innerText()).replace(/\s+/g, ' ').slice(0, 250);
  });
  await win('whiteboard').locator('[data-win=close]').click().catch(() => {});
  await step('6-02-browser', 'Asked Kriya to open example.com, looked at the Web Browser', 'The page is in the browser’s window', async () => {
    const r = await tell(p, 'Please open the example page.', { answer: /Example Domain/, ms: 200_000 });
    await open('tool:web-browser');
    await sleep(4000);
    return r;
  });
  await win('tool:web-browser').locator('[data-win=close]').click().catch(() => {});
  await step('6-03-worker', 'Asked for one small worker, looked at AI Workforce', 'It works and ends with the computer’s name', async () => {
    await tell(p, 'Please start one small worker.', { answer: /worker is started/, ms: 60_000 });
    await open('workforce');
    await win('workforce').getByText('Hostname check').first().waitFor({ timeout: 30_000 });
    await until('the worker is done', async () => /done|finished/i.test(await win('workforce').innerText()), 120_000, 1500);
    await win('workforce').getByText('Hostname check').first().click();
    await sleep(1500);
    return (await win('workforce').innerText()).replace(/\s+/g, ' ').slice(0, 500);
  });
  await win('workforce').locator('[data-win=close]').click().catch(() => {});
  await step('6-04-automation', 'Asked for an automation and to run it once', 'It is planned, and its run ends', async () => {
    const r = await tell(p, 'Please plan an automation.', { answer: /automation is made and runs/, ms: 60_000 });
    must(!/error/i.test(r), r);
    await until('the widget names it', async () => /Click hello/.test(await p.locator('.wg[data-w=autos]').innerText()), 40_000, 1500);
    return `${r}; widget: ${(await p.locator('.wg[data-w=autos]').innerText()).replace(/\s+/g, ' ')}`;
  });
  await step('6-05-automation-settings', 'Settings, Automations', 'The automation with its last run', async () => {
    await p.evaluate(() => localStorage.setItem('kriya-settings-mode', 'advanced'));
    await until('the run is done', async () => {
      await p.goto(`${BASE}/setup#settings/work/automations`);
      await p.reload();
      await sleep(2000);
      const t = (await p.innerText('body')).replace(/\s+/g, ' ');
      return /Click hello/.test(t) && /done|ok/i.test(t.slice(t.indexOf('Click hello'))) && t.slice(t.indexOf('Click hello'), t.indexOf('Click hello') + 300);
    }, 90_000, 2500);
    return (await p.innerText('body')).replace(/\s+/g, ' ').match(/Click hello.{0,250}/)?.[0];
  });
  await step('6-06-vscode', 'Settings, VS Code', 'It says plainly whether VS Code is there', async () => {
    await p.goto(`${BASE}/setup#settings/code/vscode`);
    await sleep(3500);
    return (await p.innerText('main, #app')).replace(/\s+/g, ' ').slice(-500);
  });
  await step('6-07-board', 'Task board: typed a new card', 'The card is on the board after a reload', async () => {
    await p.goto(`${BASE}/board`);
    await sleep(2500);
    const field = p.locator('input[type=text]:visible, input:not([type]):visible, textarea:visible').first();
    if (!(await field.count())) await p.getByRole('button', { name: /new|add|\+/i }).first().click();
    await field.click();
    await p.keyboard.type('Click card');
    await p.keyboard.press('Enter');
    await sleep(1500);
    await p.reload();
    await p.getByText('Click card').first().waitFor();
  });
  await step('6-08-music', 'Made a sound file on this computer, asked Kriya to play it, pressed Play if it was not playing', 'The song is in the player and its time runs', async () => {
    const wav = path.join(STATE, 'click-song.wav'), n = 8000 * 20, b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0), b.writeUInt32LE(36 + n * 2, 4), b.write('WAVEfmt ', 8), b.writeUInt32LE(16, 16), b.writeUInt16LE(1, 20), b.writeUInt16LE(1, 22), b.writeUInt32LE(8000, 24), b.writeUInt32LE(16000, 28), b.writeUInt16LE(2, 32), b.writeUInt16LE(16, 34), b.write('data', 36), b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(6000 * Math.sin((i / 8000) * 2 * Math.PI * 440)), 44 + i * 2);
    fs.writeFileSync(wav, b);
    await os();
    const said = await tell(p, `Please play the click song ${wav}`, { answer: /The song is in the player/, ms: 60_000 });
    must(!/error|missing/i.test(said), said);
    await open('tool:music-player');
    const f = win('tool:music-player').locator('iframe').first().contentFrame();
    await f.getByText('Click song').first().waitFor({ timeout: 20_000 });
    await sleep(2500);
    const time = () => f.locator('#pos').innerText();
    if ((await time()) === '0:00') await f.locator('#tap').isVisible() ? await f.locator('#tap').click() : await f.locator('#play').click();
    return until('the time runs', async () => (await time()) > '0:02' && `at ${await time()} of ${await f.locator('#dur').innerText()}`, 15_000);
  });
  await step('6-09-help', 'Classic: Help, searched for “vault”', 'Help opens and finds something', async () => {
    await p.goto(`${BASE}/`);
    if (new URL(p.url()).pathname !== '/') await p.click('#back');
    await p.click('#btn-help');
    await sleep(1200);
    await p.click('.help-tab[data-view=guide]');
    await p.click('.help-search-in');
    await p.keyboard.type('password');
    await p.locator('.help-hits a').first().waitFor();
    return `${await p.locator('.help-hits a').count()} hits: ${(await p.locator('.help-hits').innerText()).replace(/\s+/g, ' ').slice(0, 200)}`;
  });
}
if (part === 'newapp') {
  await os();
  await step('7-01-newapp-kinds', 'Right click, Add New App', 'The kinds of app', async () => {
    await menu('Add New App');
    await p.getByRole('heading', { name: 'What kind of app?' }).waitFor();
    return (await p.locator('dialog[open]').innerText()).replace(/\s+/g, ' ').slice(0, 400);
  });
  await step('7-02-newapp-form', 'Kriya desktop app, typed what it should do and its name, Build it', 'Its icon stands on the desktop and fills up', async () => {
    await p.getByRole('button', { name: /Kriya desktop app/ }).click();
    await p.getByLabel('What should it do?').click();
    await p.keyboard.type('Keep short notes.');
    await p.getByLabel('Name', { exact: true }).click();
    await p.keyboard.type('Click notes');
    await p.getByRole('button', { name: 'Build it' }).click();
    await p.locator('.d-ico').filter({ hasText: /Being built|Click notes/ }).first().waitFor({ timeout: 20_000 });
  });
  await step('7-03-newapp-ready', 'Waited', 'The app is ready and opens', async () => {
    await p.locator('.d-ico[title="Click notes"][data-state=ready]').waitFor({ timeout: 150_000 });
    await sleep(2500);
    if (!(await p.locator('.win:visible').count())) await p.locator('.d-ico[title="Click notes"]').click();
    const f = p.locator('.win:visible iframe').first().contentFrame();
    await f.locator('#t').waitFor({ timeout: 20_000 });
    return (await f.locator('body').innerText()).replace(/\s+/g, ' ');
  });
  await step('7-04-newapp-use', 'Typed a note in the app, Add', 'The note is in the list', async () => {
    const f = p.locator('.win:visible iframe').first().contentFrame();
    await f.locator('#t').click();
    await p.keyboard.type('Buy green tea');
    await p.keyboard.press('Enter');
    await f.getByText('Buy green tea').waitFor();
  });
}
if (part === 'newapp-after')
  await step('7-05-newapp-after-restart', 'Kriya restarted; opened the new app from its icon', 'The note is still there', async () => {
    await os();
    if (!(await p.locator('.win:visible iframe').count())) await p.locator('.d-ico[title="Click notes"]').click();
    await p.locator('.win:visible iframe').first().contentFrame().getByText('Buy green tea').waitFor({ timeout: 30_000 });
  });
for (const mode of ['express', 'advanced'])
  if (part === `settings-${mode}`) {
    await step(`8-${mode}-home`, `Settings, pressed ${mode}`, 'The list of sections', async () => {
      await p.goto(`${BASE}/setup#settings`);
      await p.locator(`input[name=settings-mode][value=${mode}]`).first().check({ force: true });
      await sleep(1500);
      must(await p.locator(`input[name=settings-mode][value=${mode}]`).first().isChecked(), 'the switch did not change');
      return (await p.locator('[data-nav]').evaluateAll((l) => [...new Set(l.map((a) => a.dataset.nav))])).join(', ');
    });
    const R = await import('file://' + path.resolve('web/one/routes.js')).catch(() => null);
    const pages = R ? R.sectionsFor(mode, { coach: true }).flatMap((s) => s.subs.map((b) => `${s.id}/${b.key}`)) : [];
    if (!pages.length) note(`8-${mode}-pages`, 'Read the list of pages', 'A list', false, 'no list');
    for (const at of pages)
      await step(`8-${mode}-${at.replace('/', '-')}`, `Opened ${at}`, 'It opens, no red', async () => {
        await p.goto(`${BASE}/setup#settings/${at}`);
        await sleep(1600);
        const where = new URL(p.url()).hash;
        const red = (await p.locator('.msg.err:visible, .pill.down:visible').allInnerTexts()).filter((x) => x.trim());
        const t = (await p.locator('main, #app').first().innerText()).replace(/\s+/g, ' ');
        must(!red.length, `red: ${red.join(' | ')}`);
        must(!/\bundefined\b|\[object Object\]|\bNaN\b/.test(t), `odd words: ${t.match(/.{40}(undefined|\[object Object\]|NaN).{40}/)?.[0]}`);
        must(t.length > 150, `almost empty: ${t}`);
        return `${where}: ${t.slice(0, 160)}`;
      });
  }
if (part === 'look') {
  await step('9-01-dark', 'Settings, Look: dark; reloaded', 'Dark, and it stays', async () => {
    await p.goto(`${BASE}/setup#settings/look`);
    await sleep(1200);
    await p.getByText(/^Dark$/).first().click();
    await sleep(600);
    await p.reload();
    await sleep(1500);
    must((await p.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'not dark after the reload');
  });
  await step('9-02-dark-os', 'The OS view in dark', 'Whole, and dark', os);
  await step('9-03-dark-classic', 'Classic in dark', 'Whole, and dark', async () => {
    await p.click('#back');
    await p.waitForSelector('#composer', { state: 'visible' });
    await sleep(2000);
  });
  await step('9-04-light', 'Settings, Look: light again', 'Light', async () => {
    await p.goto(`${BASE}/setup#settings/look`);
    await sleep(1200);
    await p.getByText(/^Light$/).first().click();
    await sleep(600);
    must((await p.evaluate(() => document.documentElement.dataset.theme)) === 'light', 'not light');
  });
  await step('9-05-backup', 'Updates & backup, Backup: made one', 'A file is saved', async () => {
    await p.evaluate(() => localStorage.setItem('kriya-settings-mode', 'express'));
    await p.goto(`${BASE}/setup#settings/updates/backup`);
    await p.reload();
    await sleep(1500);
    const [d] = await Promise.all([p.waitForEvent('download', { timeout: 30_000 }), p.locator('button[name=backup-export]').click()]);
    const f = path.join(STATE, 'backup.json');
    await d.saveAs(f);
    return `${d.suggestedFilename()}, ${fs.statSync(f).size} bytes, keys: ${Object.keys(JSON.parse(fs.readFileSync(f, 'utf8'))).join(', ')}`;
  });
  await step('9-06-model-switch', 'The chip with the model in Classic', 'A menu with the models', async () => {
    await p.goto(`${BASE}/universe`);
    await osReady(p);
    await p.click('#back');
    await p.waitForSelector('#composer', { state: 'visible' });
    // Kriya One has one chip for the engine and its model (#one-engine).
    await p.locator('#one-engine').click();
    const menu = p.locator('.one-menu:visible').first();
    await menu.waitFor();
    await sleep(1500);
    const rows = await menu.locator('[data-model]').count();
    must(rows > 0, `no model in the menu: ${await menu.innerText()}`);
    return `${rows} models: ${(await menu.innerText()).replace(/\s+/g, ' ').slice(0, 400)}`;
  });
}
if (part === 'away') {
  const { execFileSync } = await import('node:child_process');
  const ps = (...a) => execFileSync('pwsh', ['-NoProfile', '-File', ...a], { encoding: 'utf8', timeout: 100_000 }).trim();
  const native = (what) => ps('ci/click/native.ps1', what);
  const says = p.locator('.os-away');
  for (const [id, how, off, on] of [['frozen', 'Kriya’s server stands still', () => ps('ci/click/freeze.ps1', 'stop'), () => ps('ci/click/freeze.ps1', 'go')], ['ended', 'Kriya’s server was ended', () => native('stop'), () => native('start')]]) {
    await step(`10-1-${id}-before`, 'Opened the OS view', 'Whole, without the message', async () => {
      const r = await os();
      must(!(await says.count()), 'the message is there already');
      return r;
    });
    S.quiet.on = true; // requests that fail are what this is about
    await step(`10-2-${id}-message`, how, '“Kriya isn’t answering. I keep trying.” with Reload, after 20 to 30 s', async () => {
      const t = Date.now(), did = off();
      await says.waitFor({ state: 'visible', timeout: 60_000 });
      must(/isn.t answering/.test(await says.innerText()) && (await says.getByRole('button', { name: 'Reload' }).count()), await says.innerText());
      return `${did}; after ${Math.round((Date.now() - t) / 1000)} s: ${(await says.innerText()).replace(/\s+/g, ' ')}`;
    });
    await step(`10-3-${id}-stays`, 'Waited ten seconds more', 'The message stays', async () => (await sleep(10_000), must(await says.isVisible(), 'it went away although nothing answers')));
    await step(`10-4-${id}-back`, 'Kriya answers again', 'The message goes away by itself; the desktop is whole', async () => {
      const did = on();
      await says.waitFor({ state: 'detached', timeout: 40_000 });
      return `${did.slice(0, 200)}; ${await osReady(p)}`;
    });
    S.quiet.on = false;
  }
}
await S.end();
