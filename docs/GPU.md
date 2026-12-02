# The GPU in agents, and the browser engine

## The GPU for every agent

Every agent gets the machine's NVIDIA GPU when the machine has one. The launchpad asks the Docker Engine what it
offers (`GET /info`, `launchpad/server/gpu.ts`). It checks every 5 minutes, and before each start:

| The Engine reports | compose.yaml gets | Typical host |
|---|---|---|
| a CDI device `nvidia.com/gpu=all` (`DiscoveredDevices`, Engine 28+) | `devices: ["nvidia.com/gpu=all"]` | NVIDIA Container Toolkit with `nvidia-ctk cdi generate` (DGX Spark) |
| the `nvidia` runtime only | `deploy.resources.reservations.devices: [{driver: nvidia, count: all, capabilities: [gpu]}]` and `NVIDIA_VISIBLE_DEVICES=all` | older toolkit setups |
| neither | nothing: the same compose.yaml as before | no NVIDIA GPU |

With a GPU the agent's environment also gets `KRIYA_GPU=1`, `KRIYA_GPU_MEM_MB`, `NVIDIA_DRIVER_CAPABILITIES=all` and
`CUDA_MPS_PINNED_DEVICE_MEM_LIMIT=0=<MB>M`. `NVIDIA_DRIVER_CAPABILITIES=all` brings the graphics libraries (EGL and the
Vulkan ICD) that Chromium needs, as well as CUDA's.

- **Off switch per agent:** agent → Settings → network → GPU. It is on by default. Migration 004 turns it on once for
  agents saved before, since off was the old default. An agent turned off after that stays off.
- **For the whole install:** `LP_GPU=off` gives no agent a GPU. `LP_GPU=cdi` or `LP_GPU=runtime` skips detection, for an
  Engine that does not report what it has.
- **GPU memory cap:** Launchpad settings → browser & gpu → "GPU memory per agent (GB)" (default 8, applied at the
  agent's next start). The NVIDIA container stack has no per-container VRAM limit. On a unified-memory machine (GB10),
  `nvidia-smi` does not even report per-process totals. So the cap is enforced where something can enforce it:
  - **Chromium** keeps to it: the web-browser tool passes `--force-gpu-mem-available-mb`.
  - **CUDA programs** keep to it only under an MPS server (`CUDA_MPS_PINNED_DEVICE_MEM_LIMIT`). Without MPS, a CUDA
    program in the agent is **not** limited. Run the MPS control daemon on the host if you need a hard limit.

## The web-browser tool's engine

The agent image has `libegl1 libgles2 libvulkan1 xvfb xauth pulseaudio pulseaudio-utils` (`docker/agent.Dockerfile`).

- **GPU rendering.** With the GPU, Chromium runs ANGLE on Vulkan on the NVIDIA driver. Vulkan is the one backend that
  reaches the driver both headless and on Xvfb; GL on Xvfb is Mesa's software llvmpipe. The tool then reads the WebGL
  renderer back. If the GPU process did not come up (no WebGL, or a software renderer), the browser is relaunched in
  software (SwiftShader, as before) and the reason is recorded in `state/engine.json`. Without `libEGL.so.1`, the
  GPU device or `KRIYA_GPU=1`, it never tries.
- **An honest identity.** The user agent, `navigator.platform`, `navigator.userAgentData` and the `Sec-CH-UA*`
  headers all name the machine's architecture: `Linux aarch64` / `arm` on ARM, `Linux x86_64` / `x86` on amd64.
  The brands are "Google Chrome", "Chromium" and the GREASE brand of that version. A small guard process
  (`lib/guard.mjs`) sets the override on every page, frame and worker before its first script runs. Every other CDP
  client of a page sets it too, because Chromium resets `navigator.platform` at the next navigation while any client
  attached to the page has no override.
- **The display.** By default Chromium runs headless. The other choice is a normal Chromium on a virtual display
  (Xvfb). Where it is set:
  - per agent: Settings → network → Browser display;
  - for the install: Launchpad settings → browser & gpu;
  - per site: the list "Sites that need the virtual display". A `browser_open` on such a site switches a headless
    browser to the virtual display, and the sessions keep their pages.

  In both modes there is no `--enable-automation` and `navigator.webdriver` is false.
- **Audio.** Launchpad settings → browser & gpu → "Stream audio to the live view" is off by default.
  - **Where the sound goes.** PulseAudio gives each browser session a null sink, and the session's pages play into it
    (`setSinkId`).
  - **How it reaches you.** While a live view has its speaker on, ffmpeg encodes that sink as Opus (20 ms frames). The
    packets reach the live view over SSE, and WebCodecs decodes them there. The speaker button and the volume are in
    the live view's bar.
  - **When it stops.** Closing the live view stops the encoder.
- **Private sessions.** `browser_open({url, session, private: true})` gives the session its own browser context in the
  same Chromium, with its own cookies, storage and cache. `browser_close` discards it. With `profile: "<name>"` its
  cookies are kept in `state/profiles/<name>.json` (0600) for the next private session that names that profile.
  Downloads go to the session's own folder. The live view shows "private".

## Measured (bot.sannysoft.com, this branch, DGX Spark / GB10)

See the batch-3 report (`kriya-batch3/browser-engine/`) for the table and the screenshots.
