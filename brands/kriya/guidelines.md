# Kriya theme: design rules

The theme every Kriya install wears: its colours, type, radii and motion. The business's own identity (its name,
logo and any brand notes) comes from the install's business brand and goes on top; when the user asks for their own
or a client's brand in a design, use that instead of these colours.

## Voice
- Plain, precise, warm, never hype. Active voice, second person in UI. Sentence case everywhere.
- Numerals for 10 and above; ISO dates in dashboards.

## Colour (use tokens, never raw hex in components)
- Tokens: `tokens.css` in this pack (`var(--ts-*)`, light and dark via `[data-theme]` and `prefers-color-scheme`).
  Copy it next to a page and link it first.
- **Navy `#112672`** is the primary colour (scale 50–950, 700 = primary). No other blues or indigos.
- **Amber `#F5A524`** is a highlight: at most one amber moment per screen, never text on light backgrounds
  (use `--ts-accent-text` `#8A5300`). Text on amber is Ink `#0B1433`.
- Per screen: about 70% neutrals, 25% navy, at most 5% amber. When unsure, choose navy + white + neutrals.
- Light: paper `#F6F8FC`, ink `#0B1433`. Dark: near-black `#08090C` / surface `#111318`, navy stays the accent.
- A business accent colour, when the install sets one, replaces the navy primary (`--ts-primary`); use the token.
- Status colours (success, warning, danger, info) mark status only, always with a word or an icon.

## Type
- Headings (h1–h3, display): **Roboto Slab** 700/800. UI and body: **IBM Plex Sans** 400/500/600. Code: **IBM Plex Mono**.
- No other families. Apps default to 14 px body; tabular numerals for numbers.
- On a canvas page, link `/_upa/fonts/fonts.css` (these families, self-hosted): canvas pages load no outside
  fonts, stylesheets or scripts (bundle a library, or name its origin in canvas_show `outside_origins`).

## Logo
- Use the business logo files as they are (`/brand/logo/light` on light surfaces, `/brand/logo/dark` on navy or
  dark). Never redraw, recolour or stretch them. With no business brand the Kriya mark stands in.

## Visual language
- Motif: the 30° isometric grid (navy at 4–6% opacity, 1 px lines, 24 px apart) on heroes and empty states,
  never behind body text.
- Icons: Lucide only, 1.75 stroke, `currentColor`.
- Radii 4 / 6 / 10 / 16 / full; navy-tinted shadows; borders over shadows in dashboards.
- App shell: navy 800 top bar with the business logo and the product name.
- Motion: 120 / 200 / 320 ms; respect `prefers-reduced-motion`.

## Accessibility
WCAG 2.2 AA: 4.5:1 body text, 3:1 large text and UI edges, visible focus ring (navy 400 light, amber dark),
44 px touch targets on mobile, never colour alone for status. Test light and dark.
