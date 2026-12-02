import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';

// S1 (0.4.7): desktop_type into a page of Kriya's own Chrome on a desk (host/desk_web.go web_type) runs the fixed
// scripts of host/assets/desk_web.json, then CDP Input.insertText. Here the same scripts and the same insertText
// (Playwright's keyboard.insertText) in headless Chromium: a single-line field's text is replaced by default; a text
// area or a contenteditable document never is: the text goes in at its caret (at the end when it wasn't focused);
// replace: true still replaces, replace: false never does.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const WEB = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'host', 'assets', 'desk_web.json'), 'utf8'));
let browser: Browser;
let page: Page;

before(async () => {
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME || undefined });
  page = await browser.newPage();
});
after(async () => browser?.close());

const HTML = `<!doctype html><title>t</title>
<input aria-label="Subject" value="old subject">
<textarea aria-label="Notes">first line
second line</textarea>
<div contenteditable="true" role="textbox" aria-label="Letter"><p>Dear team,</p><p>Thanks.</p></div>
<div role="textbox" aria-multiline="true" contenteditable="true" aria-label="Chat">hello</div>`;

async function fresh() {
  await page.setContent(HTML);
  const r = await page.evaluate(`${WEB.elements}(${JSON.stringify({ max: 150 })})`) as any;
  return r;
}

/** As web_type does: the focus script for [n] (by its name), then insertText. */
async function type(list: any, name: string, text: string, replace: boolean | 'auto' = 'auto') {
  const i = list.rows.findIndex((x: any) => x.name === name);
  assert.ok(i >= 0, `${name} in ${JSON.stringify(list.rows.map((x: any) => x.name))}`);
  const row = list.rows[i];
  const r = await page.evaluate(`${WEB.focus}(${JSON.stringify({ n: i + 1, gen: list.gen, role: row.role, name: row.name, replace })})`) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  await page.keyboard.insertText(text);
  return r.mode;
}

const values = () => page.evaluate(() => ({
  subject: (document.querySelector('input') as HTMLInputElement).value,
  notes: (document.querySelector('textarea') as HTMLTextAreaElement).value,
  letter: (document.querySelector('[aria-label=Letter]') as HTMLElement).innerText.replace(/\n+/g, '|'),
  chat: (document.querySelector('[aria-label=Chat]') as HTMLElement).innerText,
}));

test('by default: a single-line field is replaced; a text area and a document get the text at the end, nothing lost', async () => {
  const l = await fresh();
  assert.equal(await type(l, 'Subject', 'new subject'), 'replace');
  assert.equal(await type(l, 'Notes', ' (added)'), 'append');
  assert.equal(await type(l, 'Letter', ' See you.'), 'append');
  assert.equal(await type(l, 'Chat', ' world'), 'append');
  const v = await values();
  assert.equal(v.subject, 'new subject');
  assert.equal(v.notes, 'first line\nsecond line (added)');
  assert.equal(v.letter, 'Dear team,|Thanks. See you.');
  assert.equal(v.chat, 'hello world');
});

test('already focused: in at the caret, where the user left it', async () => {
  const l = await fresh();
  await page.evaluate(() => {
    const t = document.querySelector('textarea') as HTMLTextAreaElement;
    t.focus();
    t.setSelectionRange(5, 5); // after "first"
  });
  assert.equal(await type(l, 'Notes', '!'), 'caret');
  assert.equal((await values()).notes, 'first! line\nsecond line');
});

test('replace: true replaces even a text area; replace: false keeps a single-line field', async () => {
  const l = await fresh();
  assert.equal(await type(l, 'Notes', 'all new', true), 'replace');
  assert.equal(await type(l, 'Subject', ' (2)', false), 'append');
  const v = await values();
  assert.equal(v.notes, 'all new');
  assert.equal(v.subject, 'old subject (2)');
});
