# Neutral brand: design rules

This is a personal assistant, not an organisation, so there is no house brand to promote. Pages you make should
look clean, modern and a little geeky: calm graphite surfaces, one indigo accent, sharp type, precise details.
When the user asks for their own or a client's brand, follow that instead of this file.

## Colour (use the tokens)
- Tokens: `tokens.css` in this pack (`var(--ts-*)`, light and dark via `[data-theme]` and `prefers-color-scheme`).
  Copy it next to a page and link it first. Use tokens, not raw hex, in components.
- Neutrals: paper `#F7F7F8`, surface `#FFFFFF`, ink `#141416` (light); night `#141416`, surface `#1A1A1D`,
  text `#ECECF1` (dark). Borders are hairlines (`--ts-border`).
- One accent: **indigo** `#4F5BD5` (dark theme `#8C96F0`) for primary actions, links, focus and selection.
  The scale `--ts-navy-50…950` is the indigo scale in this pack.
- One signal: **tangerine** `#F0883E` (`--ts-amber*`) only for "needs your attention" (pending approvals, alerts).
  Never as text on light surfaces; use `--ts-accent-text` there.
- Status colours (`--ts-success`, `--ts-warning`, `--ts-danger`, `--ts-info`) only for status, always with a word or icon.
- About 80% neutrals, 15% accent, at most one signal moment per screen.

## Type
- System stack (`--ts-font-sans`, `--ts-font-display`): native, fast, no web fonts to load.
- Monospace (`--ts-font-mono`) for code, numbers in dense UI, labels and small "kicker" text like `// Section`.
- Headings bold with slight negative tracking; sentence case everywhere; tabular numerals for figures.

## Shape and texture
- Radii 5 / 8 / 12 / 18 / full. Soft graphite shadows only on floating layers; borders elsewhere.
- Texture: a faint dot grid (accent at 10–16% opacity, 20–24 px pitch) on empty states and heroes, never behind text.
- The Kriya mark is a rounded navy tile with a spark and an amber cursor bar (`mark.svg` on light, `mark-dark.svg` on dark).
  Don't redraw or recolour it; there is no wordmark, the product name is set in the UI font.
- Icons: Lucide, 1.75 stroke, `currentColor`.

## Motion and accessibility
- 120 / 200 / 320 ms with `cubic-bezier(0.2, 0, 0, 1)`; respect `prefers-reduced-motion`.
- WCAG 2.2 AA: 4.5:1 body text, 3:1 large text and UI edges, a visible focus ring, 44 px touch targets on phones.
  Design and check both light and dark.

## Voice
Plain, direct and friendly. Lead with the result. No hype, no exclamation marks, no emoji in UI chrome.
