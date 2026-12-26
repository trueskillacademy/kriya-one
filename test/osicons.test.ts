import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// Every tool that comes with Kriya and has a page stands on the OS view's desktop with a drawing of its own, not a letter.

test('each built-in tool with an app has a drawn icon; an unknown one gets its letter', async () => {
  const { iconSrc, toolIcon } = await import('../web/universe/icons.js' as string);
  const root = path.resolve(import.meta.dirname, '..', 'tools');
  const seen = new Set<string>();
  for (const slug of fs.readdirSync(root)) {
    const f = path.join(root, slug, 'manifest.json');
    if (!fs.existsSync(f)) continue;
    const m = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!m.app) continue;
    const icon = toolIcon(slug, m.name);
    assert.doesNotMatch(icon, /^app:/, `${slug} shows only a letter`);
    const svg = decodeURIComponent(iconSrc(icon));
    assert.match(svg, /^data:image\/svg\+xml,<svg [^]*<\/svg>$/);
    assert.doesNotMatch(svg, /<text/, slug);
    seen.add(icon);
  }
  for (const i of ['mail', 'code', 'phone', 'download']) assert.ok(seen.has(i), i);
  assert.match(toolIcon('stock-list', 'Stock list'), /^app:S:/);
  assert.match(toolIcon('mailbox-counter', 'Mailbox counter'), /^app:M:/);
});
