// Block 1: the first start, the OS view and Classic.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BASE, MODEL, must, sleep, start, STATE } from './lib.mjs';
import { dockApps, osReady, windowShows } from './os.mjs';

const PW = path.join(STATE, 'pw');
if (!fs.existsSync(PW)) fs.writeFileSync(PW, `click-${crypto.randomBytes(9).toString('base64url')}`);
const pw = fs.readFileSync(PW, 'utf8');
const S = await start({ signedIn: false });
const { page: p } = S;
// `setup`: only as far as the OS view, for the released version that is updated afterwards.
const only = process.argv[2] === 'setup';
const step = (id, ...a) => S.step(only ? `3-02-${id}` : id, ...a);

await step('1-01-setup-page', 'Opened Kriya on a clean computer', 'The set-up page asks for a password', async () => {
  await p.goto(BASE + '/', { timeout: 60_000 });
  await p.waitForSelector('input[name=password2]', { timeout: 30_000 });
  return `${new URL(p.url()).pathname}: ${await p.innerText('h1')}`;
});
const old = await S.ctx.browser().newContext({ viewport: { width: 1280, height: 800 } }).then((c) => c.newPage());
await old.goto(BASE + '/').catch(() => {});
await step('1-02-password-differs', 'Typed two different passwords, pressed Continue', 'It says that they do not match; nothing is set', async () => {
  await p.click('input[name=password]');
  await p.keyboard.type(pw);
  await p.click('input[name=password2]');
  await p.keyboard.type('another one');
  await p.getByRole('button', { name: 'Continue' }).click();
  return await p.locator('.msg.err').first().innerText();
});
await step('1-03-password', 'Typed the password twice, pressed Continue', 'The provider step', async () => {
  await p.fill('input[name=password2]', '');
  await p.click('input[name=password2]');
  await p.keyboard.type(pw);
  await p.getByRole('button', { name: 'Continue' }).click();
  await p.waitForSelector('[data-native-providers], [data-native-detected]', { timeout: 90_000 });
  return (await p.innerText('#app, main')).slice(0, 400);
});
await step('1-04-claude-code-there', 'Waited while Kriya fetches Claude Code by itself', 'The Claude card offers its sign-in', async () => {
  await p.waitForSelector('[data-act="native-signin-claude"]', { timeout: 300_000 });
  return (await p.innerText('[data-provider=claude]')).slice(0, 300);
});
await step('1-05-local-model', 'More AI providers, typed the address and the name of the stand-in model, Connect local AI', 'Connected', async () => {
  const more = p.locator('[data-more-providers] > summary, [data-switch-provider] > summary').first();
  await more.click();
  await p.click('input[name=native-local-url]');
  await p.keyboard.type(MODEL);
  await p.click('input[name=native-local-model]');
  await p.keyboard.type('click-small');
  await p.getByRole('button', { name: 'Connect local AI' }).click();
  await p.waitForSelector('[data-detected-provider=local]', { timeout: 60_000 });
  return (await p.innerText('[data-native-detected]')).slice(0, 300);
});
await step('1-06-start-using', 'Start using Kriya', 'The voice is set up, with a way to skip it', async () => {
  await p.click('[data-act=native-finish]');
  await p.waitForSelector('[data-native-finishing]', { timeout: 40_000 });
  await sleep(4000);
  return (await p.innerText('[data-native-finishing]')).slice(0, 400);
});
await step('1-07-os-view-opens', 'Skip for now, or Open Chat when the voice could not be set up', 'The OS view: icons, widgets, the bar and Kriya’s window', async () => {
  await p.locator('[data-act=native-skip-voice]:visible, [data-act=native-enter-chat]:visible, [data-act=native-open-chat]:visible').first().click();
  await p.waitForURL((u) => u.pathname === '/universe', { timeout: 30_000 });
  return osReady(p);
});
await S.keep();
if (only) {
  await S.end();
  process.exit();
}
await step('1-08-old-window', 'The window that was open before the password was set: reloaded it', 'It asks for the sign-in, no error', async (q) => {
  await q.reload();
  await q.waitForSelector('input[name=password]');
  must(!(await q.locator('input[name=password2]').count()), 'it offers to set a password again');
  return `${new URL(q.url()).pathname}: ${await q.innerText('main')}`;
}, { page: old });
await step('1-09-wrong-password', 'Typed a wrong password there, Sign in', 'It is refused in words', async (q) => {
  await q.click('input[name=password]');
  await q.keyboard.type('wrong-password');
  await q.keyboard.press('Enter');
  await q.waitForSelector('.err');
  return await q.innerText('main');
}, { page: old });
await step('1-10-right-password', 'Typed the right password, Sign in', 'The OS view', async (q) => {
  await q.click('input[name=password]');
  await q.keyboard.type(pw);
  await q.getByRole('button', { name: 'Sign in' }).click();
  await q.waitForURL((u) => u.pathname === '/universe', { timeout: 20_000 });
  return osReady(q);
}, { page: old });
await step('1-11-use-it-here', 'The first window again', 'It says that the OS view is open elsewhere; “Use it here” brings it back', async () => {
  await p.waitForSelector('#gone:not([hidden])', { timeout: 15_000 });
  await p.click('#gone-here');
  await p.waitForLoadState('load');
  return osReady(p);
});
await old.context().close();
await step('1-12-reload', 'Reloaded the OS view', 'The same desktop', async () => (await p.reload(), osReady(p)));

await step('1-13-apps', 'Looked at the bar', 'The built-in apps', async () => {
  const l = await dockApps(p);
  if (!l.length) throw new Error('no app in the bar');
  return l.map((a) => `${a.id}=${a.name}`).join(', ');
});
for (const a of await dockApps(p).catch(() => [])) {
  await step(`1-14-open-${a.id.replace(/\W/g, '-')}`, `Pressed ${a.name} in the bar`, 'Its window opens with something in it', async () => {
    await p.click(`#dock [data-id="${a.id}"]`);
    return windowShows(p, a.id).then(async (r) => (await sleep(900), r));
  });
  await step(`1-15-close-${a.id.replace(/\W/g, '-')}`, `Closed ${a.name} with its X`, 'The window is gone', async () => {
    await p.locator(`#win-${a.id.replace(':', '-')} [data-win=close]`).click();
    await p.waitForFunction((id) => !document.querySelector(`#win-${id}:not(.off)`), a.id.replace(':', '-'));
  }, { shot: false });
}
await step('1-16-classic', 'Switch to Classic', 'Classic: the chat, the canvas and the bar at the top', async () => {
  await p.click('#back');
  await p.waitForURL((u) => u.pathname === '/');
  await p.waitForSelector('#composer', { state: 'visible' });
  await p.waitForSelector('#btn-universe', { state: 'visible' });
  await sleep(2500);
  return (await p.innerText('body')).replace(/\s+/g, ' ').slice(0, 400);
});
await step('1-17-back-to-os', 'Pressed the OS view’s button in Classic', 'The OS view again, whole', async () => {
  await p.click('#btn-universe');
  await p.waitForURL((u) => u.pathname === '/universe');
  return osReady(p);
});
await S.end();
