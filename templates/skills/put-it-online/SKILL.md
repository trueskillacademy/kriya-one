---
name: put-it-online
description: "Puts an app or site online on Firebase or Google Cloud, with approval before it goes live. Use to publish, deploy, host or share an app by a public link, add Google sign-in to it, or roll back."
metadata:
  kriya-source: bundled
  kriya-updated: "2026-12-30T00:00:00.000Z"
---
# Put an app online (per-app publishing)

Each app the user builds in Kriya One is independent: some stay private as a **Kriya tool** inside Kriya One (no Publish
panel), while publishable web apps keep their own choices and publish state in `app.json` inside the app folder and expose
their own **Publish / Status** panel on the app itself. Never deploy straight to a live URL without a preview first and an
explicit user approval card.

## 1. Description-first analysis & the single wizard (`app_wizard` on the canvas)

If the app does not already have a stack choice (`publish_status({ app_id })` or `app.json`), call **`app_wizard({ title, description })`**
with the user's description in their own words (the exact same unified flow used by `canvas-app`). Kriya analyses the description
first using three clear data-layer rules and only asks the remaining questions it could not infer:

1. **No data or per-device data → browser storage (`localStorage` / `IndexedDB`):** static pages, decks, calculators, or a personal
   tracker kept on one device (e.g. a daily calorie counter). Hosted free on **Firebase Hosting (T1)** if used on a phone or when
   Kriya One is off, or kept as a personal **Kriya tool** inside Kriya One when computer-only.
2. **Multi-user / shared data → Cloud Firestore + Firebase Auth (Google sign-in) on Hosting (T2):** shared lists, flatmate/group
   trackers, even lists or "tables" (collections) with simple queries, per-user ownership, and roles via `firestore.rules`.
   **Always tell the user explicitly:** this is **serverless with NO server instance cost** and runs on **free Spark quotas for small use**.
3. **Relational / structured SQL → Postgres:** joins across many connected entities (e.g. inventory with suppliers, orders, invoices,
   and monthly reports), transactions, reporting/aggregations, strict schemas, existing SQL data, or heavy server logic.
   - **Personal:** **Kriya tool with its own Postgres (T3)** ($0 cloud bill; bundled Postgres coming soon — start today as a local Kriya tool with SQLite).
   - **Private team:** **Kriya Host with local Postgres over LAN/Tailscale (T4 · coming soon)** ($0 cloud bill).
   - **Public online:** **Cloud Run + Cloud SQL (Postgres) (T5 · coming soon)** — always disclose honestly that **an always-on instance costs money every month** on Google Cloud Blaze.

The canvas proposal card shows the **chosen variant, why, what it costs (free tier vs. paid), and ready alternatives** so the user
can accept or switch before building.

## 2. Explain costs honestly (Spark free tier vs. Blaze paid)

Always tell the user the real limits **before** they connect a project or switch plans:

- **Spark plan (free — no credit card required, serverless, NO server instance cost):** covers **T1** and **T2** for most personal and small-group apps:
  - **Firebase Hosting:** 10 GB storage, 360 MB/day (~10 GiB/month) data transfer.
  - **Cloud Firestore:** 1 GiB stored data, 50,000 reads/day, 20,000 writes/day, 20,000 deletes/day, 10 GiB/month egress.
  - **Firebase Authentication (Google / email / social sign-in):** up to 50,000 monthly active users (MAUs) free.
  - If a Spark quota is hit, the service pauses until the next day/month — you are never surprise-billed.
- **Blaze plan (pay-as-you-go — requires a Google Cloud billing account):**
  - Needed for **Cloud Functions, Cloud Run, Cloud SQL (an always-on Postgres instance costs money every month), phone/SMS sign-in**, or traffic above the free quotas.
  - **Always warn the user before switching to Blaze** and guide them to set a **Google Cloud Billing budget and email alert** (e.g. $5 or $10/month) first.

## 3. Sign in once & provision end-to-end (no manual Console detour)

Never use a shared or Kriya-owned cloud project. The user owns their project and data:

1. Sign in once under **Settings → Accounts → Firebase / Google Cloud** (credentials stay encrypted on the Kriya One server in `.one/publish*`, never readable by you or any worker):
   - **Sign in with Google (link + code):** fastest (`firebase login --no-localhost`: open the link on any device, check the 5-character session ID, paste the code back). **Required** to create brand-new Firebase/GCP projects via API.
   - **Least-privilege service account (strict single-project isolation):** works with an existing project (cannot create top-level projects). Grant ONLY:
     - **T1:** `roles/firebasehosting.admin`, `roles/serviceusage.apiKeysViewer`, `roles/firebase.viewer`
     - **T2:** add `roles/firebaserules.admin` (and `roles/datastore.indexAdmin` only if composite indexes are used)
     - **Never** grant `roles/owner`, `roles/editor`, or `roles/datastore.owner`.
2. **End-to-end project & resource provisioning (`publish_create_project` / `publish_provision`):**
   - In the New App Wizard (`app_wizard`), the user can pick an **existing Firebase project & Hosting site** (or create a new Hosting site) OR choose **Create a new Firebase project** right inside the wizard (with Project ID, Display Name, Hosting site, Web App config, Firestore region defaulting to `asia-south1`, and Auth).
   - Accepting the wizard immediately creates `$UPA_HOME/workspaces/<app_id>/` and writes `app.json`.
   - Call **`publish_create_project`** (for a brand-new project) or **`publish_provision`** (to ensure Hosting site, Web App + SDK config, Firestore database, and Auth inside an existing project). Both run behind **ONE owner approval card** listing every cloud resource and `Free Spark tier ($0/mo)`, work for both master and trusted container workers, resume idempotently if an intermediate step fails (e.g. first-time Firebase ToS acceptance), and update `app.json` automatically with the public **`webConfig`**.
   - If Google Sign-In is enabled on a new project, share the 1-click Console `manualSteps` note returned by `publish_create_project` without blocking the rest of the build/deploy flow.
3. Each app's Firebase **project ID**, **Hosting site ID**, and public **`firebaseConfig`** live in `<folder>/app.json` (also editable in that app's own **Publish / Status** panel).

## 4. Prepare the app folder (and T2 Google sign-in + Firestore rules)

- Keep each publishable app in its own workspace folder (`$UPA_HOME/workspaces/<app_id>/` or `$UPA_HOME/master/drafts/<app_id>/`) with `index.html` at the root. Kriya keeps that app's choices and publish history in `<folder>/app.json` (automatically excluded from Hosting uploads).
- **Never** leave `.env`, `.pem`, `.key`, or service account JSON files inside the folder being published (Kriya blocks folders containing secret files).
- For **T2 (Web app + Firestore + Google sign-in)**:
  - Use Firebase Web SDK with **Google sign-in** (`GoogleAuthProvider` + `signInWithPopup`).
  - Include a `firestore.rules` file using `rules_version = '2';` with default-deny and explicit per-user or group ownership checks (`request.auth != null`).
  - **Never** ship open rules (`allow read, write: if true;`, `allow write: if true;`, or test-mode `request.time < timestamp.date(...)`). `publish_plan` and `publish_deploy` block unsafe rules before anything goes live.

- **AI agents use the app too** (`agents` in `app.json`): you write only `agents/verbs.mjs` (`agents/README.md`). Once per project: `publish_provision({ app_id, project_id, enable_agents: true })`; it needs Blaze and says so first. Then plan, preview, deploy as always; agents get `https://<site>.web.app/mcp`.

## 5. The safe per-app end-to-end loop (provision → build → plan → preview → approval → live)

Always pass **`app_id`** and run the verbs in order:

1. **`publish_create_project` / `publish_provision`** *(when creating a new Firebase project, site, Web App config, Firestore DB, or Auth)* — opens ONE approval card listing every resource to create; after approval, provisions everything idempotently and returns `{ projectId, siteId, publicUrl, webConfig, firestoreDatabase, auth, manualSteps }`. Use the returned public `webConfig` directly when building the app.
2. **`publish_plan({ app_id, item_id? })`** — reads the app's `app.json`, scans the folder (excluding `app.json`, blocking secrets), validates `firestore.rules` (T2), computes the exact bundle fingerprint, and returns the file list and cost note.
3. **`publish_preview({ app_id, plan_id })`** — deploys to a **temporary Firebase Hosting preview channel** (default 7-day expiry) or runs a local Hosting emulator check (`dry_run: true`). If the preview fails, the error + fix hint is recorded on `lastPreviewError` in `publish_status` and the Publish panel. Share the preview URL with the user so they can verify it first.
4. **`publish_deploy({ app_id, plan_id })`** — opens an **APPROVAL card** in chat naming the **app (`title` + `app_id`), project, site, tier, preview URL, exact files (count + size + names), and Firestore rules check**. End your turn and wait for the user to click **Approve**; once approved, call `publish_deploy` again with `app_id`, `plan_id`, and `approval_id` to confirm and **hand the user their final live `https://<site>.web.app` URL**.
5. **`publish_status({ app_id })` / `publish_rollback({ app_id })`** — inspect this app's live URL, last preview error (if any), last deploy, and Hosting release history. Remind the user that they can open **Publish / Status** directly on the app's canvas bar (or `⋯` menu) anytime for status and one-click rollback.
