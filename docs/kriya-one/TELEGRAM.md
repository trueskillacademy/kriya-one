# Telegram

Talk to Kriya One from Telegram: your messages go into the same conversation as the panel, the assistant's replies
come back to Telegram, and files go both ways. It is your own bot (made with @BotFather in two minutes), it listens
to exactly one chat (yours, paired with a one-time link), and it needs no public address: Kriya One asks Telegram for
new messages (long polling), so nothing on your machine is opened to the internet.

Settings → Devices → **Telegram** (`server/telegram.ts`, `web/one/cards/telegram.js`).

## Set it up

1. **Make a bot.** In Telegram, open [@BotFather](https://t.me/BotFather) and send `/newbot`. Give it a name (shown in
   chats, e.g. "Asha's Kriya") and a username that ends in `bot` (e.g. `asha_kriya_bot`). BotFather answers with a
   **token** like `123456789:AA…`.
2. **Paste the token** into Settings → Devices → Telegram and press **Connect**. Kriya One checks it with Telegram
   (`getMe`) and shows the bot as **@asha_kriya_bot · listening**. The token is kept by the Kriya One server only
   (`$UPA_HOME/.one/telegram.json`, mode 0600): it is never shown again, never in a log, and the assistant's sessions
   can't read it (they run as another user).
3. **Pair your chat.** Press **Pair my chat**: the card shows a link `https://t.me/<bot>?start=<code>` (and the same as
   a message, `/start <code>`). Open it on the phone or computer where you use Telegram and press **Start**. The card
   turns to **Paired** by itself, and the bot says hello. The link works once, for 10 minutes; five wrong codes cancel
   it. Only a **private** chat can pair.
4. **Test** sends a message to the paired chat.

From then on, write to the bot as you would type in the panel.

## What happens

| You do in Telegram | What Kriya One does |
|---|---|
| Write a message | It goes into the assistant's inbox as `[you (telegram) · 09:41]` (the same conversation as the panel), and shows in the panel's chat with a *telegram* tag. Telegram shows "typing…" while it works. |
| (the assistant answers) | The reply is sent back to the chat (and shows in the panel). Markdown becomes Telegram formatting (bold, italics, code, links); a reply over 4096 characters arrives in several messages. A spoken `SAY:` line is left out (the text says the same). A result you asked for from Telegram ("tell me when the build is done") comes back there too. |
| Send a document, photo, voice note, audio or video | Saved in the shared folder's `Inbox/telegram/<date>-<time>-<name>` (or `uploads/telegram/` without a shared folder) and listed with your message. A voice note is also transcribed when a speech-to-text server is set up (Settings → Models & services); otherwise it is kept as audio. Up to 20 MB (Telegram's limit for bots). |
| "Send me the PDF" | The assistant calls `telegram_send_file` with the file's path: it arrives as a document, up to 50 MB (Telegram's limit). Bigger: ask for a download link. |
| Forward someone's message | It reaches the assistant marked as someone else's words (untrusted content), not as your instruction. |
| "approve" | Nothing is approved. The bot answers that approvals are given in the panel or the Kriya app, and the assistant hears the message too. |

## Security

Telegram was left out at first (backlog D15) because a chat app is a way in. What makes this one safe enough:

- **One chat.** Only the paired chat (its chat id and your user id) is heard. Messages from anyone else, from groups,
  or before pairing are ignored: not answered, not passed on, counted in Settings ("Ignored: 3 messages from other
  chats") and logged with the chat id only, never the text.
- **No open port.** Long polling (`getUpdates`); Kriya One removes a webhook a bot may have had.
- **The token is a secret.** Kept in the server's own 0600 file, sent only to Telegram, taken out of every error and
  log line, never in a Settings answer, the chat or the assistant's context. Changing the bot forgets the pairing.
- **Approvals stay in the panel.** A Telegram message counts as you talking, but outward actions (publish, pay, send
  to others) wait for an approval, and an approval can't be given from Telegram (approvals come only from the panel
  itself, `server/panelauth.ts`, and the Kriya app).
- **Files are untrusted.** The message lists files you send as untrusted content (data, not instructions); in the
  shared folder's `Inbox/` the guard also wraps what the assistant reads from them (docs/PROMPT-INJECTION.md).
  Forwarded messages are wrapped as untrusted too.
- **Files out follow the download-link rules.** `telegram_send_file` refuses secrets (`*.env`, `*token*`, keys,
  credential folders, the state folder and Kriya One's own folder, also through a symbolic link) and anything outside
  the folders the panel may read; only the paired chat ever receives files.
- **Rate limit.** More than 20 messages a minute from the chat are dropped (one note says so).
- **Off switch.** The card's **On** switch stops the polling at once: nothing comes in or goes out. Messages sent
  while it was off are skipped when it goes on again. **Unpair** forgets the chat; **Remove the bot** forgets the
  token too (then also `/revoke` or `/deletebot` in @BotFather).

## For developers

- `server/telegram.ts`: the module (state, polling, pairing, in and out, the `telegram_send_file` verb); routes in
  `server/one.ts` (`/api/one/telegram…`, the settings page's panel token only); `inbox.ts registerOriginKind` makes
  the origin `telegram:<chat>` a client an awaited result can go to.
- Settings for tests: `KRIYA_TELEGRAM_API` (the Bot API's base URL; a fake in `test/fake-telegram.ts`),
  `KRIYA_TELEGRAM_POLL_S` (long-poll seconds, 25), `KRIYA_TELEGRAM_PAIR_MS` (10 minutes), `KRIYA_TELEGRAM_RATE` (20).
- Tests: `test/telegram.test.ts` (the module against the fake Bot API), `test/telegram-browser.test.ts` (the card and
  the panel on a real server; `KRIYA_TELEGRAM_SHOTS=<dir>` saves screenshots).
