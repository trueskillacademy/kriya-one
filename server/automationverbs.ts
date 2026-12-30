import { z } from 'zod';
import * as auto from './automations.ts';
import type { Verb } from './verbs.ts';

// The automation_* verbs (automations.ts), spread into verbs.ts's VERBS.

const trigger = z
  .object({
    type: z.enum(['schedule', 'file', 'webhook', 'board', 'page', 'email', 'manual', 'calendar']),
    cron: z.string().optional().describe('schedule: raw cron (or use `when`)'),
    timezone: z.string().optional(),
    folder: z.string().optional().describe('file: the folder to watch, e.g. /shared/Inbox'),
    glob: z.string().optional().describe('file: e.g. *.pdf or **/*.csv (default *)'),
    event: z.enum(['assigned', 'moved', 'overdue']).optional().describe('board'),
    column: z.string().optional().describe('board moved: Inbox, To do, Doing, Review or Done'),
    assignee: z.string().optional().describe('board assigned: me (default), any, or a login or name'),
    url: z.string().optional().describe('page: the URL to watch'),
    selector: z.string().optional().describe('page: tag, #id, .class or [attr=value] of the element to watch'),
    match: z.string().optional().describe('page: a pattern; its first group (or match) is the value'),
    threshold_pct: z.number().optional().describe('page: fire only when the number moves this many % from the last time it fired'),
    interval_min: z.number().optional().describe('page / email: minutes between looks (default 15 / 10)'),
    from: z.string().optional().describe('email: sender contains'),
    subject: z.string().optional().describe('email: subject contains'),
    label: z.string().optional().describe('email: mailbox or Gmail label (default INBOX)'),
    opt_in: z.boolean().optional().describe('email: true only when the user agreed to the agent reading their mail'),
  })
  .passthrough();

const fields = {
  when: z.string().optional().describe('A schedule in plain words ("every weekday 10:00 IST", "every 15 minutes", "daily at 9am") or cron; the user\'s time zone unless named'),
  timezone: z.string().optional().describe('IANA zone, e.g. Asia/Kolkata (default: the user\'s)'),
  trigger: trigger.optional().describe('Any other trigger (leave out with `when`)'),
  condition: z
    .object({ path: z.string(), op: z.enum(['eq', 'ne', 'contains', 'matches', 'gt', 'gte', 'lt', 'lte', 'abs_gte']), value: z.union([z.string(), z.number()]) })
    .nullable()
    .optional()
    .describe('Run only when the trigger\'s payload passes, e.g. {path:"change_pct", op:"abs_gte", value:1}'),
  task: z.string().nullable().optional().describe('The job for the worker, with all the context it needs (it sees nothing else); null = only notify'),
  approach: z.string().optional(),
  verification: z.string().optional(),
  model: z.string().optional().describe('opus, fable, sonnet, haiku or a full id (default: the worker model)'),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  tools: z.array(z.string()).optional(),
  playbook_id: z.string().nullable().optional().describe('A scheduled web job: the site playbook (pb_…) the run follows'),
  playbook_inputs: z.record(z.string(), z.string()).optional(),
  canvas_title: z.string().optional().describe('The canvas item each run publishes a new version of (default: the name)'),
  notify: z.enum(['inbox', 'phone']).optional().describe('phone: the result should reach the user\'s phone'),
  missed: z.enum(['run_once', 'skip']).optional().describe('A schedule missed while the machine was off: run once at start (default) or skip'),
  retry: z.boolean().optional().describe('Retry a failed run once (default true)'),
  max_runtime_min: z.number().optional().describe('Stop a run after this long (default 30)'),
  max_cost_usd: z.number().nullable().optional().describe('Stop a run that costs more than this'),
  scope: z.enum(['personal', 'company']).optional(),
  button: z.enum(['a', 'b', 'c']).nullable().optional().describe('The clicker button (actions "Run automation A/B/C") that runs it'),
  phrases: z.array(z.string().max(120)).max(10).optional().describe('Exact spoken or typed phrases that run it, e.g. "stocks update"'),
  paused: z.boolean().optional(),
};

const id = { id: z.string().describe('The automation id (au_…) or name') };
const master: Verb['roles'] = ['master'];

export const AUTOMATION_VERBS: Record<string, Verb> = {
  automation_create: {
    description:
      'Make an automation: trigger (`when` for a schedule, else `trigger`) → optional condition → job (task, model, effort; or task null to only notify) → a new version of the same canvas item each run + "[automation <name> · done/failed/stopped]" in your inbox. ' +
      'Runs even when the user is offline. Example: name "Stocks vs gold", when "every weekday 10:00 IST", task "Compare these 10 stock prices with gold and chart them…".',
    input: { name: z.string().max(80), ...fields },
    roles: master,
    run: (a) => auto.createAutomation(a, 'agent'),
  },
  automation_list: {
    description: 'Your automations: trigger, next run, last result, cost, paused.',
    input: {},
    roles: master,
    run: () => ({ automations: auto.listAutomations().map(({ brief, triggerState, ...a }: any) => ({ ...a, task: brief?.task?.slice(0, 300) ?? null })) }),
  },
  automation_update: {
    description: 'Change an automation (only the fields given).',
    input: { ...id, name: z.string().max(80).optional(), ...fields },
    roles: master,
    run: ({ id: key, ...a }) => auto.updateAutomation(key, a),
  },
  automation_pause: { description: 'Pause an automation (no runs until resumed).', input: id, roles: master, run: (a) => auto.setPaused(a.id, true) },
  automation_resume: { description: 'Resume a paused automation.', input: id, roles: master, run: (a) => auto.setPaused(a.id, false) },
  automation_run_now: {
    description: 'Run an automation now (also when paused). Its result arrives in your inbox like a scheduled run.',
    input: { ...id, payload: z.record(z.string(), z.unknown()).optional().describe('Data for the job, as a trigger would give it') },
    roles: master,
    run: (a) => auto.runNow(a.id, 'manual', a.payload),
  },
  automation_delete: { description: 'Delete an automation (a run in flight is stopped; its canvas item stays).', input: id, roles: master, run: (a) => auto.deleteAutomation(a.id) },
  automation_history: {
    description: 'The latest runs of an automation: status, source, summary, cost, canvas version, errors.',
    input: { ...id, limit: z.number().min(1).max(100).optional() },
    roles: master,
    run: (a) => ({ runs: auto.history(a.id, a.limit ?? 20) }),
  },
  automation_approval: {
    description:
      'Inside an automation run only: ask the user to approve an outward-facing step (sending, posting, buying, submitting) before doing it. The run pauses and the user is told; end your turn, the decision (APPROVED / CHANGES REQUESTED / CANCELLED) arrives as your next message.',
    input: { title: z.string().max(200).describe('What to approve, e.g. "Email the report to the team"'), details: z.string().max(4000).optional() },
    roles: ['worker'],
    run: (a, c) => auto.requestRunApproval(c.workerId, a),
  },
};
