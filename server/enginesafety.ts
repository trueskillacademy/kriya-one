import { agyProven } from './agylock.ts';
import { codexKnownVersion, codexProven } from './codexlock.ts';
import { agyKnownVersion } from './enginelogin.ts';
import { harnessInfo } from './harness.ts';

// Which engine may be used where. The three uses put an engine near things that must not go wrong by themselves:
//
//   companion  works on the user's computer: every shell command is checked before it runs, deleting needs a click
//   meeting    reads what strangers say: it may have no usable tool at all
//   sdk-app    works for an app: it may have the app's own tools and no others
//
// An engine is on for a use only where its protection was tried on the real program, with attempts to get round it
// (docs/HARNESSES.md has the table; test/live/ the tries). Everything else is off, with a plain reason. Fail closed.

export type EngineUse = 'companion' | 'meeting' | 'sdk-app';
export interface Safety {
  ok: boolean;
  /** Not ok: why, for the user. */
  why?: string;
  /** Not ok only because the installed version is not known (yet). */
  unknown?: boolean;
}

const USE: Record<EngineUse, string> = { companion: 'Companion', meeting: 'meetings', 'sdk-app': 'apps' };

/** May this engine be used for this? `version`: the installed one, when the caller knows it. */
export function safeFor(harness: string, use: EngineUse, o: { version?: string | null; platform?: NodeJS.Platform } = {}): Safety {
  if (!Object.hasOwn(USE, use)) return { ok: false, why: 'Kriya does not know this use.' };
  if (harness === 'claude' || harness === 'local') return { ok: true };
  if (harness === 'agy') return agyProven(o.version === undefined ? agyKnownVersion() : o.version, o.platform);
  // harnessInfo answers with Claude Code for a name it doesn't know.
  const info = harnessInfo(harness);
  const label = info === harnessInfo('claude') ? harness : info.label;
  if (harness === 'codex') {
    const p = codexProven(use, o.version === undefined ? codexKnownVersion() : o.version, o.platform);
    if (p.ok) return { ok: true };
    return { ok: false, ...(p.unknown ? { unknown: true } : {}), why: `${label} can’t be used for ${USE[use]} yet: ${p.why}.` };
  }
  return { ok: false, why: `${label} can’t be used for ${USE[use]}: Kriya can’t check what it does before it does it.` };
}

/** The same for an engine of Kriya's list. A version that is only the one Kriya pins says nothing about what is installed. */
export const safeEngine = (e: { id: string; version: string | null; pinned?: string | null }, use: EngineUse): Safety => safeFor(e.id, use, e.version && e.version !== e.pinned ? { version: e.version } : {});
/** The engines a start screen names, also when they can't be used. The open-source ones never can: not named. */
export const NAMED = ['claude', 'codex', 'agy', 'local'];
