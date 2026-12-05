// Types for lib/index.mjs (server/onefilesearch.ts imports it).
export type Service = { url: string; token?: string; model?: string } | null;
export type Hit = { path: string; score: number; snippet: string; line: number; ts: string | null; match: 'keyword' | 'meaning' | 'both' };
export type Doc = { path: string; root: string; kind: string; mtime: number; size: number; text: string };
export const MAX_QUERY: number;
export function capQuery(q: string): string;
export function ftsQuery(q: string): string | null;
export type PassStats = { files: number; embedded: number; unchanged: number; removed: number; errors: number; chunks: number; vectors: number; ms: number; error?: string };
export type IndexStatus = {
  files: number;
  chunks: number;
  pendingVectors: number;
  keywordIndex: 'ready' | 'filling';
  dims: number | null;
  model: string | null;
  promptStyle: 'embeddinggemma' | 'none';
  lastPass: (PassStats & { at: number; error: string | null }) | null;
  errorCount: number;
  errors: { path: string; error: string }[];
  running: boolean;
  roots: string[];
};
export type Options = { roots?: string[]; service?: Service; promptStyle?: string; dims?: 'auto' | number };
export class FileIndex {
  constructor(
    o: Options & {
      db: string;
      maxBytes?: number;
      log?: (s: string) => void;
      fetchImpl?: typeof fetch;
      keywordOnly?: boolean;
      docs?: (() => Doc[]) | null;
      skip?: ((path: string) => boolean) | null;
      dates?: ((text: string, chunks: { text: string; line: number }[], doc: { path: string; mtime: number }) => (string | null)[]) | null;
      mode?: number | null;
    },
  );
  db: import('node:sqlite').DatabaseSync;
  backfill(): Promise<void>;
  roots: string[];
  running: Promise<PassStats> | null;
  configure(o: Options): void;
  pass(o?: { folder?: string | null; embed?: boolean }): Promise<PassStats>;
  search(query: string, o?: { k?: number; folder?: string | null; kind?: string | null; filter?: ((path: string, kind: string, ts: string | null) => boolean) | null; snippet?: number }): Promise<Hit[]>;
  status(): IndexStatus;
  close(): void;
}
