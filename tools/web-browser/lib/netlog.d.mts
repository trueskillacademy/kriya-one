// Types for the server's imports of netlog.mjs (server/workertranscript.ts: the transcript redaction reuses its sweep).
export declare const MASK: string;
export declare function sweeper(secrets: Set<string>): (s: string) => string;
