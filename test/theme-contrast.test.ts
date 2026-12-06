import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { check, describe, PAIRS, ratio, THEMES, tokensFor } from './contrast-lib.ts';

// 0.4.14 UI2: every text / background token pair of every theme (Light, Dark, and both again as the OS's choice,
// High-contrast light, High-contrast dark) meets WCAG AA (4.5:1 text, 3:1 large text and controls); the high-contrast
// themes meet AAA (7:1 text). For every brand pack, read from its tokens.css over the panel's roles (web/style.css).

const REPO = path.resolve(import.meta.dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(REPO, p), 'utf8');
const PACKS = fs.readdirSync(path.join(REPO, 'brands')).filter((d) => fs.existsSync(path.join(REPO, 'brands', d, 'tokens.css')));
const sheets = (pack: string) => [read('web/style.css'), read(`brands/${pack}/tokens.css`)];

test('the WCAG ratio is right (known pairs)', () => {
  assert.equal(Math.round(ratio('#000000', '#ffffff') * 10) / 10, 21);
  assert.equal(Math.round(ratio('#777777', '#ffffff') * 100) / 100, 4.48);
  assert.equal(ratio('#ffffff', '#ffffff'), 1);
  // A translucent label is weaker than its colour: 75% grey on white.
  assert.ok(ratio('rgba(119,119,119,.75)', '#ffffff') < ratio('#777777', '#ffffff'));
});

for (const pack of PACKS) {
  for (const theme of THEMES) {
    test(`${pack} / ${theme}: every token pair meets ${theme.startsWith('hc-') ? 'AAA' : 'AA'}`, () => {
      const t = tokensFor(sheets(pack), theme);
      assert.ok(t['--ts-text'] && t['--ts-bg'], `${pack} / ${theme}: no text or background token`);
      const bad = check(t, theme);
      assert.deepEqual(bad.map(describe), []);
    });
  }
  test(`${pack}: the high-contrast themes differ from the plain ones`, () => {
    for (const [hc, plain] of [['hc-light', 'light'], ['hc-dark', 'dark']] as const) {
      assert.notEqual(tokensFor(sheets(pack), hc)['--ts-text-muted'], tokensFor(sheets(pack), plain)['--ts-text-muted'], `${pack}: ${hc}`);
    }
  });
  test(`${pack}: system-light is light and system-dark is dark`, () => {
    const s = sheets(pack);
    assert.equal(tokensFor(s, 'system-light')['--ts-bg'], tokensFor(s, 'light')['--ts-bg']);
    assert.equal(tokensFor(s, 'system-dark')['--ts-bg'], tokensFor(s, 'dark')['--ts-bg']);
  });
}

// The tool apps on the canvas (the phone's screen, the live browser) carry their own copy of the kriya tokens and
// follow the OS (light and dark only: a canvas frame can't see the panel's high contrast).
for (const copy of ['tools/android-device/app/brand-tokens.css', 'tools/web-browser/app/brand-tokens.css']) {
  test(`${copy}: every token pair meets AA in light and dark`, () => {
    for (const theme of ['light', 'dark', 'system-light', 'system-dark'] as const) assert.deepEqual(check(tokensFor([read(copy)], theme), theme).map(describe), []);
  });
}

test('the check fails on a deliberately bad pair', () => {
  // The kriya pack, with its muted text made a pale grey in the light theme and a dim blue link in the dark one.
  const bad = read('brands/kriya/tokens.css') + '\n:root[data-theme="light"] { --ts-text-muted: #AAB0BD; }\n:root[data-theme="dark"] { --ts-link: #1C3EBA; }\n';
  const light = check(tokensFor([read('web/style.css'), bad], 'light'), 'light');
  assert.ok(light.some((f) => f.fg === '--ts-text-muted' && f.bg === '--ts-bg'), light.map(describe).join('\n') || 'no failure found');
  const dark = check(tokensFor([read('web/style.css'), bad], 'dark'), 'dark');
  assert.ok(dark.some((f) => f.fg === '--ts-link' && f.bg === '--ts-surface'), dark.map(describe).join('\n') || 'no failure found');
  // And a pair at 4.5 in a plain theme is not enough for high contrast.
  assert.equal(check({ '--ts-text': '#767676', '--ts-bg': '#ffffff' }, 'hc-light', [{ fg: '--ts-text', bg: '--ts-bg', level: 'body', why: 'x' }]).length, 1);
  assert.equal(check({ '--ts-text': '#767676', '--ts-bg': '#ffffff' }, 'light', [{ fg: '--ts-text', bg: '--ts-bg', level: 'body', why: 'x' }]).length, 0);
});

test('every pair names tokens a pack defines', () => {
  const t = tokensFor(sheets('kriya'), 'light');
  const missing = [...new Set(PAIRS.flatMap((p) => [p.fg, p.bg]))].filter((n) => !(n in t));
  assert.deepEqual(missing, []);
});
