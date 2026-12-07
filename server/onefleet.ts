import os from 'node:os';

// FG1: GET /api/one/fleet, the data of the Fleet map (⋯ → Workers → Fleet map, web/app/fleetmap.js): Kriya One itself
// (its instance name, version and the joined machine its container runs on), the latest Kriya Host (KH1's rollout
// target, hosts/hostupdate.ts) and each joined machine as the map draws it, with `serves`: the saved services
// (Settings → Models & services, oneservices.ts) whose address is that machine, so a model server shows what it hosts.
// The workers themselves are the panel's own lists (S.workers, S.hostWorkers); nothing secret leaves here (no token,
// no full URL: the port only).

type Info = { hostname?: string; os?: string; arch?: string; version?: string; url?: string } | null | undefined;
export type JoinedIn = { id: string; label: string; online: boolean; lastSeen: string | null; revokedAt?: string | null; info?: Info; caps?: { gpus?: { name?: string }[] } | null };
export type ServiceIn = { id: string; kind: string; label: string; typed?: string; url?: string; model?: string; enabled?: boolean };
export type Serve = { name: string; kind: string; engine?: 'local'; for: string; endpoint: string };
export type FleetMachine = { id: string; name: string; os: 'linux' | 'mac' | 'windows'; arch: string; hw: string | null; online: boolean; lastSeen: string | null; hostVersion: string | null; serves: Serve[] };

// The hosts that mean "the machine this container runs on" (one.ts effectiveUrl turns localhost into the first).
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'host.docker.internal', 'host.containers.internal', 'gateway.docker.internal']);
const KIND: Record<string, [string, string]> = { llm: ['LLM', 'local workers'], asr: ['speech', 'voice'], tts: ['speech', 'voice'], embedding: ['embed', 'search'], image: ['image', ''], vision: ['vision', ''], video: ['video', ''] };

const hostOf = (u: string | undefined) => {
  try {
    return new URL(String(u ?? '')).hostname.toLowerCase();
  } catch {
    return '';
  }
};
// "server-b.local" is server-b; an IP address stays whole.
const short = (h: string) => (/[a-z]/.test(h) && !h.includes(':') ? h.split('.')[0]! : h);
const namesOf = (m: JoinedIn) => new Set([m.label, m.info?.hostname, m.id].filter(Boolean).flatMap((n) => [String(n).toLowerCase(), short(String(n).toLowerCase())]));

/** The joined machine Kriya One's container runs on: the one that reaches it on loopback, or has its host name. */
export function runsOnOf(machines: JoinedIn[], hostname = os.hostname()): string | null {
  const live = machines.filter((m) => !m.revokedAt);
  const byUrl = live.find((m) => LOOPBACK.has(hostOf(m.info?.url)));
  const byName = live.find((m) => m.info?.hostname && m.info.hostname.toLowerCase() === hostname.toLowerCase());
  return (byUrl ?? byName)?.id ?? null;
}

/** What a machine serves: the enabled saved services at its address (localhost: the machine Kriya One runs on). */
export function servesFor(m: JoinedIn, services: ServiceIn[], { runsOn }: { runsOn: string | null }): Serve[] {
  const names = namesOf(m);
  return services
    .filter((s) => s.enabled !== false)
    .filter((s) => {
      const h = hostOf(s.typed || s.url);
      if (!h) return false;
      if (LOOPBACK.has(h)) return m.id === runsOn;
      return names.has(h) || names.has(short(h));
    })
    .map((s) => {
      const [kind, use] = KIND[s.kind] ?? ['service', ''];
      let port = '';
      try {
        port = new URL(String(s.typed || s.url)).port;
      } catch {}
      return { name: s.model || s.label, kind, ...(s.kind === 'llm' ? { engine: 'local' as const } : {}), for: use, endpoint: port ? `:${port}` : '' };
    });
}

const osOf = (o: string | undefined): FleetMachine['os'] => (o === 'darwin' || o === 'mac' || o === 'macos' ? 'mac' : o === 'windows' ? 'windows' : 'linux');
// "NVIDIA GB10" → "GB10", "NVIDIA GeForce RTX 4090" → "RTX 4090".
const hwOf = (caps: JoinedIn['caps']) => (caps?.gpus?.[0]?.name ? caps.gpus[0].name.replace(/^(NVIDIA|AMD|Intel)\s+(GeForce\s+|Radeon\s+)?/i, '').trim() || null : null);

export function fleetView(o: { machines: JoinedIn[]; services: ServiceIn[]; latestHost: string | null; version: string; instance: string; hostname?: string }) {
  const machines = o.machines.filter((m) => !m.revokedAt);
  const runsOn = runsOnOf(machines, o.hostname);
  return {
    master: { instance: o.instance, version: o.version, runsOn, runsOnName: machines.find((m) => m.id === runsOn)?.label ?? null },
    latestHost: o.latestHost,
    machines: machines.map(
      (m): FleetMachine => ({
        id: m.id,
        name: m.label,
        os: osOf(m.info?.os),
        arch: m.info?.arch ?? '',
        hw: hwOf(m.caps),
        online: !!m.online,
        lastSeen: m.lastSeen ?? null,
        hostVersion: m.info?.version || null,
        serves: servesFor(m, o.services, { runsOn }),
      }),
    ),
  };
}

/** GET /api/one/fleet (Kriya One only: one.ts). */
export async function view() {
  const [hosts, services, ver] = await Promise.all([import('./onehosts.ts'), import('./oneservices.ts'), import('./oneversion.ts')]);
  const { machines, latestHost } = await hosts.fleetMachines();
  return fleetView({ machines, services: services.list(), latestHost, version: ver.version(), instance: process.env.KRIYA_ONE_NAME || 'assistant' });
}
