// The web-browser tool's settings (verb browser_settings, for tools), from env: KRIYA_BROWSER_AUDIO=1,
// KRIYA_BROWSER_AGENT_AUDIO=0, KRIYA_BROWSER_DISPLAY, KRIYA_BROWSER_DISPLAY_SITES (comma-separated), and whether it has
// the GPU (KRIYA_GPU, KRIYA_GPU_MEM_MB). combine() also takes an `org` object of the same settings (tests).
// agentAudio: "Agents may turn on browser sound" (browser_audio), on unless turned off.
// popups: cookie banners declined and promo overlays closed by the tool, on unless browserPopups: false / KRIYA_BROWSER_POPUPS=0.
// popupTabs (BR3, 0.4.14): each pop-up / new tab as its own canvas tab; off unless browserPopupTabs: true / KRIYA_BROWSER_POPUP_TABS=1.

export type BrowserSettings = { audio: boolean; agentAudio: boolean; display: 'headless' | 'virtual'; displaySites: string[]; gpu: boolean; gpuMemMb: number | null; popups: boolean; popupTabs: boolean };

const envSites = (env: NodeJS.ProcessEnv) => (env.KRIYA_BROWSER_DISPLAY_SITES ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

/** The org settings mixed with this agent's: its own display wins over the install's. */
export function combine(org: any, env: NodeJS.ProcessEnv = process.env): BrowserSettings {
  const own = env.KRIYA_BROWSER_DISPLAY;
  const display = own === 'headless' || own === 'virtual' ? own : org?.browserDisplay === 'virtual' ? 'virtual' : 'headless';
  const mem = Number(env.KRIYA_GPU_MEM_MB);
  return {
    audio: org ? org.browserAudio === true : env.KRIYA_BROWSER_AUDIO === '1',
    agentAudio: org ? org.browserAudioAgents !== false : env.KRIYA_BROWSER_AGENT_AUDIO !== '0',
    display,
    displaySites: Array.isArray(org?.browserDisplaySites) ? org.browserDisplaySites.map(String) : envSites(env),
    gpu: env.KRIYA_GPU === '1',
    gpuMemMb: Number.isFinite(mem) && mem > 0 ? mem : null,
    // The tool declines cookie banners and closes promo overlays by itself unless this is off (tools/web-browser/lib/popups.mjs).
    popups: org ? org.browserPopups !== false : env.KRIYA_BROWSER_POPUPS !== '0',
    // Each pop-up / new tab as its own canvas tab (tools/web-browser/lib/popuptabs.mjs): off by default.
    popupTabs: org ? org.browserPopupTabs === true : env.KRIYA_BROWSER_POPUP_TABS === '1',
  };
}

export async function browserSettings(): Promise<BrowserSettings> {
  return combine(null);
}
