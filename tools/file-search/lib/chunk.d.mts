// Types for lib/chunk.mjs (server/coachsources.ts imports it).
export const CHUNK: number;
export function chunkText(text: string, kind: string, size?: number, overlap?: number): { text: string; line: number }[];
