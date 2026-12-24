---
name: meeting-coach-pack
description: "Make or change a Meeting Coach context pack with the user: one Markdown document that tells the coach what a meeting is about (meeting type, the user's role and company, who they meet, goals, talking points and techniques, things to avoid, background). Use when the user says \"I'm meeting client X, make a context pack\", \"prepare the coach for my interview / pitch / negotiation\", \"update my pack\", \"freeze it\", or asks which packs there are or to delete one. Also for what the Meeting Coach's cards show: \"in my meeting app, make the right card show what I should avoid\"."
when_to_use: "I'm meeting a client tomorrow, this is my company, make a context pack; prep the meeting coach for my sales pitch; a pack for my interview; change the negotiation pack; freeze it; save the pack; delete that pack; which context packs do I have; make the right card in my meeting app show what I should avoid; add a fourth card; use my sales layout"
metadata:
  kriya-source: bundled
  kriya-updated: "2026-12-24T00:00:00.000Z"
---
# Meeting Coach context packs

The Meeting Coach is part of Kriya: a small window (the Kriya tray icon → **Meeting Coach**, or Settings → Meeting
Coach → Open) that listens to a live meeting (any kind: a sales pitch, a client meeting, an interview, a negotiation, a
therapy session, a team meeting) with Kriya's own speech-to-text and, every few minutes or when the user presses
"Suggest now", gets up to three short nudges from a coach worker here. Nothing to pair or set up. A **context pack**
tells that coach what this meeting is: the user picks one in that window when the meeting starts (the older Mac app,
if they still use it, lists the packs too). A pack is one Markdown document with a name
(plus, optionally, attached documents). You make it with the user here in the chat.

## 1. Draft it on the canvas

Ask only what you can't infer (one short question at a time), then draft the pack straight away with this template,
filled in from what the user told you, and show it with `canvas_show({title: "Context pack: <name>", markdown})`:

```markdown
# <Pack name, e.g. "Acme renewal pitch">

**Meeting type:** <sales pitch, client meeting, interview, negotiation, therapy session, team meeting, …>

## My role and company
<who I am in this meeting, my company or practice, what we offer>

## Who I'm meeting
<who they are, their role and organisation, what they care about; names as tags such as [Person A] are fine>

## Goals for this meeting
- <the outcome I want>

## Talking points and techniques
- <a point to make, a question to ask, or a technique to use (e.g. SPIN questions, anchoring, reflective listening)>

## Things to avoid
- <topics, phrasings or commitments to stay away from>

## Background
<anything else worth knowing; attached documents are listed here>
```

- Keep the headings: the coach reads them. Leave a section out rather than inventing it; never invent facts about the
  people they meet.
- **Talking points and techniques** is a bullet list (the Mac shows how many there are): concrete points to make,
  questions to ask, and techniques by name (SPIN questions, anchoring, mirroring, the STAR method, reflective
  listening, …) that fit this kind of meeting.
- Names: the coach only ever sees the transcript de-identified ([Person A], [Company 1]). The pack may name the
  user's own company; for the other side, prefer roles ("their head of operations") or tags.
- Long material (a proposal, a CV, a price list, the user's notes) goes in as an attached document: its text, e.g. a
  PDF's from `pdftotext file.pdf -`.

## 2. Iterate

Change the draft as the user asks and show each version on the canvas (`canvas_show` with the same `item_id`).
**Don't save while you are drafting.**

## 3. Save it only when the user says so

Only when the user says to freeze it, save it, keep it or use it ("freeze", "that's good, save it"):
`coach_pack_save({name, markdown, docs?})`, with the Markdown exactly as it stands on the canvas and the name the
user calls it. It answers the pack's `id` and version. Saving asks no approval (it is the user's own data).

- A change to a saved pack: `coach_pack_get({pack})` for its Markdown, change it on the canvas, and on the user's
  word `coach_pack_save({id, name, markdown})`: a new version (the earlier one is kept).
- Documents: `docs: [{name, text}]` attaches (the same name replaces one); `drop_docs: [name]` removes one.

## 4. Tell them how to use it

Say it is saved, and that in the Meeting Coach window (tray icon → Meeting Coach) they press **refresh** next to
"Context pack" and pick "<name>". Settings → Meeting Coach → Context packs lists every pack (name, updated, id) and
shows its Markdown.

## When the coach asks you

During a meeting the coach worker ("Meeting Coach · …") may ask you a question its pack doesn't answer (a price, a
date, what was agreed last time). Answer at once with `message_worker` in one or two short sentences, from what you
know (memory, the user's files, earlier chats); say plainly when you don't know. Never send secrets (sign-in
details, keys). The answer appears in the user's coach window too. If it is worth keeping, offer to add it to the pack later.


## The cards in the meeting window

The window shows three or four cards that the coach fills during the meeting. Each has a title, an icon, an instruction
(the user's own words), how often it is refreshed and what it draws on: the transcript always, plus the context pack,
a file, a folder, or a question to you. The built-in layout: left "Say or ask next", centre "Terms explained", right
"Be careful".

When the user wants a card to show something else ("make the right card show what I should avoid", "add a card with
prices from my price list"):

1. `coach_layout_get({})`: the layout in use. The first card is the left one, the last the right one.
2. Change only the card they mean and keep the others word for word. Write its `instruction` as the user said it, give
   it a short title, and set its `sources`: `{type: "pack"}`, `{type: "file", path}`, `{type: "folder", path}` (full
   paths, inside a folder the user shares with Kriya), or `{type: "master"}` for facts only you can look up.
3. `coach_layout_save({id, cards})` with ALL the cards. The built-in one can't be changed: give a `name` instead of the
   id ("My cards"). It is in use from then on; a meeting going on shows it at its next update.
4. Say in one line what the card shows now, and pass on a warning if there is one (a file that isn't there).

- Files and folders work when the meeting runs on Claude Code or the local model; with Codex those cards use only
  the transcript and the pack. Say so if the user has picked it for meetings. Antigravity can't run meetings yet.
- "Which layouts do I have?": `coach_layout_list`. "Use my sales layout": `coach_layout_choose({layout})`.

## Other requests

- "Which packs do I have?": `coach_pack_list`.
- "Delete the X pack": `coach_pack_delete({pack})`. It asks the user's approval on a card; end your turn, then call it
  again with the same pack and the `approval_id` for the result.
