// Kriya One (KRIYA_MODE=one): the machines joined directly to this agent (Kriya Host, no launchpad). The joining
// itself lives in server/onehosts.ts (gap 3), which registers its link here at init; desktop control
// (server/desktoplink.ts, gap 2) and anything else that needs a joined machine reads it from here, so neither imports
// the other. Same shape as the launchpad's hostlink.ts (all / online / call).

export interface OneMachine {
  id: string;
  label: string;
  /** What the machine's Kriya Host reports (hostlink.cleanCaps), e.g. caps.desktop {enabled, input, granted, session}. */
  caps: Record<string, unknown> | null;
  info?: { os?: string; arch?: string; [k: string]: unknown } | null;
  revokedAt?: string | null;
}

export interface OneHostLink {
  machines(): OneMachine[];
  online(id: string): boolean;
  /** One call on the machine's Kriya Host, e.g. call(id, 'desktop', {op, args}, ms). Rejects on transport errors. */
  call(id: string, call: string, args: Record<string, unknown>, timeoutMs: number): Promise<any>;
  /** While `f` runs, the machine (and only it) can fetch `folder` once, from the path `f` gets. */
  give?<T>(id: string, folder: string, f: (path: string) => Promise<T>): Promise<T>;
}

let link: OneHostLink | null = null;
export const setOneHostLink = (l: OneHostLink | null) => void (link = l);
export const oneHostLink = (): OneHostLink | null => link;
