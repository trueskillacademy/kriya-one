import fs from 'node:fs';
import path from 'node:path';
import * as canvas from './canvas.ts';
import { paths } from './config.ts';
import { newId, store } from './store.ts';

// Desk control (upa-desk DESK-CONTROL-SPEC.md): the `desk` verb runs an action on the UPA Desk PC. The desk's Electron
// shell exposes window.UPADesk in the panel, which then opens its event stream with ?desk=1. The verb sends
// {type:"desk-action", id, action, args} down the stream of the desk panel used last, the panel runs it with
// UPADesk.run and posts {id, ok, result?, error?, file?} to POST /api/desk/result. Files are saved to the uploads
// folder and only their path comes back; results are trimmed so the agent's context stays small.

export const DESK_ACTIONS = [
  'audio.get', 'audio.set', 'audio.up', 'audio.down', 'audio.mute', 'audio.output',
  'media.play', 'media.pause', 'media.toggle', 'media.next', 'media.prev',
  'screen.off', 'screen.on', 'screen.brightness', 'screen.shot',
  'app.open', 'desk.front', 'desk.fullscreen', 'desk.minimize', 'desk.dot',
  'bt.list', 'bt.connect', 'bt.disconnect',
  'sys.status', 'dnd', 'clipboard.set',
  'timer.set', 'timer.list', 'timer.cancel',
  'power.lock', 'power.restart', 'power.shutdown',
  'desk.pause', 'desk.resume', 'desk.state',
] as const;
export type DeskAction = (typeof DESK_ACTIONS)[number];

/** Actions the user approves first (an approval asked for by the verb, bound to the action). */
export const NEEDS_APPROVAL: readonly string[] = ['power.restart', 'power.shutdown'];
const SPOKEN: Record<string, string> = { 'power.restart': 'Restart the UPA Desk PC', 'power.shutdown': 'Shut down the UPA Desk PC' };

export const RESULT_MAX = 1500;
const FILE_MAX = 25 * 1024 * 1024;

export class DeskError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

interface Client {
  tab: string;
  send: (e: unknown) => void;
  activeAt: number;
}
const clients = new Set<Client>();
const pending = new Map<string, { tab: string; action: string; resolve: (r: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

/** http.ts: a desk panel's event stream opened (?desk=1); returns the function to call when it closes. */
export function deskConnected(tab: string, send: (e: unknown) => void): () => void {
  const c: Client = { tab, send, activeAt: Date.now() };
  clients.add(c);
  return () => void clients.delete(c);
}

/** http.ts: the tab did something (a request it made): the most recently used desk panel gets the actions. */
export function touchDesk(tab: string, at = Date.now()) {
  for (const c of clients) if (c.tab === tab) c.activeAt = at;
}

export const deskConnectedCount = () => clients.size;

function pick(): Client | null {
  let best: Client | null = null;
  for (const c of clients) if (!best || c.activeAt >= best.activeAt) best = c;
  return best;
}

/** Trim a result to about RESULT_MAX characters of JSON. */
export function trimResult(v: unknown): unknown {
  if (v === undefined || v === null) return v;
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  if (s.length <= RESULT_MAX) return v;
  return `${s.slice(0, RESULT_MAX)}… (${s.length - RESULT_MAX} more characters trimmed)`;
}

function saveFile(action: string, f: { name?: unknown; base64?: unknown; bytes?: unknown }) {
  const b64 = typeof f.base64 === 'string' ? f.base64 : typeof f.bytes === 'string' ? f.bytes : null;
  const buf = b64 !== null ? Buffer.from(b64.replace(/^data:[^,]*,/, ''), 'base64') : Array.isArray(f.bytes) ? Buffer.from(f.bytes as number[]) : null;
  if (!buf?.length) return null;
  if (buf.length > FILE_MAX) throw new DeskError('the desk sent a file over 25 MB', 413);
  const ext = (path.extname(String(f.name ?? '')).toLowerCase().match(/^\.[a-z0-9]{1,5}$/)?.[0]) ?? '.png';
  fs.mkdirSync(paths.uploads, { recursive: true });
  const file = path.join(paths.uploads, `desk-${action.replace(/[^\w.-]/g, '')}-${new Date().toISOString().replace(/[:.]/g, '-')}${ext}`);
  fs.writeFileSync(file, buf);
  return { path: file, bytes: buf.length };
}

/** POST /api/desk/result from the panel that was sent the action. */
export function deskResult(b: Record<string, unknown>, tab: string) {
  const id = String(b.id ?? '');
  const p = pending.get(id);
  if (!p) throw new DeskError(`no desk action ${id || '(no id)'} is waiting (it timed out, or was answered)`, 404);
  // Only the panel it went to answers it (another tab can't fake a result).
  if (p.tab !== tab) throw new DeskError('this desk action was sent to another panel', 403);
  pending.delete(id);
  clearTimeout(p.timer);
  try {
    const out: Record<string, unknown> = { ok: b.ok === true, action: p.action };
    if (b.error !== undefined && b.error !== null) out.error = String(trimResult(String(b.error)));
    if (b.result !== undefined) out.result = trimResult(b.result);
    if (b.file && typeof b.file === 'object') {
      const f = saveFile(p.action, b.file as Record<string, unknown>);
      if (f) out.file = f;
    }
    p.resolve(out);
  } catch (e) {
    p.reject(e as Error);
    throw e;
  }
  return { ok: true };
}

function checkApproval(action: string, approvalId: string | undefined) {
  if (!approvalId) {
    const r = canvas.requestApproval({ title: SPOKEN[action] ?? action, details: `The assistant wants to run desk action ${action} on the UPA Desk PC.`, desk: action });
    return {
      ...r,
      note: `${action} needs the user's approval, so it asked. End your turn now. When the approval arrives APPROVED, call desk again with action "${action}" and this approval_id.`,
    };
  }
  const ap = store.state.approvals.find((x) => x.id === approvalId);
  if (!ap) throw new DeskError(`no approval ${approvalId}`);
  if (ap.desk !== action) throw new DeskError(`approval ${ap.id} is not for desk action ${action}; call desk with action "${action}" and no approval_id to ask for one`);
  if (ap.status === 'pending') throw new DeskError(`approval ${ap.id} is still pending; end your turn and wait for the user's decision`);
  if (ap.status !== 'approved') throw new DeskError(`approval ${ap.id} is ${ap.status}${ap.comment ? ` (“${ap.comment}”)` : ''}`);
  if (ap.deskUsedAt) throw new DeskError(`approval ${ap.id} was already used; ask again`);
  store.update(() => (ap.deskUsedAt = new Date().toISOString()));
  return null;
}

/** The `desk` verb. */
export async function runDesk(a: { action: string; args?: Record<string, unknown>; approval_id?: string; timeout_s?: number }): Promise<unknown> {
  if (!(DESK_ACTIONS as readonly string[]).includes(a.action)) throw new DeskError(`unknown desk action ${a.action}`);
  const c = pick();
  if (!c) throw new DeskError('no UPA Desk panel is connected', 409);
  if (NEEDS_APPROVAL.includes(a.action)) {
    const asked = checkApproval(a.action, a.approval_id);
    if (asked) return asked;
  }
  const id = newId('d');
  const ms = Math.round((a.timeout_s ?? 20) * 1000);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new DeskError(`the desk did not answer ${a.action} within ${ms / 1000} s`, 504));
    }, ms);
    pending.set(id, { tab: c.tab, action: a.action, resolve, reject, timer });
    c.send({ type: 'desk-action', id, action: a.action, args: a.args ?? {} });
  });
}
