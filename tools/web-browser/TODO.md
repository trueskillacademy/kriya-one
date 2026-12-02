# web-browser: handed over (code only, no state/profile)

Copied from the master's /agent/tools/web-browser v1.1.0 on 2026-10-27, without `state/` (it holds real
cookies/logins) and without node_modules.

To do in the Kriya branches:
- ~~**services branch:**~~ done: `lib/ground.mjs` reads the `vision` service (UPA_SERVICE_VISION_URL/_TOKEN from
  the agent server; the manifest declares `"services": ["vision"]`), `LOCATE_URL` stays an override, the
  hard-coded addresses and the README's IPs are gone.
- Licence: LocateAnything is NVIDIA non-commercial; the DOM fallback stays the default when no vision service
  is configured (it is: no service, no probe).
- `DOWNLOAD_DIR` in manifest.json: point to `/shared/Downloads` (Kriya mounts the shared folder at /shared).
- Add the tool's e2e (test/e2e.mjs) to `npm run test:tools`.

Batch 11 (item 66, click accuracy): done on ws/b11-browser: screenshot after scroll, `browser_read({elements: true})`
+ `click [n]`, DOM-first exact names and rows, container refusal, "→ nothing changed", the agent's grounding limited
to dom / locateanything. Open:
- Closed shadow roots and cross-origin iframes are not in the element list (only open roots, same-origin frames).
- The "what changed" phrase counts DOM mutations: a page with a ticking clock says "page changed" for any click.
- The vision row crop is tested with a fake model only; check it against a real LocateAnything/Holo on a long table.

Batch 14 (item 69, typing): done on ws/b14-browser-type: quoted text taken whole in `type '…'` (curly quotes,
apostrophes, nested pairs, `\'`, JSON form), append by default into a named field (caret at the end, also in a
contenteditable), replace only on replace/clear-and-type/set/fill, `browser_type({text, target?, mode?})`, password and
vault-filled fields refused. At integration: a search box (type=search, role searchbox, a search combobox) is
replaced by default ("auto" mode); an explicit append still appends. Open:
- Gmail replies: the quoted thread ("…" / gmail_quote) is outside the body until expanded; if it is expanded, "append"
  puts the text after it. Check on a real reply; maybe stop before a `.gmail_quote` block.
- Rich editors built on beforeinput models (ProseMirror, Lexical, Draft.js): newlines arrive as Blink's paragraph
  inserts from Input.insertText; tested only on a plain contenteditable.
