export const RECENT_WINDOW_MS: number;
export const ENGINE_META: Record<'claude' | 'agy' | 'codex' | 'local', { label: string; vendor: string }>;
export const STATE_META: Record<'working' | 'asks' | 'stalled' | 'failed' | 'finished', { label: string; order: number }>;

export interface StripItem {
  id: string;
  kind: 'local' | 'host' | 'approval';
  name: string;
  engine: 'claude' | 'agy' | 'codex' | 'local';
  engineLine: string;
  machine: string;
  isHost: boolean;
  hostIcon: 'laptop' | 'server' | 'box';
  state: 'working' | 'asks' | 'stalled' | 'failed' | 'finished';
  summary: string;
  /** What it was asked, in one line. */
  task: string;
  /** The latest it said: its report when it ended, else its last progress note. */
  note: string;
  /** What it waits for (its question, your approval, a limit), or ''. */
  question: string;
  endedAt: string | null;
  createdAt: string;
  lastProgressAt: string;
  sortTs: number;
}

export function normalizeEngine(w: Record<string, unknown> | null | undefined): 'claude' | 'agy' | 'codex' | 'local';
export function normalizeState(w: Record<string, unknown> | null | undefined): 'working' | 'asks' | 'stalled' | 'failed' | 'finished';
export function formatElapsed(iso: string | null | undefined, now?: number): string;
export function formatRelative(iso: string | null | undefined, now?: number): string;
export function buildStripItems(input?: {
  workers?: Record<string, unknown>[];
  hostWorkers?: { workers?: Record<string, unknown>[]; approvals?: Record<string, unknown>[] };
  now?: number;
}): StripItem[];
export function stripCapacity(stripWidthPx: number, coarse?: boolean, narrow?: boolean): number;
