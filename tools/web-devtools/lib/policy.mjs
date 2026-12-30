// What the web-devtools tool's server may be started with and asked for (DT1, Kriya One 0.4.14; SEC1 rules).
// The server is Google's chrome-devtools-mcp (Apache-2.0), pinned in package.json and installed with the image's
// node_modules. It launches its own clean test Chromium over a pipe (Puppeteer `pipe: true`: no debugging port) with
// a throwaway profile (--isolated), headless, as the user `kriya-devtools` inside the jail (bin/kriya-devtoolsd).
// Unit-tested in test/webdevtools.test.ts.
import fs from 'node:fs';
import path from 'node:path';
import { jobTarget } from './jobfiles.mjs';

export const DEVTOOLS_MCP_VERSION = '1.15.0';

/**
 * The page under test is a dev server on this machine: loopback only. Two layers say so: the relay (refusal below:
 * what the session asks to open), Chromium (a proxy that isn't there for everything not on loopback: what the page
 * itself loads) (and the engine's network door, egressproxy.ts, refuses the LAN). Not chrome-devtools-mcp's own
 * --allowedUrlPattern: with it set, the server refuses network throttling (emulate networkConditions), which a
 * performance audit needs.
 */
export const LOOPBACK_HOSTS = ['localhost', '127.0.0.1'];

/**
 * The server's command line: nothing here comes from the caller (the relay passes no options through), so a session
 * can't point it at the user's browser (--browserUrl / --wsEndpoint / --autoConnect), at a profile (--userDataDir) or
 * widen its file access.
 */
export function serverArgs({ entry, exe, workspace, viewport = '1280x800', idle = '15m', noSandbox = chromiumSandbox({ exe }).noSandbox }) {
  return [
    entry,
    '--headless',
    '--isolated', // a temporary profile in its own TMPDIR, deleted when the browser closes: no logins, nothing kept
    '--executablePath', exe,
    '--viewport', viewport,
    '--no-usage-statistics', // no Google usage statistics (also CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS)
    '--no-performance-crux', // trace URLs are never sent to the CrUX API
    '--fileNavigations=false',
    '--no-page-id-routing', // one session per server process: page ids are optional
    '--no-category-extensions',
    '--workspace', workspace, // the only folder its file tools read or write
    '--idleTimeout', idle, // an idle browser closes; the next call starts a fresh one
    // In the container Chromium's own sandbox can't start (no user namespaces); its own user and the jail stand in.
    // Natively (S11) Chromium keeps its sandbox: chromiumSandbox below.
    ...(noSandbox ? ['--chromeArg=--no-sandbox'] : []),
    '--chromeArg=--disable-dev-shm-usage',
    // Anything not on loopback goes to a proxy that isn't there (loopback bypasses a proxy by default); no UDP out.
    '--chromeArg=--proxy-server=http://127.0.0.1:9',
    '--chromeArg=--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    // (No --host-resolver-rules: the server's argument parser splits a comma, and a proxy that isn't there already
    // keeps Chromium from resolving other names.)
    '--chromeArg=--no-pings',
    '--chromeArg=--lang=en-US',
    // DT-MEM1: bound V8 heap, renderer processes and disk cache; SwiftShader WebGL GPU memory is not bounded by
    // Chromium flags (--force-gpu-mem-available-mb has no effect on SwiftShader) and is watched in devtoolsd.mjs.
    '--chromeArg=--js-flags=--max-old-space-size=768',
    '--chromeArg=--renderer-process-limit=2',
    '--chromeArg=--disk-cache-size=67108864',
    '--chromeArg=--disable-background-networking',
    '--chromeArg=--disable-component-update',
    '--chromeArg=--disable-extensions',
    '--chromeArg=--disable-sync',
    '--chromeArg=--enable-unsafe-swiftshader',
  ];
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
 * S11: does the test Chromium run with --no-sandbox? The same rule as the web-browser tool's
 * (tools/web-browser/lib/engine.mjs chromiumSandbox; tools are self-contained, so it is repeated here):
 * KRIYA_CHROMIUM_NO_SANDBOX=1/0 forces it; inside a container someone runs it in (/.dockerenv, /run/.containerenv,
 * e.g. a CI runner), root on Linux, or a Linux kernel that refuses unprivileged user namespaces with no
 * setuid chrome-sandbox beside `exe` turn it off; otherwise (a native desktop) Chromium keeps its sandbox.
 * Returns {noSandbox, reason}. `probe` (tests) replaces the file system checks: {exists(f), readText(f), stat(f)}.
 */
export function chromiumSandbox({ env = process.env, platform = process.platform, uid = typeof process.getuid === 'function' ? process.getuid() : -1, exe = null, probe = {} } = {}) {
  const exists = probe.exists ?? fs.existsSync;
  const read = probe.readText ?? readText;
  const stat = probe.stat ?? statOf;
  if (env.KRIYA_CHROMIUM_NO_SANDBOX === '1') return { noSandbox: true, reason: 'KRIYA_CHROMIUM_NO_SANDBOX=1' };
  if (env.KRIYA_CHROMIUM_NO_SANDBOX === '0') return { noSandbox: false, reason: 'KRIYA_CHROMIUM_NO_SANDBOX=0' };
  if (platform === 'linux' && (exists('/.dockerenv') || exists('/run/.containerenv'))) return { noSandbox: true, reason: 'container' };
  if (platform === 'linux' && uid === 0) return { noSandbox: true, reason: 'running as root (Chromium refuses its sandbox)' };
  if (platform === 'linux') {
    const restricted = read('/proc/sys/kernel/unprivileged_userns_clone') === '0' || read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns') === '1';
    if (restricted) {
      const helper = env.CHROME_DEVEL_SANDBOX || (exe ? path.join(path.dirname(String(exe)), 'chrome-sandbox') : null);
      const st = helper ? stat(helper) : null;
      const setuid = !!st && st.uid === 0 && (st.mode & 0o4000) !== 0;
      if (!setuid) return { noSandbox: true, reason: 'the kernel refuses unprivileged user namespaces and there is no setuid chrome-sandbox' };
    }
  }
  return { noSandbox: false, reason: env.KRIYA_RUNTIME === 'native' ? 'native' : 'sandbox available' };
}

const KEEP_ENV = ['PATH', 'LANG', 'LC_ALL', 'TZ'];
/** The server's environment: a few plain variables, its own HOME and TMPDIR, Google's switches off. */
export function serverEnv({ home, tmp, base = process.env }) {
  const env = {};
  for (const k of KEEP_ENV) if (base[k] !== undefined) env[k] = String(base[k]);
  return {
    ...env,
    HOME: home,
    TMPDIR: tmp,
    CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: '1',
    CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: '1',
    CHROME_DEVTOOLS_MCP_NO_CONFIG_DISCOVERY: '1',
  };
}

const OK_SCHEMES = new Set(['http:', 'https:']);
/** Kriya's panel and canvas origin (refused to the test browser). */
export const kriyaPorts = (env = process.env) => {
  const panel = Number(env.UPA_PORT) || 7800;
  const canvas = env.UPA_CANVAS_PORT === '0' ? 0 : Number(env.UPA_CANVAS_PORT) || panel + 100;
  return canvas ? [panel, canvas] : [panel];
};
/** Is the URL a page this test browser opens: http(s) on loopback, or about:blank. */
export function urlRefusal(u) {
  if (u == null || u === '') return null;
  const s = String(u).trim();
  if (/^about:blank$/i.test(s)) return null;
  let url;
  try {
    url = new URL(s);
  } catch {
    return `"${s.slice(0, 80)}" is not a full URL: give http://localhost:<port>/…`;
  }
  if (!OK_SCHEMES.has(url.protocol)) return `${url.protocol} pages are not opened in the test browser (only http(s) on this machine)`;
  const h = url.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.includes(h)) return `the test browser opens pages on this machine only (localhost or 127.0.0.1), not ${h}: start the app's dev server and open it there`;
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (kriyaPorts().includes(port)) return `port ${port} is Kriya's own panel, not an app under test`;
  return null;
}

const FILE_KEYS = ['filePath', 'outputDirPath', 'path', 'dirPath'];
const inside = (p, root) => {
  const x = path.resolve(root, String(p));
  return x === root || x.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
};

/**
 * Why the relay refuses a tool call, or null. The server checks the same again (allow-list, file navigations,
 * workspace); this is the first of the layers, and the one that says it in plain words.
 * job: the worker's own folder, where screenshots, traces and reports may be saved too (jobfiles.mjs).
 */
export function refusal(name, args = {}, { workspace, job = null }) {
  const a = args && typeof args === 'object' ? args : {};
  if (name === 'new_page' || name === 'navigate_page') {
    const why = urlRefusal(a.url);
    if (why) return why;
  }
  const files = [...FILE_KEYS.map((k) => a[k]).filter((v) => typeof v === 'string' && v), ...(Array.isArray(a.filePaths) ? a.filePaths : [])];
  const mine = jobTarget(name, a, job);
  for (const f of files) {
    if (mine && f === a[mine.key]) continue;
    if (!inside(f, workspace)) return `files are read and written only in the test browser's own folder (${workspace})${job ? `; screenshots, traces and reports can also be saved in your job folder (${job}), not through a link that leads out of it` : ''}; leave filePath out to get the result inline`;
  }
  return null;
}
