// CV2: Automatic Canvas Lifecycle Tagging (temporary | permanent | undecided).
// Pure, deterministic classifier + legacy fallback resolver so every canvas item has a clear lifecycle
// without destructively migrating older state.json files. User choices are always sticky (handled in canvas.ts).

export const CANVAS_LIFECYCLES = ['temporary', 'permanent', 'undecided'] as const;
export type CanvasLifecycle = (typeof CANVAS_LIFECYCLES)[number];
export type CanvasLifecycleSource = 'assistant' | 'auto' | 'user';

export interface LifecycleMeta {
  lifecycle: CanvasLifecycle;
  lifecycleSource: CanvasLifecycleSource;
  lifecycleReason: string;
}

export interface ClassifyInput {
  kind: 'page' | 'tool' | 'url';
  title?: string;
  tool?: string;
  backend?: boolean;
  hasAppJson?: boolean;
  isFile?: boolean;
  source?: string;
  url?: string;
  note?: string;
}

const LIFECYCLE_SET = new Set<string>(CANVAS_LIFECYCLES);

export function isCanvasLifecycle(v: unknown): v is CanvasLifecycle {
  return typeof v === 'string' && LIFECYCLE_SET.has(v);
}

// Built-in or well-known tools whose canvas views are one-off offers / job previews rather than standing apps.
const TEMPORARY_TOOLS = new Set(['file-downloader', 'narration-to-video']);

// Built-in standing tools that are always permanent unless the user says otherwise.
const PERMANENT_TOOLS = new Set([
  'vscode',
  'music-player',
  'web-browser',
  'android-device',
  'mail',
  'gmail',
  'desktop',
  'file-search',
  'task_board',
  'task-board',
]);

// Clearly ephemeral title signals (reviews, diffs, comparisons, drafts, previews, scouts, snapshots, wizards).
const TEMP_REVIEW_RE = /\b(review|diff|comparison|compare|vs\.?|red\s*team|audit|checklist|critique)\b/i;
const TEMP_DRAFT_RE = /\b(draft|preview|mock-?up|wireframe|prototype|scratch|temp|temporary|one-?off|sandbox|demo|wizard)\b/i;
const TEMP_REPORT_RE = /\b(daily\s+scout|scout|scan|snapshot|survey|report|digest|briefing|summary|debrief|release\s+notes|changelog|benchmark|experiment)\b/i;
const TEMP_MEDIA_RE = /\b(narration[- ]to[- ]video|video\s+preview|audio\s+preview|file[- ]downloader|download\s+offer|job\s+preview|job\s+output)\b/i;

// Unambiguous standing / living app title signals (checked after ephemeral title cues, so "Dashboard draft" stays temporary).
const PERM_TITLE_RE = /\b(tracker|backlog|dashboard|crm|kanban|planner|roadmap|ledger|inventory|catalog(?:ue)?|wiki|portal|control\s+panel|budget|command\s+center|mission\s+control|task\s+board)\b/i;

// Ephemeral source folder hints (single-file uploads, drafts, temporary folders, automation run outputs).
const AUTOMATION_OUT_RE = /(?:^|[\\/])automations[\\/][^\\/]+[\\/]output(?:[\\/]|$)/i;
const AUTOMATION_NOTE_RE = /·\s*run\s+[a-z0-9_-]+$/i;
const TEMP_PATH_RE = /(?:^|[\\/])(drafts|uploads|tmp|temp|previews|reviews|scouts|scans|snapshots)(?:[\\/]|$)/i;

/**
 * Deterministically classify a canvas item when the assistant omits `lifecycle`.
 * Returns `undecided` whenever signals aren't confident, honoring the user's choice.
 */
export function classifyCanvasLifecycle(input: ClassifyInput): { lifecycle: CanvasLifecycle; reason: string } {
  const title = (input.title ?? '').trim();
  const tool = (input.tool ?? '').trim().toLowerCase();
  const source = (input.source ?? '').trim();
  const url = (input.url ?? '').trim();
  const note = (input.note ?? '').trim();

  // 1. Tool items: one-off offer/job tools are temporary; standing / user tool apps are permanent.
  if (input.kind === 'tool') {
    if (TEMPORARY_TOOLS.has(tool)) return { lifecycle: 'temporary', reason: 'Auto-detected one-off tool view' };
    if (PERMANENT_TOOLS.has(tool)) return { lifecycle: 'permanent', reason: 'Auto-detected standing tool app' };
    return { lifecycle: 'permanent', reason: 'Auto-detected tool app' };
  }

  // 2. New App Wizard (ephemeral setup card shown before building the actual app — checked before built-in title cues like "Task board").
  if (/^new\s+app:\s*/i.test(title)) {
    return { lifecycle: 'temporary', reason: 'Auto-detected app setup wizard' };
  }

  // 3. Built-in standing URL views (e.g. Task board).
  if (url === '/ui/board.html' || /\btask\s+board\b/i.test(title)) {
    return { lifecycle: 'permanent', reason: 'Auto-detected built-in Task board' };
  }

  // 4. Automation run outputs (always ephemeral snapshots unless the user pins them).
  if (AUTOMATION_OUT_RE.test(source) || AUTOMATION_NOTE_RE.test(note)) {
    return { lifecycle: 'temporary', reason: 'Auto-detected automation output' };
  }

  // 5. Persistent canvas apps (start.sh backend or publishable app.json).
  if (input.backend) {
    return { lifecycle: 'permanent', reason: 'Auto-detected canvas app backend' };
  }
  if (input.hasAppJson) {
    return { lifecycle: 'permanent', reason: 'Auto-detected canvas app' };
  }

  // 6. Clearly ephemeral title signals (checked before permanent title words so "Backlog draft" / "Dashboard review" -> temporary).
  if (TEMP_MEDIA_RE.test(title)) {
    return { lifecycle: 'temporary', reason: 'Auto-detected media / download preview' };
  }
  if (TEMP_REVIEW_RE.test(title)) {
    return { lifecycle: 'temporary', reason: 'Auto-detected review / comparison' };
  }
  if (TEMP_DRAFT_RE.test(title)) {
    return { lifecycle: 'temporary', reason: 'Auto-detected draft / preview' };
  }
  if (TEMP_REPORT_RE.test(title)) {
    return { lifecycle: 'temporary', reason: 'Auto-detected snapshot / report' };
  }

  // 7. Single-file previews (images, PDFs, standalone HTML snapshots).
  if (input.isFile) {
    return { lifecycle: 'temporary', reason: 'Auto-detected single-file preview' };
  }

  // 8. Clearly permanent living trackers / backlogs / dashboards.
  if (PERM_TITLE_RE.test(title)) {
    return { lifecycle: 'permanent', reason: 'Auto-detected living tracker / dashboard' };
  }

  // 9. Ephemeral source folders (drafts/, uploads/, tmp/, previews/).
  if (source && TEMP_PATH_RE.test(source)) {
    return { lifecycle: 'temporary', reason: 'Auto-detected draft folder' };
  }

  // 10. Not confident -> leave as undecided for the user to pick.
  return { lifecycle: 'undecided', reason: 'Needs your choice' };
}

/**
 * Non-destructive read helper for any CanvasItem (including legacy state.json items missing `lifecycle`).
 * Legacy built-in tools/apps default to `permanent` (except temporary tools); other legacy items default to `undecided`.
 */
export function resolveItemLifecycle(item: {
  kind: 'page' | 'tool' | 'url';
  title?: string;
  tool?: string;
  versions?: { n?: number; backend?: boolean; url?: string }[];
  lifecycle?: CanvasLifecycle;
  lifecycleSource?: CanvasLifecycleSource;
  lifecycleReason?: string;
}): LifecycleMeta {
  if (isCanvasLifecycle(item.lifecycle)) {
    const source: CanvasLifecycleSource =
      item.lifecycleSource === 'user' || item.lifecycleSource === 'assistant' || item.lifecycleSource === 'auto'
        ? item.lifecycleSource
        : 'auto';
    const reason =
      typeof item.lifecycleReason === 'string' && item.lifecycleReason.trim()
        ? item.lifecycleReason.trim()
        : source === 'user'
          ? 'Set by you'
          : source === 'assistant'
            ? 'Marked by Kriya'
            : 'Auto-marked by Kriya';
    return { lifecycle: item.lifecycle, lifecycleSource: source, lifecycleReason: reason };
  }

  // Legacy item without stored lifecycle: never mutate on read.
  const latest = item.versions?.at(-1);
  if (item.kind === 'tool') {
    const tool = (item.tool ?? '').trim().toLowerCase();
    if (TEMPORARY_TOOLS.has(tool)) {
      return { lifecycle: 'temporary', lifecycleSource: 'auto', lifecycleReason: 'Auto-detected one-off tool view' };
    }
    return { lifecycle: 'permanent', lifecycleSource: 'auto', lifecycleReason: 'Auto-detected standing tool app' };
  }
  if (latest?.backend) {
    return { lifecycle: 'permanent', lifecycleSource: 'auto', lifecycleReason: 'Auto-detected canvas app backend' };
  }
  if (latest?.url === '/ui/board.html') {
    return { lifecycle: 'permanent', lifecycleSource: 'auto', lifecycleReason: 'Auto-detected built-in Task board' };
  }
  return { lifecycle: 'undecided', lifecycleSource: 'auto', lifecycleReason: 'Legacy canvas item' };
}
