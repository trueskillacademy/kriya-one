# The browser secrets vault: security note

Staff keep confidential details in the launchpad once (Settings → Vault: an Income Tax login with PAN and password),
and an agent's web browser types them into a page for them. The design goal: **the value never enters a Claude
session** (its context, transcript, tool results, logs or anything the session's user can read in the normal course
of work), and a session cannot make the system hand it one.

## Where things are

| What | Where | Who can read it |
|---|---|---|
| Entries (names, sites, field labels) and the values, AES-256-GCM encrypted per field (the entry id and field label are bound in as AAD) | `KRIYA_DATA/agents/_launchpad/vault.json` (0600) | the launchpad process |
| The key (32 random bytes, made on first use) | `_launchpad/vault.key` (0600), or `LP_VAULT_KEY_FILE` | the launchpad process |
| The audit log: every release, refusal and outcome (who, agent, Claude session, entry, field, site, time; never a value) | `_launchpad/vault-audit.jsonl` (0600) | the launchpad; Settings → Vault → Recent uses |

`_launchpad/` is never mounted into an agent container (only the agent's own folder, `/run/upa` and `/shared` are).
A Claude session in an agent therefore can't read the store or the key.

## The path of a value

1. The session calls the web-browser tool's `browser_fill_secret({entry, field, target})`. It only knows entry names
   and field labels (`browser_list_secrets`).
2. The tool focuses the target field and calls the agent server's `vault_fill` verb (tools only; not in any MCP
   listing) with the browser tab's id. The tool never asks for, receives or holds the value.
3. The agent server (user `upa`, which holds the agent's launchpad token in `/run/upa`, unreadable by the session
   user `agent`) reads the tab's URL from the browser itself (CDP), and asks the launchpad to check the entry, field
   and site (`check_only`: nothing is released; a refusal is logged).
4. The first use of an entry in a Claude session (the master, or one worker) asks the user: an approval card
   "Use Income Tax password". Later uses in that session don't ask again; a new session, or a restart of the agent
   server, asks again.
5. The agent server asks the launchpad for the value (`POST /agent-api/vault/reveal`, its own bearer token). The
   launchpad checks the site again (the page may have moved on during the approval) and logs the release.
6. The agent server types it into the focused field (`Input.insertText`), marks the field (`data-kriya-vault`) and,
   for a non-password field, masks it on screen (`-webkit-text-security: disc`: the live view, screenshots and the
   vision model see dots). It then drops the value, logs the outcome, and answers `filled <field> of <entry>`.

### Checking instead of typing

`browser_check_secret({entry, field, target | text})` compares a vault field with what the page shows, e.g. a portal's
secure access message before the password is typed. The tool only locates the target and passes its position (or the
text the session gives); the agent server reads the text at that position over CDP itself, asks the launchpad for the
value (`purpose: "check"`, logged as "released for a check") after the same site check and first-use approval
("Check <entry> <field>"; an approval of the entry covers typing and checking), compares the two after Unicode
normalisation, lower-casing and removing all whitespace, drops both, logs `checked: matches` / `checked: doesn't match`
and answers just that. A yes/no answer could be used to guess a value one try at a time, so a session may check a
field of an entry only 8 times (then 429, logged as "refused: too many checks"); use it for values the page shows
the user (messages, names), not passwords.

## Guarantees

- **No value in a result.** `vault_fill` / `vault_check` and the tool answer one fixed line; errors never include a
  value, and a check never includes the page's text either. The tool's
  element descriptions (`browser_find`, `browser_act`, the DOM grounding) never quote a password field or a field the
  vault filled.
- **No value at rest outside the launchpad.** Not in the agent's state, chat, transcript, logs, or the tool's state;
  the launchpad's audit log has no values. (Test: `test/vault-browser.test.ts` greps every file under the agent home
  and the server log.)
- **Site binding.** A value is only released for a page whose host is one of the entry's sites or a subdomain of it
  (`portal.example.test` matches `example.test`; `example.test.evil.org` doesn't), checked by the launchpad against
  the host the browser reports.
- **Scopes.** A personal entry is used only by its owner's agents and seen only by its owner (not by admins); a
  company entry is managed by owners/admins and usable by every agent. Values are write-only in the UI: never sent
  back, replaced by typing a new one.
- **Platform secrets stay out of sessions** as before (`server/safeenv.ts`, `/run/upa`, the `upa`/`agent` uid split):
  the launchpad token that can release a value is one of them.
- **One-time codes are never stored as values.** An agent gets one by itself only where the user allowed it (Settings
  → One-time codes, off by default; docs/OTP.md): from email or forwarded SMS through the agent server, typed like a
  vault value, or from an **Authenticator** field: the launchpad keeps the 2-step secret and releases only its current
  code (never the secret, never for a check). Otherwise the agent hands the browser to the user
  (docs/BROWSER-HANDOFF.md).

## Kriya One: the key apart (0.4.12)

In Kriya One the vault is `data/.one/vault.json` and its key `data/.one/vault.key` (uid 990, 0600): the assistant's
sessions and every command they run can't read either (the command jail hides `.one` too, docs/kriya-one/COMMAND-JAIL.md),
but a copy or backup of the data folder carries both. `install.sh --vault-key-dir DIR` (or `KRIYA_ONE_VAULT_KEY_FILE`
pointing into a mounted folder or a Docker secret) keeps the key elsewhere: on the next start the server copies an
existing key there (never over a key that is already there), reads it back and only then removes `.one/vault.key`;
a matching key already there (a Docker secret you made from it) removes the old copy too; a different one is used and
the old one left as it is, with a line in the log. Upgrades from 0.4.11 without the option change nothing.

## What it does not protect against (residual risk)

**Since 0.4.12 the browser is not the session's.** Chromium runs as its own user, `kriya-browser`, with
`--remote-debugging-pipe`: it has no debugging port at all. Its profile (cookies, logins, storage) belongs to
`kriya-browser`, mode 0700. One small broker (`tools/web-browser/lib/browserd.mjs`, also `kriya-browser`) holds the
pipe and serves the tool and the agent server on a socket in `/var/lib/kriya-browser`, which the session user can't
write to. That closes the two holes 0.4.11 had:

- **Reading a filled field back.** A command the session runs can't attach to a port, because there isn't one. It
  can't read the profile's files either. The 0.4.12 command jail hides the broker's socket from every command a
  session runs (SEC1). Through the tool's verbs, a session never sees a vault-filled or password field's value.
- **A fake browser endpoint.** The agent server finds the browser at the broker's socket. Its folder is
  `kriya-browser`'s, so the session user can't put a fake browser there to report a matching site.

The broker also refuses, to every client: dumping cookies (`Network.getAllCookies`, `Network.getCookies`,
`Storage.getCookies` of the profile), opening `file:`, `chrome:`, `devtools:` or `view-source:` pages, downloading
into a folder other than its own transfer folder, and uploading the browser's own files. It copies each upload into
a folder only it can read before Chromium sees it, so a link swapped in later can't point at the profile.
`tools/web-browser/test/isolation.container.sh` proves each of these in a real container.

What remains:
- **Code running as `agent` outside the jail** (the engines themselves, the tool's MCP servers) can reach the
  broker's socket. Anything that reaches it can drive the browser and run scripts in its pages, as the tool does.
  So it can still read a field it filled, just not dump the profile. The jail keeps the commands a session runs
  away from the socket. Approving "Use <entry>" still means handing the assistant that login for the rest of the
  conversation: approve only when you asked for the task.
- **A data folder that doesn't keep file owners** (Docker Desktop's file sharing on a Mac or Windows). There
  `kriya-browser` can't own the profile, so Chromium runs as `agent`, still over the pipe with no port, and the
  jail is the only guard (`docker/browser-user` says so in the container log).

Also: a backup of the data folder (`backup.sh`) contains both `vault.json` and `vault.key`. Keep backups as private as
the machine (INSTALL.md § Backup), or set `LP_VAULT_KEY_FILE` to a key kept outside the data folder (and back it up
separately: without it the vault can't be read).

## HTTP logins, expired sessions and protected PDFs

- **HTTP login** (a 401 with `WWW-Authenticate: Basic`/`Digest`; headless Chromium has no login dialog): the tool sees
  the 401 on its tab and calls the tools-only verb `vault_http_auth` with the tab id, the URL and the entry whose sites
  cover the host. The agent server (server/vaultweb.ts) checks the URL is the tab's own page, asks the launchpad to
  check the site, asks the user on the entry's first use in the session, then opens **its own** CDP connection to the
  tab, enables `Fetch` with `handleAuthRequests`, reloads the page and answers the challenge once, only for that host
  and never a proxy (`Fetch.continueWithAuth`), and disables `Fetch` again. The values pass from the launchpad to
  Chromium inside the server only; the answer is one line ("logged in to … with …" or "… refused the username and
  password"). Chromium keeps the login for the site's other pages. Audit: "released for an HTTP login" and the outcome.
- **An expired session** (sent to the site's login page, or a 401, while the task was elsewhere on the same site): the
  tool focuses the login form's fields and calls `vault_fill` for the username and the password, exactly as
  `browser_fill_secret` does (same site check, approval and audit), submits, and goes back to the page. Without an
  entry it says so and nothing is typed.
- **A protected PDF**: `browser_unlock_pdf` calls `vault_unlock_pdf` with the file's path (under the shared folder or
  the agent home). The site check uses the site the file was downloaded from (the tool's download log), else the page
  the session is on. The server runs `qpdf --password-file=- --decrypt` with the value on qpdf's **stdin** (never a
  command line), returns the unlocked copy as base64, and the tool saves `<name> (unlocked).pdf`. A session may try an
  entry/field only a few times. The answer never contains the password; "not this PDF's password" is the one bit it
  reveals, like `vault_check`. (Tests: `test/vaultweb-browser.test.ts`.)
