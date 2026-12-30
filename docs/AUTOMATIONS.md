# Automations

An automation is **trigger → optional condition → job → output + notify**. The engine runs in each agent's server
(`server/automations.ts`), so automations run whether or not the user has a panel open. The launchpad passes webhooks
on and shows every automation in **Automations** (`launchpad/server/automations.ts`, `launchpad/web/automations.js`).

```
trigger ──► condition? ──► run: a worker with the saved brief ──► output/ → new version of the SAME canvas item
 schedule      payload        (model, effort, tools, playbook)      "[automation <name> · done/failed/stopped]" + 3 lines
 file          path op value   max runtime, max cost, retry once     in the agent's inbox (→ the phone as an update)
 webhook                       approvals pause the run
 board · page · email · button · phrase · run_now
```

## Making one

The agent does it when asked (`automation_create`), or the user in the launchpad (Automations → New automation).

```
automation_create({
  name: "Stocks vs gold",
  when: "every weekday 10:00 IST",
  task: "Compare these 10 stock prices with gold today and chart them…",
  model: "opus", effort: "high",
  canvas_title: "Stocks vs gold"
})
```

Agent verbs: `automation_create`, `automation_list`, `automation_update`, `automation_pause`, `automation_resume`,
`automation_run_now`, `automation_delete`, `automation_history`; a run's worker has `automation_approval`.

A run's state: `running`, `awaiting-approval`, `done`, `failed`, `timeout`, `stopped` (its worker was stopped by hand: no
second try, an open approval of it is withdrawn) or `skipped`.

| Field | Meaning |
|---|---|
| `when` | A schedule in plain words or cron: "every weekday 10:00", "daily at 9am", "every monday and thursday at 18:30", "every 15 minutes", "every 2 hours", "every month on the 1st at 08:00", "0 10 * * 1-5". A zone at the end (IST, UTC, Europe/Berlin) wins; else `timezone`; else the agent's `TZ` (the launchpad's per-agent time zone); else Asia/Kolkata. |
| `trigger` | Any other trigger (below). |
| `condition` | `{path, op, value}` on the trigger's payload: `eq ne contains matches gt gte lt lte abs_gte`, e.g. `{path: "amount", op: "gte", value: 1000}`. |
| `task` | The job: everything the worker needs (it sees nothing else). `null`: no job, the payload is the notification. |
| `model`, `effort`, `tools`, `approach`, `verification` | The worker's brief. |
| `playbook_id`, `playbook_inputs` | A **scheduled web job**: the run calls `playbook_get` and follows the site playbook with these inputs. |
| `canvas_title` | The canvas item every run publishes a new version of (default: the name). |
| `notify` | `inbox` (default) or `phone`: the master answers with a SAY line, which reaches the phone as a background update. |
| `missed` | A schedule that passed while the machine was off: `run_once` at start (default) or `skip` (noted in the history). |
| `retry` | Retry a failed or timed-out run once (default true). |
| `max_runtime_min`, `max_cost_usd` | Stop a run after this long (default 30; time waiting for an approval doesn't count) or above this cost (no retry). |
| `scope` | `personal` (default) or `company` (every staff member sees it in Automations, read-only). |
| `button`, `phrases` | The clicker's **Run automation A/B/C** action, and exact phrases ("stocks update") that run it when the user says or types them. |

## Triggers

| Type | Fields | Fires |
|---|---|---|
| `schedule` | `when` or `cron` + `timezone` | at each matching minute. A fire more than 5 min late counts as missed. |
| `file` | `folder` (in /shared or the agent's data), `glob` (`*.pdf`, `**/*.csv`) | once per new file, after its size held still for one look (20 s). Files already there when it starts don't fire. |
| `webhook` | – | `POST /hooks/automations/<agent>/<au_…>` on the launchpad with the secret in `x-kriya-token` (or `Authorization: Bearer`, or `?token=`). The JSON body (form fields, or `{text}`) is the payload. 30 accepted calls a minute per webhook; 20 bad secrets per address per 10 min, then 429. 202 `{run_id, status}`; 401 bad secret; 503 agent stopped. |
| `board` | `event`: `assigned` (`assignee`: me / any / a login or name), `moved` (`column`), `overdue` | on the change, polled every minute through the launchpad's board, as the agent's owner. An overdue card fires once. |
| `page` | `url`, `selector` (tag, #id, .class, [attr=value]), `match` (a pattern; group 1 is the value), `threshold_pct`, `interval_min` (15) | plain HTTP: with a threshold, when the first number in the value moved that many % from the last time it fired ("tell me if gold moves more than 1%"); else on any change of the text. |
| `email` | `from`, `subject`, `label` (mailbox / Gmail label), `interval_min` (10), `opt_in: true` | new matching mail, over IMAP (headers only, read-only `EXAMINE`). **Opt-in**: refused without `opt_in: true` and IMAP settings. |
| `manual` | – | `automation_run_now`, the launchpad's Run now, the clicker button, a phrase. |

IMAP settings are the agent's secrets (launchpad → agent → Secrets): `UPA_IMAP_HOST`, `UPA_IMAP_USER`,
`UPA_IMAP_PASSWORD` (for Gmail an app password), optional `UPA_IMAP_PORT` (993) and `UPA_IMAP_TLS=0` for a plain local
server. `UPA_*` names never reach a Claude session (`safeenv.ts`), and errors never contain the password.

### Calendar (extension point)

There is no calendar source yet: `trigger: {type: "calendar"}` is refused with a pointer here. To add one, give
`server/autotriggers.ts` a `pollCalendar(trigger, state)` that returns events (e.g. `{event: "starts", title, at}` for
meetings starting within `minutes_before`), add `'calendar'` to `POLLED` and to `poll()`, and accept its fields in
`normTrigger` (`server/automations.ts`). State between looks goes in `state` (the automation's `triggerState`); the first
look only takes stock.

## A run

1. The engine makes `workspaces/automations/<name>-<id>/` (the same folder every run): `output/` is emptied, `state/`
   keeps what the next run needs.
2. It starts a worker with the brief: the task, what triggered it (the payload), the playbook, where to put the output,
   and the rules (approval before anything outward-facing, the time and cost budget).
3. The worker writes `output/index.html` (or `index.md`) and calls `finish`. The engine publishes it as a new version of
   the automation's canvas item (without taking the focus), and puts `[automation <name> · done]` with the summary's
   first three lines, the canvas version, the cost and the run id in the master's inbox. The master gets no
   "worker finished" note for it.
4. A failure (finish failed/blocked, a stalled worker, the max runtime) starts attempt 2 with a fresh worker; a second
   failure is reported as `[automation <name> · failed]`.
5. **Approvals**: the worker calls `automation_approval({title, details})` before sending, posting, buying or
   submitting. The approval shows in the panel like any other; the run is `awaiting-approval`, the inbox says
   `[automation <name> · waiting for approval]`, and the decision goes to the worker as its next message.

A schedule or event that fires while a run is going is noted as skipped, not stacked. History keeps the last 50 runs of
each automation (400 in all) in `state/automations.json`, which the launchpad reads for its view (so a stopped agent's
automations and history still show; changes need it running).

## Where it lives

| File | What |
|---|---|
| `server/cron.ts` | cron on a time zone's wall clock; plain words → cron |
| `server/automations.ts` | the engine: storage, runs, the tick (schedules, missed runs, max runtime/cost, polls), webhooks, buttons, phrases, the inbound route for the launchpad, CLAUDE.md section |
| `server/autotriggers.ts` | the polled triggers: files, board, page, email (IMAP); the calendar note |
| `server/automationverbs.ts` | the `automation_*` verbs |
| `server/workers.ts` | `workerHooks.end` (a run's worker reports to its run) and `awaitAnswer` |
| `launchpad/server/automations.ts` | `/hooks/automations/…` (public, rate-limited) and the UI's `/api/automations`, `/api/agents/<id>/automations/…` |
| `launchpad/web/automations.js`, `.css` | the Automations view |
| `web/clicker-map.js`, `web/clicker.js` | the Run automation A/B/C actions |

Not done yet: watching a page through the agent's logged-in browser (only plain HTTP; a page behind a login can be a
scheduled job whose brief uses the browser), reading Gmail through the browser (IMAP only), a calendar source.
