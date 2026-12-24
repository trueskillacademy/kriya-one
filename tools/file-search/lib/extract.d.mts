// Types for lib/extract.mjs (server/coachsources.ts imports it).
export const MAX_BYTES: number;
export function kindOf(file: string): 'text' | 'markdown' | 'code' | 'csv' | 'json' | 'html' | 'pdf' | 'docx' | null;
export function extract(file: string, kind: string, opts?: { usePdftotext?: boolean }): Promise<string | null>;
