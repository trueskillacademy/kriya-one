// How Chromium is launched (lib/engine.mjs): the honest identity per architecture, the GPU decision (the launchpad's
// KRIYA_GPU, the device, libEGL) and its fallback signal, the display per agent/site, the command line.
//   node tools/web-browser/test/engine-test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayWanted, gpuWanted, greasedBrands, identity, launchArgs, siteNeedsDisplay, softwareRenderer } from '../lib/engine.mjs';

test('ARM: the user agent, navigator.platform and the client hints all say aarch64 / arm', () => {
  const id = identity({ version: '156.0.8078.4', arch: 'arm64' });
  assert.equal(id.userAgent, 'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
  assert.equal(id.platform, 'Linux aarch64');
  assert.equal(id.userAgentMetadata.architecture, 'arm');
  assert.equal(id.userAgentMetadata.bitness, '64');
  assert.equal(id.userAgentMetadata.platform, 'Linux');
  assert.equal(id.userAgentMetadata.fullVersion, '156.0.8078.4');
  assert.ok(!/Headless/.test(id.userAgent));
});

test('amd64: x86_64 / x86 everywhere', () => {
  const id = identity({ version: '156.0.8078.4', arch: 'x64' });
  assert.match(id.userAgent, /\(X11; Linux x86_64\)/);
  assert.equal(id.platform, 'Linux x86_64');
  assert.equal(id.userAgentMetadata.architecture, 'x86');
});

test('the brands are Google Chrome + Chromium + the GREASE brand a real Chrome of that version sends', () => {
  // Chromium 156 itself sends [Not:A-Brand 8, Chromium 156] (measured); Chrome adds "Google Chrome".
  const { brands, fullVersionList } = greasedBrands('156', '156.0.8078.4');
  assert.deepEqual(brands, [{ brand: 'Not:A-Brand', version: '8' }, { brand: 'Chromium', version: '156' }, { brand: 'Google Chrome', version: '156' }]);
  assert.deepEqual(fullVersionList.map((b) => b.version), ['8.0.0.0', '156.0.8078.4', '156.0.8078.4']);
  assert.equal(new Set(greasedBrands('140', '140.0.0.0').brands.map((b) => b.brand)).size, 3);
  assert.ok(identity({ version: '156.0.8078.4' }).userAgentMetadata.brands.some((b) => b.brand === 'Google Chrome'));
});

test('a short version is padded', () => {
  assert.equal(identity({ version: '141', arch: 'arm64' }).userAgentMetadata.fullVersion, '141.0.0.0');
});

const has = (files) => (f) => files.includes(f);
const DEV = ['/dev/nvidia0', '/dev/nvidiactl', '/usr/lib/aarch64-linux-gnu/libEGL.so.1'];

test('GPU detection: on when the launchpad handed one in and the device and libEGL are there', () => {
  assert.deepEqual(gpuWanted({ KRIYA_GPU: '1' }, has(DEV)), { gpu: true, reason: 'the agent has the GPU' });
  assert.equal(gpuWanted({ KRIYA_GPU: '1' }, has(['/dev/dri/renderD128', '/lib/x86_64-linux-gnu/libEGL.so.1'])).gpu, true);
});

test('GPU detection: off without the launchpad\'s GPU, the device, or libEGL (an image without libegl1)', () => {
  assert.deepEqual(gpuWanted({}, has(DEV)), { gpu: false, reason: 'no GPU given to this agent' });
  assert.deepEqual(gpuWanted({ KRIYA_GPU: '0' }, has(DEV)), { gpu: false, reason: 'the GPU is off for this agent' });
  assert.deepEqual(gpuWanted({ KRIYA_GPU: '1' }, has(['/usr/lib/aarch64-linux-gnu/libEGL.so.1'])), { gpu: false, reason: 'no GPU device in the container' });
  assert.deepEqual(gpuWanted({ KRIYA_GPU: '1' }, has(['/dev/nvidia0'])), { gpu: false, reason: 'no libEGL.so.1 (the image needs libegl1)' });
  assert.equal(gpuWanted({ KRIYA_GPU: '1', WEB_BROWSER_GPU: 'off' }, has(DEV)).gpu, false);
  assert.equal(gpuWanted({ WEB_BROWSER_GPU: 'on' }, has(DEV)).gpu, true, 'standalone: forced on');
});

test('fallback signal: a software renderer (or none) is not the GPU', () => {
  for (const r of [null, '', 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)', 'ANGLE (Mesa, llvmpipe (LLVM 20.1.2 128 bits), OpenGL 4.5)']) assert.equal(softwareRenderer(r), true, r);
  assert.equal(softwareRenderer('ANGLE (NVIDIA, Vulkan 1.4.312 (NVIDIA NVIDIA GB10 (0x00002E12)), NVIDIA)'), false);
});

test('the display: per agent or install setting, the env override, headless when Xvfb is missing', () => {
  assert.equal(displayWanted({}, {}), 'headless');
  assert.equal(displayWanted({ display: 'virtual' }, {}), 'virtual');
  assert.equal(displayWanted({ display: 'virtual' }, { WEB_BROWSER_DISPLAY: 'headless' }), 'headless');
  assert.equal(displayWanted({}, { WEB_BROWSER_DISPLAY: 'virtual' }), 'virtual');
  assert.equal(displayWanted({ display: 'virtual' }, {}, false), 'headless');
});

test('sites that need the virtual display: a domain and its subdomains, or *.domain for subdomains only', () => {
  const sites = ['x.com', '*.example.test'];
  assert.equal(siteNeedsDisplay('https://x.com/i/flow/login', sites), true);
  assert.equal(siteNeedsDisplay('https://api.x.com/', sites), true);
  assert.equal(siteNeedsDisplay('https://notx.com/', sites), false);
  assert.equal(siteNeedsDisplay('https://a.example.test/', sites), true);
  assert.equal(siteNeedsDisplay('https://example.test/', sites), false);
  assert.equal(siteNeedsDisplay('not a url', sites), false);
  assert.equal(siteNeedsDisplay('https://x.com/', []), false);
});

test('the command line: headless or X11, GPU flags only with the GPU, never --enable-automation', () => {
  const base = { profile: '/tmp/p', userAgent: 'UA' };
  const sw = launchArgs(base);
  assert.ok(sw.includes('--headless=new') && sw.includes('--user-agent=UA') && sw.includes('--disable-blink-features=AutomationControlled'));
  assert.ok(!sw.some((a) => /use-angle|Vulkan|force-gpu-mem/.test(a)), 'software: Chromium\'s default (SwiftShader), as before');
  const g = launchArgs({ ...base, gpu: true, gpuMemMb: 8192 });
  assert.ok(g.includes('--use-angle=vulkan') && g.includes('--enable-features=Vulkan') && g.includes('--force-gpu-mem-available-mb=8192'));
  const v = launchArgs({ ...base, display: 'virtual' });
  assert.ok(!v.includes('--headless=new') && v.includes('--ozone-platform=x11'));
  for (const a of [sw, g, v]) assert.ok(!a.some((x) => /enable-automation/.test(x)));
  // SEC1: no debugging port at all, only the pipe to lib/browserd.mjs (fds 3/4)
  for (const a of [sw, g, v]) assert.ok(a.includes('--remote-debugging-pipe') && !a.some((x) => /remote-debugging-(port|address)/.test(x)));
});
