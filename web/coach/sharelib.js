// What "Hide from screen sharing" can promise, per system (no DOM: node --test runs it). Never more than the system
// does: a Mac app that captures with ScreenCaptureKit can show the window anyway (docs/kriya-one/MEETING-COACH.md).

/** The line under the switch (on Linux: the line in place of it). */
export function shareText(platform, on) {
  if (platform === 'linux') return 'Hiding this window from screen sharing isn’t possible on Linux. Share only one other window or a browser tab to keep it out.';
  if (!on) return 'Off: people you share your screen with can see this window.';
  if (platform === 'win32') return 'You still see this window. It is left out when you share your screen. On older Windows, others see a black box where it is.';
  return 'Kriya asks macOS to leave this window out of screen sharing, but some meeting apps on newer macOS (15 and later) may still show it. Check once with a test call. Sharing only one other window or a browser tab, not the whole screen, always keeps the coach out.';
}
