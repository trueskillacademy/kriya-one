import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';

// The people the host subsystem knows. Kriya One has one user, the owner, who owns every joined machine
// (server/onehosts.ts ensureUser writes it). The audit log is one JSON line per event in the state folder.

export type Role = 'owner' | 'admin' | 'staff';
export type User = { id: string; name: string; login: string; role: Role; [k: string]: unknown };

function readUsers(): User[] {
  try {
    const j = JSON.parse(fs.readFileSync(paths.users, 'utf8'));
    return Array.isArray(j.users) ? j.users : [];
  } catch {
    return [];
  }
}

export const all = () => readUsers();
export const byId = (id: string | undefined | null) => (id ? (readUsers().find((u) => u.id === id) ?? null) : null);
export const isAdmin = (u: User | null | undefined) => !!u && (u.role === 'owner' || u.role === 'admin');
export const owner = () => readUsers().find((u) => u.role === 'owner') ?? null;

export function audit(actor: User | null | string, action: string, details: Record<string, unknown> = {}) {
  const by = typeof actor === 'string' ? actor : (actor?.id ?? null);
  try {
    fs.mkdirSync(path.dirname(paths.audit), { recursive: true });
    fs.appendFileSync(paths.audit, JSON.stringify({ at: new Date().toISOString(), by, action, ...details }) + '\n', { mode: 0o600 });
  } catch {}
}
