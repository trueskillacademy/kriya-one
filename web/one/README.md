# web/one: Kriya One's setup and Settings page

The page is `web/one.html` (rendered by `server/brand.ts renderOne`, served at `/setup`); its script is
[`web/one.js`](../one.js), which only wires the modules here together. Plain ES modules, loaded by the browser as they
are from `/ui/one/…`: no framework, no build step.

## The layering

```
place → core → state → feedback → ui → cards/* → sections → shell, setup → ../one.js (in-place updates: ../kit/live.js)
```

A module imports only from modules to its **left** (and from the shared modules of `web/`: `icons.js`, `kit/kit.js`,
`appinstall.js`, `onechrome.js`, `onevoice.js`, `voicestatus.js`, `voicechip.js`). So there are no import cycles, and:

- a **card never imports** the shell, the sections, the setup or another card. What two cards share goes in `ui.js`;
- a card that needs a **repaint** calls `render()` from `state.js` (`one.js` registers the painter with `onRender`);
- a card that needs to **navigate** sets `place.hash` (`place.js`; `#settings/<category>/<card>`) or links to it. The same page also runs inside the OS view's window (`web/universe/panels/settings.js`), where the address is the desktop's: `place.js` says where the page stands, so look for the page's own elements in `place.root` and put a dialog of your own in `place.body`;
- `S`, `M` and `step` are `export let`: importers read them live and **change them only through the setters** in
  `state.js` (`setS`, `reload`, `setM`, `setStep`). Changing a field (`S.vocab = …`) is fine;
- `shell.js` and `setup.js` do not import each other: `one.js` picks which one paints.

## The modules

| File | Owns | May import |
|---|---|---|
| [`../one.js`](../one.js) | The entry: the painter (`header`, then the first run or the settings), the first load, the `hashchange` listener, the "page loaded again" note | everything below |
| [`core.js`](core.js) | The page's panel token (`renewToken`, `checkToken`, `takeRenewNote`), `nativeFetch`, `api()`, `panelCall()`. No DOM building | nothing |
| [`state.js`](state.js) | `S` (GET `/api/one/state`) with `setS`, `reload()`, `load()`; the machines cache `M` with `setM`; the setup's `step` with `setStep`; `render()` and `onRender(fn)` | core |
| [`feedback.js`](feedback.js) | An action's result where the action was started: `track(btn)` (what `busy()` calls), `announce()` (what `say()` calls: the inline status at the button, the toast), `onAction(fn)` (the header's save state listens), `actingIn(el)` | kit |
| [`../kit/live.js`](../kit/live.js) | (the kit's, shared with the panel) Updates in place: `patch(parent, kids)` (change only what differs), `swap(old, next)` (replace, carrying over the focus, typed text and open `<details>`), `same(a, b)`, `seed(root)`, `dirty(field)`, `carried` | nothing |
| [`ui.js`](ui.js) | `$app`, `h`, `msg()`, `say()`, `busy()`, `live()`, `every()`, `pwEye`, `copyBtn`, `restartNotice`, `appWindow` | core, feedback |
| [`lists.js`](lists.js) | SET1, pure: what a list's search finds, its filters and orders, its address (`readList`, `listHash`, `pick`), `csvTable` | nothing |
| [`manage.js`](manage.js) | SET1: `summaryRow()` (a growing list in its card: how many, and the button) and `listPage()` (the list's own page) | lists, routes, state, live, ui |
| [`settings.css`](settings.css) | The Settings layout and look: the left nav (a strip on a phone), the card grid (container queries), group headers, the save state, the inline results, the mono accents and the dot grid. Linked by `web/one.html` after its own `<style>` | |
| [`cards/brand.js`](cards/brand.js) | `brandCard` | core, state, live, ui |
| [`cards/engine.js`](cards/engine.js) | `engineCard`, `engineOf`; inside: `ENGINE_TEXT`, `signInBox`, `usageView` (`pct`, `resetText`), `agyModelsBox`, `localModelBox` | core, state, live, ui |
| [`cards/engines.js`](cards/engines.js) | `enginesCard` (the engines registry, the workers' defaults) | core, live, ui |
| [`cards/voice.js`](cards/voice.js) | `voiceCard`; inside: `voiceServers` (the speech servers' picker). The browser's choices are `web/onevoice.js` | core, state, live, ui |
| [`cards/vocab.js`](cards/vocab.js) | `vocabCard`, `vocabPage` | core, state, lists, manage, ui |
| [`cards/services.js`](cards/services.js) | `servicesCard`, `localModelsCard`; the `<style id="one-services-css">` block | core, state, live, ui |
| [`cards/phone.js`](cards/phone.js) | `phoneCard` (the pairing state, the QR code: `qrSvg`, `qrLib`, also used by Accounts → GitHub; `when`) | core, state, live, ui |
| [`cards/accounts.js`](cards/accounts.js) | `githubCard` (Accounts → GitHub, GH1: Sign in to GitHub with a code and github.com/login/device, the account, its repositories, Sign out) | core, state, live, ui, cards/phone |
| [`cards/telegram.js`](cards/telegram.js) | `telegramCard` (the BotFather steps and the token form, the pairing link, the bot's state, on/off, Test, Unpair, Remove) | core, state, live, ui |
| [`cards/desktop.js`](cards/desktop.js) | `desktopCard` (the install prompt; an installed app reports in through `../appinstall.js`), `legacyDesktopPairing`, `thisDeviceCard` | core, live, ui |
| [`cards/machines.js`](cards/machines.js) | `machinesCard` (fills `M`) | core, state, live, ui |
| [`cards/https.js`](cards/https.js) | `httpsCard` | core, state, live, ui |
| [`cards/network.js`](cards/network.js) | `networkCard` | core, state, live, ui |
| [`cards/security.js`](cards/security.js) | `passwordChange`, `secretsCard`, `secretsPage` | core, state, live, ui |
| [`cards/vault.js`](cards/vault.js) | `vaultCard`, `vaultPage`, `otpCard` | core, live, ui |
| [`cards/work.js`](cards/work.js) | `automationsCard` (with `hooksForm`), `automationsPage`, `boardCard` | core, state, live, ui |
| [`cards/skills.js`](cards/skills.js) | `skillsCard`, `skillsPage` | core, state, lists, manage, live, ui |
| [`cards/codetools.js`](cards/codetools.js) | `codeToolsCard`, `fileSearchCard` (a self-refreshing `liveCard`) | core, live, ui |
| [`cards/system.js`](cards/system.js) | `systemCard`, `sharesCard`, `deferredCard` | core, state, live, ui |
| [`sections.js`](sections.js) | `SECTIONS` (id, icon, name, summary, hint, cards `[{key, group, title, words, make, also}]`), `OLD_IDS`, `cardAt`. The one module that imports every card | state, cards |
| [`shell.js`](shell.js) | The settings: `header()`, light / dark, the full-screen button, the left nav (`nav()`), `searchBox()` (the home page's, the nav's, a section's on a phone), the save state in the header, `route()`, `settingsHome()`, `settingsSection()` with its groups, `repaintSection()` (the same page again, in place), `WIDE`, the page title, `renderSettings()` | core, state, feedback, live, ui, sections |
| [`setup.js`](setup.js) | The first run: `STEPS`, `steps()`, `passwordSetup`, `voiceWarmCard`, `voiceBackgroundNote`, `doneCard`, `renderSetup()` | core, state, ui, cards |

## The page

```
header.top    brand · name · [save state] · chips · ? · ◐ · ⛶ · Open chat
.s-layout     nav#s-nav.s-nav (left; a strip of sections under the header at ≤ 960 px)   main#app[data-view]
```

- **The nav** lists "All settings" and every section with its status hint (the same `hint()` as the home page's
  tiles), the cards of the open section under it, and a search (`/` focuses it). The current section carries
  `aria-current="page"`, the card of a deep link `aria-current="location"`. It is built once and updated in place.
  On a phone it is a strip that scrolls sideways (44 px targets); the search is then on the section's page, and so
  is the "All settings" back button.
- **A section's page** is a grid of its cards (`repeat(auto-fill, minmax(420px, 1fr))`, measured on the page itself
  with a container query); `group` in `sections.js` puts a header between groups of cards. Cards stay direct children
  of `#app` with `data-setting`, `data-section`.
- **A list that grows** (SET1: skills, automations, words, keys, saved logins) is not drawn in its card. The card has
  `summaryRow()`; the list is `listPage()` at `#settings/<section>/<subsection>/all[?view=&q=&f=&sort=]`. To give a card
  one: its words in `LISTS` (`routes.js`), its maker in `PAGES` (`sections.js`), the row and the rest in the card's file.
- **The save state** (`#save-state[data-state]`, a pill in the header): `saved`, `saving` (an action runs: `busy()`),
  `dirty` (a text field was changed and its Save not pressed yet; it clears when an action of that form or card
  ends, or the text is put back), `error` (the last action failed; the words are its `title`).
- **Routes** are the same as before: `#settings`, `#settings/<category>`, `#settings/<category>/<card>`, and the old
  `#<card>` anchors. A route change moves the focus to the page's `h1`.

## Long cards: tabs and folds

| Card | What | Where |
|---|---|---|
| Voice | "In this browser" is four kit `tabs`: Speech-to-text, Speech, Listening (stop when I stop, listen for my voice, the mic level), Advanced (this computer, RAM, where the models run). One Download / Test / Save row under them serves every tab; the names, ids and the saved payload are as before. The card takes the whole row (`FULL` in shell.js), so the three model tiles sit side by side. `#settings/voice/mic-level` opens the Listening tab. | `web/onevoice.js browserPanel` |
| Engines | Two tabs: Engines (the registry, the machines), Workers' defaults (the form). | `cards/engines.js` |
| Engine | The picked engine's sign-in (with its usage and Sign out) is a kit `disclosure`, open while not signed in; "About local models" is one too. | `cards/engine.js` |
| Services | "Add a service" is a `disclosure`, open while there is no service yet. | `cards/services.js` |

The tab that was open is remembered while the page lives (a module variable), nowhere else. The first run (`next`
set) shows the Voice and Engine cards flat, one field under the other, as before: `browserPanel({ flat: true })`.

## An action's result shows where it was started

Every action runs as `busy(control, async () => { …; say($m, 'Saved.', 'ok'); })`. `busy()` marks the control
(`aria-busy`, disabled) and tells [`feedback.js`](feedback.js) which control the next words belong to; `say()` writes
the card's message line as before (tests and screen readers read it) and `feedback.js` then

1. puts the words in a kit `status()` **right after that control** (after its label, for a checkbox or a switch):
   `.k-status[data-for-action][data-result=ok|warn|err|busy]`; one at a time on the page; an `ok` goes after 8 s;
2. shows a **toast** when an action ended, for every error, and when the control is out of sight;
3. tells the header's **save state**.

A control that was drawn again meanwhile (a card that calls `render()`, a list that redraws) is found again by what
it is: its `name` / `data-act` / `aria-label` / text and the ids of its ancestors (`data-service`, `data-key`, `id`…).
So: give a row's buttons a `name` or `data-act`, the row a key, and call `render()` **before** `say()`. Without
`busy()` (a plain `onchange`), the words go to the control the user used last in that card. When the whole text is at
the button, the card's own line is hidden from sight (`.msg[data-inline]`).

The audit of every action is in [the table below](#every-action-and-where-its-result-shows).

## Live status updates in place

A card that polls or loads its own data draws its content from the new data and hands it to `patch(card, kids)`
([`live.js`](live.js)): only what differs is changed, every other node stays the node it was. The page keeps its
scroll position, the focus and the caret, text typed and not saved, open `<details>`, and nothing shifts. The rules
(the header of `live.js` has them in full):

- nodes that handlers read are made **once per card** (the message line, the fields of an "add" form), and sit at the
  top level of what `draw()` returns (a node put inside a new wrapper would be moved out of the page);
- controls whose handlers read each other are in a `<form>` or an element with `data-unit`: kept whole, or replaced
  whole (the focus and typed text carried over);
- list rows have a key: `id`, `data-key`, `data-service`, `data-machine`… (`KEYS` in `live.js`).

Such a card calls `live(card, refresh)` (ui.js): the shell then never makes it again when another card asks for a
repaint (`render()`), it sends `one:refresh`. It polls with `every(card, ms, fn)`, which stops when the card left the
page and waits while the tab is hidden. On a repaint of the same page the shell (`repaintSection`) keeps every card
that would come out the same (`same()`), and `swap()`s the ones that changed.

| Live | What updates | How often |
|---|---|---|
| Services, Local models | each service's chip (up · ms / down), its error line, the summary | 5 s (one request for both cards) |
| Machines | online / offline, engines, jobs, host workers, a join that completes | 5 s |
| Code tools | the gortex download's progress, the daemon, tracked repos | 1.5 s while it works, else 15 s |
| File search | the index pass, counts, errors | 1.5 s while indexing, else 15 s |
| Engine | the sign-in box (a device code that completes), the usage view, the model list | 1.5 s while a sign-in is open |
| Engines | the registry (signed in, quota, machines) | 60 s |
| Phone | a pairing that completes, the phones' list | 2 s while pairing, else 10 s |
| Telegram | a pairing that completes ("Paired"), the bot's state, the last message, ignored chats | 2 s while a pairing link waits, else 10 s |
| Voice, Desktop, Vault, One-time codes, Skills, Version, Shared folders, Network | load their own data; refreshed on `one:refresh`, redrawn only when it changed | on a repaint |

## A card

A card is a function that returns one element (`class="card"`). The settings add `data-setting`, `data-section` and
`data-wide` to it (`shell.js settingsSection`). To add one: write `cards/<name>.js`, import it in `sections.js` and
list it in its category with a `key`, its `title` and the `words` the search finds it by.

`brandCard(next)`, `engineCard(next)` and `voiceCard(next, warm)` also serve the first run: `next` is the setup's
"Save and continue" (null in the settings).

The base styles are in `web/one.html`, the Settings layout in [`settings.css`](settings.css), except the few of `cards/services.js` (which `cards/voice.js`'s picker also wears:
`.vpick`, `.uses`); `sections.js` imports that module on every load, so they are there in the first run too.

## Every action and where its result shows

"at the control" = the inline status right after the button / switch / select that started it (`feedback.js`), with a
toast when the action ended or failed. The card's own message line keeps the words for screen readers.

120 actions; 79 changed in the 0.4.6 redesign.

| Card | Action (control) | Where its result shows now | Changed? |
|---|---|---|---|
| services | Test (row, `data-act=test`) | At Test, on that row + toast: "X: OK (n ms)." or the error; the row's chip updates in place | Yes: the result was only in the line at the bottom of the card |
| services | Make default (row) | At the button's place on the row + toast | Yes: as Test |
| services | On / Off (row switch, `svc-on-<id>`) | At the switch + toast: "X is on/off." | Yes: as Test |
| services | Remove (row, after confirm) | Toast + the card's line (the row is gone); an error at Remove | Yes: as Test |
| services | Save token / Clear (row form) | At the button + toast: "Token saved." / "Token cleared." | Yes: as Test |
| services | Check (Add a service) | At Check: "Checking…", then "OK: Text-to-speech." / "It answers, with a problem." / "Not reachable."; what was found right under the buttons | Yes: only the box below spoke before |
| services | Add (submit) | At Add + toast: "Added X (kind)."; the form stays as typed on an error | Yes: as Test; the form is made once and folds under the list |
| local models | Fetch models (`data-act=fetch`) | At the button + toast: "N models from X." | Yes: was the bottom line only |
| local models | Use this model (`data-act=model`) | At the button + toast: "Saved." | Yes: as above |
| local models | Use it for… Save (`data-act=use`) | At Save + toast; the restart notice as before | Yes: as above |
| local models | Radios, selects, the typed model name | Local, saved by their button (the header says "unsaved") | No |
| machines | Get a join code / New join code (`join-code`) | At the button + toast: "Join code ready…"; the code and commands under it | Yes: said nothing on success |
| machines | Remove (row, `machine-remove`, after confirm) | Toast "X removed." (the row is gone); an error at the button | Yes: said nothing on success |
| machines | Stop (host worker row, `hw-stop`) | At the button + toast: "X stopped." | Yes: said nothing on success |
| machines | Ask me before each host worker / Also without asking… (checkboxes) | Under the checkbox + toast: "Saved."; a failed one goes back | Yes: no `busy()`, nothing on success, a failure left the box wrong |
| machines | Copy (commands) | The button says "Copied" | Yes: the shared `copyBtn` (it also says when copying failed) |
| code tools | Graphviz / gortex / "Use my embedding service" (checkboxes) | Under the checkbox + toast (the server's notes) | Yes: by hand `disabled`, now `busy()` |
| code tools | Untrack (row, keyed by its path) | At the button + toast: "Untracked X." | Yes: `busy()`, keyed rows |
| code tools | Remove download (after confirm) | Toast + the card's line (the button is gone) | Yes: `busy()` |
| file search | File search on/off (checkbox) | Under the checkbox + toast | Yes: `busy()` |
| file search | A folder's switch | At the switch: "This folder is indexed." / "…left out." | Yes: said nothing |
| file search | Reindex now | At the button + toast; the Index line updates in place | Yes: `busy()` |
| file search | Prompt style / Dimensions (selects, Advanced) | At the select + toast: "Saved: the index is rebuilt."; Advanced stays open | Yes: `busy()` |
| shell | Search (home, nav, a section's on a phone) | The results right under the box | New in the nav and on a section's page |
| shell | Light / dark, full screen | The page itself | No |
| brand | Save / Save and continue (submit) | Inline at Save + toast | Yes: `render()` now runs before `say()` |
| brand | Remove logo (button, after confirm) | Toast + message line (the button is gone after the repaint) | Yes: had no try/catch and said nothing; now `render()` then "Logo removed.", errors said; added `data-act="logo-remove"` |
| brand | Logo file input | Nothing (saved by Save) | No: no action of its own |
| vocab | Save word (submit) | Inline at Save word + toast: "Saved “word”." | Yes: said nothing on success; now says after `render()` |
| vocab | Remove (row button) | Toast "Removed “word”." (the row is gone) | Yes: no `busy()`, no result; now `busy(button)` + say; rows carry `data-key="<term>"` |
| vocab | Edit (row button) | Fills the two fields and focuses | No result needed; added `aria-label="Edit <term>"` so rows differ |
| engine | Engine radio | Card patches in place; the radio keeps focus | Yes (in-place only); no result needed |
| engine | Service / Model / Model id / Effort | Local fields, saved by Use this engine | No |
| engine | Use this engine / Restart onto it / Continue | Inline at the button + toast; restart notice as before | Yes: card now takes the new state in and redraws before `say()` (it stayed stale before); added `data-act="engine-use"` |
| engine | Skip the sign-in (setup link) | Errors inline; success moves on | Yes: now through `busy()`; `data-act="engine-skip"` |
| engine | Add another local model / Use a saved one (link) | Swaps the fields | No: local toggle |
| engine, local model | Fetch models | Inline + toast | No: already through `busy()`+`say()` |
| engine, local model | Test | Inline + toast, details in the result box below | No: already through `busy()`+`say()` |
| engine, local model | Test and use it / Test and continue / Save it anyway | Settings: one result after the redraw, "Saved: model at url (Models & services)." or the restart sentence. Setup: as before | Yes: it said "Saved: …" before the redraw and "Saved." after (two toasts); now one |
| engine, local model | Protocol select, URL, model, key | Local | No |
| engine, sign-in | Sign in with Claude.ai / Anthropic Console / Google / ChatGPT, New link | The box turns into the sign-in steps in place; errors inline + toast | Yes: now through `busy()`; each has a `data-act` |
| engine, sign-in | Finish sign-in (code form) | Inline at the button: "Signed in to X." or "Not signed in yet…" | Yes: success said nothing |
| engine, sign-in | Use this key (Codex) | Inline at the button; the `<details>` and the typed key stay | Yes: success said nothing |
| engine, sign-in | Cancel | "Sign-in cancelled." | Yes: no `busy()`, no result |
| engine, sign-in | Sign out | Toast + the box's line "Signed out of X." (the button is gone) | Yes: |
| engine, sign-in | Codex device code finishing by itself (poll) | "Signed in to Codex."; the radio pill updates | Yes: the poll never told the card or reloaded the state before |
| engine, Antigravity | Refresh | Inline at Refresh + toast ("N models from Antigravity."); the note beside it stays | Yes: result went only into the note via `textContent`, errors too |
| engines | Check again | Inline at the button (drawn to its left, so the button does not move) + toast: "Checked: N of M ready." | Yes: said nothing on success |
| engines | Save (defaults form) | Inline at Save + toast | No: already through `busy()`+`say()` |
| engines | Reminder switch, selects, number | Local, saved by Save | No |
| voice | Voice mode radio | Shows or hides the sub-panels | No: local |
| voice | Download now | Inline + toast | No: already through `busy()`+`say()` |
| voice | Test | Inline + toast, lines in the result box | No: already through `busy()`+`say()` |
| voice | Save / Save and continue | Inline at Save + toast | Yes: `render()` before `say()`; a newly typed address becomes the picked service after the save |
| voice, servers | Server select (loads voices or models) | Note right under the dropdown ("3 from the server", or the error) | No: already beside the control; not through `say()` |
| phone | Save address (submit) | Inline at Save + toast | Yes: draw before `say()` |
| phone | Pair a phone (submit) | Toast + message line "A code for X: scan it with the Kriya app." (the form gives way to the QR box) | Yes: said nothing; the name field is cleared after pairing |
| phone | Cancel (pairing box) | "Pairing cancelled.", or the error if the code is still there | Yes: `catch {}` and no `busy()` |
| phone | Done / OK (paired or expired box) | Closes the box | Yes: the expired box had no way out (no Pair form came back); it now has OK |
| phone | Agent mode checkbox (row) | Inline after the checkbox + toast: "Agent mode is on/off on X." | Yes: no `busy()`, no success message |
| phone | Revoke / Cancel (row, after confirm) | Toast + line: "X is revoked." / "The code for X is cancelled." | Yes: ; `data-act="revoke"` / `"cancel"` |
| phone | Copy buttons | The button says "Copied" | No |
| desktop | Install this app | Inline at the button + toast | Yes: now through `busy()`; a dismissed prompt said nothing, now a warning |
| desktop, retired pairing | Pair Kriya Desktop | Inline + toast "A new code: one use, for 10 minutes.", the code below | Yes: cleared the message on success |
| desktop, retired pairing | Copy code / Copy link | The button says "Copied", now reverts after 1.5 s; failure through `say()` | Small: used `e.target`, now `currentTarget` |
| this device | Open full screen (checkbox) | Inline at the switch | No: `say()` from the change handler lands on the switch |
| voice (`web/onevoice.js`) | Model radios, RAM / device / voice / language selects, the two checkboxes | Local, saved by the card's Save; RAM goes to localStorage silently | No. Each radio, RAM or device change rebuilds the whole browser panel with `replaceChildren`, so focus is lost |
| voice (`web/onevoice.js`) | Mic level slider | Saved at once, value shown in the output beside the heading | No: the value beside the slider is the result |
| voice (`web/onevoice.js`) | Show my mic level | The button's words flip; an error in the mic-level box's own line, right under its two buttons | No: already beside the control (not through `say()`: the file is shared with the chat) |
| voice (`web/onevoice.js`) | Calibrate | The mic-level box's own line, right under its two buttons | No: already beside the control (not through `say()`) |
| httpsCard | Save (submit, now `data-act=save-https`) | Inline at the new Save button + toast: "Saved." / "Saved: this machine only." / warn "Saved. One more step on the host: the command is above." Errors inline. | Yes: it reported nothing on success. `render()` first, then `say()`. |
| httpsCard | Mode radios (`name=https`) | Only reveal the fields; saved by Save. | No: not an action. |
| httpsCard | "Trust this device…" | A link to `/trust`. | No. |
| networkCard | Restart now (`data-act=restart`) | Inline at the button + toast. | No: already through `busy()`+`say()`; `data-act` added. |
| networkCard | Test (`data-act=net-probe`) | Inline at Test + toast: "Testing…", then "Yes: … answers (n ms)." or "No: …". | Yes: it wrote `textContent` into `$res`. `$res` is now a `msg()` line; its class is `msg ok/err` instead of `small ok/err`. |
| networkCard | Check now, disk (`data-act=disk-check`) | Inline at the button: "Checking… (up to a minute)", then "Checked." or the warning; the disk line beside it updates. | Yes: errors were written into the disk line with no toast or pill. Added a `msg()` line under the row. |
| networkCard | LAN checkbox, host radios, ports field | Saved by Save. | No: not actions. |
| passwordChange | Change password (submit) | Inline at the button + toast. | No: already through `busy()`+`say()`. |
| secretsCard | Save secret (submit) | Inline at the new button + toast: "Saved NAME. Its value is never shown again." | Yes: nothing on success; `render()` then `say()`. |
| secretsCard | Remove (per row, `data-act=remove-secret`, row `data-key=<name>`) | Toast "Removed NAME." and the card's line (the row is gone); errors inline at the row's button. | Yes: no `busy()`, and errors were unhandled rejections. |
| vaultCard | + New entry / Edit / Cancel / + Field / ✕ field / Show-Hide / kind select | Local form state. | No result needed; Cancel got `name=cancel-entry`. |
| vaultCard | Save (`name=save-entry`) | Toast + the card's line directly under "+ New entry" (the form and its button are gone after a save). Errors inline at Save. | No: already `busy()`+`say()`, with draw before say. |
| vaultCard | Delete (row, `name=delete`) | Toast + the card's line; errors inline at the row's Delete. | Yes: now inside `busy()`; an open edit form of the deleted entry closes. |
| otpCard | Save (`name=save-otp`) | Inline at Save + toast "Saved." | Already `busy()`+`say()`; the button is now made once. |
| otpCard | Email / Authenticator switches, + Site, ✕ site, site/sender/kind fields | Local state, saved by Save. | No result; they no longer rebuild the card (see b). |
| automationsCard | Run now / Pause / Resume (`data-act=run`, `pause`; row `data-automation=<id>`) | Inline at the row's button + toast: "Started X." / "Paused X." / "Resumed X." | Yes: no `busy()`, nothing on success, ambiguous rows. `render()` then `say()`. |
| automationsCard | Show secret (`data-act=secret`) | The secret appears directly under its button; errors inline. | Yes: `busy()` added. No success toast, on purpose. |
| automationsCard | New secret (`data-act=rotate`) | Inline at the button + toast (existing sentence); the secret appears under it. | Yes: `busy()` added. |
| hooksForm | Save (submit, `data-act=save-hooks`) | Inline at the new Save + toast: "Saved." or warn "Saved. One more step on the host: the command is above." | Yes: nothing on success; `render()` then `say()`. |
| hooksForm | Mode radios | Enable or disable the URL field. | No. |
| agentsCard | Generate (`data-act=generate-secret`) | Inline at Generate + toast. | Yes: an error was an unhandled rejection; now caught and said. |
| agentsCard | Add agent (submit) | Inline at the new button + toast "Added NAME."; the restart notice as before. | Yes: nothing on success without a restart. |
| agentsCard | Remove (row `data-peer=<id>`, `data-act=remove-peer`) | Toast "Removed NAME."; errors inline. | Yes: no `busy()`, nothing on success. |
| agentsCard | Add… (found folder, `data-act=fill-peer`, row `data-key`) | Fills the form. | No result needed. |
| boardCard | Open the board | A link. | No. |
| skillsCard | A skill's switch (`skill-<name>`) | Inline after the switch + toast: "NAME is on: Kriya uses it." / "NAME is off: Kriya leaves it out." | Yes: the switch skipped `busy()` and said nothing. A failed switch goes back; the focus returns to it after the action. |
| skillsCard | "Let Kriya write new skills as it learns" (`skills-autolearn`) | Inline after the switch + toast. | Yes: same fix. |
| skillsCard | Delete (`skill-delete`) | Toast "Deleted the skill “NAME”."; errors inline. | Yes: `e.currentTarget` was read after the `await confirm`, so it was null and Delete never ran under `busy()`. |
| skillsCard | Open | Navigates to `/#memory=…`. | No. |
| systemCard | Check for updates (`check-updates`) | Inline at the button + toast: "Checking…", then "Up to date." / warn "Kriya One X is available." / err "Couldn’t check: …". The `[data-update]` block still shows below. | Yes: nothing was said on success. |
| systemCard, sharesCard | Copy | "Copied" on the button (`ui.js`). | No. |
| deferredCard | — | No actions. | No. |

### `web/settings.js` (chat panel Settings dialog)

| Section | Action (control) | Where its result shows now | Changed? |
|---|---|---|---|
| Clicker map | Gesture / action select in a row | Kit status in that row ("Saved"); the focus goes back to the same select after the list redraws. | Yes: no result before, and the focus was lost. |
| Clicker map | Remove (✕) | Status at that layer's heading: "Removed <button> · <press>". | Yes. |
| Clicker map | Learn → Save | Status in the new row, plus the existing toast. | Yes. |
| Clicker map | Reset to defaults | Status beside the button: "Back to the defaults". | Yes. |
| Clicker map | Learn a button / Try again / Cancel / Playground | UI state, or opens the playground. | No. |
| Host clickers | Air-mouse click = Talk (kit toggle) | Status beside the switch: "Saving…", then "Saved: it talks" / "Saved: a mouse click" / "Not changed: …" (the error toast is kept). | Yes: only an error toast before. The block was rebuilt every second, dropping focus; it now redraws only when the hosts' state changes. |
| Clicker bridge | Automatic / On / Off | Status beside the choice; it changes in place. | Yes: it used to rebuild the block. |
| Clicker bridge | Address / token fields (change) | "Address saved" / "Token saved" at the end of that row. | Yes: no result before. |
| Clicker, Display | Phone scroll keys, Scroll the live browser, TV layout, Compact top bar | "Saved" beside the choice; changes in place (TV keeps its own toast). | Yes: each used to rebuild the whole dialog body. |
| Break reminders | Three selects, Nudge, Spoken nudge | Status in the row: "Saving…", "Saved", or the error (error toast kept); focus stays on the control. | Yes. |
| Watchdog | On/Off, interval select | Status beside the controls; on an error they go back to what the server has. | Yes: a failed `fetch` was unhandled, and a failed select stayed on the wrong value. |
| Gamepad | (`web/gamepad.js`) | Not my file. | — |

### `web/app/settings-menu.js` (sliders menu)

| Action | Where its result shows now | Changed? |
|---|---|---|
| Voice audio format; Read updates aloud; Auto-play; Listen for my voice; TV layout; Update / reload app | Each closes the menu and toasts (from the menu or its setter). | No: already right. |
| Beeps / Thinking cue / Waiting ticks / Typed too | The item's own tick; the menu stays open. | No. |
| Cue volume (range) | "Cue volume · 70%" beside the slider as it moves, plus the tick sound. | Yes: the value was not shown. |
| Test cues | Its sub-line says "playing…" for 4 s. | Yes. |
| Failed recordings… / Clicker… / Clicker playground… | Open something. | No. |
