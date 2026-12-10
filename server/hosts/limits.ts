// HW-CAP: per-machine worker scope limits (liberal defaults + power-user overrides)
// and machine health telemetry / warning evaluation.

export const DEFAULT_TASKS_MAX = 4096;
export const MIN_TASKS_MAX = 64;
export const MAX_TASKS_MAX = 65536;
const MIN_MEMORY_BYTES = 256 * 1024 * 1024;

export type MachineLimits = {
  /** Optional per-worker TasksMax override (64..65536); null/undefined uses liberal default (4096). */
  tasksMax: number | null;
  /** Optional per-worker MemoryMax override (e.g. "80%", "32G", "4096M"); null/undefined = off (no cap). */
  memoryMax: string | null;
};

export type WorkerHealthSample = {
  job: string;
  procs: number;
  rssMB: number;
  unit?: string;
};

export type MachineHealthCaps = {
  conntrackCount?: number | null;
  conntrackMax?: number | null;
  conntrackPct?: number | null;
  workers?: WorkerHealthSample[];
  workerProcs: number;
  workerRssMB: number;
  scopeAvailable: boolean;
  tasksMax: number;
  memoryMax?: string | null;
};

export type MachineHealthWarning = {
  kind: 'load' | 'conntrack' | 'procs';
  severity: 'warn' | 'critical';
  message: string;
};

export type MachineHealthView = {
  status: 'ok' | 'warn' | 'critical';
  warnings: MachineHealthWarning[];
  load1: number | null;
  cpus: number | null;
  conntrackCount: number | null;
  conntrackMax: number | null;
  conntrackPct: number | null;
  workerProcs: number;
  workerRssMB: number;
  workers: WorkerHealthSample[];
  scopeAvailable: boolean | null;
  limits: {
    tasksMax: number | null;
    memoryMax: string | null;
    effectiveTasksMax: number;
    effectiveMemoryMax: string | null;
    defaultTasksMax: number;
  };
};

const RE_MEM_PCT = /^([1-9][0-9]?|100)%$/;
const RE_MEM_SIZE = /^([1-9][0-9]{0,5})([KMGT])$/;
const RE_JOB = /^hw[a-z0-9]{1,16}$/;

export function parseTasksMax(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
  if (typeof n !== 'number' || !Number.isInteger(n)) {
    throw new Error(`TasksMax must be a whole number between ${MIN_TASKS_MAX} and ${MAX_TASKS_MAX} (or blank for default ${DEFAULT_TASKS_MAX})`);
  }
  if (n === 0) return null;
  if (n < MIN_TASKS_MAX || n > MAX_TASKS_MAX) {
    throw new Error(`TasksMax must be between ${MIN_TASKS_MAX} and ${MAX_TASKS_MAX} (or blank for default ${DEFAULT_TASKS_MAX})`);
  }
  return n;
}

export function parseMemoryMax(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new Error('MemoryMax must be a string (e.g. 80%, 32G, or blank for off)');
  const v = raw.trim();
  if (!v) return null;
  const low = v.toLowerCase();
  if (low === 'off' || low === 'none' || low === 'unlimited' || low === 'infinity') return null;
  const up = v.toUpperCase();
  const pm = up.match(RE_MEM_PCT);
  if (pm) {
    const pct = Number(pm[1]);
    if (pct < 10 || pct > 95) throw new Error(`MemoryMax percentage must be between 10% and 95% (got "${v}")`);
    return `${pct}%`;
  }
  const sm = up.match(RE_MEM_SIZE);
  if (sm) {
    const qty = Number(sm[1]);
    const unit = sm[2]!;
    const mult = unit === 'K' ? 1024 : unit === 'M' ? 1024 ** 2 : unit === 'G' ? 1024 ** 3 : 1024 ** 4;
    if (!Number.isFinite(qty) || qty * mult < MIN_MEMORY_BYTES) {
      throw new Error(`MemoryMax size must be at least 256M (got "${v}")`);
    }
    return `${qty}${unit}`;
  }
  throw new Error(`MemoryMax must be a percentage (10%-95%), a size (e.g. 16G, 4096M), or blank for off (got "${v}")`);
}

export function parseMachineLimits(raw: any): MachineLimits | null {
  if (!raw || typeof raw !== 'object') return null;
  const tasksMax = parseTasksMax(raw.tasksMax);
  const memoryMax = parseMemoryMax(raw.memoryMax);
  if (tasksMax === null && memoryMax === null) return null;
  return { tasksMax, memoryMax };
}

/** Clean stored limits without throwing (tolerates legacy/empty records). */
export function cleanStoredLimits(raw: any): MachineLimits | null {
  if (!raw || typeof raw !== 'object') return null;
  let tasksMax: number | null = null;
  let memoryMax: string | null = null;
  try {
    tasksMax = parseTasksMax(raw.tasksMax);
  } catch {}
  try {
    memoryMax = parseMemoryMax(raw.memoryMax);
  } catch {}
  if (tasksMax === null && memoryMax === null) return null;
  return { tasksMax, memoryMax };
}

/** Clean caps.health reported by Kriya Host (host/health.go). */
export function cleanHealthCaps(raw: any): MachineHealthCaps | null {
  if (!raw || typeof raw !== 'object') return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  const workers: WorkerHealthSample[] = [];
  if (Array.isArray(raw.workers)) {
    for (const w of raw.workers.slice(0, 64)) {
      if (!w || typeof w !== 'object' || typeof w.job !== 'string' || !RE_JOB.test(w.job)) continue;
      const procs = num(w.procs);
      const rssMB = num(w.rssMB);
      if (procs === null && rssMB === null) continue;
      workers.push({
        job: w.job,
        procs: Math.round(procs ?? 0),
        rssMB: Math.round(rssMB ?? 0),
        ...(typeof w.unit === 'string' && /^kriya-hw-[a-z0-9-]{1,40}\.scope$/.test(w.unit) ? { unit: w.unit } : {}),
      });
    }
  }
  const tasksRaw = num(raw.tasksMax);
  let memStr: string | null = null;
  if (typeof raw.memoryMax === 'string' && raw.memoryMax.trim()) {
    try {
      memStr = parseMemoryMax(raw.memoryMax);
    } catch {}
  }
  return {
    conntrackCount: num(raw.conntrackCount),
    conntrackMax: num(raw.conntrackMax),
    conntrackPct: num(raw.conntrackPct),
    workers,
    workerProcs: Math.round(num(raw.workerProcs) ?? workers.reduce((a, w) => a + w.procs, 0)),
    workerRssMB: Math.round(num(raw.workerRssMB) ?? workers.reduce((a, w) => a + w.rssMB, 0)),
    scopeAvailable: raw.scopeAvailable === true,
    tasksMax: tasksRaw && tasksRaw >= MIN_TASKS_MAX && tasksRaw <= MAX_TASKS_MAX ? Math.round(tasksRaw) : DEFAULT_TASKS_MAX,
    memoryMax: memStr,
  };
}

/** Evaluate machine health telemetry & warnings for Settings → Devices → Machines. */
export function machineHealthView(input: {
  caps?: { cpus?: number; load?: number[] | null; health?: MachineHealthCaps | null } | null;
  limits?: MachineLimits | null;
}): MachineHealthView {
  const caps = input.caps ?? null;
  const hc = caps?.health ?? null;
  const saved = cleanStoredLimits(input.limits);
  const cpus = typeof caps?.cpus === 'number' && caps.cpus > 0 ? caps.cpus : null;
  const load1 = Array.isArray(caps?.load) && typeof caps.load[0] === 'number' && Number.isFinite(caps.load[0]) ? Math.round(caps.load[0] * 100) / 100 : null;
  const conntrackCount = hc?.conntrackCount ?? null;
  const conntrackMax = hc?.conntrackMax ?? null;
  const conntrackPct = hc?.conntrackPct ?? (conntrackCount !== null && conntrackMax && conntrackMax > 0 ? Math.round((conntrackCount / conntrackMax) * 1000) / 10 : null);
  const workers = hc?.workers ?? [];
  const workerProcs = hc?.workerProcs ?? 0;
  const workerRssMB = hc?.workerRssMB ?? 0;

  const effectiveTasksMax = saved?.tasksMax ?? hc?.tasksMax ?? DEFAULT_TASKS_MAX;
  const effectiveMemoryMax = saved?.memoryMax ?? hc?.memoryMax ?? null;

  const warnings: MachineHealthWarning[] = [];

  // 1. Load average relative to CPU count (warn >= 2x CPUs, critical >= 4x CPUs)
  if (load1 !== null && cpus !== null) {
    const ratio = load1 / cpus;
    if (ratio >= 4) {
      warnings.push({ kind: 'load', severity: 'critical', message: `Very high load: ${load1.toFixed(1)} on ${cpus} CPUs` });
    } else if (ratio >= 2) {
      warnings.push({ kind: 'load', severity: 'warn', message: `High load: ${load1.toFixed(1)} on ${cpus} CPUs` });
    }
  }

  // 2. Conntrack table usage (warn >= 75%, critical >= 90%)
  if (conntrackPct !== null) {
    if (conntrackPct >= 90) {
      warnings.push({ kind: 'conntrack', severity: 'critical', message: `Conntrack table critically full: ${conntrackPct.toFixed(1)}%${conntrackCount !== null && conntrackMax ? ` (${conntrackCount.toLocaleString()} / ${conntrackMax.toLocaleString()})` : ''}` });
    } else if (conntrackPct >= 75) {
      warnings.push({ kind: 'conntrack', severity: 'warn', message: `High conntrack usage: ${conntrackPct.toFixed(1)}%${conntrackCount !== null && conntrackMax ? ` (${conntrackCount.toLocaleString()} / ${conntrackMax.toLocaleString()})` : ''}` });
    }
  }

  // 3. Worker process count (per-worker approaching TasksMax, or high total across workers)
  const perWorkerWarn = Math.max(256, Math.round(effectiveTasksMax * 0.5));
  const perWorkerCrit = Math.max(384, Math.round(effectiveTasksMax * 0.85));
  const totalWarn = Math.max(1000, Math.round(effectiveTasksMax * 0.75));
  const totalCrit = Math.max(2000, Math.round(effectiveTasksMax * 1.25));

  const worstWorker = workers.reduce<WorkerHealthSample | null>((best, w) => (!best || w.procs > best.procs ? w : best), null);
  if (worstWorker && worstWorker.procs >= perWorkerCrit) {
    warnings.push({ kind: 'procs', severity: 'critical', message: `Worker ${worstWorker.job} has ${worstWorker.procs.toLocaleString()} processes (near cap ${effectiveTasksMax.toLocaleString()})` });
  } else if (workerProcs >= totalCrit) {
    warnings.push({ kind: 'procs', severity: 'critical', message: `Very high worker process count: ${workerProcs.toLocaleString()} processes across ${workers.length || 'active'} workers` });
  } else if (worstWorker && worstWorker.procs >= perWorkerWarn) {
    warnings.push({ kind: 'procs', severity: 'warn', message: `Worker ${worstWorker.job} has ${worstWorker.procs.toLocaleString()} processes (cap ${effectiveTasksMax.toLocaleString()})` });
  } else if (workerProcs >= totalWarn) {
    warnings.push({ kind: 'procs', severity: 'warn', message: `High worker process count: ${workerProcs.toLocaleString()} processes` });
  }

  const status: MachineHealthView['status'] = warnings.some((w) => w.severity === 'critical') ? 'critical' : warnings.length > 0 ? 'warn' : 'ok';

  return {
    status,
    warnings,
    load1,
    cpus,
    conntrackCount,
    conntrackMax,
    conntrackPct,
    workerProcs,
    workerRssMB,
    workers,
    scopeAvailable: hc ? hc.scopeAvailable : null,
    limits: {
      tasksMax: saved?.tasksMax ?? null,
      memoryMax: saved?.memoryMax ?? null,
      effectiveTasksMax,
      effectiveMemoryMax,
      defaultTasksMax: DEFAULT_TASKS_MAX,
    },
  };
}
