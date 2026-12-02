// The launchpad autoheal's report (batch 22 item 89). kriya-host on the machine that runs this launchpad polls its
// /healthz and restarts it when it hangs (host/lpheal.go); its caps carry `launchpadHeal`: on or off, the state, the
// heals in the last hour and the heal log's last lines. Settings → Machines shows it (web/hostmachines.js).

export type LaunchpadHeal = {
  enabled: boolean;
  state: string;
  heals1h: number;
  max1h: number;
  lastHeal: string;
  lastError: string;
  log: string[];
};

const STATES = ['ok', 'failing', 'healing', 'capped', 'stopped', 'absent', 'paused', 'starting', 'maintenance', 'docker-down', 'off'];

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : '');
const int = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1000 ? v : 0);

export function cleanLaunchpadHeal(raw: any): LaunchpadHeal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return {
    enabled: raw.enabled === true,
    state: STATES.includes(raw.state) ? raw.state : '',
    heals1h: int(raw.heals1h),
    max1h: int(raw.max1h),
    lastHeal: /^\d{4}-\d\d-\d\dT[\d:]+Z$/.test(raw.lastHeal) ? raw.lastHeal : '',
    lastError: str(raw.lastError, 200),
    log: Array.isArray(raw.log) ? raw.log.slice(-5).map((l: unknown) => str(l, 400)).filter(Boolean) : [],
  };
}
