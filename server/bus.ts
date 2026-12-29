import { EventEmitter } from 'node:events';
import type { RateLimits } from './usage.ts';

// Live events for the UI (sent over SSE). Payloads are small; the UI refetches /api/state when it needs more.

export type UpaEvent =
  | { type: 'chat'; message: ChatMessage }
  // CV1: Recently deleted changed (deletes.ts): something deleted, restored or purged.
  | { type: 'trash' }
  | { type: 'chat.update'; message: ChatMessage }
  | { type: 'chat.reset'; messages: ChatMessage[] }
  | { type: 'master'; status: SessionView }
  | { type: 'activity'; who: string; text: string; tool?: string }
  | { type: 'canvas'; items: unknown[]; focus: string | null; review: unknown; opened?: string; shown?: CanvasShown }
  | { type: 'canvas.state'; itemId: string; state: unknown; from: 'agent' | 'ui'; /** The person chose it just now, in one of the windows (web/bridge.js). */ picked?: true }
  // An app's data changed (livedata.ts); page: the page whose own request did it.
  | { type: 'app.data'; tool?: string; itemId?: string; page?: string }
  // Something in Settings was saved, here or anywhere: what, the page asks for itself.
  | { type: 'settings' }
  | { type: 'approval'; approval: unknown }
  | { type: 'workers'; workers: unknown[] }
  | { type: 'host-workers'; note: string | null; workers: unknown[]; approvals: unknown[] }
  | { type: 'tools' }
  | { type: 'updates'; count: number; cleared?: string[] }
  | { type: 'unheard'; count: number; agent: string | null } // item 78: held replies (unheard.ts)
  | { type: 'watchdog'; watchdog: Record<string, unknown> }
  | { type: 'browser-handoff'; handoff: Record<string, unknown> }
  // A reply's SAY line as soon as the transcript has it, before the turn ends (voice.ts earlySay): the panel that
  // will read the reply starts speaking it now; the chat message that follows has the same say and isn't read again.
  | { type: 'say.early'; say: string; meta: Record<string, unknown> }
  // An audio file being made (audiorender.ts): a panel tab renders it with the in-browser voice.
  | { type: 'audio.job'; job: Record<string, unknown> }
  // A presenter button from a machine's Kriya Host (oneclicker.ts); to: the one panel tab that acts on it (null: all);
  // route: where that machine's presses go now and why (the panel on that machine, one chosen in Settings → Clicker,
  // or the foremost: inbox.ts clickerRoute).
  | { type: 'clicker'; machine: string; label: string; ev: Record<string, unknown>; to: string | null; route?: { tab: string; why: 'pinned' | 'machine' | 'foremost' } | null }
  // Open the user's Help at a section (help.ts, the help_lookup verb's open: true; web/help/help.js).
  | { type: 'help'; link: string }
  // PUB1: per-app publish choices/status changed (publish.ts): refresh the per-app Publish / Status panel.
  | { type: 'publish' }
  // A Live review changed (livereview.ts): its window asks for it again. frozen: the real app has another version now.
  | { type: 'livereview'; id: string; app: string; frozen?: boolean }
  // An app of Add New App has another icon, or the drawing asked for in the chat can't be used (osnewapp.ts): the desktop asks again.
  | { type: 'newapp' }
  // The assistant is using this computer now, or stopped (desktopdriver.ts; web/desktopstop.js).
  | { type: 'desktop'; driving: boolean; op?: string }
  // Companion (Beta) was turned on or off (companion.ts): its menu and tray entries come and go.
  | { type: 'companion'; on: boolean }
  // The OS view was turned on or off (universe.ts): the same; `name` is its visible name.
  // NAT-PROG1: live download progress for engines, CLI tools, voice models/runtime, and VS Code (server/downloads.ts).
  | { type: 'downloads'; items: unknown[] };

/** Kriya showed or updated this page just now (canvas_show). n: its version; front: false for background work, which only gives a notice. */
export interface CanvasShown {
  id: string;
  n: number;
  front: boolean;
}

export interface ChatMessage {
  id: string;
  ts: string;
  role: 'user' | 'assistant' | 'event' | 'activity';
  text: string;
  // Extra structure for cards: approvals, workers, canvas links, attachments.
  meta?: Record<string, unknown>;
}

export interface SessionView {
  name: string;
  status: 'stopped' | 'starting' | 'idle' | 'working' | 'attention' | 'exited';
  activity: string | null;
  waitingFor: string | null;
  model: string | null;
  contextPct: number | null;
  costUsd: number | null;
  // Claude plan usage limits (Pro/Max logins), sanitized: server/usage.ts.
  rateLimits: RateLimits | null;
  inbox?: number;
  // Why the assistant can't start (no AI engine signed in, the guard refused it …): what the status says instead of
  // "Not running" while the server itself is fine. Null once a turn starts.
  problem?: string | null;
  /** NAT-UX7: where `problem`'s link goes (no AI engine ready → Settings → Sign-ins → AI accounts), else null. */
  problemHref?: string | null;
  // Housekeeping in progress: compacting or clearing the conversation.
  op?: 'compacting' | 'clearing' | 'switching' | null;
  // Auto-compaction (0.4.12, CX1): the context % the server compacts at (0 off, null when the harness reports no
  // context %), and why one over it waits (approval, review, awaited, recent) or null.
  autoCompactPct?: number | null;
  autoCompactWaits?: string | null;
  // Claude: the model id and effort it runs on, and a model switch waiting to run (item 76; waitsFor: what holds it).
  modelId?: string;
  effort?: string;
  switchPending?: { label: string; effort: string; waitsFor: string | null } | null;
  // The master's harness (item 46): which one, "Claude" / "Codex · <model>" / "Local · <model>", and a Codex note.
  harness?: string;
  harnessLabel?: string;
  midTurn?: string;
}

class Bus extends EventEmitter {
  publish(e: UpaEvent) {
    this.emit('event', e);
  }
}

export const bus = new Bus();
bus.setMaxListeners(100);
