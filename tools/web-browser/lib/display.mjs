// The virtual display for a non-headless Chromium: one Xvfb per tool state (state/display.json = {display, pid}),
// detached like the browser, reused while it lives. Xvfb comes with the agent image (docker/agent.Dockerfile: xvfb).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const XVFB = ['/usr/bin/Xvfb', '/usr/local/bin/Xvfb'];
export const xvfbPath = () => process.env.WEB_BROWSER_XVFB || XVFB.find((f) => fs.existsSync(f)) || null;

// Alive and really Xvfb (the state outlives container restarts, and pids are reused).
const alive = (pid) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('Xvfb'); } catch { return false; } };
const socket = (n) => `/tmp/.X11-unix/X${n}`;

/** DISPLAY (":N") of the tool's Xvfb, started if needed; null without Xvfb. */
export async function ensureDisplay(state, { width = 1920, height = 1200 } = {}) {
  const exe = xvfbPath();
  if (!exe) return null;
  const file = path.join(state, 'display.json');
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (alive(d.pid) && fs.existsSync(socket(d.n))) return `:${d.n}`;
  } catch {}
  for (let n = 90; n < 130; n++) {
    if (fs.existsSync(`/tmp/.X${n}-lock`) || fs.existsSync(socket(n))) continue;
    const log = fs.openSync(path.join(state, 'xvfb.log'), 'a');
    const p = spawn(exe, [`:${n}`, '-screen', '0', `${width}x${height}x24`, '-nolisten', 'tcp', '-dpi', '96'], { detached: true, stdio: ['ignore', log, log] });
    p.unref();
    fs.closeSync(log);
    for (let i = 0; i < 50 && !fs.existsSync(socket(n)); i++) {
      if (p.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    if (fs.existsSync(socket(n)) && alive(p.pid)) {
      fs.writeFileSync(file, JSON.stringify({ n, pid: p.pid, at: Date.now() }));
      return `:${n}`;
    }
  }
  return null;
}

export function stopDisplay(state) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(state, 'display.json'), 'utf8'));
    if (alive(d.pid)) process.kill(d.pid);
  } catch {}
  fs.rmSync(path.join(state, 'display.json'), { force: true });
}
