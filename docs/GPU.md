# The GPU in agents, and the browser engine

## The GPU on this computer

Kriya One runs on this computer, so the web-browser tool's Chromium uses this computer's GPU when it has one
(`gpuWanted` in `tools/web-browser/lib/engine.mjs`):

| Platform | What Chromium renders with |
|---|---|
| macOS | Metal (always there) |
| Windows | DirectX through ANGLE (D3D11) |
| Linux | ANGLE on Vulkan, when there is a GPU device (`/dev/nvidia0`, `/dev/nvidiactl` or `/dev/dri/renderD128`) and the EGL loader (`libEGL.so.1`, the `libegl1` package) |

- **Off switch:** `KRIYA_GPU=0` in the instance's environment, or `WEB_BROWSER_GPU=off`; `WEB_BROWSER_GPU=on` forces
  it on.
- **GPU memory cap:** `KRIYA_GPU_MEM_MB`: the web-browser tool passes it to Chromium as
  `--force-gpu-mem-available-mb`. CUDA programs the assistant runs are not limited by it.

## The web-browser tool's engine

On Linux, the virtual display needs Xvfb (`xvfb`, `xauth`) and the audio stream PulseAudio (`pulseaudio`), from the
system's own packages; without them the browser stays headless and silent.

- **GPU rendering.** On Linux with the GPU, Chromium runs ANGLE on Vulkan. Vulkan is the one backend that reaches the
  driver both headless and on Xvfb; GL on Xvfb is Mesa's software llvmpipe. The tool then reads the WebGL
  renderer back. If the GPU process did not come up (no WebGL, or a software renderer), the browser is relaunched in
  software (SwiftShader) and the reason is recorded in `state/engine.json`. On Linux without `libEGL.so.1` or a GPU
  device, or with `KRIYA_GPU=0`, it never tries.
- **An honest identity.** The user agent, `navigator.platform`, `navigator.userAgentData` and the `Sec-CH-UA*`
  headers all name the machine's architecture: `Linux aarch64` / `arm` on ARM, `Linux x86_64` / `x86` on amd64.
  The brands are "Google Chrome", "Chromium" and the GREASE brand of that version. A small guard process
  (`lib/guard.mjs`) sets the override on every page, frame and worker before its first script runs. Every other CDP
  client of a page sets it too, because Chromium resets `navigator.platform` at the next navigation while any client
  attached to the page has no override.
- **The display.** By default Chromium runs headless. The other choice is a normal Chromium on a virtual display
  (Xvfb). Where it is set:
  - for the install: `KRIYA_BROWSER_DISPLAY=headless|virtual`;
  - per site: the list "Sites that need the virtual display" (`KRIYA_BROWSER_DISPLAY_SITES`, comma-separated). A `browser_open` on such a site switches a headless
    browser to the virtual display, and the sessions keep their pages.

  In both modes there is no `--enable-automation` and `navigator.webdriver` is false.
- **Audio.** "Stream audio to the live view" is off by default.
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
