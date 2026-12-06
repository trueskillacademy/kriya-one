// Types for lib/index.mjs (server/jobsworker.ts and server/onefilesearch.ts import it).
export type Service = { url: string; token?: string; model?: string } | null;
export type Hit = { path: string; score: number; snippet: string; line: number; ts: string | null; match: 'keyword' | 'meaning' | 'both' };
export type Doc = { path: string; root: string; kind: string; mtime: number; size: number; text: string };
export const MAX_QUERY: number;
export const SKIP_DIRS: Set<string>;
export const PURGE_BATCH: number;
export const VANISHED_MIN: number;
export const VEC_CACHE_BYTES: number;
export function capQuery(q: string): string;
export function ftsQuery(q: string): string | null;
export class Cancelled extends Error {}
export type PassStats = { files: number; embedded: number; unchanged: number; removed: number; errors: number; chunks: number; vectors: number; ms: number; error?: string };
export type Capped = { root: string; cap: 'files' | 'bytes'; files: number; bytes: number };
export type IndexStatus = {
  /** null while an index from before 0.4.14 isn't counted yet (its next pass counts it). */
  files: number | null;
  chunks: number | null;
  pendingVectors: number | null;
  keywordIndex: 'ready' | 'filling';
  dims: number | null;
  model: string | null;
  promptStyle: 'embeddinggemma' | 'none';
  lastPass: (PassStats & { at: number; error: string | null; unavailable?: string[]; capped?: Capped[] }) | null;
  errorCount: number | null;
  errors: { path: string; error: string }[];
  running: boolean;
  phase: string | null;
  interrupted: boolean;
  roots: string[];
  excludes: string[];
  unavailable: string[];
  capped: Capped[];
};
export type Options = { roots?: string[]; excludes?: string[]; service?: Service; promptStyle?: string; dims?: 'auto' | number | string };
export class FileIndex {
  constructor(
    o: Options & {
      db: string;
      maxBytes?: number;
      maxBytesFor?: ((kind: string) => number) | null;
      maxFiles?: number;
      maxRootBytes?: number;
      exts?: string[] | null;
      ignoreFiles?: boolean;
      log?: (s: string) => void;
      fetchImpl?: typeof fetch;
      keywordOnly?: boolean;
      docs?: (() => Doc[] | Promise<Doc[]>) | null;
      skip?: ((path: string) => boolean) | null;
      dates?: ((text: string, chunks: { text: string; line: number }[], doc: { path: string; mtime: number }) => (string | null)[]) | null;
      mode?: number | null;
      gate?: (() => Promise<void>) | null;
    },
  );
  db: import('node:sqlite').DatabaseSync;
  backfill(): Promise<void>;
  recount(): Promise<void>;
  roots: string[];
  excludes: string[];
  running: Promise<PassStats> | null;
  configure(o: Options): void;
  walk(only?: string | null): Promise<{ path: string; root: string; kind: string; mtime: number; size: number }[]>;
  estimate(): Promise<{ files: number; bytes: number; capped: Capped[] }>;
  pass(o?: { folder?: string | null; embed?: boolean }): Promise<PassStats>;
  search(query: string, o?: { k?: number; folder?: string | null; kind?: string | null; filter?: ((path: string, kind: string, ts: string | null) => boolean) | null; snippet?: number }): Promise<Hit[]>;
  status(): IndexStatus;
  close(): void;
}
