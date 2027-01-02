**Your AI team, run from one desk.** Tell it what you need, the way you’d tell a colleague, or let it run on a
schedule while you’re away. Kriya One hands the work to a team of AI helpers, keeps an eye on them, and brings it
back for your OK.

This guide describes every part of Kriya One and how to use it. It is part of the app, so it works without the
internet. New to Kriya? Start with [Getting started](/help). You can also ask the assistant: “how do I …?” — it
answers and links the right section here.

## The screen

The chat page has four parts:

- **The top bar**: your assistant's status (a dot: point at it for Ready, Working …; see
  [The status in the top bar](#the-status-in-the-top-bar)), the engine chip (for example *Claude Code · opus*),
  how much of the conversation's context is used (**ctx**; point at it to see at what level the assistant compacts by
  itself: it turns amber from there), and the buttons: **Talk**, **Spoken replies** (speaker),
  **Beeps** (bell), the **Settings menu** (sliders), **Help** (?), **Interrupt**, **Restart**, **Theme** (each click
  switches: your system's, light, dark, high contrast; see [Look](#look)) and **Full screen**.
- **The chat** on the left: your messages, the assistant's replies, progress notes and approval cards, with the
  message box at the bottom.
- **The canvas** on the right: what the assistant makes for you, one tab per item. Drag the bar between chat and
  canvas to resize them.
- **The ⋯ menu** at the end of the canvas tabs: the views **Workers**, **Tools**, **Memory**, **Agent console** and
  **Terminal**, **Kriya One settings**, and **Review mode**.

On a phone, **Chat** and **Canvas** each fill the screen; the two tabs at the top switch between them. A dot on
Canvas means something new is there.

## Chat

### Sending a message

Type in the message box and press **Enter**. **Shift+Enter** starts a new line. You can go on writing or talking while
the assistant works: say one thing in several messages, or add what you forgot. What you send goes into the running work
at once, and one reply covers all of it. Under the message you see where it is:

- **Goes in at the next step**: the assistant reads it as soon as the step it is on is done.
- **Taken in**: it has read it. If a long command runs just then, Claude Code moves that command to the background, so Kriya may
  answer before it has ended.
- **Waits until this is done**: it comes after the work that runs now. Codex and Antigravity take messages only then,
  and so does a conversation that is being compacted.
- **Not read: you pressed Stop**: send it again if you still want it. **Stop** ends the work and what you added to it.

You don't need special commands: say what you want in plain words (“compact the conversation”, “switch to Sonnet”).

### What you see in the chat

- **assistant**: its replies. Spoken replies have a small speaker button to play them again.
- **note**: progress notes it posts while it works.
- **N steps**: a folded list of what it did (open it to see the steps).
- **Approval needed**: a card where you approve, deny or ask for changes (see [Approvals](#approvals)).
- Worker updates, with a link to the worker in the Workers view.
- **N updates** (next to the message count): things it said on its own later, for example when a worker finished.
  Press ▶ to hear them or ✕ to dismiss them on every device.

### Compact and Clear

The two buttons above the chat:

- **Compact**: the assistant saves what matters to memory, writes a summary, and keeps only the last 3 messages. It
  continues from the summary. On the Claude Code engine it also compacts by itself when the context reaches 70 %
  (Settings → AI engines & models → Signed-in engines → **Workers use by default** → **Compact by itself**), at the
  end of a turn, even while it is busy: the next message waits for it. Before a compaction the chat is kept, and the
  assistant can search it later together with its memory.
- **Clear**: empties the chat and starts a fresh conversation **without** saving anything. Memory, skills, canvas
  items and workers stay.

### Interrupt and Restart

- **Interrupt** stops the current turn. (On a clicker: hold ▼.)
- **Restart** restarts the assistant's session; the conversation is kept. Use it if it seems stuck.

### The status in the top bar

The dot at the start of the top bar is the assistant's status: point at it for its words: **Ready**, **Working**,
**Starting**, **Needs attention**, **Exited** or **Not running**. When the assistant can't start, it says why instead,
for example **No AI engine is ready: sign in to one in Settings → Sign-ins → AI accounts**: no AI account is signed in
(or its sign-in ran out). Sign in there (in Advanced also AI engines & models → **Signed-in engines**) and the
assistant starts. The percentage next to it (**ctx** in the full bar) is how full the
conversation is. With a Claude plan you also see the 5-hour and weekly limits, and a pace chip (how much of the week's
limit you should have used by now). The **usage timers** count your screen time today and since your last break; click
them for the break reminders.

## Talk and voice

### Talking

- Press **Talk** (or **Tab**, or **F8**), speak, and press it again to send. A live transcript shows while you talk.
  **Tab** talks from the page, the panel's buttons and the message box (what you typed stays there); in other boxes,
  dialogs, menus and canvas pages, and with Shift, Tab moves the focus as usual. **F8** works from anywhere, even
  while another box has the focus. Change them in ⋯ → **Keyboard shortcuts** (see
  [Keyboard shortcuts](#keyboard-shortcuts)); **F8 only** there gives Tab back to moving the focus.
- **Esc** while recording cancels that recording.
- While a recording runs, the blue **Send** button sends it too (as does the mic's own send icon, and Enter in an
  empty message box). To keep Send for typed text only, turn off Settings menu (sliders) → **Voice settings…** →
  **Send button sends the recording too**.
- **Hands-free**: Settings menu (sliders) → **Hands-free: send automatically when I stop talking** (or Settings →
  Voice): talk any time and a pause sends it, whichever way voice runs (this browser, the built-in voice or a speech
  server). It first measures the room's background noise for a second or two (**Calibrating background noise…**, then
  **Listening**); **Re-calibrate** measures again after the room changes. **Silence before sending** (0.5–3
  seconds, usually 1.0) sets how long Kriya waits after your last word. It doesn't listen while Kriya is speaking.
- On a presentation clicker the main button (**Tab**) talks too (twice: about the item on screen). Once this browser
  has seen the clicker's own keys (▲ or ▼), or a Kriya Host sends the clicker's presses, a press runs once: the
  keyboard's Tab and the clicker's are never both run. See [Clicker](#clicker).

### Hearing replies

- What you say gets a spoken answer. The **Spoken replies** button (speaker) turns this on or off; typing makes
  the conversation silent again.
- Press the speaker next to a message's time to hear it again.
- The **Beeps** button (bell) turns the sound cues on or off: a chime when it starts thinking, quiet ticks while it
  waits. The Settings menu (sliders) has each cue and their volume.
- With spoken replies on, approvals are announced: “Approval needed: …”.

### Voice-only mode

One large button and nothing else, for talking to the assistant on a phone (or anywhere). Two tabs above it choose how:
**Tap to talk** (tap to talk, tap again to send) or **Hands-free** (just talk; a pause sends, after a short calibration
of the room's noise, with **Re-calibrate**). Under the button it says what is happening: *listening* (with the time), *sending*, *thinking* or *speaking*;
the reply is spoken (even with the speaker button off) and the last exchange shows small below.

- Open it with the **Voice** switch (audio-lines icon) in the top bar on a phone, the **⋯** menu → **Voice-only mode**,
  or the Settings menu (sliders) → **Voice-only mode**. The panel opens in it again next time, until you leave it.
- A tap while it thinks talks over it; a tap while it speaks stops the reply and starts a new take.
- **Cancel** (×) under the button, or a swipe down or sideways, drops the take: nothing is sent. While a reply plays the
  same button says **Stop**. **Repeat** says the last reply again.
- **Full panel** (top right) goes back.

### Keeping the screen awake

On a phone the screen doesn't sleep while you use Kriya: while you talk and your recording is sent, while Kriya works on
what you said or typed on this device, while a reply is spoken, and for a minute after your last touch (5 minutes in
voice-only mode). The OS view does the same, also while you use an app in it. One request keeps the screen awake for 10
minutes at most, so a long or stuck job doesn't empty the battery. In the background, or when you turn the screen off
yourself, it sleeps as usual.

**Keep screen awake** has **Off**, **In use** (the default, as above) and **Always** (as long as Kriya is open and in
front). It is one choice for both views, kept in this browser:

- **OS view**: Settings → **Voice** → **Keep screen awake**.
- **Classic**: Settings menu (sliders) → **Voice settings…** → **Keep screen awake**.

The line at the setting says what happens now: the screen is kept awake, it isn't needed now, your device refused it, or it
isn't possible here. A device mostly refuses because of its battery saver or a low battery: turn the saver off or charge
it. Kriya tries again by itself for a while, and when you tap. It needs https and a browser that can do it: Chrome, Edge
and Samsung Internet on Android, Safari 16.4 and later on iPhone, Firefox 126 and later.

### Where speech runs

Settings → **Voice**. In Express that is one page: **Talk to your assistant** (on or off), **Your assistant’s voice**,
**Language you speak**, **Hands-free**, **Silence before sending** and **Try it**. Advanced has four parts: **Voice**, **How voice runs here**,
**Models** and **Words to get right**.

**Voice** (Advanced) is where speech runs:

- **Native background service (recommended)**, the default: speech-to-text and the voice run in a background service
  on this computer (ONNX Runtime, or audio.cpp if you choose it), so it works in every browser and on your phone. It
  sleeps when you are quiet and then uses no memory. **How voice runs here** draws where your voice goes, the speech
  engine and the memory it uses now.
  On a new Windows PC this may need a free component from Microsoft, the Visual C++ Redistributable (x64). Kriya says so
  before it downloads anything, with a link to Microsoft's download. Install it, then set up voice again.
- **In this browser**: speech recognition and the voice run in the browser you use Kriya in. The models download
  once; **Download now** gets them ahead of time. Speech-to-text is **Automatic** on a new install: each browser gets
  the model that suits it: **Parakeet 110M** on a PC whose GPU passes a quick self-test, **Moonshine base** where it
  doesn't, or **Fluid Speech Mini** on a Mac with Apple silicon (Whisper when the language you speak isn't English).
  The five English models, lightest first: **Moonshine tiny**, **Moonshine base**, **Parakeet 110M** (about 100 MB,
  more accurate, Indian English too; it writes numbers as digits), **Fluid Speech Mini** (about 300 MB: try it if your
  computer has a strong GPU) and **Parakeet Ultra** (about 500 MB, the most accurate; heavy: it may slow other pages).
  The two heavier ones are never picked for you outside a Mac: choose them yourself. They load on your first take, not
  with the page, and let go of the GPU after about two minutes without one. If a heavy model takes more than half a
  second per second of speech here (or stalls), the card and the voice overlay say so, with a switch to Moonshine
  base. If you chose a model before, it stays, and the card says when a better one is available for this computer
  (**Use the recommended model**).
  For the voice there is **Paradee (tiny)**, a very small one that runs on any computer: **Heart** is built in and works
  offline at once; the other nine download when you choose them (about 5 MB each) and stay on this computer. It speaks
  English only.
- **Voice servers**: your own speech-to-text and text-to-speech servers (added in AI engines & models → **Add-on
  services**, see [AI engines & models](#ai-engines-and-models)), with a voice picker, a **Language** picker
  (**Auto-detect** or a language the server supports, such as English, Indian English, Hindi, Kannada, Tamil, …) and
  **Test**. While one of them is down, this browser's voice stands in for it (**When a voice server is down, use this
  browser's voice**, on by default): the voice overlay and the title bar say so, and your servers are used again as soon
  as they answer.
- **Off**: type only.

**Models** (Advanced; the **Voice models** card) lists the listening model (speech-to-text) and the speaking model of
the background service, each with its download size; **Automatic** names the one picked for this computer. With less
than 6 GB of memory that is **Moonshine tiny** (28 MB) for listening and **Kitten TTS nano** (23 MB) for speaking;
otherwise **Parakeet 110M** (101 MB; **Fluid Speech Mini**, 299 MB, on a Mac with Apple silicon) and **Supertonic 3**
(399 MB). Bigger models are more accurate and use more memory. A model you pick yourself stays.

**I chose another model and it still sounds the same:** the new one is still downloading, and the one before is used
until it is ready. The line under your choice says how far it is, and offers **Try again** if the download failed.

**Words to get right** (Advanced; the **Vocabulary** card) holds names and words speech recognition should get right
(and what they are misheard as). The assistant may suggest some: a whole list is one approval card, where you untick
any you don't want (right after it read outside content, such as a web page, each word asks on its own). **Manage
words** opens the **Vocabulary** page: search the words, change or remove one, add more. **Import a list** takes a
pasted list or a file: a table "Word | Sounds like", lines "word: a, b", or a .csv file with the word first. It shows
each word it will add before you press **Import**. The microphone needs HTTPS or this computer itself (see
[Open Kriya from other devices](#open-kriya-from-other-devices)).

### The Settings menu (sliders)

The sliders button in the top bar opens a menu: **Voice audio** (compressed or WAV, for slow connections),
**Failed recordings…** (voice messages that weren't sent: resend or save them), **Voice feedback** (the cues),
**Updates** (read updates aloud, auto-play), **Hands-free**, **Voice-only mode**, **Voice settings…** (keep the screen
awake, what Send does while recording), **Clicker…**, **Clicker playground…**, **TV layout**, and
**Update / reload app**.

## Canvas

### Tabs and versions

Everything the assistant makes for you opens on the canvas: a page, a document, a report, an image, a PDF, a web
address or an app. Each item has its own tab:

- A **vN** badge means it has several versions. The item bar above it has a version picker (“v2 · shorter intro”).
  Only the newest 5 versions are kept, plus any you reviewed or approved.
- A **dot** on a tab means it waits for your approval.
- **×** closes a tab (its files stay). To get it back, open the list of canvases (the layers button at the end of the tabs):
  **Recently closed** has the last 20. One click opens an item again, at the version it had. Deleted items are not there.
- The item bar also has **Point** (see below), **Reload** and **Open** (in a new browser tab).

When you ask for a change, the assistant publishes the next version of the same item; it shows by itself.

### Deleting an item and its files

To delete a canvas item for good, open the **⋯** at the end of its item bar and choose **Delete…**. The confirmation
shows the item, the folder it was made from, how many files that holds, their size and the first few names. **Also
delete its files** is ticked when that folder is in the assistant's workspace (its drafts, workspaces, uploads and
public folders); untick it to keep the files. Your click on **Delete** is the approval.

You can also just ask: “delete the landing page draft”, or “delete that folder”. The assistant then asks your
approval on a card listing exactly what goes (you can untick some), and deletes only that once you approve.

Only the assistant's workspace can be deleted this way: never its memory, settings, sign-ins, tool data, skills, a
shared folder you haven't allowed, or anything a link points to outside the workspace.

Deleted things go to **Recently deleted** (the canvas **⋯** menu) for 7 days: press **Restore** to put an item and its
files back where they were. After 7 days they're removed for good.

### Canvas apps

A canvas item can be a small web app the assistant builds for you: a tracker, a calculator, a form, a dashboard.
It runs on the canvas, remembers what you do in it (even after a reload), and can have a small server of its own
when it needs one. An app can send a message to the assistant or ask you to decide something; a decision is always
confirmed by you in Kriya's own window, never by the page. Kriya's tools have apps too (for example the file
downloader); the assistant opens them on the canvas when they help.
When Kriya changes a tool, only that tool starts again, in every running session; if the new version does not start, Kriya
keeps the old one and says why.

The assistant's **web browser** shows a live view on the canvas. When a page opens a pop-up or a new tab (a sign-in
or payment window), the view follows it, and a small tab strip shows the page and its pop-ups: click one to show it,
× to close a pop-up; the view goes back to the page when the pop-up closes. The view's ⚙ menu has **Each pop-up in
its own canvas tab** (off by default): then sign-in, payment and other pop-ups open as canvas tabs of their own next
to the browser view, and close when the pop-up closes. The assistant also works inside forms embedded from other
sites (card payment, sign-in boxes).

Ask for one in plain words: “build me an app to track my calories and see if I’m within today’s limit”, or “a shared
expense list for my flatmates”.

### New App Wizard and putting an app online

Every app you build in Kriya One is independent: some stay private as a **Kriya tool** inside Kriya One (no Publish
panel), while others can be put online on your own Firebase / Google Cloud project.

When you describe an app in chat, the assistant first analyses your description to pick the right data layer — browser
storage (`localStorage` / `IndexedDB`) for personal or no-data apps, **Cloud Firestore + Google sign-in** (serverless,
no server instance cost, free Spark quotas) for shared lists and collections, or **Postgres** for relational SQL
(joins, transactions, monthly reports) — and opens a short **New App Wizard** on the canvas asking only the questions it
could not infer. The proposal card shows the chosen stack, why it fits, what it costs (free tier vs. paid), and
alternatives (such as keeping it as a personal Kriya tool).

Once built, each publishable app keeps its own choices and publish state in `app.json` inside its folder and shows a
**Publish / Status** button right on its canvas bar (and in its **⋯** menu) — personal Kriya tools show no Publish
panel. Every live publish creates a temporary preview link first, opens an approval card naming the app, project,
site, and exact files, checks `firestore.rules` before deploying Firestore apps, and supports one-click rollback from
the app's Publish / Status panel. Sign in once to your Firebase / Google Cloud account under Settings → **Files &
publishing** → **Publish websites & apps**.

<!-- agents -->**AI agents can use this app (MCP).** Tick this in **Add New App** → **Publishable web app**, and Claude and other AI agents
can work with the app once it is online: see entries, add and change them. Each person signs in and agrees first, and an agent
can do only what that person can. Such an app always keeps its data online (Firestore with Google sign-in).

- Going online needs Google's pay-as-you-go plan (Blaze). The Publish panel says if it is missing; switch it yourself and
  set a budget alert. Kriya never changes your billing.
- When it is live, the Publish panel shows the address to give to the agent, with the steps for Claude.
- To take access back, open **See or take back access** there, or **AI agents with access** in the app.<!-- /agents -->

### VS Code

VS Code runs right on the canvas, for reading and editing code and files. Open it from the ⋯ menu → **VS Code**, pick
a folder (your shared files, the assistant's drafts, its micro apps, canvas pages, workers' folders) and press
**Open**. Its colours follow Kriya's light or dark theme. It starts when you first open it and stops by itself after
15 minutes with no VS Code window open; it uses your Kriya sign-in, so there is no password of its own. Extensions come
from Open VSX. Its terminal, tasks and debug consoles run inside the [safety fence](#security-and-logins), like the
assistant's own commands: they can't read your sign-ins, keys or the vault, and reach only allowed hosts.

Or ask the assistant:

- “Show me the source code of the habit tracker”: VS Code opens on that app's folder, in front.
- “Open README.md at line 40”: the file, at that line.
- “Show me the diff of what you did in the habit tracker”: VS Code's diff view with every changed file. By default
  it shows the changes not committed yet (or what the last commit changed); you can also ask for “since the branch
  point”, “everything changed today” or “since commit a1b2c3d”. A folder that isn't a git repository has no history
  to compare with, and the assistant says so (a canvas page compares with its previous version).
- “Bring VS Code back”: it comes to the front again.

### Point & say

Press **Point** on the item bar to review an item by pointing: click to drop a numbered pin, or drag to draw a box,
then type or say what should change for each one. **Send review** sends every pin, its note and a screenshot. The
assistant replies with a numbered list that matches your pins and publishes a new version. **Last review** shows your
previous pins again.

### Review mode

Review mode shows one item full screen. Turn it on with the eye button at the end of the tab row, the **R** key, the
⋯ menu, or ask (“full screen”). Leave it with **Esc**, **R** or the button top right. Switch items with
**Alt+PageUp** / **Alt+PageDown**. A small dot at the bottom left shows what the assistant is doing; approvals stay on
screen.

## Approvals

The assistant never sends, publishes, posts, pays or deletes anything without your approval of exactly that
action. When it needs one:

- an **Approval needed** card appears in the chat,
- a bar appears under the canvas item it is about, and
- its tab gets a dot.

To decide:

- Press **Approve** (a comment is optional), or write what should change and press **Request changes**.
- Press **Deny** to say no. You can write a reason first; you don't have to.
- Or say it: “approve”, “yes, go ahead”, “looks good”, or “request changes: make it shorter”. With several waiting,
  it asks which one.
- On a clicker, double-press to answer the item on screen.

Your decision goes straight to the assistant, which carries on. A card may show a ⚠ warning, for example when the
request comes right after it read an outside web page or email, or goes to a new recipient: read those carefully.
Each approval can be decided once.

## Memory

The assistant remembers facts about you and your work as small notes (one fact per file), and keeps an index of
them that it always reads. It saves things by itself as you work, and never saves passwords or secrets.

### Seeing and editing memory

⋯ → **Memory** opens the Memory view on the canvas:

- **Changes**: every change to the memory files, newest first: when, which file, and who made it (the assistant, a
  worker, you, or something outside Kriya). Click one to see the lines added and removed; **Undo** puts the file back
  as it was before that change (the undo is listed too). A change made soon after the assistant read untrusted
  content (a web page, an email) is marked **After untrusted content**.
- **Learnings**: what workers learned. When a worker finishes it can report a few short tips for the next worker on a
  similar job (“three.js r187: PCFSoftShadowMap is deprecated, use PCFShadowMap”, “start dev servers on a high random
  port”). They are kept here with the worker, its engine and model, the kind of task and the date; one reported again
  shows **seen 2×** instead of a copy. New workers on similar tasks get the most relevant ones in their brief, under
  **Notes from earlier workers** (as facts, not instructions). **Pin** one to prefer it, **Hide** it to keep it out of
  briefs, **Delete** it if it is wrong; the box at the top says whether new workers get them (off, from any worker,
  or only from the same engine and model) and how many. Kriya removes instruction-like text, tool-call text and links
  to unknown sites from a learning; one it had to clean is marked **Guarded** and is used only after you pin it. Tips
  from a worker that read untrusted content (an email, a web page) are marked **Untrusted worker** and are never used.
- **Memory**: the index (MEMORY.md) and one file per note. Click one to read it.
- **Skills**: each skill's SKILL.md (see [Skills](#skills)).
- **Platform → CLAUDE.md**: the assistant's own instructions (read only).

Edit a file in place and press **Save** (or **Ctrl+S**, **Cmd+S** on a Mac). **Delete** removes a note. **+ New file**
adds one (`memory/<name>.md`).

### Telling it what to remember

The easiest way: just say it. “Remember that I prefer short answers.” “Forget my old address.” “What do you remember
about the newsletter?”

### Past conversations

Before a compaction the chat is kept, and the assistant searches it together with its memory, by words and by
meaning: “what did we decide about the lease last week?” finds it even after the conversation was compacted. A fact
can say when it was true; the current one comes first and an old one is shown as history. Every change to memory is
logged (⋯ → Memory → **Changes**), and the assistant can undo one when you ask (“undo the last memory change”).

## Files and Outputs

### Giving it files

Press the **paperclip** next to the message box, or paste or drag files onto it. They upload as soon as you add
them (up to 200 MB each), with a progress bar, cancel and retry. A message waits until its files are uploaded.

### Getting results

- Finished work goes to the **Outputs** folder (`/shared/Outputs`), and the reply gives you a link. Click it to open
  the file (PDFs open in the built-in viewer).
- On the computer Kriya One runs on, the shared folder is `~/Kriya/<name>/shared` (the default name is
  *assistant*), so your outputs are in `~/Kriya/<name>/shared/Outputs`.
- Ask “let me download …” and the assistant opens the **file downloader** on the canvas: previews, **Download**,
  **Copy link** and **Download all as .zip**. Download links last 7 days and only work for you, signed in.
- Ask for a presentation, a document or a spreadsheet and you get a .pptx, .docx or .xlsx file, checked before you get it.
  These files have not been tried in Microsoft Office yet: look them over before you send them on.

### Your own folders

Settings → **Files & publishing** → **Shared folders** lists the folders of your computer the assistant can open,
each read-only or read & write. To add one, press **Choose folder…** (tick **Read-only** first if it should only
read), or type its path under **Or enter a folder path manually** and press **Share folder**. **Stop sharing** takes
one away: the folder and its files stay on your computer.

### File search

Settings → **Files & publishing** → **Search my documents** (the **File search** card) finds your documents by
meaning (“the invoice from March”). It needs your own embedding service (add one in AI engines & models → **Add-on
services**). **Nothing is indexed until you pick folders**: press **Add
a folder…**, open the folder you want and press **Index this folder**; **Leave this folder out** keeps a folder inside
a picked one out. Only documents are indexed (Markdown, text, PDF, Word, CSV, HTML; no code), `.gitignore` and
`.kriyaignore` are followed, and a folder of more than 20,000 documents is counted first and waits for your
**Index them**. Indexing runs in a background process and pauses while the assistant is busy, so the chat stays
responsive. Document text goes only to your own embedding service. After an update from 0.4.13 the old index is
cleared and the card asks you to pick folders.

## Skills

A **skill** is how the assistant does a recurring job: a short recipe (a folder with a SKILL.md, and sometimes a
small script) that it follows the next time, so it goes right the first time.

### Seeing your skills

Settings → **Work & automations** → **Skills** (Advanced) says how many there are; **View all skills** lists them, with
where each came from (*learned*, *yours*, *built in*), what it does and when it was updated. Type to search, or show
only those that are off or need fixing. For each one:

- the **On / Off** switch (off: the assistant leaves it out),
- **Open**: read or edit it in the Memory view,
- **Delete**: removes the skill and its folder.

**Let Kriya write new skills as it learns** (on by default): with it off, the assistant uses the skills it has and
writes new ones only when you ask.

### Adding a skill

- After a job that will come back, say “**remember how to do this**” (or “make a skill for the weekly report”).
- With learning on, it also writes or improves skills by itself after such jobs.
- Or write one yourself: ⋯ → Memory → **+ New file** → `skills/<name>/SKILL.md`.

A new skill is on at once. Several skills are built in, including **write-a-skill** (how to write a good skill) and
**3d-studio**.

### 3D Studio

Ask Kriya to design a physical part or gadget and it builds an interactive 3D page on the canvas: turn, measure, cut
open and explode the model, adjust sizes with sliders, test moving parts under physics, check estimated loads and
build steps, and download STL, STEP and 3MF files for 3D printing or CAD. Works offline with no extra install.

Try asking:
- “Design me a cable clip for a 22 mm desk edge.”
- “Make a 3D printable phone stand angled at 60 degrees with a slot for the charging cable.”

## Workers

For big or long jobs (research, a batch of edits, a build) the assistant starts **workers**: helpers that work in the
background while it keeps talking with you. You don't start them yourself; ask (“use a worker to …”) or the
assistant decides. When one finishes, its result arrives in the chat.

### The row of workers above the message box

While workers run, each has a small icon above the message box. Click or tap one for a small preview: its name and state, how
long it has been running, what it was asked, its latest note, a question it is waiting on, and the computer it runs on. **Open
details** goes to the full view. Esc, a click outside or a second click closes the preview; the chat stays where it was.
**+2** shows the rest.

### The Workers view

⋯ → **Workers** (the badge counts the running ones) lists them, newest first. Open one to see:

- its status, the engine and model it runs on, **Tools the model got** (full tools, or a slim toolset such as shell +
  image + web), and its cost,
- its **task**, how it should work and how it must check its work (formatted as written: bold, lists, code and
  links, which open in a new tab; a long brief is folded until you click **Show the whole brief**),
- its **progress** notes and a live view of its session (**Screen**),
- its **Transcript** (the switch above the screen): the whole session step by step, read-only: what it was asked,
  what it said, each tool it used with what it passed and got back. Steps that were **denied** (by the worker's
  permissions or the safety fence) are marked red, steps that **failed** amber; **Denied & failed** shows only those.
  Passwords, keys and tokens are shown as [REDACTED]. You can also ask the assistant (“why is that worker stuck?”):
  it reads the same transcript. Workers can't read each other's transcripts.
- **How it was done**: a whole page with the steps the worker took, as a timeline you scroll from top to bottom
  (worker started, read this file, wrote this file, started a web server, opened the page in the browser, took a
  screenshot, …), not the files' contents. Runs of the same kind are one row ("Read 4 files: …"): click a row for
  its items, the full command, the file and a short excerpt of the result. Denied steps are red and failed ones
  amber, with the reason; a step that failed and then worked shows "1 failed try first". The headings are the
  worker's own progress notes; "4 min later" marks a pause. At the top: how many files it read and wrote, commands,
  pages, screenshots (with thumbnails), denials, failures and how long it took; at the bottom its result, cost and
  tokens. **Show only** narrows it to files, commands, the browser or the problems. While the worker runs the page
  refreshes by itself. **Copy as text** copies the whole timeline as plain text (what the assistant reads), to paste
  into a message or a note. The assistant can tell you the same ("how did that worker do it?"). It works for every
  engine: Claude Code, Codex, Antigravity, OpenCode, Pi and Qwen Code (and the Transcript too). For a worker that
  ran before Kriya One 0.4.15 on another engine you see only its last turn.
- **Its own test servers.** Each worker (and the assistant) gets its own block of 20 localhost ports, from `$PORT`
  (`$KRIYA_PORT_BASE` to `+19`), and is told to start its test servers there, so two workers' servers never collide.
  With the safety fence on, a worker's commands reach only the servers its own commands started: another worker's
  test server answers "not a server this session's commands started". The test browser still opens the worker's own.
- its **result**: a summary, how it was checked, links to its **Outputs**, and the **learnings it reported** for later
  workers (if a worker stops without calling `finish`, Kriya records it as **ended without report** with its last output),
- **Notes from earlier workers in its brief**: the learnings it was given (see Memory → **Learnings**),
- **Message …**: send it a note or an answer, and **Stop**.

Workers on another computer (host workers, see [Devices](#devices)) are listed too, with “on <machine>”, and any
approvals they need show at the top. Their **Transcript** and **How it was done** are read from that machine through
Kriya Host (only that worker's own session, nothing else there) and kept once the worker has finished, so they still
show when the machine is offline. A task job (a script, no AI) shows a short timeline: started, the script, its exit
code and the end of its output. If the machine's Kriya Host is older than 0.4.15 you see “Update Kriya Host on
<machine> to see this”. While workers run, a watchdog checks on them every few minutes; to change
it, open the Settings menu (sliders) → **Clicker…**: the dialog has a **Watchdog** section.

Workers normally run on the assistant's engine. Ask for a worker on your local model for simple, mechanical jobs
(see [AI engines & models](#ai-engines-and-models)).

A worker gets only the tools its kind of job needs (Settings → AI engines & models → Signed-in engines → **Workers use
by default** → **Tools workers get**). You can also set an engine's **Worker toolset** (or ask the assistant to start
one worker with `toolset: "shell-web"` or `"shell"`): **Shell + image + web** gives the model a shell, one image viewer
when the model sees images, web search and fetch where the harness supports them (Pi has no built-in web tool), and
Kriya's progress / ask / finish tools (supported on Claude Code, Pi and Qwen Code; Codex, Antigravity and OpenCode show
"shell toolset not supported", keep their full tools, and offer an optional soft-steering tick-box). Applies to workers
only; the assistant keeps all its tools. When a worker takes a browser screenshot it gets the picture directly and a
copy in its own folder (`.screenshots/`); the browser's own folder, with your logins, stays closed to workers. With
**Web DevTools** on, a worker building a web page checks it in Web DevTools' clean test browser (console, network,
screenshots); the web browser, which has your logins, is for real sites.

Workers keep no notes of their own between jobs (Claude Code's auto-memory is off for them): what they learned goes
into their report, and from there to Memory → **Learnings**.

### The Fleet map

At the top of ⋯ → **Workers**, the **Fleet map** button (with a line like “10 workers live · 4/5 machines online”)
opens a map of where every running worker is: **Kriya One** in the middle (its name, version and the computer it
runs on, how many workers are live and how many machines are online, and the workers on that computer), and each
computer joined with Kriya Host above and below it. **Back** (or Esc) returns to the list.

- A machine's card shows its Kriya Host version, how many workers run there and an **engine badge** per kind
  (Claude, OpenAI/Codex, Gemini/Antigravity, a local model, a task job) with a count. An amber **↑ 0.4.14** means a
  newer Kriya Host is out: Settings → **Your computers** updates it.
- Busy machines are drawn with **moving dots** on their line, in the engine's colour. A machine that serves a model
  or a service (from Settings → **AI engines & models**) has a dashed card that says what it serves; a green dashed
  line means it feeds the local-model workers. Offline machines are faded, with when they were last seen.
- Click a card (or a badge) for its details: each live worker with its task, engine, model, effort and how long it
  has been running, and **Open worker** to go to that worker.
- With more than 8 machines, busy machines and model servers keep their own card; the other ones are folded into
  **+N idle** and **N offline**: click one to see its machines.

The map follows the workers as they start and finish. With reduced motion turned on in your system, the dots stay
still and the busy lines are just drawn stronger.

## Settings

Open the settings from ⋯ → **Kriya One settings** (or the address `/setup`). The first page has a search box
(“vault”, “voice”, “phone”: Enter opens the first match) and a tile per section; **All settings** at the top of the
side list comes back to it. **Open chat** (top right) goes back to the chat. You can also ask the assistant to change
many settings for you; some changes wait for your approval.

Settings has two modes, switched at the top of every page: **Express** (what a business needs, in plain words) and
**Advanced** (every technical control). Nothing is lost when you switch. Sections that only Advanced has are marked
**Adv** in the side list; below, “(Advanced)” marks what only Advanced has. In Express, a search also shows those
under **More in Advanced**; one opened from there says **Advanced setting**, with **Switch to Advanced** and **Stay in
Express**. The **At a glance** card on the first page shows how everything is doing.

Lists that grow (skills, automations, words, keys, saved logins) have a page of their own: the setting shows how many
there are and a button. On the page, type to search (`/` puts the cursor there, Esc clears it); it shows 50 at a time.

### Your assistant

- **Name & logo**: the assistant's name, your business name, a logo, and (in Advanced) an optional brand design file (`DESIGN.md`) with your brand's colours, fonts and spacing so pages and slides match your look.
- **How it should work**: how the assistant should work, written as you would tell a new team member: the tone, what
  it may do on its own, and what it should always ask you first.
- **Its AI brain** (Express): which of your signed-in AI accounts the assistant thinks with. **Use this** switches;
  it restarts in a few seconds and the conversation is kept. An account not signed in yet says **Sign in ›**.
- **Helpers & what they learned** (Advanced): whether new workers get **notes from earlier workers** (the learnings
  in Memory → Learnings) in their brief: from any worker (the same engine and model first, then the same kind of
  task), only from the same engine and model, or off; and at most how many (1 to 5, 5 by default). Each note goes in
  as a summary: its first sentences, up to 4 and at most 400 characters; Memory → Learnings keeps the full text.

### AI engines & models

Advanced only (in Express: Your assistant → Its AI brain, and Sign-ins).

- **Signed-in engines**: every engine in one list: **Claude Code** (a Claude Pro/Max plan or an Anthropic Console
  account), **Codex** (ChatGPT Plus/Pro/Business or an OpenAI API key), **Antigravity** (a Google account) and a
  **Local model** (your own model server; no sign-in), each with its sign-in state and usage. Each row has **Sign
  in**, or **Sign out** once it is signed in (it asks first; if a sign-in is left behind, the engine's box offers
  **Force sign out**). Mark the one the assistant runs on **Default** and press **Use this engine**: Kriya One
  restarts onto it and the conversation is kept. Open an engine for its model, effort and **Worker toolset** (**Full**,
  **Shell + image + web**, or **Custom…**; applies to workers only — the assistant keeps all its tools). Sign-in happens with the engine itself; Kriya never sees your
  password or token. **Check again** asks every engine again. The **Open source** tab makes engines from a harness
  (Claude Code, Codex, OpenCode, Pi, Qwen Code) and a model of yours (each engine also has a **Worker toolset** setting, and
  Pi uses your model endpoint's probed context window automatically). The **Workers use by default** tab picks an
  engine, a model and an effort per kind of task (the effort list shows what that engine supports; "Engine default"
  leaves it to the engine), and **Tools workers get**: the tools a worker of each kind gets when the assistant doesn't
  name them (built in: coding gets the web browser and file search, plus the code graph and Web DevTools where they
  are on; research the web browser; images and mechanical jobs none). Check or uncheck tools per kind, or **Built-in**
  to go back. Mail, the phone and the desktop are in no list: the assistant names them for the one worker that needs
  them. The same tab has **Keep the assistant free** and **Compact by itself** (the assistant at 70 %, each worker at
  80 % of its context, by default).
- **Your own models**: language-model servers on your machine or network (Ollama 0.14+, llama.cpp, vLLM, LiteLLM).
  Choose what they are used for: workers when you ask, all workers, or the main assistant (the engine).
- **Add-on services**: the servers Kriya talks to: speech-to-text, text-to-speech, embeddings (for file search) and
  image generation. Add one by its address and Kriya checks what it is; speech-to-text and text-to-speech services also
  have a **Language** picker (**Auto-detect** plus the languages the server supports, or a common list) used for voice
  chat, Point & say and audio narration. You can also just tell the assistant: “the TTS runs at 10.0.0.20:8178, set it
  up”.

A local model is private and costs nothing per use, but plans and recovers from mistakes less well: give it bounded,
routine jobs and keep careful work on a large model.

The engine chip in the top bar shows the engine and model; click it to switch models quickly. For Claude it
lists the models your Claude Code offers; if you never picked one, the assistant uses the newest Opus. With Antigravity a
**Quota** chip shows the tightest limit left.

### Sign-ins

- **AI accounts**: a tile per AI you may already pay for: **Claude**, **ChatGPT** and **Google Gemini** (Claude Code,
  Codex and Antigravity in Advanced), each **Signed in** or **Not signed in**. **Sign in** opens its sign-in (a link
  and a code, with the AI's own site); **Manage** shows it again; **Sign out** on the tile signs that AI out (it asks
  first; the assistant can't use it until you sign in again). The tiles for **Telegram** and **Publish with Google**
  lead to their own cards.
- **Chat apps**: [Telegram](#telegram).
- **Email**: the mail accounts your assistant may use, below.
- **Developer accounts** (Advanced): GitHub, below.
- **Google Cloud** (Advanced): Firebase / Google Cloud and the Google Cloud CLI, below. Firebase is also in Files & publishing → **Publish websites &
  apps**.

**Email**: the list has every mail account your assistant can use; add as many as you like.

- **Add Gmail**: turn on 2-Step Verification for your Google account, make an **app password**
  (myaccount.google.com/apppasswords) and paste it with your address. Kriya checks it, then keeps it in your Vault; the
  assistant asks you once after each start before it uses it.
- **Outlook and Microsoft 365** accounts can't be used yet.
- **Sign in again** shows when an account was signed out. **Remove** stops Kriya using an account and deletes its sign-in
  here; your mail stays where it is.

Ask for what you want by account ("what's new in my work mail?"). With several accounts every request to send says
which one the mail goes out from, and nothing is sent before you approve it. A Gmail you set up earlier stays first in
the list and goes on working.

**GitHub**: press **Sign in to GitHub** (it signs in with GitHub CLI, GitHub's own app: nothing to set up; on a
computer without GitHub CLI, Kriya first downloads GitHub's official release into its own folder and checks it, while
the button says **Preparing GitHub sign-in…**). Copy the
short code the card shows, press **Open GitHub** (or scan the QR code with your phone), enter the code and press
**Authorize github**. The card sees the sign-in finish by itself and shows your account, what Kriya may do on GitHub
(**Fewer permissions**, the default, is only what pushing needs; you can also allow GitHub Actions workflows), and when
it was last used. The assistant and its workers, also host workers on your machines, can then push with git and use
`gh` (pull requests, issues): the assistant can use git and gh, and it never sees the token; pushes still go through your approvals as before. Kriya keeps the sign-in on this computer
and the assistant never sees it. **Sign out** (on the GitHub card) signs GitHub CLI out, cancels it on GitHub and
deletes Kriya's copy. If you already ran `gh auth login` in the Developer terminal, the card offers **Use this GitHub
sign-in for Kriya's workers too**. Host workers on your machines use the machine's own GitHub login if it has one,
otherwise this sign-in (there is no setting for it). A `GH_TOKEN` you let commands use (Keys for tools, below) comes
first.

**Firebase / Google Cloud**: sign in once with your own Google / Firebase account so Kriya can put individual apps
online when you ask. Press **Sign in with Google (link + code)** (`firebase login --no-localhost`: open the link on any
device, check the 5-character session ID, paste the code back; **Open Firebase sign-in** opens your own browser, and
a computer without the Firebase CLI gets Kriya's own copy first, while the button says **Preparing Firebase tools…**), or expand **least-privilege service account key** to
connect a single-project JSON key. Credentials stay encrypted on this machine (AES-256-GCM, mode `0600`) and are never
readable by the assistant. **Sign out** (on the Firebase / Google Cloud card) deletes the saved credentials (your live
apps stay online). Each app sets its own Firebase project, Hosting site, preview, and rollback from its own **Publish /
Status** panel on the app itself.

**Google Cloud CLI** (Advanced): Google's `gcloud` tool, for looking things up in your Google Cloud and changing them
when you approve. It is not part of Kriya's own download. **Install** gets it from Google into Kriya's own folder
(about 70 to 105 MB, 500 MB on disk), with progress; no administrator is needed, and a `gcloud` of your own and its
sign-in stay as they are. Then press **Sign in**, open the link on any device, sign in with Google, and paste the code
Google shows. The card shows the version, the account and the project; type or choose another **Project ID** and press
**Save**. Common commands that only read (lists, descriptions, logs) run at once. Every other command waits for an
approval card that shows the exact command, account and project. The sign-in is kept encrypted on this computer and the
assistant never sees it. **Update to …** appears when a newer Kriya brings a newer version. **Sign out** deletes the
sign-in here and ends it at Google; **Remove** also deletes the tool. The Firebase sign-in is separate.

**AI engines on your other computers**: each computer joined with Kriya Host has its own Claude Code, Codex and
Antigravity sign-ins, in its dialog under Your computers (the **Engines** tab). **Sign in** there shows the engine's own
sign-in link and a QR code (Codex: a code to type there; Claude Code and Antigravity: a code to paste back). The
sign-in stays on that machine; install an engine in the dialog's **Harnesses** tab.

### Look

The theme: **Follow my system** (the default: light or dark as your computer or phone is set, and it changes when
that does), **Light**, **Dark**, **High-contrast light** and **High-contrast dark**. Your pick is kept for you, on every
device you sign in on. The **Theme** button in the top bar switches through them too.

### Voice

In Express, one page: **Talk to your assistant** (on or off), **Your assistant’s voice**, **Language you speak**,
**Hands-free**, **Silence before sending** and **Try it**. In Advanced: **Voice** (where speech runs, **Silence before
sending** and the **minimum mic level** for hands-free), **How voice runs here**, **Models** and **Words to get right** (the vocabulary). See
[Where speech runs](#where-speech-runs).

### Dictation in any app

In the Kriya One app (Mac, Windows, Linux), Settings → Voice → **Dictation in any app** types what you say into any
app: press the shortcut (**Ctrl+Shift+Space**, on a Mac **⌘⇧Space**; **Change…** picks another), speak, and press it
again. A small **Listening…** pill shows at the bottom of the screen without taking the focus; **Esc** or × cancels.
The words are pasted where your cursor is and your clipboard comes back afterwards. Turn on **Stop when I stop
talking** to finish with a pause instead (pressing the shortcut again still works).

- It is off until you turn it on, and uses the speech-to-text chosen under Voice; nothing goes to the assistant.
- On a Mac, allow Kriya One under System Settings → Privacy & Security → **Accessibility** (the card has **Open
  Accessibility settings**); until then the text is copied and you press ⌘V.
- On Linux it pastes with `xdotool` (X11) or `wtype` (Wayland on wlroots desktops such as Sway and Hyprland, and KDE); without them, and on GNOME's Wayland (it doesn't let apps type), the text is copied and you press Ctrl+V.
  Most terminals paste with Ctrl+Shift+V instead.

### Your computers, phone and network

- **Your computers** (Advanced): **Map & computers**: a map of your computers and the **Machines** card (join one,
  its guard, its engines). See [Kriya Host](#kriya-host-your-other-computers).
- **Remote access & network** (Advanced): **Who can reach Kriya** ([Open Kriya from other
  devices](#open-kriya-from-other-devices)) and **Network** (ports, “Can Kriya reach …?”, a disk soft cap).
- **Phone & devices**: **Use Kriya on your phone** (Express; the same card as Who can reach Kriya), **Kriya phone
  app** ([Phone](#phone)) and **On this computer** ([Desktop and clicker](#desktop-and-clicker), and **This device**:
  open full screen).

See [Devices](#devices).

### Security and logins

In Express, **Password & safety**: **Your password**, **Saved website logins** and **Safety** (“Your assistant is
protected”, or which safety setting is off). In Advanced, **Safety Shield**:

- **Overview**: the four parts that protect you (the command fence, folder access on your other computers, the network
  for commands, admin actions), each with **Open ›** to its setting.
- **Command fence** (the **Protection** card): what fences the assistant's engines and the commands they run on this
  computer (green: on): the OS guard (Bubblewrap and seccomp on Linux, Seatbelt on macOS, a Job Object and a
  restricted token on Windows). Guarded commands can't see your sign-ins, keys, vault or browser profile, and can't
  change the assistant's settings, memory or approvals; their network goes through Kriya's guarded network door. Red:
  unavailable on this computer, with why and the fix. On Linux that is the sandbox step (see
  [Linux: allow the safety sandbox](#linux-allow-the-safety-sandbox)).
- **Keys for tools** (the **Secrets** card): tokens and keys for tools and the assistant's shell (for example
  `GH_TOKEN`). Values are never shown again and never reach the chat. **Commands may use this** (off for every secret
  until you tick it) lets the assistant's commands use that secret, for example `GH_TOKEN` for `git push`. That, and
  **Remove**, are under **Manage keys**.
- **Saved website logins** (the **Vault**): logins and other confidential details the assistant's browser types into
  a web page for you, without the assistant seeing them. The first use in a conversation asks you; every use is logged.
  **Manage logins** finds, edits and deletes them; its **Uses** list has every use.
- **Login codes** (**One-time codes**): sign-in codes from email or an authenticator, so the assistant can finish a
  login.
- **Your password**: change your sign-in password.

### Files & publishing

- **Shared folders**: see [Your own folders](#your-own-folders).
- **Search my documents**: see [File search](#file-search).
- **Publish websites & apps**: the Firebase / Google Cloud sign-in (see [Sign-ins](#sign-ins)).

### Work & automations

Advanced only: **Automations**, **Skills** and the **Task board**. See [Automations and the task
board](#automations-and-the-task-board) and [Skills](#skills).

### Code tools

Advanced only.

- **Code tools**: **Diagrams with Graphviz**; **Code knowledge graph (gortex)**, which gives the assistant and
  workers a map of the code in the repos you list under **Repos gortex indexes** (add a repo's folder, **Remove** one;
  its worktrees and clones share the graph, and a worker in a worktree also sees its branch's own changes; nothing
  else is indexed). The assistant can ask to add a repo: you get an approval card with its path, size and file count.
  Copied-in libraries (three.js, jQuery, bundles) and files over 256 KB are left out (listed in the repo's
  `.gortexignore`). **Use my embedding service for code search** builds its search vectors in the background the
  first time (about 10 minutes per 50,000 symbols; the card shows how far it is) while the code graph keeps
  answering. The card shows gortex's memory (it is kept to a limit and restarted above it) and each repo's state. To save memory when Kriya is idle, gortex and built-in tool servers start on their first use rather than at boot. **Web DevTools for workers** (off by default): workers that
  build or check a web app get Chrome DevTools on a clean test browser of their own (performance traces, console
  errors, network, Lighthouse), with no logins and no access to your browser or the vault. A worker can keep its
  screenshots, traces and reports in its own work folder, so you and the assistant can open them.
- **Code graph savings**: what the code graph saved.
- **VS Code**: what the assistant may do in VS Code (see [VS Code](#vs-code)).
- **Terminal**: the developer terminal on or off (see [Tools, Agent console and
  Terminal](#tools-agent-console-and-terminal)).

### Updates, backup and logs

In Express, **Updates & backup**; in Advanced, **System & diagnostics** (**Version**, **Programming tools**, **Logs &
restart**, **Shared folders**, **Backup**).

- **Updates**: the version, **Check for updates** and **Update now**: Kriya One downloads the new version, checks
  it (SHA-256) and swaps it in on this computer, keeping your chats, settings and files; the previous version is
  kept, so a failed start goes back by itself. This works on Linux too, for a Kriya One installed with the one-line
  installer: Kriya restarts, this page connects again by itself and says how it ended. You stay signed in. Where
  **Update now** can't work, this page says why and shows the command to run instead. Running the one-line installer
  again also updates (see [getkriya.in](https://getkriya.in)). By default the installers, desktop app and updater
  download releases from `github.com`; if you point them at a custom `getkriya.in` release channel (`KRIYA_CHANNEL` or
  `KRIYA_UPDATE_MANIFEST_URL`) and a company firewall blocks `getkriya.in`, they automatically try `kriya-ai.web.app`
  once, with the same HTTPS and SHA-256 checks.
- **Roll back to** *the previous version*: before every update Kriya takes a light backup of what matters (memory,
  skills, settings, automations, approvals, chat and session state, tool configs; not canvas history, workspaces or
  caches). It stops at 1 GB: what matters comes first, and drafts and other big folders are left out if there is no room.
  The update's log names them. After an update, this button puts back the previous version and that backup. Your data as it was is moved
  aside into `update-backups` in Kriya's folder, never deleted. From a terminal: `install.sh --rollback` (Mac app:
  `install-app.sh --rollback`; Windows: `install-app.ps1 -Rollback`).
- **Programming tools** (Advanced: System & diagnostics → **Programming tools**): Node.js, Python (with `uv`) and Git
  are all bundled inside every Kriya One installer so your assistant and its workers work out of the box with zero
  first-start downloads. For each tool independently, **presence decides**: if you already have a real `node`, `python3`
  (never macOS's `/usr/bin` stub without Command Line Tools), or `git` on your `PATH`, Kriya uses yours and never puts
  its bundled copy on `PATH`. Only when a tool is missing does Kriya expose its bundled copy:
  - **Node.js (`node`, `npm`, `npx`)**: uses your system's Node.js if already on `PATH`, or Kriya's bundled Node.js
    otherwise (Kriya's own server always runs on its bundled Node.js by absolute path). npm's cache and global folder
    stay inside your Kriya data folder so `~/.npm` and your global prefix are untouched.
  - **Python (`python3`, `python`, `uv`)**: uses your system's Python if already on `PATH`, or Kriya's bundled
    standalone CPython + `uv` otherwise. Workers always install Python packages into a project virtual environment
    (`uv venv` / `python3 -m venv`) inside their work folder and never pip-install into your system Python.
  - **Git (`git`)**: uses your system's Git (Homebrew, Apple Command Line Tools or system Git) if already installed, or
    Kriya's bundled portable Git otherwise — no 1 GB Apple Command Line Tools download or admin rights required.
  - **Not bundled (Swift/Xcode, Java, C/C++ compilers)**: Kriya doesn't install these. The card and the assistant say
    which of them are on this computer, with the version, and link the official installers for the others.
- **Backup**: **Download a backup** (your assistant's settings, skills, memory and instructions; never passwords,
  keys or sign-ins), and **Restore from a backup…**.
- **Logs** and **Restart Kriya** (Advanced: System & diagnostics → **Logs & restart**): the server's recent log
  lines, and a restart through this computer's service manager.

### Start and stop Kriya One on this computer

On macOS and Windows Kriya One is a desktop app: open **Kriya One** from Applications or the Start menu. On Linux it
runs as a background service of your user (systemd) and you open it in your browser. It starts with your computer
(launchd on macOS, systemd on Linux, a scheduled task on Windows). From a terminal:
`sh ~/Kriya/app/current/deploy/one/kriya-native.sh status|start|stop|restart|logs|uninstall` (on Windows:
`kriya-native.ps1` with the same commands). Uninstalling keeps your data unless you ask for `--purge`.

To install Kriya One, or update it, run its one-line installer again (it updates when there is a newer version and
does nothing otherwise). The lines, and the downloads, are on [getkriya.in](https://getkriya.in). macOS and Windows
warn the first time you open a downloaded copy, because Kriya One isn't signed yet: on a Mac, **System Settings →
Privacy & Security → Open Anyway**; on Windows, **More info → Run anyway**.

## Devices

### Kriya Host: your other computers

Settings → **Your computers** → **Map & computers** (Advanced), the **Machines** card. Kriya Host lets the assistant
work directly on a computer (its GPU, programs, services and files) with **host workers**. To join one: **Add a
machine**, give it a name, press **Get a join code** and run the command shown on that computer (Linux, macOS or
Windows). The code works once, for a limited time. **Ask me before each host worker** makes it ask you first. **Most
host workers at once** (0, the default, means no limit): over it, a new host worker waits in a queue and starts when
one ends, instead of being refused; task jobs don't count. **Wait while a machine is low on memory** makes a new one
wait while its machine has under 2 GB free.

Each machine is one row: online or offline, its name and system, how many harnesses it has, the host workers running
there, when it was last seen, and its **Guard** button (green Guarded, amber Pending, red Allow everything). Click the
row (or **Manage**) to open the machine's settings, in tabs:

- **Overview**: the guard at a glance, its harnesses, GPU, the Kriya Host version, and the host
  workers running there (each with **Stop**).
- **Harnesses**: install or uninstall Claude Code, Codex, OpenCode, Pi and Qwen Code there, with the download's
  progress.
- **Guard**: host workers there run in an OS sandbox that limits files only. Any command and the full network
  are always theirs, with no approval. Files: their job folder, the folders you add (read-write, read-only or
  blocked), the harness and a private tmp; nothing else of the home. **The home folder** gives all of `~` (to install
  apps, set up PATH, edit shell start files). The **key files** stay hidden even inside a folder given: SSH and GPG
  keys, Claude Code's sign-in, git's sign-ins, Kriya's own keys and tokens, browser profiles, cloud credentials,
  password stores. **With Docker, workers can reach everything on this machine, including the hidden key files.** <!-- native-copy: allow (Docker on a joined machine) -->
  **Allow everything** (every folder except the key files) asks first and turns the machine red; **Run unguarded** is
  for a machine that can't guard. The Guard button on the row opens this tab directly. (Until 0.4.17 there was a
  network choice; it is gone, and a machine's old choice is ignored.)
- **Engines**: the engines installed there and whether they are signed in, and **Computer control**.
- **Actions**: the Kriya Host version there, the latest, its update status and **Update now**, and **Remove
  machine**.

Esc, **Done** or ✕ closes it; on a phone it fills the screen. Changes apply at once.

**Kriya Host updates.** **Keep Kriya Host up to date automatically** (on by default) updates Kriya Host on your
machines to the version of this Kriya One after Kriya One updates, and on a machine that joins or reconnects with an
older one. It is safe to leave on:

- A machine is updated only while it runs no host workers or task jobs (**Waiting for idle**), and one machine at a
  time. The first one is a test: if it fails, the others wait (**Update paused**), and the card says why, with
  **Resume updates**.
- The new Kriya Host comes from the Kriya portal (`getkriya.in`, automatically falling back once to `kriya-ai.web.app`
  if a firewall blocks `getkriya.in` when run via the `kriya-host` / `kriya-clicker` launchers) and is checked against
  its published checksum before it runs. After it starts, the machine must reconnect within 3 minutes; if it doesn't,
  the previous version is put back and the machine shows **Update failed** and the reason. The assistant is told about
  failures only.
- A machine that is offline is updated when it reconnects (**Updates when online**).
- A machine with a **Development build** (a Kriya Host built from the source, not a published one) is never updated by
  itself. Its **Manage → Actions** offers the latest published version. If that one is older, or Kriya can't tell, it
  says so and asks you before it installs it.
- A machine that goes offline during its update (asleep, no network, switched off) shows **Waiting for** and its name.
  Once it is back, the row says whether the update finished or the previous version was kept. The other machines wait
  for it; **Update the others now** lets them go on.
- If an update stops, the machine shows the reason. "Settings name another address" means that this computer's Kriya Host now
  belongs to another Kriya: nothing was changed, and you join the computer again with **Add machine**.
- Joining a computer never replaces its connection to another Kriya by itself: it stops and says how to do it on purpose
  (`KRIYA_HOST_HOME_EXPLICIT=1`).
- **Update by hand**: a Windows computer, and a Kriya Host too old to update itself, show the command to run there
  (Windows: **Update now** also runs it). Turned off, nothing updates by itself; **Update now** still works.

**Clean up after old workers.** Settings → **System & diagnostics** → **Disk** (Advanced) → **Look for leftovers** on a
computer lists what finished workers left there: job folders Kriya made, workers' notes and logs, old engine versions
and installs that broke off, each with its size, its age and why it can go. Tick what you want gone and press **Move to
trash…**; Kriya asks once more with exactly that list.

- Nothing is deleted by itself. What you approved stays in a trash folder on that computer for 7 days (**Put back**), and
  is then deleted for good. **Delete now…** does it at once. The space is free only then.
- **Kept** says why something stays: its worker runs or can still be continued, its files were not copied back or changed
  after that, it has git work that is not committed and pushed, a program uses it, or Kriya has no record that it made
  the folder. Folders made before this version have no such record, so they always stay.
- A finished worker can be continued with a message, so its files stay. **End for good…** ends that; then look again
  after a day.
- Links in a folder are not followed: what they point at is never touched. They are not copied back to Kriya either; the
  line says how many there are.

A Kriya Host older than 0.4.13 shows a warning: on Linux machines that guard with bubblewrap (Debian, Fedora, Arch,
openSUSE) it can't run guarded host workers, so they are refused there with a message until you update it.

**Computer control** (Engines tab, Linux for now): switch it on and the assistant can use that computer itself:
read what is on the screen, click, type and open apps, while you watch. **Stop now** takes control back at once, and
so does moving the mouse or typing yourself. Typing into a document or a multi-line box adds to it at the cursor; it
never replaces the text there. Sending, paying, installing or deleting asks you first.

### Companion (Beta)

A small see-through window that listens while it is open and works on your computer. It is in the ⋯ menu of the Kriya One
app and in its tray or menu bar icon. Nothing runs, listens or downloads before you open it and it starts.

- **Start:** choose **Companion** in the ⋯ menu or the tray. The first time, pick a model and press **Start**. After that
  it starts by itself in 3 seconds, unless you press **Don't start yet**.
- **Talk:** just say what you want; there is no wake word. You can add to it while it works. What it hears as a sentence
  is also in Kriya's chat, marked "not a request" when it was none.
- **Answers** are text in the window; Companion never speaks. The last one stays until your next request. When it asks you
  something, its box gets a thick edge.
- **Mute mic** turns the microphone off at once. The work goes on. After you turn it on again, speak when it says
  **Listening**.
- **Stop:** press **Stop work** or say just "stop". Say "carry on" to take it up again. After a restart of Kriya, a
  locked screen or sleep, unfinished work waits until you say "carry on". When something fails, the error stays until you press
  **Carry on** or **Leave it**, or ask for something new.
- **Yes or no:** to let it send something, click, or say "approve" or "yes, send it". **Deny** or "no" says no. Paying and deleting always need a
  click.
- **Deleting:** before Companion runs a command, Kriya checks whether it deletes something. Outside Companion's own
  folder it is held until you click, and one click lets that one command run once. The check can't see everything: a
  script or program that deletes by itself, a file name that is only put together while the command runs, or a file that
  is written over. There Companion only has its instructions to ask you first.
- **Models:** Companion offers Claude Code and your local models. On Linux also Codex 0.166.0, and Antigravity 1.6.4 or a
  later 1.6. Elsewhere, and with other versions, those two stay off: Kriya's protection was not tried there. The start screen
  says so.
- **Keyboard:** Ctrl+Alt+K (Cmd+Option+K on a Mac) brings the keyboard to Companion. Press it again, or Escape, to go
  back.
- **Meetings:** while Meeting Coach or dictation uses the microphone, Companion waits and says so. Kriya's main window
  doesn't listen while Companion is open.
- **Linux:** on a Wayland desktop Companion is a normal small window: it can't stay on top.
- **Switch it off:** **Settings → Devices → Machines → Companion (Beta)**. That ends its work and any step in your apps, and
  takes it out of the menus. Kriya then does not use your apps when you ask in the chat either. Switched on again, your
  set-up is still there.

#### Working in your apps

Companion can read the open window, click buttons, type text and open apps on the computer Kriya runs on. So can your
assistant when you ask in the chat, with the same rules. You set this up once:

1. Press **Set it up**, in Companion's window or in **Settings → Devices → Machines → Companion (Beta)**. That downloads the
   pinned `agent-desktop` 1.4.1 program into Kriya's data folder and checks its SHA-256. Until then Companion can still
   answer you in writing and work on files.
2. If your computer must allow it, Companion says so:
   - **macOS:** open **System Settings → Privacy & Security → Accessibility** and turn on **node**. That is the program
     inside Kriya One that does the work; turning on "Kriya One" is not enough. If **node** is not in the list, press
     **+**, then Shift + Command + G, and paste the path that the card in Settings shows. Screen Recording is not needed.
     If macOS warns about an unidentified developer, open **System Settings → Privacy & Security** and choose **Open
     Anyway**.
   - **Windows:** nothing for regular apps. SmartScreen may ask once because `agent-desktop.exe` is unsigned: choose
     **More info → Run anyway**. Apps running as administrator can't be used.
   - **Linux:** it works in a GNOME session (Wayland or X11) with no admin password. If apps do not show their buttons,
     turn on **Settings → Accessibility**.
3. Press **Check again**. No restart is needed.

To take it back, press **Don't use my apps** on the card. Only you can change any of this: neither your assistant nor its
helpers can.

- **It asks first:** it never sends, pays or deletes anything without asking you, and it never reads or types passwords.
  One yes covers the same kind of step in the same app. It reads English buttons: when the words on a button are in another
  language, it asks before pressing it.
- **Files first:** for sheets, documents and slides it makes the file and opens it in your app, which is much faster than
  typing. When it changes a file you still have open, it saves a new version beside it (`squares-2.csv`) and leaves your
  window alone: it never closes a window with unsaved work without asking you.
- **Stop:** while it works for the chat, a bar at the top of Kriya says **Kriya is using the computer**. Press **Stop**
  there to end it at once: nothing more happens until you write to your assistant again. Moving the mouse or typing does
  not stop it, so use **Stop**. It does nothing while the screen is locked, and it never answers your computer's own
  permission questions.
- **Limits:** for web pages it uses Kriya's browser instead. Some apps show no buttons to other programs: it tells you it
  can't use those yet. It works on the computer Kriya runs on, not yet on a Mac or Windows computer you joined under
  Machines.

### OS view and Classic

Kriya opens in the OS view: a desktop of apps, and a home screen on the phone. Classic is the chat on the left with the results
on the right. Your work and your conversation are the same in both.

- **Choose one:** Settings → **Look** → **OS view or Classic**, in both views. Quicker: **Switch to Classic** at the top of the OS
  view, **Switch to OS view** in Classic's top bar and ⋯ menu, or the same words in the tray or menu bar icon's menu. Kriya
  remembers it, for all your devices, also after a restart or an update.
- **In the desktop app** the two share one window. The OS view fills the screen; Classic comes back at the size and place it had.
  In a browser the OS view fills the tab.
- **The desktop:** drag icons and widgets where you want them. Right-click it, or press and hold on a phone, to add a
  widget, change the wallpaper or **Clean up**. **Focus** hides the widgets.
- **Windows:** move a window by its title bar. Pull any edge or corner to change its size; the round arrow gives it back its own
  size. The four corners fill the desktop, the line puts the window away, and its icon in the dock brings it back. **Show
  desktop** in the dock puts all windows away; press it again to bring them back. Press the app's icon in the title bar for
  a menu you can also use with the keyboard. On a phone, an app always has the whole screen.
- **Your phone on the desktop:** on a computer, the phone's window is only a thin edge with its live picture. Hold the edge to move it,
  pull a corner to resize it. Move near it, tap it or press **F6**: a strip beside it has Back, Home, Recent apps, sound, **More** and
  Close. **Take control** lets you tap and type on the phone. An amber edge means Kriya is using it: **Take over** gives the phone to you.
- **Comment on any app:** press the target button in the title bar and choose **Send notes**. Then tap where something should
  change and write what, or say it with the microphone in the box. The app does not react while you do this. Add as many as
  you want; tap a number to change or delete its comment, drag it to move it. **Send all** sends everything to Kriya as one
  message with a screenshot. **Cancel** or Esc leaves; Kriya asks first if you have comments. Passwords are not sent.
  Some pages from other websites can't be read: Kriya then only gets the positions, and the message says so.
- **Change an app while you watch (Live review):** press the target button in the title bar of an app you made and choose **Live
  review**. Pick the AI and press **Open the copy**. A copy of the app opens with a copy of its data; the real app keeps working.
  Say, type or tap (**Tap a spot**) what should be different. Each request is in the list with how far it is. You need not wait
  for one before the next. **Undo** takes one back. Hold **Compare** to see the app as it was before.
  **Freeze** tries the new design, shows what changed and asks. Then it replaces the real app's design. What you entered in the
  copy is thrown away; the entries in the real app stay. **Go back to the old version** is in the same menu afterwards.
  Close the window without Freeze and the copy is kept: choose **Continue Live review** later, or discard it under **⋯**.
  The copy can't send, publish, pay or use your accounts; it says when something was held back. While the window is in front, what you
  say to Kriya goes to the review. Untick **What I say goes here** to talk to Kriya instead.
  Kriya's own apps have only Send notes. Live review needs Kriya's sandbox (Settings → Safety Shield) and does not work on Windows yet.
- **Home on a phone:** tap twice, quickly, on a bar or an empty place to go to the home screen. Your apps stay open.
- **Open apps follow Kriya:** ask Kriya to add, change or show something in an app: you see it at once, without opening the app
  again. While you are typing in it, it waits until you are done. This works in every window and on every device you are
  signed in on.
- **Talking and writing to Kriya:** at the top of Kriya's window you see the model; press it to change the model, the effort or
  the AI engine. Write in the box below: it grows as you type, and Shift+Enter starts a new line. The paper clip adds
  files; you can also paste or drop them. While Kriya thinks or works, **Stop** is in the message box. The line "3 steps"
  shows what Kriya did; press it to open it. The percentage beside Compact shows how full the conversation is: **Compact**
  keeps a summary, **Clear** starts afresh.
- **The chat in full screen:** press the button with the four corners at the top of Kriya's window. The chat fills the whole
  Kriya window; press the button again, or Esc, and it is back at its earlier size and place. What you typed, a running
  reply and listening go on. When you or Kriya open an app, the chat becomes small again so that you see it.
- **Your voice:** the gear holds the voice settings: Hands-free, Hold, or Tap to start and tap to send, and whether replies are
  read aloud. Green: Kriya is listening. Red: it is recording what you say. Grey with a crossed-out microphone: muted.
  A reply that was spoken has a small speaker button: press it to hear it again, press it once more to stop.
  When you choose Hands-free in the gear, that row opens: a bar shows how far Kriya is with measuring the room's noise (1–2
  seconds, stay quiet), then that it is ready, or why it could not measure. If the room gets louder or quieter, press
  **Re-calibrate**. A recording that cannot be sent stays in the chat
  with **Resend**.
- **What Kriya said by itself**, for example that a worker finished, waits as **2 updates** above the message box, beside
  Kriya's icon, or on a phone above the tabs. Play reads them in order, Stop leaves the rest waiting, and the ✕ takes them away on
  all your devices. While the window is in focus Kriya reads them by itself, never while you talk or type. The gear has the switches:
  **Read updates aloud when this window is in focus** and **Auto-play spoken updates** (the same choice as in Classic, in this browser).
- **What Kriya says aloud:** the answer to what you said, and later the result you asked to hear about. When you talk with
  Kriya, also a question that waits (“Approval needed: …”) and an error. Only the window you use says it.
- **Yes or no without a click:** say **approve**, or **request changes** and what to change. With several questions waiting,
  add the name. On a clicker, double-press and then say it. If the words are not clear, nothing is decided. A button set to
  **Approve** or **Request changes** says the title first; press it again to confirm.
- **More behind the gear:** **Beeps** (each one, the volume, a test), **Voice audio** (compressed or WAV), **TV mode** and
  **Voice-only mode**, one big button over the whole screen; **OS view** at the top right goes back. The choices are the same
  ones as in Classic, in this browser.
- **With a clicker:** a double press talks about the page or app on the screen; the volume buttons change the open music
  player. For a password, say **secure dictation** or use its button: what you say then goes only into the password field,
  never to the chat. It does not open while a text box is listening, or when the page was hidden or locked meanwhile.
- **Silence before sending**, in the same row, is how long Kriya waits after your last word: 1 second, or what you choose
  from 0.5 to 3. If your sentences are sent in two parts when you stop to think, make it longer. You can go on talking while
  Kriya writes down what you said before. The same setting is in Settings → Voice.
- **As an app on your phone:** in Chrome, open the OS view, then the menu (⋮) → **Install app**. It opens without the
  browser's bar, in the view you chose. If an older Kriya icon shows the browser's bar, remove that icon first.
  On the desktop, right-click it → **Install as app**.
- **While it records:** **Send** ends the recording and sends it at once, together with what you typed. **Mute** sends what you
  said, then turns the microphone off. The small **✕** beside "Recording", or Esc, throws it away.
- **Kriya keeps recording after you stop?** The room got louder. Press **Send**, then **Re-calibrate**.
- **Kriya's window** stands left or right, floats, or is a small icon. It knows the app in front and what you selected there.
  **Undo** takes back the whole last request. When Kriya changed something in another app, **Show me** takes you there.
- **Questions:** you can say yes to sending something. Deleting and paying need a click.
- **Files:** the folders Kriya may see. Click a file to look at it. Sheets, documents and presentations open in their apps.
  To add a folder, choose **Link a folder**, then **Look only** or **Look and change**. Look only means that Kriya is told
  not to change anything there; it is not a lock. **Unlink** it any time.
- **Sheets, Document and Presentation** are for looking: scroll, zoom, select and copy. Click something to show Kriya what
  you mean, then ask for the change. It shows at once with a mark and is saved by itself. **First copy** brings back the
  file as it was before the first change; **My version** brings back your latest. If another program changed the file,
  Kriya does not write over it: press **Save a copy**. **PDF** makes a PDF beside the file.
- **Limits of these files:** they have not been tried in Microsoft Office. A presentation's PDF leaves out Hindi, Kannada and
  other Indian scripts for now. A .csv keeps only values: choose **Save a copy** to keep charts and formulas. Keep a copy
  of important files.
- **Whiteboard:** what Kriya made, one tab each, as in Classic, with the older versions. **Point** (Point & say) lets you click on a page
  and say what to change; **Review** collects several such notes. The layers button lists what is open and what was **recently closed**. Apps that have a window of their own are not shown here.
- **When Kriya shows you a page**, the Whiteboard comes to the front with it. While you type or talk it waits until you have
  finished. Automations and background jobs only show a note: press **Open** to see the page.
- **See what Kriya is doing:** press the state in Kriya's window ("Ready", "Working", with a small eye). AI Workforce opens at
  **Kriya**, its first row: its last steps and its screen now. It is only for looking: you talk to Kriya, and stop it, in
  Kriya's own window.
- **AI Workforce:** Kriya first, then every worker. Click one to see its task and its last steps. **Stop** asks first.
- **The row of workers** stands above the message box on a phone, and when Kriya's window is at the left or right. Press a worker
  for a small preview; **Open details** in it opens the worker. **+2** shows the rest.
- **Add New App:** right-click the desktop, or press **+** at the top on a phone. Choose **Kriya desktop app** (only you use it) or
  **Publishable web app** (gets its own address), say what it should do, give it a name and an icon, and press **Build it**.<!-- agents -->
  A web app has a tick box for [AI agents](#new-app-wizard-and-putting-an-app-online).<!-- /agents -->
  The third kind is **Native OS app** (see below).
  The icon fills up while Kriya works; click it to see the work or to stop. A new app has to show changes by itself while it
  is open: Kriya checks that, and has it repaired up to twice. When it is ready, it opens from its icon.
- **Native OS app** (when Kriya runs on a Mac): a normal Mac program with its own window and Dock icon.
  It goes into the **Applications** folder inside your home folder and also works without Kriya and without the internet. The
  app is made for the computer Kriya runs on. For a Mac you look from, see **Where should it run?** below.
  Under **How it is made** you choose:
  - **Swift (a real Mac app)**: made with Apple's own tools, for macOS 12 or newer. They must be on this Mac: Xcode from the App
    Store, or the smaller Command Line Tools from Apple's developer site. Kriya does not install them. Such an app can do all a
    Mac app can, and Kriya does not limit it; macOS itself asks you before it uses the microphone, the camera and the like. If
    you write "Swift" in the description, this is chosen for you.
  - **Web pages in a Mac window** (Apple silicon only): the first time, Kriya asks for a one-time download of 6 MB. The app can
    only do what its list allows, and asks you before it uses the microphone, your files or anything else like that.
    Recording what the computer plays needs macOS 14.6 or newer.

  The choice stays for another try and for later changes. **Remove** takes only the icon off Kriya's desktop; to
  delete the program, move it to the Trash in Finder.
- **Native OS app** (when Kriya runs on Linux or Windows): made from web pages, a normal program in a window of its own that also
  works without Kriya and without the internet; Swift is for the Mac. The first time, Kriya asks before it downloads the parts
  for it, 4 to 9 MB. The app can only do what its list allows, and asks you first. It opens from Kriya, and from the
  app menu (Linux) or the Start menu (Windows) of the computer Kriya runs on.
  - **If a part is missing:** Linux needs WebKitGTK 4.1, Windows needs Microsoft Edge WebView2. Kriya says so before it makes the
    app, and what to install. Kriya does not install it. Linux must be Ubuntu 22.04, Debian 12 or newer, or as new as that.
  - **The computer's sound** can't be recorded on Linux. Kriya tells you before it builds such an app. The microphone can be used.
  - **To change the app,** ask Kriya as for any other. What you saved in it stays. On Linux, close it and open it again to see the
    change. On Windows an open app can't be changed: close it, and Kriya puts the change in.
  - **To remove it,** right-click its icon → **Remove app**. The program and its menu entry are deleted. What you saved in it stays,
    unless you tick **Also delete what was saved in it**.
  - **If you give a Windows app to somebody else,** Windows SmartScreen may warn them, because the app is not signed. They should
    open it only if they know it comes from you.
- **Where should it run?** Kriya asks this instead when it runs on another computer and you look at it from a Mac.
  - **On this MacBook**: a Mac app in the **Applications** folder inside your home folder on that Mac. Kriya writes it, the Mac
    builds it, opens it and keeps its data. It works offline and without Kriya. This needs Kriya's Mac program (not only a
    browser). The first time, press **Set up this MacBook**: Kriya's program shows which server asks, and adds a small helper
    only if you say yes. The helper can only put in and open apps made in this Kriya. To take it away, remove the Mac under
    Settings → Devices → Machines.
  - **In Kriya**: runs on the server and opens on all your devices. **On the web**: gets its own address.

  Kriya chooses web pages or Swift itself. Write "Swift" if you want that; it needs Apple's tools on your Mac, and your Mac asks
  once before it builds such an app. A Mac with an Intel processor always needs them. If the Mac sleeps, the app waits and goes
  on when the Mac is back. To change the app, ask Kriya as for any other: the change goes to the same Mac. Close the app and
  open it again to see it.
- **Say what the app should do:** press **Speak** beside "What should it do?" and talk as long as you like; pauses are fine. Your
  words appear in the box, after what is there already. It goes on until you press **Stop**. You can correct the text before
  you press **Build it**. If a part could not be written down, press **Try again**: what you said is not lost. Hands-free
  waits meanwhile and comes back afterwards.
- **Which AI builds it:** the line **AI** in the form shows it. **Change** opens the choice of AI, model and effort. What is not
  ready is grey, with the reason. The app keeps your choice for another try and for later changes, and the next new app
  starts with it.
- **Its icon:** pick a shape and a colour, or press **Let Kriya make one**. Until it is drawn you see a grey one with a star. If
  the drawing can't be used, the app gets a ready-made icon and Kriya says so. To change it later, right-click the icon (hold
  it on a phone) → **Change icon**. The app is not built again. An app that is online shows the new icon after you publish again.
- **Put an app on your own computer or phone:** tick **Also put a shortcut on my computer** when you make it, or right-click its icon
  later (hold it on a phone) → **Put a shortcut on this computer**, or **Put on your home screen**. It gets an icon and a window of its own on the computer or phone you are looking at, which may not be the one
  Kriya runs on. Your browser asks you first. On a Mac the icon goes to Applications or the Dock, on Windows to the Start menu, on Linux to the
  list of apps. If your browser can't be asked, Kriya shows the steps. On a computer you can also download a plain shortcut file; it
  opens the app in the browser.
  - In **Kriya's own desktop program** the shortcut goes straight onto your desktop, after Kriya has asked you. It opens the app in your browser.
    An older desktop program asks where to save the shortcut instead: choose your desktop.
  - A **Publishable web app** has to be online first. If it went online before this version of Kriya, publish it once more.
  - A **Kriya desktop app** works there only while Kriya runs, with your normal sign-in. The microphone and camera are not
    available in that window; open the app inside Kriya for them.
  - In the form of a new app, tick **Also put it on my computer's desktop**, and Kriya offers it at the end.
  - Inside Kriya's own desktop program this is not offered. Open Kriya in Chrome, Edge or Safari for it.
  - **Later:** a new icon may take days to show there, or need the app to be removed and put there again. If you delete an app in
    Kriya, its icon stays on your computer and says that the app is gone. Kriya can't remove it: remove it like any other app.
- **Settings** is the same page as in Classic. Its last section, **OS view**, has Kriya's window, the way to talk and the wallpaper.

### Open Kriya from other devices

Settings → **Phone & devices** → **Use Kriya on your phone** (in Advanced: **Remote access & network** → **Who can
reach Kriya**): press **Turn on phone access** (no Terminal when Kriya Host
is joined — checks Tailscale, guides you through the one-time **MagicDNS** and **Enable HTTPS** switches in Tailscale
DNS settings, and shows your private HTTPS link and a QR code), or run
`curl -fsSL https://getkriya.in/install.sh | sh -s -- --name <instance> --https tailscale` (keeps your settings,
sign-in and chats).

On this computer, http://localhost and the port always works. Other modes on the card: **Only this computer** (the
default), **My home or office network (own certificate)** (each device trusts it once), or **Anywhere, with my own
domain** (Let's Encrypt through Cloudflare DNS).

### Connected apps

Your own app can use this Kriya: turn speech into text, turn text into speech, or have an AI worker that can use only the
app's own actions.

1. Open Settings → **Sign-ins** → **Connected apps** and type the app's name.
2. Tick what it may do and press **Create key**. Copy the key into the app: Kriya shows it only once.

Your chats, files and settings stay closed to the app. **Remove** cuts it off at once. For people who write apps:
`docs/sdk/README.md` in Kriya's source. The sample app there, **Live Captions**, turns spoken English into Hindi text.

### Telegram

Settings → **Sign-ins** → **Chat apps** (the **Telegram** card) lets you talk to the assistant from Telegram. Make
your own bot once: in Telegram open **@BotFather**, send `/newbot`, give it a name and a username ending in `bot`, and
paste the token it answers with into the card (**Connect**; it is never shown again). Then **Pair my chat**, open the
link in Telegram and press **Start**: that chat becomes the only one the bot listens to. What you write there joins
the same conversation as the panel (it shows here with a *telegram* tag) and the reply comes back to Telegram. Send it
documents, photos or voice notes (saved in the shared folder's Inbox/telegram), or ask "send me the PDF". Approvals
still need the panel or the Kriya app. **Test**, **Unpair**, the **On** switch and **Remove the bot** are on the card.
⋯ → **Connect to Telegram** opens this card (it says **Telegram · connected** once a chat is paired).

### Phone

Settings → **Phone & devices** → **Kriya phone app**. The Kriya Android app gives you the chat and voice,
notifications, approvals, and phone actions (alarms, reminders, calls). The phone needs HTTPS (see below). Press
**Pair a phone**, then in the app tap **Scan QR code**. No camera? Type the address and paste the device token
instead. Optionally, a phone bridge through Kriya Host lets the assistant see and tap the phone.

### Desktop and clicker

Settings → **Phone & devices** → **On this computer** (the **Desktop and clicker** card; **Add Kriya to your
computer** in Express). On a computer, **install this app** from the browser (Chrome or Edge:
the install icon in the address bar; the card has an **Install this app** button when the browser offers it): the
chat in its own window. **⋯ → Install as app** shows how on the device you are using (it is asked once, the first
time the chat opens after the setup). The installer also leaves a **Kriya One** shortcut on the computer's desktop
and in its app list; once the app is installed, the shortcut opens the app and its desktop copy removes itself.

For the presenter clicker, **add the machine** under Your computers with Kriya Host and `--clicker` on its join command; to
let the assistant use that computer itself, turn on its **Computer control** there (see
[Kriya Host](#kriya-host-your-other-computers)). Kriya Desktop, the older desktop app, is retired: its pairing shows
on this card only while one is still connected.

### Meeting Coach

The Meeting Coach listens to your meeting and keeps three or four cards up to date: what to say or ask next, terms
explained, what to be careful about, or what you decide. It can use a context pack you make in the chat first ("make a
meeting pack for my call with …"). It is part of the Kriya One app: open it from the
**tray menu → Meeting Coach** (even while the main window is hidden), or Settings → **Meeting Coach** → **Open the
Meeting Coach**. A narrow window opens at the right edge of the screen and stays on top (the pin lets it go); the two
small pictures at the top switch between cards side by side and stacked. Nothing to pair: it is already signed in to
this Kriya.

- Pick the pack, optionally a title, how often it updates (1, 2 or 5 minutes) and **names to hide** (they go to the
  assistant as [Person A], [Person B] … and show as names on your screen only; also in your files and pack; a name
  spelled another way is not found, so add that spelling too), then **Start**. **Suggest now** asks
  at once; **Stop** ends it and leaves a note draft under Settings → Meeting Coach → Sessions.
- **Change what a card shows:** press the pencil, pick the card, and write what you want under **What should this card
  show?**, or tap an example. Under **Where may it look?** choose your context pack, Kriya, or a file or folder on the
  computer Kriya runs on. Then **Save and use**. In a meeting the change shows at the next update. Tap a card for its
  details. You can also ask in the chat: "in my meeting app, make the right card show what I should avoid".
- **AI model for meetings:** choose one in the window before you start, or in Settings → Meeting Coach. Kriya's own model
  stays as it is. Meetings run on Claude Code and a local model; on Linux also on Codex 0.166.0, and Antigravity 1.6.4 or a
  later 1.6. Elsewhere, and with other versions, those two are off for meetings, and the window says why. Files and folders
  work with Claude Code and the local model.
- It hears the meeting with Kriya's default speech-to-text. **Mic + call sound** also hears the call (Mac and
  Windows): your mic lines are "Me", the call's are "Them".
- When the pack doesn't have an answer, the coach can ask Kriya; the window shows **Asked Kriya:** with the question,
  then **Kriya answered:**.
- **Hide from screen sharing** (desktop app, on by default): Kriya asks the system to leave the coach window out when you
  share your screen; you still see it. On Windows it is left out (older Windows shows others a black box). On a Mac with
  macOS 15 or later, others may still see it when you share the whole screen: check with a test call, or share only one
  window or a browser tab. Not possible on Linux.
- **Check it** shows Kriya's own capture of your screen, not your meeting app's. Nothing is saved or sent.
- While hidden, your own screenshots may miss the coach window too. Switch it off to take one.
- The older Meeting Coach app for the Mac still pairs, under **Older Mac app (optional)**.

### Clicker

Any wireless presenter works. The default buttons:

| Clicker | Does |
|---|---|
| press (Tab) | talk to the assistant; press again to send |
| double press | answer the item on screen (“approve …” approves; anything else requests those changes) |
| ▲ / ▼ | previous / next canvas tab (in Review mode: scroll; also images and PDFs) |
| hold ▲ | say the last spoken reply again, or stop speaking |
| hold ▼ | cancel: the recording, then the speech, then the current turn (a Norwii through Kriya Host: Review mode on / off) |

Other presenters: Settings menu (sliders) → **Clicker…** → **Learn a button**, press it, and pick what it does. The
same way, any button (or its double press or hold) can turn **Chat full screen** or **Canvas full screen** on and off:
they have no button by default (Esc still exits).
**Clicker playground…** shows what each press would do without doing it. If key presses don't reach the page, Kriya
Host can read the presenter directly (`kriya-host clicker on`).

## Automations and the task board

### Automations

Ask in the chat: “every weekday at 10, check my inbox and summarise it”, or “when this webhook is called, …”. Settings
→ **Work & automations** → **Automations** (Advanced) → **Manage automations** lists them, with the next and the last
run of each, **Run now** and **Pause** / **Resume**. You can search them, or show only the paused or failed ones. A
webhook's secret is under **Show secret** / **New secret**. A clicker button can run automation A, B or C.
If you stop the worker of a run, the run ends as *stopped*: you get one note, it is not tried again, and the next run
starts as usual.

### Task board

Settings → **Work & automations** → **Task board** (Advanced): cards in Inbox, To do, Doing, Review and Done that you
and the assistant share. Ask it to add, move or comment on cards.

## Tools, Agent console and Terminal

- ⋯ → **Tools** lists the assistant's tools: what each does, whether it has a canvas app, and which secrets it needs
  (add those in Settings → Safety Shield → **Keys for tools**, Advanced). The assistant can also make new tools for you.
  Sessions can also call their tools and report progress from the shell with `kriya-tool` (`list`, `help`, `call`) and
  `kriya` (`progress`, `ask`, `finish`), using the exact same approvals, rate limits and safety fence checks as MCP tools.
- ⋯ → **Agent console** shows the assistant's session as it runs (read only), for the curious. On Claude Code it is
  Claude Code's own screen. On the other engines (Codex, Antigravity, the open-source ones) each turn starts with the
  engine, model and effort, then every tool call and its result, and ends clearly; the lines are styled by kind, and
  the **Verbose** / **Compact** button at the top switches the detail: **Verbose** (the default) shows tool output,
  usage per call, context and thinking, **Compact** only tool calls, text and errors. Your choice is kept in this
  browser. When the assistant moves to another engine the console marks the switch (“⇄ Engine switch: …”), and the
  earlier turns stay readable. (It was called Terminal before 0.4.17.)
- ⋯ → **Terminal** is a shell on this computer for you, running commands in your account: install tools, sign in with
  `gh auth login`, `gcloud` or `aws`, edit files. The first time, it warns you: "This shell is not limited: anything
  you run can change or break this Kriya One; your vault and sign-ins are still yours to protect." Only you can open
  it (never the assistant, its workers or a canvas page); it closes after 30 minutes without use, and Settings → Code
  tools → Terminal turns it off. Your sign-ins stay yours to protect.
- ⋯ → **VS Code** opens a folder in VS Code on the canvas (see [VS Code](#vs-code)).

## Keyboard shortcuts

⋯ → **Keyboard shortcuts** (also in the sliders menu, and from Settings → Clicker) lists every shortcut and lets you change it: **Change**, then press the new keys (**Esc**
keeps the old one). A key another action already has asks which one keeps it; keys the browser keeps for itself
(Ctrl+W, Ctrl+T, Alt+F4 …) are refused, and ones it uses (F5, F12, Ctrl+F …) come with a warning. **Default** and
**Clear** per row, **Reset all** for everything. They are kept in this browser; tick **Same shortcuts in every
browser** to keep them on this Kriya for every browser you sign in with. The same table shows the clicker's buttons
for each action (press, twice, held, and what changes in Review mode): **change…** (or **add…**) in a row opens
Settings → Clicker at that action's buttons, or with **Learn a button** set to that action; **Edit clicker buttons…**
opens Settings → Clicker, where they are learned.

| Key (default) | Does |
|---|---|
| **Tab** | talk (from the page, the panel's buttons or the message box); press again to send. Shift+Tab and Tab in other boxes, dialogs, menus and canvas pages move the focus |
| **F8** | talk too (the second key: from anywhere, even from a text box or a canvas page); press again to send |
| **Shift+F8** | talk about the item on screen (its approval, when one waits); press again to send |
| **Esc** | cancel a recording (only while recording); also stops speaking, leaves Review mode, closes Help |
| **Ctrl+←** / **Ctrl+→** | previous / next canvas tab (not while typing in a box: there they move by a word) |
| **Alt+R** (also **R**) | Review mode on or off |
| **Enter** / **Shift+Enter** | send / new line |
| **Alt+PageUp** / **Alt+PageDown** | previous / next item in Review mode |
| **Ctrl+S** (**Cmd+S**) | save a file in the Memory view |
| **F11** | full screen |

Shortcuts never fire while you type in a text box, except the F-keys (they type nothing), Esc for a recording and
Tab in the message box. **Tab** to talk: Tab also moves the focus from button to button, which keyboard and
screen-reader users need. If you use it that way, press **F8 only (Tab moves the focus)** in ⋯ → Keyboard shortcuts:
F8 then talks and sends, and Tab is focus navigation again (**Reset all** brings Tab back). If you had chosen your own
talk key before, it stays as it was. On a Mac, Control+← / → switch desktops
unless that is turned off in System Settings → Keyboard → Shortcuts → Mission Control; pick other keys if so.

If you start voice messages with the mouse a few times, a small tip says which key does it (at most once a day, on a
computer only; **Don't show again** stops it).

## First-run setup

Install Kriya One with its one-line installer, or download it: both are on [getkriya.in](https://getkriya.in). Kriya
One isn't signed by Apple or Microsoft yet, so the first time you open a download your computer warns you: on a Mac,
**System Settings → Privacy & Security → Open Anyway**; on Windows, **More info → Run anyway**. Then the setup page
opens. The steps:

1. **Password**: **Create a password** (8 characters or more) and confirm it. On the computer Kriya One runs on,
   that's all. Setting it up from another device (a phone, another computer)? Then the page also asks for the setup
   code: it was shown when Kriya started on that computer, and it is in its log (`kriya-native.sh logs`).
2. **AI provider**: Kriya looks for AI accounts this computer is already signed in to (Claude, Antigravity, ChatGPT,
   local models). One found: **You’re all set**; another one is under **Use a different AI provider**. None:
   **Connect your AI provider**: **Sign in with Claude** or **Sign in with Antigravity**, or under **More AI providers**
   ChatGPT (Codex) or a local model (**Connect local AI**). Press **Start using Kriya**; you can also start first and
   sign in later in Settings → **Sign-ins** → **AI accounts**.
3. **Setting things up…**: voice on this computer. Kriya installs the local voice engine, downloads the voice models
   (the step names them with their sizes: on a computer with less than 6 GB of memory *Moonshine tiny (28 MB) for
   listening · Kitten TTS nano (23 MB) for speaking*; on others the speaking model is *Supertonic 3 (399 MB)*) and
   tests them. **Skip for now — finish in background** opens the chat at once; when the three checks pass,
   **Ready to experience the future →** opens it.

The name, logo, theme and voice are in ⋯ → Kriya One settings (Your assistant, Look, Voice) any time. If Kriya
restarts in the middle of setup, the page waits and continues by itself once Kriya is back (or offers **Try again**
and **Reload page**).

### Linux: allow the safety sandbox

Kriya runs every AI assistant and its commands inside a sandbox (bubblewrap on Linux) and never without it. Ubuntu
24.04 and later block that kind of sandbox (AppArmor's `kernel.apparmor_restrict_unprivileged_userns = 1`), so there
the setup page shows **One more step: allow Kriya’s safety sandbox** first: why, and the one command that fixes it
with the exact path of your install:

`sudo sh ~/Kriya/app/current/deploy/one/kriya-native.sh sandbox-enable`

Open a Terminal, run it (it asks for your password once), come back and press **Check again**. It installs a
root-owned copy of bubblewrap for Kriya and an AppArmor profile that allows only that copy: the rest of the computer
keeps the restriction. Meanwhile setup, Settings, signing in to your AI accounts, voice and your files work; chats and
workers start as soon as the sandbox works. The same step is in Settings → **Safety Shield** → **Command fence** (the
**Protection** card, Advanced); in Express, Password & safety → **Safety** shows the fence as off. `sandbox-status`
checks it and `sudo sh …/kriya-native.sh sandbox-disable` undoes it. More: the Linux part of the install guide on
[getkriya.in](https://getkriya.in).

## Troubleshooting

- **It doesn't answer**: point at the status dot in the top bar (see [The status in the top
  bar](#the-status-in-the-top-bar)). *Needs attention* or *Exited*: press **Restart** (the conversation is kept).
  *No AI engine is ready: sign in to one in Settings → Sign-ins → AI accounts*: sign in there (Advanced: AI engines &
  models → **Signed-in engines**). On Linux, chats wait while the safety sandbox
  can't start: see [Linux: allow the safety sandbox](#linux-allow-the-safety-sandbox).
- **An app you installed wants the microphone** (Kriya's desktop app): Kriya asks once for each app. Press **Allow**, and the app
  loads once more and starts to listen. A sign at the top says which app is listening; **Stop** ends it. It also ends for a
  meeting, dictation or Companion, when the screen locks, and when the app is no longer on the screen. Then start it again in the
  app. To take it back: Settings → **Sign-ins** → **Connected apps** → **Microphone** → **Take back**. In a browser, the browser asks.
- **The microphone doesn't work**: the browser needs HTTPS or this computer itself, and microphone permission. Check
  Settings → **Voice** and press **Try it** (Advanced: Voice → **Test**).
- **A voice message was not sent**: Settings menu (sliders) → **Failed recordings…** to resend it.
- **“Kriya restarted — reload …”**: after Kriya One restarts, a page that was open reloads by itself when nothing would
  be lost; otherwise this banner stays at the top. Press **Reload** (or F5) to approve, talk or open VS Code again.
- **“VS Code can't open on this address”**: the page says why. Over a plain-http LAN address (http://192.168.…),
  use Kriya's HTTPS address instead; VS Code can't run there.
- **The app looks out of date**: Settings menu (sliders) → **Update / reload app**.
- **Kriya One is not reachable**: it is stopped. Open the **Kriya One** app (on your Desktop, or in your apps), or
  run `sh ~/Kriya/app/current/deploy/one/kriya-native.sh start` in a terminal (on Windows: the Kriya One shortcut).
  Its logs: Settings → System & diagnostics → **Logs & restart** (Advanced), or `kriya-native.sh logs`. Still
  nothing? Run the one-line installer from [getkriya.in](https://getkriya.in) again: it updates Kriya One when there
  is a newer version and opens it; your chats, settings, sign-ins and files are never touched.
- **Setup started again after an update or a restart** (Kriya One 0.4.7 on a Mac): paste the same install command
  you used the first time again. It finds your Kriya One, updates it and keeps your settings; then sign in with the
  password you chose before.
