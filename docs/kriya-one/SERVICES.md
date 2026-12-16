# Kriya One: models and services

Kriya One (one assistant on this computer) keeps its own registry of the services it talks to besides
its engine: speech-to-text (ASR), text-to-speech (TTS), local models (llm), embeddings, image generation, vision,
video and anything else. Settings → **Models & services**; the assistant can add and change them itself, with the
user's approval where it matters (item 8).

## The registry

`$UPA_HOME/.one/registry.json` (server/oneservices.ts): the server's own file (0600, uid `upa`), which the Claude
sessions (user `agent`) can't read or plant. One entry per service:

```
{ id, kind, label, url (as the server calls it), typed (as the user typed it), token?, model?, models?, voice?,
  language?, languages?, default, enabled, health_path, addedBy: 'user' | 'agent', addedAt,
  lastCheck: { ok, ms, at, error? }, api?: 'anthropic' | 'openai' (llm), context? (llm), dims? (embedding) }
```

- Kinds: `asr, tts, llm, embedding, image, vision, video, other`. **One default per kind**: the first of a kind is its
  default; Make default moves it; removing the default makes the next of its kind the default.
- Tokens stay in this file and in the generated services file. No view, no verb answer and no log carries one
  (`hasToken: true` instead). Only the user types a token (the Services card); the assistant never takes one.
- From it, `one.ts applyVoice()` writes **`.one/services.json`** (the format `server/services.ts`
  reads through `UPA_SERVICES_FILE`): every enabled entry, the asr/tts ones only while voice is on "Voice servers" (their
  defaults are what voice uses). `service('embedding')` gives `{url, model, token}`. And **`.one/firewall.json`**:
  those addresses plus the URL peers; a host port the container didn't open at start answers `restart: true` and the
  page restarts Kriya One to open it.
- Migration: the voice servers of `one.json` (`voice.asr`, `voice.tts`) become the entries `asr` and `tts` (default)
  once (`migrated: true`); `one.json` keeps the current defaults too, so an older image still finds them.

## Probe: what is at an address

`probe(url, kind?)` (Check in the card, every add, Test, `service_add`). `host:port` means `http://host:port`.

| kind | calls (5 s each; audio and the 1-token message 30 s) | records |
|---|---|---|
| any | `GET /health` (nothing answers: unreachable, said plainly) | reachable, 401/403 → needs a token |
| llm | `GET /v1/models`; `POST /v1/messages` (1 token); on 404 `POST /v1/chat/completions`; Ollama `POST /api/show` | models, `api`, context (warned under 32k) |
| tts | `GET /v1/voices`; `POST /v1/tts` "Hello." | voices, the default voice, supported `languages` when listed |
| asr | `GET /v1/models`; `POST /v1/transcribe` with a second of silence; on 404/405 (or `protocol: openai`) `POST /v1/audio/transcriptions` (file, model, response_format=json) with the model given, else a speech-looking one `/v1/models` lists | its models and supported `languages` when listed, `protocol` (`kriya` / `openai`), the model it used |
| embedding | `GET /v1/models`; `POST /v1/embeddings {input: ["hello"], model}` | dims |
| image | `GET /v1/models`, else `/health` | models |
| none given | the first that answers: `/v1/voices` → tts, `/v1/transcribe` not 404/405 → asr, `/v1/audio/transcriptions` answering a transcript → asr (openai), `/v1/models` with an id containing "embed" → embedding, else llm; else `other` | the kind, `guessed: true` |

A failure carries the server's own words (`POST /v1/tts: HTTP 400: unknown language 'en'; …`).

### Speech-to-text protocols (0.4.8)

An asr entry has `protocol`: `kriya` (Kriya's `POST /v1/transcribe`, the default when none is said: Granite and the
Kriya speech servers) or `openai` (OpenAI's `POST /v1/audio/transcriptions`: faster-whisper-server, speaches, vLLM
audio models, Groq, OpenAI, Fluid Speech Pro, Rumble), and an optional `language` hint (`en`, `hi`, `en-IN`). Settings →
Models & services → Add has a Protocol select (Detect automatically / Kriya / OpenAI-compatible) and a Model field
for speech-to-text, and each asr row a Protocol select; `node server/onecli-run.ts services add ADDR --protocol
kriya|openai|auto --model M --language L`; the assistant's `service_add` takes `protocol` and `language`. Every take (voice.ts, dictate.ts,
Settings → Voice's Test) goes through `server/asrclient.ts`, which maps Kriya's form to OpenAI's: `file`, `model` (a
language code in `model` goes as `language` instead), `language` (ISO-639-1: `en-IN` → `en`), `prompt` (the vocabulary's
terms, about 600 characters), `response_format=json`; the answer's `text` (json, verbose_json or a text/plain body) comes
back as Kriya's `{text}`. An OpenAI server has no `/v1/info`, so takes over a minute go in pieces cut at pauses. An
address typed with its `/v1` (`https://api.groq.com/openai/v1`) works; health for one without `/health` is
`GET /v1/models`.

Only an llm with `api: 'anthropic'` can run Claude Code (the `local` harness): Ollama ≥ 0.14, llama.cpp's
`llama-server`, vLLM, or a LiteLLM proxy in front of an OpenAI-only server (Kriya doesn't ship one).

## Health

Every 5 minutes (`KRIYA_ONE_HEALTH_MS`) for enabled services, and on Test: `GET <health_path>` (an llm without
`/health`: `GET /v1/models`). The card shows up (ms) / down (why), and the category's tile counts the ones down.
A change (down ↔ up) does **not** reach the assistant (0.4.5): it mentions a service only when a task needs it and
the call fails. The speech services (asr, tts) are not checked while voice doesn't use them (voice "In this browser"
or off): the card says "Not used: voice is set to “In this browser”", not a misleading "down" (their firewall port is
closed then). A service the container's boot firewall still closes says so ("… until Kriya One restarts").

### The browser fallback (0.4.7, U11)

With voice on **Voice servers** and Settings → Voice & speech → Voice → **When a voice server is down, use this
browser's voice** on (the default; `voice.fallback` in settings_change, `node server/onecli-run.ts voice --fallback on|off`,
`one.json` `voiceFallback: false` when off), `/api/voice/status` carries `fallback: {browser, keywords, revisions,
mirror, names: {asr, tts}, down: {asr, tts}}`: the "In this browser" models and the servers' names (label and
host:port, this machine's as localhost). The panel (web/browservoice.js `here()`, web/voice.js) hears a take, or speaks
a reply, with its in-browser models when the status says that half's server is down, or when the call to it fails
with 503/504 (the take or reply then runs here, the server was tried once). The voice overlay says "Using this
browser's voice: <server> is down" once; the title-bar chip (amber) says it while it lasts. The next status that says
the server answers (the app asks every minute) switches back; the chip's own request re-checks a down default service
(at most every 30 s, `oneservices.recheckDown`) so it clears as soon. Nothing reaches the assistant (0.4.5 N4). Off:
the chip says "Speech recognition down" / "Voice down" as before and a take fails with the server's error.

## Local models (item 1)

`.one/models.json` (server/onemodels.ts): `{ workerDefault: 'claude' | 'local', workerService, master }`. See
[HARNESSES.md → In Kriya One](../HARNESSES.md#in-kriya-one-no-launchpad): workers when asked (default), all workers
by default (`spawn_worker` without `harness` runs `local`), or the main agent (the engine **Local model**, which
restarts). The master's CLAUDE.md gets a section (`localModelsSection()`) naming the local model when there is one.

## The voice picker (item 5)

Settings → Voice & speech → Voice → **Voice servers** (and Setup → Voice): the registry's TTS and ASR services (or a new
address), a **Voice** dropdown from the TTS's `GET /v1/voices` (`{voices: [{id, name?, gender?, language?, languages?}],
languages?, default?}`), a **Model** dropdown from the ASR's `GET /v1/models` when it lists them (else a box), and a
**Language** picker for each speech service (**Auto-detect** plus the languages the service advertised, or a common list
when it didn't: English, Indian English, Hindi, Kannada, Tamil, Telugu, Malayalam, Marathi, Bengali, Gujarati, …). The
same **Language** picker appears when adding or editing an ASR or TTS service in Settings → **Models & services**, and
the chosen language is shown on the service card and sent in every transcription and synthesis path (voice chat, Point &
say, dictation, narration/audio-summary). Services with no language set behave as Auto-detect (unchanged). The choice
is the entry's `voice` / `model` / `language`; the default TTS's voice is `config.ttsVoice`.

## Routes (the settings page; a change needs the panel token)

| route | |
|---|---|
| `GET /api/one/services` | the list (no tokens) |
| `POST /api/one/services` | add, or edit by `id` (`url, kind?, label?, token?, model?, voice?, default?, enabled?`); a new address is probed first |
| `POST /api/one/services/probe` | `{url, kind?, token?, model?}` → what answers |
| `POST /api/one/services/<id>/test` · `default` · `enable` · `disable` | |
| `DELETE /api/one/services/<id>` | |
| `GET /api/one/services/<id>/voices` · `models` | for the pickers (Fetch models keeps the list) |
| `GET` / `POST /api/one/models` | `{workerDefault, workerService}` |
| `POST /api/one/engine` | `{id: 'local', service, model, effort}` for the main agent |

## From the command line (0.4.7)

`node server/onecli-run.ts services list|add|test|default|remove|show` and `node server/onecli-run.ts voice`, run on
this computer with the app's Node.js (from `~/Kriya/app/current`, with the instance's `UPA_HOME`), ask the running
server over a local socket (server/onecli.ts): `$UPA_HOME/.one/cli.sock` (a named pipe on Windows),
`KRIYA_ONE_CLI_SOCK` to choose, `KRIYA_ONE_CLI=0` for none. The socket is 0600 in the server's own folder, which the
native guard hides from the assistant's commands; that is its only check (no cookie or panel token). The server answers
with the routes above (`oneservices.route`, as Settings calls them), `POST /api/one/voice` (`{mode, asr?, tts?}` by
id: one.ts `setVoice`) and `POST /api/one/voice/fallback` (`{on}`), each with the state after it (`GET /cli/state`).
A token goes in on stdin only (`--token-stdin`). Exit codes: 0 done, 1 refused or failed, 2 a usage mistake.

## Settings Kriya changes itself (item 8)

`server/onesettingsreg.ts` is the shared contract (byte-identical on every workstream branch): a module registers
its settings `{key, category, title, shape, approval, get, set?}` at import. The master's verbs
(`server/verbs.ts`, Kriya One only, master only; logic in `server/onesettingsverbs.ts`):

| verb | |
|---|---|
| `settings_list({category?})` | every registered setting with its value (never a secret; a gone one is left out) |
| `settings_change({key, value, reason, approval_id?})` | `approval: 'none'` applies at once; `'ask'` creates an approval card (old → new, why) and applies by itself when the user approves; the second call with `approval_id` gives the result. `restart: true` → the agent tells the user and asks before `restart_kriya` |
| `restart_kriya({reason})` | always an approval; Kriya One restarts itself |
| `service_add({url, kind?, label?, model?, voice?, protocol?, language?, make_default?})` | probes, then asks (Kriya will send data there) unless the user typed that address in Settings within the hour; a 401/403 → "add its token in Settings → Models & services" |
| `service_list()`, `service_test({id})` | |
| `service_remove({id})` | asks |
| `service_set({id, voice?, model?, language?, default?, enabled?})` | voice / model / language / default at once; enabled asks |

What waits for an approval is kept in `.one/pending-changes.json` (the server's own file). Registered by this
workstream: `services.<id>.voice`, `services.<id>.model`, `services.<id>.language`, `services.<id>.default` (none),
`services.<id>.enabled`, `models.workerDefault`, `engine` (`{id, model?, service?}`), `voice.mode` (ask).
