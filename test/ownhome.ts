// A home of its own for a whole Kriya One in a test, inside that test's temporary folder: `...ownHome(home)` after UPA_HOME.
// Without it Kriya's engine check at the start runs Codex and Antigravity on the real sign-ins of whoever runs the tests.
// Kriya's voice program stays where it is kept already: it has no sign-in, and every such server would download it anew.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function ownHome(home: string) {
  const own = path.join(home, 'engine-home');
  fs.mkdirSync(path.join(own, '.codex'), { recursive: true });
  const voice = process.env.KRIYA_VOICE_ENGINE_DIR || path.join(process.env.KRIYA_DIR || path.join(os.homedir(), 'Kriya'), 'engine');
  return { HOME: own, USERPROFILE: own, UPA_CODEX_AUTH_DIR: path.join(own, '.codex'), UPA_AGY_HOME: own, KRIYA_VOICE_ENGINE_DIR: voice };
}
