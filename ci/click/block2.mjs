// Block 2: the chat, in both views. Block 2v <save|after>: the vault before and after a restart.
import fs from 'node:fs';
import path from 'node:path';
import { BASE, must, note, OUT, sleep, start, STATE, until } from './lib.mjs';
import { kriyaForm, osReady, tell, windowShows } from './os.mjs';

const part = process.argv[2] ?? 'chat';
const S = await start();
const { step, page: p } = S;
const SECRET = 'S3cret-click-0516';

if (part === 'chat') {
  await step('2-01-os-chat', 'Typed “What is six times seven?” to Kriya in the OS view, Enter', 'The answer 42', async () => {
    await p.goto(`${BASE}/universe`);
    await osReady(p);
    return tell(p, 'What is six times seven? Number only.', { answer: /42/, ms: 180_000 });
  });
  await step('2-01b-side', 'Kriya’s window: Fix to the left', 'The whole conversation shows', async () => {
    await kriyaForm(p, 'left');
    const t = await p.locator('#kriya .k-log').innerText();
    must(/six times seven/.test(t) && /42/.test(t), t.slice(0, 300));
    return t.replace(/\s+/g, ' ').slice(0, 200);
  });
  await step('2-02-second-message', 'A job that takes a while, and a second message while she works', 'One answer that knows of both, or two answers', async () => {
    await tell(p, 'Please wait a moment, then reply with FIRST.');
    await sleep(6000);
    await tell(p, 'Also say SECOND.');
    return until('both words in the answers', async () => {
      const said = (await p.locator('#kriya .k-log .k-kri').allInnerTexts()).join(' | ');
      return /FIRST/.test(said) && /SECOND/.test(said) && said.slice(-300);
    }, 90_000);
  });
  await step('2-03-stop', 'A long answer, then Stop', 'She stops at once; NEVER is not said', async () => {
    await tell(p, 'Please count slowly.');
    await p.locator('#kriya .k-ask .stop').waitFor({ state: 'visible', timeout: 20_000 });
    await sleep(5000);
    await p.locator('#kriya .k-ask .stop').click();
    await p.locator('#kriya .k-ask .stop').waitFor({ state: 'hidden', timeout: 15_000 });
    await sleep(3000);
    const t = await p.locator('#kriya .k-log').innerText();
    must(!/NEVER/.test(t), 'the answer went on');
    return t.slice(-250);
  });
  await step('2-04-after-stop', 'Another question after Stop', 'She answers as before', async () => tell(p, 'What did I ask first?', { answer: /six times seven is/, ms: 60_000 }));
  await step('2-05-attach', 'The paper clip, a small text file, a question about it', 'She reads the file', async () => {
    const f = path.join(STATE, 'click-note.txt');
    fs.writeFileSync(f, 'The note says: blue elephant.\n');
    const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.locator('#kriya .k-clip').click()]);
    await chooser.setFiles(f);
    await p.locator('#kriya .k-ask .attachments > *').first().waitFor();
    return tell(p, 'Please read the attached file.', { answer: /blue elephant/, ms: 90_000, send: 'button' });
  });
  await step('2-06-approval', 'Asked for something that needs a yes, pressed the yes button on the card', 'A card with the question; after the yes it is gone', async () => {
    await tell(p, 'Please ask me for an approval.');
    const yes = p.locator('[data-w=approvals] [data-act=yes]').first();
    await yes.waitFor({ state: 'visible', timeout: 60_000 });
    const card = await p.locator('[data-w=approvals]').innerText();
    await p.screenshot({ path: path.join(OUT, 'shots', '2-06-approval-card.png') });
    await sleep(1000);
    await yes.click();
    await yes.waitFor({ state: 'detached', timeout: 20_000 });
    return `card: ${card.replace(/\s+/g, ' ')}; after: ${(await p.locator('[data-w=approvals]').innerText()).replace(/\s+/g, ' ')}`;
  });
  await step('2-07-classic-chat', 'Switch to Classic, asked there, pressed Send', 'The same conversation, and the answer 42', async () => {
    await p.click('#back');
    await p.waitForURL((u) => u.pathname === '/');
    await p.waitForSelector('#composer', { state: 'visible' });
    await until('the earlier messages', async () => /blue elephant/.test(await p.innerText('#messages')));
    return tell(p, 'Again: what is six times seven?', { answer: /42/, ms: 90_000, send: 'button' });
  });
}
if (part === 'ask')
  await step('3-03-chat', 'Asked Kriya something', 'The answer 42', async () => {
    await p.goto(`${BASE}/universe`);
    await osReady(p);
    return tell(p, 'What is six times seven? Number only.', { answer: /42/, ms: 180_000 });
  });
if (part === 'browse')
  await step(process.argv[3] ?? '2-20-browse', 'Asked Kriya to open a page in her browser', 'The page’s text', async () => {
    await p.goto(`${BASE}/universe`);
    await osReady(p);
    return tell(p, 'Please open the example page.', { answer: /Example Domain/, ms: 240_000 });
  });
if (part === 'updated')
  await step(`2-${process.argv[3]}-still-there`, `Opened Kriya after ${process.argv[4]}`, 'The OS view, the old conversation, and she answers', async () => {
    await p.goto(`${BASE}/universe`);
    if (new URL(p.url()).pathname === '/login') {
      await p.click('input[name=password]');
      await p.keyboard.type(fs.readFileSync(path.join(STATE, 'pw'), 'utf8'));
      await p.keyboard.press('Enter');
      await p.waitForURL((u) => u.pathname === '/universe');
    }
    const r = await osReady(p);
    return `${await tell(p, 'What did I ask first?', { answer: /six times seven is/, ms: 200_000 })}; ${r}`;
  });
if (part === 'vault-save')
  await step('2-10-vault-save', 'Settings, Saved website logins: typed a new entry, Save', 'It is saved; the value is not shown', async () => {
    await p.goto(`${BASE}/setup#settings/shield/vault`);
    await p.locator('button[name=new-entry]').first().click();
    const form = p.locator('.vtop').filter({ has: p.locator('input[name=field-value]') }).first();
    await form.locator('input[name=name]').click();
    await p.keyboard.type('Click shop');
    await form.locator('input[name=domains]').click();
    await p.keyboard.type('shop.example.com');
    await form.locator('input[name=field-value]').nth(0).click();
    await p.keyboard.type('click-user');
    await form.locator('input[name=field-value]').nth(1).click();
    await p.keyboard.type(SECRET);
    await p.locator('button[name=save-entry]').click();
    await p.getByText('Saved Click shop').first().waitFor({ timeout: 40_000 });
    must(!(await p.innerText('body')).includes(SECRET), 'the value is on the page');
    return await p.getByText('Saved Click shop').first().innerText();
  });
if (part === 'vault-after')
  await step('2-11-vault-after-restart', 'Kriya restarted; opened Saved website logins again', 'The entry is there, no error', async () => {
    await p.goto(`${BASE}/setup#settings/shield/vault`);
    await p.getByText('1 login', { exact: true }).first().waitFor({ timeout: 40_000 }); // the names are folded away under “Manage logins”
    const red = (await p.locator('.msg.err:visible').allInnerTexts()).filter(Boolean);
    must(!red.length, `red: ${red.join(' | ')}`);
    return (await p.locator('.vtop, [data-card=vault]').first().innerText()).replace(/\s+/g, ' ').slice(0, 300);
  });
if (part === 'voice')
  await step('2-30-voice-page', 'Settings, Voice', 'It names the graphics chip of this computer; no red', async () => {
    await p.goto(`${BASE}/setup#settings/voice`);
    await sleep(9000);
    const t = (await p.innerText('body')).replace(/\s+/g, ' ');
    const red = (await p.locator('.msg.err:visible').allInnerTexts()).filter(Boolean);
    must(!red.length, `red: ${red.join(' | ')}`);
    const chips = fs.readFileSync(path.join(STATE, 'chip.txt'), 'utf8').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    must(chips.length && chips.some((c) => t.includes(c)), `Windows says ${chips.join(', ') || 'nothing'}; the page does not name it: ${t.slice(0, 1000)}`);
    return t.slice(0, 850);
  });
// Data made by hand before an update, and looked for after it: 0.5.14's own chat does not start on Windows.
const signIn = async () => {
  await p.goto(`${BASE}/universe`);
  if (new URL(p.url()).pathname !== '/login') return 'still signed in';
  await p.click('input[name=password]');
  await p.keyboard.type(fs.readFileSync(path.join(STATE, 'pw'), 'utf8'));
  await p.keyboard.press('Enter');
  await p.waitForURL((u) => u.pathname === '/universe');
  return 'signed in with the old password';
};
const SCENE = path.join(STATE, 'scene.txt');
if (part === 'data-save')
  await step('3-04-wallpaper', 'Right click, Change wallpaper, the third one', 'The desktop has it', async () => {
    await p.goto(`${BASE}/universe`);
    await osReady(p);
    await p.mouse.click(620, 700, { button: 'right' });
    await p.getByRole('menuitem', { name: 'Change wallpaper' }).click();
    await p.locator('.wall-b').nth(2).click();
    await sleep(1500);
    const a = await p.getAttribute('#area', 'data-scene');
    must(a && a !== 'valley', `it is ${a}`);
    fs.writeFileSync(SCENE, a);
    return a;
  });
if (part === 'data-after') {
  const at = process.argv[3];
  await step(`${at}-desktop`, `Opened Kriya after ${process.argv[4]}`, 'The OS view, whole, with the wallpaper chosen before', async () => {
    const how = await signIn();
    const r = await osReady(p);
    const a = await p.getAttribute('#area', 'data-scene');
    must(a === fs.readFileSync(SCENE, 'utf8'), `wallpaper ${a}, before ${fs.readFileSync(SCENE, 'utf8')}`);
    return `${how}; wallpaper ${a}; ${r}`;
  });
  await step(`${at}-vault`, 'Opened Saved website logins', 'The entry saved before is there, no error', async () => {
    await p.goto(`${BASE}/setup#settings/shield/vault`);
    await p.getByText('1 login', { exact: true }).first().waitFor({ timeout: 40_000 }); // the names are folded away under “Manage logins”
    const red = (await p.locator('.msg.err:visible').allInnerTexts()).filter(Boolean);
    must(!red.length, `red: ${red.join(' | ')}`);
  });
}
if (part === 'browse-hand')
  await step(process.argv[3], 'Opened the Web Browser from the bar, typed https://example.com, Enter', 'The page shows in the window; the browser’s helper runs', async () => {
    await p.goto(`${BASE}/universe`);
    await osReady(p);
    await p.click('#dock [data-id="tool:web-browser"]');
    await windowShows(p, 'tool:web-browser', 60_000);
    const f = p.locator('#win-tool-web-browser iframe').first().contentFrame();
    await sleep(6000);
    await f.locator('#url').click();
    await p.keyboard.press('Control+A');
    await p.keyboard.type('https://example.com');
    await p.keyboard.press('Enter');
    const { execFileSync } = await import('node:child_process');
    return until('the page is open and the helper runs', async () => {
      const url = await f.locator('#url').inputValue();
      const helper = execFileSync('pwsh', ['-NoProfile', '-Command', "@(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object CommandLine -match 'browserd|guard\\.mjs').ProcessId -join ','"], { encoding: 'utf8' }).trim();
      const text = (await f.locator('body').innerText()).replace(/\s+/g, ' ');
      return /example\.com/.test(url) && /Example Domain/.test(text + (await f.locator('body').innerHTML())) && helper && `${url}; helper process ${helper}; ${text.slice(0, 200)}`;
    }, 60_000, 2000);
  });
const slow = S.seen.map((x) => Number(x.match(/after (\d+) s\)/)?.[1])).filter((n) => n >= 0);
if (slow.length) note(`2-09-quick-${[part, process.argv[3]].filter(Boolean).join('-')}`, `Measured how long the answers of “${part}” took`, 'Each within 60 s: the model stand-in answers at once', Math.max(...slow) < 60, `${slow.join(', ')} s`);
await S.end();
