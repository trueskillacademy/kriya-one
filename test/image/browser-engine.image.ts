import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';

// The web-browser engine against the real agent image (npm run test:image; needs Docker and the image, default
// kriya-agent:local, or KRIYA_TEST_IMAGE): the packages are there (libEGL, Xvfb, PulseAudio), and Chromium's launch
// detects the GPU as the launchpad hands it in (gpu.ts): with the NVIDIA device and KRIYA_GPU=1 it renders on it,
// without either it renders in software, and a GPU that does not come up falls back to software with the reason.
// The GPU part runs only where Docker has the NVIDIA CDI device (nvidia.com/gpu=all) or runtime.

const IMAGE = process.env.KRIYA_TEST_IMAGE || 'kriya-agent:local';
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8', timeout: 180_000 });
const hasImage = docker('image', 'inspect', IMAGE).status === 0;
const info = hasImage ? JSON.parse(docker('info', '--format', '{{json .}}').stdout || '{}') : {};
const cdi = (info.DiscoveredDevices ?? []).some((d: any) => d.ID === 'nvidia.com/gpu=all');
const gpuArgs = cdi ? ['--device', 'nvidia.com/gpu=all'] : info.Runtimes?.nvidia ? ['--gpus', 'all'] : null;

/** The engine's state after a launch in a throwaway container, as user agent. */
function launch(args: string[], env: Record<string, string>) {
  const e = Object.entries({ CHROMIUM_PATH: '/usr/local/bin/chromium', WEB_BROWSER_STATE: '/tmp/wb', HOME: '/home/agent', ...env }).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  const code = `const B = await import('/opt/upa/tools/web-browser/lib/browser.mjs'); await B.ensureBrowser(); console.log(JSON.stringify(B.engineState())); await B.stopBrowser(); process.exit(0);`;
  const r = docker('run', '--rm', '-u', 'agent', ...args, ...e, '--entrypoint', 'node', IMAGE, '--input-type=module', '-e', code);
  assert.equal(r.status, 0, r.stderr.slice(-1500));
  return JSON.parse(r.stdout.trim().split('\n').at(-1)!);
}

describe('browser engine in the agent image', { skip: hasImage ? false : `no image ${IMAGE}` }, () => {
  test('the packages Chromium needs for the GPU, the virtual display and audio are installed', () => {
    const r = docker('run', '--rm', '--entrypoint', 'bash', IMAGE, '-c', 'ldconfig -p | grep -c "libEGL.so.1 " ; command -v Xvfb pulseaudio pactl ffmpeg');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^[1-9]/);
    for (const b of ['Xvfb', 'pulseaudio', 'pactl', 'ffmpeg']) assert.match(r.stdout, new RegExp(`/${b}\\n`));
  });

  test('no GPU handed in: software, as before, with the reason', () => {
    const e = launch([], {});
    assert.equal(e.gpu, false);
    assert.equal(e.reason, 'no GPU given to this agent');
    assert.match(e.renderer, /SwiftShader/);
  });

  test('the GPU handed in (device + KRIYA_GPU=1): WebGL renders on it', { skip: gpuArgs ? false : 'no NVIDIA GPU in Docker here' }, () => {
    const e = launch([...gpuArgs!, '-e', 'NVIDIA_DRIVER_CAPABILITIES=all'], { KRIYA_GPU: '1', KRIYA_GPU_MEM_MB: '8192' });
    assert.equal(e.gpu, true, JSON.stringify(e));
    assert.match(e.renderer, /NVIDIA/);
    assert.equal(e.gpuMemMb, 8192);
  });

  test('the GPU handed in but unusable (no Vulkan driver): falls back to software', { skip: gpuArgs ? false : 'no NVIDIA GPU in Docker here' }, () => {
    const e = launch([...gpuArgs!, '-e', 'NVIDIA_DRIVER_CAPABILITIES=all'], { KRIYA_GPU: '1', VK_ICD_FILENAMES: '/nonexistent.json', VK_DRIVER_FILES: '/nonexistent.json' });
    assert.equal(e.gpu, false);
    assert.match(e.reason, /the GPU did not start/);
    assert.match(e.renderer, /SwiftShader/);
  });

  test('KRIYA_GPU=1 without the device (the toolkit is missing): software, no attempt', () => {
    const e = launch([], { KRIYA_GPU: '1' });
    assert.equal(e.gpu, false);
    assert.equal(e.reason, 'no GPU device in the container');
  });
});
