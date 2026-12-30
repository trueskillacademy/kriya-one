import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { writePng } from '../server/osnewappicon.ts';
import { launchChromium, needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// The tick "AI agents can use this app" in Add New App, from the form to what the builder is told and what Kriya checks.
// The builder is played. NEWAPP_SHOTS=<folder> keeps pictures.

const icon = { glyph: 'box', colour: 'sea', png: `data:image/png;base64,${writePng({ size: 256, data: Buffer.alloc(256 * 256 * 4, 200) }).toString('base64')}` };
const VERBS = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'webapp-agents', 'app', 'agents', 'verbs.mjs'), 'utf8');
const LIST = 'A shared list for our club. Everybody signs in with Google and sees the same entries.';
const SHOTS = process.env.NEWAPP_SHOTS;

let f: Awaited<ReturnType<typeof fakeNewApp>>;
before(async () => void (f = await fakeNewApp({ home: tmpDir('newapp-agents') })));
after(() => f?.close());
const add = async (o: object) => {
  const r = await f.call('create', { kind: 'web', name: 'Club list', want: LIST, icon, ...o });
  assert.equal(r.status, 200, JSON.stringify(r));
  return r.app.id as string;
};
const verbs = (t: string) => fs.writeFileSync(path.join(f.job.last().a.folder, 'agents', 'verbs.mjs'), t);

describe('the tick: record, builder, check', () => {
  test('without it: nothing in the record, the folder or the brief', async () => {
    const id = await add({ name: 'Plain list' });
    const a = await f.until(id, 'building', 'asking');
    assert.equal(a.agents, undefined);
    if (a.state === 'asking') return void (await f.call('stop', { id }));
    assert.doesNotMatch(f.job.last().a.approach, /agents/i);
    assert.equal('agents' in f.publish.getApp('plain-list')!, false);
    assert.ok(!fs.existsSync(path.join(f.job.last().a.folder, 'agents')));
    await f.call('stop', { id });
  });
  test('only for the web app', async () => {
    const id = await add({ kind: 'desk', name: 'Desk list', agents: true });
    assert.equal((await f.until(id, 'building')).agents, undefined);
    await f.call('stop', { id });
  });
  test('with it: Firestore and sign-in, in app.json; one brief for the app and its verbs; the example is not enough', async () => {
    const id = await add({ agents: true });
    const a = await f.until(id, 'building');
    assert.equal(a.agents, true);
    const rec = f.publish.getApp('club-list')!;
    assert.deepEqual([rec.stack, rec.tier, rec.agents, rec.wizard!.answers.data, rec.wizard!.answers.signIn], ['web-firestore-auth', 'T2', {}, 'shared', 'google']);
    const { folder, approach } = f.job.last().a;
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'app.json'), 'utf8')).agents, {});
    for (const t of [/agents\/verbs\.mjs/, /the same data, the same rights/, /show, read, add, change/, /Delete only where people can delete too/, /firestore\.rules, not in the verbs/, /oauth\/access/, /strict firestore\.rules/]) assert.match(approach, t);
    for (const file of ['README.md', 'check.mjs', 'index.mjs', 'server/oauth.mjs', 'verbs.mjs']) assert.ok(fs.existsSync(path.join(folder, 'agents', file)), file);
    f.job.good();
    f.job.end('done');
    await f.until(id, 'building'); // sent back
    for (let i = 0; i < 100 && !/still the example/.test(f.job.last().a.task); i++) await new Promise((r) => setTimeout(r, 30));
    assert.match(f.job.last().a.task, /still the example/);
    assert.match(f.job.last().a.approach, /agents\/verbs\.mjs/, 'another try is told the same');
    verbs(VERBS);
    f.job.end('done');
    await f.until(id, 'ready');
    assert.match(f.jobs.at(-1)!.a.approach, /AI agents use this app too/);
  });
  test('verbs that can’t be read or do more than they may: back to the builder, then said', async () => {
    const id = await add({ name: 'Bad list', agents: true });
    await f.until(id, 'building');
    for (const [t, why] of [['export const verbs = {{', /can't be read: SyntaxError/], [`${VERBS}\nfetch('https://x.example')`, /uses ..fetch/]] as const) {
      const n = f.jobs.length;
      f.job.good();
      verbs(t);
      f.job.end('done');
      for (let i = 0; i < 200 && f.jobs.length === n; i++) await new Promise((r) => setTimeout(r, 30));
      assert.match(f.job.last().a.task, why);
    }
    verbs('');
    f.job.end('done');
    assert.match((await f.until(id, 'failed')).why, /AI agents can’t use it yet: .*missing/);
    await f.call('retry', { id });
    await f.until(id, 'building');
    assert.match(f.job.last().a.approach, /agents\/verbs\.mjs/, 'the tick is still known');
    assert.equal(fs.readFileSync(path.join(f.job.last().a.folder, 'agents', 'verbs.mjs'), 'utf8'), '', 'and what was written stays');
    await f.call('stop', { id });
  });
  test('the description says something else: the wizard asks, offers only what will do, says why; the page can’t untick it', async () => {
    const id = await add({ name: 'My diary', want: 'A diary. Only on this device, in the browser, no sign-in.', agents: true });
    const a = await f.until(id, 'asking');
    const item = f.store.state.canvas.items.find((i: any) => i.id === a.open.tab) as any;
    f.canvas.setState(item.id, { kind: 'app-wizard', phase: 'accepted', appId: 'my-diary', title: 'My diary', answers: { audience: 'only-me', data: 'browser', signIn: 'no' }, chosenStack: 'web-firestore-auth', agents: false }, 'ui');
    await f.until(id, 'building');
    assert.deepEqual([f.publish.getApp('my-diary')!.stack, f.publish.getApp('my-diary')!.agents], ['web-firestore-auth', {}]);
    await f.call('stop', { id });
  });
});

describe('the tick: what the person sees', { skip: needsChromium }, () => {
  let b: Browser;
  const errors: string[] = [];
  before(async () => void (b = await launchChromium()));
  after(() => b?.close());
  const shot = async (p: Page, n: string) => void (SHOTS && (await p.screenshot({ path: path.join(SHOTS, `${n}.png`) })));
  // The switch in the position the test is about, whatever ships.
  const offered = (p: Page, on: boolean) =>
    p.route('**/help/offered.js', async (r) => {
      const body = (await (await r.fetch()).text()).replace(/export const OFFERED = (true|false);/, `export const OFFERED = ${on};`);
      assert.ok(body.includes(`OFFERED = ${on};`));
      await r.fulfill({ contentType: 'text/javascript', body });
    });
  for (const [theme, size] of [['light', { width: 1280, height: 900 }], ['dark', { width: 390, height: 844 }], ['dark', { width: 1280, height: 900 }], ['light', { width: 390, height: 844 }]] as const)
    test(`the form, ${theme}, ${size.width}: off at first, only for the web app, kept when the form is closed, sent`, async () => {
      const p = await b.newPage({ viewport: size, reducedMotion: 'reduce', colorScheme: theme });
      p.setDefaultTimeout(8000);
      p.on('pageerror', (e) => errors.push(e.message));
      await offered(p, true);
      await p.goto(`${f.url}/?theme=${theme}`);
      await p.waitForFunction('window.deskReady');
      const open = async (kind: RegExp) => {
        await p.mouse.click(size.width - 60, size.height - 120, { button: 'right' });
        await p.getByRole('button', { name: 'Add New App' }).click();
        await p.getByRole('button', { name: kind }).click();
      };
      // Every dialog: a step that was replaced stands beside the new one until the browser has told it that it is closed.
      const gone = () => p.waitForFunction(() => !document.querySelector('dialog'));
      const box = p.getByLabel(/AI agents can use this app \(MCP\)/);
      await open(/Kriya desktop app/);
      await p.getByLabel('What should it do?').waitFor();
      assert.equal(await box.count(), 0);
      await p.keyboard.press('Escape');
      await gone();
      await open(/Publishable web app/);
      assert.equal(await box.isChecked(), false);
      await p.getByText('People sign in and agree first. Going online then needs Google’s pay-as-you-go plan.').waitFor();
      await box.focus();
      await p.keyboard.press('Space');
      await p.getByLabel('What should it do?').fill(LIST);
      await p.keyboard.press('Escape');
      await gone();
      await open(/Publishable web app/);
      assert.equal(await box.isChecked(), true, 'still ticked');
      const name = `List ${theme} ${size.width}`;
      await p.getByLabel('Name', { exact: true }).fill(name);
      await box.scrollIntoViewIfNeeded();
      assert.ok(await p.evaluate(() => [...document.querySelectorAll('dialog, .na')].every((e) => e.scrollWidth <= e.clientWidth + 1)), 'nothing sticks out');
      await shot(p, `form-${theme}-${size.width}`);
      const n = f.jobs.length;
      await p.getByRole('button', { name: 'Build it' }).click();
      for (let i = 0; i < 100 && f.jobs.length === n; i++) await new Promise((r) => setTimeout(r, 30));
      assert.equal(f.publish.getApp(path.basename(f.job.last().a.folder))!.agents !== undefined, true);
      assert.deepEqual(errors, []);
      await p.close();
    });
  test('not offered: no tick in the form, and an app that has it goes on', async () => {
    const id = await add({ name: 'Had it before', agents: true });
    await f.until(id, 'building');
    const p = await b.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    p.setDefaultTimeout(8000);
    p.on('pageerror', (e) => errors.push(e.message));
    await offered(p, false);
    await p.goto(`${f.url}/`);
    await p.waitForFunction('window.deskReady');
    await p.mouse.click(1200, 780, { button: 'right' });
    await p.getByRole('button', { name: 'Add New App' }).click();
    await p.getByRole('button', { name: /Publishable web app/ }).click();
    await p.getByLabel('What should it do?').fill(LIST);
    assert.equal(await p.getByText(/AI agents/).count(), 0);
    await p.getByLabel('Name', { exact: true }).fill('No agents here');
    await p.getByRole('button', { name: 'Build it' }).click();
    for (let i = 0; i < 100 && !f.publish.getApp('no-agents-here') && !(await f.call('list')).apps.some((a: any) => a.name === 'No agents here'); i++) await new Promise((r) => setTimeout(r, 30));
    assert.equal((await f.call('list')).apps.find((a: any) => a.name === 'No agents here').agents, undefined);
    await f.call('stop', { id });
    await f.call('retry', { id });
    assert.equal((await f.until(id, 'building')).agents, true);
    assert.match(f.job.last().a.approach, /agents\/verbs\.mjs/);
    await f.call('stop', { id });
    assert.deepEqual(errors, []);
    await p.close();
  });
  test('the wizard’s page: one way, and why', async () => {
    const { renderAppWizardHtml } = await import('../server/publishwizard.ts');
    const { analyzeAppDescription } = await import('../server/publishrules.ts');
    for (const [scheme, width] of [['light', 1280], ['dark', 390]] as const) {
      const p = await b.newPage({ viewport: { width, height: 900 }, colorScheme: scheme });
      p.on('pageerror', (e) => errors.push(e.message));
      await p.setContent(renderAppWizardHtml({ appId: 'diary', title: 'My diary', analysis: analyzeAppDescription('A diary. Only on this device, in the browser.'), providerConnected: true, defaultProjectId: 'demo-list-app', agents: true }));
      await p.locator('[data-proposed-stack="web-firestore-auth"]').waitFor();
      assert.match((await p.locator('[data-proposal-reason]').textContent())!, /AI agents are to use this app too.*pay-as-you-go plan \(Blaze\)/s);
      assert.equal(await p.locator('fieldset[data-question="data"], fieldset[data-question="signIn"]').count(), 0);
      const cost = await p.locator('[data-proposal-cost]').innerText();
      assert.match(cost, /Blaze \(pay-as-you-go\) once online.*budget alert/s);
      assert.doesNotMatch(cost, /no credit card|NO server/i);
      assert.doesNotMatch(await p.locator('#questions-card').innerText(), /localStorage|Per-device/, 'nothing that says otherwise');
      assert.deepEqual(errors, []);
      await p.locator('[data-proposed-stack]').scrollIntoViewIfNeeded();
      await shot(p, `wizard-${scheme}-${width}`);
      await p.close();
    }
  });
});
