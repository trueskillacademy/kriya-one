// QA only (NAT-QA2): record OS-boundary calls (open the real browser, native folder picker) as one JSON line each when
// KRIYA_QA_OS_SPY=/abs/path.jsonl is set, so a QA run can prove they happened. No-op otherwise: one env read, no new
// endpoint, never changes a decision (callers record after their own validation), never suppresses a real call
// (the only dry mode, KRIYA_QA_OS_SPY_DRY=1, is honoured together with KRIYA_QA_OS_SPY and only for the folder picker).
// URL query values are reduced to parameter names (no OAuth code/state in the log) unless KRIYA_QA_OS_SPY_FULL_URL=1.
import fs from 'node:fs';
import path from 'node:path';

export type OsSpyKind = 'openExternal' | 'pickFolder' | 'createTray' | 'secondInstance';

/** The spy file, or '' when the spy is off (unset, empty, relative or not a .jsonl path). */
export function spyFile(env: NodeJS.ProcessEnv = process.env): string {
  const f = String(env.KRIYA_QA_OS_SPY ?? '');
  return f && path.isAbsolute(f) && f.endsWith('.jsonl') ? f : '';
}

/** `https://x/p?code=…&state=…` → `https://x/p?code&state` (names only, never values). */
export function redactUrl(u: string, env: NodeJS.ProcessEnv = process.env): string {
  if (env.KRIYA_QA_OS_SPY_FULL_URL === '1') return u;
  try {
    const x = new URL(u);
    const keys = [...x.searchParams.keys()];
    return `${x.origin}${x.pathname}${keys.length ? '?' + keys.join('&') : ''}`;
  } catch {
    return '(unparsable)';
  }
}

export function osSpy(kind: OsSpyKind, data: Record<string, unknown>, source = 'server', env: NodeJS.ProcessEnv = process.env): void {
  const f = spyFile(env);
  if (!f) return;
  try {
    fs.appendFileSync(f, JSON.stringify({ ts: new Date().toISOString(), source, kind, pid: process.pid, ...data }) + '\n', { mode: 0o600 });
  } catch {
    // a broken spy never breaks the app
  }
}

/** Folder picker dry mode: only with the spy on AND KRIYA_QA_OS_SPY_DRY=1. */
export const osSpyDry = (env: NodeJS.ProcessEnv = process.env): boolean => !!spyFile(env) && env.KRIYA_QA_OS_SPY_DRY === '1';
