# Kriya One's in-app Help

What the **Help** button (top bar, next to Settings) and `/help` show. Everything here ships with the app: no
internet needed, and Kriya One's service worker (`web/sw.js`) keeps it for offline reading.

| File | What |
|---|---|
| `steps.js` | **Getting started**: the 10 steps (title, one or two lines, keys, a prompt to *Try*, the guide section with more, the screenshot's alt text) |
| `guide.md` | **All features**: the detailed guide. `##` sections and `###` parts make the table of contents; a heading's link is its slug (`## Talk and voice` → `/help#talk-and-voice`) |
| `img/<step>.webp` | each step's screenshot (1440×900, light theme, WebP) |
| `helplib.js` | shared by the page and `server/help.ts`: parsing, search, links, the first-run highlight's rule |
| `help.js`, `help.css` | the Help panel, the button and its highlight, `/help` (`index.html`, `page.js`) |

Links: `/help` (the steps), `/help#step-<id>` (a step), `/help#guide` (the guide), `/help#<section>` (a guide section).
A link like that in a chat reply opens Help there. The assistant finds sections with the `help_lookup` verb
(`server/help.ts`), which reads these same files.

The highlight: `GET /api/help` says whether this user (the staff uid, else `owner`) has opened Help yet;
`POST /api/help/seen` records the first time (`state/help-seen.json`).

## Changing it

- Write from the code, not from memory: button labels, menus and settings as the UI names them.
- A step stays one or two lines; `test/help.test.ts` checks the length, that every `more` and `#link` exists and that
  each step has its WebP.
- New or changed screens: `node scripts/help-screenshots.mjs` starts this checkout's server with made-up demo data
  (no real data or secrets) and writes `img/*.webp` again. `--extra DIR` also saves the Help panel itself (light, dark,
  phone, the highlight before and after) for a review. `--v057 --extra DIR` takes only the screens new in 0.5.7 (hands-free,
  voice-only tabs, Dictation in any app and its pill, the Meeting Coach, Settings → Updates → Roll back), light and
  dark. `--v059 --extra DIR` takes only the OS view (the question at the end of setup, the desktop, Files, Sheets,
  Presentation, Document, Add New App), light and dark, at desktop and phone width.
