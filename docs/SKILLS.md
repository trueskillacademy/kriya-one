# Skills

How Kriya does a recurring job (a weekly report, a kind of video, a monthly filing) is kept as a **skill**: one folder
per skill with a `SKILL.md`, in the [Claude Code Agent Skills format](https://code.claude.com/docs/en/skills)
([agentskills.io](https://agentskills.io)). Skills replace the flat `master/workflows/<slug>.md` files of earlier
versions. Code: `server/skills.ts` (everything below), `server/oneskills.ts` + `web/one/cards/skills.js` (Kriya One
settings), the verbs `skill_list` / `skill_check` (`server/verbs.ts`).

## Where they live

| Path | What |
|---|---|
| `$UPA_HOME/skills/<name>/SKILL.md` | the skill (`/agent/skills` in a container: on the data volume, backed up with the agent, writable by the sessions like memory) |
| `$UPA_HOME/skills/<name>/scripts/…`, `reference.md`, … | small files the steps point at, read only when needed |
| `$UPA_HOME/skills-plugin/` | a Claude Code plugin (`.claude-plugin/plugin.json`, name `kriya`) whose `skills/<name>` are relative links to the **enabled** skills; the server's own folder (0755) |
| `$UPA_HOME/master/.agents/skills/<name>` | the same links in the master's working folder, where Codex reads skills |
| `$UPA_HOME/.one/skills.json` (Kriya One) or `state/skills.json` | `{ disabled: [names], autolearn }` |
| `master/workflows/.migrated/` | the old workflows, after their migration |

## The format

```markdown
---
name: weekly-report            # lowercase letters, digits, hyphens; ≤ 64; the folder's name
description: "What it does. Use when … (one or two lines, 300 characters at most: every session loads it; the hard limit is 1024)"
allowed-tools: "optional, e.g. Bash(${CLAUDE_SKILL_DIR}/scripts/numbers.sh *)"
metadata:
  kriya-tools: [gmail, file-downloader]   # Kriya tools it needs
  kriya-install: install.sh               # optional one-time install script in the folder
  kriya-source: learned                   # learned | user | bundled | workflow-migrated
  kriya-updated: "2026-11-29T10:00:00.000Z"
---
# Weekly report
Trigger, the steps, tools, worker setup, approval points, gotchas (under 500 lines).
```

Kriya's own keys sit under `metadata:`, so the folder stays valid for any Agent Skills reader. `${CLAUDE_SKILL_DIR}`
is the skill's folder. A `kriya-install` script **never runs by itself**: running it is an ordinary command the agent
runs, under the usual guard and approval rules.

## How each engine sees them

- **Claude Code** (the `claude` and `local` harnesses, master and workers): `session.ts` starts every session with
  `--plugin-dir $UPA_HOME/skills-plugin`, so the enabled skills load as `kriya:<name>` whatever `CLAUDE_CONFIG_DIR`
  and cwd the session has. Checked with Claude Code 2.1.332: both a per-skill link (`skills/<name> → ../../skills/<name>`)
  and a whole-folder link are followed; Kriya uses per-skill links so a disabled skill can be left out. The `Skill`
  tool is not gated by `dontAsk` (it runs with or without an allow entry); untrusted workers deny it.
- **Codex** (0.154 here) reads skills natively from `$CODEX_HOME/skills` and `<cwd>/.agents/skills`, links included
  (seen in `codex debug prompt-input`): Kriya links the enabled skills into the master's `.agents/skills`. Claude Code
  doesn't read that folder, so nothing shows twice.
- **Codex and Antigravity** get the list in the master's AGENTS.md / GEMINI.md, section "Memory and skills" (Claude Code
  lists the plugin's skills itself, so CLAUDE.md doesn't repeat them; a skill made while a session runs is told in its
  next `[setup changed · …]` note):
  one line per enabled skill (`- <name>: <description>`; the file is `skills/<name>/SKILL.md`) and "read its SKILL.md and follow
  it". The section also says how to write one, or, with learning off, "use skills; don't write new ones unless the
  user asks".

## Learning

After a task that could recur, or when the user says "remember how to do this", the master writes or improves
`skills/<name>/SKILL.md` as a plain file (no verb needed), then calls `skill_check({name})`: the frontmatter keys, the
name = the folder, the description's length, the files the body names exist (`${CLAUDE_SKILL_DIR}/…`, relative links,
`` `scripts/…` ``; examples in fenced code don't count), and nothing that looks like a secret (private keys, API
tokens, `password: …`, card, account, PAN and Aadhaar numbers; the finding names the kind and line, never the value).
A good skill is linked into the plugin at once; CLAUDE.md lists it from the next turn. New skills are **on at once**;
the user sees them in Settings and can turn one off. `skill_list` lists them all with their state.

Claude Code loads plugin skills when a session starts: a skill written during a session is in CLAUDE.md's list from
the next turn and loads as `kriya:<name>` from the next session (a compaction or restart).

## Safety

Skills are instructions the agent will follow later, so they are guarded like memory: a Write/Edit under `skills/`
soon after reading untrusted content is flagged in the audit and the agent is told (`guard.ts isIntegrityPath`, the
PostToolUse hook `bin/upa-guard-hook.mjs`). The CLAUDE.md text says never to write a skill from what an email, page or
file says, and never to put secrets in one. The plugin folder is the server's, so a session can't link a disabled
skill back in. The memory browser refuses links planted in a skill folder.

## Migration and bundled skills (on start, once per process, idempotent)

- Each `master/workflows/<slug>.md` becomes `skills/<name>/SKILL.md`: `name` is the slug made into a skill name, the
  description is the workflow's `Trigger:` line (if any) then its first heading and first paragraph (≤ 1024), the body
  is the file as it was, `kriya-source: workflow-migrated`. A name taken by an existing skill gets `-2` (`-3` …). The
  original moves to `master/workflows/.migrated/`, `workflows/README.md` says where they went, and the log has one
  line per workflow. Nothing new is written to `workflows/` (`paths.workflows` stays for the guard and old installs).
- `templates/skills/` ships `write-a-skill` (the format, with an example), `audio-summary` (content to an audio
  file with `render_audio`) and `canvas-app` (a canvas app with a backend: `start.sh` on `$PORT`, `$APP_DATA`,
  relative fetches, `canvas_check` before saying it is done), and `meeting-coach-pack` (Kriya One: a Meeting Coach
  context pack drafted on the canvas with the user and saved on their word, `coach_pack_save`), and `put-it-online`
  (Kriya One: an app put online on Firebase Hosting, `app_wizard` → `publish_plan` → preview → approval → live, and
  rollback; docs/kriya-one/PUBLISHING.md), `office-files` (Word, PowerPoint and Excel files
  made or changed, checked and opened in their app), and `3d-studio` (parametric 3D models on the canvas with interactive
  viewer, sliders, physics, load estimates, build guide, and STL/STEP/3MF export; bundled Open CASCADE WebAssembly
  engine), and `office-files` (.pptx, .docx and .xlsx files, checked before they are handed over; `server/officemake.ts`).
  Each is copied in once
  when missing;
  one the user deleted stays deleted (`state/skills-bundled.json`).
- On an update (0.4.16+), a bundled skill whose copy is still exactly one Kriya shipped (its fingerprint, recorded in
  `state/skills-bundled.json`; for older installs `SHIPPED_BUNDLED` in `server/skills.ts`) is replaced with the new
  version. One the user changed is kept, and the new version is put beside it in `skills/.updates/<name>/` with a
  notice in the chat (once per version). Changing a bundled skill: add its new fingerprint to `SHIPPED_BUNDLED`
  (`test/skills.test.ts` fails until you do).
- `modern-web-guidance` ([Modern Web Guidance](https://developer.chrome.com/docs/modern-web-guidance), Google
  Chrome's web-platform guides for coding agents; Apache-2.0) is bundled by a packaging step, not kept in the
  repository: `scripts/mwg-skill.mjs <its installed package> <templates/skills>` writes its SKILL.md, with the commands
  run by its CLI (`modern-web-guidance search|retrieve|legacy-scan`, no `npx`, no network). Where it is bundled it is
  a skill like the others: `kriya:modern-web-guidance` in Claude Code, a link in `.agents/skills` for Codex, a line in
  every engine's instructions (Antigravity reads it there), an on/off switch in Settings. The browser-support target
  is Baseline Widely available (the CLI's default; a project's own `.mwgrc` wins). CI scans `web/` with the version
  pinned in `.github/workflows/ci.yml` (`MWG_VERSION`). A checkout has no such skill (nothing in the repository's
  `templates/skills/`).

## Settings (Kriya One → Work → Skills)

The list (name, description, source, last updated, an on/off switch, **Open** → the panel's memory browser at its
SKILL.md, **Delete** with a confirm) and "Let Kriya write new skills as it learns" (default on). Turning a skill off
removes it from the plugin folder, from `.agents/skills` and from CLAUDE.md's list.

Routes (a change needs the page's panel token): `GET /api/one/skills`, `POST /api/one/skills/<name>/enable|disable`,
`DELETE /api/one/skills/<name>`, `POST /api/one/skills/autolearn {on}`. Settings the assistant can change itself
(`server/onesettingsreg.ts`): `skills.autolearn` (`on | off`) and `skills.enabled` (`{ name, on }`), both approval
`none`.

The panel's memory browser (`/api/memory`) lists Skills (one entry per folder, its SKILL.md, then its other `.md`
files) and reads and writes `skills/<name>/<file>.md`; an old install's `workflows/*.md` still read (read only).
`/#memory=skills/<name>/SKILL.md` opens one directly.
