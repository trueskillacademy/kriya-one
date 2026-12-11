// How the one Chromium is launched (pure functions, so they are unit-tested: test/engine-test.mjs):
// - an honest identity: the user agent, navigator.platform and the client hints (Sec-CH-UA*, "Google Chrome") all
//   name the machine's real architecture (Linux aarch64 on ARM, x86_64 on amd64). Chrome's frozen UA says x86_64 on
//   every Linux; with the hints saying "arm" that mismatch is what bot checks see.
// - the GPU: Chromium renders through ANGLE on Vulkan on the NVIDIA GPU when the container has one (gpu.ts in the
//   launchpad hands it in; KRIYA_GPU=1), else SwiftShader as before. Vulkan, because it is the one backend that reaches
//   the NVIDIA driver both headless and on the virtual display (GL there would be Xvfb's software Mesa). If the GPU
//   process does not come up, browser.mjs relaunches in software (rendererOk).
// - the display: headless (default) or a normal Chromium on a virtual display (Xvfb, lib/display.mjs), per agent
//   (Settings) or per site (the sites listed in Launchpad settings → browser & gpu). Neither passes
//   --enable-automation, and navigator.webdriver stays false (AutomationControlled off).
import fs from 'node:fs';

/** 'arm64' or 'x64' (others are reported as they are). */
export const hostArch = (arch = process.arch) => arch;

const PLATFORM = { arm64: ['X11; Linux aarch64', 'Linux aarch64', 'arm'], x64: ['X11; Linux x86_64', 'Linux x86_64', 'x86'] };

/** Chromium's GREASE brand for a major version (components/embedder_support/user_agent_utils.cc), so the brand
 *  list is the one a real Chrome of that version sends. */
export function greasedBrands(major, full, brand = 'Google Chrome') {
  const chars = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
  const versions = ['8', '99', '24'];
  const seed = Number(major) || 0;
  const grease = { brand: `Not${chars[seed % chars.length]}A${chars[(seed + 1) % chars.length]}Brand`, version: versions[seed % versions.length] };
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const order = orders[seed % orders.length];
  const list = (v, g) => {
    const out = [];
    out[order[0]] = g;
    out[order[1]] = { brand: 'Chromium', version: v };
    out[order[2]] = { brand, version: v };
    return out;
  };
  return { brands: list(String(major), grease), fullVersionList: list(full, { brand: grease.brand, version: `${grease.version}.0.0.0` }) };
}

/** The identity for a Chrome version on this architecture: the --user-agent string and the CDP
 *  Emulation.setUserAgentOverride parameters (navigator.platform, userAgentData, the Sec-CH-UA headers). */
export function identity({ version = '140.0.0.0', arch = hostArch(), platform = process.platform } = {}) {
  const full = /^\d+\.\d+\.\d+\.\d+$/.test(version) ? version : `${String(version).split('.')[0] || '140'}.0.0.0`;
  const major = full.split('.')[0];
  const { brands, fullVersionList } = greasedBrands(major, full);
  if (platform === 'darwin') {
    const cpu = arch === 'arm64' ? 'arm' : 'x86';
    const userAgent = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
    return {
      userAgent,
      platform: 'MacIntel',
      acceptLanguage: 'en-US,en',
      userAgentMetadata: { brands, fullVersionList, fullVersion: full, platform: 'macOS', platformVersion: '', architecture: cpu, model: '', mobile: false, bitness: '64', wow64: false },
    };
  }
  if (platform === 'win32') {
    const cpu = arch === 'arm64' ? 'arm' : 'x86';
    const userAgent = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
    return {
      userAgent,
      platform: 'Win32',
      acceptLanguage: 'en-US,en',
      userAgentMetadata: { brands, fullVersionList, fullVersion: full, platform: 'Windows', platformVersion: '15.0.0', architecture: cpu, model: '', mobile: false, bitness: '64', wow64: false },
    };
  }
  const [token, navPlatform, cpu] = PLATFORM[arch] ?? PLATFORM.x64;
  const userAgent = `Mozilla/5.0 (${token}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
  return {
    userAgent,
    platform: navPlatform,
    acceptLanguage: 'en-US,en',
    userAgentMetadata: { brands, fullVersionList, fullVersion: full, platform: 'Linux', platformVersion: '', architecture: cpu, model: '', mobile: false, bitness: '64', wow64: false },
  };
}

/** Does this container/host have a GPU Chromium can use? KRIYA_GPU (the launchpad: 1 when it handed one in),
 *  WEB_BROWSER_GPU=on|off overrides; on macOS native, Apple Metal GPU is always available; on native Windows,
 *  DirectX/ANGLE (D3D11) is used directly; on Linux, the device and EGL loader (libegl1) must be present. */
export function gpuWanted(env = process.env, exists = fs.existsSync, platform = process.platform) {
  const force = env.WEB_BROWSER_GPU;
  if (force === 'off') return { gpu: false, reason: 'WEB_BROWSER_GPU=off' };
  const native = env.KRIYA_RUNTIME === 'native';
  const handed = env.KRIYA_GPU === '1' || (native && env.KRIYA_GPU !== '0');
  if (force !== 'on' && !handed) return { gpu: false, reason: env.KRIYA_GPU === undefined ? 'no GPU given to this agent' : 'the GPU is off for this agent' };
  if (platform === 'darwin') {
    return { gpu: true, reason: force === 'on' ? 'WEB_BROWSER_GPU=on' : 'macOS Metal GPU available (native runtime)' };
  }
  if (platform === 'win32' && (native || force === 'on')) {
    return { gpu: true, reason: force === 'on' ? 'WEB_BROWSER_GPU=on' : 'Windows DirectX/ANGLE GPU (native runtime)' };
  }
  if (!['/dev/nvidia0', '/dev/nvidiactl'].some((f) => exists(f)) && !exists('/dev/dri/renderD128')) return { gpu: false, reason: native ? 'no GPU device on host' : 'no GPU device in the container' };
  if (!['/usr/lib/aarch64-linux-gnu/libEGL.so.1', '/usr/lib/x86_64-linux-gnu/libEGL.so.1', '/lib/aarch64-linux-gnu/libEGL.so.1', '/lib/x86_64-linux-gnu/libEGL.so.1'].some((f) => exists(f))) return { gpu: false, reason: 'no libEGL.so.1 (the image needs libegl1)' };
  return { gpu: true, reason: force === 'on' ? 'WEB_BROWSER_GPU=on' : native ? 'host GPU available (native runtime)' : 'the agent has the GPU' };
}

/** A renderer string that means software, not the GPU. */
export const softwareRenderer = (r) => !r || /SwiftShader|llvmpipe|softpipe|Software/i.test(r);

/** Does a site (hostname) need the virtual display? Patterns: example.test (and its subdomains), *.example.test
 *  (subdomains only). */
export function siteNeedsDisplay(url, sites = []) {
  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return sites.some((s) => {
    const p = String(s).toLowerCase();
    if (p.startsWith('*.')) return host.endsWith(p.slice(1));
    return host === p || host.endsWith(`.${p}`);
  });
}

/** The display a launch wants: the setting (agent or install), or WEB_BROWSER_DISPLAY; 'virtual' only if Xvfb is there. */
export function displayWanted(settings = {}, env = process.env, haveXvfb = true) {
  const want = env.WEB_BROWSER_DISPLAY === 'virtual' || env.WEB_BROWSER_DISPLAY === 'headless' ? env.WEB_BROWSER_DISPLAY : settings.display === 'virtual' ? 'virtual' : 'headless';
  return want === 'virtual' && !haveXvfb ? 'headless' : want;
}

const readText = (f) => {
  try {
    return fs.readFileSync(f, 'utf8').trim();
  } catch {
    return null;
  }
};
const statOf = (f) => {
  try {
    return fs.statSync(f);
  } catch {
    return null;
  }
};

/**
 * S11: does Chromium run with --no-sandbox? Only where its own sandbox can't start or another one stands in; on a
 * native desktop (macOS, Windows, Linux) the logged-in browser keeps Chromium's sandbox. Returns {noSandbox, reason}.
 * - KRIYA_CHROMIUM_NO_SANDBOX=1 forces it off, =0 forces it on (the operator's call, whatever follows);
 * - in a container (KRIYA_ONE_CONTAINER=1 outside KRIYA_RUNTIME=native, /.dockerenv, /run/.containerenv): no user
 *   namespaces there; the container, its own user and the jail are the sandbox (as before);
 * - as root on Linux: Chromium refuses to start sandboxed;
 * - on Linux where the kernel refuses unprivileged user namespaces (unprivileged_userns_clone=0, or Ubuntu 23.10+'s
 *   apparmor_restrict_unprivileged_userns=1) and no setuid chrome-sandbox helper is beside `exe` (CHROME_DEVEL_SANDBOX):
 *   a sandboxed launch crashes ("No usable sandbox"), so it would be no browser at all; the reason says so, and
 *   KRIYA_CHROMIUM_NO_SANDBOX=0 (with an AppArmor profile for the binary) keeps it on.
 * `probe` (tests) replaces the file system checks: {exists(f), readText(f), stat(f)}.
 */
export function chromiumSandbox({ env = process.env, platform = process.platform, uid = typeof process.getuid === 'function' ? process.getuid() : -1, exe = null, probe = {} } = {}) {
  const exists = probe.exists ?? fs.existsSync;
  const read = probe.readText ?? readText;
  const stat = probe.stat ?? statOf;
  if (env.KRIYA_CHROMIUM_NO_SANDBOX === '1') return { noSandbox: true, reason: 'KRIYA_CHROMIUM_NO_SANDBOX=1' };
  if (env.KRIYA_CHROMIUM_NO_SANDBOX === '0') return { noSandbox: false, reason: 'KRIYA_CHROMIUM_NO_SANDBOX=0' };
  const native = env.KRIYA_RUNTIME === 'native';
  if (!native && env.KRIYA_ONE_CONTAINER === '1') return { noSandbox: true, reason: 'container (KRIYA_ONE_CONTAINER=1)' };
  if (platform === 'linux' && (exists('/.dockerenv') || exists('/run/.containerenv'))) return { noSandbox: true, reason: 'container' };
  if (platform === 'linux' && uid === 0) return { noSandbox: true, reason: 'running as root (Chromium refuses its sandbox)' };
  if (platform === 'linux') {
    const restricted = read('/proc/sys/kernel/unprivileged_userns_clone') === '0' || read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns') === '1';
    if (restricted) {
      const helper = env.CHROME_DEVEL_SANDBOX || (exe ? `${String(exe).replace(/[/\\][^/\\]*$/, '')}/chrome-sandbox` : null);
      const st = helper ? stat(helper) : null;
      const setuid = !!st && st.uid === 0 && (st.mode & 0o4000) !== 0;
      if (!setuid) return { noSandbox: true, reason: 'the kernel refuses unprivileged user namespaces and there is no setuid chrome-sandbox' };
    }
  }
  return { noSandbox: false, reason: native ? 'native' : 'sandbox available' };
}

/** Chromium's command line. `display` = 'headless' | 'virtual'; `gpu` = use the GPU (else Chromium's default, SwiftShader).
 *  `noSandbox`: chromiumSandbox() decides when not given (S11). */
export function launchArgs({ profile, viewport = { width: 1280, height: 800 }, userAgent, display = 'headless', gpu = false, gpuMemMb = null, platform = process.platform, exe = null, noSandbox = chromiumSandbox({ platform, exe }).noSandbox }) {
  const args = [
    ...(display === 'headless' ? ['--headless=new'] : platform === 'win32' ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] : ['--ozone-platform=x11', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling']),
    // No debugging port (SEC1): lib/browserd.mjs drives it over fds 3/4, so no other local program can reach it.
    ...(noSandbox ? ['--no-sandbox'] : []), '--remote-debugging-pipe', `--user-data-dir=${profile}`,
    `--window-size=${viewport.width},${viewport.height}`, '--force-device-scale-factor=1', '--no-first-run', '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled', `--user-agent=${userAgent}`, '--lang=en-US', '--disable-dev-shm-usage', '--hide-scrollbars',
    '--password-store=basic',
    // BR-HEAVY: keep memory & background CPU overhead bounded in 4 GB containers without weakening security/sandbox.
    '--disable-background-networking', '--disable-component-update', '--disable-extensions', '--disable-sync',
    '--metrics-recording-only', '--no-pings', '--renderer-process-limit=4',
  ];
  if (gpu) {
    if (platform === 'darwin') {
      args.push('--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu-rasterization');
    } else if (platform === 'win32') {
      args.push('--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization');
    } else {
      args.push('--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-gpu-rasterization');
    }
    if (gpuMemMb) args.push(`--force-gpu-mem-available-mb=${gpuMemMb}`);
  }
  return args;
}
