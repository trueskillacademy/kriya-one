// Types for lib/index.mjs (server/onefilesearch.ts imports it).
export type Service = { url: string; token?: string; model?: string } | null;
export type Hit = { path: string; score: number; snippet: string; line: number };
export type PassStats = { files: number; embedded: number; unchanged: number; removed: number; errors: number; chunks: number; ms: number };
export type IndexStatus = {
  files: number;
  chunks: number;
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
  constructor(o: Options & { db: string; maxBytes?: number; log?: (s: string) => void; fetchImpl?: typeof fetch });
  roots: string[];
  running: Promise<PassStats> | null;
  configure(o: Options): void;
  pass(o?: { folder?: string | null }): Promise<PassStats>;
  search(query: string, o?: { k?: number; folder?: string | null; kind?: string | null }): Promise<Hit[]>;
  status(): IndexStatus;
  close(): void;
}
