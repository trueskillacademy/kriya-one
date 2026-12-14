export function formatMb(bytes: number | null | undefined): string;
export function formatSpeed(bytesPerSec: number | null | undefined): string;
export function formatEta(etaSec: number | null | undefined): string;
export function formatProgressStats(item: Record<string, unknown> | null | undefined): {
  mbText: string;
  pctText: string;
  speedText: string;
  etaText: string;
  summary: string;
};
export function chipSummary(items: Record<string, unknown>[] | null | undefined): {
  state: 'active' | 'failed';
  label: string;
  count: number;
  failedCount: number;
} | null;
