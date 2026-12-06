// The tool's settings (the agent's browser_settings verb: Launchpad settings → browser & gpu, and the agent's own
// display), kept in state/settings.json so every process of the tool reads them: the MCP servers (which have the
// agent's token) refresh the file, the canvas backend and the guard only read it. Outside upa: env
// (KRIYA_BROWSER_AUDIO=1, KRIYA_BROWSER_AGENT_AUDIO=0, KRIYA_BROWSER_DISPLAY, KRIYA_BROWSER_DISPLAY_SITES, KRIYA_GPU, KRIYA_GPU_MEM_MB,
// KRIYA_BROWSER_POPUPS=0: cookie banners and overlays are left alone, lib/popups.mjs; KRIYA_BROWSER_POPUP_TABS=1: each
// pop-up / new tab as its own canvas tab, lib/popuptabs.mjs, off by default).
import fs from 'node:fs';
import path from 'node:path';

const fromEnv = (env = process.env) => ({
  audio: env.KRIYA_BROWSER_AUDIO === '1',
  agentAudio: env.KRIYA_BROWSER_AGENT_AUDIO !== '0', // "Agents may turn on browser sound" (browser_audio)
  display: env.KRIYA_BROWSER_DISPLAY === 'virtual' ? 'virtual' : 'headless',
  displaySites: (env.KRIYA_BROWSER_DISPLAY_SITES ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  gpu: env.KRIYA_GPU === '1',
  gpuMemMb: Number(env.KRIYA_GPU_MEM_MB) > 0 ? Number(env.KRIYA_GPU_MEM_MB) : null,
  popups: env.KRIYA_BROWSER_POPUPS !== '0', // decline cookie banners, close promo overlays by itself (lib/popups.mjs)
  popupTabs: env.KRIYA_BROWSER_POPUP_TABS === '1', // BR3: each pop-up as its own canvas tab (lib/popuptabs.mjs)
});

export function readSettings(state) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(state, 'settings.json'), 'utf8'));
    return { ...fromEnv(), ...s, ...(process.env.KRIYA_BROWSER_AUDIO ? { audio: process.env.KRIYA_BROWSER_AUDIO === '1' } : {}), ...(process.env.KRIYA_BROWSER_AGENT_AUDIO ? { agentAudio: process.env.KRIYA_BROWSER_AGENT_AUDIO !== '0' } : {}), ...(process.env.KRIYA_BROWSER_POPUPS ? { popups: process.env.KRIYA_BROWSER_POPUPS !== '0' } : {}), ...(process.env.KRIYA_BROWSER_POPUP_TABS ? { popupTabs: process.env.KRIYA_BROWSER_POPUP_TABS === '1' } : {}) };
  } catch {
    return fromEnv();
  }
}

let last = 0;
/** Ask the agent (at most once a minute) and write state/settings.json; a failure keeps the file. */
export async function refreshSettings(state, upa, force = false) {
  if (!force && Date.now() - last < 60_000) return readSettings(state);
  last = Date.now();
  try {
    const s = await upa('browser_settings', {});
    const tmp = path.join(state, `settings.json.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify({ audio: !!s.audio, agentAudio: s.agentAudio !== false, display: s.display, displaySites: s.displaySites ?? [], gpu: !!s.gpu, gpuMemMb: s.gpuMemMb ?? null, popups: s.popups !== false, popupTabs: s.popupTabs === true, at: Date.now() }));
    fs.renameSync(tmp, path.join(state, 'settings.json'));
  } catch {}
  return readSettings(state);
}
