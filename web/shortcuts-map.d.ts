// Types for web/shortcuts-map.js (the server checks a synced map with it: server/shortcuts.ts).
export type Combo = { key: string; ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean };
export const MAP_VERSION: number;
export const ACTION_IDS: string[];
export function cleanCombo(c: unknown): Combo | null;
export function cleanSaved(j: unknown): { v: number; overrides: Record<string, Combo | null> } | null;
