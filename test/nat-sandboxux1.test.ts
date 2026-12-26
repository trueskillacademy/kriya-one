import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as panelAuth from '../server/panelauth.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('NAT-SANDBOXUX1: panelPage embeds a per-process boot id so the UI only shows "restarted" on a real restart', () => {
  assert.equal(typeof (panelAuth as any).BOOT_ID, 'string', 'BOOT_ID must be exported');
  const bootId = (panelAuth as any).BOOT_ID as string;
  assert.ok(bootId.length >= 8, 'BOOT_ID must be non-empty');

  const req: any = {
    headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
  };
  const page = panelAuth.panelPage(req, '<html><head><title>t</title></head><body></body></html>');
  assert.match(page.html, new RegExp(`<meta name="upa-boot" content="${bootId}">`), 'panelPage must include upa-boot meta');
});

test('NAT-SANDBOXUX1: sandbox UI shows "✓ Sandbox works" after Check again and restarted banner does not shift layout', () => {
  const sandboxSrc = fs.readFileSync(path.join(REPO, 'web/one/cards/sandbox.js'), 'utf8');
  assert.match(sandboxSrc, /✓ Sandbox works/, 'sandbox.js must show "✓ Sandbox works" after successful Check again');
  assert.match(sandboxSrc, /data-sandbox-ok/, 'sandbox.js must render a data-sandbox-ok confirmation element');

  const oneHtml = fs.readFileSync(path.join(REPO, 'web/one/page.css'), 'utf8'); // the page's styles (web/one.html links it)
  assert.match(oneHtml, /\.note\.renewed\s*\{[^}]*position:\s*fixed/, '.note.renewed must be position: fixed so it never shifts the page');
});
