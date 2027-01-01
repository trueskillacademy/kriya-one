# Building and putting apps online (per-app publishing)

In Kriya One, every app a user builds makes its own choices: some run privately as a **Kriya tool** inside Kriya One
(with no Publish panel), some are quick **one-off canvas pages**, and some are published to the user's own
**Firebase / Google Cloud** project.

## 1. Description-first flow & New App Wizard (`app_wizard`)

When the user describes an app in chat, the assistant starts with the unified flow in the built-in `canvas-app` and
`put-it-online` skills and calls `app_wizard({ title, description })`:

1. **Analyse the description first** (`server/publishrules.ts` `analyzeAppDescription`) using three clear data-layer rules:
   - **(1) No data or per-device data → browser storage (`localStorage` / `IndexedDB`):** e.g. a slide deck, calculator,
     or a personal daily calorie counter kept on one device. Hosted free on **Firebase Hosting (T1)** if used on a phone
     or when Kriya One is off (serverless, no server instance cost), or kept as a personal **Kriya tool** inside Kriya One.
   - **(2) Multi-user / shared data → Cloud Firestore + Firebase Auth (Google sign-in) on Hosting (T2):** shared lists
     (e.g. a shared expense list for flatmates), collections or "tables", simple queries, per-user/group ownership and
     roles via `firestore.rules`. **Serverless — NO server instance cost — free Spark quotas for small use.**
   - **(3) Relational / structured SQL → Postgres:** joins across many entities (e.g. inventory with suppliers, orders,
     invoices, and monthly reports), transactions, aggregations/reporting, strict schemas, existing SQL data, or heavy
     server logic.
     - Personal: **Kriya tool with its own Postgres (T3)** (`$0` cloud bill; bundled Postgres coming soon — today build as
       a local Kriya tool with SQLite).
     - Private team: **Kriya Host with local Postgres over LAN / Tailscale (T4 · coming soon)** (`$0` cloud bill).
     - Public online: **Cloud Run + Cloud SQL (Postgres) (T5 · coming soon)** — honestly discloses that an **always-on
       database instance costs money every month** on Google Cloud Blaze.
2. **Ask only what could not be inferred** on the canvas (`server/publishwizard.ts`): the wizard shows what it understood
   from the description (with an **Edit all answers** toggle) and asks only the remaining questions (audience, data,
   sign-in, works when Kriya One is off, phone vs. computer).
3. **Proposal card** shows:
   - the **chosen variant** (stack & where it runs),
   - **why** it fits,
   - **what it costs** (free tier vs. paid), and
   - **alternatives** (such as *"Keep it as a Kriya tool (personal, inside Kriya One)"* or ready-today options).

## 2. Settings → Accounts → Firebase / Google Cloud

Settings keeps **only** provider sign-ins (`web/one/cards/firebase.js`, under **Settings → Accounts** next to GitHub):

- **Sign in with Google (link + code):** two-step stateless PKCE flow (`firebase login --no-localhost`) inside an
  isolated server-only `$UPA_HOME/.one/publish/firebase-home/` (`0700`). The tokens leave the CLI's file at once (sealed,
  below); the refresh token renews the access token when it runs out. In the container the Kriya One image ships
  `firebase-tools` root-owned at `/usr/local/bin/firebase` (pinned by tarball sha512, not writable by `agent`), and the
  server (`upa`, which reads every secret) runs **only a root-owned firebase binary** whose path and realpath are
  root-owned all the way up, with `SYSTEM_PATH` only — never one on the agent's PATH (`~/.local/bin`,
  `~/.npm-global/bin`). On machines/images without a system-installed CLI, the card clearly explains that link-and-code
  sign-in is unavailable and offers the service account option below.
- **Least-privilege service account JSON key:** validated and sealed at rest with AES-256-GCM **with the vault's key**
  (`server/onevault.ts` seal/open, kept apart from the data folder by `install.sh --vault-key-dir`), in
  `.one/publish-secrets.json` (`0600`); mints short-lived OAuth2 Bearer tokens via RS256 JWT in-process
  (`server/publishfirebase.ts`), always at Google's token endpoint (never the key file's `token_uri`).
  - Minimal IAM roles: `roles/firebasehosting.admin`, `roles/serviceusage.apiKeysViewer`, `roles/firebase.viewer` (plus
    `roles/firebaserules.admin` for T2). Never `roles/owner`, `roles/editor`, or `roles/datastore.owner`.
- **Sign out** deletes the sealed credentials and isolated configstore; already-published apps stay online. Tokens are
  never returned by any HTTP route, view, or verb, and are unreadable by the assistant or its workers.

The **Google Cloud CLI** card under it is a separate tool with a separate sign-in: [GOOGLE-CLOUD.md](GOOGLE-CLOUD.md).

## 3. Per-app records & Publish / Status panel

- **Workspace web apps** keep their wizard choices, stack, tier, Firebase project/site, live/preview URLs, last deploy,
  rules check status, and release history in **`app.json`** inside the app folder (`app.json` is automatically excluded
  from Hosting uploads).
- **Kriya tools** store their choice under `"publish"` in `manifest.json` (`publishable: false` for personal Kriya tools).
- Each **publishable app** gets a **Publish / Status** button right on its canvas item bar (and in its `⋯` menu) opening
  a docked per-app panel (`web/app/publish.js`) to configure that app's project/site, view status/URLs, refresh release
  history, and roll back in one click. Personal Kriya tools show **no** Publish button or panel.

## 4. Safe deploy loop (`app_id`)

All verbs take `app_id` (`server/publishverbs.ts`):

1. `publish_plan({ app_id })` — scans the app folder (refusing protected folders, symlinks outside the folder, and secret
   files like `.env` / `*.pem` / `*.key` / service-account JSON; excluding `app.json`), checks `index.html`, and runs the
   static `firestore.rules` analyzer (`checkFirestoreRules`) for T2 to block open read/write and test-mode expiry traps.
2. `publish_preview({ app_id, plan_id })` — deploys to a temporary Firebase Hosting preview channel (default 7-day expiry)
   or runs a local Firebase Hosting emulator dry-run (`dry_run: true`). The emulator gets a copy of exactly the scanned
   bytes (no `app.json`, rules or links) and runs as the session user (`agent`), never as the server; a port something
   else listens on is refused.
3. `publish_deploy({ app_id, plan_id })` — opens an **Approval needed** card in chat naming the **app (`title` + `app_id`),
   project, site, tier, preview URL, exact files, rules check, and Spark cost note**. Nothing deploys until the user
   clicks **Approve**; file tampering after approval aborts the deploy. The scan reads every file once, without
   following links, and the deploy uploads **those bytes** (the ones the approval's fingerprint names), never the files
   again. Supports `target: "emulator"` for local Hosting
   emulator verification.
4. `publish_status({ app_id })` and `publish_rollback({ app_id })` — inspect status and roll back to an earlier finalized
   Hosting version (via approval card from chat, or one click in the app's Publish / Status panel). The version must be
   one of the app's own site; an approved rollback runs only if the app still points at the project and site the card
   named. Emulator deploys keep their five newest versions (server-only, `.one/publish/emulator/`) so a rollback there
   serves the kept version again.
