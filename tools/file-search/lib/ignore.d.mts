// Types for lib/ignore.mjs (server/coachsources.ts imports it).
export type IgnoreSet = { base: string; rules: { neg: boolean; dir: boolean; re: RegExp }[] };
export function readIgnore(dir: string): IgnoreSet | null;
export function ignored(sets: IgnoreSet[], p: string, isDir: boolean): boolean;
