export type LinuxJob = {
  id: string; from: string; to: string; how: 'systemd' | 'detached';
  state: 'running' | 'done' | 'failed' | 'rolled_back';
  phase: string; text: string; done: number; total: number; attempt: number;
  startedAt: string; updatedAt?: string; endedAt: string | null; reason: string | null; log: string;
};
export type CanUpdate = { ok: boolean; how?: 'systemd' | 'detached'; code?: string; reason?: string };
type Launcher = (o: { inst: string; job: LinuxJob; env: NodeJS.ProcessEnv; uid: number }) => void;
export const MAX_ATTEMPTS: number;
export const files: Record<'job' | 'env' | 'swap' | 'lock' | 'progress' | 'script' | 'log', (inst: string) => string>;
export function readJob(inst: string): LinuxJob | null;
export function startTicks(pid: number): string | null;
export function runnerAlive(inst: string): boolean;
export function busEnv(env?: NodeJS.ProcessEnv, uid?: number, exists?: (p: string) => boolean, runRoot?: string): Record<string, string>;
export function canUpdate(o: { appRoot: string; instDir: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; uid?: number; pid?: number; run?: (cmd: string, args: string[], opts: any) => { status: number | null } }): CanUpdate;
export function startUpdate(o: { inst: string; appRoot: string; from: string; to: string; how: 'systemd' | 'detached'; env?: NodeJS.ProcessEnv; uid?: number; launcher?: Launcher }): LinuxJob;
export function reconcile(o: { inst: string; current?: string; env?: NodeJS.ProcessEnv; uid?: number; now?: number; launcher?: Launcher }): LinuxJob | null;
export function runJob(inst: string, id: string): Promise<void>;
