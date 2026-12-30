// PUB1 "Put it online" (per-app): pure domain logic for description-first app analysis, the 3-rule data-layer
// decision (browser storage / Firestore serverless / Postgres), 5-question New App Wizard stack mapping,
// tiers (T1–T5), honest Spark vs. Blaze cost limits, least-privilege Google Cloud / Firebase IAM roles,
// project/site setup guidance, and static Firestore Security Rules checking (no open read/write before T2).
// No disk I/O, no network calls, no secrets: safe to import anywhere and test directly.

export type TierId = 'T1' | 'T2' | 'T3' | 'T4' | 'T5';
export type Audience = 'public' | 'personal' | 'team';
export type DataNeed = 'no' | 'yes-simple' | 'yes-roles';

export type AppAudience = 'only-me' | 'my-team' | 'anyone';
export type AppDataMode = 'none' | 'browser' | 'shared' | 'relational';
export type AppSignIn = 'no' | 'google' | 'roles';
export type AppDevice = 'phone' | 'computer';
export type DataLayer = 'browser' | 'firestore' | 'postgres';

export type StackId =
  | 'kriya-tool'
  | 'kriya-tool-postgres'
  | 'canvas-page'
  | 'browser-only-hosting'
  | 'static-hosting'
  | 'web-firestore-auth'
  | 'kriya-host-team'
  | 'cloud-run-sql';

export interface AppWizardAnswers {
  audience: AppAudience;
  data: AppDataMode;
  signIn: AppSignIn;
  offlineKriya: boolean;
  device: AppDevice;
}

export interface StackCost {
  plan: 'Spark (free)' | 'Local (no cloud bill)' | 'Blaze (pay-as-you-go)';
  freeTier: string;
  paid: string;
}

export interface StackSpec {
  id: StackId;
  name: string;
  short: string;
  altLabel: string;
  dataLayer: DataLayer;
  whereItRuns: string;
  storage: string;
  tier: TierId | null;
  provider: 'firebase-gcp' | 'kriya-one' | 'kriya-host';
  publishable: boolean;
  status: 'ready' | 'coming';
  summary: string;
  costPlan: 'Spark (free)' | 'Local (no cloud bill)' | 'Blaze (pay-as-you-go)';
  costNote: string;
  cost: StackCost;
  iamRoles: string[];
  upgradeNote: string;
}

export interface TierSpec {
  id: TierId;
  name: string;
  short: string;
  status: 'ready' | 'coming';
  provider: 'firebase-gcp' | 'kriya-one' | 'kriya-host';
  providerLabel: string;
  audience: Audience;
  data: string;
  summary: string;
  stack: string;
  costPlan: 'Spark (free)' | 'Local (no cloud bill)' | 'Blaze (pay-as-you-go)';
  costNote: string;
  iamRoles: string[];
  upgradeNote: string;
}

export const SPARK_QUOTAS = {
  plan: 'Spark (free — no credit card required)',
  hosting: {
    storage: '10 GB storage',
    transfer: '360 MB/day (~10 GiB/month) data transfer',
    previewChannels: 'Up to 7 active preview channels per site (expire automatically in 7–30 days)',
    overage: 'Pauses until the next cycle on Spark; on Blaze ~$0.026/GB storage and ~$0.15/GB transfer.',
  },
  firestore: {
    storage: '1 GiB stored data',
    reads: '50,000 document reads/day',
    writes: '20,000 document writes/day',
    deletes: '20,000 document deletes/day',
    egress: '10 GiB/month outbound transfer',
    overage: 'Blocks further requests until daily reset on Spark; never surprise-billed.',
  },
  auth: {
    mau: '50,000 monthly active users (MAUs) free for Google, email/password, and social sign-in',
    sms: 'Phone/SMS OTP sign-in is NOT free and requires the Blaze plan.',
  },
} as const;

export const BLAZE_NOTE =
  'Blaze (pay-as-you-go) requires a Google Cloud billing account. It is NOT needed for T1 static/browser-only apps or T2 Firestore + Google sign-in apps within Spark free quotas (both are serverless with NO server instance cost). ' +
  'Blaze IS required before using Cloud Functions, Cloud Run, Cloud SQL (an always-on Postgres instance costs money every month), or SMS authentication. ' +
  'Kriya always warns you before switching to Blaze — set a Google Cloud Billing budget and alert (for example $5–$10/month) first.';

export const TIERS: TierSpec[] = [
  {
    id: 'T1',
    name: 'Public static / browser-only',
    short: 'T1 · Firebase Hosting',
    status: 'ready',
    provider: 'firebase-gcp',
    providerLabel: 'Firebase Hosting (GCP)',
    audience: 'public',
    data: 'No server database (static pages, slides, calculators, or per-device data saved in browser localStorage/IndexedDB)',
    summary: 'Serverless static CDN with free HTTPS, preview links before going live, and one-click rollback. Works on phone and computer even when Kriya One is off.',
    stack: 'Firebase Hosting (HTML/JS/CSS; optional browser localStorage/IndexedDB)',
    costPlan: 'Spark (free)',
    costNote: 'Free on Firebase Spark plan ($0, no credit card, no server instance cost — 10 GB storage, 360 MB/day transfer).',
    iamRoles: ['roles/firebasehosting.admin', 'roles/serviceusage.apiKeysViewer', 'roles/firebase.viewer'],
    upgradeNote: 'Move up to T2 later if you want multi-user or cross-device sync with Firestore and Google sign-in.',
  },
  {
    id: 'T2',
    name: 'Public + data (Firestore + Google sign-in)',
    short: 'T2 · Hosting + Firestore + Google sign-in',
    status: 'ready',
    provider: 'firebase-gcp',
    providerLabel: 'Firebase Hosting + Firestore + Google sign-in',
    audience: 'public',
    data: 'Multi-user / shared lists, collections or "tables", simple queries, per-user ownership and roles via security rules',
    summary: 'Serverless web app with Cloud Firestore and Google sign-in — NO server instance cost, free Spark quotas for small use. Kriya checks firestore.rules before every deploy.',
    stack: 'Firebase Hosting + Cloud Firestore + Firebase Auth (Google sign-in)',
    costPlan: 'Spark (free)',
    costNote: 'Serverless — NO server instance cost. Free on Firebase Spark plan (Hosting 10 GB / 360 MB/day, Firestore 1 GiB / 50k reads & 20k writes/day, Auth 50k monthly users).',
    iamRoles: ['roles/firebasehosting.admin', 'roles/firebaserules.admin', 'roles/serviceusage.apiKeysViewer', 'roles/firebase.viewer'],
    upgradeNote: 'Move up to T5 (Cloud Run + Cloud SQL Postgres) later if you need complex SQL joins, transactions, or heavy reporting.',
  },
  {
    id: 'T3',
    name: 'Personal, on Kriya One (with Postgres)',
    short: 'T3 · Personal on Kriya One',
    status: 'coming',
    provider: 'kriya-one',
    providerLabel: 'Kriya One (bundled Postgres)',
    audience: 'personal',
    data: 'Private personal data (including relational SQL tables/reports), never exposed to the public internet',
    summary: 'Personal Kriya tool with its own isolated Postgres database and role (one DB + one role per tool). Local Kriya tools with file/SQLite state work today; bundled Postgres is coming in a future update.',
    stack: 'Kriya One user tool + bundled per-tool Postgres',
    costPlan: 'Local (no cloud bill)',
    costNote: 'Runs on your own machine inside Kriya One — $0 cloud bill (no always-on cloud DB fee).',
    iamRoles: [],
    upgradeNote: 'Today: build it as a personal Kriya tool inside Kriya One (local SQLite/files). Later: migrate smoothly from T3 → T4 → T5.',
  },
  {
    id: 'T4',
    name: 'Private team, own server',
    short: 'T4 · Private team (LAN / Tailscale)',
    status: 'coming',
    provider: 'kriya-host',
    providerLabel: 'Your own machine via Kriya Host',
    audience: 'team',
    data: 'Shared team app (Python/Node + local Postgres) on LAN or Tailscale',
    summary: 'Runs as a managed service on a machine joined with Kriya Host, reachable only on your office LAN or Tailscale tailnet ACLs. Coming in a future update.',
    stack: 'Kriya Host managed service + local Postgres + LAN / Tailscale',
    costPlan: 'Local (no cloud bill)',
    costNote: 'Runs on hardware you already own — $0 cloud bill.',
    iamRoles: [],
    upgradeNote: 'Can move up to T5 in the cloud later if outside users need access.',
  },
  {
    id: 'T5',
    name: 'Public relational SQL app (Cloud Run + Cloud SQL)',
    short: 'T5 · Public SQL (Cloud Run + Cloud SQL)',
    status: 'coming',
    provider: 'firebase-gcp',
    providerLabel: 'Google Cloud Run + Cloud SQL (Postgres) + Identity Platform',
    audience: 'public',
    data: 'Relational SQL across many entities (joins, transactions, reporting/aggregations, strict schemas) or multi-role invites',
    summary: 'Full cloud server + managed Postgres database (Cloud Run + Cloud SQL) on Google Cloud. Requires Blaze billing — an always-on database instance costs money every month. Coming in a future update.',
    stack: 'Cloud Run + Cloud SQL (Postgres) + Firebase Auth / Identity Platform',
    costPlan: 'Blaze (pay-as-you-go)',
    costNote: 'Paid (Blaze) — an always-on Cloud SQL Postgres instance costs money every month (~$10–$25+/mo minimum plus Cloud Run). Kriya always shows estimates and requires a budget alert first.',
    iamRoles: ['roles/run.admin', 'roles/cloudsql.client', 'roles/firebaseauth.admin', 'roles/secretmanager.secretAccessor'],
    upgradeNote: 'Heaviest tier — for public apps that genuinely need relational SQL or heavy server logic.',
  },
];

export const STACKS: StackSpec[] = [
  {
    id: 'kriya-tool',
    name: 'Kriya tool (personal, inside Kriya One)',
    short: 'Kriya tool',
    altLabel: 'Keep it as a Kriya tool (personal, inside Kriya One)',
    dataLayer: 'browser',
    whereItRuns: 'Inside Kriya One (listed in Tools)',
    storage: 'Private local files or SQLite in the tool’s state/ folder (backed up automatically)',
    tier: 'T3',
    provider: 'kriya-one',
    publishable: false,
    status: 'ready',
    summary: 'Runs privately inside Kriya One with its own local backend and backed-up state/ folder (files or SQLite). Nothing is exposed to the internet and no cloud account is needed.',
    costPlan: 'Local (no cloud bill)',
    costNote: '$0 — runs on your own machine inside Kriya One.',
    cost: {
      plan: 'Local (no cloud bill)',
      freeTier: '$0 — runs locally on your own machine inside Kriya One (no cloud bill).',
      paid: 'None — stays private on your machine.',
    },
    iamRoles: [],
    upgradeNote: 'Stays private inside Kriya One (no Publish panel). You can always build a hosted version later.',
  },
  {
    id: 'kriya-tool-postgres',
    name: 'Kriya tool with its own Postgres (personal, inside Kriya One · T3)',
    short: 'Kriya tool + Postgres (T3 · coming)',
    altLabel: 'Kriya tool with its own Postgres (personal, T3 · coming soon)',
    dataLayer: 'postgres',
    whereItRuns: 'Inside Kriya One with bundled per-tool Postgres (T3 · coming soon; today: Kriya tool with local SQLite)',
    storage: 'Isolated Postgres database per tool (joins, transactions, strict schemas, aggregations)',
    tier: 'T3',
    provider: 'kriya-one',
    publishable: false,
    status: 'coming',
    summary: 'Personal relational SQL app running inside Kriya One with its own isolated Postgres database and role — full joins, transactions, and reporting with $0 cloud bill. Bundled Postgres is coming soon; today you can build it as a local Kriya tool with SQLite.',
    costPlan: 'Local (no cloud bill)',
    costNote: '$0 cloud bill — runs locally on your own machine (no always-on cloud instance cost).',
    cost: {
      plan: 'Local (no cloud bill)',
      freeTier: '$0 cloud bill — runs on your own machine inside Kriya One (no always-on cloud DB cost).',
      paid: 'None — avoids paying for an always-on Cloud SQL instance.',
    },
    iamRoles: [],
    upgradeNote: 'Bundled per-tool Postgres is coming soon. Choose "Kriya tool (personal, inside Kriya One)" with local SQLite to build right away today.',
  },
  {
    id: 'canvas-page',
    name: 'One-off canvas page',
    short: 'Canvas page',
    altLabel: 'Make it a one-off canvas page',
    dataLayer: 'browser',
    whereItRuns: 'On this canvas tab only',
    storage: 'No persistent database (quick report, chart, preview, or mock-up)',
    tier: null,
    provider: 'kriya-one',
    publishable: false,
    status: 'ready',
    summary: 'A quick one-time view on the canvas — ideal for a chart, report, preview, or mock-up you do not need as a long-lived tool or public website.',
    costPlan: 'Local (no cloud bill)',
    costNote: '$0 — stays on your canvas.',
    cost: {
      plan: 'Local (no cloud bill)',
      freeTier: '$0 — stays on this canvas tab.',
      paid: 'None.',
    },
    iamRoles: [],
    upgradeNote: 'Lightest option when you just want to look at something once.',
  },
  {
    id: 'browser-only-hosting',
    name: 'Browser-only web app on Firebase Hosting',
    short: 'Browser-only web app (T1)',
    altLabel: 'Browser-only web app on Firebase Hosting (localStorage / IndexedDB)',
    dataLayer: 'browser',
    whereItRuns: 'Firebase Hosting (your own web URL, phone & computer, works when Kriya One is off)',
    storage: 'Browser storage (localStorage / IndexedDB) — stays privately on this device',
    tier: 'T1',
    provider: 'firebase-gcp',
    publishable: true,
    status: 'ready',
    summary: 'Browser-only web app, data saved in your browser (localStorage/IndexedDB), hosted free on Firebase Hosting. Serverless with no server instance cost — works on your phone or computer even when Kriya One is off.',
    costPlan: 'Spark (free)',
    costNote: 'Free on Firebase Spark plan ($0, no credit card, no server instance cost — 10 GB storage, 360 MB/day transfer).',
    cost: {
      plan: 'Spark (free)',
      freeTier: 'Free on Firebase Spark plan ($0, no credit card, NO server instance cost): 10 GB storage, 360 MB/day (~10 GiB/month) transfer.',
      paid: 'Blaze pay-as-you-go only if transfer exceeds 360 MB/day (~$0.15/GB). Pauses on Spark instead of billing.',
    },
    iamRoles: ['roles/firebasehosting.admin', 'roles/serviceusage.apiKeysViewer', 'roles/firebase.viewer'],
    upgradeNote: 'Preview link before going live, approval card for every deploy, one-click rollback. Upgrade to Firestore + Google sign-in later if you want multi-device sync.',
  },
  {
    id: 'static-hosting',
    name: 'Static web app on Firebase Hosting',
    short: 'Static web app (T1)',
    altLabel: 'Static web app on Firebase Hosting (no saved data)',
    dataLayer: 'browser',
    whereItRuns: 'Firebase Hosting (public HTTPS link, works when Kriya One is off)',
    storage: 'No saved data (slide decks, calculators, landing pages, interactive guides)',
    tier: 'T1',
    provider: 'firebase-gcp',
    publishable: true,
    status: 'ready',
    summary: 'Fast serverless static web app on Firebase Hosting with free HTTPS, NO server instance cost, temporary preview links before going live, approval card, and one-click rollback.',
    costPlan: 'Spark (free)',
    costNote: 'Free on Firebase Spark plan ($0, no credit card, no server instance cost — 10 GB storage, 360 MB/day transfer).',
    cost: {
      plan: 'Spark (free)',
      freeTier: 'Free on Firebase Spark plan ($0, no credit card, NO server instance cost): 10 GB storage, 360 MB/day transfer.',
      paid: 'Blaze pay-as-you-go only above 360 MB/day transfer (~$0.15/GB).',
    },
    iamRoles: ['roles/firebasehosting.admin', 'roles/serviceusage.apiKeysViewer', 'roles/firebase.viewer'],
    upgradeNote: 'Move up to Firestore + Google sign-in later if you decide to save user data.',
  },
  {
    id: 'web-firestore-auth',
    name: 'Web app + Firestore + Google sign-in',
    short: 'Web app + Firestore (T2)',
    altLabel: 'Web app + Cloud Firestore + Google sign-in (T2 · serverless, free Spark tier)',
    dataLayer: 'firestore',
    whereItRuns: 'Firebase Hosting + Cloud Firestore + Firebase Auth (Google sign-in)',
    storage: 'Cloud Firestore collections synced across users/devices, with per-user / group ownership enforced by checked firestore.rules',
    tier: 'T2',
    provider: 'firebase-gcp',
    publishable: true,
    status: 'ready',
    summary: 'Serverless web app on Firebase Hosting with Cloud Firestore and Google sign-in — NO server instance cost, free Spark quotas for small use, and firestore.rules checked before every deploy to block open read/write.',
    costPlan: 'Spark (free)',
    costNote: 'Serverless — NO server instance cost. Free on Firebase Spark plan (Hosting 10 GB / 360 MB/day, Firestore 1 GiB / 50k reads & 20k writes/day, Google sign-in 50k monthly users).',
    cost: {
      plan: 'Spark (free)',
      freeTier: 'Serverless — NO server instance cost. Free on Firebase Spark plan ($0, no credit card): Hosting 10 GB / 360 MB/day, Firestore 1 GiB / 50,000 reads & 20,000 writes/day, Google sign-in up to 50,000 monthly users.',
      paid: 'Blaze pay-as-you-go only if traffic exceeds Spark free quotas or you add Cloud Functions / SMS auth — set a Google Cloud Billing budget alert first.',
    },
    iamRoles: ['roles/firebasehosting.admin', 'roles/firebaserules.admin', 'roles/serviceusage.apiKeysViewer', 'roles/firebase.viewer'],
    upgradeNote: 'Great for multi-user lists, collections/"tables", simple queries, and per-user/group roles. Move up to T5 (Cloud Run + Cloud SQL Postgres) only if you later need heavy SQL joins or transactions.',
  },
  {
    id: 'kriya-host-team',
    name: 'Private team app with local Postgres on your own server (T4 · coming soon)',
    short: 'Private team · T4 (coming)',
    altLabel: 'Private team on your own server via Kriya Host (T4 · coming soon)',
    dataLayer: 'postgres',
    whereItRuns: 'Your own machine via Kriya Host over office LAN or Tailscale (coming soon)',
    storage: 'Local Postgres on your own machine — no cloud bill',
    tier: 'T4',
    provider: 'kriya-host',
    publishable: false,
    status: 'coming',
    summary: 'Managed team app with local Postgres running on hardware joined with Kriya Host, reachable only over LAN or Tailscale ACLs. Coming in a future update — for now start with a Web app + Firestore + Google sign-in (T2) or a Kriya tool.',
    costPlan: 'Local (no cloud bill)',
    costNote: 'Runs on your own machine — $0 cloud bill (coming soon).',
    cost: {
      plan: 'Local (no cloud bill)',
      freeTier: '$0 cloud bill — runs on your own machine over LAN or Tailscale (no always-on cloud instance fee).',
      paid: 'None — hardware you already own.',
    },
    iamRoles: [],
    upgradeNote: 'Coming soon. Pick Web app + Firestore + Google sign-in (T2) or Kriya tool to start building right away.',
  },
  {
    id: 'cloud-run-sql',
    name: 'Web app + Cloud Run + Cloud SQL (Postgres) · T5 (coming soon)',
    short: 'Cloud Run + Postgres · T5 (coming)',
    altLabel: 'Cloud Run + Cloud SQL (Postgres) + multi-role auth (T5 · coming soon)',
    dataLayer: 'postgres',
    whereItRuns: 'Google Cloud Run + Cloud SQL (Postgres) + Firebase Auth / Identity Platform (coming soon)',
    storage: 'Managed Cloud SQL Postgres (multi-entity joins, transactions, reporting/aggregations, strict schemas)',
    tier: 'T5',
    provider: 'firebase-gcp',
    publishable: false,
    status: 'coming',
    summary: 'Full public cloud backend with managed Postgres (Cloud SQL) and Cloud Run for relational joins, transactions, monthly reporting/aggregations, or multi-role invites. Coming in a future update — requires Blaze billing because an always-on database instance costs money every month.',
    costPlan: 'Blaze (pay-as-you-go)',
    costNote: 'Paid (Blaze) — an always-on Cloud SQL Postgres instance costs money every month (~$10–$25+/mo minimum plus Cloud Run). Always requires a monthly budget alert.',
    cost: {
      plan: 'Blaze (pay-as-you-go)',
      freeTier: 'No always-free tier for Cloud SQL Postgres.',
      paid: 'Paid on Google Cloud Blaze plan — an always-on Cloud SQL Postgres instance costs money every month (typically ~$10–$25+/month at minimum size, plus Cloud Run). Kriya always shows estimates and requires a billing budget alert first.',
    },
    iamRoles: ['roles/run.admin', 'roles/cloudsql.client', 'roles/firebaseauth.admin', 'roles/secretmanager.secretAccessor'],
    upgradeNote: 'Coming soon. Start today with a personal Kriya tool (local SQLite, $0) or Web app + Firestore + Google sign-in (T2, serverless, $0 on Spark if simple lists/collections work).',
  },
];

export const tierById = (id: string): TierSpec | null => TIERS.find((t) => t.id === id.toUpperCase()) ?? null;
export const stackById = (id: string): StackSpec | null => STACKS.find((s) => s.id === id) ?? null;

// ---------------------------------------------------------------- Description-first analyzer (3-rule data layer)

export type WizardQuestionKey = keyof AppWizardAnswers;
export const ALL_WIZARD_QUESTIONS: WizardQuestionKey[] = ['audience', 'data', 'signIn', 'offlineKriya', 'device'];

export interface DescriptionAnalysis {
  description: string;
  dataLayer: DataLayer;
  dataLayerWhy: string;
  inferred: Partial<AppWizardAnswers>;
  inferredReasons: Partial<Record<WizardQuestionKey, string>>;
  conflicts: Partial<Record<WizardQuestionKey, string>>;
  pwa: boolean;
  offlineCapable: boolean;
  remainingQuestions: WizardQuestionKey[];
}

// Explicit negations are detected first and masked before matching positive auth/sharing phrases.
const NO_SIGNIN_RE =
  /\b(?:no\s+(?:need\s+(?:for|to)\s+)?(?:sign[- ]?in|signing\s+in|log[- ]?in|logging\s+in|auth(?:entication)?|accounts?|sign[- ]?up|registration)|without\s+(?:any\s+|an?\s+)?(?:sign[- ]?in|signing\s+in|log[- ]?in|logging\s+in|auth(?:entication)?|accounts?|sign[- ]?up|registration)|(?:doesn'?t|does\s+not|don'?t|do\s+not|never|not)\s+(?:need|require|have|want)(?:\s+to)?\s+(?:sign[- ]?in|log[- ]?in|login|register|authenticate|an?\s+account|create\s+an?\s+account)|skip\s+(?:sign[- ]?in|log[- ]?in|login))\b/gi;
const NO_SHARE_RE =
  /\b(?:(?:not|never)\s+shared(?:\s+with\s+(?:anyone|everyone|others|other\s+people|the\s+public|my\s+team))?|no\s+sharing|(?:don'?t|do\s+not|never)\s+share(?:\s+(?:it\s+)?with\s+(?:anyone|everyone|others))?|without\s+sharing)\b/gi;

const RELATIONAL_EXPLICIT_RE = /\b(postgres|postgresql|mysql|sqlite|sql\b|relational|foreign key|joins?\b|transactions?\b|strict schema|existing sql|heavy server|erp|double[- ]entry|general ledger|reconcil)/i;
const RELATIONAL_ENTITIES = [
  /\b(inventor(?:y|ies)|warehouse|stock|sku)s?\b/i,
  /\b(supplier|vendor|distributor)s?\b/i,
  /\b(order|purchase order|po|shipment)s?\b/i,
  /\b(invoice|billing|payroll|ledger|receipt|journal)s?\b/i,
  /\b(customer|client|patient|account)s?\b/i,
  /\b(report|monthly report|quarterly|aggregat|analytics|summary by|profit and loss|tax)\w*\b/i,
];

const ROLES_RE = /\b(admin.*staff|staff.*outside|role[- ]?based|rbac|multi[- ]?role|permissions?\s+matrix|invite\s+flow|admins?\s+and\s+(?:staff|members|editors|viewers))\b/i;
const EXPLICIT_GOOGLE_SIGNIN_RE =
  /\b(?:(?:sign[- ]?in|signing\s+in|log[- ]?in|logging\s+in|login|auth(?:enticat\w*)?)\s+(?:with|through|via|using)\s+(?:google|gmail)|(?:google|gmail)\s+(?:sign[- ]?in|log[- ]?in|login|auth(?:entication)?|oauth))\b/i;
const EXPLICIT_GENERIC_SIGNIN_RE =
  /\b(?:sign[- ]?in|signing\s+in|log[- ]?in|logging\s+in|login|sign[- ]?up|user\s+accounts?|create\s+an?\s+account|authenticated\s+users?|with\s+accounts?)\b/i;

const TEAM_RE = /\b(my\s+team|our\s+team|office\s+lan|tailscale|private\s+team|internal\s+team|company\s+team|staff\s+only)\b/i;
const EXPLICIT_SHARED_AUDIENCE_RE =
  /\b(flatmates?|roommates?|housemates?|family|friends|colleagues|coworkers|community|everyone|anyone\s+can|anyone\s+with\s+(?:a|the)\s+link|public(?:\s+(?:app|site|page|link|web|tool|timer|tracker|calculator))?|multi[- ]?user|collaborat\w*|share\s+(?:it\s+)?with|shared\s+with|other\s+people|multiple\s+people|(?:where\s+)?(?:people|users)\s+(?:can\s+)?(?:sign[- ]?in|log[- ]?in|login|add|create|share|post|submit|use))\b/i;
const EXPLICIT_PERSONAL_RE =
  /\b(only\s+me|just\s+(?:for\s+)?me|just\s+for\s+one\s+(?:person|user)|for\s+(?:one\s+(?:person|user)|myself|me\s+only)|single[- ]?(?:person|user)|personal(?:\s+use)?|private\s+to\s+me|my\s+own)\b/i;
const LOOSE_PERSONAL_RE =
  /\b(track\s+my|my\s+(?:calories|daily|habits|budget|workouts|water|reading|limit|tasks|notes|journal|weight|mood|sleep|spending))\b/i;

const EXPLICIT_NO_DATA_RE =
  /\b(?:no\s+(?:saved\s+|stored\s+|persistent\s+)?data|(?:doesn'?t|does\s+not|don'?t|do\s+not)\s+(?:save|store|keep)\s+(?:any\s+)?data|stateless)\b/i;
const STATIC_NO_DATA_RE =
  /\b(slide\s+deck|slides|presentation|landing\s+page|brochure|cheatsheet|cheat\s+sheet|static\s+page|interactive\s+guide|unit\s+converter|tip\s+calculator|mortgage\s+calculator|emi\s+calculator)\b/i;
const EXPLICIT_BROWSER_STORAGE_RE =
  /\b(?:(?:stored|saved|kept|stays?|live|lives|local)\s+(?:only\s+)?(?:in|on)\s+(?:my|the|their|your|this)?\s*(?:own\s+)?(?:browser|device)|in\s+(?:my|the|their|your|this)\s+(?:own\s+)?browser|on\s+(?:my|the|their|your|this)\s+(?:own\s+)?device|this\s+device\s+only|device[- ]only|browser[- ]only|browser\s+storage|local\s*storage|localstorage|indexed\s*db|indexeddb|client[- ]side\s+(?:only|storage)|no\s+(?:server|backend|database|cloud))\b/i;
const LOOSE_BROWSER_DATA_RE = /\b(calorie|calories|habit|water\s+intake|pomodoro|stopwatch|timer|countdown|limit)\b/i;
const EXPLICIT_SHARED_DATA_RE =
  /\b(shared\s+(?:list|expense|expenses|tracker|board|calendar|notes|tasks|to-?do|app|data|database|statuses|shopping|budget|leaderboard)|shared\s+with|share\s+(?:it\s+)?with|sync(?:ed|ing)?\s+across|across\s+(?:multiple\s+)?devices|multi[- ]?device\s+sync|collaborat\w+|split\s+(?:expenses?|bills?|costs?)|firestore|cloud\s+sync|real[- ]?time\s+sync|rsvp|poll|voting|guestbook|form\s+submissions?|leaderboard)\b/i;

const PWA_RE =
  /\b(?:pwa|progressive\s+web\s+app|install(?:able)?\s+(?:on|to)\s+(?:the\s+|my\s+|your\s+|their\s+)?(?:phone\s+|mobile\s+)?home\s*screen|add\s+to\s+home\s*screen|home\s*screen\s+app|service\s+worker|web\s+(?:app\s+)?manifest)\b/i;
const OFFLINE_APP_RE =
  /\b(?:work(?:s|ing)?\s+offline|offline[- ]first|offline\s+(?:mode|support|capable|use|app)|usable\s+offline|use\s+(?:it\s+)?offline)\b/i;
const PHONE_RE = /\b(phone|mobile|android|iphone|on\s+the\s+go)\b/i;
const COMPUTER_RE = /\b(desktop|laptop|computer|workstation)\b/i;
const OFFLINE_KRIYA_RE = /\b(kriya(?: one)? is off|when kriya is off|away from home|always online|public link|anyone with (?:a|the) link)\b/i;

/**
 * Analyze the user's plain-English app description FIRST using the 3-rule data-layer decision:
 *   (1) No data or per-device data → browser storage (localStorage / IndexedDB)
 *   (2) Multi-user / shared data (even lists or "tables"/collections, simple queries, per-user/group rules)
 *       → Firestore + Firebase Auth (Google sign-in) on Hosting (serverless, NO server instance cost, Spark free)
 *   (3) Relational / structured SQL (joins across many entities, transactions/reporting/aggregations, strict schemas)
 *       → Postgres (Kriya tool + Postgres for personal; Cloud Run + Cloud SQL T5 coming for public, always-on cost)
 * Respects negations ("no sign-in", "without login", "no account", "doesn't need to log in", "not shared"),
 * prefers explicit statements over loose keywords, detects PWA / offline hints, and leaves conflicting
 * dimensions in `remainingQuestions` instead of guessing.
 */
export function analyzeAppDescription(rawDescription: string): DescriptionAnalysis {
  const description = String(rawDescription ?? '').trim();
  const inferred: Partial<AppWizardAnswers> = {};
  const inferredReasons: Partial<Record<WizardQuestionKey, string>> = {};
  const conflicts: Partial<Record<WizardQuestionKey, string>> = {};

  if (!description) {
    return {
      description: '',
      dataLayer: 'browser',
      dataLayerWhy: 'Describe what the app stores or pick an option below so Kriya chooses the lightest data layer.',
      inferred,
      inferredReasons,
      conflicts,
      pwa: false,
      offlineCapable: false,
      remainingQuestions: [...ALL_WIZARD_QUESTIONS],
    };
  }

  // 1. Detect explicit negations and mask them before matching positive auth/sharing phrases.
  const explicitNoSignIn = new RegExp(NO_SIGNIN_RE.source, 'i').test(description);
  const explicitNoShare = new RegExp(NO_SHARE_RE.source, 'i').test(description);
  const textNoNegAuth = description.replace(NO_SIGNIN_RE, ' ');
  const textNoNegShare = textNoNegAuth.replace(NO_SHARE_RE, ' ');

  // 2. Extract independent signals per dimension (explicit vs loose).
  const entityHits = RELATIONAL_ENTITIES.filter((re) => re.test(description)).length;
  const isRelational = RELATIONAL_EXPLICIT_RE.test(description) || entityHits >= 3;

  const explicitRoles = ROLES_RE.test(textNoNegAuth);
  const explicitGoogleSignIn = EXPLICIT_GOOGLE_SIGNIN_RE.test(textNoNegAuth);
  const explicitPositiveSignIn = explicitRoles || explicitGoogleSignIn || EXPLICIT_GENERIC_SIGNIN_RE.test(textNoNegAuth);

  const explicitTeam = TEAM_RE.test(textNoNegShare);
  const explicitPublicOrGroup = EXPLICIT_SHARED_AUDIENCE_RE.test(textNoNegShare);
  const explicitPersonal = EXPLICIT_PERSONAL_RE.test(description) || explicitNoShare;
  const loosePersonal = !explicitPersonal && LOOSE_PERSONAL_RE.test(description);

  const explicitStatic = EXPLICIT_NO_DATA_RE.test(description) || STATIC_NO_DATA_RE.test(description);
  const explicitBrowser = EXPLICIT_BROWSER_STORAGE_RE.test(description);
  const looseBrowser = LOOSE_BROWSER_DATA_RE.test(description);
  const explicitSharedData = EXPLICIT_SHARED_DATA_RE.test(textNoNegShare);

  const pwa = PWA_RE.test(description);
  const offlineCapable = OFFLINE_APP_RE.test(description) || pwa;

  // 3. Resolve audience (explicit statements > loose keywords; conflict → ask).
  if (explicitPersonal && (explicitTeam || explicitPublicOrGroup)) {
    conflicts.audience = 'Description mentions both personal use and shared/team access — please confirm who will use it.';
  } else if (explicitTeam && explicitPublicOrGroup) {
    conflicts.audience = 'Description mentions both a private team and public/everyone access — please confirm who will use it.';
  } else if (explicitTeam) {
    inferred.audience = 'my-team';
    inferredReasons.audience = 'Described for your private team';
  } else if (explicitPublicOrGroup) {
    inferred.audience = 'anyone';
    inferredReasons.audience = 'Shared with other people or open via a web link';
  } else if (explicitPersonal) {
    inferred.audience = 'only-me';
    inferredReasons.audience = 'Personal use (just one person)';
  } else if (explicitPositiveSignIn && !explicitNoSignIn && !isRelational && !explicitBrowser) {
    inferred.audience = 'anyone';
    inferredReasons.audience = 'Multi-user app where people sign in';
  } else if (loosePersonal) {
    inferred.audience = 'only-me';
    inferredReasons.audience = 'Personal use (just you)';
  }

  // 4. Resolve data layer & storage mode (explicit statements > loose keywords; conflict → ask).
  if (explicitBrowser && explicitSharedData) {
    conflicts.data = 'Description mentions both browser/local storage and shared/synced data — please confirm where data should be stored.';
  } else if (explicitBrowser && isRelational) {
    conflicts.data = 'Description mentions both browser-only storage and relational SQL — please confirm where data should be stored.';
  } else if (explicitStatic && (explicitSharedData || isRelational)) {
    conflicts.data = 'Description mentions both no saved data and a shared/SQL database — please confirm whether it keeps data.';
  } else if (explicitBrowser && explicitPositiveSignIn && !explicitNoSignIn) {
    conflicts.data = 'Description mentions both browser-only storage and user sign-in — confirm whether data stays on one device or syncs in Firestore.';
  }

  let dataLayer: DataLayer = 'browser';
  let dataLayerWhy = '';

  if (conflicts.data) {
    dataLayer = explicitSharedData ? 'firestore' : isRelational ? 'postgres' : 'browser';
    dataLayerWhy = `${conflicts.data} Pick the right option below so Kriya does not guess.`;
  } else if (isRelational) {
    dataLayer = 'postgres';
    inferred.data = 'relational';
    inferredReasons.data = 'Relational SQL across multiple connected entities / reporting / transactions';
    dataLayerWhy =
      'Needs relational/structured SQL (joins across multiple entities, transactions, aggregations/monthly reports, or strict schemas) — Postgres is the right data layer (a personal Kriya tool with its own Postgres for $0 locally, or Cloud SQL + Cloud Run for public apps, noting an always-on cloud instance costs money).';
  } else if (explicitStatic && !explicitBrowser) {
    dataLayer = 'browser';
    inferred.data = 'none';
    inferredReasons.data = 'No persistent database needed';
    dataLayerWhy =
      'No saved data needed — a lightweight static web app (Firebase Hosting on the free Spark tier, no server instance cost) or a quick canvas page is the simplest fit.';
  } else if (explicitBrowser) {
    dataLayer = 'browser';
    inferred.data = 'browser';
    inferredReasons.data = 'Stored locally in browser storage (localStorage / IndexedDB)';
    dataLayerWhy =
      'Per-device data stored in the browser (localStorage / IndexedDB) keeps data privately on the device with no server or database cost (hosted free on Firebase Hosting for phone/offline use, or kept as a personal Kriya tool).' +
      (pwa || offlineCapable ? ' Installable (PWA) + works offline with a web app manifest and service worker.' : '');
  } else if (
    explicitSharedData ||
    (explicitPositiveSignIn && !explicitNoSignIn) ||
    (!explicitPersonal && !conflicts.audience && (explicitTeam || explicitPublicOrGroup))
  ) {
    dataLayer = 'firestore';
    inferred.data = 'shared';
    inferredReasons.data = 'Shared / multi-user lists or collections synced across users';
    dataLayerWhy =
      'Multi-user / shared data with lists or collections, simple queries, and per-user or group ownership via security rules — Cloud Firestore + Firebase Auth (Google sign-in) on Firebase Hosting is serverless, has NO server instance cost, and runs on free Spark quotas for small use.';
  } else if (explicitPersonal || loosePersonal || looseBrowser || pwa || offlineCapable) {
    dataLayer = 'browser';
    inferred.data = 'browser';
    inferredReasons.data = 'Per-device log stored locally in browser storage (localStorage / IndexedDB)';
    dataLayerWhy =
      'Per-device personal data — browser storage (localStorage / IndexedDB) keeps numbers privately on your device with no server or database cost (hosted free on Firebase Hosting for phone/offline use, or kept as a personal Kriya tool).' +
      (pwa || offlineCapable ? ' Installable (PWA) + works offline with a web app manifest and service worker.' : '');
  } else {
    dataLayer = 'browser';
    dataLayerWhy = 'No shared database or relational SQL detected — start simple with browser storage or a personal Kriya tool, or adjust the answers below.';
  }

  // 5. Resolve sign-in (respect negations; conflict → ask).
  if (explicitNoSignIn && explicitPositiveSignIn) {
    conflicts.signIn = 'Description mentions both no sign-in and user sign-in — please confirm whether anyone needs to sign in.';
  } else if (explicitNoSignIn && inferred.data === 'shared' && inferred.audience !== 'my-team') {
    conflicts.signIn =
      'Description says no sign-in, while shared online data (Firestore) normally uses Google sign-in for security rules — please confirm.';
  } else if (explicitRoles) {
    inferred.signIn = 'roles';
    inferredReasons.signIn = 'Needs multi-role access & invites';
  } else if (explicitGoogleSignIn) {
    inferred.signIn = 'google';
    inferredReasons.signIn = 'Explicitly asked for Google / Gmail sign-in';
  } else if (explicitPositiveSignIn) {
    inferred.signIn = 'google';
    inferredReasons.signIn = 'Sign-in requested (Google sign-in is the simplest serverless option)';
  } else if (explicitNoSignIn) {
    inferred.signIn = 'no';
    inferredReasons.signIn = 'Explicitly stated no sign-in / no account needed';
  } else if (inferred.data === 'shared') {
    inferred.signIn = 'google';
    inferredReasons.signIn = 'Google sign-in enforces per-user / group ownership rules';
  } else if (inferred.data === 'none' || inferred.data === 'browser') {
    inferred.signIn = 'no';
    inferredReasons.signIn = 'No sign-in needed for a static or browser-only app';
  }

  // 6. Device & offline hints (when explicitly mentioned; if both phone and computer are mentioned, ask).
  const hasPhone = PHONE_RE.test(description);
  const hasComputer = COMPUTER_RE.test(description);
  if (hasPhone && !hasComputer) {
    inferred.device = 'phone';
    inferredReasons.device = 'Mentioned phone / mobile access';
  } else if (hasComputer && !hasPhone) {
    inferred.device = 'computer';
    inferredReasons.device = 'Mentioned desktop / computer use';
  }

  if (OFFLINE_KRIYA_RE.test(description)) {
    inferred.offlineKriya = true;
    inferredReasons.offlineKriya = 'Must stay reachable when Kriya One is off';
  } else if (inferred.audience === 'anyone') {
    inferred.offlineKriya = true;
    inferredReasons.offlineKriya = 'Other users open it anytime, even when Kriya One is off';
  } else if (pwa) {
    inferred.offlineKriya = true;
    inferredReasons.offlineKriya = 'Installable PWA works independently, even when Kriya One is off';
  }

  const remainingQuestions = ALL_WIZARD_QUESTIONS.filter((k) => inferred[k] === undefined);
  return {
    description,
    dataLayer,
    dataLayerWhy,
    inferred,
    inferredReasons,
    conflicts,
    pwa,
    offlineCapable,
    remainingQuestions,
  };
}

export interface AppStackProposal {
  answers: AppWizardAnswers;
  dataLayer: DataLayer;
  recommended: StackSpec;
  alternatives: StackSpec[];
  allStacks: StackSpec[];
  ready: boolean;
  reason: string;
  pwaNote?: string;
  cost: StackCost;
  iamRoles: string[];
  quotas: typeof SPARK_QUOTAS;
  blazeWarning: string;
  setupGuide: SetupGuide | null;
  analysis?: DescriptionAnalysis;
}

/** Why an app that AI agents use too is this and nothing else. On the wizard's page as well. */
export const AGENTS_WHY =
  'AI agents are to use this app too. They can only work with data that is online and belongs to people who sign in, so it keeps its data in Firestore with Google sign-in; an agent sees and changes only what the person it works for can. Building and trying it is free. When it goes online, its small server for the agents needs Google’s pay-as-you-go plan (Blaze); Kriya says so first and never turns billing on.';

export function normalizeWizardAnswers(input: Partial<AppWizardAnswers> = {}): AppWizardAnswers {
  const audience: AppAudience = input.audience === 'my-team' || input.audience === 'anyone' ? input.audience : 'only-me';
  const data: AppDataMode =
    input.data === 'none' || input.data === 'shared' || input.data === 'relational' ? input.data : 'browser';
  const signIn: AppSignIn = input.signIn === 'google' || input.signIn === 'roles' ? input.signIn : 'no';
  const offlineKriya = Boolean(input.offlineKriya);
  const device: AppDevice = input.device === 'phone' ? 'phone' : 'computer';
  return { audience, data, signIn, offlineKriya, device };
}

/**
 * Map the New App Wizard answers (plus optional description analysis) to a proposed stack,
 * explicit "why", honest cost (free tier vs paid), and curated alternatives.
 */
export function recommendAppStack(input: Partial<AppWizardAnswers> = {}, opts: { description?: string; agents?: boolean } = {}): AppStackProposal {
  const analysis = opts.description ? analyzeAppDescription(opts.description) : undefined;
  const answers = normalizeWizardAnswers(opts.agents ? { ...input, data: 'shared', signIn: 'google' } : input);
  const { audience, data, signIn, offlineKriya, device } = answers;
  const needsStandalone = offlineKriya || device === 'phone';

  let recId: StackId = 'kriya-tool';
  let altIds: StackId[] = ['browser-only-hosting', 'canvas-page'];
  let reason = '';

  if (opts.agents) {
    recId = 'web-firestore-auth';
    altIds = [];
    reason = AGENTS_WHY;
  } else if (data === 'relational') {
    // Rule (3): Relational / structured SQL → Postgres variant
    if (audience === 'my-team') {
      recId = 'kriya-host-team';
      altIds = ['kriya-tool', 'web-firestore-auth', 'cloud-run-sql'];
      reason =
        'Needs relational SQL (joins, transactions, reporting) for your private team — a local Postgres app on your own machine via Kriya Host (T4 · coming soon) avoids any cloud bill. Today you can prototype as a Kriya tool (local SQLite) or Firestore + Google sign-in.';
    } else if (audience === 'only-me' && !offlineKriya) {
      recId = 'kriya-tool-postgres';
      altIds = ['kriya-tool', 'cloud-run-sql', 'web-firestore-auth'];
      reason =
        'Needs relational/structured SQL (joins across entities, transactions, reporting/aggregations, strict schemas) for personal use — a Kriya tool with its own isolated Postgres (T3) keeps $0 cloud bill and avoids paying for an always-on cloud instance. Today: start with a local Kriya tool (SQLite).';
    } else {
      recId = 'cloud-run-sql';
      altIds = ['kriya-tool', 'web-firestore-auth', 'kriya-tool-postgres'];
      reason =
        'Needs relational/structured SQL (joins across many entities, transactions, monthly reports/aggregations, strict schemas) reachable online — Cloud Run + Cloud SQL (Postgres) (T5 · coming soon) is the right stack, though an always-on database instance costs money on Blaze. Today: start with a local Kriya tool (SQLite, $0) or Firestore + Google sign-in (serverless, $0 on Spark) if simpler queries suffice.';
    }
  } else if (audience === 'my-team') {
    recId = 'kriya-host-team';
    altIds = ['web-firestore-auth', 'kriya-tool', 'browser-only-hosting'];
    reason =
      'Only your private team uses it — running on your own machine over LAN or Tailscale (T4 · coming soon) avoids cloud bills and public exposure. To start today, pick Web app + Firestore + Google sign-in (T2, serverless, no server instance cost) or a Kriya tool.';
  } else if (signIn === 'roles') {
    recId = 'cloud-run-sql';
    altIds = ['web-firestore-auth', 'kriya-tool'];
    reason =
      'Multi-user apps with admin, staff, and outside roles plus SQL need Cloud Run + Cloud SQL (Postgres) on the Blaze plan (T5 · coming soon — an always-on instance costs money). To start today, pick Web app + Firestore + Google sign-in (T2, serverless with role/ownership security rules) or a Kriya tool.';
  } else if (audience === 'only-me') {
    if (signIn === 'google' || (data === 'shared' && needsStandalone)) {
      recId = 'web-firestore-auth';
      altIds = ['browser-only-hosting', 'kriya-tool'];
      reason =
        'Your data needs to sync across devices or stay reachable when Kriya One is off — Cloud Firestore + Firebase Auth (Google sign-in) on Firebase Hosting is serverless with NO server instance cost and free Spark quotas for small use.';
    } else if (data === 'browser' && needsStandalone) {
      recId = 'browser-only-hosting';
      altIds = ['kriya-tool', 'web-firestore-auth'];
      reason =
        'Only you use it on your phone (or when Kriya One is off), with data saved right in your browser (localStorage / IndexedDB) and no sign-in — a browser-only web app hosted free on Firebase Hosting is serverless with no server instance cost. You can also keep it as a personal Kriya tool.';
    } else if (data === 'none' && needsStandalone) {
      recId = 'static-hosting';
      altIds = ['kriya-tool', 'canvas-page'];
      reason =
        'No saved data, and you want to open it on your phone or when Kriya One is off — a static web app hosted free on Firebase Hosting (no server instance cost) opens anywhere with a link.';
    } else {
      recId = 'kriya-tool';
      altIds = data === 'none' ? ['canvas-page', 'static-hosting'] : ['browser-only-hosting', 'web-firestore-auth', 'canvas-page'];
      reason =
        'Only you use it on your computer while Kriya One is running — keeping it as a personal Kriya tool inside Kriya One gives you automatic backups, private local data, and $0 cloud cost.';
    }
  } else {
    // audience === 'anyone'
    if (signIn === 'google' || data === 'shared') {
      recId = 'web-firestore-auth';
      altIds = ['browser-only-hosting', 'static-hosting', 'kriya-tool'];
      reason =
        'Multi-user / shared data with lists or collections, simple queries, and per-user / group ownership via security rules — Cloud Firestore + Firebase Auth (Google sign-in) on Firebase Hosting is serverless, has NO server instance cost, and runs on free Spark quotas for small use.';
    } else if (data === 'browser') {
      recId = 'browser-only-hosting';
      altIds = ['web-firestore-auth', 'kriya-tool'];
      reason =
        'Anyone with the link can open it, and each person’s data stays privately in their own browser (localStorage / IndexedDB) — hosted free on Firebase Hosting with no server instance cost or database setup.';
    } else {
      recId = 'static-hosting';
      altIds = ['browser-only-hosting', 'kriya-tool', 'canvas-page'];
      reason =
        'Anyone with the link can open it and it saves no data — Firebase Hosting on the free Spark plan (no server instance cost) gives you fast HTTPS, preview links, and one-click rollback.';
    }
  }

  const recommended = stackById(recId)!;
  const alternatives = altIds.map((id) => stackById(id)!).filter(Boolean);
  const setupGuide = recommended.tier === 'T1' || recommended.tier === 'T2' ? projectSetupGuide(recommended.tier) : null;
  let pwaNote: string | undefined;
  if ((recId === 'browser-only-hosting' || recId === 'static-hosting') && analysis && (analysis.pwa || analysis.offlineCapable)) {
    pwaNote =
      'Installable (PWA) + works offline: include a web app manifest (manifest.webmanifest) and a service worker (sw.js) so it installs on the home screen and works offline.';
    reason = `${reason} ${pwaNote}`;
  }

  return {
    answers,
    dataLayer: recommended.dataLayer,
    recommended,
    alternatives,
    allStacks: STACKS,
    ready: recommended.status === 'ready',
    reason,
    ...(pwaNote ? { pwaNote } : {}),
    cost: recommended.cost,
    iamRoles: recommended.iamRoles,
    quotas: SPARK_QUOTAS,
    blazeWarning: BLAZE_NOTE,
    setupGuide,
    ...(analysis ? { analysis } : {}),
  };
}

export interface WizardInput {
  audience?: Audience;
  keepsData?: DataNeed;
  multiUserRoles?: boolean;
}

export interface WizardRecommendation {
  audience: Audience;
  keepsData: DataNeed;
  tier: TierSpec;
  provider: TierSpec['provider'];
  ready: boolean;
  reason: string;
  iamRoles: string[];
  quotas: typeof SPARK_QUOTAS;
  blazeWarning: string;
  setupGuide: SetupGuide;
}

/** Legacy 2-question tier helper (kept for compatibility with publish_guide callers). */
export function recommendTier(input: WizardInput = {}): WizardRecommendation {
  const audience: Audience = input.audience === 'personal' || input.audience === 'team' ? input.audience : 'public';
  const keepsData: DataNeed =
    input.multiUserRoles || input.keepsData === 'yes-roles'
      ? 'yes-roles'
      : input.keepsData === 'yes-simple'
        ? 'yes-simple'
        : 'no';

  let id: TierId = 'T1';
  let reason = 'Anyone with the link can open it, and it has no backend database — Firebase Hosting on the free Spark plan is serverless with no server instance cost.';
  if (audience === 'personal') {
    id = 'T3';
    reason = 'Only you use it — keeping it private inside Kriya One as a Kriya tool avoids exposing anything to the internet (bundled per-tool Postgres T3 coming soon).';
  } else if (audience === 'team') {
    id = 'T4';
    reason = 'Only your private team uses it — running on your own machine over LAN or Tailscale avoids public exposure and cloud bills (coming soon).';
  } else if (keepsData === 'yes-roles') {
    id = 'T5';
    reason = 'Public multi-user apps with admin/staff/outside roles and relational SQL need Cloud Run + Cloud SQL (Postgres) on the Blaze plan (coming soon — an always-on instance costs money).';
  } else if (keepsData === 'yes-simple') {
    id = 'T2';
    reason = 'Public web app with shared lists/collections — Firebase Hosting + Cloud Firestore + Google sign-in is serverless with NO server instance cost and runs on the free Spark plan, with security rules verified before deploy.';
  }

  const tier = tierById(id)!;
  return {
    audience,
    keepsData,
    tier,
    provider: tier.provider,
    ready: tier.status === 'ready',
    reason,
    iamRoles: tier.iamRoles,
    quotas: SPARK_QUOTAS,
    blazeWarning: BLAZE_NOTE,
    setupGuide: projectSetupGuide(id),
  };
}

export interface SetupGuide {
  tier: TierId;
  title: string;
  steps: string[];
  minimalRoles: { role: string; why: string }[];
  avoidRoles: string[];
  budgetAdvice: string;
}

/** Plain-English guidance for creating the user's own Google Cloud / Firebase project with least-privilege IAM. */
export function projectSetupGuide(tier: TierId = 'T1'): SetupGuide {
  const isT2 = tier === 'T2';
  const steps = [
    'Open console.firebase.google.com and click “Create a Firebase project” (this creates your own Google Cloud project — you own all data and billing).',
    'Keep the project on the free Spark plan (no credit card required for T1 or T2 — serverless with no server instance cost).',
    'In the left menu, open Hosting → Get started to activate your default site (<project-id>.web.app).',
    ...(isT2
      ? [
          'Open Firestore Database → Create database → choose “Start in production mode” (never test mode) and pick the region closest to your users.',
          'Open Authentication → Sign-in method → enable Google sign-in, and add your Hosting domain under Settings → Authorized domains.',
        ]
      : []),
    'Sign in once in Settings → Accounts → Firebase / Google Cloud: click “Sign in with Google” (link + code, fastest) OR connect a dedicated least-privilege service account key below. Then set this app’s project & site in its own Publish / Status panel.',
    'Before ever upgrading to Blaze (needed only for Cloud Functions, Cloud Run, Cloud SQL, or traffic beyond Spark quotas), open Google Cloud Console → Billing → Budgets & alerts and create a monthly alert (e.g. $5 or $10).',
  ];

  const minimalRoles: { role: string; why: string }[] = [
    { role: 'roles/firebasehosting.admin', why: 'Upload files, manage preview channels, deploy releases, and roll back Hosting versions.' },
    { role: 'roles/serviceusage.apiKeysViewer', why: 'Read public web API key metadata needed when configuring Firebase apps.' },
    { role: 'roles/firebase.viewer', why: 'List the Firebase project and its Hosting sites.' },
    ...(isT2
      ? [
          { role: 'roles/firebaserules.admin', why: 'Publish validated firestore.rules security rules without granting access to read or delete database documents.' },
        ]
      : []),
  ];

  return {
    tier,
    title: isT2 ? 'Set up your Firebase project (T2: Hosting + Firestore + Google sign-in)' : 'Set up your Firebase project (T1: Firebase Hosting)',
    steps,
    minimalRoles,
    avoidRoles: [
      'roles/owner (full account control — never needed for deploys)',
      'roles/editor (can modify billing/IAM/other services — too broad)',
      'roles/datastore.owner (can read, modify, or delete all user data in Firestore — not needed to publish rules)',
    ],
    budgetAdvice: 'Set a Google Cloud Billing budget alert before switching from Spark to Blaze. T1 and T2 work on Spark ($0, serverless) without a billing card.',
  };
}

// ---------------------------------------------------------------- Firestore Security Rules static checker

export interface RuleFinding {
  line: number;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface RulesCheckResult {
  ok: boolean;
  rulesVersion: string | null;
  errors: RuleFinding[];
  warnings: RuleFinding[];
  summary: string;
}

/** Strip // and /* *\/ comments while preserving line numbers and quoted strings so checks never false-positive on comments or miss comment-split bypasses. */
function stripCommentsPreserveLines(src: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const ch = src[i]!;
    const next = src[i + 1] ?? '';
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) {
        out += src[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      out += ' ';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Split at a top-level operator (outside parentheses, brackets and strings). */
function splitTop(expr: string, op: '||' | '&&'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = '';
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (quote) {
      cur += ch;
      if (ch === '\\') {
        cur += expr[++i] ?? '';
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && expr.startsWith(op, i)) {
      parts.push(cur.trim());
      cur = '';
      i += op.length - 1;
      continue;
    }
    cur += ch;
  }
  parts.push(cur.trim());
  return parts.filter(Boolean);
}

/** The return expressions of the rules' helper functions, by name (one name may be defined more than once). */
function helperBodies(clean: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of clean.matchAll(/function\s+([A-Za-z_]\w*)\s*\([^)]*\)\s*\{([^{}]*)\}/g)) {
    const ret = [...m[2]!.matchAll(/return\s+([^;]+);?/g)].map((r) => r[1]!.trim());
    out.set(m[1]!, [...(out.get(m[1]!) ?? []), ret.length === 1 ? ret[0]! : 'false && __unclear__']);
  }
  return out;
}

/**
 * dev.6 review (P8): does every way through this condition require a signed-in user? Each top-level "||" branch must
 * have, among its top-level "&&" parts, one that does: `request.auth != null`, a use of `request.auth.<field>` (it
 * fails, so denies, when signed out), a parenthesised part that does, or a helper whose every definition does.
 * Conservative: anything it can't tell counts as open (the deploy is refused and the reason shown).
 */
function conditionRequiresAuth(cond: string, helpers: Map<string, string[]>, depth: number): boolean {
  if (depth > 6) return false;
  const branches = splitTop(cond, '||');
  return branches.length > 0 && branches.every((b) => {
    if (/^\(?\s*false\s*\)?$/.test(b)) return true;
    return splitTop(b, '&&').some((part) => partRequiresAuth(part, helpers, depth));
  });
}

function partRequiresAuth(part: string, helpers: Map<string, string[]>, depth: number): boolean {
  const p = part.trim();
  if (/^\(.*\)$/s.test(p) && splitTop(p.slice(1, -1), '||').length >= 1 && balanced(p.slice(1, -1))) return conditionRequiresAuth(p.slice(1, -1), helpers, depth + 1);
  if (/==\s*null\b|\bnull\s*==/.test(p) && /\brequest\.auth\b/.test(p)) return false;
  if (/^request\.auth\s*!=\s*null$|^null\s*!=\s*request\.auth$/.test(p)) return true;
  if (/^!/.test(p)) return false;
  if (/\brequest\.auth\.[A-Za-z_]/.test(p)) return true;
  const call = p.match(/^([A-Za-z_]\w*)\s*\(.*\)$/s);
  if (call) {
    const defs = helpers.get(call[1]!);
    return !!defs?.length && defs.every((d) => conditionRequiresAuth(d, helpers, depth + 1));
  }
  return false;
}

function balanced(s: string): boolean {
  let d = 0;
  for (const ch of s) {
    if (ch === '(') d++;
    else if (ch === ')' && --d < 0) return false;
  }
  return d === 0;
}

const lineAt = (s: string, idx: number) => s.slice(0, idx).split('\n').length;

/**
 * Inspect firestore.rules before any T2 preview or live deploy.
 * Refuses open read/write, unconditional allow, wildcard open reads, test-mode expiry traps,
 * and write rules that do not check request.auth.
 */
/** Whether a rule at `paths` (its match blocks, outermost first) can reach a document of the collection `name`. */
export function reachesCollection(paths: string[], name: string): boolean {
  const segs = paths.join('').replace(/^\/databases\/[^/]+\/documents/, '').split('/').filter(Boolean);
  const go = (s: string[], rest: string[]): boolean => {
    const [a, ...more] = s;
    if (a === undefined) return !rest.length;
    if (/=\*\*\}$/.test(a)) return rest.some((_, i) => go(more, rest.slice(i))) || go(more, []);
    return rest.length > 0 && (a.startsWith('{') || rest[0] === '*' || a === rest[0]) && go(more, rest.slice(1));
  };
  return go(segs, [name, '*']);
}

/** `shut`: a collection that no rule may open (the server for AI agents keeps there what people allowed). */
export function checkFirestoreRules(rawSource: string, shut?: string): RulesCheckResult {
  const errors: RuleFinding[] = [];
  const warnings: RuleFinding[] = [];
  const src = String(rawSource ?? '');
  if (!src.trim()) {
    errors.push({ line: 1, severity: 'error', code: 'empty', message: 'firestore.rules is empty. Add explicit rules requiring Google sign-in (request.auth != null).' });
    return { ok: false, rulesVersion: null, errors, warnings, summary: 'Blocked: firestore.rules is empty.' };
  }

  const clean = stripCommentsPreserveLines(src);
  const verMatch = clean.match(/rules_version\s*=\s*['"](\d+)['"]\s*;/);
  const rulesVersion = verMatch?.[1] ?? null;
  if (!rulesVersion) {
    errors.push({ line: 1, severity: 'error', code: 'missing-version', message: "Missing rules_version = '2'; at the top of firestore.rules." });
  } else if (rulesVersion !== '2') {
    errors.push({ line: lineAt(clean, verMatch!.index!), severity: 'error', code: 'old-version', message: `rules_version '${rulesVersion}' is outdated; use rules_version = '2';.` });
  }

  if (!/service\s+cloud\.firestore\s*\{/.test(clean)) {
    errors.push({ line: 1, severity: 'error', code: 'missing-service', message: 'Missing `service cloud.firestore { ... }` block.' });
  }

  const scopeStack: Array<{ matchPath: string | null }> = [];
  // dev.6 review (P8): an allow ends at its ";" or, as the rules language allows, at the "}" of its match or where the
  // next allow begins (before, a missing ";" hid the rule, or the next allow inside this one's condition).
  const tokens = clean.matchAll(/match\s+((?:[^\s{}\n]|\{[^{}\n]+\})+)\s*\{|\ballow\s+((?:(?!\ballow\b)[^;{}:])+?)(?::\s*if\s+((?:(?!\ballow\b)[^;{}])+?))?\s*(?:;|(?=\})|(?=\ballow\b))|\{|\}/g);
  let sawAnyAllow = false;
  const helpers = helperBodies(clean);

  for (const m of tokens) {
    const full = m[0];
    const idx = m.index ?? 0;
    const line = lineAt(clean, idx);
    if (full === '{') {
      scopeStack.push({ matchPath: null });
      continue;
    }
    if (full === '}') {
      scopeStack.pop();
      continue;
    }
    if (m[1] !== undefined) {
      scopeStack.push({ matchPath: m[1].trim() });
      continue;
    }
    if (m[2] !== undefined) {
      sawAnyAllow = true;
      const verbs = m[2].split(',').map((v) => v.trim().toLowerCase()).filter(Boolean);
      const condRaw = m[3];
      const cond = condRaw ? condRaw.replace(/\s+/g, ' ').trim() : null;
      const paths = scopeStack.map((s) => s.matchPath).filter((x): x is string => !!x);
      const inWildcard = paths.some((mp) => /=\*\*\}/.test(mp));
      // Every collection: the match under /databases/{database}/documents begins with a variable ("/{collection}/…").
      const docPaths = paths.filter((mp) => !/^\/databases\//.test(mp));
      const anyCollection = docPaths.length > 0 && /^\/\{/.test(docPaths[0]!);
      const hasWrite = verbs.some((v) => ['write', 'create', 'update', 'delete'].includes(v));
      const hasRead = verbs.some((v) => ['read', 'get', 'list'].includes(v));

      if (cond === null) {
        errors.push({
          line,
          severity: 'error',
          code: 'unconditional-allow',
          message: `Unconditional \`allow ${m[2].trim()};\` leaves data open with no condition.`,
        });
        continue;
      }

      const isAlwaysFalse = /^(?:false|!\s*true|\(\s*false\s*\))$/.test(cond);
      if (isAlwaysFalse) continue;
      if (shut && reachesCollection(paths, shut)) {
        errors.push({ line, severity: 'error', code: 'agents-open', message: `This rule also reaches "${shut}", where the server for AI agents keeps what people allowed. Name the app's own collections instead of a rule for all of them.` });
        continue;
      }

      const isAlwaysTrue =
        /^(?:true|!\s*false|\(?\s*1\s*==\s*1\s*\)?)$/.test(cond) ||
        /(?:^|\|\|)\s*true\s*(?:\|\||$)/.test(cond);
      // Some way through the condition that never asks for a signed-in user (each "||" branch must, alone).
      const openBranch = !conditionRequiresAuth(cond, helpers, 0);

      if (/\brequest\.auth\s*==\s*null\b|\bnull\s*==\s*request\.auth\b/.test(cond)) {
        errors.push({ line, severity: 'error', code: 'signed-out-allowed', message: `\`allow ${m[2].trim()}: if ${cond}\` lets signed-out visitors in (request.auth == null). Require \`request.auth != null\`.` });
        continue;
      }

      if (isAlwaysTrue && hasWrite) {
        errors.push({
          line,
          severity: 'error',
          code: 'open-write',
          message: `Open write rule (\`allow ${m[2].trim()}: if ${cond}\`) lets anyone on the internet modify or erase your database. Require \`request.auth != null\` and ownership checks.`,
        });
        continue;
      }
      if (openBranch && hasRead && (inWildcard || anyCollection)) {
        errors.push({
          line,
          severity: 'error',
          code: 'open-wildcard-read',
          message: `Open read (\`allow ${m[2].trim()}: if ${cond}\` on ${inWildcard ? 'a `=**` match' : 'every collection'}) exposes documents to anyone on the internet. Require \`request.auth != null\` on every branch.`,
        });
        continue;
      }
      if (openBranch && hasRead) {
        warnings.push({
          line,
          severity: 'warning',
          code: 'public-read-collection',
          message: `Public read rule on a specific collection (\`allow ${m[2].trim()}: if ${cond}\`). Confirm this collection is intentionally public.`,
        });
      }

      if (/request\.time\s*<\s*timestamp\.date\s*\(/.test(cond) && !/\brequest\.auth\b/.test(cond)) {
        errors.push({
          line,
          severity: 'error',
          code: 'test-mode-expiry',
          message: `Firebase test-mode rule (\`request.time < timestamp.date(...)\`) allows unrestricted public access until the expiry date. Require \`request.auth != null\` instead.`,
        });
        continue;
      }

      if (hasWrite && openBranch) {
        errors.push({
          line,
          severity: 'error',
          code: 'unauthenticated-write',
          message: `Write rule (\`allow ${m[2].trim()}: if ${cond}\`) does not check \`request.auth\` on every branch. Require Google sign-in before writing data.`,
        });
      }
    }
  }

  if (!sawAnyAllow) {
    warnings.push({ line: 1, severity: 'warning', code: 'no-allow-rules', message: 'No `allow` statements found (all access is denied by default).' });
  }

  const ok = errors.length === 0;
  const summary = ok
    ? warnings.length
      ? `Passed with ${warnings.length} note${warnings.length === 1 ? '' : 's'} — no open read/write rules.`
      : 'Passed — rules_version 2, no open read/write, writes require Google sign-in.'
    : `Blocked (${errors.length} issue${errors.length === 1 ? '' : 's'}): ${errors[0]!.message}`;

  return { ok, rulesVersion, errors, warnings, summary };
}

/** Safe, default-deny starter Firestore rules for T2 apps with Google sign-in (personal, shared list, or group/flatmate ownership). */
export function starterFirestoreRules(mode: 'personal-docs' | 'shared-list' | 'group-shared' = 'personal-docs'): string {
  if (mode === 'group-shared') {
    return `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function isSignedIn() {
      return request.auth != null;
    }

    function isGroupMember(groupId) {
      return isSignedIn()
        && request.auth.uid in get(/databases/$(database)/documents/groups/$(groupId)).data.members;
    }

    // Group metadata (e.g. flatmates): only members can read; creator or members can update.
    match /groups/{groupId} {
      allow read: if isSignedIn() && request.auth.uid in resource.data.members;
      allow create: if isSignedIn() && request.auth.uid in request.resource.data.members;
      allow update: if isSignedIn() && request.auth.uid in resource.data.members;
      allow delete: if isSignedIn() && resource.data.ownerUid == request.auth.uid;

      // Group entries (e.g. shared expenses): members can read/add; only the entry author or group owner can edit/delete.
      match /expenses/{expenseId} {
        allow read: if isGroupMember(groupId);
        allow create: if isGroupMember(groupId)
          && request.resource.data.ownerUid == request.auth.uid;
        allow update, delete: if isGroupMember(groupId)
          && resource.data.ownerUid == request.auth.uid;
      }
    }

    // Default deny everything else.
    match /{document=**} {
      allow read, write: if false;
    }
  }
}
`;
  }
  if (mode === 'shared-list') {
    return `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function isSignedIn() {
      return request.auth != null;
    }

    // Shared items: signed-in users can read and add items; only the author can edit or delete their own.
    match /items/{itemId} {
      allow read: if isSignedIn();
      allow create: if isSignedIn()
        && request.resource.data.ownerUid == request.auth.uid;
      allow update, delete: if isSignedIn()
        && resource.data.ownerUid == request.auth.uid;
    }

    // Default deny everything else.
    match /{document=**} {
      allow read, write: if false;
    }
  }
}
`;
  }
  return `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // Per-user private records: each signed-in Google user can read/write only their own documents.
    match /users/{userId}/{document=**} {
      allow read, write: if request.auth != null && request.auth.uid == userId;
    }

    // Default deny everything else.
    match /{document=**} {
      allow read, write: if false;
    }
  }
}
`;
}
