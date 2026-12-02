import { CLAUDE_CODE_VERSION, installedVersion, versionNote } from './claudecode.ts';
import { config } from './config.ts';

// Settings → About (item 82): this agent's Kriya version and the Claude Code it runs, next to the version Kriya is
// built and tested with (the image installs exactly that one; a different one means an older image or a manual update).

export async function aboutView() {
  const version = await installedVersion(config.claudeBin);
  return {
    kriya: config.version || null,
    claudeCode: { version, pinned: CLAUDE_CODE_VERSION, note: versionNote(version, 'this agent runs an older image (launchpad → Settings → agent image)') },
  };
}
