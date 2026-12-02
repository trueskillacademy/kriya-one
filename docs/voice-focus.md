# Only the agent in focus speaks (item 78)

The user is on one agent; another agent they gave a task to finishes. Its spoken reply must not play over the agent on
screen. It waits in that agent ("unheard", with a badge) and is spoken when the user switches to it.

## The rule

- **In focus** = the agent on a device's screen. A panel in the launchpad is in focus while it is the panel shown (the
  launchpad's hello `self.shown`); a phone's voice session while the launchpad hasn't moved it to another agent (the
  `switched` handoff, or a handoff to another agent). A client that never said otherwise (a panel in its own tab, an
  old app) is in focus: nothing changes for it. `server/voicefocus.ts`.
- **Held**: when a turn's final reply is for clients none of which is in focus (`meta.origin`), or answers something
  the user said on a device that has since switched away (its voice session here is gone), or reports an awaited watch
  whose asker switched away and no other client of this agent is in focus, the reply is **held** (`inbox.ts`
  `holdFor`, `TurnClass.held`, chat `meta.held`). Nobody reads it aloud; it is not a background update. It is kept in
  `state/unheard.json` (`server/unheard.ts`, 50 at most, 24 h).
- **Play on switch**: the first device that puts this agent in focus takes the held replies (oldest first) and speaks
  them: the launchpad panel when it is shown (`web/voicefocus.js`, `POST /api/voice/unheard/take`), the phone when its
  voice session connects (or when one is held while it is connected and in focus). Taking marks them heard by that
  device, so no other device says them again. Skip (the toast's button), the clicker or a talk press stops them; they
  stay in the chat. A panel speaks the ones asked by voice; the phone speaks them all.
- **Badges**: the agent tells the launchpad its count (`POST /agent-api/unheard {count}`); the launchpad keeps it
  (`/api/agents` and `/api/device/agents` `unheard`) and sends `{type:'unheard', id, count}` on its SSE stream (only to
  users who may see that agent). Every device's launchpad shows it on the agent's mark: the rail tab, the home launcher
  card, the phone's chips, the Ctrl K switcher, and the panel's ⋯ "Switch to" list.
- **Chime and cue**: when an agent that isn't on screen holds a new one, the launchpad (after 1.2 s, if nobody took it)
  asks the panel on screen for the chime and the cue "*Agent* has a reply for you" (no content): `{type:'upa:lp-cue',
  agent, count, chime, text?}`. On the home page, only the chime. For phones the launchpad tells the other running
  agents (`POST /api/inbound/unheard {agent, count, devices}`): a voice session there that is in focus gets
  `{type:'elsewhere', agent, count, cue, chime}` and the cue as a `say` with `cue: true`.
- **Exceptions**: approvals and browser hand-offs that need the user notify at once as before (an approval card is not
  held; a held turn's approvals are still spoken on the phone; a browser hand-off stays an update of kind `handoff`).
- **Off**: `UPA_VOICE_FOCUS=off` on an agent turns holding off.

## Settings (per device)

Launchpad → Settings → **voice on this device** (`localStorage['kriya.voiceFocus']`), sent to every panel as
`{type:'upa:lp-voicefocus', speakNow, chime, cue, device}`:

| setting | default | |
|---|---|---|
| Speak other agents' replies right away | off | on: this device's panels count as in focus even when hidden (the old behaviour) |
| Chime | on | a soft chime when another agent holds a reply |
| Say who has a reply | on | the cue line, said by the agent on screen |
| This device | Phone / TV / Desk / Browser | the name "heard by" records |

The phone app sends the same in its `config`: `speak_others` (default false), `cue` (default true), `chime` (default
true).

## API

| | |
|---|---|
| `GET /api/voice/unheard[?device=]` (panel) | `{unheard, count, heard?}`: what waits; what that device heard |
| `POST /api/voice/unheard/take {device}` (panel) | `{items}`: this tab was put on screen; it speaks these, now heard here |
| `POST /api/voice/focus {shown}` (panel) | this tab has the agent in focus or not |
| SSE `{type:'unheard', count, agent}` (panel) | the count changed |
| voice session `hello` | `features` has `unheard`; `unheard` the count |
| voice session `reply` | `held: <id>` when held (text, no audio) |
| voice session `unheard {turn, ids, count}` | held replies spoken now: `reply_part` with `unheard: <id>`, then `done` |
| voice session `elsewhere {agent, count, cue, chime}` | another agent holds a reply; `say` with `cue: true` follows when `cue` |
| `POST /agent-api/unheard {count}` (launchpad) | an agent's count |
| `POST /api/inbound/unheard {agent, count, devices}` (agent) | another agent holds replies (bearer UPA_INBOUND_TOKEN) |

## The Android app

Needs (separate repo, `upa-android`): send `speak_others`/`cue`/`chime` in `config` from its settings; play its chime
on `elsewhere` with `chime: true`; show `unheard` from `/api/device/agents` as a badge in its agent list; show a
`reply` with `held` in the transcript without waiting for audio. Old apps work unchanged: they ignore the new events,
and the held replies arrive as ordinary `reply_part`s when they connect.

## Tests

`test/voicefocus.test.ts` (the rule, take, per device, approvals, defaults, cue), `test/voicesession.test.ts` (the
`focus:` tests: the phone), `test/voicefocus-browser.test.ts` (two panels embedded like the launchpad),
`launchpad/test/unheard.test.ts`, `launchpad/test/voicefocus-web.test.ts`, `launchpad/test/voicefocus.browser.mjs`
(badges and settings, light and dark screenshots), `test/launchpad-embed.test.ts` (the Switch to badge).
