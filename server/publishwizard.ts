import { FIRESTORE_LOCATIONS } from './publishfirebase.ts';
import {
  AGENTS_WHY,
  ALL_WIZARD_QUESTIONS,
  BLAZE_NOTE,
  normalizeWizardAnswers,
  SPARK_QUOTAS,
  STACKS,
  type AppWizardAnswers,
  type DescriptionAnalysis,
} from './publishrules.ts';

// PUB1 + PUB-WIZ2 New App Wizard rendered on the canvas (opened by `app_wizard`).
// Description-first: analyses the user's description, displays what was inferred + why, asks ONLY the
// remaining questions that couldn't be inferred (with one-click "Edit all answers"), and renders the
// Proposal card showing: chosen variant, why, what it costs (free tier vs paid), alternatives, and
// Firebase target setup (Use existing Firebase project + existing/new Hosting site OR Create a new
// Firebase project with Hosting, Web App, Firestore region, and Auth provisioning plan preview).

export interface WizardProjectOption {
  projectId: string;
  displayName: string;
  sites: Array<{ siteId: string; defaultUrl: string; type: string }>;
}

export interface WizardPageOpts {
  appId: string;
  title: string;
  description?: string;
  defaults?: Partial<AppWizardAnswers>;
  analysis?: DescriptionAnalysis;
  providerConnected: boolean;
  providerMode?: 'oauth' | 'service-account' | null;
  providerAccount?: string | null;
  defaultProjectId?: string;
  projects?: WizardProjectOption[];
  /** AI agents use it too: then only one stack will do, and the page says why. */
  agents?: boolean;
}

const escHtml = (s: string) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const safeJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export function renderAppWizardHtml(opts: WizardPageOpts): string {
  // What the description says about data and sign-in no longer counts once AI agents are to use the app.
  const inferred = Object.fromEntries(Object.entries(opts.analysis?.inferred ?? {}).filter(([k]) => !opts.agents || (k !== 'data' && k !== 'signIn')));
  const initialAnswers = normalizeWizardAnswers({ ...inferred, ...(opts.defaults ?? {}), ...(opts.agents ? { data: 'shared', signIn: 'google' } : {}) });
  const remaining = opts.analysis ? opts.analysis.remainingQuestions : [...ALL_WIZARD_QUESTIONS];
  const bootstrap = {
    appId: opts.appId,
    title: opts.title,
    description: opts.description || '',
    initialAnswers,
    inferred,
    inferredReasons: opts.analysis?.inferredReasons ?? {},
    conflicts: (!opts.agents && opts.analysis?.conflicts) || {},
    pwa: opts.analysis?.pwa ?? false,
    offlineCapable: opts.analysis?.offlineCapable ?? false,
    dataLayer: opts.analysis?.dataLayer ?? null,
    dataLayerWhy: (!opts.agents && opts.analysis?.dataLayerWhy) || '',
    remainingQuestions: remaining,
    providerConnected: opts.providerConnected,
    providerMode: opts.providerMode ?? null,
    providerAccount: opts.providerAccount || null,
    defaultProjectId: opts.defaultProjectId || '',
    projects: opts.projects ?? [],
    firestoreLocations: FIRESTORE_LOCATIONS,
    stacks: STACKS,
    quotas: SPARK_QUOTAS,
    blazeNote: BLAZE_NOTE,
    ...(opts.agents ? { agentsWhy: AGENTS_WHY } : {}),
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>New app: ${escHtml(opts.title)}</title>
<style>
:root {
  color-scheme: light dark;
  --bg: #f6f7f9;
  --surface: #ffffff;
  --surface-2: #f1f4f8;
  --text: #151922;
  --muted: #576071;
  --line: #dde2ea;
  --accent: #2457e6;
  --accent-soft: rgba(36, 87, 230, 0.10);
  --accent-border: rgba(36, 87, 230, 0.42);
  --ok: #137a4b;
  --ok-bg: rgba(19, 122, 75, 0.11);
  --warn: #9a5b00;
  --warn-bg: rgba(180, 110, 0, 0.12);
  --radius: 14px;
  --shadow: 0 1px 2px rgba(15, 23, 42, 0.05), 0 8px 24px rgba(15, 23, 42, 0.05);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111318;
    --surface: #181b22;
    --surface-2: #20242e;
    --text: #eef1f7;
    --muted: #9ca5b7;
    --line: #2c3240;
    --accent: #6e9bff;
    --accent-soft: rgba(110, 155, 255, 0.14);
    --accent-border: rgba(110, 155, 255, 0.50);
    --ok: #4cd295;
    --ok-bg: rgba(76, 210, 149, 0.14);
    --warn: #f6b94c;
    --warn-bg: rgba(246, 185, 76, 0.15);
    --shadow: 0 1px 2px rgba(0, 0, 0, 0.25), 0 10px 28px rgba(0, 0, 0, 0.32);
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font: 14.5px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
.wrap {
  max-width: 820px;
  margin: 0 auto;
  padding: 24px 20px 44px;
  display: grid;
  gap: 16px;
}
.head {
  display: grid;
  gap: 6px;
}
.kicker {
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
}
h1 {
  margin: 0;
  font-size: 22px;
  line-height: 1.25;
  letter-spacing: -0.015em;
}
.sub {
  margin: 0;
  color: var(--muted);
  font-size: 13.5px;
}
.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 18px 20px;
  box-shadow: var(--shadow);
  display: grid;
  gap: 14px;
}
.inferred-box {
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 12px 14px;
  display: grid;
  gap: 8px;
}
.inferred-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
}
.inferred-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.inferred-why {
  margin: 0;
  font-size: 12.5px;
  color: var(--muted);
}
.conflict-note {
  margin: 0;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--warn-bg);
  color: var(--warn);
  font-size: 12.5px;
  line-height: 1.4;
}
.link-btn {
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--accent);
  background: transparent;
  border: 0;
  padding: 2px 4px;
  cursor: pointer;
  text-decoration: underline;
}
.sec-title {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.q-list {
  display: grid;
  gap: 14px;
}
fieldset.q {
  margin: 0;
  padding: 0;
  border: 0;
  display: grid;
  gap: 8px;
}
fieldset.q legend {
  padding: 0;
  font-weight: 600;
  font-size: 13.5px;
  margin-bottom: 2px;
}
.opts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: 8px;
}
label.opt {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface-2);
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}
label.opt:hover {
  border-color: var(--accent-border);
}
label.opt.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}
label.opt input {
  margin: 3px 0 0;
  accent-color: var(--accent);
  flex: none;
}
label.opt .lbl {
  display: grid;
  gap: 2px;
}
label.opt .lbl b {
  font-size: 13.5px;
  font-weight: 600;
}
label.opt .lbl span {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.35;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  background: var(--surface-2);
  color: var(--muted);
  border: 1px solid var(--line);
}
.chip.ok {
  background: var(--ok-bg);
  color: var(--ok);
  border-color: transparent;
}
.chip.info {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: transparent;
}
.chip.warn {
  background: var(--warn-bg);
  color: var(--warn);
  border-color: transparent;
}
.prop-hero {
  padding: 15px 16px;
  border-radius: 12px;
  border: 1.5px solid var(--accent-border);
  background: var(--accent-soft);
  display: grid;
  gap: 8px;
}
.prop-hero.coming {
  border-color: var(--warn);
  background: var(--warn-bg);
}
.prop-hero h2 {
  margin: 0;
  font-size: 17px;
  line-height: 1.3;
}
.prop-facts {
  margin: 0;
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 5px 14px;
  font-size: 13px;
}
.prop-facts dt {
  color: var(--muted);
  font-weight: 600;
}
.prop-facts dd {
  margin: 0;
}
.prop-reason {
  margin: 0;
  font-size: 13.5px;
  color: var(--text);
}
.cost-box {
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  font-size: 12.5px;
  display: grid;
  gap: 6px;
}
.cost-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px;
}
.cost-cell {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 9px 11px;
  display: grid;
  gap: 3px;
}
.cost-cell b {
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
}
.cost-cell p {
  margin: 0;
  color: var(--text);
  font-size: 12.5px;
  line-height: 1.4;
}
.alts {
  display: grid;
  gap: 8px;
}
.alts-head {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--muted);
}
.alt-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 8px;
}
button.alt {
  text-align: left;
  font: inherit;
  color: inherit;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--surface);
  cursor: pointer;
  display: grid;
  gap: 4px;
}
button.alt:hover {
  border-color: var(--accent-border);
}
button.alt.selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}
button.alt b {
  font-size: 13px;
}
button.alt span {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.35;
}
.cfg-box {
  padding: 13px 15px;
  border-radius: 12px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  display: grid;
  gap: 11px;
}
.cfg-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.cfg-head strong {
  font-size: 13.5px;
}
.seg-toggle {
  display: inline-flex;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--surface);
  padding: 2px;
  gap: 2px;
}
.seg-toggle button {
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--muted);
  background: transparent;
  border: 0;
  border-radius: 7px;
  padding: 6px 11px;
  cursor: pointer;
}
.seg-toggle button.active {
  background: var(--accent);
  color: #fff;
}
.cfg-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 10px;
}
.cfg-grid label {
  display: grid;
  gap: 4px;
  min-width: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--muted);
}
.cfg-grid input[type="text"],
.cfg-grid select {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  font: inherit;
  font-size: 13.5px;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 8px 10px;
  text-overflow: ellipsis;
}
.cfg-checks {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12.5px;
}
.cfg-checks label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  color: var(--text);
}
.cfg-checks input {
  accent-color: var(--accent);
}
.prov-preview {
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px dashed var(--accent-border);
  background: var(--surface);
  font-size: 12.5px;
  display: grid;
  gap: 6px;
}
.prov-preview ul {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 3px;
  color: var(--text);
}
.prov-preview .prov-cost {
  color: var(--ok);
  font-weight: 600;
}
.sa-warn {
  margin: 0;
  padding: 8px 11px;
  border-radius: 8px;
  background: var(--warn-bg);
  color: var(--warn);
  font-size: 12.5px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 4px;
}
.btn {
  font: inherit;
  font-weight: 600;
  font-size: 14px;
  padding: 10px 18px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text);
  cursor: pointer;
}
.btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.btn.primary:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.acct-note {
  font-size: 12.5px;
  color: var(--muted);
}
.accepted-box {
  padding: 16px 18px;
  border-radius: 12px;
  border: 1.5px solid var(--ok);
  background: var(--ok-bg);
  display: grid;
  gap: 8px;
}
.accepted-box h2 {
  margin: 0;
  font-size: 16px;
  color: var(--ok);
}
.accepted-box p {
  margin: 0;
  font-size: 13.5px;
}
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--surface-2);
}
</style>
</head>
<body>
<main class="wrap" data-app-wizard="${escHtml(opts.appId)}">
  <header class="head">
    <div class="kicker">// New app setup</div>
    <h1>${escHtml(opts.title)}</h1>
    <p class="sub">${opts.description ? '“' + escHtml(opts.description) + '”' : 'Answer a few plain questions and Kriya will propose the simplest data layer and place to run your app.'}</p>
  </header>

  <section class="card" data-wizard-questions id="questions-card"></section>
  <section class="card" data-wizard-proposal id="proposal-card"></section>
</main>

<script>
const BOOT = ${safeJson(bootstrap)};
const STACK_MAP = Object.fromEntries(BOOT.stacks.map((s) => [s.id, s]));
// The server for AI agents is not free of the paid plan, whatever the app alone would cost.
if (BOOT.agentsWhy) Object.assign(STACK_MAP['web-firestore-auth'], { costPlan: 'Blaze (pay-as-you-go) once online', cost: { freeTier: 'Building and trying it: $0. Online, small use mostly stays within Google\u2019s free monthly amounts (2 million calls to the server for AI agents; the usual free amounts of Hosting and Firestore).', paid: 'Google\u2019s pay-as-you-go plan (Blaze) with a billing account is needed to go online. Above the free amounts Google charges for use. Set a budget alert first.' } });

const QUESTIONS = [
  {
    key: 'audience',
    legend: 'Who will use it?',
    options: [
      { value: 'only-me', label: 'Only me', hint: 'Personal tracker, calculator, or utility.' },
      { value: 'my-team', label: 'My team', hint: 'Private team over office LAN or Tailscale.' },
      { value: 'anyone', label: 'Anyone with a link', hint: 'Public web address or shared group link.' },
    ],
  },
  {
    key: 'data',
    legend: 'Does it keep data?',
    options: [
      { value: 'none', label: 'No saved data', hint: 'Slides, decks, calculators, interactive guides.' },
      { value: 'browser', label: 'Only on this device (browser storage)', hint: 'Saved in localStorage / IndexedDB — stays on this device.' },
      { value: 'shared', label: 'Shared / synced lists or collections', hint: 'Firestore + Google sign-in — serverless, no server cost.' },
      { value: 'relational', label: 'Relational / structured SQL (Postgres)', hint: 'Joins across entities, transactions, monthly reports.' },
    ],
  },
  {
    key: 'signIn',
    legend: 'Does anyone need to sign in?',
    options: [
      { value: 'no', label: 'No sign-in', hint: 'Open and use right away.' },
      { value: 'google', label: 'Yes — Google sign-in', hint: 'Per-user or group ownership via security rules.' },
      { value: 'roles', label: 'Yes — roles & invites', hint: 'Admin, staff, and outside users with SQL.' },
    ],
  },
  {
    key: 'offlineKriya',
    legend: 'Must it work when Kriya One is off?',
    options: [
      { value: false, label: 'No — fine inside Kriya One', hint: 'Runs on your machine whenever Kriya One is on.' },
      { value: true, label: 'Yes — even when Kriya One is off', hint: 'Hosted online so it is always reachable.' },
    ],
  },
  {
    key: 'device',
    legend: 'Where will you open it most?',
    options: [
      { value: 'phone', label: 'Phone (or phone & computer)', hint: 'Quick mobile access anywhere.' },
      { value: 'computer', label: 'Computer', hint: 'Desktop browser alongside Kriya One.' },
    ],
  },
];

if (BOOT.agentsWhy) QUESTIONS.splice(0, QUESTIONS.length, ...QUESTIONS.filter((q) => q.key !== 'data' && q.key !== 'signIn'));

const LABEL_MAP = Object.fromEntries(QUESTIONS.map((q) => [q.key, Object.fromEntries(q.options.map((o) => [String(o.value), o.label]))]));

function recommend(a) {
  if (BOOT.agentsWhy) return { recommended: STACK_MAP['web-firestore-auth'], alternatives: [], reason: BOOT.agentsWhy, pwaNote: '' };
  const needsStandalone = !!a.offlineKriya || a.device === 'phone';
  let recId = 'kriya-tool';
  let altIds = ['browser-only-hosting', 'canvas-page'];
  let reason = '';

  if (a.data === 'relational') {
    if (a.audience === 'my-team') {
      recId = 'kriya-host-team';
      altIds = ['kriya-tool', 'web-firestore-auth', 'cloud-run-sql'];
      reason = 'Needs relational SQL (joins, transactions, reporting) for your private team — a local Postgres app on your own machine via Kriya Host (T4 · coming soon) avoids any cloud bill. Today you can prototype as a Kriya tool (local SQLite) or Firestore + Google sign-in.';
    } else if (a.audience === 'only-me' && !a.offlineKriya) {
      recId = 'kriya-tool-postgres';
      altIds = ['kriya-tool', 'cloud-run-sql', 'web-firestore-auth'];
      reason = 'Needs relational/structured SQL (joins across entities, transactions, reporting/aggregations, strict schemas) for personal use — a Kriya tool with its own isolated Postgres (T3) keeps $0 cloud bill and avoids paying for an always-on cloud instance. Today: start with a local Kriya tool (SQLite).';
    } else {
      recId = 'cloud-run-sql';
      altIds = ['kriya-tool', 'web-firestore-auth', 'kriya-tool-postgres'];
      reason = 'Needs relational/structured SQL (joins across many entities, transactions, monthly reports/aggregations, strict schemas) reachable online — Cloud Run + Cloud SQL (Postgres) (T5 · coming soon) is the right stack, though an always-on database instance costs money on Blaze. Today: start with a local Kriya tool (SQLite, $0) or Firestore + Google sign-in (serverless, $0 on Spark).';
    }
  } else if (a.audience === 'my-team') {
    recId = 'kriya-host-team';
    altIds = ['web-firestore-auth', 'kriya-tool', 'browser-only-hosting'];
    reason = 'Only your private team uses it — running on your own machine over LAN or Tailscale (T4 · coming soon) avoids cloud bills and public exposure. To start today, pick Web app + Firestore + Google sign-in (T2, serverless, no server instance cost) or a Kriya tool.';
  } else if (a.signIn === 'roles') {
    recId = 'cloud-run-sql';
    altIds = ['web-firestore-auth', 'kriya-tool'];
    reason = 'Multi-user apps with admin, staff, and outside roles plus SQL need Cloud Run + Cloud SQL (Postgres) on the Blaze plan (T5 · coming soon — an always-on instance costs money). To start today, pick Web app + Firestore + Google sign-in (T2, serverless with security rules) or a Kriya tool.';
  } else if (a.audience === 'only-me') {
    if (a.signIn === 'google' || (a.data === 'shared' && needsStandalone)) {
      recId = 'web-firestore-auth';
      altIds = ['browser-only-hosting', 'kriya-tool'];
      reason = 'Your data needs to sync across devices or stay reachable when Kriya One is off — Cloud Firestore + Firebase Auth (Google sign-in) on Firebase Hosting is serverless with NO server instance cost and free Spark quotas for small use.';
    } else if (a.data === 'browser' && needsStandalone) {
      recId = 'browser-only-hosting';
      altIds = ['kriya-tool', 'web-firestore-auth'];
      reason = 'Only you use it on your phone (or when Kriya One is off), with data saved right in your browser (localStorage / IndexedDB) and no sign-in — a browser-only web app hosted free on Firebase Hosting is serverless with no server instance cost. You can also keep it as a personal Kriya tool.';
    } else if (a.data === 'none' && needsStandalone) {
      recId = 'static-hosting';
      altIds = ['kriya-tool', 'canvas-page'];
      reason = 'No saved data, and you want to open it on your phone or when Kriya One is off — a static web app hosted free on Firebase Hosting (no server instance cost) opens anywhere with a link.';
    } else {
      recId = 'kriya-tool';
      altIds = a.data === 'none' ? ['canvas-page', 'static-hosting'] : ['browser-only-hosting', 'web-firestore-auth', 'canvas-page'];
      reason = 'Only you use it on your computer while Kriya One is running — keeping it as a personal Kriya tool inside Kriya One gives you automatic backups, private local data, and $0 cloud cost.';
    }
  } else {
    if (a.signIn === 'google' || a.data === 'shared') {
      recId = 'web-firestore-auth';
      altIds = ['browser-only-hosting', 'static-hosting', 'kriya-tool'];
      reason = 'Multi-user / shared data with lists or collections, simple queries, and per-user / group ownership via security rules — Cloud Firestore + Firebase Auth (Google sign-in) on Firebase Hosting is serverless, has NO server instance cost, and runs on free Spark quotas for small use.';
    } else if (a.data === 'browser') {
      recId = 'browser-only-hosting';
      altIds = ['web-firestore-auth', 'kriya-tool'];
      reason = 'Anyone with the link can open it, and each person’s data stays privately in their own browser (localStorage / IndexedDB) — hosted free on Firebase Hosting with no server instance cost or database setup.';
    } else {
      recId = 'static-hosting';
      altIds = ['browser-only-hosting', 'kriya-tool', 'canvas-page'];
      reason = 'Anyone with the link can open it and it saves no data — Firebase Hosting on the free Spark plan (no server instance cost) gives you fast HTTPS, preview links, and one-click rollback.';
    }
  }
  const pwaNote = (recId === 'browser-only-hosting' || recId === 'static-hosting') && (BOOT.pwa || BOOT.offlineCapable)
    ? 'Installable (PWA) + works offline: include a web app manifest (manifest.webmanifest) and a service worker (sw.js) so it installs on the home screen and works offline.'
    : '';
  return {
    recommended: STACK_MAP[recId],
    alternatives: altIds.map((id) => STACK_MAP[id]).filter(Boolean),
    reason: pwaNote ? reason + ' ' + pwaNote : reason,
    pwaNote,
  };
}

function defaultNewProjectId(slug) {
  let base = String(slug || 'my-app')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!/^[a-z]/.test(base)) base = 'app-' + (base || 'project');
  if (base.length < 6) base = (base + '-app').slice(0, 30);
  if (base.length < 6) base = (base + '-01').slice(0, 30);
  return base.slice(0, 30).replace(/-+$/g, '');
}

function sitesForProject(pid) {
  const found = (BOOT.projects || []).find((p) => p.projectId === pid);
  return found && Array.isArray(found.sites) ? found.sites : [];
}

function defaultExistingSite(pid) {
  const sites = sitesForProject(pid);
  if (sites.length > 0) {
    const def = sites.find((s) => s.type === 'DEFAULT_SITE') || sites[0];
    return def.siteId;
  }
  return pid || '';
}

let answers = { ...BOOT.initialAnswers };
let overrideStackId = null;
let showAllQuestions = Object.keys(BOOT.inferred || {}).length === 0;
let projectMode = (!BOOT.defaultProjectId && (!BOOT.projects || BOOT.projects.length === 0) && BOOT.providerMode === 'oauth') ? 'create' : 'existing';
let projectId = BOOT.defaultProjectId || ((BOOT.projects && BOOT.projects[0]) ? BOOT.projects[0].projectId : '');
let siteMode = 'existing-site';
let siteId = defaultExistingSite(projectId);
let newProjectId = defaultNewProjectId(BOOT.appId);
let newDisplayName = String(BOOT.title || BOOT.appId).slice(0, 30);
let newSiteId = newProjectId;
let newSiteTouched = false;
let firestoreLocation = 'asia-south1';
let optCreateWebApp = true;
let optEnableFirestore = null; // null = follow stack tier (true for T2)
let optEnableAuth = null; // null = follow stack tier (true for T2)
let accepted = null;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function renderQuestions() {
  const card = document.getElementById('questions-card');
  const inferredKeys = Object.keys(BOOT.inferred || {});
  const visibleQuestions = showAllQuestions
    ? QUESTIONS
    : QUESTIONS.filter((q) => BOOT.remainingQuestions.includes(q.key));

  card.innerHTML = '';

  if (inferredKeys.length > 0 || BOOT.pwa || BOOT.offlineCapable || Object.keys(BOOT.conflicts || {}).length > 0) {
    const inf = document.createElement('div');
    inf.className = 'inferred-box';
    inf.dataset.wizardInferred = '';
    const pills = inferredKeys.map((k) => {
      const val = LABEL_MAP[k]?.[String(answers[k])] ?? String(answers[k]);
      return '<span class="chip info" data-inferred-key="' + esc(k) + '">' + esc(val) + '</span>';
    }).join('') + ((BOOT.pwa || BOOT.offlineCapable) ? '<span class="chip ok" data-inferred-feature="pwa">Installable (PWA) + works offline</span>' : '');
    inf.innerHTML =
      '<div class="inferred-head">' +
        '<strong>Understood from your description</strong>' +
        '<button type="button" class="link-btn" data-act="wizard-show-all">' +
          (showAllQuestions ? 'Show only remaining questions' : 'Edit all answers') +
        '</button>' +
      '</div>' +
      (pills ? '<div class="inferred-pills">' + pills + '</div>' : '') +
      (BOOT.dataLayerWhy ? '<p class="inferred-why">' + esc(BOOT.dataLayerWhy) + '</p>' : '');
    inf.querySelector('[data-act="wizard-show-all"]').addEventListener('click', () => {
      showAllQuestions = !showAllQuestions;
      renderQuestions();
    });
    card.appendChild(inf);
  }

  const title = document.createElement('h2');
  title.className = 'sec-title';
  if (visibleQuestions.length === 0) {
    title.textContent = '1. All questions inferred — review the proposal below';
    card.appendChild(title);
    return;
  }
  title.textContent = inferredKeys.length > 0 && !showAllQuestions
    ? '1. Just ' + (visibleQuestions.length === 1 ? 'one quick question' : visibleQuestions.length + ' quick questions') + ' to finish'
    : '1. Quick questions';
  card.appendChild(title);

  const list = document.createElement('div');
  list.className = 'q-list';
  for (const q of visibleQuestions) {
    const fs = document.createElement('fieldset');
    fs.className = 'q';
    fs.dataset.question = q.key;
    const leg = document.createElement('legend');
    leg.textContent = q.legend;
    fs.appendChild(leg);
    if (BOOT.conflicts && BOOT.conflicts[q.key]) {
      const cn = document.createElement('p');
      cn.className = 'conflict-note';
      cn.dataset.questionConflict = q.key;
      cn.textContent = BOOT.conflicts[q.key];
      fs.appendChild(cn);
    }
    const grid = document.createElement('div');
    grid.className = 'opts';
    for (const o of q.options) {
      const checked = answers[q.key] === o.value;
      const lbl = document.createElement('label');
      lbl.className = 'opt' + (checked ? ' active' : '');
      const inp = document.createElement('input');
      inp.type = 'radio';
      inp.name = q.key;
      inp.value = String(o.value);
      inp.checked = checked;
      inp.addEventListener('change', () => {
        answers[q.key] = o.value;
        overrideStackId = null;
        accepted = null;
        renderAll();
      });
      const box = document.createElement('span');
      box.className = 'lbl';
      box.innerHTML = '<b>' + esc(o.label) + '</b><span>' + esc(o.hint) + '</span>';
      lbl.append(inp, box);
      grid.appendChild(lbl);
    }
    fs.appendChild(grid);
    list.appendChild(fs);
  }
  card.appendChild(list);
}

function buildProvisionPreviewHtml(chosen) {
  const isT2 = chosen.tier === 'T2';
  const useFs = optEnableFirestore !== null ? optEnableFirestore : isT2;
  const useAuth = optEnableAuth !== null ? optEnableAuth : isT2;
  const pid = newProjectId || defaultNewProjectId(BOOT.appId);
  const sid = newSiteId || pid;
  const items = [
    '<li>GCP &amp; Firebase project: <code>' + esc(pid) + '</code> (“' + esc(newDisplayName || BOOT.title) + '”)</li>',
    '<li>Firebase Hosting site: <code>https://' + esc(sid) + '.web.app</code></li>',
  ];
  if (optCreateWebApp) items.push('<li>Firebase Web App + public SDK config (saved to <code>app.json</code>)</li>');
  if (useFs) items.push('<li>Cloud Firestore <code>(default)</code> database in <code>' + esc(firestoreLocation) + '</code> (Native mode)</li>');
  if (useAuth) items.push('<li>Firebase Authentication initialized (Google Sign-In · 1-click Console toggle after)</li>');
  return (
    '<strong>One-click provisioning plan (runs after your approval card)</strong>' +
    '<ul>' + items.join('') + '</ul>' +
    '<div class="prov-cost">Estimated cost: Free Spark tier ($0/month — no credit card required)' + (BOOT.agentsWhy ? '. The server for AI agents comes later and needs the pay-as-you-go plan.' : '') + '</div>'
  );
}

function renderProposal() {
  const card = document.getElementById('proposal-card');
  const prop = recommend(answers);
  const chosen = (overrideStackId && STACK_MAP[overrideStackId]) || prop.recommended;
  const isOverridden = chosen.id !== prop.recommended.id;
  const isT2 = chosen.tier === 'T2';
  const useFs = optEnableFirestore !== null ? optEnableFirestore : isT2;
  const useAuth = optEnableAuth !== null ? optEnableAuth : isT2;

  const choices = [prop.recommended, ...prop.alternatives].filter((s, idx, arr) => arr.findIndex((x) => x.id === s.id) === idx);
  if (!choices.some((s) => s.id === chosen.id)) choices.push(chosen);

  const costHtml =
    '<div class="cost-box" data-proposal-cost>' +
      '<strong>What it costs · ' + esc(chosen.costPlan) + '</strong>' +
      '<div class="cost-grid">' +
        '<div class="cost-cell"><b>Free tier</b><p>' + esc(chosen.cost.freeTier) + '</p></div>' +
        '<div class="cost-cell"><b>Paid / scaling</b><p>' + esc(chosen.cost.paid) + '</p></div>' +
      '</div>' +
    '</div>';

  let publishFields = '';
  if (chosen.publishable) {
    const projects = BOOT.projects || [];
    const projSites = sitesForProject(projectId);

    const toggleHtml =
      '<div class="cfg-head">' +
        '<strong>Firebase project &amp; Hosting target</strong>' +
        '<div class="seg-toggle" data-project-mode-toggle role="group" aria-label="Firebase project mode">' +
          '<button type="button" data-act="project-mode-existing" class="' + (projectMode === 'existing' ? 'active' : '') + '" aria-pressed="' + (projectMode === 'existing') + '">Use existing project</button>' +
          '<button type="button" data-act="project-mode-create" class="' + (projectMode === 'create' ? 'active' : '') + '" aria-pressed="' + (projectMode === 'create') + '">Create new Firebase project</button>' +
        '</div>' +
      '</div>';

    if (projectMode === 'existing') {
      const projectSelectHtml = projects.length > 0
        ? '<label>Connected Firebase project<select id="wiz-project-select">' +
            projects.map((p) =>
              '<option value="' + esc(p.projectId) + '"' + (p.projectId === projectId ? ' selected' : '') + '>' +
                esc(p.displayName && p.displayName !== p.projectId ? p.displayName + ' (' + p.projectId + ')' : p.projectId) +
              '</option>'
            ).join('') +
            '<option value="__custom__"' + (!projects.some((p) => p.projectId === projectId) ? ' selected' : '') + '>Other project ID…</option>' +
          '</select></label>'
        : '';

      const siteOptions = [];
      if (projSites.length > 0) {
        for (const s of projSites) {
          siteOptions.push(
            '<option value="' + esc(s.siteId) + '"' + (siteMode === 'existing-site' && siteId === s.siteId ? ' selected' : '') + '>' +
              esc(s.siteId + (s.type === 'DEFAULT_SITE' ? ' (project default)' : '')) +
            '</option>'
          );
        }
      } else if (projectId) {
        siteOptions.push(
          '<option value="' + esc(projectId) + '"' + (siteMode === 'existing-site' && siteId === projectId ? ' selected' : '') + '>' +
            esc(projectId + ' (project default site)') +
          '</option>'
        );
      }
      siteOptions.push(
        '<option value="__create__"' + (siteMode === 'create-site' ? ' selected' : '') + '>+ Create new Hosting site (' + esc(BOOT.appId) + ')</option>'
      );

      publishFields =
        '<div class="cfg-box" data-proposal-config data-project-mode="existing">' +
          toggleHtml +
          '<div class="cfg-grid">' +
            projectSelectHtml +
            '<label>Firebase project ID<input type="text" id="wiz-project" value="' + esc(projectId) + '" placeholder="my-firebase-project" autocomplete="off"></label>' +
            '<label>Hosting site<select id="wiz-site-select">' + siteOptions.join('') + '</select></label>' +
            '<label>' + (siteMode === 'create-site' ? 'New Hosting site ID (will be created)' : 'Hosting site ID') +
              '<input type="text" id="wiz-site" value="' + esc(siteId) + '" placeholder="' + esc(projectId || BOOT.appId) + '" autocomplete="off"></label>' +
          '</div>' +
        '</div>';
    } else {
      const saWarn = BOOT.providerMode === 'service-account'
        ? '<p class="sa-warn" data-sa-oauth-warn>Signed in with a single-project Service Account key. Creating a new top-level Firebase project requires Google OAuth (“Sign in with Google” in Settings → Accounts → Firebase).</p>'
        : '';
      const regions = (BOOT.firestoreLocations || [{ id: 'asia-south1', label: 'Mumbai (asia-south1)' }]).map((loc) =>
        '<option value="' + esc(loc.id) + '"' + (loc.id === firestoreLocation ? ' selected' : '') + '>' + esc(loc.label) + '</option>'
      ).join('');
      publishFields =
        '<div class="cfg-box" data-proposal-config data-project-mode="create">' +
          toggleHtml +
          saWarn +
          '<div class="cfg-grid" data-create-project-form>' +
            '<label>New Project ID (6–30 chars)<input type="text" id="wiz-new-project" value="' + esc(newProjectId) + '" placeholder="' + esc(defaultNewProjectId(BOOT.appId)) + '" autocomplete="off"></label>' +
            '<label>Display Name<input type="text" id="wiz-new-display-name" value="' + esc(newDisplayName) + '" placeholder="' + esc(BOOT.title) + '" autocomplete="off"></label>' +
            '<label>Hosting site ID<input type="text" id="wiz-new-site" value="' + esc(newSiteId) + '" placeholder="' + esc(newProjectId) + '" autocomplete="off"></label>' +
            '<label>Firestore region<select id="wiz-firestore-region">' + regions + '</select></label>' +
          '</div>' +
          '<div class="cfg-checks">' +
            '<label><input type="checkbox" id="wiz-opt-webapp"' + (optCreateWebApp ? ' checked' : '') + '> Web App + SDK config</label>' +
            '<label><input type="checkbox" id="wiz-opt-firestore"' + (useFs ? ' checked' : '') + '> Cloud Firestore database</label>' +
            '<label><input type="checkbox" id="wiz-opt-auth"' + (useAuth ? ' checked' : '') + '> Firebase Auth (Google Sign-In)</label>' +
          '</div>' +
          '<div class="prov-preview" data-provision-preview id="wiz-prov-preview">' + buildProvisionPreviewHtml(chosen) + '</div>' +
        '</div>';
    }
  }

  const acctLine = chosen.publishable
    ? (BOOT.providerConnected
        ? 'Firebase / Google Cloud signed in as ' + esc(BOOT.providerAccount || 'connected') + '.'
        : 'You can sign in to Firebase / Google Cloud anytime under Settings → Accounts.')
    : 'Runs locally — no cloud account or Publish panel needed.';

  const acceptedBanner = accepted
    ? '<div class="accepted-box" data-wizard-accepted>' +
      '<h2>Setup saved — workspace ready &amp; proceeding</h2>' +
      '<p><strong>' + esc(BOOT.title) + '</strong> (<code>' + esc(BOOT.appId) + '</code>) will be built as <strong>' + esc(chosen.name) + '</strong>' +
        (accepted.projectMode === 'create'
          ? ' in new Firebase project <code>' + esc(accepted.projectId) + '</code> (<code>https://' + esc(accepted.siteId) + '.web.app</code>).'
          : accepted.projectId
            ? ' targeting <code>' + esc(accepted.projectId) + '</code> / site <code>' + esc(accepted.siteId) + '</code>.'
            : '.') +
      '</p>' +
      '<p>Kriya created the workspace folder with <code>app.json</code> and notified the assistant in chat.</p>' +
      '</div>'
    : '';

  const showPwaFeature = (chosen.id === 'browser-only-hosting' || chosen.id === 'static-hosting') && (BOOT.pwa || BOOT.offlineCapable);
  const pwaFactHtml = showPwaFeature
    ? '<dt>Offline &amp; install</dt><dd data-proposal-pwa>Installable (PWA) + works offline — includes a web app manifest (<code>manifest.webmanifest</code>) and service worker (<code>sw.js</code>) for home-screen install and offline use.</dd>'
    : '';

  card.innerHTML =
    '<div class="sec-title"><span>2. Proposed stack &amp; where it runs</span>' +
    '<div class="chips">' +
      (isOverridden ? '<span class="chip info">Custom pick</span>' : '<span class="chip info">Recommended</span>') +
      (chosen.status === 'ready' ? '<span class="chip ok">Ready now</span>' : '<span class="chip warn">Coming soon</span>') +
      (chosen.tier ? '<span class="chip">' + esc(chosen.tier) + '</span>' : '') +
      (showPwaFeature ? '<span class="chip ok" data-proposal-pwa-chip>Installable (PWA) + works offline</span>' : '') +
    '</div></div>' +
    '<div class="prop-hero' + (chosen.status === 'coming' ? ' coming' : '') + '" data-proposed-stack="' + esc(chosen.id) + '">' +
      '<h2 data-proposal-title>' + esc(chosen.name) + '</h2>' +
      '<p class="prop-reason" data-proposal-reason><strong>Why:</strong> ' + esc(isOverridden ? chosen.summary : prop.reason) + '</p>' +
      '<dl class="prop-facts">' +
        '<dt>Where it runs</dt><dd data-proposal-where>' + esc(chosen.whereItRuns) + '</dd>' +
        '<dt>Data layer</dt><dd data-proposal-storage>' + esc(chosen.storage) + '</dd>' +
        pwaFactHtml +
      '</dl>' +
    '</div>' +
    costHtml +
    '<div class="alts" data-wizard-alternatives>' +
      '<div class="alts-head">Accept this proposal or choose an alternative:</div>' +
      '<div class="alt-grid">' +
        choices.map((s) =>
          '<button type="button" class="alt' + (s.id === chosen.id ? ' selected' : '') + '" data-stack-choice="' + esc(s.id) + '">' +
            '<b>' + esc(s.id === prop.recommended.id ? s.name + ' (Recommended)' : s.altLabel) + '</b>' +
            '<span>' + esc(s.costPlan + ' · ' + s.whereItRuns) + '</span>' +
          '</button>'
        ).join('') +
      '</div>' +
    '</div>' +
    publishFields +
    acceptedBanner +
    '<div class="actions">' +
      '<span class="acct-note">' + acctLine + '</span>' +
      '<button type="button" class="btn primary" data-act="wizard-accept"' + (chosen.status !== 'ready' ? ' disabled' : '') + '>' +
        (accepted ? 'Update choice' : chosen.status === 'ready' ? 'Accept & start building' : 'Choose a ready option above') +
      '</button>' +
    '</div>';

  card.querySelectorAll('button[data-stack-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      overrideStackId = btn.dataset.stackChoice;
      accepted = null;
      renderProposal();
    });
  });

  const btnExist = card.querySelector('[data-act="project-mode-existing"]');
  if (btnExist) btnExist.addEventListener('click', () => { projectMode = 'existing'; accepted = null; renderProposal(); });
  const btnCreate = card.querySelector('[data-act="project-mode-create"]');
  if (btnCreate) btnCreate.addEventListener('click', () => { projectMode = 'create'; accepted = null; renderProposal(); });

  const pSel = card.querySelector('#wiz-project-select');
  if (pSel) {
    pSel.addEventListener('change', (e) => {
      const val = e.target.value;
      if (val !== '__custom__') {
        projectId = val;
        siteMode = 'existing-site';
        siteId = defaultExistingSite(projectId);
        renderProposal();
      }
    });
  }
  const pInp = card.querySelector('#wiz-project');
  if (pInp) {
    pInp.addEventListener('input', (e) => {
      const prevProj = projectId;
      projectId = e.target.value.trim();
      if (siteMode === 'existing-site' && (!siteId || siteId === prevProj)) {
        siteId = defaultExistingSite(projectId);
        const sInpEl = card.querySelector('#wiz-site');
        if (sInpEl) sInpEl.value = siteId;
      }
    });
  }
  const sSel = card.querySelector('#wiz-site-select');
  if (sSel) {
    sSel.addEventListener('change', (e) => {
      const val = e.target.value;
      if (val === '__create__') {
        siteMode = 'create-site';
        siteId = BOOT.appId;
      } else {
        siteMode = 'existing-site';
        siteId = val;
      }
      renderProposal();
    });
  }
  const sInp = card.querySelector('#wiz-site');
  if (sInp) sInp.addEventListener('input', (e) => { siteId = e.target.value.trim(); });

  const refreshPreview = () => {
    const pv = card.querySelector('#wiz-prov-preview');
    if (pv) pv.innerHTML = buildProvisionPreviewHtml(chosen);
  };
  const npInp = card.querySelector('#wiz-new-project');
  if (npInp) {
    npInp.addEventListener('input', (e) => {
      newProjectId = e.target.value.trim().toLowerCase();
      if (!newSiteTouched) {
        newSiteId = newProjectId;
        const nsEl = card.querySelector('#wiz-new-site');
        if (nsEl) nsEl.value = newSiteId;
      }
      refreshPreview();
    });
  }
  const ndInp = card.querySelector('#wiz-new-display-name');
  if (ndInp) ndInp.addEventListener('input', (e) => { newDisplayName = e.target.value.trim(); refreshPreview(); });
  const nsInp = card.querySelector('#wiz-new-site');
  if (nsInp) nsInp.addEventListener('input', (e) => { newSiteTouched = true; newSiteId = e.target.value.trim().toLowerCase(); refreshPreview(); });
  const regSel = card.querySelector('#wiz-firestore-region');
  if (regSel) regSel.addEventListener('change', (e) => { firestoreLocation = e.target.value; refreshPreview(); });
  const chkWeb = card.querySelector('#wiz-opt-webapp');
  if (chkWeb) chkWeb.addEventListener('change', (e) => { optCreateWebApp = e.target.checked; refreshPreview(); });
  const chkFs = card.querySelector('#wiz-opt-firestore');
  if (chkFs) chkFs.addEventListener('change', (e) => { optEnableFirestore = e.target.checked; refreshPreview(); });
  const chkAuth = card.querySelector('#wiz-opt-auth');
  if (chkAuth) chkAuth.addEventListener('change', (e) => { optEnableAuth = e.target.checked; refreshPreview(); });

  const acceptBtn = card.querySelector('[data-act="wizard-accept"]');
  if (acceptBtn) {
    acceptBtn.addEventListener('click', async () => {
      if (chosen.status !== 'ready') return;
      acceptBtn.disabled = true;
      const isCreate = chosen.publishable && projectMode === 'create';
      const finalProjectId = chosen.publishable ? (isCreate ? (newProjectId || defaultNewProjectId(BOOT.appId)) : projectId) : '';
      const finalSiteId = chosen.publishable
        ? (isCreate ? (newSiteId || finalProjectId) : (siteId || defaultExistingSite(finalProjectId)))
        : '';
      const createSiteFlag = chosen.publishable && (isCreate || siteMode === 'create-site');
      const finalEnableFs = isCreate ? useFs : false;
      const finalEnableAuth = isCreate ? useAuth : false;
      const finalCreateWebApp = isCreate ? optCreateWebApp : false;
      const finalAuthProviders = finalEnableAuth ? ['google'] : [];
      const payload = {
        kind: 'app-wizard',
        phase: 'accepted',
        appId: BOOT.appId,
        title: BOOT.title,
        answers: { ...answers },
        proposedStack: prop.recommended.id,
        chosenStack: chosen.id,
        pwa: showPwaFeature,
        projectMode: chosen.publishable ? projectMode : 'existing',
        projectId: finalProjectId,
        displayName: isCreate ? (newDisplayName || BOOT.title) : BOOT.title,
        siteId: finalSiteId,
        createSite: createSiteFlag,
        enableFirestore: finalEnableFs,
        firestoreLocation: firestoreLocation,
        createWebApp: finalCreateWebApp,
        enableAuth: finalEnableAuth,
        authProviders: finalAuthProviders,
        acceptedAt: new Date().toISOString(),
      };
      accepted = payload;
      try {
        if (window.UPA) {
          await window.UPA.setState(payload);
          let msg = 'App setup accepted for "' + BOOT.title + '" (app_id: ' + BOOT.appId + '): ' + chosen.name +
            (chosen.publishable ? ' [' + (chosen.tier || 'T1') + ', publishable]' : ' [local, no publish panel]') +
            (showPwaFeature ? ' — installable (PWA) + works offline (include manifest.webmanifest + service worker sw.js)' : '');
          if (isCreate) {
            msg += '. User chose to CREATE a new Firebase project "' + finalProjectId + '" (display_name: "' + (newDisplayName || BOOT.title) + '", site_id: "' + finalSiteId + '"' +
              (finalEnableFs ? ', Firestore in ' + firestoreLocation : '') +
              (finalEnableAuth ? ', Auth: Google Sign-In' : '') +
              '). Call publish_create_project to get approval and provision the project/resources first, then build using the returned webConfig, run publish_plan → publish_preview → publish_deploy, and return https://' + finalSiteId + '.web.app.';
          } else if (createSiteFlag && finalProjectId) {
            msg += '. Target existing Firebase project "' + finalProjectId + '" and create new Hosting site "' + finalSiteId + '". Proceed to build and publish.';
          } else {
            msg += '. Proceed to build it.';
          }
          if (BOOT.agentsWhy) msg += ' AI agents use it too: write agents/verbs.mjs (agents/README.md in its folder).';
          await window.UPA.send(msg, { data: payload }).catch(() => {});
        }
      } catch (err) {
        console.error('wizard accept failed:', err);
      }
      renderProposal();
    });
  }
}

function renderAll() {
  renderQuestions();
  renderProposal();
}

renderAll();
if (window.UPA) {
  window.UPA.onState((st) => {
    if (st && st.phase === 'accepted' && st.chosenStack) {
      if (st.answers) answers = { ...answers, ...st.answers };
      overrideStackId = st.chosenStack;
      if (st.projectMode === 'create' || st.projectMode === 'existing') projectMode = st.projectMode;
      if (typeof st.projectId === 'string') {
        if (projectMode === 'create') newProjectId = st.projectId;
        else projectId = st.projectId;
      }
      if (typeof st.siteId === 'string') {
        if (projectMode === 'create') newSiteId = st.siteId;
        else siteId = st.siteId;
      }
      if (typeof st.firestoreLocation === 'string') firestoreLocation = st.firestoreLocation;
      accepted = st;
      renderAll();
    }
  });
}
</script>
</body>
</html>`;
}
