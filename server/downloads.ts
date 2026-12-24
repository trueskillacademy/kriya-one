// NAT-PROG1: unified server-side download progress tracker and live event hub for engines (agy, Claude Code, Codex,
// OpenCode, Pi, Qwen), CLI tools (gh, Firebase), voice models / native voice runtime, and VS Code.
// Computes MB done/total, %, EMA-smoothed speed and ETA, classifies failure reasons (offline, corporate TLS proxy
// "self-signed certificate", disk full, timeout, checksum, HTTP error), and publishes live snapshots to the SSE bus
// and /api/one/downloads/events.
import { bus } from './bus.ts';

export type DownloadKind = 'engine' | 'tool' | 'voice-model' | 'voice-engine' | 'vscode';
export type DownloadState = 'downloading' | 'installing' | 'done' | 'failed';
export type FailureReason = 'offline' | 'tls-proxy' | 'disk-full' | 'http' | 'checksum' | 'timeout' | 'unknown';

export interface DownloadError {
  reason: FailureReason;
  title: string;
  detail: string;
  hint: string;
}

export interface DownloadItem {
  id: string;
  kind: DownloadKind;
  name: string;
  state: DownloadState;
  bytesDone: number;
  bytesTotal: number | null;
  pct: number | null;
  bytesPerSec: number | null;
  etaSec: number | null;
  step: string | null;
  startedAt: number;
  updatedAt: number;
  finishedAt: number | null;
  retryTarget: string | null;
  error: DownloadError | null;
  /** NAT-MODELSAVE1: this is a model chosen in Settings (modelswap.ts): its slot, and the model in use until it is ready. */
  change?: { key: string; using: string | null };
}

export interface StartDownloadOpts {
  kind: DownloadKind;
  name: string;
  bytesTotal?: number | null;
  bytesDone?: number;
  step?: string | null;
  retryTarget?: string | null;
  change?: DownloadItem['change'];
}

function errorText(err: unknown): { message: string; code: string } {
  if (typeof err === 'string') return { message: err, code: '' };
  const e = err as Error & { code?: string; cause?: Error & { code?: string; errors?: (Error & { code?: string })[] } };
  const cause = e?.cause;
  const code = String(e?.code || cause?.code || cause?.errors?.find((x) => x?.code)?.code || '');
  const parts = [e?.message || String(err)];
  if (cause?.message && cause.message !== e?.message) parts.push(cause.message);
  return { message: parts.filter(Boolean).join(': '), code };
}

/** Classify a download/install failure into a clear user-facing cause + hint. */
export function classifyDownloadError(err: unknown): DownloadError {
  // The caller says it in the user's words already (oneservices.ts: a server without the chosen model).
  const shown = (err as { shown?: { title: string; hint: string } } | null)?.shown;
  if (shown) return { reason: 'unknown', detail: '', ...shown };
  const { message, code } = errorText(err);
  const combined = `${code} ${message}`;
  const detail = message.trim().slice(0, 320);

  if (
    /SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|CERT_UNTRUSTED|ERR_TLS_CERT_ALTNAME_INVALID/i.test(combined) ||
    /self[- ]signed certificate|unable to get local issuer certificate|unable to verify the first certificate|SSL certificate problem|curl:\s*\(60\)/i.test(combined)
  ) {
    return {
      reason: 'tls-proxy',
      title: 'Blocked by a TLS proxy (self-signed certificate)',
      detail: detail || 'self-signed certificate in certificate chain',
      hint: 'A corporate proxy or firewall is intercepting HTTPS. Trust its CA certificate in your OS trust store or switch networks, then click Try again.',
    };
  }

  if (
    /ENOSPC|EDQUOT/i.test(combined) ||
    /no space left on device|disk full|not enough (?:free )?(?:disk )?space/i.test(combined)
  ) {
    return {
      reason: 'disk-full',
      title: 'Disk full — not enough free space',
      detail: detail || 'No space left on device',
      hint: 'Free up some disk space on this computer and click Try again.',
    };
  }

  if (
    /ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONNREFUSED|ERR_INTERNET_DISCONNECTED|ECONNRESET/i.test(combined) ||
    /can['’]?t reach|couldn['’]?t reach|offline|could not resolve host|failed to connect|curl:\s*\((?:6|7)\)|network error/i.test(combined)
  ) {
    return {
      reason: 'offline',
      title: 'Offline — cannot reach the download server',
      detail: detail || 'Unable to connect to the remote server',
      hint: 'Check your internet connection and click Try again.',
    };
  }

  if (
    /ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_BODY_TIMEOUT|TimeoutError|\bSTALLED\b/i.test(combined) ||
    /timed?\s*out|\bstalled\b|\bcut off before|no data for|curl:\s*\(28\)/i.test(combined)
  ) {
    return {
      reason: 'timeout',
      title: 'Download timed out or stalled',
      detail: detail || 'The connection stalled before finishing',
      hint: 'The connection was slow or dropped. Click Try again (supported downloads resume where they left off).',
    };
  }

  if (/not available to download yet/i.test(combined)) {
    return {
      reason: 'http',
      title: 'It is not available to download yet',
      detail,
      hint: 'Click Try again later.',
    };
  }

  if (/SHA-?256|SHA-?512|checksum|integrity|hash mismatch/i.test(combined)) {
    return {
      reason: 'checksum',
      title: 'Checksum verification failed',
      detail: detail || 'Downloaded file did not match the expected checksum',
      hint: 'The file may have been corrupted in transit. Click Try again.',
    };
  }

  if (/HTTP\s*[45]\d\d|returned error:\s*[45]\d\d|curl:\s*\(22\)/i.test(combined)) {
    return {
      reason: 'http',
      title: 'Download server returned an error',
      detail: detail || 'Remote server error',
      hint: 'The remote download host may be temporarily unavailable. Click Try again in a moment.',
    };
  }

  return {
    reason: 'unknown',
    title: 'Download failed',
    detail: detail || 'An unexpected error occurred during download',
    hint: 'Click Try again. If it keeps failing, check Settings → System → Logs.',
  };
}

interface InternalEntry {
  item: DownloadItem;
  lastSampleAt: number;
  lastSampleBytes: number;
  lastEmitAt: number;
}

const DONE_TTL_MS = 10 * 60_000;

export class DownloadTracker {
  private entries = new Map<string, InternalEntry>();
  private listeners = new Set<(items: DownloadItem[]) => void>();
  private nowFn: () => number;
  private throttleMs: number;
  private publishBus: boolean;
  private tail: NodeJS.Timeout | null = null;

  constructor(opts: { now?: () => number; throttleMs?: number; publishBus?: boolean } = {}) {
    this.nowFn = opts.now ?? (() => Date.now());
    this.throttleMs = opts.throttleMs ?? 200;
    this.publishBus = opts.publishBus ?? true;
  }

  onChange(fn: (items: DownloadItem[]) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private pruneExpired() {
    const now = this.nowFn();
    for (const [id, ent] of this.entries) {
      if (ent.item.state === 'done' && ent.item.finishedAt && now - ent.item.finishedAt > DONE_TTL_MS) {
        this.entries.delete(id);
      }
    }
  }

  snapshot(): DownloadItem[] {
    this.pruneExpired();
    return [...this.entries.values()]
      .map((e) => ({ ...e.item, error: e.item.error ? { ...e.item.error } : null }))
      .sort((a, b) => {
        const rank = (s: DownloadState) => (s === 'downloading' ? 0 : s === 'installing' ? 1 : s === 'failed' ? 2 : 3);
        const r = rank(a.state) - rank(b.state);
        return r !== 0 ? r : b.updatedAt - a.updatedAt;
      });
  }

  get(id: string): DownloadItem | null {
    const e = this.entries.get(id);
    return e ? { ...e.item, error: e.item.error ? { ...e.item.error } : null } : null;
  }

  private emit() {
    const items = this.snapshot();
    for (const fn of this.listeners) {
      try {
        fn(items);
      } catch {}
    }
    if (this.publishBus) {
      try {
        bus.publish({ type: 'downloads', items });
      } catch {}
    }
  }

  start(id: string, opts: StartDownloadOpts): DownloadItem {
    const now = this.nowFn();
    const done = Math.max(0, opts.bytesDone ?? 0);
    const total = typeof opts.bytesTotal === 'number' && opts.bytesTotal > 0 ? opts.bytesTotal : null;
    const pct = total ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : null;
    const item: DownloadItem = {
      id,
      kind: opts.kind,
      name: opts.name,
      state: 'downloading',
      bytesDone: done,
      bytesTotal: total,
      pct,
      bytesPerSec: null,
      etaSec: null,
      step: opts.step ?? null,
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
      retryTarget: opts.retryTarget ?? null,
      error: null,
      ...(opts.change ? { change: opts.change } : {}),
    };
    this.entries.set(id, { item, lastSampleAt: now, lastSampleBytes: done, lastEmitAt: now });
    this.emit();
    return this.get(id)!;
  }

  progress(id: string, bytesDone: number, bytesTotal?: number | null, step?: string | null): DownloadItem | null {
    const ent = this.entries.get(id);
    if (!ent) return null;
    const now = this.nowFn();
    const item = ent.item;
    const clampedDone = Math.max(0, Math.round(bytesDone));
    if (typeof bytesTotal === 'number' && bytesTotal > 0) item.bytesTotal = Math.round(bytesTotal);
    else if (bytesTotal === null) item.bytesTotal = null;
    if (step !== undefined) item.step = step;

    const dtMs = now - ent.lastSampleAt;
    const dBytes = clampedDone - ent.lastSampleBytes;
    if (dtMs >= 200 && dBytes >= 0) {
      const inst = (dBytes / dtMs) * 1000;
      if (inst > 0) {
        item.bytesPerSec = item.bytesPerSec === null ? inst : item.bytesPerSec * 0.65 + inst * 0.35;
      } else if (dtMs >= 2000 && item.bytesPerSec !== null) {
        item.bytesPerSec = item.bytesPerSec * 0.5;
      }
      ent.lastSampleAt = now;
      ent.lastSampleBytes = clampedDone;
    }

    item.bytesDone = clampedDone;
    item.updatedAt = now;
    if (item.bytesTotal && item.bytesTotal > 0) {
      item.pct = Math.max(0, Math.min(100, Math.round((item.bytesDone / item.bytesTotal) * 100)));
      const rem = Math.max(0, item.bytesTotal - item.bytesDone);
      item.etaSec = item.bytesPerSec && item.bytesPerSec > 0 ? Math.max(0, Math.ceil(rem / item.bytesPerSec)) : null;
    } else {
      item.pct = null;
      item.etaSec = null;
    }

    if (now - ent.lastEmitAt >= this.throttleMs) {
      ent.lastEmitAt = now;
      this.emit();
    } else if (!this.tail) {
      // The last figure is told too, when nothing follows it (a slow or stuck download).
      this.tail = setTimeout(() => ((this.tail = null), this.emit()), this.throttleMs);
      this.tail.unref();
    }
    return this.get(id);
  }

  step(id: string, state: 'downloading' | 'installing', stepText: string, extra?: { bytesDone?: number; bytesTotal?: number | null }): DownloadItem | null {
    const ent = this.entries.get(id);
    if (!ent) return null;
    const now = this.nowFn();
    ent.item.state = state;
    ent.item.step = stepText;
    if (extra?.bytesDone !== undefined) ent.item.bytesDone = Math.max(0, Math.round(extra.bytesDone));
    if (extra?.bytesTotal !== undefined) ent.item.bytesTotal = extra.bytesTotal && extra.bytesTotal > 0 ? Math.round(extra.bytesTotal) : null;
    if (ent.item.bytesTotal && ent.item.bytesTotal > 0) {
      ent.item.pct = Math.max(0, Math.min(100, Math.round((ent.item.bytesDone / ent.item.bytesTotal) * 100)));
    }
    if (state === 'installing') {
      ent.item.bytesPerSec = null;
      ent.item.etaSec = null;
    }
    ent.item.updatedAt = now;
    ent.lastEmitAt = now;
    this.emit();
    return this.get(id);
  }

  done(id: string): DownloadItem | null {
    const ent = this.entries.get(id);
    if (!ent) return null;
    const now = this.nowFn();
    ent.item.state = 'done';
    if (ent.item.bytesTotal && ent.item.bytesTotal > ent.item.bytesDone) {
      ent.item.bytesDone = ent.item.bytesTotal;
    }
    ent.item.pct = 100;
    ent.item.bytesPerSec = null;
    ent.item.etaSec = 0;
    ent.item.step = 'Ready';
    ent.item.error = null;
    ent.item.updatedAt = now;
    ent.item.finishedAt = now;
    ent.lastEmitAt = now;
    this.emit();
    return this.get(id);
  }

  fail(id: string, err: unknown, fallbackOpts?: StartDownloadOpts): DownloadItem {
    const now = this.nowFn();
    let ent = this.entries.get(id);
    if (!ent && fallbackOpts) {
      this.start(id, fallbackOpts);
      ent = this.entries.get(id)!;
    }
    const classified = classifyDownloadError(err);
    if (!ent) {
      const item: DownloadItem = {
        id,
        kind: fallbackOpts?.kind ?? 'engine',
        name: fallbackOpts?.name ?? id,
        state: 'failed',
        bytesDone: 0,
        bytesTotal: fallbackOpts?.bytesTotal ?? null,
        pct: null,
        bytesPerSec: null,
        etaSec: null,
        step: null,
        startedAt: now,
        updatedAt: now,
        finishedAt: now,
        retryTarget: fallbackOpts?.retryTarget ?? null,
        error: classified,
      };
      this.entries.set(id, { item, lastSampleAt: now, lastSampleBytes: 0, lastEmitAt: now });
    } else {
      ent.item.state = 'failed';
      ent.item.bytesPerSec = null;
      ent.item.etaSec = null;
      ent.item.error = classified;
      ent.item.updatedAt = now;
      ent.item.finishedAt = now;
      ent.lastEmitAt = now;
    }
    this.emit();
    return this.get(id)!;
  }

  dismiss(id: string): boolean {
    const had = this.entries.delete(id);
    if (had) this.emit();
    return had;
  }

  /** Tests: clear all tracked downloads. */
  clear() {
    this.entries.clear();
  }
}

export const downloads = new DownloadTracker();
