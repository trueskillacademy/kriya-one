# Kriya One: architecture

Kriya One is one assistant in one container. A local Node server runs a long-lived **master** session on the
user's chosen engine (Claude Code, Codex, Antigravity, or Claude Code on a local model). The user talks to it in a
web panel: **chat on the left, canvas on the right**. Heavy work goes to **worker** sessions; work on other computers
goes to **host workers** on machines joined with **Kriya Host**. Everything the server keeps is plain JSON and
Markdown files in one data folder: no database server, no account system.

```
 browser ── http://localhost:8810 (panel) and :8910 (canvas origin) ─────────────────────────────────┐
 ┌──────────── chat ─────────────┐ ┌──────────── canvas ──────────────────────────────────────────┐   │
 │ you: …                        │ │ pages, tool apps, previews (each on the canvas origin)        │   │
 │ assistant: …  [approval card] │ │ ─ approval bar: [comment…] [Request changes] [Approve] ─      │   │
 └───────────────────────────────┘ └───────────────────────────────────────────────────────────────┘   │
        │ REST + SSE (/api/events), the voice session (WebSocket), the in-browser voice models            │
 ┌──────▼──────────────────────── Kriya One server (one Node process, server/) ─────────────────────────┤
 │ http.ts      panel, REST, SSE, canvas pages and tool apps, /files, the setup and settings (one.ts)   │
 │ mcp.ts/verbs the `upa` MCP server the sessions and tools call (per-session bearer token)              │
 │ master.ts    inbox → turns → replies          workers.ts   spawn / monitor / nudge / finish           │
 │ session.ts   an engine session in tmux (Claude Code; codex.ts, agy.ts, local.ts for the others)       │
 │ canvas.ts    items, versions, approvals       tools.ts     the toolbox (tools/ + the user's own)      │
 │ onehosts.ts  Kriya Host machines → server/hosts/ (join, connections, host workers, task jobs)         │
 │ voice*.ts    speech services and the phone's voice session   onevault.ts / onework.ts  vault, board   │
 └──────┬───────────────────────────────────────────┬──────────────────────────────────────────────────┘
        │ tmux (sessions run as user `agent`)          │ outward WebSocket from each joined machine
 ┌──────▼─────────────┐  MCP: upa + tools  ┌──────────▼───────────┐       ┌────────────────────────────┐
 │ master session     │◀──────────────────▶│ worker sessions × N  │       │ Kriya Host (host/, Go) on   │
 │ (engine of choice) │                    │ (engine per worker)  │       │ another computer: jobs,     │
 └────────────────────┘                    └──────────────────────┘       │ engines, desktop, phone     │
                                                                          └────────────────────────────┘
```

## The container

`docker/agent.Dockerfile` is the base (Ubuntu, Node 24, tmux, Chromium through Playwright, Claude Code, uv, the
fonts); `docker/one.Dockerfile` adds Codex, the Antigravity CLI, the Modern Web Guidance skill, Graphviz and
poppler-utils, and builds the kriya-host binaries for every OS. `KRIYA_MODE=one` is set in the image. The panel
listens on 7800 and its canvas origin on 7900 (published as 8810 and 8910). Volumes: `/agent` (the assistant's data),
`/home/agent` (the engines' sign-ins and installed tools), `/shared` (files shared with the user).

The server runs as user `upa`; the sessions, their tools and the apps they write run as user `agent`
(`safeenv.ts`, `docker/entrypoint`), so they can't read the server's secrets (the panel password key, the vault key).
`docker/upa-firewall` closes the host and the LAN to the sessions except the addresses the user's services need.

## Data folder (`/agent`, `$UPA_HOME`)

```
master/          the master's working folder: CLAUDE.md (regenerated), memory/
skills/          skills (Agent Skills format; docs/SKILLS.md)
canvas/<item>/   every canvas page the master showed, versioned
tools/<slug>/    tools the master (or the user) made, each a git repo with its data backed up
workspaces/      default folders for workers
state/           state.json, chat.jsonl, sessions/, logs/
.one/            Kriya One's own settings, secrets, vault, board, phones and Kriya Host state (the server's only)
```

## The parts

- **Engines** ([docs/HARNESSES.md](docs/HARNESSES.md)): Claude Code is driven interactively in tmux (paste the
  prompt, the Stop hook ends the turn, the status line gives cost and context); Codex and Antigravity run one
  non-interactive turn at a time; `local` is Claude Code pointed at a local model server. Each engine signs in with
  the user's own account inside the container (`enginelogin.ts`, `claudelogin.ts`).
- **Canvas** (`canvas.ts`, `canvasorigin.ts`): pages and tool apps load from a second origin (port + 100), so a page
  can't reach the panel; approvals attach to canvas items, and outward actions must present an approved approval.
- **Tools** (`tools.ts`, `toolguard.ts`): a folder with `manifest.json`, an MCP server and an app. The built-in ones
  are in `tools/`; the master can write new ones, which are versioned with git and rolled back when their start-up
  check fails.
- **Voice** ([docs/kriya-one/browser-voice.md](docs/kriya-one/browser-voice.md)): speech recognition and synthesis
  in the browser (WebGPU or WASM) with models the server mirrors on first use (`voicemodels.ts`), or self-hosted
  speech servers (`oneservices.ts`); the phone app's voice session is `voicesession.ts`.
- **Kriya Host** ([docs/HOST.md](docs/HOST.md)): `host/` is the Go program; `server/hosts/` is the server side
  (join codes, the machines' outward WebSocket, file copies, host workers and task jobs), loaded by `onehosts.ts`.
  Desktop control, the presenter (clicker) and the phone bridge also run through it.
- **Prompt-injection guard** ([docs/PROMPT-INJECTION.md](docs/PROMPT-INJECTION.md)): outside content is wrapped and
  scanned (`untrusted.ts`, `guard.ts`), untrusted workers can only read and report, and approvals come only from the
  panel itself (`panelauth.ts`).
- **Automations** ([docs/AUTOMATIONS.md](docs/AUTOMATIONS.md)): schedules, webhooks (`onehooks.ts`), file, page and
  board triggers; a run is a worker whose result is a new canvas version and a note in the inbox.
- **Settings and setup** (`one.ts`, `web/one/`): the first run at `/setup`, then Settings for the engines, voice,
  devices, machines, vault, one-time codes, automations, skills, HTTPS for other devices and the version.
