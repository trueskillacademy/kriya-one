// Kriya One settings the assistant can read and change itself (item 8). Each module registers its own at import time;
// workstream A's verbs settings_list / settings_change (server/verbs.ts) and Settings show them. Byte-identical on
// ws/one-next-models, -skills, -install and -codetools: change it only on an integration branch.

export type SettingResult = { restart?: boolean; note?: string };
export interface OneSetting {
  /** Dotted and stable, e.g. "services.tts", "skills.autolearn", "codetools.gortex", "network.mode". */
  key: string;
  /** The settings category (web/one/sections.js SECTIONS id) whose card shows it. */
  category: string;
  /** One line for people, as the card says it. */
  title: string;
  /** One line: what a value looks like (e.g. "on | off", "{ url, voice? }"). */
  shape: string;
  /** 'ask': a change by the assistant waits for the user's approval; 'none': it applies at once. */
  approval: 'none' | 'ask';
  /** The current value, never a secret (tokens as hasToken: true). */
  get: () => unknown | Promise<unknown>;
  /** Validate and apply (throw an Error with a message for people on a bad value). */
  set?: (value: unknown) => SettingResult | Promise<SettingResult>;
  /**
   * 0.4.15 (GX2), optional: an 'ask' setting's approval card text for a value (what the user is asked to approve, e.g.
   * a repo's path, size and file count). It throws on a value that must be refused before any card is shown.
   */
  preview?: (value: unknown) => { title?: string; details: string } | Promise<{ title?: string; details: string }>;
}

const registry = new Map<string, OneSetting>();
export function registerOneSetting(s: OneSetting): void {
  registry.set(s.key, s);
}
export const oneSettings = (): OneSetting[] => [...registry.values()].sort((a, b) => a.key.localeCompare(b.key));
export const oneSetting = (key: string): OneSetting | null => registry.get(key) ?? null;
/** Tests only. */
export const _resetOneSettings = () => registry.clear();
