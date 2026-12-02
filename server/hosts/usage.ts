import fs from 'node:fs';
import path from 'node:path';
import { rateLimits, type RateLimits } from '../usage.ts';

// The Claude plan usage limits an agent's master last reported (its status.json in the agent's data folder: the
// container's UPA_HOME), for the agent tiles. Sanitized by the agent server's own server/usage.ts.

export type { RateLimits };

/** The resets (epoch s) the agent's own workers wait for (state.json; server/workers.ts limitWait, item 44). */
export function agentLimitWaits(agentDir: string): number[] {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(agentDir, 'data', 'state', 'state.json'), 'utf8'));
    return (Array.isArray(s?.workers) ? s.workers : []).filter((w: any) => w?.status !== 'stopped' && Number.isFinite(w?.limitWait?.until)).map((w: any) => Number(w.limitWait.until));
  } catch {
    return [];
  }
}

export function agentUsage(agentDir: string): RateLimits | null {
  try {
    return rateLimits(JSON.parse(fs.readFileSync(path.join(agentDir, 'data', 'state', 'sessions', 'master', 'status.json'), 'utf8')));
  } catch {
    return null;
  }
}
