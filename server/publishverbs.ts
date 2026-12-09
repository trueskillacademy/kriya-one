import { z } from 'zod';
import * as publish from './publish.ts';
import * as rules from './publishrules.ts';
import type { Verb } from './verbs.ts';

// PUB1 "Put it online" (per-app): MCP verbs for the master assistant (spread into VERBS in server/verbs.ts).
// Single flow: app_wizard (on canvas) → build (canvas-app skill) → publish_plan(app_id) → publish_preview(app_id)
// → publish_deploy(app_id, APPROVAL card) → publish_status(app_id) / publish_rollback(app_id).
// Credentials stay strictly server-side in .one/publish* (Settings → Accounts → Firebase / Google Cloud).

const masterOnly: ('master' | 'worker')[] = ['master'];

export const PUBLISH_VERBS: Record<string, Verb> = {
  app_wizard: {
    description:
      'Open the New App Wizard ON THE CANVAS starting from the user’s plain-English app description. ' +
      'First analyzes the description to infer the data layer (browser storage / serverless Firestore + Google sign-in with NO server instance cost / relational SQL Postgres) ' +
      'and asks ONLY the questions it cannot infer, then shows a proposal card with the chosen variant, why, free vs. paid costs, and alternatives so the user can accept or change before building.',
    input: {
      title: z.string().min(1).max(80).describe('Short name of the app the user asked to build (e.g. "Daily Calorie Counter")'),
      app_id: z.string().max(64).optional().describe('Optional lowercase slug (e.g. "calorie-counter"); derived from title if omitted'),
      description: z.string().max(400).optional().describe('The user’s description of the app in their own words — analyzed first to infer data layer and skip already-answered questions'),
      folder: z.string().max(4096).optional().describe('Optional target app folder if already created'),
      defaults: z
        .object({
          audience: z.enum(['only-me', 'my-team', 'anyone']).optional(),
          data: z.enum(['none', 'browser', 'shared', 'relational']).optional(),
          signIn: z.enum(['no', 'google', 'roles']).optional(),
          offlineKriya: z.boolean().optional(),
          device: z.enum(['phone', 'computer']).optional(),
        })
        .optional()
        .describe('Optional overrides on top of what was inferred from description'),
    },
    roles: masterOnly,
    run: (a) => publish.openAppWizard(a),
  },

  publish_guide: {
    description:
      'Programmatic description analysis, stack & cost lookup given the user’s app description and/or wizard answers. ' +
      'Prefer app_wizard to show the interactive wizard on the canvas when starting a new app; use publish_guide for cost limits, minimal IAM roles, or starter firestore.rules.',
    input: {
      description: z.string().max(400).optional().describe('Optional plain-English description of the app to analyze first'),
      audience: z.enum(['only-me', 'my-team', 'anyone', 'public', 'personal', 'team']).optional(),
      data: z.enum(['none', 'browser', 'shared', 'relational']).optional(),
      sign_in: z.enum(['no', 'google', 'roles']).optional(),
      offline_kriya: z.boolean().optional(),
      device: z.enum(['phone', 'computer']).optional(),
      keeps_data: z.enum(['no', 'yes-simple', 'yes-roles']).optional(),
    },
    roles: masterOnly,
    run: (a) => {
      const analysis = a.description ? rules.analyzeAppDescription(a.description) : undefined;
      const audience: rules.AppAudience =
        a.audience === 'my-team' || a.audience === 'team'
          ? 'my-team'
          : a.audience === 'anyone' || a.audience === 'public'
            ? 'anyone'
            : a.audience === 'only-me' || a.audience === 'personal'
              ? 'only-me'
              : analysis?.inferred.audience ?? 'only-me';
      const data: rules.AppDataMode =
        a.data ??
        (a.keeps_data === 'yes-simple' || a.keeps_data === 'yes-roles'
          ? 'shared'
          : a.keeps_data === 'no'
            ? 'none'
            : analysis?.inferred.data ?? 'browser');
      const signIn: rules.AppSignIn = a.sign_in ?? (a.keeps_data === 'yes-roles' ? 'roles' : analysis?.inferred.signIn ?? 'no');
      const proposal = rules.recommendAppStack(
        {
          audience,
          data,
          signIn,
          offlineKriya: a.offline_kriya ?? analysis?.inferred.offlineKriya ?? audience === 'anyone',
          device: a.device ?? analysis?.inferred.device ?? 'computer',
        },
        { description: a.description },
      );
      const isGroup = /flatmate|roommate|family|friends|group|split|shared/i.test(a.description ?? '');
      return {
        ok: true,
        ...proposal,
        tier: proposal.recommended.tier ? rules.tierById(proposal.recommended.tier) : null,
        starter_firestore_rules:
          proposal.recommended.tier === 'T2'
            ? rules.starterFirestoreRules(isGroup ? 'group-shared' : 'personal-docs')
            : undefined,
      };
    },
  },

  publish_plan: {
    description:
      'Scan a publishable app folder by app_id (reading its per-app app.json choices) and create a publish plan for Firebase Hosting (T1) or Hosting + Firestore + Google sign-in (T2). ' +
      'Refuses non-publishable personal Kriya tools, blocks secret files (.env, *.key, *.pem, service-account JSON), excludes app.json from public upload, and strictly validates firestore.rules for T2.',
    input: {
      app_id: z.string().max(64).optional().describe('Per-app ID (e.g. "calorie-counter") from app_wizard / app.json'),
      folder: z.string().max(4096).optional().describe('Absolute path of the app folder inside the workspace (optional if recorded on app_id)'),
      tier: z.enum(['T1', 'T2', 'T3', 'T4', 'T5']).optional().describe('Override target tier: T1 (Firebase Hosting) or T2 (Hosting + Firestore + Google sign-in)'),
      project_id: z.string().max(64).optional().describe('Override this app’s Firebase project ID'),
      site_id: z.string().max(80).optional().describe('Override this app’s Firebase Hosting site ID'),
      title: z.string().max(80).optional().describe('Human-friendly name for the app'),
      rules_file: z.string().max(4096).optional().describe('Optional path to firestore.rules inside the folder'),
      item_id: z.string().max(64).optional().describe('Canvas item ID showing this app (links the per-app Publish / Status panel and approval card)'),
      target: z.enum(['firebase', 'emulator']).optional().describe('Deploy target: "firebase" (default) or "emulator" (local Firebase Hosting emulator)'),
    },
    roles: masterOnly,
    run: (a) => publish.createPlan(a),
  },

  publish_preview: {
    description:
      'Deploy an app’s publish_plan to a temporary Firebase Hosting preview channel first (default 7-day expiry) so the user can check it before approving production. ' +
      'Set dry_run: true to test locally against the Firebase Hosting emulator without touching the cloud.',
    input: {
      plan_id: z.string().max(64).describe('plan_id returned by publish_plan'),
      app_id: z.string().max(64).optional().describe('Per-app ID matching the plan'),
      channel_id: z.string().max(36).optional().describe('Preview channel name (letters, digits, hyphens; never "live")'),
      expires: z.string().max(16).optional().describe('Preview channel expiry, e.g. "12h", "7d", "30d" (default 7d, max 30d)'),
      dry_run: z.boolean().optional().describe('true: test locally against the Firebase Hosting emulator instead of uploading to Firebase'),
      emulator_port: z.number().int().min(1024).max(65535).optional().describe('Optional local port for the Hosting emulator dry-run'),
    },
    roles: masterOnly,
    timeoutMs: 5 * 60_000,
    run: (a) => publish.runPreview(a),
  },

  publish_deploy: {
    description:
      'Publish a previewed app plan live to Firebase Hosting (or local Hosting emulator when target: "emulator"). ' +
      'ALWAYS opens an APPROVAL card naming app, project, site, tier, preview URL, exact files, and Firestore rules check. ' +
      'Nothing deploys until the user clicks Approve; end your turn after asking, then call again with plan_id and approval_id.',
    input: {
      plan_id: z.string().max(64).describe('plan_id returned by publish_plan (must be previewed first)'),
      app_id: z.string().max(64).optional().describe('Per-app ID matching the plan'),
      target: z.enum(['firebase', 'emulator']).optional().describe('"firebase" (default) or "emulator" (local Firebase Hosting emulator)'),
      emulator_port: z.number().int().min(1024).max(65535).optional().describe('Optional local port when target is "emulator"'),
      approval_id: z.string().max(64).optional().describe('Only on the second call after the user approves'),
    },
    roles: masterOnly,
    timeoutMs: 5 * 60_000,
    run: (a, caller) => publish.requestLiveDeploy(a, caller.session),
  },

  publish_status: {
    description:
      'Show per-app publish choices & status (from app.json / tool manifest): stack, tier, publishable flag, Firebase project/site, live URL, preview URL, last deploy, rules check, and Hosting release history, plus whether Settings → Accounts → Firebase / Google Cloud is signed in (never tokens).',
    input: {
      app_id: z.string().max(64).optional().describe('Per-app ID to inspect; omit to list all tracked apps'),
    },
    roles: masterOnly,
    run: (a) => {
      const provider = publish.accountView();
      if (a.app_id) {
        const app = publish.getApp(a.app_id);
        if (!app) throw new publish.PublishError(`No app found with app_id "${a.app_id}".`, 404);
        return { ok: true, provider, app, quotas: rules.SPARK_QUOTAS };
      }
      const v = publish.panelAppsView();
      return { ok: true, provider: v.provider, apps: v.apps, quotas: v.quotas };
    },
  },

  publish_rollback: {
    description:
      'Roll back a deployed app on Firebase Hosting to an earlier finalized release version. ' +
      'ALWAYS asks the user via an approval card first; end your turn after asking, then call again with approval_id (or the user can click Roll back in the app’s Publish / Status panel).',
    input: {
      app_id: z.string().max(64).optional().describe('Per-app ID from publish_status'),
      site_id: z.string().max(120).optional().describe('Fallback site ID when app_id is omitted'),
      version_name: z.string().max(240).optional().describe('Optional specific Hosting versionName to restore (defaults to previous release)'),
      approval_id: z.string().max(64).optional().describe('Only on the second call after user approval'),
    },
    roles: masterOnly,
    timeoutMs: 5 * 60_000,
    run: (a, caller) => publish.requestRollback(a, caller.session),
  },
};
