// Types for fake-embed.mjs (test/onefilesearch.test.ts uses it).
export function words(s: string): string[];
export function vectorOf(text: string, dims: number): number[];
export function fakeEmbed(o?: { dims?: number }): Promise<{ url: string; state: { inputs: string[]; calls: number; fail: number; status: number; token: string | null; models: string[] }; close: () => Promise<void> }>;
