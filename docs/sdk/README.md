# Kriya SDK

Your own app can use the Kriya that is already running: it can turn speech into text, turn text into speech, and have
one AI worker that uses only the tools your app gives it.

## Connect an app in 5 minutes

1. In Kriya, open **Settings → Sign-ins → Connected apps**.
2. Type the app's name, tick what it may do, and press **Create key**. Copy the key: Kriya shows it only once.
3. Try the key:

   ```sh
   export KRIYA_URL=http://localhost:8810   # the address you open Kriya at
   export KRIYA_KEY=ksk_...
   curl -H "Authorization: Bearer $KRIYA_KEY" $KRIYA_URL/api/sdk/v1/status
   ```

4. Run the smallest app, [hello.mjs](hello.mjs) (Node 24 or newer, nothing to install). It needs **AI worker** ticked:

   ```sh
   node hello.mjs "Remember to buy milk"
   ```

   The worker calls the app's tool `add_note`, the app saves the note, and the worker answers.

To cut an app off, press **Remove** next to it. Its connection closes at once, its worker ends, and that worker's
conversation is deleted.

## The key

- Send it in the header `Authorization: Bearer ksk_...`, or in the first WebSocket message. Never put it in an address.
- Keep it where your app keeps secrets, not in code you share. Lost it? Remove it and make a new one.
- It opens only the addresses on this page. Kriya's chats, files and settings stay closed to it.
- Use `https` when the app runs on another computer.

## Speech

| Call | What you send | What you get |
|---|---|---|
| `GET /api/sdk/v1/status` | | `{sdk, app, permissions, speech: {listen, speak}}` |
| `POST /api/sdk/v1/listen?lang=en` | one finished recording: WAV, at most 60 seconds | `{text, lang, ms}` |
| `POST /api/sdk/v1/speak` | `{"text": "नमस्ते", "lang": "hi"}`, at most 1200 characters | a WAV file |

`lang` is a language code such as `en` or `hi`. If the voice in Kriya can't speak that language, you get an error and
not the wrong language. Your user's own talking with Kriya always goes first, so an answer can take a little longer.

## The worker

`GET /api/sdk/v1/engines` lists the AI providers, their models and efforts, and what the app chose last. Save a choice
with `PUT /api/sdk/v1/engines/last` and `{engine, model, effort, auto}`.

Then open the WebSocket `/api/sdk/v1/connect`. Every message is JSON with a `type`.

| Your app sends | |
|---|---|
| `hello {key, version: 1}` | first, within 5 seconds |
| `tools.declare {tools}` | each tool: `{name, description, inputSchema, confirm?}`; at most 32 |
| `worker.start {engine, model, effort, instructions}` | `instructions`: how it should work, at most 8000 characters |
| `worker.send {id, text}` | your own id; at most 16,000 characters |
| `tool.result {callId, ok, result?, error?}` | within 30 seconds |
| `worker.stop {}` | ends the worker and its conversation |

| Kriya sends | |
|---|---|
| `welcome {app, permissions, sdk}` | you are connected |
| `worker.state {state, message?}` | `off`, `starting`, `ready`, `busy`, `sleeping` or `error` |
| `tool.call {callId, name, args}` | do it, then send `tool.result` |
| `worker.done {id, text}` / `worker.failed {id, message}` | the answer to your message |
| `error {code, message}` | something you sent was refused |

What a thinking model thinks (`<think>…</think>`) is taken out of answers and tool calls.

A worker on Claude is told the email of the Claude account by Claude Code itself. Kriya takes it out of what the worker
sends to the app, but an app that tries hard could still get the worker to spell it out. Connect only apps you trust.

Good to know:

- **Declare the tools before you start the worker**, each time you connect.
- **Messages wait in order**, up to 20 while the worker is busy.
- **When the app is gone for a minute, the worker sleeps.** Connect again and send a message: it goes on in the same
  conversation. Answers that came in between are sent when you are back. What was still running is told as failed.
- **`worker.start` with another provider, or after `worker.stop`, begins a new conversation.** Another model of the
  same provider keeps it.
- **One connection per app.** A newer one closes the older one with code 4409. Don't reconnect by yourself after 4409
  or 4401 (the key is wrong or was removed).
- **Check a tool's arguments yourself.** They come from an AI. Kriya does not check them against your `inputSchema`.
- **`confirm: true` means your app asks its user** before it acts. Kriya only tells the worker so. The 30 seconds count
  while you ask. If time may run out, answer at once with "waiting for the user" and send the outcome as a new message.
- Kriya runs at most 5 app workers at the same time.

## Errors

Over HTTP: `{"error": {"code", "message"}}`. The message is in plain words, ready to show.

| Code | Meaning |
|---|---|
| `no_key`, `bad_key` | no key, or one Kriya does not know |
| `not_allowed` | the key was made without this permission |
| `busy` | too much at once: try again in a moment |
| `not_ready` | speech or the AI provider is not set up, or is still starting |
| `bad_request`, `too_large` | something in the request is wrong, or too big |

Web pages of other sites can't use the HTTP addresses, because Kriya sends no CORS headers. Call them from your app's
own program.
