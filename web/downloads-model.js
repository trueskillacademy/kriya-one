// NAT-PROG1: pure formatting helpers for download progress (MB done/total, %, speed, ETA). No DOM.

const MB = 1024 * 1024;
const KB = 1024;

/** Format bytes as MB (1 decimal place, or 0 MB for zero). */
export function formatMb(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 MB';
  return `${(n / MB).toFixed(1)} MB`;
}

/** Format bytes/sec as MB/s or KB/s. */
export function formatSpeed(bytesPerSec) {
  const n = Number(bytesPerSec);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= MB) return `${(n / MB).toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(n / KB))} KB/s`;
}

/** Format remaining seconds as "18s left" or "2m 15s left". */
export function formatEta(etaSec) {
  const n = Number(etaSec);
  if (!Number.isFinite(n) || n < 0) return '';
  const sec = Math.round(n);
  if (sec <= 0) return 'almost done';
  if (sec < 60) return `${sec}s left`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${String(sec % 60).padStart(2, '0')}s left`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${String(min % 60).padStart(2, '0')}m left`;
}

/** Format a DownloadItem into display strings (MB done/total, %, speed, ETA, combined summary). */
export function formatProgressStats(item) {
  if (!item) return { mbText: '', pctText: '', speedText: '', etaText: '', summary: '' };
  const done = Number(item.bytesDone) || 0;
  const total = typeof item.bytesTotal === 'number' && item.bytesTotal > 0 ? item.bytesTotal : null;
  const mbText = total
    ? `${(done / MB).toFixed(1)} / ${(total / MB).toFixed(1)} MB`
    : done > 0
      ? formatMb(done)
      : '';
  const pctText = typeof item.pct === 'number' ? `${Math.max(0, Math.min(100, Math.round(item.pct)))}%` : '';
  const speedText = item.state === 'downloading' ? formatSpeed(item.bytesPerSec) : '';
  const etaText = item.state === 'downloading' && item.etaSec != null ? formatEta(item.etaSec) : '';
  const summary = [mbText, pctText, speedText, etaText].filter(Boolean).join(' · ');
  return { mbText, pctText, speedText, etaText, summary };
}

/** Choose the concise top-bar status chip label for the current downloads list ('' hides the chip). */
export function chipSummary(items) {
  const list = Array.isArray(items) ? items : [];
  const active = list.filter((x) => x.state === 'downloading' || x.state === 'installing');
  const failed = list.filter((x) => x.state === 'failed');
  if (active.length === 1) {
    const it = active[0];
    const pct = typeof it.pct === 'number' ? ` · ${Math.round(it.pct)}%` : '…';
    return { state: 'active', label: `${it.name}${pct}`, count: 1, failedCount: failed.length };
  }
  if (active.length > 1) {
    const withPct = active.filter((x) => typeof x.pct === 'number');
    const avg = withPct.length ? Math.round(withPct.reduce((a, b) => a + b.pct, 0) / withPct.length) : null;
    return { state: 'active', label: `${active.length} downloads${avg !== null ? ` · ${avg}%` : '…'}`, count: active.length, failedCount: failed.length };
  }
  if (failed.length === 1) {
    return { state: 'failed', label: `${failed[0].name} failed`, count: 0, failedCount: 1 };
  }
  if (failed.length > 1) {
    return { state: 'failed', label: `${failed.length} downloads failed`, count: 0, failedCount: failed.length };
  }
  return null;
}
