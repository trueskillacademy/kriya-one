// Types for server/updatebackup.mjs (NAT-UPDBACKUP1: the light backup taken before every update). The module is plain
// JavaScript so the installers can run it with any Node.js, before the app they install is unpacked.
export const FORMAT: 'kriya-update-backup-v1';
export const DIR_NAME: 'update-backups';
export const KEEP_DEFAULT: number;
export const MAX_FILE_BYTES: number;
export const MAX_TOTAL_BYTES: number;
export const ROOTS: readonly string[];

export type BackupManifest = {
  format: string;
  id: string;
  createdAt: string;
  instance: string;
  instDir: string;
  fromVersion: string;
  toVersion: string;
  fromApp: string;
  reason: string;
  bytes: number;
  ms: number;
  skipped: { path: string; size: number; why: string }[];
};
export type BackupEntry = BackupManifest & { dir: string; fileCount: number };

export function walkLight(instDir: string): { files: { path: string; size: number; mode: number; mtimeMs: number }[]; links: { path: string; link: string }[] };
export function listBackups(instDir: string): BackupEntry[];
export function latestBackup(instDir: string): BackupEntry | null;
export function pruneBackups(instDir: string, keep?: number): string[];
export function createBackup(opts: {
  instDir: string;
  fromVersion: string;
  toVersion?: string;
  fromApp?: string;
  reason?: string;
  keep?: number;
  now?: Date;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}): BackupManifest & { dir: string; files: unknown[]; links: unknown[] };
export function restoreBackup(opts: { instDir: string; id?: string; dryRun?: boolean }): {
  ok: boolean;
  dryRun: boolean;
  id: string;
  fromVersion: string;
  toVersion: string;
  fromApp: string;
  changes: unknown[];
  restored: number;
  movedAsideCount: number;
  movedAside: string;
};
