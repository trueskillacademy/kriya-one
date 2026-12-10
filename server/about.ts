import { CLAUDE_CODE_VERSION, installedVersion, versionNote } from './claudecode.ts';
import { config } from './config.ts';
import { nativeGuardStatus } from './nativeguard.ts';

// Settings → About (item 82): this agent's Kriya version and the Claude Code it runs, next to the version Kriya is
// built and tested with (the image installs exactly that one; a different one means an older image or a manual update).

export async function aboutView() {
  const version = await installedVersion(config.claudeBin);
  const ng = config.runtime === 'native' ? nativeGuardStatus() : null;
  return {
    kriya: config.version || null,
    runtime: config.runtime,
    ...(ng ? { nativeGuard: { available: ng.available, backend: ng.backend, mode: ng.mode, bwrap: ng.bwrap, ...(ng.seatbelt ? { seatbelt: ng.seatbelt } : {}), systemdScope: ng.systemdScope, ...(ng.jobObject !== undefined ? { jobObject: ng.jobObject } : {}), ...(ng.restrictedToken !== undefined ? { restrictedToken: ng.restrictedToken } : {}), reason: ng.reason, hint: ng.hint } } : {}),
    claudeCode: { version, pinned: CLAUDE_CODE_VERSION, note: versionNote(version, 'this agent runs an older image (launchpad → Settings → agent image)') },
  };
}
