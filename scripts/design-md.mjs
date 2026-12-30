#!/usr/bin/env node
// DS1 · Generate or verify root DESIGN.md from brands/kriya/tokens.css (Google Labs DESIGN.md format, version: alpha).
// brands/kriya/tokens.css stays the single source of truth; `--check` fails whenever DESIGN.md differs from it.
//   node scripts/design-md.mjs --write [--tokens PATH] [--out PATH]
//   node scripts/design-md.mjs --check [--tokens PATH] [--out PATH]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : fallback;
}

/** Parse CSS custom properties per selector block from brands/kriya/tokens.css. */
function parseTokensCss(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const sections = { base: {}, light: {}, dark: {}, hcLight: {}, hcDark: {} };
  let i = 0;
  while (i < clean.length) {
    const open = clean.indexOf('{', i);
    if (open < 0) break;
    let depth = 1;
    let j = open + 1;
    for (; j < clean.length && depth; j++) {
      if (clean[j] === '{') depth++;
      else if (clean[j] === '}') depth--;
    }
    const sel = clean.slice(i, open).trim();
    const body = clean.slice(open + 1, j - 1);
    i = j;
    if (sel.startsWith('@media')) continue; // explicit :root[data-theme="dark"] has the exact same dark tokens
    const vars = {};
    for (const m of body.matchAll(/(--ts-[\w-]+)\s*:\s*([^;]+);/g)) vars[m[1]] = m[2].trim();
    if (!Object.keys(vars).length) continue;
    const norm = sel.replace(/\s+/g, ' ');
    if (norm === ':root') Object.assign(sections.base, vars);
    else if (norm.includes('[data-theme="light"]') && norm.includes('[data-contrast="more"]')) Object.assign(sections.hcLight, vars);
    else if (norm.includes('[data-theme="dark"]') && norm.includes('[data-contrast="more"]')) Object.assign(sections.hcDark, vars);
    else if (norm.includes('[data-theme="light"]')) Object.assign(sections.light, vars);
    else if (norm.includes('[data-theme="dark"]')) Object.assign(sections.dark, vars);
  }
  return sections;
}

const yamlStr = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function pick(obj, prefix) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
  }
  return out;
}

function renderColorGroup(name, entries, indent = '  ') {
  const lines = [`${indent}${name}:`];
  for (const [k, v] of Object.entries(entries)) lines.push(`${indent}  ${k}: ${yamlStr(v)}`);
  return lines.join('\n');
}

export function renderDesignMd(tokensCssText) {
  const t = parseTokensCss(tokensCssText);
  const core = {};
  for (const k of ['navy', 'white', 'amber', 'paper', 'ink']) {
    if (t.base[`--ts-${k}`]) core[k] = t.base[`--ts-${k}`];
  }
  const navy = pick(t.base, '--ts-navy-');
  const amber = pick(t.base, '--ts-amber-');
  const light = pick(t.light, '--ts-');
  const dark = pick(t.dark, '--ts-');
  const hcLight = pick(t.hcLight, '--ts-');
  const hcDark = pick(t.hcDark, '--ts-');
  const rounded = pick(t.base, '--ts-radius-');

  const fontDisplay = (t.base['--ts-font-display'] || '"Roboto Slab", serif').split(',')[0].replace(/^["']|["']$/g, '').trim();
  const fontSans = (t.base['--ts-font-sans'] || '"IBM Plex Sans", sans-serif').split(',')[0].replace(/^["']|["']$/g, '').trim();
  const fontMono = (t.base['--ts-font-mono'] || '"IBM Plex Mono", monospace').split(',')[0].replace(/^["']|["']$/g, '').trim();

  const typoEntries = [
    ['h1', fontDisplay, t.base['--ts-text-h1'] || '2.5rem', 700, 1.2, '-0.01em'],
    ['h2', fontDisplay, t.base['--ts-text-h2'] || '2rem', 700, 1.25, null],
    ['h3', fontDisplay, t.base['--ts-text-h3'] || '1.5rem', 500, 1.33, null],
    ['h4', fontSans, t.base['--ts-text-h4'] || '1.25rem', 600, 1.4, null],
    ['h5', fontSans, t.base['--ts-text-h5'] || '1rem', 600, 1.5, null],
    ['body-lg', fontSans, t.base['--ts-text-body-lg'] || '1.125rem', 400, 1.67, null],
    ['body', fontSans, t.base['--ts-text-body'] || '1rem', 400, 1.5, null],
    ['body-sm', fontSans, t.base['--ts-text-body-sm'] || '0.875rem', 400, 1.5, null],
    ['caption', fontSans, t.base['--ts-text-caption'] || '0.75rem', 400, 1.4, null],
    ['code', fontMono, t.base['--ts-text-code'] || '0.875rem', 400, 1.5, null],
  ];

  const typoLines = ['typography:'];
  for (const [name, family, size, weight, lh, ls] of typoEntries) {
    typoLines.push(`  ${name}:`);
    typoLines.push(`    fontFamily: ${yamlStr(family)}`);
    typoLines.push(`    fontSize: ${size}`);
    typoLines.push(`    fontWeight: ${weight}`);
    typoLines.push(`    lineHeight: ${lh}`);
    if (ls) typoLines.push(`    letterSpacing: ${ls}`);
  }

  const roundedLines = ['rounded:'];
  for (const [k, v] of Object.entries(rounded)) roundedLines.push(`  ${k}: ${v}`);

  const motionLines = [
    'motion:',
    '  micro:',
    `    duration: ${t.base['--ts-dur-micro'] || '120ms'}`,
    `    timingFunction: ${yamlStr(t.base['--ts-ease-in'] || 'cubic-bezier(0.2, 0, 0, 1)')}`,
    '  standard:',
    `    duration: ${t.base['--ts-dur-standard'] || '200ms'}`,
    `    timingFunction: ${yamlStr(t.base['--ts-ease-in'] || 'cubic-bezier(0.2, 0, 0, 1)')}`,
    '  panel:',
    `    duration: ${t.base['--ts-dur-panel'] || '320ms'}`,
    `    timingFunction: ${yamlStr(t.base['--ts-ease-out'] || 'cubic-bezier(0.4, 0, 1, 1)')}`,
  ];

  return `---
version: alpha
name: Kriya
description: "Kriya One visual design system generated from brands/kriya/tokens.css (light, dark, and high-contrast themes)."
omitted:
  - spacing
  - components
colors:
${renderColorGroup('core', core)}
${renderColorGroup('navy', navy)}
${renderColorGroup('amber', amber)}
${renderColorGroup('light', light)}
${renderColorGroup('dark', dark)}
${renderColorGroup('high-contrast-light', hcLight)}
${renderColorGroup('high-contrast-dark', hcDark)}
${typoLines.join('\n')}
${roundedLines.join('\n')}
${motionLines.join('\n')}
---
<!-- Generated from brands/kriya/tokens.css by scripts/design-md.mjs. Do not edit by hand; edit brands/kriya/tokens.css and run: node scripts/design-md.mjs --write -->

## Overview

Kriya One wears a calm, crisp interface built around navy (${core.navy || '#112672'}), warm paper neutrals (${core.paper || '#F6F8FC'} in light mode; ${dark.bg || '#08090C'} / ${dark.surface || '#111318'} in dark mode), and restrained amber highlights (${core.amber || '#F5A524'}). \`brands/kriya/tokens.css\` is the source of truth for all CSS custom properties (\`--ts-*\`).

## Colors

- **Primary (${light.primary || '#112672'} light / ${dark.primary || '#4868DA'} dark):** Core interactive and brand accent. Always reference \`var(--ts-*)\` tokens in components rather than raw hex values.
- **Neutrals (~70% of each screen):** Paper (${light.bg || '#F6F8FC'}) and white surfaces (${light.surface || '#FFFFFF'}) in light mode; near-black (${dark.bg || '#08090C'}) and slate surfaces (${dark.surface || '#111318'}) in dark mode. Primary text uses \`--ts-text\` (${light.text || '#0B1433'} light / ${dark.text || '#EDEFF4'} dark).
- **Accent (${core.amber || '#F5A524'}):** At most one amber highlight per screen. Never use raw amber for text on light backgrounds; use \`--ts-accent-text\` (${light['accent-text'] || '#8A5300'}). Text on amber surfaces uses \`--ts-on-accent\` (${light['on-accent'] || '#0B1433'}).
- **Status:** Success, warning, danger, and info tokens indicate state only and are always paired with a label or icon, never colour alone.

## Typography

- **Headings (h1–h3, display):** ${fontDisplay} (700/800 weight, tight tracking on h1/display).
- **UI and body:** ${fontSans} (400/500/600 weight, 1.5 line height, tabular numerals for counts and metrics).
- **Code and monospace:** ${fontMono}.

## Radii and Elevation

- Radii follow the scale xs (${rounded.xs || '4px'}), sm (${rounded.sm || '6px'}), md (${rounded.md || '10px'}), lg (${rounded.lg || '16px'}), and full (${rounded.full || '9999px'}).
- Prefer crisp borders (\`--ts-border\`) over heavy drop shadows in dashboards and settings panels.

## Motion

- Micro interactions: ${t.base['--ts-dur-micro'] || '120ms'}; standard transitions: ${t.base['--ts-dur-standard'] || '200ms'}; panels: ${t.base['--ts-dur-panel'] || '320ms'}.
- Respect \`prefers-reduced-motion: reduce\`.

## Accessibility

- Meet WCAG 2.2 AA contrast (4.5:1 for body text, 3:1 for large text and UI controls) in both light and dark themes; high-contrast themes (\`data-contrast="more"\`) target WCAG AAA (7:1).
- Maintain visible focus rings (\`--ts-focus\`) and 44 px minimum touch targets on mobile widths.
`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const tokensPath = arg('--tokens', path.join(REPO, 'brands', 'kriya', 'tokens.css'));
  const outPath = arg('--out', path.join(REPO, 'brands', 'kriya', 'DESIGN.md'));
  const expected = renderDesignMd(fs.readFileSync(tokensPath, 'utf8'));
  if (process.argv.includes('--write')) {
    fs.writeFileSync(outPath, expected, 'utf8');
    console.log(`design-md: wrote ${path.relative(REPO, outPath) || outPath}`);
    process.exit(0);
  }
  const actual = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';
  if (actual !== expected) {
    console.error(`design-md: ${path.relative(REPO, outPath) || outPath} differs from ${path.relative(REPO, tokensPath) || tokensPath} (run: node scripts/design-md.mjs --write)`);
    process.exit(1);
  }
  console.log(`design-md: ok (${path.relative(REPO, outPath) || outPath} matches ${path.relative(REPO, tokensPath) || tokensPath})`);
}
