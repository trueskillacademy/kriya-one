// browser_screenshot's file and result (JAIL3 b). The browser's own folder (STATE: the profile with the user's logins)
// is denied to workers, by Claude Code's deny rules and by the jail, and must stay so: a path there is useless to a
// worker. So a worker (the server starts its tool servers with UPA_CALLER=worker and UPA_WORKER_FOLDER) gets the image
// inline (MCP image content) and its copy in its own folder, <folder>/.screenshots/; the master keeps the path in
// STATE/screenshots as before (it may ask for the image inline too). A worker folder that is, or leads into, the
// browser's folder is refused: nothing is written there, the worker gets the image inline only.
import fs from 'node:fs';
import path from 'node:path';

const KEEP = 50;
const realp = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** Who calls this tool server: a worker (with its folder) or the master. */
export function callerOf(env = process.env) {
  const worker = env.UPA_CALLER === 'worker';
  return { worker, folder: worker && env.UPA_WORKER_FOLDER ? env.UPA_WORKER_FOLDER : null };
}

/** Is this path (after links) in the browser's data folder, or a parent of it (tool-data/)? */
const touchesState = (p, state) => {
  const r = realp(p);
  const s = realp(state);
  return inside(r, s) || inside(s, r);
};

/**
 * Where the shot goes and whether it is sent inline: { file (null: none), inline, note }.
 * A worker: its folder's .screenshots/, inline unless a full page (long) or inline: false. The master: STATE.
 */
export function shotPlan({ env = process.env, state, session = 'main', stamp = new Date().toISOString().replace(/[:.]/g, '-'), fullPage = false, inline } = {}) {
  const name = `shot-${stamp}${session === 'main' ? '' : `-${session}`}.png`;
  const c = callerOf(env);
  if (!c.worker) return { file: path.join(state, 'screenshots', name), inline: inline ?? false, note: '' };
  let note = '';
  let file = null;
  if (!c.folder || !path.isAbsolute(c.folder)) note = 'no folder of yours to save it in';
  else if (touchesState(c.folder, state)) note = 'your folder is in the browser’s own data, which stays private: not saved';
  else file = path.join(c.folder, '.screenshots', name);
  // Without a file the image inline is the only way to see it.
  return { file, inline: file ? (inline ?? !fullPage) : true, note };
}

/** Write the shot (and keep the folder's last 50). Returns the path, or null when it may not be written there. */
export function saveShot(plan, png, state) {
  if (!plan.file) return null;
  const dir = path.dirname(plan.file);
  fs.mkdirSync(dir, { recursive: true });
  // Checked again on the real folder: only the master's own STATE/screenshots may be in the browser's data; anything
  // else that leads there (a .screenshots link planted towards the profile) is refused.
  const own = realp(path.join(state, 'screenshots'));
  if (realp(dir) !== own && touchesState(dir, state)) return null;
  const file = path.join(realp(dir), path.basename(plan.file));
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) fs.rmSync(file); // never written through a link
  fs.writeFileSync(file, png);
  for (const f of fs.readdirSync(dir).filter((x) => /^shot-.*\.png$/.test(x)).sort().slice(0, -KEEP)) fs.rmSync(path.join(dir, f), { force: true });
  return plan.file;
}

/** The tool's result: the path (or why there is none), and the image inline when the plan says so. */
export function shotResult(png, plan) {
  const line = plan.file ?? `(not saved: ${plan.note || 'no folder'})`;
  const text = plan.inline && plan.file ? `${line} (also inline below; Read the file to look again)` : plan.inline ? `${line}; the image is inline below` : line;
  const content = [{ type: 'text', text }];
  if (plan.inline) content.push({ type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png' });
  return { content };
}
